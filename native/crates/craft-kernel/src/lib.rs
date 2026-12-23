//! Safe Rust geometry kernel wrapping `craft-occt-sys` (`OCCT V8_0_1`).
//!
//! Provides:
//! - Non-`Copy` RAII [`ShapeHandle`] backed by a generational C++ `ShapeSlot` registry (ABA-proof).
//! - Deterministic [`KernelError`] conversion from `OCCT_GUARD` (zero C++ exception UB across FFI).
//! - Ground-truth OS process memory telemetry ([`mem::process_memory`]).

pub mod mem;

use craft_occt_sys::ffi;
use cxx::UniquePtr;
use std::fmt;
use std::sync::Arc;

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum KernelError {
    InvalidInput(String),
    InvalidHandle(String),
    OcctRefusal { class: String, message: String },
    OutOfMemory(String),
    InternalException(String),
}

impl fmt::Display for KernelError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::InvalidInput(msg) => write!(f, "Invalid geometry input: {msg}"),
            Self::InvalidHandle(msg) => write!(f, "Invalid or stale ShapeHandle: {msg}"),
            Self::OcctRefusal { class, message } => write!(f, "OCCT refusal [{class}]: {message}"),
            Self::OutOfMemory(msg) => write!(f, "Native out of memory: {msg}"),
            Self::InternalException(msg) => write!(f, "Internal C++ exception: {msg}"),
        }
    }
}

impl std::error::Error for KernelError {}

fn check_status(st: ffi::FfiStatus) -> Result<(), KernelError> {
    if st.ok {
        return Ok(());
    }
    Err(match st.code {
        1 => KernelError::InvalidInput(st.message),
        2 => KernelError::InvalidHandle(st.message),
        3 => KernelError::OcctRefusal {
            class: st.occt_class,
            message: st.message,
        },
        4 => KernelError::OutOfMemory(st.message),
        _ => KernelError::InternalException(st.message),
    })
}

struct RegistryInner(UniquePtr<ffi::OcctRegistry>);

impl RegistryInner {
    fn occt(&self) -> &ffi::OcctRegistry {
        self.0
            .as_ref()
            .expect("OcctRegistry UniquePtr is guaranteed non-null")
    }
}

/// Thread-safe handle to an isolated OCCT `ShapeRegistry` instance.
#[derive(Clone)]
pub struct KernelContext {
    inner: Arc<RegistryInner>,
}

/// Non-`Copy` RAII handle to a `TopoDS_Shape` stored in [`KernelContext`].
/// Automatically releases the underlying `TopoDS_Shape` and bumps its slot generation on [`Drop`].
pub struct ShapeHandle {
    raw: u64,
    reg: Arc<RegistryInner>,
}

impl fmt::Debug for ShapeHandle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let gen = (self.raw >> 32) as u32;
        let idx = (self.raw & 0xFFFF_FFFF) as u32;
        f.debug_struct("ShapeHandle")
            .field("index", &idx)
            .field("generation", &gen)
            .finish()
    }
}

impl Drop for ShapeHandle {
    fn drop(&mut self) {
        if self.raw != 0 {
            let _ = self.reg.occt().release(self.raw);
            self.raw = 0;
        }
    }
}

impl ShapeHandle {
    fn new(raw: u64, reg: Arc<RegistryInner>) -> Self {
        debug_assert!(raw != 0, "valid ShapeHandle must have non-zero raw ID");
        Self { raw, reg }
    }

    pub fn raw_id(&self) -> u64 {
        self.raw
    }

    pub fn generation(&self) -> u32 {
        (self.raw >> 32) as u32
    }

    pub fn slot_index(&self) -> u32 {
        (self.raw & 0xFFFF_FFFF) as u32
    }
}

#[derive(Clone, Copy, Debug)]
pub struct Frame {
    pub origin: [f64; 3],
    pub x_dir: [f64; 3],
    pub y_dir: [f64; 3],
    pub normal: [f64; 3],
}

impl Frame {
    pub const XZ: Self = Self {
        origin: [0.0, 0.0, 0.0],
        x_dir: [1.0, 0.0, 0.0],
        y_dir: [0.0, 0.0, 1.0],
        normal: [0.0, -1.0, 0.0],
    };

