//! Child-process supervisor (roadmap §2.3): one persistent `KernelWorker` with a warm-standby
//! hot-swap at a real OS-memory high-water mark, plus cancelable ephemeral job workers.
//!
//! Design rules implemented here (M1b item 3, review 2026-12-20):
//! - **Ground truth only**: growth is `PrivateUsage - base > limit`, where `PrivateUsage` is
//!   piggybacked on every worker response (`RpcResponse.private_bytes`) — no extra `memoryProbe`
//!   round trip per call. `base` is re-measured after session replay, so resident session state
//!   (locale, blobs, retained parts) is never mistaken for a leak.
//! - **Reply first, swap after**: crossing the high-water mark marks the reply `recycled` and
//!   schedules the swap on a background thread; the reply is never blocked by spawn, replay or
//!   the old worker's shutdown.
//! - **A warm standby always exists**: a pre-warmed worker with the session replayed is kept
//!   ready, and session changes are mirrored into it as they happen.
//! - **No global lock across pipe I/O**: the supervisor state lock only guards the routing table
//!   and session mirror. Each worker has its own channel mutex; `cancel_job` and
//!   `cancel_active` kill a process through a lock-free [`WorkerKiller`] handle, so a cancel
//!   lands while a job or rebuild is running.
//! - **Crashes resurrect**: a dead active worker is discarded and replaced (standby promotion or
//!   fresh spawn + session replay), never put back into `active`.
//! - **Swap budget**: at most `swap_budget` swaps per session state; beyond that the supervisor
//!   stops recycling and reports `swap_exhausted` (mirrors the page's `recycledFor`, ADR 0271).

use std::collections::HashMap;
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, TryLockError};
use std::thread;
use std::time::{Duration, Instant};

use craft_protocol::frame::{as_blob_ref, blob_ref, DType, OwnedBlob};
use craft_protocol::rpc::{method, RpcError, RpcProgress, RpcResponse};

use crate::job_object::JobGuard;
use crate::pipe_shm::{init_worker, RpcOutcome, WorkerChannel, WorkerKiller};

/// Default high-water growth limit: 512 MiB (roadmap §2.3). Injectable for tests.
pub const DEFAULT_HEAP_GROWTH_LIMIT: u64 = 512 * 1024 * 1024;
/// Hot-swaps allowed for one session state before recycling stops and is reported.
pub const DEFAULT_SWAP_BUDGET: u32 = 3;

/// Session state that must survive a hot-swap, owned by the host (roadmap §1.2 / §2.3).
#[derive(Clone, Debug, Default)]
struct SessionState {
    version: u64,
    locale: Option<String>,
    /// sha256 -> bytes, mirrored from the page (`setBlobs` / `addBlob` / `removeBlobs`).
    blobs: HashMap<String, Arc<Vec<u8>>>,
    /// Part keys kept by `retainParts` (`Some` once the page has called it).
    retained_parts: Option<Vec<String>>,
}

/// A routed reply, including the frame flags so the bridge can set `FLAG_ERROR`.
#[derive(Debug)]
pub struct RoutedReply {
    pub response: RpcResponse,
    pub blobs: Vec<OwnedBlob>,
    pub is_error: bool,
    /// Set when this call crossed the high-water mark and a background hot-swap was scheduled.
    pub recycled: bool,
    /// Set when the swap budget was exhausted: recycling stopped and the host reported it.
    pub swap_exhausted: bool,
}

impl RoutedReply {
    pub fn ok(response: RpcResponse, blobs: Vec<OwnedBlob>) -> Self {
        Self {
            response,
            blobs,
            is_error: false,
            recycled: false,
            swap_exhausted: false,
        }
    }
    fn error(response: RpcResponse) -> Self {
        Self {
            response,
            blobs: vec![],
            is_error: true,
            recycled: false,
            swap_exhausted: false,
        }
    }
}

/// One worker process and its channel. Cheap to clone through `Arc`; the channel mutex is held
/// only for the duration of one RPC.
struct WorkerSlot {
    generation: u64,
    pid: u32,
    killer: WorkerKiller,
    channel: Mutex<WorkerChannel>,
    /// Ground-truth `PrivateUsage` observed on the most recent response.
    memory: AtomicU64,
    /// Growth baseline: post-init, re-measured after session replay.
    base: AtomicU64,
    /// Session version this worker has been synced to.
    synced_version: AtomicU64,
    /// Set when the slot is retired, crashed or cancelled.
    dead: AtomicBool,
    /// Set when the process was killed on purpose (`cancel_job` / `cancel_active`).
    cancelled: AtomicBool,
}

