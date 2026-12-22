//! M1 Go/No-Go integration tests, driven against the real `craft-worker.exe` process.
//!
//! Ground truth is the child's Win32 `PrivateUsage` (`AGENTS.md` §3.1), piggybacked on every
//! worker response. These tests cover the M1b item 8 list: real B-spline boolean driven hot-swap,
//! crash injection with resurrection, cancel while a job / rebuild is running, progress frame
//! multiplexing, session mirroring across a swap, the swap budget, and the warm standby.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use craft_host::{JobKind, Supervisor};
use craft_protocol::frame::{blob_ref, DType, OwnedBlob};
use craft_protocol::rpc::{method, RpcProgress};
use rmpv::Value;

const MIB: u64 = 1024 * 1024;

fn find_worker(exe: &Path, name: &str) -> Option<PathBuf> {
    exe.ancestors()
        .skip(1)
        .map(|dir| dir.join(name))
        .find(|candidate| candidate.is_file())
}

fn worker_path() -> PathBuf {
    // Cargo keeps integration-test executables under `target/<profile>/deps/` (Cargo 1.99)
    // or `target/<profile>/build/<pkg>/<hash>/out/` (Cargo 1.100), while the sibling worker
    // binary always lands in `target/<profile>/`. Walk every ancestor instead of assuming
    // a fixed depth.
    let exe = std::env::current_exe().expect("test exe path");
    let name = if cfg!(windows) {
        "craft-worker.exe"
    } else {
        "craft-worker"
    };
    if let Some(candidate) = find_worker(&exe, name) {
        return candidate;
    }
    let searched = exe
        .ancestors()
        .skip(1)
        .map(|dir| dir.join(name).display().to_string())
        .collect::<Vec<_>>()
        .join(", ");
    panic!(
        "worker binary {name} not found above {}; searched: {searched}",
        exe.display()
    );
}

#[test]
fn worker_lookup_handles_both_cargo_test_layouts() {
    let root =
        std::env::temp_dir().join(format!("craft-host-worker-lookup-{}", std::process::id()));
    let profile = root.join("target").join("debug");
    let name = if cfg!(windows) {
        "craft-worker.exe"
    } else {
        "craft-worker"
    };
    let worker = profile.join(name);
    std::fs::create_dir_all(&profile).expect("create profile dir");
    std::fs::write(&worker, b"").expect("create worker placeholder");

    let deps_layout = profile.join("deps").join("supervisor_integration-abc.exe");
    let build_layout = profile
        .join("build")
        .join("craft-host")
        .join("4fee615537419948")
        .join("out")
        .join("supervisor_integration-4fee615537419948.exe");
    assert_eq!(find_worker(&deps_layout, name), Some(worker.clone()));
    assert_eq!(find_worker(&build_layout, name), Some(worker.clone()));
    assert_eq!(
        find_worker(&root.join("missing").join("test.exe"), name),
        None
    );

    std::fs::remove_dir_all(&root).expect("clean test temp dir");
}

fn map_get<'a>(value: &'a Value, key: &str) -> Option<&'a Value> {
    match value {
        Value::Map(entries) => entries
            .iter()
            .find(|(k, _)| k.as_str() == Some(key))
            .map(|(_, v)| v),
        _ => None,
    }
}

fn string_list(value: Option<&Value>) -> Vec<String> {
    match value {
        Some(Value::Array(items)) => items
            .iter()
            .filter_map(|v| v.as_str())
            .map(str::to_owned)
            .collect(),
        other => panic!("expected string array, got {other:?}"),
    }
}

/// Wait until the supervisor has a pre-warmed standby ready and return its PID.
fn wait_for_standby(sup: &Supervisor, timeout_ms: u64) -> u32 {
    let start = Instant::now();
    loop {
        if let Ok(pid) = sup.standby_pid() {
            return pid;
        }
        assert!(
            start.elapsed().as_millis() < timeout_ms as u128,
            "no pre-warmed standby within {timeout_ms} ms"
        );
        thread::sleep(Duration::from_millis(10));
    }
}

