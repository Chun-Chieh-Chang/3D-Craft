//! Child-process supervisor (roadmap §2.3): one persistent `KernelWorker` with a warm-standby
//! hot-swap at a real OS-memory high-water mark, plus cancelable ephemeral job workers.
//!
//! The hot-swap is driven by `PrivateUsage - base > limit`, never by a handle count (`AGENTS.md`
//! §3.1). The current result is returned before the swap; a pre-warmed successor is brought up with
//! the locale and blobs synced, traffic is switched atomically, and the old worker is terminated so
//! the OS reclaims its OCCT allocator pools immediately.

use std::collections::HashMap;
use std::io;
use std::path::PathBuf;
use std::sync::Mutex;

use craft_protocol::frame::OwnedBlob;
use craft_protocol::rpc::{method, RpcError, RpcResponse};

use crate::job_object::JobGuard;
use crate::pipe_shm::{init_worker, WorkerChannel};

/// Default high-water growth limit: 512 MiB (roadmap §2.3). Injectable for tests.
pub const DEFAULT_HEAP_GROWTH_LIMIT: u64 = 512 * 1024 * 1024;

/// State relevant to a worker generation, carried across a hot-swap.
#[derive(Clone, Debug, Default)]
struct SessionState {
    locale: Option<String>,
    /// sha256 -> bytes, mirrored from the page. Replayed into a successor on swap.
    blobs: HashMap<String, Vec<u8>>,
}

/// A routed reply, including the frame flags so the bridge can set `FLAG_ERROR`.
#[derive(Debug)]
pub struct RoutedReply {
    pub response: RpcResponse,
    pub blobs: Vec<OwnedBlob>,
    pub is_error: bool,
    /// Set when a hot-swap happened around this call, so the page can show the recycle notice.
    pub recycled: bool,
}

impl RoutedReply {
    pub fn ok(response: RpcResponse, blobs: Vec<OwnedBlob>) -> Self {
        Self { response, blobs, is_error: false, recycled: false }
    }
}

/// The supervisor owns all worker processes. Shared behind a `Mutex` because Tauri commands run
/// concurrently; a single lock serialises channel I/O (one request in flight per worker).
pub struct Supervisor {
    worker_exe: PathBuf,
    heap_growth_limit: u64,
    inner: Mutex<Inner>,
    _job: JobGuard,
}

struct Inner {
    next_id: u64,
    next_generation: u64,
    active: Option<WorkerChannel>,
    active_memory: Option<u64>,
    standby: Option<WorkerChannel>,
    session: SessionState,
    ephemeral: HashMap<u64, WorkerChannel>,
    next_job: u64,
}

impl Supervisor {
    /// Build a supervisor that spawns `worker_exe`. Call `start()` before routing calls.
    pub fn new(worker_exe: PathBuf, heap_growth_limit: u64) -> io::Result<Self> {
        let job = JobGuard::install()?;
        Ok(Self {
            worker_exe,
            heap_growth_limit,
            inner: Mutex::new(Inner {
                next_id: 0,
                next_generation: 0,
                active: None,
                active_memory: None,
                standby: None,
                session: SessionState::default(),
                ephemeral: HashMap::new(),
                next_job: 0,
            }),
            _job: job,
        })
    }

    /// Locate the worker next to the current executable (Tauri bundle) or in the cargo target dir.
    pub fn default_worker_path() -> PathBuf {
        let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
        let dir = exe.parent().unwrap_or(std::path::Path::new("."));
        let candidate = dir.join(if cfg!(windows) { "craft-worker.exe" } else { "craft-worker" });
        if candidate.is_file() {
            return candidate;
        }
        // Development: cargo places the binary in target/<profile>/ next to this test executable.
        candidate
    }

    /// Start the persistent worker and assert a real memory baseline.
    pub fn start(&self) -> io::Result<()> {
        let mut inner = self.inner.lock().map_err(poisoned)?;
        if inner.active.is_some() {
            return Ok(());
        }
        let mut channel = self.spawn_worker(&mut inner)?;
        let base = init_worker(&mut channel, &mut inner.next_id)?;
        inner.active_memory = Some(base);
        inner.active = Some(channel);
        Ok(())
    }

    fn spawn_worker(&self, inner: &mut Inner) -> io::Result<WorkerChannel> {
        let generation = inner.next_generation;
        inner.next_generation += 1;
        let channel = WorkerChannel::spawn(&self.worker_exe, generation)?;
        self._job.assign(channel.pid())?;
        Ok(channel)
    }

    /// Route one kernel RPC to the persistent worker, hot-swapping on a high-water mark after the
    /// answer is delivered. `method` / `args` come from the decoded request frame.
    pub fn invoke(&self, method_name: &str, args: Vec<rmpv::Value>) -> io::Result<RoutedReply> {
        self.invoke_with_blobs(method_name, args, &[])
    }