impl WorkerSlot {
    fn is_dead(&self) -> bool {
        self.dead.load(Ordering::SeqCst)
    }

    fn memory(&self) -> u64 {
        self.memory.load(Ordering::SeqCst)
    }

    fn base(&self) -> u64 {
        self.base.load(Ordering::SeqCst)
    }

    fn synced_version(&self) -> u64 {
        self.synced_version.load(Ordering::SeqCst)
    }

    fn should_restart(&self, limit: u64) -> bool {
        should_restart(self.memory(), self.base(), limit)
    }

    /// Send one RPC on this worker's channel and record the piggybacked memory figure.
    fn call(
        &self,
        method_name: &str,
        args: Vec<rmpv::Value>,
        blobs: &[OwnedBlob],
        on_progress: &mut dyn FnMut(RpcProgress),
    ) -> io::Result<RpcOutcome> {
        let mut channel = self
            .channel
            .lock()
            .map_err(|_| io::Error::other("worker channel lock poisoned"))?;
        let outcome = channel.call_streaming(method_name, args, blobs, on_progress);
        match &outcome {
            Ok(out) => {
                if let Some(bytes) = out.private_bytes() {
                    self.memory.store(bytes, Ordering::SeqCst);
                }
            }
            Err(_) => self.dead.store(true, Ordering::SeqCst),
        }
        outcome
    }

    /// Graceful shutdown, then OS kill. Never blocks longer than `wait_ms` on an in-flight call.
    fn retire(&self, wait_ms: u64) {
        self.dead.store(true, Ordering::SeqCst);
        let deadline = Instant::now() + Duration::from_millis(wait_ms);
        loop {
            match self.channel.try_lock() {
                Ok(mut channel) => {
                    let _ = channel.shutdown(500);
                    if !channel.exited() {
                        let _ = channel.kill();
                    }
                    let _ = channel.wait();
                    return;
                }
                Err(TryLockError::Poisoned(_)) => {
                    self.killer.kill_and_wait();
                    return;
                }
                Err(TryLockError::WouldBlock) => {
                    if Instant::now() >= deadline {
                        self.killer.kill_and_wait();
                        return;
                    }
                    thread::sleep(Duration::from_millis(10));
                }
            }
        }
    }

    /// Hard-kill without touching the channel lock: safe while a call is in flight.
    fn kill_now(&self) {
        self.dead.store(true, Ordering::SeqCst);
        self.killer.kill_and_wait();
    }
}

/// The supervisor owns all worker processes. Cloning the inner `Arc` into background threads is
/// how swaps and standby pre-warming run without holding any lock across pipe I/O.
pub struct Supervisor {
    shared: Arc<Shared>,
}

struct Shared {
    worker_exe: PathBuf,
    heap_growth_limit: u64,
    state: Mutex<Inner>,
    _job: JobGuard,
}

struct Inner {
    next_generation: u64,
    active: Option<Arc<WorkerSlot>>,
    standby: Option<Arc<WorkerSlot>>,
    session: SessionState,
    ephemeral: HashMap<u64, Arc<WorkerSlot>>,
    next_job: u64,
    swap_in_progress: bool,
    standby_warming: bool,
    swaps: u32,
    swap_budget: u32,
    swap_suspended: bool,
    shutting_down: bool,
}

enum SwapDecision {
    None,
    Scheduled,
    BudgetExhausted,
}

impl Supervisor {
    /// Build a supervisor that spawns `worker_exe`. Call `start()` before routing calls.
    pub fn new(worker_exe: PathBuf, heap_growth_limit: u64) -> io::Result<Self> {
        Self::new_with_swap_budget(worker_exe, heap_growth_limit, DEFAULT_SWAP_BUDGET)
    }

    /// As [`new`], with an explicit hot-swap budget (tests inject a small budget).
    pub fn new_with_swap_budget(
        worker_exe: PathBuf,
        heap_growth_limit: u64,
        swap_budget: u32,
    ) -> io::Result<Self> {
        let job = JobGuard::install()?;
        Ok(Self {
            shared: Arc::new(Shared {
                worker_exe,
                heap_growth_limit,
                state: Mutex::new(Inner {
                    next_generation: 0,
                    active: None,
                    standby: None,
                    session: SessionState::default(),
                    ephemeral: HashMap::new(),
                    next_job: 0,
                    swap_in_progress: false,
                    standby_warming: false,
                    swaps: 0,
                    swap_budget,
                    swap_suspended: false,
                    shutting_down: false,
                }),
                _job: job,
            }),
        })
    }

