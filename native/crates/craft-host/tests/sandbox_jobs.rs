//! File-reading jobs run in the AppContainer with a per-process memory cap (ADR 1002), driven
//! against the real worker. `src/sandbox.rs` proves what the container cannot reach; this file
//! proves that `JobKind::ReadsFiles` really goes through it and that the worker still does its job
//! there.
#![cfg(windows)]

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use craft_host::{process_in_app_container, JobKind, Supervisor, FILE_JOB_MEMORY_LIMIT};
use craft_protocol::frame::{blob_ref, DType, OwnedBlob};
use craft_protocol::rpc::method;
use rmpv::Value;

const MIB: u64 = 1024 * 1024;

fn worker() -> PathBuf {
    let exe = std::env::current_exe().expect("test exe path");
    exe.ancestors()
        .skip(1)
        .map(|dir| dir.join("craft-worker.exe"))
        .find(|p| p.is_file())
        .expect("craft-worker is not built")
}

fn supervisor() -> Supervisor {
    let sup = Supervisor::new(worker(), 512 * MIB).expect("supervisor");
    sup.start().expect("start");
    sup
}

#[test]
fn a_file_job_runs_in_the_container_and_reads_iges() {
    let file = include_bytes!("fixtures/damaged-box.igs");
    let sup = supervisor();
    let job = sup.spawn_job(JobKind::ReadsFiles).expect("spawn file job");
    let pid = sup.job_pid(job).expect("job pid");
    assert!(
        process_in_app_container(pid).expect("job token"),
        "file job is sandboxed"
    );
    let resident = sup.active_pid().expect("resident pid");
    assert!(
        !process_in_app_container(resident).expect("resident token"),
        "resident worker is not"
    );

    let reply = sup
        .job_call_with_progress(
            job,
            method::IGES_READ_PROBE,
            vec![blob_ref(0)],
            &[OwnedBlob {
                dtype: DType::U8,
                data: file.to_vec(),
            }],
            &mut |_| {},
        )
        .expect("igesReadProbe in the container");
    assert!(!reply.is_error, "{:?}", reply.response.error);
    let result = reply.response.result.expect("result");
    // Same answer as the unsandboxed reader (tests/reply_channel.rs).
    assert_eq!(result["faces"].as_u64(), Some(5), "{result}");
    sup.cancel_job(job).expect("cancel");
    sup.shutdown();
    assert_eq!(sup.live_workers(), 0);
}

/// A file method sent to the wrong worker is refused, not run with the user's rights.
#[test]
fn only_a_file_job_reads_files() {
    let sup = supervisor();
    let file = || OwnedBlob {
        dtype: DType::U8,
        data: include_bytes!("fixtures/damaged-box.igs").to_vec(),
    };
    let compute = sup.spawn_job(JobKind::Compute).expect("compute job");
    for name in [method::IGES_READ_PROBE, method::SHAPE_READ_PROBE] {
        let args = || vec![blob_ref(0)];
        let replies = [
            sup.invoke_with_blobs(name, args(), &[file()]),
            sup.job_call_with_progress(compute, name, args(), &[file()], &mut |_| {}),
        ];
        for reply in replies {
            let error = reply.expect("answer").response.error.expect("refused");
            assert_eq!(error.name, "SandboxError", "{name}");
            assert_eq!(error.code.as_deref(), Some("sandboxRequired"), "{name}");
        }
    }
    sup.shutdown();
}

#[test]
fn a_compute_job_is_not_sandboxed() {
    let sup = supervisor();
    let job = sup.spawn_job(JobKind::Compute).expect("spawn compute job");
    let pid = sup.job_pid(job).expect("job pid");
    assert!(!process_in_app_container(pid).expect("job token"));
    sup.shutdown();
}

/// The cap is a parameter so it can be hit for real here (AGENTS.md §3.2); the product keeps 4 GiB.
#[test]
fn a_file_job_cannot_commit_past_its_memory_cap() {
    assert_eq!(FILE_JOB_MEMORY_LIMIT, 4 << 30);
    let sup = supervisor();
    sup.set_file_job_memory_limit(256 << 20);
    let retain = |kind| {
        let job = sup.spawn_job(kind).expect("spawn");
        let reply = sup
            .job_call(job, method::RETAIN_PROBE, vec![Value::from(512 * MIB)])
            .expect("retainProbe answers");
        let _ = sup.cancel_job(job);
        reply
    };
    let capped = retain(JobKind::ReadsFiles);
    let error = capped.response.error.expect("512 MiB in a 256 MiB job");
    assert_eq!(error.name, "JobStopped");
    assert_eq!(error.code.as_deref(), Some("crashed"));
    assert_eq!(error.params.unwrap().as_str(), Some("memoryLimit"));
    let free = retain(JobKind::Compute);
    assert!(
        !free.is_error,
        "the same allocation outside the cap: {:?}",
        free.response.error
    );
    sup.shutdown();
}

