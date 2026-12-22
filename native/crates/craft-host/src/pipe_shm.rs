//! Framed transport to a `craft-worker` child process.
//!
//! M1 uses the child's stdin/stdout as the byte channel: a `[u32 LE length][CraftFrame]` record.
//! The worker takes the stdout pipe for itself before anything can print to it (ADR 1001).
//! This is the same framing on both sides (`craft-worker/src/main.rs`). The roadmap's >1 MiB
//! shared-memory fast path is an M2+ optimisation; correctness and the `< 8 ms` benchmark are met
//! with the pipe today, and the channel is a single struct so it can be swapped later.
//!
//! Concurrency contract (M1b item 4):
//! - The request frame is written by a scoped writer thread while the calling thread reads, so a
//!   large request cannot deadlock against a large response on a full pipe buffer.
//! - Progress frames (`FLAG_PROGRESS`, never `FLAG_RESPONSE`) may interleave before the final
//!   response on the same pipe; they are decoded by request `id` and delivered to the callback.
//! - The child handle lives behind its own `Arc<Mutex<Child>>` ([`WorkerKiller`]) so another thread
//!   can kill a spinning worker without touching the channel's I/O borrow.

use std::io::{self, BufReader, Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use craft_protocol::frame::{
    decode, encode_owned, from_value, to_value, DecodedFrame, OwnedBlob, FLAG_PROGRESS,
    FLAG_RESPONSE,
};
use craft_protocol::rpc::{method, RpcProgress, RpcRequest, RpcResponse};

/// Cloneable handle that can terminate the worker without touching its I/O state.
#[derive(Clone)]
pub struct WorkerKiller {
    child: Arc<Mutex<Child>>,
}

impl WorkerKiller {
    pub fn kill(&self) -> io::Result<()> {
        let mut child = self
            .child
            .lock()
            .map_err(|_| io::Error::other("worker child lock poisoned"))?;
        child.kill()
    }
    /// Hard-kill and reap the process (idempotent: a process that already exited is just reaped).
    pub fn kill_and_wait(&self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

/// A running worker process with its framed channel.
pub struct WorkerChannel {
    child: Arc<Mutex<Child>>,
    pid: u32,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
    /// Monotonic id for logs and hot-swap bookkeeping.
    pub generation: u64,
}

impl WorkerChannel {
    /// Spawn the given executable as an isolated worker. `generation` is assigned by the supervisor.
    pub fn spawn(exe: &std::path::Path, generation: u64) -> io::Result<Self> {
        let mut command = Command::new(exe);
        command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null());
        crate::job_object::configure_child(&mut command);
        let mut child = command.spawn()?;
        let pid = child.id();
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| io::Error::other("worker stdin missing"))?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| io::Error::other("worker stdout missing"))?;
        Ok(Self {
            child: Arc::new(Mutex::new(child)),
            pid,
            stdin: Some(stdin),
            stdout: BufReader::new(stdout),
            next_id: 0,
            generation,
        })
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    /// A cloneable handle that can kill this worker from another thread.
    pub fn killer(&self) -> WorkerKiller {
        WorkerKiller {
            child: Arc::clone(&self.child),
        }
    }

    /// Build, send and decode one RPC with no raw blobs.
    pub fn call(&mut self, call_method: &str, args: Vec<rmpv::Value>) -> io::Result<RpcOutcome> {
        self.call_streaming(call_method, args, &[], &mut |_| {})
    }

    /// Build, send and decode one RPC carrying raw blobs (referenced from `args` by `$blob`
    /// markers).
    pub fn call_with_blobs(
        &mut self,
        call_method: &str,
        args: Vec<rmpv::Value>,
        request_blobs: &[OwnedBlob],
    ) -> io::Result<RpcOutcome> {
        self.call_streaming(call_method, args, request_blobs, &mut |_| {})
    }

    /// As [`call_with_blobs`], delivering any progress frames that arrive before the response.
    pub fn call_streaming(
        &mut self,
        call_method: &str,
        args: Vec<rmpv::Value>,
        request_blobs: &[OwnedBlob],
        on_progress: &mut dyn FnMut(RpcProgress),
    ) -> io::Result<RpcOutcome> {
        self.next_id = self.next_id.wrapping_add(1);
        let id = self.next_id;
        let request = RpcRequest {
            id,
            method: call_method.into(),
            args,
        };
        let meta = to_value(&request)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        let frame = encode_owned(&meta, request_blobs, 0)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;

        let stdin = self
            .stdin
            .as_mut()
            .ok_or_else(|| io::Error::new(io::ErrorKind::BrokenPipe, "worker stdin closed"))?;
        let stdout = &mut self.stdout;

        // Write and read concurrently: the worker may start answering (or emitting progress) while
        // the request bytes are still being written, so neither side can block the other forever.
        let (write_res, read_res) = std::thread::scope(|scope| {
            let writer = scope.spawn(move || -> io::Result<()> {
                stdin.write_all(&(frame.len() as u32).to_le_bytes())?;
                stdin.write_all(&frame)?;
                stdin.flush()
            });
            let read_res = read_outcome(stdout, id, on_progress);
            let write_res = writer
                .join()
                .unwrap_or_else(|_| Err(io::Error::other("frame writer panicked")));
            (write_res, read_res)
        });
        // If the worker died mid-call the read error is the real cause; report it first.
        if let Err(e) = read_res {
            return Err(e);
        }
        write_res?;
        read_res
    }

    /// Close stdin so the worker sees EOF and exits cleanly; wait `wait_ms`, then force-kill.
    pub fn shutdown(&mut self, wait_ms: u64) -> io::Result<()> {
        self.stdin.take(); // dropping closes the pipe -> worker's read_exact hits EOF -> clean exit
        let deadline = Instant::now() + Duration::from_millis(wait_ms);
        loop {
            {
                let mut child = self
                    .child
                    .lock()
                    .map_err(|_| io::Error::other("worker child lock poisoned"))?;
                if child.try_wait()?.is_some() {
                    return Ok(());
                }
            }
            if Instant::now() >= deadline {
                return self.kill();
            }
            std::thread::sleep(Duration::from_millis(5));
        }
    }

    pub fn kill(&mut self) -> io::Result<()> {
        let mut child = self
            .child
            .lock()
            .map_err(|_| io::Error::other("worker child lock poisoned"))?;
        child.kill()
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        let mut child = self
            .child
            .lock()
            .map_err(|_| io::Error::other("worker child lock poisoned"))?;
        child.try_wait()
    }

    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        let mut child = self
            .child
            .lock()
            .map_err(|_| io::Error::other("worker child lock poisoned"))?;
        child.wait()
    }

    pub fn exited(&mut self) -> bool {
        matches!(self.try_wait(), Ok(Some(_)) | Err(_))
    }
}