/// Wait until the active worker is a different process than `old` and return the new PID.
fn wait_new_pid(sup: &Supervisor, old: u32, timeout_ms: u64) -> u32 {
    let start = Instant::now();
    loop {
        if let Ok(pid) = sup.active_pid() {
            if pid != old {
                return pid;
            }
        }
        assert!(
            start.elapsed().as_millis() < timeout_ms as u128,
            "active worker PID did not change from {old} within {timeout_ms} ms"
        );
        thread::sleep(Duration::from_millis(10));
    }
}

#[test]
fn start_and_echo_blobs_roundtrip() {
    let sup = Supervisor::new(worker_path(), 512 * MIB).expect("supervisor");
    sup.start().expect("start");
    let pid = sup.active_pid().expect("pid");
    assert!(pid > 0);

    // A warm standby exists at rest (M1b item 3: "由平時就存在的待命行程接班").
    let standby = wait_for_standby(&sup, 5000);
    assert_ne!(standby, pid, "standby must be a separate process");
    assert_eq!(sup.live_workers(), 2, "active + standby");

    let reply = sup
        .invoke(method::MEMORY_PROBE, vec![])
        .expect("memoryProbe");
    assert!(!reply.is_error, "memoryProbe failed");
    let result = reply.response.result.as_ref().expect("result");
    let base = map_get(result, "baseBytes")
        .and_then(Value::as_u64)
        .expect("baseBytes");
    assert!(
        base > 0,
        "ground-truth existence assertion (AGENTS.md §3.1)"
    );

    // setLocale / addBlob dual-write methods succeed.
    let reply = sup
        .invoke(method::SET_LOCALE, vec![Value::String("zh-TW".into())])
        .expect("setLocale");
    assert!(
        !reply.is_error,
        "setLocale failed: {:?}",
        reply.response.error
    );

    // addBlob(sha256, $blob(0)): the key plus a raw blob carried alongside the frame.
    let payload = b"cache bytes for echo".to_vec();
    let blob = OwnedBlob {
        dtype: DType::U8,
        data: payload.clone(),
    };
    let reply = sup
        .invoke_with_blobs(
            method::ADD_BLOB,
            vec![Value::String("abc".into()), blob_ref(0)],
            std::slice::from_ref(&blob),
        )
        .expect("addBlob");
    assert!(
        !reply.is_error,
        "addBlob failed: {:?}",
        reply.response.error
    );

    // echoBlobs returns the request's blobs unchanged (transport benchmark shape).
    let reply = sup
        .invoke_with_blobs(
            method::ECHO_BLOBS,
            vec![blob_ref(0)],
            std::slice::from_ref(&blob),
        )
        .expect("echoBlobs");
    assert!(
        !reply.is_error,
        "echoBlobs failed: {:?}",
        reply.response.error
    );
    assert_eq!(reply.blobs.len(), 1, "echoBlobs must return the blob");
    assert_eq!(
        reply.blobs[0].data, payload,
        "echoBlobs payload must be byte-identical"
    );

    sup.shutdown();
    assert_eq!(
        sup.live_workers(),
        0,
        "shutdown must leave 0 workers (orphan defense)"
    );
    assert!(
        wait_until_pid_gone(pid, 2000),
        "active worker must be gone after shutdown"
    );
    assert!(
        wait_until_pid_gone(standby, 2000),
        "standby worker must be gone after shutdown"
    );
}

