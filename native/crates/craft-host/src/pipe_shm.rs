//! Framed transport to a `craft-worker` child process.
//!
//! M1 uses the child's stdin/stdout as the byte channel: a `[u32 LE length][CraftFrame]` record.
//! This is the same framing on both sides (`craft-worker/src/main.rs`). The roadmap's >1 MiB
//! shared-memory fast path is an M2+ optimisation; correctness and the `< 8 ms` benchmark are met
//! with the pipe today, and the channel is a single struct so it can be swapped later.

use std::io::{self, BufReader, Read, Write};
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};

use craft_protocol::frame::{decode, DecodedFrame};
use craft_protocol::rpc::{method, RpcRequest, RpcResponse};

/// A running worker process with its framed channel.
pub struct WorkerChannel {
    child: Child,
    stdin: Option<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    /// Monotonic id for logs and hot-swap bookkeeping.
    pub generation: u64,
}

impl WorkerChannel {
    /// Spawn the given executable as an isolated worker. `generation` is assigned by the supervisor.
    pub fn spawn(exe: &std::path::Path, generation: u64) -> io::Result<Self> {
        let mut command = Command::new(exe);
        command.stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
        crate::job_object::configure_child(&mut command);
        let mut child = command.spawn()?;
        let stdin = child.stdin.take().ok_or_else(|| io::Error::other("worker stdin missing"))?;
        let stdout = child.stdout.take().ok_or_else(|| io::Error::other("worker stdout missing"))?;
        Ok(Self { child, stdin: Some(stdin), stdout: BufReader::new(stdout), generation })
    }

    pub fn pid(&self) -> u32 {
        self.child.id()
    }

    /// Write one length-prefixed frame.
    pub fn send(&mut self, frame: &[u8]) -> io::Result<()> {
        let stdin = self.stdin.as_mut().ok_or_else(|| io::Error::new(io::ErrorKind::BrokenPipe, "worker stdin closed"))?;
        stdin.write_all(&(frame.len() as u32).to_le_bytes())?;
        stdin.write_all(frame)?;
        stdin.flush()
    }

    /// Read one length-prefixed frame. EOF means the worker exited.
    pub fn recv(&mut self) -> io::Result<Vec<u8>> {
        let mut len_buf = [0u8; 4];
        self.stdout.read_exact(&mut len_buf)?;
        let len = u32::from_le_bytes(len_buf) as usize;
        if len == 0 || len > 512 * 1024 * 1024 {
            return Err(io::Error::new(io::ErrorKind::InvalidData, format!("bad frame length {len}")));
        }
        let mut frame = vec![0u8; len];
        self.stdout.read_exact(&mut frame)?;
        Ok(frame)
    }

    /// Build, send and decode one RPC with no raw blobs. Allocates the request id from `next_id`.
    pub fn call(&mut self, next_id: &mut u64, call_method: &str, args: Vec<rmpv::Value>) -> io::Result<RpcOutcome> {
        self.call_with_blobs(next_id, call_method, args, &[])
    }

    /// Build, send and decode one RPC carrying raw blobs (referenced from `args` by `$blob`
    /// markers). Allocates the request id from `next_id`.
    pub fn call_with_blobs(
        &mut self,
        next_id: &mut u64,
        call_method: &str,
        args: Vec<rmpv::Value>,
        request_blobs: &[craft_protocol::OwnedBlob],
    ) -> io::Result<RpcOutcome> {
        *next_id = next_id.wrapping_add(1);
        let id = *next_id;
        let request = RpcRequest { id, method: call_method.into(), args };
        let meta = craft_protocol::frame::to_value(&request)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        let frame = craft_protocol::frame::encode_owned(&meta, request_blobs, 0)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        self.send(&frame)?;
        let response_bytes = self.recv()?;
        let decoded: DecodedFrame = decode(&response_bytes)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        let response: RpcResponse = craft_protocol::frame::from_value(&decoded.metadata)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
        if response.id != id {
            return Err(io::Error::new(io::ErrorKind::InvalidData, format!("response id {} != request {id}", response.id)));
        }
        let blobs = decoded.blobs.iter().map(craft_protocol::OwnedBlob::from_blob).collect();
        Ok(RpcOutcome { response, blobs })
    }

    /// Close stdin so the worker sees EOF and exits cleanly; wait `wait_ms`, then force-kill.
    pub fn shutdown(&mut self, wait_ms: u64) -> io::Result<()> {
        self.stdin.take(); // dropping closes the pipe -> worker's read_exact hits EOF -> clean exit
        match wait_for_child(&mut self.child, wait_ms) {
            Ok(()) => Ok(()),
            Err(_) => self.kill(),
        }
    }

    pub fn kill(&mut self) -> io::Result<()> {
        self.child.kill()
    }

    pub fn try_wait(&mut self) -> io::Result<Option<std::process::ExitStatus>> {
        self.child.try_wait()
    }

    pub fn wait(&mut self) -> io::Result<std::process::ExitStatus> {
        self.child.wait()
    }

    pub fn exited(&mut self) -> bool {
        matches!(self.child.try_wait(), Ok(Some(_)) | Err(_))
    }
}

fn wait_for_child(child: &mut Child, wait_ms: u64) -> io::Result<()> {
    let start = std::time::Instant::now();
    while start.elapsed().as_millis() < wait_ms as u128 {
        if child.try_wait()?.is_some() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
    Err(io::Error::new(io::ErrorKind::TimedOut, "worker did not exit in time"))
}

/// Outcome of a worker RPC: the structured response plus any raw blobs carried alongside it.
pub struct RpcOutcome {
    pub response: RpcResponse,
    pub blobs: Vec<craft_protocol::OwnedBlob>,
}

impl RpcOutcome {
    pub fn ok(&self) -> bool {
        self.response.is_well_formed() && self.response.error.is_none()
    }
    pub fn error(&self) -> Option<&craft_protocol::rpc::RpcError> {
        self.response.error.as_ref()
    }
}

/// Send `init` then `memoryProbe` and assert the ground-truth baseline is > 0. Returns it.
pub fn init_worker(channel: &mut WorkerChannel, ids: &mut u64) -> io::Result<u64> {
    let outcome = channel.call(ids, method::INIT, vec![])?;
    if !outcome.ok() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "init failed"));
    }
    let mem = channel.call(ids, method::MEMORY_PROBE, vec![])?;
    let mem_map = match mem.response.result {
        Some(rmpv::Value::Map(m)) => m,
        _ => return Err(io::Error::new(io::ErrorKind::InvalidData, "memoryProbe had no map")),
    };
    let base = mem_map.iter()
        .find(|(k, _)| k.as_str() == Some("baseBytes"))
        .and_then(|(_, v)| v.as_u64())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "memoryProbe baseBytes missing"))?;
    // AGENTS.md §3.1: never silently default an unreadable metric to zero.
    if base == 0 {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "ground-truth baseBytes must be > 0"));
    }
    Ok(base)
}
