//! File-reading jobs run in the AppContainer with a per-process memory cap (ADR 1002), driven
//! against the real worker. `src/sandbox.rs` proves what the container cannot reach; this file
//! proves that `JobKind::ReadsFiles` really goes through it and that the worker still does its job
//! there.
#![cfg(windows)]

use std::path::PathBuf;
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
    assert!(
        capped.is_error,
        "512 MiB in a 256 MiB job must fail: {:?}",
        capped.response
    );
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
    let deadline = Instant::now() + Duration::from_secs(5);
    while process_in_app_container(pid).is_ok() && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    assert!(
        process_in_app_container(pid).is_err(),
        "process {pid} still exists"
    );
    sup.shutdown();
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