    /// Locate the worker next to the current executable (Tauri bundle) or in the cargo target dir.
    pub fn default_worker_path() -> PathBuf {
        let exe = std::env::current_exe().unwrap_or_else(|_| PathBuf::from("."));
        let dir = exe.parent().unwrap_or(std::path::Path::new("."));
        let candidate = dir.join(if cfg!(windows) {
            "craft-worker.exe"
        } else {
            "craft-worker"
        });
        if candidate.is_file() {
            return candidate;
        }
        // Development: cargo places the binary in target/<profile>/ next to this test executable.
        candidate
    }

    /// Start the persistent worker (idempotent) and pre-warm a standby in the background.
    pub fn start(&self) -> io::Result<()> {
        self.shared.ensure_started()
    }

    /// Route one kernel RPC to the persistent worker, hot-swapping on a high-water mark after the
    /// answer is delivered.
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
        self.invoke_with_progress(method_name, args, request_blobs, &mut |_| {})
    }

    /// As [`invoke_with_blobs`], delivering any progress frames that precede the answer.
    pub fn invoke_with_progress(
        &self,
        method_name: &str,
        args: Vec<rmpv::Value>,
        request_blobs: &[OwnedBlob],
        on_progress: &mut dyn FnMut(RpcProgress),
    ) -> io::Result<RoutedReply> {
        self.shared
            .invoke_with_progress(method_name, args, request_blobs, on_progress)
    }

    /// Cancel the persistent worker's current process (OCCT cannot be interrupted). Does not take
    /// the supervisor state lock, so it lands while a rebuild is running; the worker is replaced
    /// immediately afterwards.
    pub fn cancel_active(&self) -> io::Result<()> {
        self.shared.cancel_active()
    }

    /// Spawn an ephemeral worker for a one-shot job. Returns a job handle for spawn/cancel.
    pub fn spawn_job(&self) -> io::Result<u64> {
        self.shared.spawn_job()
    }

    /// Cancel a job by hard-killing its process: 0 residual threads and memory. Succeeds while the
    /// job is still running (`job_call` does not hold the supervisor lock).
    pub fn cancel_job(&self, id: u64) -> io::Result<()> {
        self.shared.cancel_job(id)
    }

    /// Route a call to an ephemeral job worker.
    pub fn job_call(
        &self,
        id: u64,
        method_name: &str,
        args: Vec<rmpv::Value>,
    ) -> io::Result<RoutedReply> {
        self.job_call_with_progress(id, method_name, args, &[], &mut |_| {})
    }

    /// As [`job_call`], forwarding raw request blobs and progress frames.
    pub fn job_call_with_progress(
        &self,
        id: u64,
        method_name: &str,
        args: Vec<rmpv::Value>,
        blobs: &[OwnedBlob],
        on_progress: &mut dyn FnMut(RpcProgress),
    ) -> io::Result<RoutedReply> {
        self.shared
            .job_call_with_progress(id, method_name, args, blobs, on_progress)
    }

    /// The active worker's PID, used by tests to assert a hot-swap really replaced the process.
    pub fn active_pid(&self) -> io::Result<u32> {
        Ok(self.shared.active_slot()?.pid)
    }

    /// The pre-warmed standby's PID, if one is ready (tests assert a warm standby exists at rest).
    pub fn standby_pid(&self) -> io::Result<u32> {
        let state = self.shared.lock_state()?;
        state
            .standby
            .as_ref()
            .filter(|s| !s.is_dead())
            .map(|s| s.pid)
            .ok_or_else(|| io::Error::other("no standby worker"))
    }

    /// An ephemeral job worker's PID, if the job exists.
    pub fn job_pid(&self, id: u64) -> io::Result<u32> {
        let state = self.shared.lock_state()?;
        state
            .ephemeral
            .get(&id)
            .map(|s| s.pid)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, format!("job {id} not found")))
    }

    /// Ground-truth memory of the active worker as piggybacked on its latest response (no round
    /// trip).
    pub fn active_memory(&self) -> io::Result<u64> {
        let memory = self.shared.active_slot()?.memory();
        if memory == 0 {
            return Err(io::Error::other(
                "active worker has reported no memory figure yet",
            ));
        }
        Ok(memory)
    }

    /// Number of live child processes (active + standby + ephemeral); tests assert this returns to
    /// 0 after shutdown.
    pub fn live_workers(&self) -> usize {
        match self.shared.state.lock() {
            Ok(inner) => {
                inner
                    .active
                    .as_ref()
                    .map_or(0, |s| if s.is_dead() { 0 } else { 1 })
                    + inner
                        .standby
                        .as_ref()
                        .map_or(0, |s| if s.is_dead() { 0 } else { 1 })
                    + inner.ephemeral.len()
            }
            Err(_) => 0,
        }
    }

    /// Stop every child; the Job Object guarantees none survive the host.
    pub fn shutdown(&self) {
        self.shared.shutdown();
    }
}

