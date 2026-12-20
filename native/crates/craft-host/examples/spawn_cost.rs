//! Measures the real cost of starting a `craft-worker` (process spawn + DLL mapping + kernel
//! `init`) and of a host↔worker round trip, with the median and P95 over N samples.
//!
//! This is the evidence M1b item 6 and the M2 `probeIges < 40 ms` threshold need: the first run
//! also pays the antivirus scan of the worker binary and the OCCT DLLs, so a warm-up round is
//! printed separately. It is not a real-shell (WebView2) end-to-end measurement — that is M1b
//! item 6's `verify:ui` run.
//!
//! Usage: `cargo run -p craft-host --example spawn_cost -- [worker_exe] [N]`

use std::path::PathBuf;
use std::time::{Duration, Instant};

use craft_host::{Supervisor, DEFAULT_HEAP_GROWTH_LIMIT};
use craft_protocol::frame::{blob_ref, DType, OwnedBlob};
use craft_protocol::rpc::method;

fn worker_exe() -> PathBuf {
    if let Some(arg) = std::env::args().nth(1) {
        return PathBuf::from(arg);
    }
    let exe = std::env::current_exe().expect("current exe");
    let name = if cfg!(windows) {
        "craft-worker.exe"
    } else {
        "craft-worker"
    };
    // examples/ -> debug/ -> target profile dir holds the worker binary
    for dir in exe.ancestors().skip(1).take(3) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            return candidate;
        }
    }
    panic!("craft-worker binary not found; pass its path as the first argument");
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return f64::NAN;
    }
    let rank = (p / 100.0 * (sorted.len() - 1) as f64).round() as usize;
    sorted[rank.min(sorted.len() - 1)]
}

fn report(label: &str, samples: &mut [f64]) {
    samples.sort_by(|a, b| a.partial_cmp(b).unwrap());
    println!(
        "{label}: n={} min={:.2} ms median={:.2} ms p95={:.2} ms max={:.2} ms",
        samples.len(),
        samples[0],
        percentile(samples, 50.0),
        percentile(samples, 95.0),
        samples[samples.len() - 1]
    );
}

fn main() {
    let exe = worker_exe();
    let n: usize = std::env::args()
        .nth(2)
        .and_then(|s| s.parse().ok())
        .unwrap_or(20);
    println!("worker: {}", exe.display());

    // One warm-up supervisor: OS file cache and antivirus first scan are not steady-state costs.
    {
        let started = Instant::now();
        let sup = Supervisor::new(exe.clone(), DEFAULT_HEAP_GROWTH_LIMIT).expect("supervisor");
        sup.start().expect("start");
        let start_ms = started.elapsed().as_secs_f64() * 1000.0;
        let standby_started = Instant::now();
        while sup.standby_pid().is_err() {
            std::thread::sleep(Duration::from_millis(2));
        }
        let standby_ms = standby_started.elapsed().as_secs_f64() * 1000.0;
        println!("warm-up (cold cache): start={start_ms:.2} ms standby={standby_ms:.2} ms");
        sup.shutdown();
    }

    let mut start_samples = Vec::with_capacity(n);
    let mut standby_samples = Vec::with_capacity(n);
    for _ in 0..n {
        let started = Instant::now();
        let sup = Supervisor::new(exe.clone(), DEFAULT_HEAP_GROWTH_LIMIT).expect("supervisor");
        sup.start().expect("start");
        start_samples.push(started.elapsed().as_secs_f64() * 1000.0);
        let standby_started = Instant::now();
        while sup.standby_pid().is_err() {
            std::thread::sleep(Duration::from_millis(2));
        }
        standby_samples.push(standby_started.elapsed().as_secs_f64() * 1000.0);
        sup.shutdown();
    }
    report("spawn+init (active)", &mut start_samples);
    report(
        "standby warm (spawn+init+session replay)",
        &mut standby_samples,
    );

    // Host↔worker round trip for a 1 MiB blob echo (pipe only; no WebView2 in this number).
    let sup = Supervisor::new(exe, DEFAULT_HEAP_GROWTH_LIMIT).expect("supervisor");
    sup.start().expect("start");
    let payload = vec![0xA5u8; 1024 * 1024];
    let blob = OwnedBlob {
        dtype: DType::U8,
        data: payload,
    };
    let mut round_trips = Vec::with_capacity(200);
    for i in 0..200 {
        let started = Instant::now();
        let reply = sup
            .invoke_with_blobs(
                method::ECHO_BLOBS,
                vec![blob_ref(0)],
                std::slice::from_ref(&blob),
            )
            .expect("echoBlobs");
        assert!(!reply.is_error && reply.blobs.len() == 1);
        let ms = started.elapsed().as_secs_f64() * 1000.0;
        if i >= 10 {
            // skip the first few: they include the first large-frame allocation
            round_trips.push(ms);
        }
    }
    report("echoBlobs 1 MiB host<->worker round trip", &mut round_trips);
    sup.shutdown();
}