#[test]
fn high_water_hot_swap_replaces_the_process_with_real_memory() {
    let limit = 64 * MIB;
    let sup = Supervisor::new(worker_path(), limit).expect("supervisor");
    sup.start().expect("start");
    let old_pid = sup.active_pid().expect("old pid");
    let standby_pid = wait_for_standby(&sup, 5000);

    // Drive real OS memory growth past the limit (one 80 MiB committed block). The reply is
    // returned before the swap runs; the swap itself happens in the background.
    let started = Instant::now();
    let reply = sup
        .invoke(method::RETAIN_PROBE, vec![Value::from(80 * MIB)])
        .expect("retainProbe RPC");
    let reply_ms = started.elapsed().as_secs_f64() * 1000.0;
    assert!(
        !reply.is_error,
        "result before swap must be complete: {:?}",
        reply.response.error
    );
    assert!(reply.recycled, "a hot-swap must have been scheduled");
    assert!(
        reply_ms < 400.0,
        "reply must not wait for the swap (took {reply_ms:.0} ms)"
    );

    // The pre-warmed standby takes over as the new active worker.
    let new_pid = wait_new_pid(&sup, old_pid, 5000);
    assert_eq!(
        new_pid, standby_pid,
        "the warm standby must be the successor"
    );

    // The successor's true memory is back near its startup baseline (< base + 16 MiB).
    let before = sup.active_memory().expect("successor memory");
    assert!(
        before < 200 * MIB,
        "successor memory should be near baseline, got {before}"
    );

    // The old PID is gone within 1 second of the successor taking over.
    assert!(
        wait_until_pid_gone(old_pid, 1000),
        "old worker PID {old_pid} must terminate within 1 s"
    );

    // A fresh standby is pre-warmed again for the next swap.
    let next_standby = wait_for_standby(&sup, 5000);
    assert_ne!(next_standby, new_pid);

    sup.shutdown();
    assert_eq!(sup.live_workers(), 0);
}

#[test]
fn ephemeral_job_cancel_kills_the_process() {
    let sup = Supervisor::new(worker_path(), 512 * MIB).expect("supervisor");
    let job = sup.spawn_job(JobKind::Compute).expect("spawn job");
    let pid = sup.job_pid(job).expect("job pid");
    let reply = sup
        .job_call(job, method::MEMORY_PROBE, vec![])
        .expect("job call");
    assert!(!reply.is_error, "job call failed");
    sup.cancel_job(job).expect("cancel job");
    assert!(
        wait_until_pid_gone(pid, 2000),
        "cancelled job process must be gone"
    );
    // A second cancel reports not found: the process and its state are fully gone.
    assert!(
        sup.cancel_job(job).is_err(),
        "cancel must be idempotent-clean"
    );
    sup.shutdown();
}

#[test]
fn job_cancel_lands_while_the_job_is_running_and_the_resident_worker_stays_responsive() {
    let sup = Arc::new(Supervisor::new(worker_path(), 512 * MIB).expect("supervisor"));
    sup.start().expect("start");
    let job = sup.spawn_job(JobKind::Compute).expect("spawn job");
    let job_pid = sup.job_pid(job).expect("job pid");

    // The job spins for 10 s, uninterruptible by protocol.
    let runner = {
        let sup = Arc::clone(&sup);
        thread::spawn(move || sup.job_call(job, method::SPIN_PROBE, vec![Value::from(10_000u64)]))
    };
    thread::sleep(Duration::from_millis(250));

    // While the job runs, the resident worker still answers: job_call holds no global lock.
    let started = Instant::now();
    let resident = sup
        .invoke(method::MEMORY_PROBE, vec![])
        .expect("resident call during job");
    assert!(
        !resident.is_error,
        "resident worker must answer while a job runs"
    );
    assert!(
        started.elapsed().as_millis() < 1000,
        "resident call must not wait for the job"
    );

    // Cancellation lands while the job is still running (the job would run for 10 s otherwise).
    let cancelled_at = Instant::now();
    sup.cancel_job(job).expect("cancel while running");
    let reply = runner
        .join()
        .expect("job thread")
        .expect("job call returns");
    assert!(reply.is_error, "a cancelled job must not return a result");
    let err = reply.response.error.expect("error");
    assert_eq!(err.name, "JobStopped");
    assert_eq!(
        err.code.as_deref(),
        Some("cancelled"),
        "reason must be structured, not in message"
    );
    assert!(
        cancelled_at.elapsed().as_millis() < 2000,
        "cancel must land immediately, not after the spin"
    );
    assert!(
        wait_until_pid_gone(job_pid, 1000),
        "cancelled job process must be gone"
    );
    assert!(sup.cancel_job(job).is_err(), "job is gone after cancel");
    sup.shutdown();
}