impl Drop for Supervisor {
    fn drop(&mut self) {
        self.shutdown();
    }
}

impl Shared {
    fn lock_state(&self) -> io::Result<MutexGuard<'_, Inner>> {
        self.state
            .lock()
            .map_err(|_| io::Error::other("supervisor lock poisoned"))
    }

    fn active_slot(&self) -> io::Result<Arc<WorkerSlot>> {
        self.lock_state()?
            .active
            .clone()
            .ok_or_else(|| io::Error::other("no active worker"))
    }

    fn next_generation(&self) -> io::Result<u64> {
        let mut state = self.lock_state()?;
        let generation = state.next_generation;
        state.next_generation += 1;
        Ok(generation)
    }

    /// Spawn one worker, assign it to the Job Object and run `init` (returns its post-init
    /// baseline from the piggybacked `PrivateUsage`).
    fn spawn_slot(&self) -> io::Result<Arc<WorkerSlot>> {
        let generation = self.next_generation()?;
        let mut channel = WorkerChannel::spawn(&self.worker_exe, generation)?;
        if let Err(e) = self._job.assign(channel.pid()) {
            let _ = channel.kill();
            let _ = channel.wait();
            return Err(e);
        }
        let killer = channel.killer();
        let pid = channel.pid();
        let base = match init_worker(&mut channel) {
            Ok(base) => base,
            Err(e) => {
                let _ = channel.kill();
                let _ = channel.wait();
                return Err(e);
            }
        };
        Ok(Arc::new(WorkerSlot {
            generation,
            pid,
            killer,
            channel: Mutex::new(channel),
            memory: AtomicU64::new(base),
            base: AtomicU64::new(base),
            synced_version: AtomicU64::new(0),
            dead: AtomicBool::new(false),
            cancelled: AtomicBool::new(false),
        }))
    }

    fn ensure_started(self: &Arc<Self>) -> io::Result<()> {
        if let Ok(state) = self.lock_state() {
            if state.active.is_some() {
                return Ok(());
            }
            if state.shutting_down {
                return Err(io::Error::other("supervisor is shut down"));
            }
        }
        // Spawn outside the state lock: init_worker is a pipe round trip.
        let slot = self.spawn_slot()?;
        let mut state = self.lock_state()?;
        if state.active.is_none() && !state.shutting_down {
            state.active = Some(Arc::clone(&slot));
            drop(state);
            self.ensure_standby_async();
            return Ok(());
        }
        let shutting_down = state.shutting_down;
        drop(state);
        slot.retire(100);
        if shutting_down {
            return Err(io::Error::other("supervisor is shut down"));
        }
        Ok(())
    }

    fn invoke_with_progress(
        self: &Arc<Self>,
        method_name: &str,
        args: Vec<rmpv::Value>,
        request_blobs: &[OwnedBlob],
        on_progress: &mut dyn FnMut(RpcProgress),
    ) -> io::Result<RoutedReply> {
        self.ensure_started()?;
        let slot = self.active_slot()?;
        let mirror_args = if is_session_method(method_name) {
            Some(args.clone())
        } else {
            None
        };

        match slot.call(method_name, args, request_blobs, on_progress) {
            Ok(outcome) => {
                let mut reply = reply_from_outcome(outcome);
                if !reply.is_error {
                    if let Some(mirror_args) = mirror_args {
                        self.mirror_session(&slot, method_name, &mirror_args, request_blobs);
                    }
                    match self.maybe_schedule_swap(&slot) {
                        SwapDecision::Scheduled => reply.recycled = true,
                        SwapDecision::BudgetExhausted => reply.swap_exhausted = true,
                        SwapDecision::None => {}
                    }
                }
                Ok(reply)
            }
            Err(e) => {
                let cancelled = slot.cancelled.load(Ordering::SeqCst);
                self.replace_after_failure(&slot);
                let err = if cancelled {
                    RpcError::crash(format!("worker cancelled: {e}")).with_code("cancelled")
                } else {
                    RpcError::crash(format!("worker exited: {e}"))
                };
                Ok(RoutedReply::error(RpcResponse::err(0, err)))
            }
        }
    }

    /// Mirror a successful session-affecting call into the host session and into every other
    /// worker slot (the standby, and a successor that took over while the call was in flight).
    fn mirror_session(
        self: &Arc<Self>,
        called: &Arc<WorkerSlot>,
        method_name: &str,
        args: &[rmpv::Value],
        blobs: &[OwnedBlob],
    ) {
        let (version, active, standby) = {
            let mut state = match self.lock_state() {
                Ok(s) => s,
                Err(_) => return,
            };
            if !apply_session_change(&mut state.session, method_name, args, blobs) {
                return;
            }
            state.session.version = state.session.version.wrapping_add(1);
            // A session change is a new state generation: the swap budget starts over.
            state.swaps = 0;
            state.swap_suspended = false;
            (
                state.session.version,
                state.active.clone(),
                state.standby.clone(),
            )
        };

        let push = |target: &Arc<WorkerSlot>| {
            if target.is_dead() {
                return;
            }
            let mut sink = |_p: RpcProgress| {};
            match target.call(method_name, args.to_vec(), blobs, &mut sink) {
                Ok(out) if out.ok() => target.synced_version.store(version, Ordering::SeqCst),
                _ => target.dead.store(true, Ordering::SeqCst),
            }
        };
        if let Some(active) = active {
            if Arc::ptr_eq(&active, called) {
                active.synced_version.store(version, Ordering::SeqCst);
            } else {
                push(&active);
            }
        }
        if let Some(standby) = standby {
            push(&standby);
        }
    }

    /// Decide whether this call crossed the high-water mark and, if so, schedule the swap on a
    /// background thread. Returns immediately; the caller's reply is never blocked.
    fn maybe_schedule_swap(self: &Arc<Self>, slot: &Arc<WorkerSlot>) -> SwapDecision {
        let mut state = match self.lock_state() {
            Ok(s) => s,
            Err(_) => return SwapDecision::None,
        };
        if state.shutting_down || state.swap_suspended {
            return SwapDecision::None;
        }
        let is_active = state
            .active
            .as_ref()
            .map(|a| Arc::ptr_eq(a, slot))
            .unwrap_or(false);
        if !is_active || !slot.should_restart(self.heap_growth_limit) {
            return SwapDecision::None;
        }
        if state.swaps >= state.swap_budget {
            state.swap_suspended = true;
            eprintln!(
                "craft-host: hot-swap budget {} exhausted for this session; keeping the worker",
                state.swap_budget
            );
            return SwapDecision::BudgetExhausted;
        }
        if state.swap_in_progress {
            return SwapDecision::None;
        }
        state.swap_in_progress = true;
        drop(state);
        let shared = Arc::clone(self);
        thread::spawn(move || shared.finish_swap());
        SwapDecision::Scheduled
    }

    fn finish_swap(self: &Arc<Self>) {
        if let Err(e) = self.do_swap() {
            eprintln!("craft-host: hot-swap failed: {e}");
        }
        if let Ok(mut state) = self.lock_state() {
            state.swap_in_progress = false;
        }
        self.ensure_standby_async();
    }

    /// Background half of the hot-swap: take the warm standby (or build one), make sure it has the
    /// latest session, switch atomically, then retire the old worker.
    fn do_swap(self: &Arc<Self>) -> io::Result<()> {
        let existing = match self.lock_state() {
            Ok(mut state) => state.standby.take(),
            Err(_) => None,
        };
        let slot = match existing {
            Some(s) if !s.is_dead() => s,
            Some(s) => {
                s.retire(100);
                self.build_slot_with_session()?
            }
            None => self.build_slot_with_session()?,
        };

        for _ in 0..4 {
            let session = { self.lock_state()?.session.clone() };
            if slot.synced_version() != session.version {
                if let Err(e) = self.replay_session(&slot, &session) {
                    slot.retire(100);
                    return Err(e);
                }
                slot.synced_version.store(session.version, Ordering::SeqCst);
            }
            let mut state = self.lock_state()?;
            if state.shutting_down {
                drop(state);
                slot.retire(100);
                return Ok(());
            }
            if state.session.version != session.version {
                // A session change landed while we were replaying; replay the newer state.
                drop(state);
                continue;
            }
            state.swaps = state.swaps.wrapping_add(1);
            let old = state.active.replace(Arc::clone(&slot));
            drop(state);
            eprintln!(
                "craft-host: hot-swapped to worker generation {} (pid {})",
                slot.generation, slot.pid
            );
            // Retire the old worker off every lock: graceful shutdown, then OS kill. The OS
            // reclaims its OCCT allocator pools.
            if let Some(old) = old {
                old.retire(500);
            }
            return Ok(());
        }
        slot.retire(100);
        Err(io::Error::other("session kept changing during hot-swap"))
    }

    /// Replace a failed (crashed / cancelled) active slot: promote the warm standby, or spawn a
    /// fresh worker with the session replayed so the next call works.
    fn replace_after_failure(self: &Arc<Self>, failed: &Arc<WorkerSlot>) {
        let mut promoted: Option<Arc<WorkerSlot>> = None;
        let mut need_fresh = false;
        {
            let mut state = match self.lock_state() {
                Ok(s) => s,
                Err(_) => return,
            };
            let is_active = state
                .active
                .as_ref()
                .map(|a| Arc::ptr_eq(a, failed))
                .unwrap_or(false);
            if !is_active {
                return;
            }
            if state.shutting_down {
                state.active = None;
                return;
            }
            match state.standby.take().filter(|s| !s.is_dead()) {
                Some(successor) => {
                    state.active = Some(Arc::clone(&successor));
                    promoted = Some(successor);
                }
                None => {
                    state.active = None;
                    need_fresh = true;
                }
            }
        }
        failed.kill_now();

        if let Some(successor) = promoted {
            let (session, synced) = match self.lock_state() {
                Ok(state) => (state.session.clone(), successor.synced_version()),
                Err(_) => return,
            };
            if synced != session.version {
                if let Err(e) = self.replay_session(&successor, &session) {
                    eprintln!("craft-host: session replay on promoted worker failed: {e}");
                }
                successor
                    .synced_version
                    .store(session.version, Ordering::SeqCst);
            }
            self.ensure_standby_async();
        } else if need_fresh {
            match self.build_slot_with_session() {
                Ok(slot) => {
                    let installed = match self.lock_state() {
                        Ok(mut state) => {
                            if state.active.is_none() && !state.shutting_down {
                                state.active = Some(Arc::clone(&slot));
                                true
                            } else {
                                false
                            }
                        }
                        Err(_) => false,
                    };
                    if installed {
                        self.ensure_standby_async();
                    } else {
                        slot.retire(100);
                    }
                }
                Err(e) => eprintln!("craft-host: respawn after failure failed: {e}"),
            }
        }
    }

    /// Spawn a worker with `init` done and the current session replayed; baseline is re-measured
    /// after replay. Retries if the session changes while it is being built.
    fn build_slot_with_session(&self) -> io::Result<Arc<WorkerSlot>> {
        for _ in 0..4 {
            let session = { self.lock_state()?.session.clone() };
            let slot = self.spawn_slot()?;
            if let Err(e) = self.replay_session(&slot, &session) {
                slot.retire(100);
                return Err(e);
            }
            slot.synced_version.store(session.version, Ordering::SeqCst);
            let state = self.lock_state()?;
            if state.session.version == session.version {
                return Ok(slot);
            }
            drop(state);
            slot.retire(100);
        }
        Err(io::Error::other(
            "session kept changing while building a worker",
        ))
    }

    /// Keep one pre-warmed standby (init done, session replayed) ready at all times.
    fn ensure_standby_async(self: &Arc<Self>) {
        {
            let mut state = match self.lock_state() {
                Ok(s) => s,
                Err(_) => return,
            };
            if state.standby.is_some()
                || state.standby_warming
                || state.swap_in_progress
                || state.shutting_down
                || state.active.is_none()
            {
                return;
            }
            state.standby_warming = true;
        }
        let shared = Arc::clone(self);
        thread::spawn(move || {
            let result = shared.build_slot_with_session();
            let mut state = match shared.lock_state() {
                Ok(s) => s,
                Err(_) => return,
            };
            state.standby_warming = false;
            if state.shutting_down || state.swap_in_progress {
                drop(state);
                if let Ok(slot) = result {
                    slot.retire(100);
                }
                return;
            }
            match result {
                Ok(slot) => {
                    if state.standby.is_none() {
                        state.standby = Some(slot);
                    } else {
                        drop(state);
                        slot.retire(100);
                    }
                }
                Err(e) => eprintln!("craft-host: standby pre-warm failed: {e}"),
            }
        });
    }

    fn replay_session(&self, slot: &WorkerSlot, session: &SessionState) -> io::Result<()> {
        let mut sink = |_p: RpcProgress| {};
        if let Some(locale) = &session.locale {
            let out = slot.call(
                method::SET_LOCALE,
                vec![rmpv::Value::String(locale.clone().into())],
                &[],
                &mut sink,
            )?;
            expect_ok(out, "replay setLocale")?;
        }
        if !session.blobs.is_empty() {
            // One setBlobs call: args are `[key0, $blob(0), key1, $blob(1), ...]` with the bytes
            // carried alongside.
            let mut args = Vec::with_capacity(session.blobs.len() * 2);
            let mut blobs = Vec::with_capacity(session.blobs.len());
            for (index, (key, bytes)) in session.blobs.iter().enumerate() {
                args.push(rmpv::Value::String(key.clone().into()));
                args.push(blob_ref(index));
                blobs.push(OwnedBlob {
                    dtype: DType::U8,
                    data: bytes.as_ref().clone(),
                });
            }
            let out = slot.call(method::SET_BLOBS, args, &blobs, &mut sink)?;
            expect_ok(out, "replay setBlobs")?;
        }
        if let Some(keys) = &session.retained_parts {
            let args = keys
                .iter()
                .map(|k| rmpv::Value::String(k.clone().into()))
                .collect();
            let out = slot.call(method::RETAIN_PARTS, args, &[], &mut sink)?;
            expect_ok(out, "replay retainParts")?;
        }
        // Baseline is re-measured after replay: resident session state is not growth.
        slot.base.store(slot.memory(), Ordering::SeqCst);
        Ok(())
    }

    fn spawn_job(self: &Arc<Self>) -> io::Result<u64> {
        let slot = self.spawn_slot()?;
        let mut state = self.lock_state()?;
        state.next_job += 1;
        let id = state.next_job;
        state.ephemeral.insert(id, slot);
        Ok(id)
    }

    fn cancel_job(&self, id: u64) -> io::Result<()> {
        let slot = {
            let mut state = self.lock_state()?;
            state.ephemeral.remove(&id).ok_or_else(|| {
                io::Error::new(io::ErrorKind::NotFound, format!("job {id} not found"))
            })?
        };
        // No supervisor lock is held here, and the kill does not wait for the in-flight call:
        // cancellation lands while the job is running.
        slot.cancelled.store(true, Ordering::SeqCst);
        slot.kill_now();
        Ok(())
    }

    fn job_call_with_progress(
        &self,
        id: u64,
        method_name: &str,
        args: Vec<rmpv::Value>,
        blobs: &[OwnedBlob],
        on_progress: &mut dyn FnMut(RpcProgress),
    ) -> io::Result<RoutedReply> {
        let slot = {
            let state = self.lock_state()?;
            state.ephemeral.get(&id).cloned().ok_or_else(|| {
                io::Error::new(io::ErrorKind::NotFound, format!("job {id} not found"))
            })?
        };
        // The state lock is not held across the call, so the resident worker and `cancel_job`
        // keep working while this job runs.
        match slot.call(method_name, args, blobs, on_progress) {
            Ok(outcome) => Ok(reply_from_outcome(outcome)),
            Err(e) => {
                let cancelled = slot.cancelled.load(Ordering::SeqCst);
                {
                    let mut state = self.lock_state()?;
                    let same = state
                        .ephemeral
                        .get(&id)
                        .map(|cur| Arc::ptr_eq(cur, &slot))
                        .unwrap_or(false);
                    if same {
                        state.ephemeral.remove(&id);
                    }
                }
                slot.kill_now();
                let err = if cancelled {
                    RpcError::job_stopped("cancelled")
                } else {
                    RpcError::job_stopped("crashed").with_params(rmpv::Value::from(e.to_string()))
                };
                Ok(RoutedReply::error(RpcResponse::err(0, err)))
            }
        }
    }

    fn cancel_active(self: &Arc<Self>) -> io::Result<()> {
        let slot = self.active_slot()?;
        slot.cancelled.store(true, Ordering::SeqCst);
        // Kill without the state lock and without waiting for the channel mutex.
        slot.kill_now();
        // Put a working worker in its place right away so the next call succeeds.
        self.replace_after_failure(&slot);
        Ok(())
    }

    fn shutdown(&self) {
        let (active, standby, jobs) = {
            let mut state = match self.state.lock() {
                Ok(s) => s,
                Err(_) => return,
            };
            state.shutting_down = true;
            (
                state.active.take(),
                state.standby.take(),
                std::mem::take(&mut state.ephemeral),
            )
        };
        for slot in jobs.into_values() {
            slot.kill_now();
        }
        if let Some(slot) = active {
            slot.retire(500);
        }
        if let Some(slot) = standby {
            slot.retire(200);
        }
        // Wait for an in-flight standby pre-warm to notice `shutting_down` and retire its worker,
        // so no process outlives `shutdown()`.
        let deadline = Instant::now() + Duration::from_millis(3000);
        loop {
            let warming = match self.state.lock() {
                Ok(s) => s.standby_warming,
                Err(_) => false,
            };
            if !warming || Instant::now() >= deadline {
                break;
            }
            thread::sleep(Duration::from_millis(10));
        }
    }
}

