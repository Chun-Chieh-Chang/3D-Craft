//! Milestone 0 (M0) Vertical Benchmarks & Ground-Truth Parity Suite.
//!
//! Covers:
//! 1. Benchmark 1: 4-start 6-turn real helical thread B-spline boolean rebuild × 20 iterations
//!    (verified against closed-form screw-sweep analytical volume + Win32 `PrivateUsage` curve).
//! 2. Benchmark 2: `tests/fixtures/public-cad/osf-sheet-press/*.step` import (`repairImport`)
//!    + oneTBB parallel `BRepMesh_IncrementalMesh(..., InParallel = true)` × 10 passes.
//! 3. Benchmark 3: Closed periodic B-spline solid pair `Located(TopLoc_Location)` +
//!    `BRepExtrema_DistShapeShape` for 2,000 and 12,720 frames (`AGENTS.md` §3.5).

use craft_kernel::mem::process_memory;
use craft_kernel::{BoolOp, Frame, Hand, KernelContext, MeshOptions, ThreadSpec};
use std::f64::consts::PI;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

fn repo_root() -> PathBuf {
    let manifest = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    manifest
        .ancestors()
        .nth(3)
        .expect("repo root 3 levels above craft-kernel")
        .to_path_buf()
}

/// Exact trapezoid tooth generator matching `toothAt` in `tests/phase3/thread.test.ts`.
fn tooth_at(rb: f64, zc: f64, wb: f64, h: f64, a1: f64, a2: f64, e: f64) -> [[f64; 2]; 4] {
    let t1 = a1.tan();
    let t2 = a2.tan();
    [
        [rb - e, zc - wb * 0.5 - e * t1],
        [rb - e, zc + wb * 0.5 + e * t2],
        [rb + h, zc + wb * 0.5 - h * t2],
        [rb + h, zc - wb * 0.5 + h * t1],
    ]
}

/// Closed-form volume added by fusing `starts` external threads onto cylinder radius `rb` over `[from, to]`.
/// Profile part outside `r >= rb` is a trapezoid of base `w_rb = wb` (since tooth is drawn at `rb` with flanks `a1, a2` narrowing outward),
/// top width `w_top = wb - h*(tan(a1) + tan(a2))` at `rb + h`.
#[allow(clippy::too_many_arguments)]
fn expected_external_thread_added_volume(
    rb: f64,
    wb: f64,
    h: f64,
    a1: f64,
    a2: f64,
    pitch: f64,
    starts: i32,
    from: f64,
    to: f64,
) -> f64 {
    let pts = [
        [rb, -wb * 0.5],
        [rb, wb * 0.5],
        [rb + h, wb * 0.5 - h * a2.tan()],
        [rb + h, -wb * 0.5 + h * a1.tan()],
    ];
    let mut area2 = 0.0;
    let mut cr_num = 0.0;
    for i in 0..4 {
        let [r0, z0] = pts[i];
        let [r1, z1] = pts[(i + 1) % 4];
        let w = r0 * z1 - r1 * z0;
        area2 += w;
        cr_num += (r0 + r1) * w;
    }
    let area = (area2 * 0.5).abs();
    let cr = cr_num / (3.0 * area2);
    let lead = pitch * (starts as f64);
    let length = to - from;
    ((starts as f64) * 2.0 * PI * area / lead) * (cr * length)
}

pub fn closed_lobe_points() -> [[f64; 2]; 8] {
    let mut pts = [[0.0, 0.0]; 8];
    for (k, pt) in pts.iter_mut().enumerate() {
        let theta = 2.0 * PI * (k as f64) / 8.0;
        let r = 15.0 + 3.0 * (3.0 * theta).cos();
        *pt = [r * theta.cos(), r * theta.sin()];
    }
    pts
}