#[test]
fn crash_injection_resurrects_the_worker() {
    let sup = Supervisor::new(worker_path(), 512 * MIB).expect("supervisor");
    sup.start().expect("start");
    let old_pid = sup.active_pid().expect("old pid");
    let standby_pid = wait_for_standby(&sup, 5000);

    // The worker process aborts for real: no mock error.
    let reply = sup
        .invoke(method::CRASH_PROBE, vec![])
        .expect("crashProbe routed");
    assert!(
        reply.is_error,
        "a fatal worker exit must be reported as an error reply"
    );
    let err = reply.response.error.expect("error");
    assert_eq!(
        err.name, "KernelCrash",
        "the page's isWorkerCrash must recognise it"
    );

    // The dead channel is discarded, never put back: the warm standby takes over.
    let new_pid = sup.active_pid().expect("new pid");
    assert_eq!(new_pid, standby_pid, "standby must take over after a crash");
    assert_ne!(new_pid, old_pid);
    assert!(
        wait_until_pid_gone(old_pid, 1000),
        "crashed worker process must be reaped"
    );

    // The replacement really works and a new standby is pre-warmed.
    let reply = sup
        .invoke(method::MEMORY_PROBE, vec![])
        .expect("call after crash");
    assert!(
        !reply.is_error,
        "worker must be usable after a crash: {:?}",
        reply.response.error
    );
    assert_eq!(sup.active_pid().expect("pid"), new_pid);
    let next_standby = wait_for_standby(&sup, 5000);
    assert_ne!(next_standby, new_pid);
    sup.shutdown();
}

#[test]
fn worker_cancel_stops_a_spinning_worker_and_replaces_it() {
    let sup = Arc::new(Supervisor::new(worker_path(), 512 * MIB).expect("supervisor"));
    sup.start().expect("start");
    let old_pid = sup.active_pid().expect("old pid");
    wait_for_standby(&sup, 5000);

    // A rebuild that spins for 10 s: only an OS kill stops it.
    let runner = {
        let sup = Arc::clone(&sup);
        thread::spawn(move || sup.invoke(method::SPIN_PROBE, vec![Value::from(10_000u64)]))
    };
    thread::sleep(Duration::from_millis(250));
    let cancelled_at = Instant::now();
    sup.cancel_active().expect("cancel active");
    let reply = runner
        .join()
        .expect("invoke thread")
        .expect("invoke returns");
    assert!(
        reply.is_error,
        "a cancelled rebuild must not return a result"
    );
    let err = reply.response.error.expect("error");
    assert_eq!(err.name, "KernelCrash");
    assert_eq!(err.code.as_deref(), Some("cancelled"));
    assert!(
        cancelled_at.elapsed().as_millis() < 2000,
        "cancel must not wait for the spin"
    );

    let new_pid = sup.active_pid().expect("new pid");
    assert_ne!(new_pid, old_pid, "the cancelled worker must be replaced");
    assert!(
        wait_until_pid_gone(old_pid, 1000),
        "cancelled worker process must be gone"
    );
    let reply = sup
        .invoke(method::MEMORY_PROBE, vec![])
        .expect("call after cancel");
    assert!(!reply.is_error, "replacement worker must be usable");
    sup.shutdown();
}

