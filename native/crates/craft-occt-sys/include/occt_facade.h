#pragma once

// Hard compile-time guard against MSVC Debug CRT (/MDd or /MTd) ABI mismatch.
// Prebuilt OCCT DLLs and Rust std link against dynamic Release CRT (/MD, msvcrt.dll);
// mixing _DEBUG STL allocators across FFI causes immediate heap corruption on destruction.
#if defined(_MSC_VER) && defined(_DEBUG)
#error "MSVC Debug CRT (_DEBUG / /MDd / /MTd) is strictly forbidden in craft-occt-sys; compile with /MD (RelWithDebInfo or Release)."
#endif

#include <cstddef>
#include <cstdint>
#include <memory>

#include "rust/cxx.h"

namespace craft::occt {

struct FfiStatus;
struct FfiShapeOut;
struct FfiTopologyOut;
struct FfiMassPropsOut;
struct FfiDistanceOut;
struct FfiSweepDistanceOut;
struct FfiMeshOut;
struct FfiStepImportOut;
struct FfiBytesOut;
struct FfiTriangulationOut;
struct FfiFrame;
struct FfiThreadSpec;

class OcctRegistry {
public:
  OcctRegistry();
  ~OcctRegistry();

  OcctRegistry(const OcctRegistry&) = delete;
  OcctRegistry& operator=(const OcctRegistry&) = delete;

  std::size_t live_count() const noexcept;
  bool contains(std::uint64_t handle) const noexcept;
  bool release(std::uint64_t handle) const noexcept;

  struct Impl;
  Impl* impl() noexcept { return impl_.get(); }
  const Impl* impl() const noexcept { return impl_.get(); }

private:
  std::unique_ptr<Impl> impl_;
};

std::unique_ptr<OcctRegistry> new_registry();
rust::String occt_version_string();

FfiShapeOut make_box(const OcctRegistry& reg, double dx, double dy, double dz);
FfiShapeOut make_cylinder(const OcctRegistry& reg, double radius, double height);
FfiShapeOut make_revolve_polygon(
  const OcctRegistry& reg,
  const FfiFrame& frame,
  rust::Slice<const double> points_xy,
  rust::Slice<const double> axis_origin,
  rust::Slice<const double> axis_dir,
  double angle_rad
);
FfiShapeOut make_closed_bspline_prism(
  const OcctRegistry& reg,
  rust::Slice<const double> points_xy,
  double height
);
FfiShapeOut make_thread_tool(
  const OcctRegistry& reg,
  const FfiFrame& frame,
  rust::Slice<const double> profile_xy,
  const FfiThreadSpec& spec
);
FfiShapeOut boolean_op(
  const OcctRegistry& reg,
  std::uint8_t op_code,
  std::uint64_t target_handle,
  std::uint64_t tool_handle,
  bool merge_faces
);
FfiShapeOut fillet_edges(
  const OcctRegistry& reg,
  std::uint64_t target_handle,
  rust::Slice<const std::uint32_t> edge_indices,
  double radius
);
FfiShapeOut located_shape(
  const OcctRegistry& reg,
  std::uint64_t source_handle,
  rust::Slice<const double> row_major_3x4
);
FfiStepImportOut import_step_bytes(
  const OcctRegistry& reg,
  rust::Slice<const std::uint8_t> step_bytes,
  double sew_tolerance
);
FfiBytesOut bintools_write_bytes(const OcctRegistry& reg, std::uint64_t handle);
FfiShapeOut bintools_read_bytes(const OcctRegistry& reg, rust::Slice<const std::uint8_t> bytes);
FfiTriangulationOut triangulation_counts(const OcctRegistry& reg, std::uint64_t handle);

bool is_shape_valid(const OcctRegistry& reg, std::uint64_t handle);
FfiTopologyOut topology_counts(const OcctRegistry& reg, std::uint64_t handle);
FfiMassPropsOut mass_props(const OcctRegistry& reg, std::uint64_t handle, double eps);
FfiDistanceOut shape_distance(const OcctRegistry& reg, std::uint64_t handle_a, std::uint64_t handle_b);
FfiSweepDistanceOut sweep_located_distances(
  const OcctRegistry& reg,
  std::uint64_t stationary_a_handle,
  std::uint64_t moving_b_handle,
  rust::Slice<const double> frames_row_major_3x4
);
FfiMeshOut mesh_shape(
  const OcctRegistry& reg,
  std::uint64_t handle,
  double tolerance,
  double relative,
  double angular,
  bool in_parallel
);

} // namespace craft::occt
