//! The engine process (roadmap M3, ADR 1008) under the supervisor, in the AppContainer: Node, the TypeScript engine and the native
//! OCCT binding as `npm run native:engine` stages them. Ignored by a plain `cargo test`, because the staged folder needs npm and the
//! binding; run them with `npm run verify:engine`. What the engine answers is compared with WASM in tests/native-parity/engine.probe.ts.

#![cfg(windows)]

use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};

use craft_host::{process_in_app_container, EngineProgram, JobKind, RoutedReply, Supervisor};
use craft_protocol::frame::{blob_ref, DType, OwnedBlob};
use craft_protocol::rpc::method;
use rmpv::Value;

const MIB: u64 = 1024 * 1024;

fn repository() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../..")
        .canonicalize()
        .map(|p| PathBuf::from(p.to_string_lossy().trim_start_matches(r"\\?\")))
        .expect("the repository")
}

fn engine() -> EngineProgram {
    // the desktop app in a folder of its own, installed or built, in place of the staged engine
    if let Some(app) = std::env::var_os("CRAFT_ENGINE_APP") {
        return EngineProgram::in_app(&PathBuf::from(app)).expect("the engine of the app");
    }
    let folder = repository().join(r"native\target\engine");
    let program = EngineProgram::in_folder(folder);
    assert!(
        program.node.is_file(),
        "{} is missing: npm run native:engine",
        program.node.display()
    );
    program
}

fn supervisor(limit: u64) -> Supervisor {
    // Beside target/<profile>/deps or deeper: see supervisor_integration.rs.
    let exe = std::env::current_exe().expect("test exe");
    let worker = exe
        .ancestors()
        .map(|d| d.join("craft-worker.exe"))
        .find(|p| p.is_file())
        .or_else(|| {
            let app = std::env::var_os("CRAFT_ENGINE_APP")?;
            Some(PathBuf::from(app).join("craft-worker.exe"))
        })
        .expect("cargo build -p craft-worker first");
    Supervisor::with_engine(worker, engine(), limit).expect("supervisor")
}

fn wait<T>(what: &str, mut ready: impl FnMut() -> Option<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(value) = ready() {
            return value;
        }
        assert!(start.elapsed() < Duration::from_secs(30), "no {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

fn get<'a>(value: &'a Value, key: &str) -> &'a Value {
    value
        .as_map()
        .and_then(|m| m.iter().find(|(k, _)| k.as_str() == Some(key)))
        .map(|(_, v)| v)
        .unwrap_or_else(|| panic!("no {key} in {value}"))
}

fn bytes(data: Vec<u8>) -> OwnedBlob {
    OwnedBlob {
        dtype: DType::U8,
        data,
    }
}

fn part_file() -> OwnedBlob {
    let file = repository().join("tests/fixtures/old-versions/v17-hole.3dbx");
    bytes(std::fs::read(file).expect("the part"))
}

/// `buildPart` of a saved part: reads the file, solves its sketches, builds it with OCCT and meshes it.
fn build(sup: &Supervisor, key: &str) -> RoutedReply {
    sup.invoke_with_blobs("buildPart", vec![key.into(), blob_ref(0)], &[part_file()])
        .expect("buildPart")
}

/// The answer of `buildPart` without its times.
fn built(reply: &RoutedReply) -> (String, Vec<Vec<u8>>) {
    assert!(!reply.is_error, "{:?}", reply.response.error);
    let result = reply.response.result.as_ref().expect("a result");
    let names = get(result, "faceNames").to_string();
    assert!(names.len() > 20, "no faces: {names}");
    let blobs: Vec<_> = reply.blobs.iter().map(|b| b.data.clone()).collect();
    assert!(blobs.iter().map(Vec::len).sum::<usize>() > 1000, "no mesh");
    (names, blobs)
}

#[test]
#[ignore = "needs npm run native:engine"]
fn the_engine_builds_a_part_in_the_container() {
    let sup = supervisor(512 * MIB);
    let started = Instant::now();
    sup.start().expect("start");
    let start = started.elapsed();
    let idle = sup.active_memory().unwrap() / MIB;
    assert!(process_in_app_container(sup.active_pid().unwrap()).expect("token"));
    let mut stages = Vec::new();
    let first = Instant::now();
    let reply = sup
        .invoke_with_progress(
            "buildPart",
            vec!["a".into(), blob_ref(0)],
            &[part_file()],
            &mut |p| stages.extend(p.label),
        )
        .expect("buildPart");
    let first = first.elapsed();
    let one = built(&reply);
    assert!(!stages.is_empty(), "the stages come before the answer");
    let again = Instant::now();
    assert_eq!(one, built(&build(&sup, "b")), "the same part the same way");
    println!(
        "start {start:?}, idle {idle} MiB, first part {first:?}, second {:?}, private {} MiB, stages {stages:?}",
        again.elapsed(),
        sup.active_memory().unwrap() / MIB
    );
    // jobs stay with craft-worker
    let job = sup.spawn_job(JobKind::Compute).expect("job");
    assert!(!process_in_app_container(sup.job_pid(job).unwrap()).expect("token"));
}

#[test]
#[ignore = "needs npm run native:engine"]
fn printing_does_not_reach_the_reply_channel() {
    let sup = supervisor(512 * MIB);
    let data: Vec<u8> = (0..5_000_000u32).map(|i| (i % 251) as u8).collect();
    for _ in 0..20 {
        let reply = sup.invoke(method::STDOUT_PROBE, vec![]).expect("print");
        assert!(!reply.is_error, "{:?}", reply.response.error);
        let reply = sup
            .invoke_with_blobs(
                method::ECHO_BLOBS,
                vec![blob_ref(0)],
                &[bytes(data.clone())],
            )
            .expect("echo");
        assert!(reply.blobs[0].data == data, "the echo differs");
    }
}

/// Each way of losing the process: the call that was running says so, and the next one is answered by another process that knows
/// the session.
#[test]
#[ignore = "needs npm run native:engine"]
fn a_lost_engine_is_replaced_with_its_session() {
    let sup = Arc::new(supervisor(512 * MIB));
    let blob = bytes(vec![7; 1000]);
    let ok = |r: RoutedReply| assert!(!r.is_error, "{:?}", r.response.error);
    ok(sup
        .invoke(method::SET_LOCALE, vec!["zh-TW".into()])
        .unwrap());
    ok(sup
        .invoke_with_blobs(method::ADD_BLOB, vec!["file".into(), blob_ref(0)], &[blob])
        .unwrap());
    ok(sup
        .invoke(method::RETAIN_PARTS, vec!["kept".into()])
        .unwrap());
    let expected = built(&build(&sup, "kept"));
    for with_standby in [true, false] {
        for how in ["crash", "trap", "cancel", "kill"] {
            if with_standby {
                wait("standby", || sup.standby_pid().ok());
            } else {
                // an idle standby that died is not promoted either
                kill(wait("standby", || sup.standby_pid().ok()));
                // it ends shortly after taskkill has returned
                wait("end of the standby", || {
                    (sup.live_workers() == 1).then_some(())
                });
            }
            let old = sup.active_pid().unwrap();
            let lost = match how {
                "crash" => sup.invoke(method::CRASH_PROBE, vec![]).unwrap(),
                "trap" => sup.invoke("trapProbe", vec![]).unwrap(),
                "cancel" => {
                    let other = Arc::clone(&sup);
                    let call = std::thread::spawn(move || {
                        other.invoke(method::SPIN_PROBE, vec![60_000.into()])
                    });
                    std::thread::sleep(Duration::from_millis(200));
                    sup.cancel_active().expect("cancel");
                    call.join().unwrap().unwrap()
                }
                _ => {
                    kill(old);
                    sup.invoke(method::MEMORY_PROBE, vec![]).unwrap()
                }
            };
            let error = lost.response.error.expect("the call is lost");
            assert_eq!(error.name, "KernelCrash", "{how}: {error:?}");
            let started = Instant::now();
            let part = built(&build(&sup, "kept"));
            println!(
                "{how}, standby {with_standby}: next part after {:?}",
                started.elapsed()
            );
            assert_eq!(part, expected, "{how}");
            assert_ne!(sup.active_pid().unwrap(), old, "{how}: another process");
            assert!(process_in_app_container(sup.active_pid().unwrap()).expect("token"));
            let session = sup.invoke(method::SESSION_PROBE, vec![]).unwrap();
            let session = session.response.result.expect("session");
            assert_eq!(get(&session, "locale").as_str(), Some("zh-TW"), "{how}");
            assert_eq!(get(&session, "blobs").to_string(), r#"["file"]"#, "{how}");
            assert_eq!(get(&session, "retainedParts").to_string(), r#"["kept"]"#);
        }
    }
}

#[test]
#[ignore = "needs npm run native:engine"]
fn an_engine_past_the_high_water_mark_is_replaced() {
    let sup = supervisor(1); // any growth is past it
    sup.start().expect("start");
    let old = sup.active_pid().unwrap();
    let reply = build(&sup, "a");
    let expected = built(&reply);
    assert!(reply.recycled, "the reply says that the engine is replaced");
    wait("successor", || sup.active_pid().ok().filter(|p| *p != old));
    assert_eq!(built(&build(&sup, "a")), expected);
}

#[test]
#[ignore = "needs npm run native:engine"]
fn stopping_ends_the_engines_and_their_folders() {
    let root = std::env::temp_dir().join(format!("craft-engines-{}", std::process::id()));
    let sup = supervisor(512 * MIB);
    sup.set_file_job_folders(root.clone()).expect("folders");
    sup.start().expect("start");
    wait("standby", || sup.standby_pid().ok());
    let folders = || std::fs::read_dir(&root).map_or(0, |d| d.count());
    assert_eq!(folders(), 2, "one each");
    sup.shutdown();
    assert_eq!(sup.live_workers(), 0);
    drop(sup);
    assert_eq!(folders(), 0);
    let _ = std::fs::remove_dir(&root);
}

fn kill(pid: u32) {
    let done = std::process::Command::new("taskkill")
        .args(["/F", "/PID", &pid.to_string()])
        .output()
        .expect("taskkill");
    assert!(done.status.success(), "{done:?}");
}