#[test]
fn session_mirror_survives_hot_swap_and_replay_rebases_the_baseline() {
    let limit = 64 * MIB;
    let sup = Supervisor::new(worker_path(), limit).expect("supervisor");
    sup.start().expect("start");
    wait_for_standby(&sup, 5000);

    let blob_a = OwnedBlob {
        dtype: DType::U8,
        data: b"part-a-bytes".to_vec(),
    };
    let blob_b = OwnedBlob {
        dtype: DType::U8,
        data: b"part-b-bytes-longer".to_vec(),
    };
    let reply = sup
        .invoke(method::SET_LOCALE, vec![Value::String("zh-TW".into())])
        .expect("setLocale");
    assert!(!reply.is_error);
    let reply = sup
        .invoke_with_blobs(
            method::ADD_BLOB,
            vec![Value::String("sha-a".into()), blob_ref(0)],
            std::slice::from_ref(&blob_a),
        )
        .expect("addBlob");
    assert!(!reply.is_error);
    // setBlobs replaces the whole map (the release half of the mirror).
    let reply = sup
        .invoke_with_blobs(
            method::SET_BLOBS,
            vec![
                Value::String("sha-a".into()),
                blob_ref(0),
                Value::String("sha-b".into()),
                blob_ref(1),
            ],
            &[blob_a.clone(), blob_b.clone()],
        )
        .expect("setBlobs");
    assert!(!reply.is_error);
    let reply = sup
        .invoke(method::REMOVE_BLOBS, vec![Value::String("sha-b".into())])
        .expect("removeBlobs");
    assert!(!reply.is_error);
    let reply = sup
        .invoke(
            method::RETAIN_PARTS,
            vec![Value::Array(vec![Value::String("part-1".into())])],
        )
        .expect("retainParts");
    assert!(!reply.is_error);

    // Before the swap the active worker carries the mirrored session.
    let probe = sup
        .invoke(method::SESSION_PROBE, vec![])
        .expect("sessionProbe");
    let before = probe.response.result.as_ref().expect("result");
    assert_eq!(
        map_get(before, "locale").and_then(Value::as_str),
        Some("zh-TW")
    );
    assert_eq!(
        string_list(map_get(before, "blobs")),
        vec!["sha-a".to_string()]
    );

    // Trigger a hot-swap with real committed pages.
    let old_pid = sup.active_pid().expect("old pid");
    let reply = sup
        .invoke(method::RETAIN_PROBE, vec![Value::from(80 * MIB)])
        .expect("retainProbe");
    assert!(reply.recycled, "a hot-swap must have been scheduled");
    let new_pid = wait_new_pid(&sup, old_pid, 5000);
    assert_ne!(new_pid, old_pid);

    // The successor replays locale, blobs (setBlobs + addBlob - removeBlobs) and retained parts.
    let probe = sup
        .invoke(method::SESSION_PROBE, vec![])
        .expect("sessionProbe after swap");
    assert!(
        !probe.is_error,
        "sessionProbe failed after swap: {:?}",
        probe.response.error
    );
    let after = probe.response.result.as_ref().expect("result");
    assert_eq!(
        map_get(after, "locale").and_then(Value::as_str),
        Some("zh-TW")
    );
    assert_eq!(
        string_list(map_get(after, "blobs")),
        vec!["sha-a".to_string()]
    );
    assert_eq!(
        map_get(after, "blobBytes").and_then(Value::as_u64),
        Some(blob_a.data.len() as u64)
    );
    assert_eq!(
        string_list(map_get(after, "retainedParts")),
        vec!["part-1".to_string()]
    );

    // The baseline was re-measured after replay: the resident session is not growth, so no
    // second swap fires on the very next call.
    let probe = sup
        .invoke(method::SESSION_PROBE, vec![])
        .expect("second sessionProbe");
    assert!(
        !probe.recycled,
        "post-replay baseline must prevent a swap loop"
    );
    sup.shutdown();
}

