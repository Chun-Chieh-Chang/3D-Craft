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

/// `probeIges` (ADR 1003): a good file gives its solid, a broken one the reason, each in a job of
/// its own, and neither leaves a process or a folder behind.
#[test]
fn a_file_job_tries_an_iges_file_as_an_import() {
    let good = include_bytes!("../../../../tests/fixtures/iges/plate.igs");
    let text = String::from_utf8(good.to_vec()).expect("ascii");
    let (at, _) = text.match_indices("\n108,").next().expect("a plane");
    let mut broken = good.to_vec();
    // The record of a plane ends at its first parameter: OCCT's reader in WASM never comes back.
    broken[at + 1..at + 65].copy_from_slice(format!("{:<64}", "108,0.;").as_bytes());

    let sup = supervisor();
    let probe = |data: &[u8]| {
        let job = sup.spawn_job(JobKind::ReadsFiles).expect("spawn file job");
        let blob = OwnedBlob {
            dtype: DType::U8,
            data: data.to_vec(),
        };
        let args = vec![blob_ref(0), Value::from(true)];
        let reply = sup
            .job_call_with_progress(job, method::PROBE_IGES, args, &[blob], &mut |_| {})
            .expect("probeIges answers");
        sup.cancel_job(job).expect("cancel");
        reply.response
    };

    let found = probe(good).result.expect("the plate reads");
    // Exported as surfaces: sewing them is what makes the solid.
    assert_eq!(found["sewn"].as_bool(), Some(true), "{found}");
    assert_eq!(found["faces"].as_u64(), Some(6), "{found}");
    assert_eq!(found["validAfter"].as_bool(), Some(true), "{found}");
    let volume = found["volume"].as_f64().expect("volume");
    assert!((volume / 12_000.0 - 1.0).abs() < 1e-6, "{found}");

    let refused = probe(&broken).error.expect("the broken plate is refused");
    assert!(!refused.message.is_empty(), "{refused:?}");
    let refused = probe(b"not an IGES file").error.expect("refused");
    assert!(!refused.message.is_empty(), "{refused:?}");

    sup.shutdown();
    assert_eq!(sup.live_workers(), 0);
}