fn reply_from_outcome(outcome: RpcOutcome) -> RoutedReply {
    if outcome.ok() {
        RoutedReply::ok(outcome.response, outcome.blobs)
    } else {
        let err = outcome
            .error()
            .cloned()
            .unwrap_or_else(|| RpcError::crash("unknown worker error"));
        RoutedReply::error(RpcResponse::err(outcome.response.id, err))
    }
}

fn expect_ok(outcome: RpcOutcome, what: &str) -> io::Result<()> {
    if outcome.ok() {
        Ok(())
    } else {
        Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{what} failed: {:?}", outcome.error()),
        ))
    }
}

/// Mirrors `craft_kernel::mem::should_restart_process`; duplicated here to keep craft-host free of
/// the OCCT dependency (the host never loads the geometry kernel).
fn should_restart(current: u64, base: u64, limit: u64) -> bool {
    base > 0 && current > base && current - base > limit
}

fn is_session_method(method_name: &str) -> bool {
    matches!(
        method_name,
        method::SET_LOCALE
            | method::SET_BLOBS
            | method::ADD_BLOB
            | method::REMOVE_BLOBS
            | method::RETAIN_PARTS
    )
}

fn flatten_strings(args: &[rmpv::Value]) -> Option<Vec<String>> {
    let mut out = Vec::new();
    for arg in args {
        match arg {
            rmpv::Value::Array(items) => {
                for item in items {
                    out.push(item.as_str()?.to_owned());
                }
            }
            other => out.push(other.as_str()?.to_owned()),
        }
    }
    Some(out)
}