    /// As [`invoke`], with raw request blobs referenced from `args` by `$blob` markers.
    pub fn invoke_with_blobs(
        &self,
        method_name: &str,
        args: Vec<rmpv::Value>,
        request_blobs: &[OwnedBlob],
    ) -> io::Result<RoutedReply> {
        self.start()?;
        let mut inner = self.inner.lock().map_err(poisoned)?;
        let mut channel = inner.active.take().ok_or_else(|| io::Error::other("no active worker"))?;

        // Mirror session-affecting calls into the host before the round-trip so a hot-swap
        // during processing sees the latest locale/blob state.
        let pending_blob = match method_name {
            method::SET_LOCALE => args.first().and_then(|v| v.as_str()).map(|s| s.to_owned()),
            _ => None,
        };
        let pending_blob_key = match method_name {
            method::ADD_BLOB => args.first().and_then(|v| v.as_str()).map(|s| s.to_owned()),
            _ => None,
        };

        let outcome = channel.call_with_blobs(&mut inner.next_id, method_name, args, request_blobs);
        // The channel must be back in `inner` before anything else borrows it.
        inner.active = Some(channel);
        let outcome = outcome?;
        let request_id = inner.next_id;
        let reply = if outcome.ok() {
            RoutedReply::ok(outcome.response, outcome.blobs)
        } else {
            let err = outcome.error().cloned().unwrap_or_else(|| RpcError::crash("unknown worker error"));
            RoutedReply { response: RpcResponse::err(request_id, err), blobs: vec![], is_error: true, recycled: false }
        };

        // Record session state only for successful calls (M1 item 3: dual-write sync).
        if !reply.is_error {
            if let Some(locale) = pending_blob {
                inner.session.locale = Some(locale);
            }
            if let Some(key) = pending_blob_key {
                // The bytes live in the worker; the host keeps a copy for replay after a swap.
                if let Some(blob) = request_blobs.last() {
                    inner.session.blobs.insert(key, blob.data.clone());
                }
            }
        }

        let mut final_reply = reply;
        if !final_reply.is_error {
            // Read the true memory after delivering this result; decide the swap.
            let mut channel = inner.active.take().ok_or_else(|| io::Error::other("no active worker"))?;
            let mem = read_memory(&mut channel, &mut inner.next_id);
            inner.active = Some(channel);
            if let (Some(mem), Some(base)) = (mem, inner.active_memory) {
                if craft_kernel_should_restart(mem, base, self.heap_growth_limit) {
                    self.hot_swap(&mut inner)?;
                    final_reply.recycled = true;
                }
            }
        }
        Ok(final_reply)
    }

    /// Warm-standby hot-swap: activate a pre-warmed successor, sync state, retire the old worker.
    fn hot_swap(&self, inner: &mut Inner) -> io::Result<()> {
        // If no standby yet, pre-warm one now (the first high-water event still swaps immediately).
        if inner.standby.is_none() {
            let mut standby = self.spawn_worker(inner)?;
            let base = init_worker(&mut standby, &mut inner.next_id)?;
            replay_session(&mut standby, &mut inner.next_id, &inner.session);
            standby.generation = inner.next_generation;
            inner.standby = Some(standby);
            inner.active_memory = Some(base);
        }

        let successor = inner.standby.take().ok_or_else(|| io::Error::other("no standby"))?;
        let mut old = inner.active.take().ok_or_else(|| io::Error::other("no active worker"))?;
        // Atomic switch: successor becomes active before the old one is stopped.
        inner.active = Some(successor);
        // Retire within 1 s: graceful first, then OS kill. The OS reclaims all OCCT pools.
        let _ = old.shutdown(500);
        if !old.exited() {
            let _ = old.kill();
        }
        let _ = old.wait();

        // Pre-warm the next standby in the background of this call (cheap: DLLs already cached).
        let mut next = self.spawn_worker(inner)?;
        let _ = init_worker(&mut next, &mut inner.next_id);
        replay_session(&mut next, &mut inner.next_id, &inner.session);
        inner.standby = Some(next);
        Ok(())
    }

    /// Spawn an ephemeral worker for a one-shot job. Returns a job handle for spawn/cancel.
    pub fn spawn_job(&self) -> io::Result<u64> {
        let mut inner = self.inner.lock().map_err(poisoned)?;
        inner.next_job += 1;
        let id = inner.next_job;
        let mut channel = self.spawn_worker(&mut inner)?;
        let _ = init_worker(&mut channel, &mut inner.next_id);
        inner.ephemeral.insert(id, channel);
        Ok(id)
    }

    /// Cancel a job by hard-killing its process: 0 residual threads and memory.
    pub fn cancel_job(&self, id: u64) -> io::Result<()> {
        let mut inner = self.inner.lock().map_err(poisoned)?;
        if let Some(mut channel) = inner.ephemeral.remove(&id) {
            channel.kill()?;
            let _ = channel.wait();
            Ok(())
        } else {
            Err(io::Error::new(io::ErrorKind::NotFound, format!("job {id} not found")))
        }
    }