fn read_frame(stdout: &mut BufReader<ChildStdout>) -> io::Result<Vec<u8>> {
    let mut len_buf = [0u8; 4];
    stdout.read_exact(&mut len_buf)?;
    let len = u32::from_le_bytes(len_buf) as usize;
    if len == 0 || len > 512 * 1024 * 1024 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("bad frame length {len}"),
        ));
    }
    let mut frame = vec![0u8; len];
    stdout.read_exact(&mut frame)?;
    Ok(frame)
}

fn invalid(message: impl Into<String>) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, message.into())
}

/// Read frames until the final response for `id`, handing every progress frame to `on_progress`.
fn read_outcome(
    stdout: &mut BufReader<ChildStdout>,
    id: u64,
    on_progress: &mut dyn FnMut(RpcProgress),
) -> io::Result<RpcOutcome> {
    loop {
        let bytes = read_frame(stdout)?;
        let decoded: DecodedFrame = decode(&bytes).map_err(|e| invalid(e.to_string()))?;
        let is_progress = decoded.flags & FLAG_PROGRESS != 0;
        let is_response = decoded.flags & FLAG_RESPONSE != 0;
        if is_progress && !is_response {
            let progress: RpcProgress =
                from_value(&decoded.metadata).map_err(|e| invalid(e.to_string()))?;
            if progress.id != id {
                return Err(invalid(format!(
                    "progress id {} != request {id}",
                    progress.id
                )));
            }
            on_progress(progress);
            continue;
        }
        if !is_response {
            return Err(invalid(format!(
                "frame carries neither progress nor response (flags {:#x})",
                decoded.flags
            )));
        }
        let response: RpcResponse =
            from_value(&decoded.metadata).map_err(|e| invalid(e.to_string()))?;
        if response.id != id {
            return Err(invalid(format!(
                "response id {} != request {id}",
                response.id
            )));
        }
        let blobs = decoded.blobs.iter().map(OwnedBlob::from_blob).collect();
        return Ok(RpcOutcome { response, blobs });
    }
}

/// Outcome of a worker RPC: the structured response plus any raw blobs carried alongside it.
pub struct RpcOutcome {
    pub response: RpcResponse,
    pub blobs: Vec<OwnedBlob>,
}

impl RpcOutcome {
    pub fn ok(&self) -> bool {
        self.response.is_well_formed() && self.response.error.is_none()
    }
    pub fn error(&self) -> Option<&craft_protocol::rpc::RpcError> {
        self.response.error.as_ref()
    }
    /// Ground-truth `PrivateUsage` piggybacked by the worker on this response, if readable.
    pub fn private_bytes(&self) -> Option<u64> {
        self.response.private_bytes.filter(|b| *b > 0)
    }
}

/// Send `init` and return the ground-truth baseline (`PrivateUsage`) piggybacked on its response.
/// Never defaults an unreadable metric to zero (`AGENTS.md` §3.1).
pub fn init_worker(channel: &mut WorkerChannel) -> io::Result<u64> {
    let outcome = channel.call(method::INIT, vec![])?;
    if !outcome.ok() {
        return Err(invalid(format!("init failed: {:?}", outcome.error())));
    }
    outcome
        .private_bytes()
        .ok_or_else(|| invalid("init response carried no ground-truth private_bytes"))
}
