//! M2 probe: replays the distances of a WASM motion sweep natively. Input written by
//! tests/native-parity/motion-heavy.probe.ts (into `out/motion-heavy/`): `<prefix>-base<i>.bin` (BinTools shapes, the parts in
//! their body's coordinates) and `<prefix>-calls.txt`, one distance per line:
//! `measure baseA m[12] baseB m[12] wasm_ms wasm_distance`.
//!
//! Each measure is replayed as `motionClearance.measure` does it: every part located once
//! (`located`, shared geometry), the distances, then the located shapes dropped.
//!
//! `motion_replay <dir> <prefix> [rounds]` prints one JSON object per round.

use std::collections::HashMap;
use std::env;
use std::fs;
use std::process::ExitCode;
use std::time::Instant;

use craft_kernel::KernelContext;

struct Call {
    measure: u32,
    a: (usize, [f64; 12]),
    b: (usize, [f64; 12]),
    wasm_ms: f64,
    wasm_d: f64,
}

fn parse(line: &str) -> Option<Call> {
    let v: Vec<f64> = line
        .split_whitespace()
        .map(|x| x.parse().ok())
        .collect::<Option<_>>()?;
    if v.len() != 1 + 13 + 13 + 2 {
        return None;
    }
    let m = |o: usize| -> [f64; 12] { v[o..o + 12].try_into().unwrap() };
    Some(Call {
        measure: v[0] as u32,
        a: (v[1] as usize, m(2)),
        b: (v[14] as usize, m(15)),
        wasm_ms: v[27],
        wasm_d: v[28],
    })
}

fn key(base: usize, m: &[f64; 12]) -> String {
    format!(
        "{base}:{}",
        m.iter()
            .map(|x| x.to_bits().to_string())
            .collect::<Vec<_>>()
            .join(",")
    )
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    if args.len() < 3 {
        eprintln!("usage: motion_replay <dir> <prefix> [rounds]");
        return ExitCode::from(2);
    }
    let (dir, prefix) = (&args[1], &args[2]);
    let rounds: usize = args.get(3).and_then(|s| s.parse().ok()).unwrap_or(3);
    let text = fs::read_to_string(format!("{dir}/{prefix}-calls.txt")).expect("calls");
    let calls: Vec<Call> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| parse(l).expect("bad line"))
        .collect();
    let ctx = KernelContext::new();
    let nbases = calls.iter().map(|c| c.a.0.max(c.b.0)).max().unwrap() + 1;
    let bases: Vec<_> = (0..nbases)
        .map(|i| {
            ctx.shape_from_bytes(&fs::read(format!("{dir}/{prefix}-base{i}.bin")).expect("base"))
                .expect("BinTools read")
        })
        .collect();
    let wasm_ms: f64 = calls.iter().map(|c| c.wasm_ms).sum();
    let measures: Vec<u32> = {
        let mut m: Vec<u32> = calls.iter().map(|c| c.measure).collect();
        m.dedup();
        m
    };
    for round in 0..rounds {
        let mut dist_ms = 0.0;
        let mut per_measure: Vec<f64> = Vec::new();
        let mut max_diff: f64 = 0.0;
        let all = Instant::now();
        for &mi in &measures {
            let t_measure = Instant::now();
            let mut located = HashMap::new();
            for c in calls.iter().filter(|c| c.measure == mi) {
                for (b, m) in [&c.a, &c.b] {
                    located
                        .entry(key(*b, m))
                        .or_insert_with(|| ctx.located(&bases[*b], m).expect("located"));
                }
                let a = &located[&key(c.a.0, &c.a.1)];
                let b = &located[&key(c.b.0, &c.b.1)];
                let t = Instant::now();
                let d = ctx.distance(a, b).expect("distance");
                dist_ms += t.elapsed().as_secs_f64() * 1e3;
                max_diff = max_diff.max((d.distance - c.wasm_d).abs());
            }
            drop(located);
            per_measure.push(t_measure.elapsed().as_secs_f64() * 1e3);
        }
        let total_ms = all.elapsed().as_secs_f64() * 1e3;
        per_measure.sort_by(|a, b| a.partial_cmp(b).unwrap());
        let med = per_measure[per_measure.len() / 2];
        let p95 = per_measure[(per_measure.len() * 95 / 100).min(per_measure.len() - 1)];
        println!(
            "{{\"round\":{round},\"calls\":{},\"measures\":{},\"native_total_ms\":{total_ms:.1},\"native_distance_ms\":{dist_ms:.1},\"wasm_distance_ms\":{wasm_ms:.1},\"speedup_distance\":{:.2},\"measure_median_ms\":{med:.2},\"measure_p95_ms\":{p95:.2},\"max_abs_diff_mm\":{max_diff:e},\"live_shapes_after\":{}}}",
            calls.len(),
            measures.len(),
            wasm_ms / dist_ms,
            ctx.live_shapes()
        );
    }
    ExitCode::SUCCESS
}