/// `readStepAssembly` (F2.8, M2): an assembly STEP whose names SolidWorks-style are raw Big5 bytes, read in a job of its own: the
/// products once each, the names in the code page given (and that code page reported), the components where the file puts them,
/// the colored face, and each part as an ASCII STEP file. tests/native-parity/step-assembly.probe.ts compares all of it with WASM.
#[test]
fn a_file_job_reads_an_assembly_step() {
    let file = include_bytes!("../../../../tests/fixtures/step/assembly-big5.step");
    let sup = supervisor();
    let read = |data: &[u8], legacy: &str| {
        let job = sup.spawn_job(JobKind::ReadsFiles).expect("spawn file job");
        let blob = OwnedBlob {
            dtype: DType::U8,
            data: data.to_vec(),
        };
        let args = vec![blob_ref(0), Value::from(legacy), Value::from("Unnamed {n}")];
        let reply = sup
            .job_call_with_progress(job, method::READ_STEP_ASSEMBLY, args, &[blob], &mut |_| {})
            .expect("readStepAssembly answers");
        sup.cancel_job(job).expect("cancel");
        reply
    };

    let reply = read(file, "big5");
    let plan = reply.response.result.expect("the assembly reads");
    assert_eq!(plan["nameEncoding"].as_str(), Some("big5"), "{plan}");
    let products = plan["prototypes"].as_array().expect("products");
    let root = &products[plan["root"].as_u64().expect("root") as usize];
    assert_eq!(root["name"].as_str(), Some("夾具"), "{plan}");
    let children = root["children"].as_array().expect("components");
    let names: Vec<_> = children
        .iter()
        .map(|c| c["name"].as_str().unwrap_or(""))
        .collect();
    assert_eq!(names, ["夾具A<1>", "夾具B<1>", "夾具B<2>"], "{plan}");
    // one product for the two components of 夾具B; the second turned a quarter about z, 30 mm along x
    assert_eq!(children[1]["prototype"], children[2]["prototype"], "{plan}");
    let turned: Vec<f64> = children[1]["rotation"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v.as_f64().unwrap())
        .collect();
    let quarter = [0.0, -1.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0];
    assert!(
        turned
            .iter()
            .zip(quarter)
            .all(|(a, b)| (a - b).abs() < 1e-12),
        "{turned:?}"
    );
    assert!(
        (children[1]["translation"][0].as_f64().unwrap() - 30.0).abs() < 1e-12,
        "{plan}"
    );

    let box_part = &products[children[0]["prototype"].as_u64().unwrap() as usize];
    assert_eq!(box_part["name"].as_str(), Some("夾具A"), "{plan}");
    let part = &box_part["part"];
    assert_eq!(part["faceCount"].as_u64(), Some(6), "{plan}");
    let colors = part["faceColors"].as_array().expect("face colors");
    assert_eq!(
        colors
            .iter()
            .filter(|c| c.as_str() == Some("#ff0000"))
            .count(),
        1,
        "{plan}"
    );
    assert_eq!(reply.blobs.len(), 2, "one file a part product");
    for blob in &reply.blobs {
        assert!(blob.data.starts_with(b"ISO-10303-21;"), "a STEP file");
        assert!(
            blob.data.iter().all(|&b| b < 0x80),
            "names escaped, as ISO 10303-21 wants"
        );
    }
    let text = String::from_utf8(reply.blobs[0].data.clone()).unwrap();
    assert!(
        text.contains("\\X2\\593E5177\\X0\\A"),
        "the part is named 夾具A"
    );

    // the same bytes in English are read as Windows-1252, and say so
    let plan = read(file, "windows-1252").response.result.expect("reads");
    assert_eq!(
        plan["nameEncoding"].as_str(),
        Some("windows-1252"),
        "{plan}"
    );

    let refused = read(b"ISO-10303-21;\nnot STEP\n", "big5")
        .response
        .error
        .expect("refused");
    assert_eq!(refused.name, "KernelError", "{refused:?}");
    let half = &file[..file.len() / 2];
    assert!(
        read(half, "big5").response.error.is_some(),
        "a cut file is refused"
    );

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
    for name in [
        method::IGES_READ_PROBE,
        method::PROBE_IGES,
        method::READ_STEP_ASSEMBLY,
        method::SHAPE_READ_PROBE,
    ] {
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
    sup.set_file_spare(false); // it has a folder as well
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

fn wait_for_spare(sup: &Supervisor) -> u32 {
    let deadline = Instant::now() + Duration::from_secs(10);
    loop {
        if let Some(pid) = sup.file_spare_pid() {
            return pid;
        }
        assert!(Instant::now() < deadline, "no spare file job");
        std::thread::sleep(Duration::from_millis(5));
    }
}

/// Once files are read, the next job is ready before it is asked for, and is as locked down.
#[test]
fn the_next_file_job_is_started_ahead() {
    let root = std::env::temp_dir().join(format!("craft-job-spare-{}", std::process::id()));
    let sup = supervisor();
    sup.set_file_job_folders(root.clone()).unwrap();
    assert_eq!(sup.file_spare_pid(), None, "nothing before it is asked for");
    // Moving the folders ends the one that has its folder in the old place.
    let old = root.with_extension("old");
    sup.set_file_job_folders(old.clone()).unwrap();
    sup.prepare_file_job();
    wait_for_spare(&sup);
    sup.set_file_job_folders(root.clone()).unwrap();
    assert_eq!(
        sup.file_spare_pid(),
        None,
        "it has a folder in the old place"
    );
    assert_eq!(folders(&old), 0);
    fs::remove_dir(&old).unwrap();
    sup.prepare_file_job();
    sup.prepare_file_job(); // asking twice starts one
    let prepared = wait_for_spare(&sup);
    assert_eq!(folders(&root), 1);
    let first = sup.spawn_job(JobKind::ReadsFiles).expect("first");
    assert_eq!(sup.job_pid(first).unwrap(), prepared);
    let spare = wait_for_spare(&sup);
    assert_eq!(folders(&root), 2, "a folder each");
    assert!(process_in_app_container(spare).expect("its token"));

    let second = sup.spawn_job(JobKind::ReadsFiles).expect("second");
    assert_eq!(sup.job_pid(second).unwrap(), spare, "the ready one is used");
    let file = OwnedBlob {
        dtype: DType::U8,
        data: include_bytes!("fixtures/damaged-box.igs").to_vec(),
    };
    let reply = sup
        .job_call_with_progress(
            second,
            method::IGES_READ_PROBE,
            vec![blob_ref(0)],
            &[file],
            &mut |_| {},
        )
        .unwrap();
    assert_eq!(
        reply.response.result.expect("result")["faces"].as_u64(),
        Some(5)
    );
    let third = wait_for_spare(&sup);
    assert_ne!(third, spare, "each job is a process of its own");

    // One that ended while it waited is not handed out.
    kill(third);
    let fourth = sup.spawn_job(JobKind::ReadsFiles).expect("fourth");
    assert_ne!(sup.job_pid(fourth).unwrap(), third);
    assert!(
        !sup.job_call(fourth, method::MEMORY_PROBE, vec![])
            .unwrap()
            .is_error
    );

    // A new cap reaches the next job, although one with the old cap was ready.
    wait_for_spare(&sup);
    sup.set_file_job_memory_limit(256 << 20);
    let capped = sup.spawn_job(JobKind::ReadsFiles).expect("capped");
    let reply = sup
        .job_call(capped, method::RETAIN_PROBE, vec![Value::from(512 * MIB)])
        .unwrap();
    let error = reply.response.error.expect("over the new cap");
    assert_eq!(error.params.unwrap().as_str(), Some("memoryLimit"));

    for job in [first, second, fourth] {
        sup.cancel_job(job).unwrap();
    }
    let last = wait_for_spare(&sup);
    sup.shutdown();
    assert!(!is_running(last), "it ends with the host");
    assert_eq!(sup.live_workers(), 0);
    assert_eq!(folders(&root), 0);
    fs::remove_dir(&root).unwrap();
}

/// A job that is only being started when the host stops does not outlive it either.
#[test]
fn stopping_while_the_next_job_starts_leaves_nothing() {
    let root = std::env::temp_dir().join(format!("craft-job-stop-{}", std::process::id()));
    for wait in [0, 5, 20, 60, 120] {
        let sup = supervisor();
        sup.set_file_job_folders(root.clone()).unwrap();
        sup.spawn_job(JobKind::ReadsFiles).expect("job");
        std::thread::sleep(Duration::from_millis(wait));
        sup.shutdown();
        assert_eq!(sup.live_workers(), 0, "{wait} ms");
        assert_eq!(folders(&root), 0, "{wait} ms");
    }
    fs::remove_dir(&root).unwrap();
}

fn kill(pid: u32) {
    let status = std::process::Command::new("taskkill")
        .args(["/F", "/PID", &pid.to_string()])
        .output()
        .expect("taskkill");
    assert!(status.status.success());
    while is_running(pid) {
        std::thread::sleep(Duration::from_millis(5));
    }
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
    sup.set_file_spare(false);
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
    // The page's view of one file: get a job, read a small file, end the job.
    let read = |sup: &Supervisor| {
        let started = Instant::now();
        let job = sup.spawn_job(JobKind::ReadsFiles).expect("spawn");
        let file = OwnedBlob {
            dtype: DType::U8,
            data: include_bytes!("fixtures/damaged-box.igs").to_vec(),
        };
        let reply = sup
            .job_call_with_progress(
                job,
                method::IGES_READ_PROBE,
                vec![blob_ref(0)],
                &[file],
                &mut |_| {},
            )
            .expect("read");
        let took = started.elapsed().as_secs_f64() * 1e3;
        assert!(!reply.is_error);
        sup.cancel_job(job).expect("cancel");
        took
    };
    for (name, spare, pause) in [
        ("no spare", false, 0),
        ("spare, files one after another", true, 0),
        ("spare, 300 ms between files", true, 300),
    ] {
        sup.set_file_spare(spare);
        read(&sup);
        let mut ms: Vec<f64> = (0..40)
            .map(|_| {
                std::thread::sleep(Duration::from_millis(pause));
                read(&sup)
            })
            .collect();
        ms.sort_by(|a, b| a.partial_cmp(b).unwrap());
        println!(
            "read a small IGES file, {name}: median {:.2} ms, p95 {:.2} ms, max {:.2} ms (n=40)",
            ms[20], ms[37], ms[39]
        );
    }
    let mut channel_memory = Vec::new();
    for kind in [JobKind::Compute, JobKind::ReadsFiles] {
        let job = sup.spawn_job(kind).expect("spawn");
        let reply = sup.job_call(job, method::MEMORY_PROBE, vec![]).unwrap();
        channel_memory.push(format!("{kind:?} {}", reply.response.result.unwrap()));
        sup.cancel_job(job).unwrap();
    }
    println!("memory of an idle job: {channel_memory:?}");
    sup.shutdown();
}