#[test]
fn cancelling_a_file_job_leaves_no_process() {
    let sup = supervisor();
    let job = sup.spawn_job(JobKind::ReadsFiles).expect("spawn");
    let pid = sup.job_pid(job).expect("pid");
    sup.cancel_job(job).expect("cancel");
    assert!(!is_running(pid), "process {pid} still runs");
    sup.shutdown();
}

/// Whether the process has not ended. Its number can still be opened after that, for as long as any
/// program (a virus scanner) holds a handle to it.
fn is_running(pid: u32) -> bool {
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn WaitForSingleObject(handle: isize, ms: u32) -> u32;
        fn CloseHandle(handle: isize) -> i32;
    }
    const SYNCHRONIZE: u32 = 0x0010_0000;
    const WAIT_TIMEOUT: u32 = 0x102;
    unsafe {
        let process = OpenProcess(SYNCHRONIZE, 0, pid);
        if process == 0 {
            return false;
        }
        let state = WaitForSingleObject(process, 0);
        CloseHandle(process);
        state == WAIT_TIMEOUT
    }
}

fn folders(root: &Path) -> usize {
    fs::read_dir(root).map_or(0, |entries| entries.count())
}

/// Every way a file job can end removes its private folder.
#[test]
fn no_job_leaves_its_folder() {
    let root = std::env::temp_dir().join(format!("craft-job-folders-{}", std::process::id()));
    let sup = Arc::new(supervisor());
    sup.set_file_job_folders(root.clone()).unwrap();
    sup.set_file_job_memory_limit(256 << 20);
    let spawn = || {
        let job = sup.spawn_job(JobKind::ReadsFiles).expect("spawn");
        assert_eq!(folders(&root), 1);
        job
    };

    let pid = sup.job_pid(spawn()).unwrap();
    assert!(is_running(pid));
    // A dead host (this process, but with another start time), and one that is not ours to judge.
    let abandoned = root.join(format!("{}-1-abc", std::process::id()));
    fs::create_dir(&abandoned).unwrap();
    fs::write(abandoned.join("x.igs"), "x").unwrap();
    fs::create_dir(root.join("something else")).unwrap();
    sup.set_file_job_folders(root.clone()).unwrap();
    assert!(!abandoned.exists());
    assert_eq!(folders(&root), 2, "the running job's and the unknown one");
    fs::remove_dir(root.join("something else")).unwrap();
    sup.cancel_job(1).unwrap();
    assert_eq!(folders(&root), 0, "cancelled while idle");

    let job = spawn();
    let busy = {
        let sup = Arc::clone(&sup);
        std::thread::spawn(move || {
            sup.job_call(job, method::SPIN_PROBE, vec![Value::from(30_000u64)])
        })
    };
    std::thread::sleep(Duration::from_millis(200));
    sup.cancel_job(job).unwrap();
    let error = busy.join().unwrap().unwrap().response.error.unwrap();
    assert_eq!(error.code.as_deref(), Some("cancelled"));
    assert_eq!(folders(&root), 0, "cancelled while running");

    for (name, args) in [
        (method::CRASH_PROBE, vec![]),
        (method::RETAIN_PROBE, vec![Value::from(512 * MIB)]),
    ] {
        let reply = sup.job_call(spawn(), name, args).unwrap();
        assert_eq!(reply.response.error.unwrap().name, "JobStopped", "{name}");
        assert_eq!(folders(&root), 0, "{name}");
    }

    spawn();
    sup.shutdown();
    assert_eq!(folders(&root), 0, "ended with the host");
    fs::remove_dir(&root).unwrap();
}

/// Without a private folder there is no job, rather than one with a shared folder.
#[test]
fn a_job_without_its_folder_does_not_start() {
    let root = std::env::temp_dir().join(format!("craft-job-file-{}", std::process::id()));
    fs::write(&root, "a file where the folder should be").unwrap();
    let sup = supervisor();
    sup.set_file_job_folders(root.clone()).unwrap();
    assert!(sup.spawn_job(JobKind::ReadsFiles).is_err());
    sup.shutdown();
    fs::remove_file(&root).unwrap();
}

/// Spawn cost of each kind (roadmap: measure before deciding whether only file jobs are
/// sandboxed). Prints the numbers; run with `--ignored --nocapture`.
#[test]
#[ignore]
fn spawn_cost_by_kind() {
    let sup = supervisor();
    for kind in [
        JobKind::Compute,
        JobKind::ReadsFiles,
        JobKind::Compute,
        JobKind::ReadsFiles,
    ] {
        let mut ms: Vec<f64> = (0..40)
            .map(|_| {
                let t = Instant::now();
                let job = sup.spawn_job(kind).expect("spawn");
                let took = t.elapsed().as_secs_f64() * 1e3;
                sup.cancel_job(job).expect("cancel");
                took
            })
            .collect();
        ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
        println!(
            "{kind:?}: spawn+init median {:.2} ms, p95 {:.2} ms, min {:.2} ms (n=40)",
            ms[20], ms[37], ms[0]
        );
    }
    sup.shutdown();
}
