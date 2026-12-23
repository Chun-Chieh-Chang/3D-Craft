//! Reads every `.igs` file of a folder with `probeIges`, each in a file job of its own, and prints one
//! JSON line per file. tests/native-parity/iges.probe.ts compares them with what the WASM kernel says.
//!
//! Usage: `iges_probe <craft-worker> <folder> <seconds before a file is given up>`
use std::sync::mpsc;
use std::time::{Duration, Instant};

use craft_host::{JobKind, Supervisor, DEFAULT_HEAP_GROWTH_LIMIT};
use craft_protocol::frame::{blob_ref, DType, OwnedBlob};
use craft_protocol::rpc::method;

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let limit = Duration::from_secs(args[3].parse().expect("seconds"));
    let sup = Supervisor::new(args[1].clone().into(), DEFAULT_HEAP_GROWTH_LIMIT).expect("host");
    let mut files: Vec<_> = std::fs::read_dir(&args[2])
        .expect("folder")
        .map(|entry| entry.expect("entry").path())
        .filter(|path| path.extension().is_some_and(|e| e == "igs"))
        .collect();
    files.sort();
    for path in files {
        let file = OwnedBlob {
            dtype: DType::U8,
            data: std::fs::read(&path).expect("file"),
        };
        let job = sup.spawn_job(JobKind::ReadsFiles).expect("job");
        let started = Instant::now();
        let reply = std::thread::scope(|scope| {
            let (done, waiting) = mpsc::channel::<()>();
            let sup = &sup;
            scope.spawn(move || {
                if waiting.recv_timeout(limit) == Err(mpsc::RecvTimeoutError::Timeout) {
                    let _ = sup.cancel_job(job);
                }
            });
            let args = vec![blob_ref(0), true.into()];
            let reply =
                sup.job_call_with_progress(job, method::PROBE_IGES, args, &[file], &mut |_| {});
            drop(done);
            reply.expect("reply")
        });
        let ms = started.elapsed().as_secs_f64() * 1e3;
        let _ = sup.cancel_job(job);
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        // rmpv prints JSON, except for numbers that are not finite.
        let (key, value) = match (reply.response.result, reply.response.error) {
            (Some(found), _) => ("found", found.to_string()),
            (_, Some(e)) if e.name == "KernelError" => ("refused", format!("{:?}", e.message)),
            (_, e) => (
                "stopped",
                format!("{:?}", e.map(|e| format!("{e:?}")).unwrap_or_default()),
            ),
        };
        println!("{{\"file\":{name:?},\"ms\":{ms:.2},\"{key}\":{value}}}");
    }
}
