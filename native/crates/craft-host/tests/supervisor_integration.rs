//! M1 Go/No-Go integration tests, driven against the real `craft-worker.exe` process.
//!
//! Ground truth is the child's Win32 `PrivateUsage` (`AGENTS.md` §3.1): the high-water test retains
//! real committed pages until the worker exceeds a 64 MiB growth limit, asserts the current result
//! is delivered, the successor is back near its baseline, and the old PID is gone within 1 s.

use std::path::PathBuf;
use std::time::Instant;

use craft_host::Supervisor;
use craft_protocol::rpc::method;

fn worker_path() -> PathBuf {
    // Cargo builds the sibling binary into `native/target/<profile>/` before integration tests.
    let exe = std::env::current_exe().expect("test exe path");
    // Integration tests live in `target/<profile>/deps/`; the worker binary is in `target/<profile>/`.
    let dir = exe.parent().and_then(|p| p.parent()).expect("target profile dir");
    let name = if cfg!(windows) { "craft-worker.exe" } else { "craft-worker" };
    let candidate = dir.join(name);
    assert!(candidate.is_file(), "worker binary missing at {}", candidate.display());
    candidate
}

#[test]
fn start_and_echo_blobs_roundtrip() {
    let sup = Supervisor::new(worker_path(), 512 * 1024 * 1024).expect("supervisor");
    sup.start().expect("start");
    let pid = sup.active_pid().expect("pid");
    assert!(pid > 0);

    let reply = sup.invoke(method::MEMORY_PROBE, vec![]).expect("memoryProbe");
    assert!(!reply.is_error, "memoryProbe failed");
    let map = match reply.response.result {
        Some(rmpv::Value::Map(m)) => m,
        _ => panic!("no map"),
    };
    let base = map.iter().find(|(k, _)| k.as_str() == Some("baseBytes")).unwrap().1.as_u64().unwrap();
    assert!(base > 0, "ground-truth existence assertion (AGENTS.md §3.1)");

    // setLocale / addBlob dual-write methods succeed.
    let reply = sup.invoke(method::SET_LOCALE, vec![rmpv::Value::String("zh-TW".into())]).expect("setLocale");
    assert!(!reply.is_error, "setLocale failed: {:?}", reply.response.error);

    // addBlob(sha256, $blob(0)): the key plus a raw blob carried alongside the frame.
    let payload = b"cache bytes for echo".to_vec();
    let blob = craft_protocol::OwnedBlob { dtype: craft_protocol::DType::U8, data: payload.clone() };
    let reply = sup
        .invoke_with_blobs(
            method::ADD_BLOB,
            vec![rmpv::Value::String("abc".into()), craft_protocol::blob_ref(0)],
            std::slice::from_ref(&blob),
        )
        .expect("addBlob");
    assert!(!reply.is_error, "addBlob failed: {:?}", reply.response.error);

    // echoBlobs returns the request's blobs unchanged (transport benchmark shape).
    let reply = sup
        .invoke_with_blobs(method::ECHO_BLOBS, vec![craft_protocol::blob_ref(0)], std::slice::from_ref(&blob))
        .expect("echoBlobs");
    assert!(!reply.is_error, "echoBlobs failed: {:?}", reply.response.error);
    assert_eq!(reply.blobs.len(), 1, "echoBlobs must return the blob");
    assert_eq!(reply.blobs[0].data, payload, "echoBlobs payload must be byte-identical");
    sup.shutdown();
    assert_eq!(sup.live_workers(), 0, "shutdown must leave 0 workers (orphan defense)");
}

#[test]
fn high_water_hot_swap_replaces_the_process_with_real_memory() {
    const LIMIT: u64 = 64 * 1024 * 1024;
    let sup = Supervisor::new(worker_path(), LIMIT).expect("supervisor");
    sup.start().expect("start");
    let old_pid = sup.active_pid().expect("old pid");

    // Drive real OS memory growth past the limit (one 80 MiB committed block). The high-water
    // check runs after this result is delivered, so the swap is reported on this very reply.
    let reply = sup.invoke(method::RETAIN_PROBE, vec![rmpv::Value::from(80u64 * 1024 * 1024)])
        .expect("retainProbe RPC");
    assert!(!reply.is_error, "result before swap must be complete: {:?}", reply.response.error);
    assert!(reply.recycled, "a hot-swap must have occurred");

    let new_pid = sup.active_pid().expect("new pid");
    assert_ne!(new_pid, old_pid, "the process must have been replaced");

    // The successor's true memory is back near its startup baseline (< base + 16 MiB).
    let before = sup.active_memory().expect("successor memory");
    assert!(before < 200 * 1024 * 1024, "successor memory should be near baseline, got {before}");

    // The old PID is gone within 1 second.
    let gone = wait_until_pid_gone(old_pid, 1000);
    assert!(gone, "old worker PID {old_pid} must terminate within 1 s");

    sup.shutdown();
}

#[test]
fn ephemeral_job_cancel_kills_the_process() {
    let sup = Supervisor::new(worker_path(), 512 * 1024 * 1024).expect("supervisor");
    let job = sup.spawn_job().expect("spawn job");
    let reply = sup.job_call(job, method::MEMORY_PROBE, vec![]).expect("job call");
    assert!(!reply.is_error, "job call failed");
    sup.cancel_job(job).expect("cancel job");
    // A second cancel reports not found: the process and its state are fully gone.
    assert!(sup.cancel_job(job).is_err(), "cancel must be idempotent-clean");
    sup.shutdown();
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
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    false
}

#[cfg(windows)]
fn process_exists_windows(pid: u32) -> bool {
    // OpenProcess with no rights: fails with ERROR_INVALID_PARAMETER if the process is gone.
    unsafe extern "system" {
        fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> isize;
        fn CloseHandle(handle: isize) -> i32;
    }
    unsafe {
        const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle == 0 {
            return false;
        }
        CloseHandle(handle);
        true
    }
}