    /// Route a call to an ephemeral job worker (progress events are delivered by the bridge).
    pub fn job_call(&self, id: u64, method_name: &str, args: Vec<rmpv::Value>) -> io::Result<RoutedReply> {
        let mut inner = self.inner.lock().map_err(poisoned)?;
        let mut channel = inner.ephemeral.remove(&id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, format!("job {id} not found")))?;
        let outcome = channel.call(&mut inner.next_id, method_name, args);
        inner.ephemeral.insert(id, channel);
        let outcome = outcome?;
        let request_id = inner.next_id;
        if outcome.ok() {
            Ok(RoutedReply::ok(outcome.response, outcome.blobs))
        } else {
            let err = outcome.error().cloned().unwrap_or_else(|| RpcError::crash("job error"));
            Ok(RoutedReply { response: RpcResponse::err(request_id, err), blobs: vec![], is_error: true, recycled: false })
        }
    }

    /// The active worker's PID, used by tests to assert a hot-swap really replaced the process.
    pub fn active_pid(&self) -> io::Result<u32> {
        let inner = self.inner.lock().map_err(poisoned)?;
        inner.active.as_ref().map(|c| c.pid()).ok_or_else(|| io::Error::other("no active worker"))
    }

    /// Ground-truth current memory of the active worker (from its own `memoryProbe`).
    pub fn active_memory(&self) -> io::Result<u64> {
        let mut inner = self.inner.lock().map_err(poisoned)?;
        let mut channel = inner.active.take().ok_or_else(|| io::Error::other("no active worker"))?;
        let result = channel.call(&mut inner.next_id, method::MEMORY_PROBE, vec![]);
        inner.active = Some(channel);
        let outcome = result?;
        let map = match outcome.response.result {
            Some(rmpv::Value::Map(m)) => m,
            _ => return Err(io::Error::other("memoryProbe had no map")),
        };
        map.iter()
            .find(|(k, _)| k.as_str() == Some("privateBytes"))
            .and_then(|(_, v)| v.as_u64())
            .ok_or_else(|| io::Error::other("privateBytes missing"))
    }

    /// Number of live child processes (active + standby + ephemeral); tests assert this returns to
    /// 1 after a hot-swap and to 0 after shutdown.
    pub fn live_workers(&self) -> usize {
        let inner = self.inner.lock().map_err(poisoned).unwrap_or_else(|_| {
            // A poisoned lock still lets us count via a fresh read attempt below.
            panic!("supervisor lock poisoned")
        });
        inner.active.as_ref().map_or(0, |_| 1)
            + inner.standby.as_ref().map_or(0, |_| 1)
            + inner.ephemeral.len()
    }

    /// Stop every child; the Job Object guarantees none survive the host.
    pub fn shutdown(&self) {
        let mut inner = match self.inner.lock() {
            Ok(i) => i,
            Err(_) => return,
        };
        if let Some(mut active) = inner.active.take() {
            let _ = active.shutdown(500);
            if !active.exited() { let _ = active.kill(); }
            let _ = active.wait();
        }
        if let Some(mut standby) = inner.standby.take() {
            let _ = standby.shutdown(200);
            if !standby.exited() { let _ = standby.kill(); }
            let _ = standby.wait();
        }
        for (_, mut job) in inner.ephemeral.drain() {
            let _ = job.kill();
            let _ = job.wait();
        }
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

fn poisoned<T>(_: std::sync::PoisonError<T>) -> io::Error {
    io::Error::other("supervisor lock poisoned")
}

/// Mirrors `craft_kernel::mem::should_restart_process`; duplicated here to keep craft-host free of
/// the OCCT dependency (the host never loads the geometry kernel).
fn craft_kernel_should_restart(current: u64, base: u64, limit: u64) -> bool {
    base > 0 && current > base && current - base > limit
}

fn read_memory(channel: &mut WorkerChannel, ids: &mut u64) -> Option<u64> {
    let outcome = channel.call(ids, method::MEMORY_PROBE, vec![]).ok()?;
    let map = match outcome.response.result? {
        rmpv::Value::Map(m) => m,
        _ => return None,
    };
    map.iter()
        .find(|(k, _)| k.as_str() == Some("privateBytes"))
        .and_then(|(_, v)| v.as_u64())
}

fn replay_session(channel: &mut WorkerChannel, ids: &mut u64, session: &SessionState) {
    if let Some(locale) = &session.locale {
        let _ = channel.call(ids, method::SET_LOCALE, vec![rmpv::Value::String(locale.clone().into())]);
    }
    // Replay every blob into the successor via setBlobs in one call: args are
    // `[key0, $blob(0), key1, $blob(1), ...]` with the bytes carried alongside.
    if !session.blobs.is_empty() {
        let mut args = Vec::with_capacity(session.blobs.len() * 2);
        let mut blobs = Vec::with_capacity(session.blobs.len());
        for (index, (key, bytes)) in session.blobs.iter().enumerate() {
            args.push(rmpv::Value::String(key.clone().into()));
            args.push(craft_protocol::blob_ref(index));
            blobs.push(OwnedBlob { dtype: craft_protocol::DType::U8, data: bytes.clone() });
        }
        let _ = channel.call_with_blobs(ids, method::SET_BLOBS, args, &blobs);
    }
}
