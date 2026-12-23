//! Thin batch C++17 FFI boundary over Open CASCADE Technology `V8_0_1` (`b8f597c67781`).
//!
//! All OCCT C++ headers, transient objects, and `Standard_Failure` exceptions are strictly
//! confined inside `occt_facade.cpp`. Rust interacts solely through generational `u64` slot
//! handles and batch POD buffers.

pub mod build_layout;

#[cxx::bridge(namespace = "craft::occt")]
pub mod ffi {
    #[derive(Clone, Debug)]
    pub struct FfiStatus {
        pub ok: bool,
        /// 0 = Ok, 1 = InvalidInput, 2 = InvalidHandle, 3 = OcctRefusal,
        /// 4 = OutOfMemory, 5 = StdException, 6 = UnknownException
        pub code: u8,
        pub occt_class: String,
        pub message: String,
    }

    #[derive(Clone, Copy, Debug)]
    pub struct FfiFrame {
        pub origin: [f64; 3],
        pub x_dir: [f64; 3],
        pub y_dir: [f64; 3],
        pub normal: [f64; 3],
    }

    #[derive(Clone, Copy, Debug)]
    pub struct FfiThreadSpec {
        pub axis_origin: [f64; 3],
        pub axis_dir: [f64; 3],
        pub pitch: f64,
        pub starts: i32,
        pub left_hand: bool,
        pub from: f64,
        pub to: f64,
        pub taper: f64,
        pub phase: f64,
        pub fade_turns_in: f64,
        pub fade_turns_out: f64,
    }

    #[derive(Clone, Debug)]
    pub struct FfiShapeOut {
        pub status: FfiStatus,
        pub handle: u64,
    }

    #[derive(Clone, Debug)]
    pub struct FfiTopologyOut {
        pub status: FfiStatus,
        pub solids: u32,
        pub shells: u32,
        pub faces: u32,
        pub edges: u32,
        pub vertices: u32,
    }

    #[derive(Clone, Debug)]
    pub struct FfiMassPropsOut {
        pub status: FfiStatus,
        pub volume: f64,
        pub area: f64,
        pub center: [f64; 3],
    }

    #[derive(Clone, Debug)]
    pub struct FfiDistanceOut {
        pub status: FfiStatus,
        pub distance: f64,
        pub point_a: [f64; 3],
        pub point_b: [f64; 3],
    }

    #[derive(Clone, Debug)]
    pub struct FfiSweepDistanceOut {
        pub status: FfiStatus,
        pub distances: Vec<f64>,
    }

    #[derive(Clone, Debug)]
    pub struct FfiMeshOut {
        pub status: FfiStatus,
        pub positions: Vec<f32>,
        pub indices: Vec<u32>,
        pub face_ranges: Vec<i32>,
        pub triangle_count: u32,
        pub vertex_count: u32,
        pub tolerance_used: f64,
    }

    #[derive(Clone, Debug)]
    pub struct FfiStepImportOut {
        pub status: FfiStatus,
        pub handle: u64,
        pub solids_before: u32,
        pub faces_before: u32,
        pub faces_after: u32,
        pub loose_faces: u32,
        pub valid_before: bool,
        pub healed: bool,
        pub sewn: bool,
        pub valid_after: bool,
    }

    #[derive(Clone, Debug)]
    pub struct FfiBytesOut {
        pub status: FfiStatus,
        pub bytes: Vec<u8>,
    }

    #[derive(Clone, Debug)]
    pub struct FfiMessage {
        /// `Message_Gravity`: 1 info, 2 warning, 3 alarm, 4 fail
        pub gravity: u8,
        pub text: String,
    }

    #[derive(Clone, Debug)]
    pub struct FfiMessages {
        pub messages: Vec<FfiMessage>,
        pub dropped: u64,
    }

    #[derive(Clone, Debug)]
    pub struct FfiIgesReadOut {
        pub status: FfiStatus,
        pub entities: u32,
        pub shapes: u32,
        pub faces: u32,
    }

    #[derive(Clone, Debug)]
    pub struct FfiIgesImportOut {
        pub status: FfiStatus,
        pub handle: u64,
        pub solids: u32,
        pub faces: u32,
        pub faces_after: u32,
        pub loose_faces: u32,
        pub valid_before: bool,
        pub healed: bool,
        pub sewn: bool,
        pub valid_after: bool,
    }

    /// A component of an assembly read from STEP: `StepAssemblyNode` in packages/kernel/src/types.ts.
    #[derive(Clone, Debug)]
    pub struct FfiStepAsmChild {
        /// Empty when the component has no name.
        pub name: String,
        pub prototype: u32,
        /// Row-major 3 x 3.
        pub rotation: [f64; 9],
        pub translation: [f64; 3],
    }

    /// A product of a STEP file: `StepAssemblyPrototype` in packages/kernel/src/types.ts.
    #[derive(Clone, Debug)]
    pub struct FfiStepAsmProto {
        /// Empty when the product has no name.
        pub name: String,
        pub assembly: bool,
        pub children: Vec<FfiStepAsmChild>,
        /// Parts: the shape in the registry.
        pub handle: u64,
        /// Parts: "#rrggbb" or empty for each face, or no entries when no face has a color.
        pub face_colors: Vec<String>,
        /// Parts: the color of the whole product, or empty.
        pub color: String,
    }

