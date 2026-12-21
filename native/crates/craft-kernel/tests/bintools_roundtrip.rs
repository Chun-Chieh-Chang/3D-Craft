//! Native-side BinTools round trip: write a meshed box to bytes, read it back and verify
//! geometry, topology and triangulation survive; malformed input is rejected without crashing.
//!
//! Kept as an integration test (own process) so its OCCT allocations cannot overlap the
//! in-process `PrivateUsage` memory probe test in `mem::tests` when tests run in parallel.

use craft_kernel::{KernelContext, KernelError, MeshOptions};

#[test]
fn bintools_bytes_roundtrip_preserves_geometry_and_triangulation() {
    let ctx = KernelContext::new();
    let boxed = ctx.make_box(10.0, 20.0, 30.0).expect("box");
    let before_mass = ctx.mass_props(&boxed, None).expect("mass");
    let before_topo = ctx.topology(&boxed).expect("topology");
    ctx.mesh(&boxed, MeshOptions::default()).expect("mesh");
    let before_tri = ctx.triangulation_counts(&boxed).expect("tri counts");
    assert!(before_tri.triangles > 0, "mesh must store triangles");

    let bytes = ctx.shape_to_bytes(&boxed).expect("write bytes");
    assert!(!bytes.is_empty());

    let restored = ctx.shape_from_bytes(&bytes).expect("read bytes");
    assert!(ctx.is_valid(&restored));
    let after_mass = ctx.mass_props(&restored, None).expect("mass after");
    let after_topo = ctx.topology(&restored).expect("topology after");
    let after_tri = ctx.triangulation_counts(&restored).expect("tri after");
    assert_eq!(after_topo, before_topo);
    assert_eq!(after_tri, before_tri);
    assert!((after_mass.volume - before_mass.volume).abs() <= 1e-9);
    assert!((after_mass.area - before_mass.area).abs() <= 1e-9);

    let empty_err = ctx.shape_from_bytes(&[]).expect_err("empty bytes rejected");
    assert!(matches!(empty_err, KernelError::InvalidInput(_)));
    let garbage_err = ctx
        .shape_from_bytes(b"not a bintools stream")
        .expect_err("garbage rejected");
    assert!(matches!(
        garbage_err,
        KernelError::OcctRefusal { .. } | KernelError::InvalidInput(_)
    ));

    drop(restored);
    drop(boxed);
    assert_eq!(ctx.live_shapes(), 0);
}