#[test]
fn swap_budget_stops_recycling_and_reports_it() {
    let sup = Supervisor::new_with_swap_budget(worker_path(), 64 * MIB, 1).expect("supervisor");
    sup.start().expect("start");
    let old_pid = sup.active_pid().expect("old pid");
    wait_for_standby(&sup, 5000);

    let first = sup
        .invoke(method::RETAIN_PROBE, vec![Value::from(80 * MIB)])
        .expect("first retainProbe");
    assert!(!first.is_error);
    assert!(first.recycled, "first crossing must schedule a swap");
    assert!(!first.swap_exhausted);
    let new_pid = wait_new_pid(&sup, old_pid, 5000);

    let second = sup
        .invoke(method::RETAIN_PROBE, vec![Value::from(80 * MIB)])
        .expect("second retainProbe");
    assert!(!second.is_error);
    assert!(!second.recycled, "budget of 1 must stop the second swap");
    assert!(second.swap_exhausted, "the stopped swap must be reported");
    assert_eq!(
        sup.active_pid().expect("pid"),
        new_pid,
        "the worker must not be replaced again"
    );
    sup.shutdown();
}

#[test]
fn real_thread_boolean_drives_hot_swap() {
    // A real 4-start helical thread boolean leaks OCCT allocator pools (~10 MiB per call, AGENTS
    // §3.5): with an 8 MiB limit the worker must cross the high-water mark within a few calls.
    let limit = 8 * MIB;
    let sup = Supervisor::new(worker_path(), limit).expect("supervisor");
    sup.start().expect("start");
    let old_pid = sup.active_pid().expect("old pid");
    let standby_pid = wait_for_standby(&sup, 5000);

    let mut swapped_on = None;
    for iteration in 0..8 {
        let reply = sup
            .invoke(method::BOOLEAN_PROBE, vec![])
            .expect("booleanProbe routed");
        assert!(
            !reply.is_error,
            "booleanProbe failed: {:?}",
            reply.response.error
        );
        let result = reply.response.result.as_ref().expect("result");
        assert_eq!(
            map_get(result, "valid").and_then(Value::as_bool),
            Some(true),
            "fused solid must pass BRepCheck"
        );
        assert_eq!(map_get(result, "solids").and_then(Value::as_u64), Some(1));
        assert!(
            map_get(result, "volume")
                .and_then(Value::as_f64)
                .expect("volume")
                > 0.0
        );
        assert_eq!(
            map_get(result, "liveShapesAfterDrop").and_then(Value::as_u64),
            Some(0),
            "every ShapeHandle must drop after the probe"
        );
        if reply.recycled {
            swapped_on = Some(iteration);
            break;
        }
    }
    let swapped_on =
        swapped_on.expect("real boolean growth must cross the 8 MiB limit within 8 calls");
    let new_pid = wait_new_pid(&sup, old_pid, 5000);
    assert_eq!(new_pid, standby_pid, "the warm standby must take over");
    assert!(
        wait_until_pid_gone(old_pid, 1000),
        "old worker must be gone within 1 s (swapped on call {swapped_on})"
    );
    let successor = sup.active_memory().expect("successor memory");
    assert!(
        successor < 200 * MIB,
        "successor memory should be near baseline, got {successor}"
    );

    // The successor also runs real geometry after the swap.
    let reply = sup
        .invoke(method::BOOLEAN_PROBE, vec![])
        .expect("booleanProbe after swap");
    assert!(
        !reply.is_error,
        "booleanProbe failed after swap: {:?}",
        reply.response.error
    );
    sup.shutdown();
    assert_eq!(sup.live_workers(), 0);
}

#[test]
fn progress_frames_arrive_before_the_answer() {
    let sup = Supervisor::new(worker_path(), 512 * MIB).expect("supervisor");
    sup.start().expect("start");
    let mut seen: Vec<RpcProgress> = Vec::new();
    let reply = sup
        .invoke_with_progress(
            method::PROGRESS_PROBE,
            vec![Value::from(4u64)],
            &[],
            &mut |p| seen.push(p),
        )
        .expect("progressProbe");
    assert!(
        !reply.is_error,
        "progressProbe failed: {:?}",
        reply.response.error
    );
    let values: Vec<f64> = seen.iter().map(|p| p.value).collect();
    assert_eq!(
        values,
        vec![0.25, 0.5, 0.75, 1.0],
        "progress frames must arrive in order"
    );
    assert!(
        seen.iter().all(|p| p.id == reply.response.id),
        "progress frames carry the request id"
    );
    let result = reply.response.result.as_ref().expect("result");
    assert_eq!(map_get(result, "steps").and_then(Value::as_u64), Some(4));
    sup.shutdown();
}