    #[derive(Clone, Debug)]
    pub struct FfiStepAsmOut {
        pub status: FfiStatus,
        pub prototypes: Vec<FfiStepAsmProto>,
        pub root: u32,
    }

    #[derive(Clone, Debug)]
    pub struct FfiStepPartOut {
        pub status: FfiStatus,
        pub bytes: Vec<u8>,
        /// Faces of the shape as written (closed tori and spheres cut in pieces).
        pub faces: u32,
        /// The closed faces could not be cut, and the shape was written as it is.
        pub seam_kept: bool,
        /// The colors given, for the faces as written ("#rrggbb" or empty); none when none were given.
        pub written_colors: Vec<String>,
    }

    #[derive(Clone, Debug)]
    pub struct FfiTriangulationOut {
        pub status: FfiStatus,
        pub faces: u32,
        pub meshed_faces: u32,
        pub nodes: u32,
        pub triangles: u32,
    }

    unsafe extern "C++" {
        include!("occt_facade.h");

        type OcctRegistry;

        fn new_registry() -> UniquePtr<OcctRegistry>;
        fn occt_version_string() -> String;

        fn live_count(self: &OcctRegistry) -> usize;
        fn contains(self: &OcctRegistry, handle: u64) -> bool;
        fn release(self: &OcctRegistry, handle: u64) -> bool;

        fn make_box(reg: &OcctRegistry, dx: f64, dy: f64, dz: f64) -> FfiShapeOut;
        fn make_cylinder(reg: &OcctRegistry, radius: f64, height: f64) -> FfiShapeOut;
        fn make_revolve_polygon(
            reg: &OcctRegistry,
            frame: &FfiFrame,
            points_xy: &[f64],
            axis_origin: &[f64],
            axis_dir: &[f64],
            angle_rad: f64,
        ) -> FfiShapeOut;
        fn make_closed_bspline_prism(
            reg: &OcctRegistry,
            points_xy: &[f64],
            height: f64,
        ) -> FfiShapeOut;
        fn make_thread_tool(
            reg: &OcctRegistry,
            frame: &FfiFrame,
            profile_xy: &[f64],
            spec: &FfiThreadSpec,
        ) -> FfiShapeOut;
        fn boolean_op(
            reg: &OcctRegistry,
            op_code: u8,
            target_handle: u64,
            tool_handle: u64,
            merge_faces: bool,
        ) -> FfiShapeOut;
        fn fillet_edges(
            reg: &OcctRegistry,
            target_handle: u64,
            edge_indices: &[u32],
            radius: f64,
        ) -> FfiShapeOut;
        fn located_shape(
            reg: &OcctRegistry,
            source_handle: u64,
            row_major_3x4: &[f64],
        ) -> FfiShapeOut;
        fn import_step_bytes(
            reg: &OcctRegistry,
            step_bytes: &[u8],
            sew_tolerance: f64,
        ) -> FfiStepImportOut;
        fn capture_messages();
        fn take_messages() -> FfiMessages;
        fn send_test_messages(count: usize);
        fn read_iges_file(path: &str) -> FfiIgesReadOut;
        fn import_iges_file(reg: &OcctRegistry, path: &str, sew_tolerance: f64)
            -> FfiIgesImportOut;
        fn read_step_assembly(reg: &OcctRegistry, path: &str) -> FfiStepAsmOut;
        fn write_step_part(
            reg: &OcctRegistry,
            handle: u64,
            product_name: &str,
            face_colors: &[String],
        ) -> FfiStepPartOut;
        fn write_to_stdout(count: usize);
        fn bintools_write_bytes(reg: &OcctRegistry, handle: u64) -> FfiBytesOut;
        fn bintools_read_bytes(reg: &OcctRegistry, bytes: &[u8]) -> FfiShapeOut;
        fn triangulation_counts(reg: &OcctRegistry, handle: u64) -> FfiTriangulationOut;

        fn is_shape_valid(reg: &OcctRegistry, handle: u64) -> bool;
        fn topology_counts(reg: &OcctRegistry, handle: u64) -> FfiTopologyOut;
        fn mass_props(reg: &OcctRegistry, handle: u64, eps: f64) -> FfiMassPropsOut;
        fn shape_distance(reg: &OcctRegistry, handle_a: u64, handle_b: u64) -> FfiDistanceOut;
        fn sweep_located_distances(
            reg: &OcctRegistry,
            stationary_a_handle: u64,
            moving_b_handle: u64,
            frames_row_major_3x4: &[f64],
        ) -> FfiSweepDistanceOut;
        fn mesh_shape(
            reg: &OcctRegistry,
            handle: u64,
            tolerance: f64,
            relative: f64,
            angular: f64,
            in_parallel: bool,
        ) -> FfiMeshOut;
    }
}

// SAFETY: `OcctRegistry::Impl` guards its internal slot vector and free-list with `std::mutex`,
// and STEP/IGES global static state transitions are serialized by `g_exchange_mutex`.
unsafe impl Send for ffi::OcctRegistry {}
unsafe impl Sync for ffi::OcctRegistry {}