/// Apply one successful session-affecting call to the host mirror. Returns `false` if the call is
/// not a session method or its arguments are malformed (the worker already validated them).
fn apply_session_change(
    session: &mut SessionState,
    method_name: &str,
    args: &[rmpv::Value],
    blobs: &[OwnedBlob],
) -> bool {
    match method_name {
        method::SET_LOCALE => match args.first().and_then(|v| v.as_str()) {
            Some(locale) => {
                session.locale = Some(locale.to_owned());
                true
            }
            None => false,
        },
        method::SET_BLOBS => {
            let mut next = HashMap::new();
            let mut i = 0;
            while i + 1 < args.len() {
                let key = match args[i].as_str() {
                    Some(k) => k.to_owned(),
                    None => return false,
                };
                let index = match as_blob_ref(&args[i + 1]) {
                    Some(index) if index < blobs.len() => index,
                    _ => return false,
                };
                next.insert(key, Arc::new(blobs[index].data.clone()));
                i += 2;
            }
            session.blobs = next;
            true
        }
        method::ADD_BLOB => {
            let key = match args.first().and_then(|v| v.as_str()) {
                Some(k) => k.to_owned(),
                None => return false,
            };
            let index = match args.get(1).and_then(as_blob_ref) {
                Some(index) if index < blobs.len() => index,
                _ => return false,
            };
            session
                .blobs
                .insert(key, Arc::new(blobs[index].data.clone()));
            true
        }
        method::REMOVE_BLOBS => match flatten_strings(args) {
            Some(keys) => {
                for key in keys {
                    session.blobs.remove(&key);
                }
                true
            }
            None => false,
        },
        method::RETAIN_PARTS => match flatten_strings(args) {
            Some(keys) => {
                session.retained_parts = Some(keys);
                true
            }
            None => false,
        },
        _ => false,
    }
}