    fn to_ffi(self) -> ffi::FfiFrame {
        ffi::FfiFrame {
            origin: self.origin,
            x_dir: self.x_dir,
            y_dir: self.y_dir,
            normal: self.normal,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hand {
    Right,
    Left,
}

#[derive(Clone, Copy, Debug)]
pub struct ThreadSpec {
    pub axis_origin: [f64; 3],
    pub axis_dir: [f64; 3],
    pub pitch: f64,
    pub starts: i32,
    pub hand: Hand,
    pub from: f64,
    pub to: f64,
    pub taper: f64,
    pub phase: f64,
    pub fade_turns_in: f64,
    pub fade_turns_out: f64,
}

impl ThreadSpec {
    fn to_ffi(self) -> ffi::FfiThreadSpec {
        ffi::FfiThreadSpec {
            axis_origin: self.axis_origin,
            axis_dir: self.axis_dir,
            pitch: self.pitch,
            starts: self.starts,
            left_hand: self.hand == Hand::Left,
            from: self.from,
            to: self.to,
            taper: self.taper,
            phase: self.phase,
            fade_turns_in: self.fade_turns_in,
            fade_turns_out: self.fade_turns_out,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BoolOp {
    Fuse,
    Cut,
    Common,
}

impl BoolOp {
    fn code(self) -> u8 {
        match self {
            Self::Fuse => 0,
            Self::Cut => 1,
            Self::Common => 2,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TopologyCounts {
    pub solids: u32,
    pub shells: u32,
    pub faces: u32,
    pub edges: u32,
    pub vertices: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct TriangulationCounts {
    pub faces: u32,
    pub meshed_faces: u32,
    pub nodes: u32,
    pub triangles: u32,
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct MassProps {
    pub volume: f64,
    pub area: f64,
    pub center: [f64; 3],
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct DistanceResult {
    pub distance: f64,
    pub point_a: [f64; 3],
    pub point_b: [f64; 3],
}

#[derive(Clone, Copy, Debug)]
pub struct MeshOptions {
    /// Explicit linear deflection in mm (`None` computes auto bounding-box deflection).
    pub tolerance: Option<f64>,
    /// Bounding-box diagonal multiplier when `tolerance` is `None` (default `5e-4`).
    pub relative: f64,
    /// Angular deflection in radians (default `0.25`).
    pub angular: f64,
    /// Enable oneTBB parallel face meshing inside `BRepMesh_IncrementalMesh`.
    pub in_parallel: bool,
}

impl Default for MeshOptions {
    fn default() -> Self {
        Self {
            tolerance: None,
            relative: 5e-4,
            angular: 0.25,
            in_parallel: true,
        }
    }
}

#[derive(Clone, Debug)]
pub struct MeshBuffers {
    pub positions: Vec<f32>,
    pub indices: Vec<u32>,
    pub face_ranges: Vec<i32>,
    pub triangle_count: u32,
    pub vertex_count: u32,
    pub tolerance_used: f64,
}

#[derive(Debug)]
pub struct StepImportResult {
    pub shape: ShapeHandle,
    pub solids_before: u32,
    pub faces_before: u32,
    pub faces_after: u32,
    pub loose_faces: u32,
    pub valid_before: bool,
    pub healed: bool,
    pub sewn: bool,
    pub valid_after: bool,
}

/// What an IGES file held and what was made of it (`ImportDiagnostics` in packages/kernel/src/types.ts).
#[derive(Debug)]
pub struct IgesImportResult {
    pub shape: ShapeHandle,
    pub solids: u32,
    pub faces: u32,
    pub faces_after: u32,
    pub loose_faces: u32,
    pub valid_before: bool,
    pub healed: bool,
    pub sewn: bool,
    pub valid_after: bool,
}

/// A component of an assembly read from STEP (`StepAssemblyNode` in packages/kernel/src/types.ts).
#[derive(Clone, Debug, PartialEq)]
pub struct StepAssemblyChild {
    pub name: Option<String>,
    /// Index of [`StepAssembly::prototypes`].
    pub prototype: u32,
    /// Row-major 3 x 3: a rotation (mirrors and scales are refused).
    pub rotation: [f64; 9],
    pub translation: [f64; 3],
}

/// What a product of a STEP file is.
#[derive(Debug)]
pub enum StepProduct {
    Part {
        shape: ShapeHandle,
        /// "#rrggbb" or `None` for each face in `TopExp::MapShapes` order; `None` when no face has a color.
        face_colors: Option<Vec<Option<String>>>,
        /// The color of the whole product.
        color: Option<String>,
    },
    Assembly {
        children: Vec<StepAssemblyChild>,
    },
}

/// A product of a STEP file, listed once however many components use it (`StepAssemblyPrototype`).
#[derive(Debug)]
pub struct StepAssemblyProduct {
    pub name: Option<String>,
    pub product: StepProduct,
}

/// What an assembly STEP holds: the products, and which one is the top (`StepAssemblyContents`).
#[derive(Debug)]
pub struct StepAssembly {
    pub prototypes: Vec<StepAssemblyProduct>,
    pub root: u32,
}

/// A part written as a STEP file of its own.
#[derive(Debug)]
pub struct StepPart {
    /// The file, with names as raw UTF-8 (OCCT writes them so); ISO 10303-21 wants them escaped.
    pub bytes: Vec<u8>,
    /// Faces of the shape as written: closed tori and spheres cut in pieces.
    pub faces: u32,
    /// The closed faces could not be cut, and the shape was written as it is.
    pub seam_kept: bool,
    /// The colors given, for the faces as written (each piece of a cut face takes its face's color); `None` when none were given.
    pub face_colors: Option<Vec<Option<String>>>,
}

fn non_empty(s: String) -> Option<String> {
    (!s.is_empty()).then_some(s)
}

/// A message OCCT sent while it worked, in English as OCCT words it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KernelMessage {
    /// `info`, `warning`, `alarm` or `fail`.
    pub gravity: &'static str,
    pub text: String,
}

fn flatten_points_2d(pts: &[[f64; 2]]) -> Vec<f64> {
    let mut flat = Vec::with_capacity(pts.len() * 2);
    for &[x, y] in pts {
        flat.push(x);
        flat.push(y);
    }
    flat
}

impl Default for KernelContext {
    fn default() -> Self {
        Self::new()
    }
}

impl KernelContext {
    pub fn new() -> Self {
        let ptr = ffi::new_registry();
        assert!(!ptr.is_null(), "ffi::new_registry returned null");
        Self {
            inner: Arc::new(RegistryInner(ptr)),
        }
    }

    pub fn occt_version() -> String {
        ffi::occt_version_string()
    }

    pub fn live_shapes(&self) -> usize {
        self.inner.occt().live_count()
    }

    pub fn contains_raw_id(&self, raw_id: u64) -> bool {
        self.inner.occt().contains(raw_id)
    }

    /// Probes `topology_counts` directly by raw `u64` ID to test generational ABA handle rejection.
    pub fn probe_raw_topology(&self, raw_id: u64) -> Result<TopologyCounts, KernelError> {
        let out = ffi::topology_counts(self.inner.occt(), raw_id);
        check_status(out.status)?;
        Ok(TopologyCounts {
            solids: out.solids,
            shells: out.shells,
            faces: out.faces,
            edges: out.edges,
            vertices: out.vertices,
        })
    }

    fn wrap_shape(&self, out: ffi::FfiShapeOut) -> Result<ShapeHandle, KernelError> {
        check_status(out.status)?;
        Ok(ShapeHandle::new(out.handle, Arc::clone(&self.inner)))
    }

    pub fn make_box(&self, dx: f64, dy: f64, dz: f64) -> Result<ShapeHandle, KernelError> {
        self.wrap_shape(ffi::make_box(self.inner.occt(), dx, dy, dz))
    }

    pub fn make_cylinder(&self, radius: f64, height: f64) -> Result<ShapeHandle, KernelError> {
        self.wrap_shape(ffi::make_cylinder(self.inner.occt(), radius, height))
    }

    pub fn revolve_polygon(
        &self,
        frame: Frame,
        points_2d: &[[f64; 2]],
        axis_origin: [f64; 3],
        axis_dir: [f64; 3],
        angle_rad: f64,
    ) -> Result<ShapeHandle, KernelError> {
        let flat = flatten_points_2d(points_2d);
        let ffi_frame = frame.to_ffi();
        self.wrap_shape(ffi::make_revolve_polygon(
            self.inner.occt(),
            &ffi_frame,
            &flat,
            &axis_origin,
            &axis_dir,
            angle_rad,
        ))
    }

    pub fn closed_bspline_prism(
        &self,
        points_2d: &[[f64; 2]],
        height: f64,
    ) -> Result<ShapeHandle, KernelError> {
        let flat = flatten_points_2d(points_2d);
        self.wrap_shape(ffi::make_closed_bspline_prism(
            self.inner.occt(),
            &flat,
            height,
        ))
    }

    pub fn thread_tool(
        &self,
        frame: Frame,
        profile_2d: &[[f64; 2]],
        spec: ThreadSpec,
    ) -> Result<ShapeHandle, KernelError> {
        let flat = flatten_points_2d(profile_2d);
        let ffi_frame = frame.to_ffi();
        let ffi_spec = spec.to_ffi();
        self.wrap_shape(ffi::make_thread_tool(
            self.inner.occt(),
            &ffi_frame,
            &flat,
            &ffi_spec,
        ))
    }

    pub fn boolean(
        &self,
        op: BoolOp,
        target: &ShapeHandle,
        tool: &ShapeHandle,
        merge_faces: bool,
    ) -> Result<ShapeHandle, KernelError> {
        self.wrap_shape(ffi::boolean_op(
            self.inner.occt(),
            op.code(),
            target.raw,
            tool.raw,
            merge_faces,
        ))
    }

    pub fn fillet_edges(
        &self,
        target: &ShapeHandle,
        edge_indices: &[u32],
        radius: f64,
    ) -> Result<ShapeHandle, KernelError> {
        self.wrap_shape(ffi::fillet_edges(
            self.inner.occt(),
            target.raw,
            edge_indices,
            radius,
        ))
    }

    pub fn located(
        &self,
        source: &ShapeHandle,
        row_major_3x4: &[f64; 12],
    ) -> Result<ShapeHandle, KernelError> {
        self.wrap_shape(ffi::located_shape(
            self.inner.occt(),
            source.raw,
            row_major_3x4,
        ))
    }

    pub fn import_step(
        &self,
        step_bytes: &[u8],
        sew_tolerance: f64,
    ) -> Result<StepImportResult, KernelError> {
        let out = ffi::import_step_bytes(self.inner.occt(), step_bytes, sew_tolerance);
        check_status(out.status)?;
        Ok(StepImportResult {
            shape: ShapeHandle::new(out.handle, Arc::clone(&self.inner)),
            solids_before: out.solids_before,
            faces_before: out.faces_before,
            faces_after: out.faces_after,
            loose_faces: out.loose_faces,
            valid_before: out.valid_before,
            healed: out.healed,
            sewn: out.sewn,
            valid_after: out.valid_after,
        })
    }

    /// Reads an IGES file into solids, as `importIges` in packages/kernel/src/kernel.ts does.
    pub fn import_iges_file(
        &self,
        path: &str,
        sew_tolerance: f64,
    ) -> Result<IgesImportResult, KernelError> {
        let out = ffi::import_iges_file(self.inner.occt(), path, sew_tolerance);
        check_status(out.status)?;
        Ok(IgesImportResult {
            shape: ShapeHandle::new(out.handle, Arc::clone(&self.inner)),
            solids: out.solids,
            faces: out.faces,
            faces_after: out.faces_after,
            loose_faces: out.loose_faces,
            valid_before: out.valid_before,
            healed: out.healed,
            sewn: out.sewn,
            valid_after: out.valid_after,
        })
    }

    /// The structure of an assembly STEP file, as `readAssemblyStep` in packages/kernel/src/kernel.ts reads it.
    pub fn read_step_assembly(&self, path: &str) -> Result<StepAssembly, KernelError> {
        let out = ffi::read_step_assembly(self.inner.occt(), path);
        check_status(out.status)?;
        // every handle is owned from here on, whatever follows
        let prototypes = out
            .prototypes
            .into_iter()
            .map(|p| StepAssemblyProduct {
                name: non_empty(p.name),
                product: if p.assembly {
                    StepProduct::Assembly {
                        children: p
                            .children
                            .into_iter()
                            .map(|c| StepAssemblyChild {
                                name: non_empty(c.name),
                                prototype: c.prototype,
                                rotation: c.rotation,
                                translation: c.translation,
                            })
                            .collect(),
                    }
                } else {
                    StepProduct::Part {
                        shape: ShapeHandle::new(p.handle, Arc::clone(&self.inner)),
                        face_colors: (!p.face_colors.is_empty())
                            .then(|| p.face_colors.into_iter().map(non_empty).collect()),
                        color: non_empty(p.color),
                    }
                },
            })
            .collect();
        Ok(StepAssembly {
            prototypes,
            root: out.root,
        })
    }

    /// A part's shape as a STEP file of its own, as `exportStep` in packages/kernel/src/kernel.ts writes it. `face_colors` (for
    /// each face of the shape, in `TopExp::MapShapes` order) are not written: they come back for the faces as written, as
    /// `seamColors` of `exportStep` gives them.
    pub fn write_step_part(
        &self,
        shape: &ShapeHandle,
        product_name: &str,
        face_colors: Option<&[Option<String>]>,
    ) -> Result<StepPart, KernelError> {
        let given: Vec<String> = face_colors
            .map(|c| c.iter().map(|c| c.clone().unwrap_or_default()).collect())
            .unwrap_or_default();
        let out = ffi::write_step_part(self.inner.occt(), shape.raw_id(), product_name, &given);
        check_status(out.status)?;
        Ok(StepPart {
            bytes: out.bytes,
            faces: out.faces,
            seam_kept: out.seam_kept,
            face_colors: face_colors
                .map(|_| out.written_colors.into_iter().map(non_empty).collect()),
        })
    }

    /// From now on collect OCCT's messages for [`Self::take_messages`] instead of printing them.
    pub fn capture_messages() {
        ffi::capture_messages();
    }

    /// The messages OCCT sent since the last call, and how many more were dropped over the limit.
    pub fn take_messages() -> (Vec<KernelMessage>, u64) {
        let out = ffi::take_messages();
        let named = |m: ffi::FfiMessage| KernelMessage {
            gravity: match m.gravity {
                1 => "info",
                2 => "warning",
                3 => "alarm",
                _ => "fail",
            },
            text: m.text,
        };
        (out.messages.into_iter().map(named).collect(), out.dropped)
    }

    /// Sends `count` messages through OCCT's messenger, info, warning, alarm and fail in turn (test).
    pub fn send_test_messages(count: usize) {
        ffi::send_test_messages(count);
    }

    /// Reads an IGES file without healing it, returning (entities, shapes, faces).
    pub fn read_iges_file(path: &str) -> Result<(u32, u32, u32), KernelError> {
        let out = ffi::read_iges_file(path);
        check_status(out.status)?;
        Ok((out.entities, out.shapes, out.faces))
    }

    /// Writes `count` bytes to standard output from C++, with `std::cout` and again with `printf`.
    pub fn write_to_stdout(count: usize) {
        ffi::write_to_stdout(count);
    }

    /// Reads a shape from OCCT binary B-rep bytes (`BinTools::Read`, same format as `Kernel.shapeBytes`).
    pub fn shape_from_bytes(&self, bytes: &[u8]) -> Result<ShapeHandle, KernelError> {
        self.wrap_shape(ffi::bintools_read_bytes(self.inner.occt(), bytes))
    }

    /// Writes a shape as OCCT binary B-rep bytes (`BinTools::Write`, triangles included).
    pub fn shape_to_bytes(&self, shape: &ShapeHandle) -> Result<Vec<u8>, KernelError> {
        let out = ffi::bintools_write_bytes(self.inner.occt(), shape.raw);
        check_status(out.status)?;
        Ok(out.bytes)
    }

    /// Counts triangulations stored on the shape's faces without meshing or cleaning.
    pub fn triangulation_counts(
        &self,
        shape: &ShapeHandle,
    ) -> Result<TriangulationCounts, KernelError> {
        let out = ffi::triangulation_counts(self.inner.occt(), shape.raw);
        check_status(out.status)?;
        Ok(TriangulationCounts {
            faces: out.faces,
            meshed_faces: out.meshed_faces,
            nodes: out.nodes,
            triangles: out.triangles,
        })
    }

    pub fn is_valid(&self, shape: &ShapeHandle) -> bool {
        ffi::is_shape_valid(self.inner.occt(), shape.raw)
    }

    pub fn topology(&self, shape: &ShapeHandle) -> Result<TopologyCounts, KernelError> {
        self.probe_raw_topology(shape.raw)
    }

    pub fn mass_props(
        &self,
        shape: &ShapeHandle,
        adaptive_eps: Option<f64>,
    ) -> Result<MassProps, KernelError> {
        let out = ffi::mass_props(self.inner.occt(), shape.raw, adaptive_eps.unwrap_or(0.0));
        check_status(out.status)?;
        Ok(MassProps {
            volume: out.volume,
            area: out.area,
            center: out.center,
        })
    }

    pub fn distance(
        &self,
        a: &ShapeHandle,
        b: &ShapeHandle,
    ) -> Result<DistanceResult, KernelError> {
        let out = ffi::shape_distance(self.inner.occt(), a.raw, b.raw);
        check_status(out.status)?;
        Ok(DistanceResult {
            distance: out.distance,
            point_a: out.point_a,
            point_b: out.point_b,
        })
    }

    /// Multi-core batch motion distance probe using thread-isolated base geometry and zero-copy
    /// per-frame `TopLoc_Location` (`Moved`), mirroring `motionSweep` (`AGENTS.md` §3.5 2026-12-17).
    pub fn sweep_located_distances(
        &self,
        stationary_a: &ShapeHandle,
        moving_b: &ShapeHandle,
        frames_row_major_3x4: &[[f64; 12]],
    ) -> Result<Vec<f64>, KernelError> {
        let mut flat = Vec::with_capacity(frames_row_major_3x4.len() * 12);
        for m in frames_row_major_3x4 {
            flat.extend_from_slice(m);
        }
        let out =
            ffi::sweep_located_distances(self.inner.occt(), stationary_a.raw, moving_b.raw, &flat);
        check_status(out.status)?;
        Ok(out.distances)
    }

    pub fn mesh(&self, shape: &ShapeHandle, opts: MeshOptions) -> Result<MeshBuffers, KernelError> {
        let out = ffi::mesh_shape(
            self.inner.occt(),
            shape.raw,
            opts.tolerance.unwrap_or(0.0),
            opts.relative,
            opts.angular,
            opts.in_parallel,
        );
        check_status(out.status)?;
        Ok(MeshBuffers {
            positions: out.positions,
            indices: out.indices,
            face_ranges: out.face_ranges,
            triangle_count: out.triangle_count,
            vertex_count: out.vertex_count,
            tolerance_used: out.tolerance_used,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn occt_version_is_pinned_8_0_1() {
        let ver = KernelContext::occt_version();
        assert_eq!(
            ver, "8.0.1",
            "Native OCCT version must strictly match WASM V8_0_1"
        );
    }

    #[test]
    fn generational_raii_handle_prevents_aba_and_leaks() {
        let ctx = KernelContext::new();
        assert_eq!(ctx.live_shapes(), 0);

        let b1 = ctx.make_box(10.0, 20.0, 30.0).expect("valid box");
        let stale_raw = b1.raw_id();
        let slot0 = b1.slot_index();
        let gen0 = b1.generation();
        assert_eq!(ctx.live_shapes(), 1);
        assert!(ctx.contains_raw_id(stale_raw));

        drop(b1);
        assert_eq!(ctx.live_shapes(), 0);
        assert!(!ctx.contains_raw_id(stale_raw));

        // Reuse the freed slot with a different shape: generation must increment and old raw ID must fail!
        let c1 = ctx.make_cylinder(5.0, 12.0).expect("valid cylinder");
        assert_eq!(
            c1.slot_index(),
            slot0,
            "free-list should reuse released slot 0"
        );
        assert_eq!(
            c1.generation(),
            gen0 + 1,
            "generation must advance on release"
        );
        assert_eq!(ctx.live_shapes(), 1);

        let err = ctx
            .probe_raw_topology(stale_raw)
            .expect_err("stale generational handle must be rejected");
        assert!(
            matches!(err, KernelError::InvalidHandle(_)),
            "expected InvalidHandle error, got {err:?}"
        );

        drop(c1);
        assert_eq!(ctx.live_shapes(), 0);
    }

    #[test]
    fn exception_guard_traps_occt_standard_failure_and_bad_inputs_without_crash() {
        let ctx = KernelContext::new();

        // 1. Zero / negative box dimensions throw Standard_ConstructionError inside OCCT BRepPrimAPI_MakeBox
        let err_zero_box = ctx
            .make_box(0.0, 10.0, 10.0)
            .expect_err("zero dx box must fail");
        assert!(
            matches!(err_zero_box, KernelError::OcctRefusal { .. }),
            "zero-dimension box must trigger caught OCCT Standard_Failure, got {err_zero_box:?}"
        );

        let err_neg_cyl = ctx
            .make_cylinder(-3.0, 10.0)
            .expect_err("negative cylinder radius must fail");
        assert!(
            matches!(err_neg_cyl, KernelError::OcctRefusal { .. }),
            "negative-radius cylinder must trigger caught OCCT Standard_Failure, got {err_neg_cyl:?}"
        );

        // 2. Oversized / impossible fillet radius triggers OCCT StdFail_NotDone inside BRepFilletAPI_MakeFillet::Shape()
        let box_solid = ctx.make_box(10.0, 10.0, 10.0).expect("10x10x10 box");
        let err_zero_fillet = ctx
            .fillet_edges(&box_solid, &[0], 0.0)
            .expect_err("radius 0 fillet must fail");
        assert!(matches!(err_zero_fillet, KernelError::InvalidInput(_)));

        let err_huge_fillet = ctx
            .fillet_edges(&box_solid, &[0, 1, 2, 3], 50.0)
            .expect_err("impossible 50 mm fillet on 10 mm box must fail");
        assert!(
            matches!(
                err_huge_fillet,
                KernelError::OcctRefusal { .. } | KernelError::InvalidInput(_)
            ),
            "oversized fillet must return structured Err without crashing, got {err_huge_fillet:?}"
        );

        // 3. Self-intersecting thread profile (width >= pitch) must be intercepted before boolean catastrophe
        let bad_profile = [[5.8, -1.1], [5.8, 1.1], [7.0, 0.7], [7.0, -0.7]]; // width 2.2 >= pitch 2.0
        let err_overlap_thread = ctx
            .thread_tool(
                Frame::XZ,
                &bad_profile,
                ThreadSpec {
                    axis_origin: [0.0, 0.0, 0.0],
                    axis_dir: [0.0, 0.0, 1.0],
                    pitch: 2.0,
                    starts: 2,
                    hand: Hand::Right,
                    from: 0.0,
                    to: 12.0,
                    taper: 0.0,
                    phase: 0.0,
                    fade_turns_in: 0.0,
                    fade_turns_out: 0.0,
                },
            )
            .expect_err("self-intersecting thread width >= pitch must be rejected");
        assert!(matches!(err_overlap_thread, KernelError::InvalidInput(_)));

        // 4. Non-rigid / mirror matrix in `located` must be explicitly rejected
        let mirror_mat: [f64; 12] = [-1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0];
        let err_mirror = ctx
            .located(&box_solid, &mirror_mat)
            .expect_err("reflection matrix must be rejected by located");
        assert!(matches!(err_mirror, KernelError::InvalidInput(_)));

        let err_sweep_mirror = ctx
            .sweep_located_distances(&box_solid, &box_solid, &[mirror_mat])
            .expect_err("reflection matrix in sweep must be rejected upfront");
        assert!(matches!(err_sweep_mirror, KernelError::InvalidInput(_)));

        drop(box_solid);
        assert_eq!(
            ctx.live_shapes(),
            0,
            "all shapes must be cleanly released after error tests"
        );
    }
}