pub fn frame_motion_matrix(step: usize) -> [f64; 12] {
    let t = (step as f64) * 0.017;
    let yaw = 0.4 * t.sin();
    let pitch = 0.15 * (0.7 * t).cos();
    let cy = yaw.cos();
    let sy = yaw.sin();
    let cp = pitch.cos();
    let sp = pitch.sin();

    // Proper rigid rotation R = Rz(yaw) * Ry(pitch), det(R) == +1
    let r00 = cy * cp;
    let r01 = -sy;
    let r02 = cy * sp;
    let r10 = sy * cp;
    let r11 = cy;
    let r12 = sy * sp;
    let r20 = -sp;
    let r21 = 0.0;
    let r22 = cp;

    let tx = 42.0 + 3.5 * t.cos();
    let ty = 4.0 * t.sin();
    let tz = 1.5 * (2.0 * t).sin();

    [r00, r01, r02, tx, r10, r11, r12, ty, r20, r21, r22, tz]
}

#[test]
fn m0_vertical_benchmarks_and_ground_truth_verification() {
    let ctx = KernelContext::new();
    assert_eq!(KernelContext::occt_version(), "8.0.1");

    let mem_init = process_memory().expect("initial OS memory probe");
    assert!(
        mem_init.private_bytes > 0,
        "AGENTS.md §3.1 ground-truth check"
    );

    // =========================================================================
    // BENCHMARK 1: 4-start, 6-turn real helical thread + boolean fuse × 20
    // =========================================================================
    let rb = 8.0_f64;
    let z0 = 0.0_f64;
    let z1 = 50.0_f64;
    let from = 1.0_f64;
    let to = 49.0_f64; // L = 48 mm, lead = 2.0 * 4 = 8.0 mm => 6 full lead turns, 4 starts
    let pitch = 2.0_f64;
    let starts = 4_i32;
    let wb = 1.35_f64;
    let h = 0.75_f64;
    let flank = 30.0_f64.to_radians();
    let embed = 0.15_f64;

    let blank_poly = [[0.0, z0], [rb, z0], [rb, z1], [0.0, z1]];
    let tooth_poly = tooth_at(rb, from, wb, h, flank, flank, embed);
    let spec = ThreadSpec {
        axis_origin: [0.0, 0.0, 0.0],
        axis_dir: [0.0, 0.0, 1.0],
        pitch,
        starts,
        hand: Hand::Right,
        from,
        to,
        taper: 0.0,
        phase: 0.0,
        fade_turns_in: 0.0,
        fade_turns_out: 0.0,
    };

    let cyl_vol_exact = PI * rb * rb * (z1 - z0);
    let added_vol_exact =
        expected_external_thread_added_volume(rb, wb, h, flank, flank, pitch, starts, from, to);
    let total_vol_exact = cyl_vol_exact + added_vol_exact;

    let mem_b1_start = process_memory().expect("B1 start memory");
    let t_b1 = Instant::now();
    let mut b1_vol = 0.0_f64;
    let mut b1_area = 0.0_f64;
    let mut b1_topo = None;
    let mut mem_b1_iter10 = mem_b1_start;

    for iter in 0..20 {
        let blank = ctx
            .revolve_polygon(
                Frame::XZ,
                &blank_poly,
                [0.0, 0.0, 0.0],
                [0.0, 0.0, 1.0],
                2.0 * PI,
            )
            .expect("revolve cylinder blank");
        let tool = ctx
            .thread_tool(Frame::XZ, &tooth_poly, spec)
            .expect("build 4-start 6-turn thread tool");
        let fused = ctx
            .boolean(BoolOp::Fuse, &blank, &tool, true)
            .expect("fuse thread onto cylinder");
        if iter == 0 {
            assert!(
                ctx.is_valid(&fused),
                "fused 4-start thread solid must pass BRepCheck"
            );
            let mp = ctx
                .mass_props(&fused, Some(1e-9))
                .expect("adaptive mass_props on thread");
            let topo = ctx.topology(&fused).expect("thread topology");
            b1_vol = mp.volume;
            b1_area = mp.area;
            b1_topo = Some(topo);
        }
        if iter == 9 {
            mem_b1_iter10 = process_memory().expect("B1 iter 10 memory");
        }
    }
    let b1_elapsed = t_b1.elapsed();
    let mem_b1_end = process_memory().expect("B1 end memory");
    assert_eq!(ctx.live_shapes(), 0, "all B1 ShapeHandles must drop to 0");

    let b1_topo = b1_topo.expect("B1 topology recorded");
    let rel_err_analytical = ((b1_vol - total_vol_exact) / total_vol_exact).abs();
    assert!(
        rel_err_analytical < 5e-6,
        "4-start 6-turn thread volume {b1_vol:.9} diverged from analytical closed-form {total_vol_exact:.9} (rel_err={rel_err_analytical:.3e})"
    );
    assert_eq!(b1_topo.solids, 1);

    // =========================================================================
    // BENCHMARK 2: Public STEP fixtures (`repairImport`) + TBB parallel meshing
    // =========================================================================
    let root = repo_root();
    let step_rel_paths = [
        "tests/fixtures/public-cad/osf-sheet-press/mounting-bracket.step",
        "tests/fixtures/public-cad/osf-sheet-press/upper-sheet-metal-enclosure.step",
        "tests/fixtures/public-cad/osf-sheet-press/astm-d695-mold.step",
        "tests/fixtures/public-cad/osf-sheet-press/astm-d638-mold.step",
        "tests/fixtures/public-cad/osf-sheet-press/sheet-press-assembly.step",
    ];

    let mut imported = Vec::with_capacity(step_rel_paths.len());
    let t_b2_import = Instant::now();
    for rel in step_rel_paths {
        let p: PathBuf = root.join(Path::new(rel));
        let bytes = fs::read(&p).unwrap_or_else(|e| panic!("failed reading {}: {e}", p.display()));
        let res = ctx
            .import_step(&bytes, 1e-3)
            .expect("STEP import + repairImport");
        assert!(res.valid_after, "repaired STEP fixture {rel} must be valid");
        let topo = ctx.topology(&res.shape).expect("STEP topology");
        let mp = ctx.mass_props(&res.shape, None).expect("STEP massProps");
        assert!(mp.volume > 0.0 && mp.area > 0.0);
        imported.push((rel, res.shape, topo, mp));
    }
    let b2_import_ms = t_b2_import.elapsed().as_secs_f64() * 1000.0;

    let fine_opts_parallel = MeshOptions {
        tolerance: Some(0.005),
        relative: 5e-4,
        angular: 0.10,
        in_parallel: true,
    };
    let fine_opts_serial = MeshOptions {
        in_parallel: false,
        ..fine_opts_parallel
    };

    // Warm-up + 10 passes of fine TBB parallel meshing across all 5 public CAD STEP models
    let mut b2_total_tris_per_pass = 0_u64;
    let t_b2_par = Instant::now();
    for pass in 0..10 {
        let mut tris = 0_u64;
        for (_, shape, _, _) in &imported {
            let m = ctx
                .mesh(shape, fine_opts_parallel)
                .expect("parallel TBB mesh");
            assert!(m.triangle_count > 0 && m.vertex_count > 0);
            tris += m.triangle_count as u64;
        }
        if pass == 0 {
            b2_total_tris_per_pass = tris;
        }
    }
    let b2_par_ms = t_b2_par.elapsed().as_secs_f64() * 1000.0;

    // 2 passes single-threaded native meshing on the exact same shapes for native TBB speedup observation
    let t_b2_ser = Instant::now();
    for _ in 0..2 {
        for (_, shape, _, _) in &imported {
            let m = ctx
                .mesh(shape, fine_opts_serial)
                .expect("serial native mesh");
            assert!(m.triangle_count > 0);
        }
    }
    let b2_ser_per_pass_ms = (t_b2_ser.elapsed().as_secs_f64() * 1000.0) / 2.0;

    for (rel, _, topo, mp) in &imported {
        println!(
            "[M0-B2-STEP] file={rel} solids={} faces={} edges={} vertices={} vol={:.9} area={:.9}",
            topo.solids, topo.faces, topo.edges, topo.vertices, mp.volume, mp.area
        );
    }
    drop(imported);
    assert_eq!(
        ctx.live_shapes(),
        0,
        "all B2 STEP ShapeHandles must drop to 0"
    );

    // =========================================================================
    // BENCHMARK 3: Closed B-spline pair `Located` + `BRepExtrema_DistShapeShape`
    //              (2,000 frames & 12,720 frames — AGENTS.md §3.5)
    // =========================================================================
    let lobe_pts = closed_lobe_points();
    let cam_a = ctx
        .closed_bspline_prism(&lobe_pts, 12.0)
        .expect("closed B-spline prism A");
    let cam_b = ctx
        .closed_bspline_prism(&lobe_pts, 12.0)
        .expect("closed B-spline prism B");

    let cam_mp = ctx.mass_props(&cam_a, Some(1e-9)).expect("cam mass_props");
    let cam_topo = ctx.topology(&cam_a).expect("cam topology");
    assert_eq!(cam_topo.solids, 1);
    assert!(cam_mp.volume > 1000.0);

    // Verify single-call `located` + `distance` API parity on frame 0 and frame 999
    let single_d0 = {
        let m0 = frame_motion_matrix(0);
        let moved0 = ctx.located(&cam_b, &m0).expect("located frame 0");
        ctx.distance(&cam_a, &moved0)
            .expect("distance frame 0")
            .distance
    };
    let single_d999 = {
        let m999 = frame_motion_matrix(999);
        let moved999 = ctx.located(&cam_b, &m999).expect("located frame 999");
        ctx.distance(&cam_a, &moved999)
            .expect("distance frame 999")
            .distance
    };

    let all_frames: Vec<[f64; 12]> = (0..12_720).map(frame_motion_matrix).collect();

    let mem_b3_start = process_memory().expect("B3 start memory");
    let t_b3_2000 = Instant::now();
    let dists_2000 = ctx
        .sweep_located_distances(&cam_a, &cam_b, &all_frames[..2_000])
        .expect("2,000-frame multi-core located distance sweep");
    let b3_2000_ms = t_b3_2000.elapsed().as_secs_f64() * 1000.0;
    let mem_b3_2000 = process_memory().expect("B3 2000-frame memory");
    assert_eq!(
        ctx.live_shapes(),
        2,
        "only cam_a and cam_b remain live during sweep"
    );

    let dist_frame_0 = dists_2000[0];
    let dist_frame_999 = dists_2000[999];
    let dist_sum_2000: f64 = dists_2000.iter().copied().sum();
    assert!(
        (dist_frame_0 - single_d0).abs() <= 1e-12 && (dist_frame_999 - single_d999).abs() <= 1e-12,
        "multi-core sweep must match single-call distance to <= 1e-12"
    );

    // Continue to 12,720 total frames (remaining 10,720 frames)
    let t_b3_rest = Instant::now();
    let dists_rest = ctx
        .sweep_located_distances(&cam_a, &cam_b, &all_frames[2_000..12_720])
        .expect("remaining 10,720-frame multi-core located distance sweep");
    let b3_12720_ms = b3_2000_ms + t_b3_rest.elapsed().as_secs_f64() * 1000.0;
    let mem_b3_12720 = process_memory().expect("B3 12720-frame memory");

    let dist_frame_12719 = *dists_rest.last().expect("frame 12719");
    let dist_sum_12720: f64 = dist_sum_2000 + dists_rest.iter().copied().sum::<f64>();

    // Hard assertions against WASM libcascade@3.0.2 (OCCT V8_0_1) oracle (relative error <= 1e-9)
    let rel_err = |a: f64, b: f64| ((a - b) / b).abs();
    assert!(
        rel_err(b1_vol, 10915.536252529) <= 1e-9,
        "B1 volume parity vs WASM"
    );
    assert!(
        rel_err(b1_area, 4167.652804994) <= 1e-9,
        "B1 area parity vs WASM"
    );
    assert_eq!(
        (b1_topo.faces, b1_topo.edges, b1_topo.vertices),
        (120, 294, 176)
    );
    assert!(
        rel_err(cam_mp.volume, 7845.830558139) <= 1e-9,
        "B3 cam volume parity vs WASM"
    );
    assert!(
        rel_err(dist_frame_0, 14.926591374854) <= 1e-9,
        "B3 d0 parity vs WASM"
    );
    assert!(
        rel_err(dist_frame_999, 8.907845559367) <= 1e-9,
        "B3 d999 parity vs WASM"
    );
    assert!(
        rel_err(dist_frame_12719, 8.665376423952) <= 1e-9,
        "B3 d12719 parity vs WASM"
    );
    assert!(
        rel_err(dist_sum_2000, 20617.026630670) <= 1e-9,
        "B3 sum2000 parity vs WASM"
    );
    assert!(
        rel_err(dist_sum_12720, 130659.080602343) <= 1e-9,
        "B3 sum12720 parity vs WASM"
    );

    drop(cam_a);
    drop(cam_b);
    assert_eq!(ctx.live_shapes(), 0, "all B3 ShapeHandles must drop to 0");

    let b1_ms = b1_elapsed.as_secs_f64() * 1000.0;
    let b1_delta_mib = mem_b1_end.private_mib() - mem_b1_start.private_mib();
    let b3_2000_delta_mib = mem_b3_2000.private_mib() - mem_b3_start.private_mib();
    let b3_12720_delta_mib = mem_b3_12720.private_mib() - mem_b3_start.private_mib();

    println!(
        "[M0-SUMMARY-B1] total_ms={b1_ms:.2} per_iter_ms={:.2} vol={b1_vol:.9} analytical_vol={total_vol_exact:.9} area={b1_area:.9} faces={} edges={} verts={} mem_start_mib={:.2} mem_iter10_mib={:.2} mem_end_mib={:.2} mem_delta_mib={b1_delta_mib:.2} mib_per_iter={:.3}",
        b1_ms / 20.0,
        b1_topo.faces,
        b1_topo.edges,
        b1_topo.vertices,
        mem_b1_start.private_mib(),
        mem_b1_iter10.private_mib(),
        mem_b1_end.private_mib(),
        b1_delta_mib / 20.0
    );
    println!(
        "[M0-SUMMARY-B2] import_5_files_ms={b2_import_ms:.2} parallel_10_passes_ms={b2_par_ms:.2} parallel_per_pass_ms={:.2} serial_per_pass_ms={b2_ser_per_pass_ms:.2} tris_per_pass={b2_total_tris_per_pass}",
        b2_par_ms / 10.0
    );
    println!(
        "[M0-SUMMARY-B3] cam_vol={:.9} cam_area={:.9} cam_faces={} cam_edges={} cam_verts={} d0={dist_frame_0:.12} d999={dist_frame_999:.12} d12719={dist_frame_12719:.12} sum2000={dist_sum_2000:.9} sum12720={dist_sum_12720:.9} ms_2000={b3_2000_ms:.2} ms_12720={b3_12720_ms:.2} mem_start_mib={:.2} mem_2000_delta_mib={b3_2000_delta_mib:.2} mem_12720_delta_mib={b3_12720_delta_mib:.2}",
        cam_mp.volume,
        cam_mp.area,
        cam_topo.faces,
        cam_topo.edges,
        cam_topo.vertices,
        mem_b3_start.private_mib()
    );
}