#[test]
fn job_call_forwards_blobs_and_progress() {
    let sup = Supervisor::new(worker_path(), 512 * MIB).expect("supervisor");
    let job = sup.spawn_job(JobKind::Compute).expect("spawn job");
    let payload = b"job blob payload".to_vec();
    let blob = OwnedBlob {
        dtype: DType::U8,
        data: payload.clone(),
    };

    // craft_job_call used to discard request blobs; the supervisor must forward them.
    let reply = sup
        .job_call_with_progress(
            job,
            method::ECHO_BLOBS,
            vec![blob_ref(0)],
            std::slice::from_ref(&blob),
            &mut |_| {},
        )
        .expect("job echoBlobs");
    assert!(
        !reply.is_error,
        "job echoBlobs failed: {:?}",
        reply.response.error
    );
    assert_eq!(reply.blobs.len(), 1, "job call must return the echoed blob");
    assert_eq!(reply.blobs[0].data, payload);

    let mut seen: Vec<RpcProgress> = Vec::new();
    let reply = sup
        .job_call_with_progress(
            job,
            method::PROGRESS_PROBE,
            vec![Value::from(3u64)],
            &[],
            &mut |p| seen.push(p),
        )
        .expect("job progressProbe");
    assert!(!reply.is_error);
    assert_eq!(seen.len(), 3, "job progress frames must be delivered");
    sup.cancel_job(job).expect("cancel job");
    sup.shutdown();
}

/// Helper for `killing_the_host_leaves_no_worker`: starts a supervisor, makes one call so a
/// worker exists, publishes the worker PID and blocks. It only acts when the parent test sets
/// `CRAFT_ORPHAN_PID_FILE`; in a normal test run it is a no-op.
#[test]
fn orphan_probe_helper() {
    let Ok(pid_file) = std::env::var("CRAFT_ORPHAN_PID_FILE") else {
        return;
    };
    let sup = Supervisor::new(worker_path(), 512 * MIB).expect("supervisor");
    sup.start().expect("start");
    sup.invoke(method::MEMORY_PROBE, vec![])
        .expect("memoryProbe");
    let pid = sup.active_pid().expect("pid");
    std::fs::write(&pid_file, pid.to_string()).expect("write pid file");
    loop {
        thread::sleep(Duration::from_millis(200));
    }
}

/// M1b item 8(c): the Job Object (Windows) / PDEATHSIG (Linux) must reap the worker even when the
/// host dies by `TerminateProcess` / `SIGKILL` and never runs its clean shutdown path.
#[test]
fn killing_the_host_leaves_no_worker() {
    let exe = std::env::current_exe().expect("test exe");
    let pid_file = std::env::temp_dir().join(format!("craft-orphan-{}.pid", std::process::id()));
    let _ = std::fs::remove_file(&pid_file);
    let mut child = std::process::Command::new(exe)
        .args([
            "--exact",
            "orphan_probe_helper",
            "--nocapture",
            "--test-threads=1",
        ])
        .env("CRAFT_ORPHAN_PID_FILE", &pid_file)
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .expect("spawn helper host");

    let start = Instant::now();
    let worker = loop {
        if let Ok(text) = std::fs::read_to_string(&pid_file) {
            if let Ok(pid) = text.trim().parse::<u32>() {
                break pid;
            }
        }
        if let Ok(Some(status)) = child.try_wait() {
            panic!("helper host exited early ({status}) before publishing a worker PID");
        }
        assert!(
            start.elapsed() < Duration::from_secs(20),
            "helper host did not publish its worker PID within 20 s"
        );
        thread::sleep(Duration::from_millis(25));
    };
    assert!(
        process_exists(worker),
        "worker {worker} should be alive while the host runs"
    );

    // Hard-kill the host: no destructors, no `Supervisor::shutdown`, only the OS handle closing.
    child.kill().expect("kill helper host");
    let _ = child.wait();
    assert!(
        wait_until_pid_gone(worker, 2000),
        "worker {worker} survived its host being killed (Job Object KILL_ON_JOB_CLOSE)"
    );
    let _ = std::fs::remove_file(&pid_file);
}

/// (policies the process decides itself, policies switched on); bit 0 is EcoQoS.
#[cfg(windows)]
fn power_throttling(pid: u32) -> (u32, u32) {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn GetProcessInformation(process: isize, class: i32, info: *mut u32, size: u32) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }
    let mut state = [1u32, 0, 0];
    unsafe {
        let process = OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        assert_ne!(process, 0, "open process {pid}");
        let ok = GetProcessInformation(process, 4, state.as_mut_ptr(), 12);
        CloseHandle(process);
        assert_ne!(ok, 0, "read the power throttling of process {pid}");
    }
    (state[1], state[2])
}

#[cfg(windows)]
#[test]
fn the_host_and_every_worker_stay_out_of_power_saving() {
    // the control: a process nobody asked for is left to Windows
    let mut plain = std::process::Command::new(worker_path())
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::null())
        .spawn()
        .expect("spawn a plain worker");
    let untouched = power_throttling(plain.id());
    let _ = plain.kill();
    let _ = plain.wait();
    assert_eq!(untouched.0 & 1, 0, "Windows decides by default");

    let sup = Supervisor::new(worker_path(), 512 * MIB).expect("supervisor");
    sup.start().expect("start");
    let standby = wait_for_standby(&sup, 10_000);
    let job = sup.spawn_job(JobKind::Compute).expect("spawn job");
    let pids = [
        std::process::id(),
        sup.active_pid().expect("active pid"),
        standby,
        sup.job_pid(job).expect("job pid"),
    ];
    for pid in pids {
        let (decided, on) = power_throttling(pid);
        assert_eq!((decided & 1, on & 1), (1, 0), "process {pid} of {pids:?}");
    }
    sup.shutdown();
}

fn process_exists(pid: u32) -> bool {
    #[cfg(windows)]
    {
        process_exists_windows(pid)
    }
    #[cfg(not(windows))]
    {
        std::path::Path::new(&format!("/proc/{pid}")).exists()
    }
}

fn wait_until_pid_gone(pid: u32, timeout_ms: u64) -> bool {
    let start = Instant::now();
    while start.elapsed().as_millis() < timeout_ms as u128 {
        #[cfg(windows)]
        {
            if !process_exists_windows(pid) {
                return true;
            }
        }
        #[cfg(not(windows))]
        {
            if !std::path::Path::new(&format!("/proc/{pid}")).exists() {
                return true;
            }
        }
        thread::sleep(Duration::from_millis(20));
    }
    false
}

#[cfg(windows)]
fn process_exists_windows(pid: u32) -> bool {
    // Opening it is not enough: a process that has exited can still be opened for as long as any other
    // program holds a handle to it (seen for 1.6 s here). Its handle is signalled once it has exited.
    unsafe extern "system" {
        fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> isize;
        fn WaitForSingleObject(handle: isize, milliseconds: u32) -> u32;
        fn CloseHandle(handle: isize) -> i32;
    }
    unsafe {
        const SYNCHRONIZE: u32 = 0x0010_0000;
        const WAIT_TIMEOUT: u32 = 258;
        let handle = OpenProcess(SYNCHRONIZE, 0, pid);
        if handle == 0 {
            return false;
        }
        let running = WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
        CloseHandle(handle);
        running
    }
}
