#include "occt_facade.h"
#include "craft-occt-sys/src/lib.rs.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <cmath>
#include <cstdio>
#include <exception>
#include <iostream>
#include <limits>
#include <mutex>
#include <new>
#include <sstream>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include <vector>

// Open CASCADE V8_0_1 headers (strictly isolated to this single translation unit)
#include <BOPAlgo_Options.hxx>
#include <BinTools.hxx>
#include <BRepAlgoAPI_Common.hxx>
#include <BRepAlgoAPI_Cut.hxx>
#include <BRepAlgoAPI_Fuse.hxx>
#include <BRepBndLib.hxx>
#include <BRepBuilderAPI_Copy.hxx>
#include <BRepBuilderAPI_MakeEdge.hxx>
#include <BRepBuilderAPI_MakeFace.hxx>
#include <BRepBuilderAPI_MakePolygon.hxx>
#include <BRepBuilderAPI_MakeSolid.hxx>
#include <BRepBuilderAPI_MakeWire.hxx>
#include <BRepBuilderAPI_Sewing.hxx>
#include <BRepBuilderAPI_Transform.hxx>
#include <BRepCheck_Analyzer.hxx>
#include <BRepExtrema_DistShapeShape.hxx>
#include <BRepFilletAPI_MakeFillet.hxx>
#include <BRepGProp.hxx>
#include <BRepLib.hxx>
#include <BRepMesh_IncrementalMesh.hxx>
#include <BRepOffsetAPI_MakePipeShell.hxx>
#include <BRepPrimAPI_MakeBox.hxx>
#include <BRepPrimAPI_MakeCylinder.hxx>
#include <BRepPrimAPI_MakePrism.hxx>
#include <BRepPrimAPI_MakeRevol.hxx>
#include <BRepTools.hxx>
#include <BRep_Builder.hxx>
#include <BRep_Tool.hxx>
#include <Bnd_Box.hxx>
#include <GProp_GProps.hxx>
#include <Geom2d_Line.hxx>
#include <GeomAPI_Interpolate.hxx>
#include <GeomAbs_Shape.hxx>
#include <Geom_BSplineCurve.hxx>
#include <Geom_ConicalSurface.hxx>
#include <Geom_CylindricalSurface.hxx>
#include <Geom_Surface.hxx>
#include <IFSelect_ReturnStatus.hxx>
#include <IGESControl_Reader.hxx>
#include <Interface_InterfaceModel.hxx>
#include <Message.hxx>
#include <Message_Messenger.hxx>
#include <Message_Printer.hxx>
#include <Message_ProgressRange.hxx>
#include <NCollection_HArray1.hxx>
#include <NCollection_IndexedMap.hxx>
#include <NCollection_List.hxx>
#include <OSD.hxx>
#include <Poly_Triangle.hxx>
#include <Poly_Triangulation.hxx>
#include <STEPControl_Reader.hxx>
#include <STEPCAFControl_Reader.hxx>
#include <STEPCAFControl_Writer.hxx>
#include <ShapeBuild_ReShape.hxx>
#include <ShapeUpgrade_ClosedFaceDivide.hxx>
#include <BRepAdaptor_Surface.hxx>
#include <Interface_Static.hxx>
#include <Quantity_Color.hxx>
#include <TCollection_AsciiString.hxx>
#include <TCollection_ExtendedString.hxx>
#include <TDF_Label.hxx>
#include <TDataStd_Name.hxx>
#include <TDocStd_Document.hxx>
#include <XCAFDoc_ColorTool.hxx>
#include <XCAFDoc_DocumentTool.hxx>
#include <XCAFDoc_ShapeTool.hxx>
#include <ShapeFix_Shape.hxx>
#include <ShapeFix_Solid.hxx>
#include <ShapeUpgrade_UnifySameDomain.hxx>
#include <Standard_Failure.hxx>
#include <Standard_Version.hxx>
#include <TopAbs_Orientation.hxx>
#include <TopAbs_ShapeEnum.hxx>
#include <TopExp.hxx>
#include <TopExp_Explorer.hxx>
#include <TopLoc_Location.hxx>
#include <TopTools_ShapeMapHasher.hxx>
#include <TopoDS.hxx>
#include <TopoDS_Compound.hxx>
#include <TopoDS_Edge.hxx>
#include <TopoDS_Face.hxx>
#include <TopoDS_Shape.hxx>
#include <TopoDS_Shell.hxx>
#include <TopoDS_Solid.hxx>
#include <TopoDS_Wire.hxx>
#include <gp_Ax1.hxx>
#include <gp_Ax2.hxx>
#include <gp_Ax3.hxx>
#include <gp_Dir.hxx>
#include <gp_Dir2d.hxx>
#include <gp_Pln.hxx>
#include <gp_Pnt.hxx>
#include <gp_Pnt2d.hxx>
#include <gp_Trsf.hxx>
#include <gp_Vec.hxx>

namespace craft::occt {

namespace {

constexpr std::uint8_t kStatusOk = 0;
constexpr std::uint8_t kStatusInvalidInput = 1;
constexpr std::uint8_t kStatusInvalidHandle = 2;
constexpr std::uint8_t kStatusOcctRefusal = 3;
constexpr std::uint8_t kStatusOutOfMemory = 4;
constexpr std::uint8_t kStatusStdException = 5;
constexpr std::uint8_t kStatusUnknownException = 6;

constexpr double kPi = 3.14159265358979323846264338327950288;
constexpr int kThreadMaxStarts = 16;
constexpr double kThreadMaxTaper = (30.0 * kPi) / 180.0;
constexpr int kThreadMaxTurns = 400;

using ShapeIndexedMap = NCollection_IndexedMap<TopoDS_Shape, TopTools_ShapeMapHasher>;

std::once_flag g_signal_init_flag;
std::mutex g_exchange_mutex;

constexpr std::size_t kMaxMessages = 200;
constexpr std::size_t kMaxMessageBytes = 1000;
std::mutex g_messages_mutex;
std::vector<std::pair<std::uint8_t, std::string>> g_messages;
std::uint64_t g_messages_dropped = 0;

// Keeps OCCT's messages for the reply they belong to. Like OCCT's own printer it takes Message_Info and above, not traces.
class MessageCollector : public Message_Printer {
protected:
  void send(const TCollection_AsciiString& text, const Message_Gravity gravity) const override {
    std::string kept(text.ToCString(), static_cast<std::size_t>(text.Length()));
    const std::size_t end = kept.find_last_not_of(" \t\r\n");
    if (end == std::string::npos) {
      return; // blank lines only space out the printed text
    }
    kept.resize(std::min(end + 1, kMaxMessageBytes));
    std::lock_guard<std::mutex> lock(g_messages_mutex);
    if (g_messages.size() < kMaxMessages) {
      g_messages.emplace_back(static_cast<std::uint8_t>(gravity), std::move(kept));
    } else {
      ++g_messages_dropped;
    }
  }
};

void ensure_occt_signals_disabled() noexcept {
  std::call_once(g_signal_init_flag, []() {
    // Layer 1 defense: forbid OCCT from hijacking OS signals / SEH hardware faults.
    OSD::SetSignal(false);
    // Enable global oneTBB parallel execution for OCCT BOPAlgo boolean algorithms.
    BOPAlgo_Options::SetParallelMode(true);
  });
}

FfiStatus status_ok() {
  return FfiStatus{true, kStatusOk, rust::String(), rust::String()};
}

FfiStatus status_err(std::uint8_t code, const char* cls, const std::string& msg) {
  return FfiStatus{false, code, rust::String(cls ? cls : ""), rust::String(msg)};
}

struct InputError : public std::runtime_error {
  using std::runtime_error::runtime_error;
};

struct HandleError : public std::runtime_error {
  using std::runtime_error::runtime_error;
};

// Layer 2 defense: OCCT_GUARD traps every C++ throw inside occt_facade.cpp and converts it
// into a deterministic POD FfiStatus so zero C++ exceptions ever cross the FFI boundary.
#define OCCT_GUARD_BEGIN try {
#define OCCT_GUARD_END(out_var)                                                          \
  } catch (const InputError& e) {                                                        \
    (out_var).status = status_err(kStatusInvalidInput, "InputError", e.what());          \
  } catch (const HandleError& e) {                                                       \
    (out_var).status = status_err(kStatusInvalidHandle, "HandleError", e.what());        \
  } catch (const Standard_Failure& e) {                                                  \
    const char* cls = e.ExceptionType() ? e.ExceptionType() : "Standard_Failure";        \
    const char* msg = e.what();                                                          \
    (out_var).status = status_err(                                                       \
      kStatusOcctRefusal,                                                                \
      cls,                                                                               \
      (msg && msg[0] != '\0') ? std::string(msg) : std::string(cls)                      \
    );                                                                                   \
  } catch (const std::bad_alloc& e) {                                                    \
    (out_var).status = status_err(kStatusOutOfMemory, "std::bad_alloc", e.what());       \
  } catch (const std::exception& e) {                                                    \
    (out_var).status = status_err(kStatusStdException, "std::exception", e.what());      \
  } catch (...) {                                                                        \
    (out_var).status = status_err(kStatusUnknownException, "unknown", "Unknown C++ exception in OCCT facade"); \
  }

using Vec3 = std::array<double, 3>;

inline Vec3 v_add(const Vec3& a, const Vec3& b, double scale = 1.0) {
  return {a[0] + b[0] * scale, a[1] + b[1] * scale, a[2] + b[2] * scale};
}

inline Vec3 v_sub(const Vec3& a, const Vec3& b) {
  return {a[0] - b[0], a[1] - b[1], a[2] - b[2]};
}

inline double v_dot(const Vec3& a, const Vec3& b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

inline double v_norm(const Vec3& a) {
  return std::hypot(a[0], a[1], a[2]);
}

inline gp_Pnt to_pnt(const Vec3& v) {
  return gp_Pnt(v[0], v[1], v[2]);
}

inline gp_Dir to_dir(const Vec3& v) {
  return gp_Dir(v[0], v[1], v[2]);
}

inline Vec3 frame_at(const FfiFrame& f, double x, double y) {
  return v_add(v_add(f.origin, f.x_dir, x), f.y_dir, y);
}

TopoDS_Wire make_polygon_wire_on_frame(
  const FfiFrame& frame,
  rust::Slice<const double> xy,
  bool reverse_winding
) {
  if (xy.size() < 6 || (xy.size() % 2) != 0) {
    throw InputError("Polygon requires at least 3 2D points (even slice length >= 6)");
  }
  const std::size_t n = xy.size() / 2;
  for (double v : xy) {
    if (!std::isfinite(v)) {
      throw InputError("Polygon contains non-finite coordinates");
    }
  }
  double signed_area2 = 0.0;
  for (std::size_t i = 0; i < n; ++i) {
    const std::size_t j = (i + 1) % n;
    signed_area2 += xy[2 * i] * xy[2 * j + 1] - xy[2 * j] * xy[2 * i + 1];
  }
  if (std::abs(signed_area2) <= 1e-14) {
    throw InputError("Degenerate zero-area polygon profile");
  }

  // Match @3db/kernel: outer loop is CCW (signed_area2 > 0), hole loop is CW.
  const bool want_ccw = !reverse_winding;
  const bool flip = want_ccw ? (signed_area2 < 0.0) : (signed_area2 > 0.0);

  BRepBuilderAPI_MakeWire mw;
  for (std::size_t k = 0; k < n; ++k) {
    const std::size_t i0 = flip ? (n - 1 - k) : k;
    const std::size_t i1 = flip ? ((n + n - 2 - k) % n) : ((k + 1) % n);
    const gp_Pnt p0 = to_pnt(frame_at(frame, xy[2 * i0], xy[2 * i0 + 1]));
    const gp_Pnt p1 = to_pnt(frame_at(frame, xy[2 * i1], xy[2 * i1 + 1]));
    BRepBuilderAPI_MakeEdge me(p0, p1);
    if (!me.IsDone()) {
      throw InputError("Degenerate zero-length polygon segment");
    }
    mw.Add(me.Edge());
    if (!mw.IsDone()) {
      throw InputError("Failed to assemble closed profile wire");
    }
  }
  return mw.Wire();
}

std::uint32_t count_subshapes(const TopoDS_Shape& s, TopAbs_ShapeEnum kind) {
  ShapeIndexedMap map;
  TopExp::MapShapes(s, kind, map);
  return static_cast<std::uint32_t>(map.Extent());
}

bool check_valid(const TopoDS_Shape& s) {
  if (s.IsNull()) return false;
  BRepCheck_Analyzer analyzer(s, true);
  return analyzer.IsValid();
}

TopoDS_Shape run_boolean_parallel(
  std::uint8_t op_code,
  const TopoDS_Shape& a,
  const TopoDS_Shape& b,
  const char* err_label
) {
  NCollection_List<TopoDS_Shape> args;
  NCollection_List<TopoDS_Shape> tools;
  args.Append(a);
  tools.Append(b);

  auto configure_and_build = [&](BRepAlgoAPI_BooleanOperation& op) -> TopoDS_Shape {
    op.SetArguments(args);
    op.SetTools(tools);
    op.SetRunParallel(true);
    op.Build(Message_ProgressRange());
    if (!op.IsDone() || op.HasErrors()) {
      throw InputError(err_label);
    }
    return op.Shape();
  };

  if (op_code == 0) {
    BRepAlgoAPI_Fuse op;
    return configure_and_build(op);
  }
  if (op_code == 1) {
    BRepAlgoAPI_Cut op;
    return configure_and_build(op);
  }
  if (op_code == 2) {
    BRepAlgoAPI_Common op;
    return configure_and_build(op);
  }
  throw InputError("Unknown boolean op_code (expected 0=fuse, 1=cut, 2=common)");
}

gp_Trsf validate_and_make_rigid_trsf(const double* m) {
  for (int k = 0; k < 12; ++k) {
    if (!std::isfinite(m[k])) {
      throw InputError("Motion matrix contains non-finite value");
    }
  }
  const double r[3][3] = {
    {m[0], m[1], m[2]},
    {m[4], m[5], m[6]},
    {m[8], m[9], m[10]},
  };
  for (int i = 0; i < 3; ++i) {
    for (int j = 0; j < 3; ++j) {
      const double dot = r[i][0] * r[j][0] + r[i][1] * r[j][1] + r[i][2] * r[j][2];
      const double want = (i == j) ? 1.0 : 0.0;
      if (std::abs(dot - want) >= 1e-9) {
        throw InputError("Motion matrix 3x3 block is not orthonormal");
      }
    }
  }
  const double det = r[0][0] * (r[1][1] * r[2][2] - r[1][2] * r[2][1])
                   - r[0][1] * (r[1][0] * r[2][2] - r[1][2] * r[2][0])
                   + r[0][2] * (r[1][0] * r[2][1] - r[1][1] * r[2][0]);
  if (det < 0.0) {
    throw InputError("Located rejects reflection (det < 0); proper rigid motion required");
  }

  gp_Trsf trsf;
  trsf.SetValues(
    m[0], m[1], m[2], m[3],
    m[4], m[5], m[6], m[7],
    m[8], m[9], m[10], m[11]
  );
  return trsf;
}

} // namespace

struct OcctRegistry::Impl {
  struct Slot {
    TopoDS_Shape shape;
    std::uint32_t generation = 1;
    bool alive = false;
  };

  mutable std::mutex mu;
  mutable std::vector<Slot> slots;
  mutable std::vector<std::uint32_t> free_list;
  mutable std::size_t live = 0;

  static std::uint64_t pack(std::uint32_t gen, std::uint32_t idx) noexcept {
    return (static_cast<std::uint64_t>(gen) << 32) | static_cast<std::uint64_t>(idx);
  }

  static std::uint32_t next_gen(std::uint32_t gen) noexcept {
    const std::uint32_t next = gen + 1u;
    return next == 0u ? 1u : next;
  }

  std::uint64_t insert(const TopoDS_Shape& shape) const {
    if (shape.IsNull()) {
      throw InputError("Cannot register null TopoDS_Shape");
    }
    std::lock_guard<std::mutex> lock(mu);
    std::uint32_t idx = 0;
    if (!free_list.empty()) {
      idx = free_list.back();
      free_list.pop_back();
      Slot& slot = slots[idx];
      slot.shape = shape;
      slot.alive = true;
      ++live;
      return pack(slot.generation, idx);
    }
    if (slots.size() >= static_cast<std::size_t>(std::numeric_limits<std::uint32_t>::max())) {
      throw std::bad_alloc();
    }
    idx = static_cast<std::uint32_t>(slots.size());
    slots.push_back(Slot{shape, 1u, true});
    ++live;
    return pack(1u, idx);
  }

  TopoDS_Shape get(std::uint64_t handle) const {
    if (handle == 0) {
      throw HandleError("Null ShapeHandle (0)");
    }
    const auto gen = static_cast<std::uint32_t>(handle >> 32);
    const auto idx = static_cast<std::uint32_t>(handle & 0xFFFFFFFFull);
    std::lock_guard<std::mutex> lock(mu);
    if (idx >= slots.size()) {
      throw HandleError("ShapeHandle index out of bounds");
    }
    const Slot& slot = slots[idx];
    if (!slot.alive || slot.generation != gen) {
      throw HandleError("Stale or already-released ShapeHandle (generational check failed)");
    }
    return slot.shape;
  }

  bool contains(std::uint64_t handle) const noexcept {
    if (handle == 0) return false;
    const auto gen = static_cast<std::uint32_t>(handle >> 32);
    const auto idx = static_cast<std::uint32_t>(handle & 0xFFFFFFFFull);
    std::lock_guard<std::mutex> lock(mu);
    if (idx >= slots.size()) return false;
    const Slot& slot = slots[idx];
    return slot.alive && slot.generation == gen;
  }

  bool release(std::uint64_t handle) const noexcept {
    if (handle == 0) return false;
    const auto gen = static_cast<std::uint32_t>(handle >> 32);
    const auto idx = static_cast<std::uint32_t>(handle & 0xFFFFFFFFull);
    std::lock_guard<std::mutex> lock(mu);
    if (idx >= slots.size()) return false;
    Slot& slot = slots[idx];
    if (!slot.alive || slot.generation != gen) return false;
    slot.shape.Nullify();
    slot.alive = false;
    slot.generation = next_gen(slot.generation);
    free_list.push_back(idx);
    --live;
    return true;
  }
};

OcctRegistry::OcctRegistry() : impl_(std::make_unique<Impl>()) {
  ensure_occt_signals_disabled();
}

OcctRegistry::~OcctRegistry() = default;

std::size_t OcctRegistry::live_count() const noexcept {
  std::lock_guard<std::mutex> lock(impl_->mu);
  return impl_->live;
}

bool OcctRegistry::contains(std::uint64_t handle) const noexcept {
  return impl_->contains(handle);
}

bool OcctRegistry::release(std::uint64_t handle) const noexcept {
  return impl_->release(handle);
}

std::unique_ptr<OcctRegistry> new_registry() {
  return std::make_unique<OcctRegistry>();
}

rust::String occt_version_string() {
  ensure_occt_signals_disabled();
  return rust::String(OCC_VERSION_STRING_EXT);
}

FfiShapeOut make_box(const OcctRegistry& reg, double dx, double dy, double dz) {
  FfiShapeOut out{status_ok(), 0};
  OCCT_GUARD_BEGIN
    if (!std::isfinite(dx) || !std::isfinite(dy) || !std::isfinite(dz)) {
      throw InputError("Box dimensions must be finite numbers");
    }
    // Intentionally delegate <= 0 dimensions to BRepPrimAPI_MakeBox so OCCT's native
    // Standard_ConstructionError / Standard_DomainError is exercised under OCCT_GUARD.
    BRepPrimAPI_MakeBox mk(dx, dy, dz);
    mk.Build(Message_ProgressRange());
    if (!mk.IsDone()) {
      throw InputError("BRepPrimAPI_MakeBox failed");
    }
    out.handle = reg.impl()->insert(mk.Shape());
  OCCT_GUARD_END(out)
  return out;
}

FfiShapeOut make_cylinder(const OcctRegistry& reg, double radius, double height) {
  FfiShapeOut out{status_ok(), 0};
  OCCT_GUARD_BEGIN
    if (!std::isfinite(radius) || !std::isfinite(height)) {
      throw InputError("Cylinder radius and height must be finite numbers");
    }
    BRepPrimAPI_MakeCylinder mk(radius, height);
    mk.Build(Message_ProgressRange());
    if (!mk.IsDone()) {
      throw InputError("BRepPrimAPI_MakeCylinder failed");
    }
    out.handle = reg.impl()->insert(mk.Shape());
  OCCT_GUARD_END(out)
  return out;
}

FfiShapeOut make_revolve_polygon(
  const OcctRegistry& reg,
  const FfiFrame& frame,
  rust::Slice<const double> points_xy,
  rust::Slice<const double> axis_origin,
  rust::Slice<const double> axis_dir,
  double angle_rad
) {
  FfiShapeOut out{status_ok(), 0};
  OCCT_GUARD_BEGIN
    if (axis_origin.size() != 3 || axis_dir.size() != 3) {
      throw InputError("Axis origin and direction must have 3 components");
    }
    if (!std::isfinite(angle_rad) || !(angle_rad > 0.0 && angle_rad <= 2.0 * kPi + 1e-12)) {
      throw InputError("Revolve angle must be finite and in (0, 2*pi]");
    }
    const TopoDS_Wire wire = make_polygon_wire_on_frame(frame, points_xy, false);
    const gp_Pln plane(gp_Ax3(to_pnt(frame.origin), to_dir(frame.normal), to_dir(frame.x_dir)));
    BRepBuilderAPI_MakeFace mf(plane, wire, true);
    if (!mf.IsDone()) {
      throw InputError("Failed to create planar face for revolve profile");
    }
    const gp_Ax1 ax(
      gp_Pnt(axis_origin[0], axis_origin[1], axis_origin[2]),
      gp_Dir(axis_dir[0], axis_dir[1], axis_dir[2])
    );
    BRepPrimAPI_MakeRevol mr(mf.Face(), ax, angle_rad, false);
    mr.Build(Message_ProgressRange());
    if (!mr.IsDone()) {
      throw InputError("BRepPrimAPI_MakeRevol failed");
    }
    TopoDS_Shape solid = mr.Shape();
    {
      GProp_GProps props;
      BRepGProp::VolumeProperties(solid, props, false, false, false);
      if (props.Mass() < 0.0) {
        solid.Reverse();
      }
    }
    out.handle = reg.impl()->insert(solid);
  OCCT_GUARD_END(out)
  return out;
}

FfiShapeOut make_closed_bspline_prism(
  const OcctRegistry& reg,
  rust::Slice<const double> points_xy,
  double height
) {
  FfiShapeOut out{status_ok(), 0};
  OCCT_GUARD_BEGIN
    if (points_xy.size() < 6 || (points_xy.size() % 2) != 0) {
      throw InputError("Closed B-spline requires at least 3 2D points");
    }
    if (!std::isfinite(height) || !(height > 0.0)) {
      throw InputError("Prism extrusion height must be finite and > 0");
    }
    const int n = static_cast<int>(points_xy.size() / 2);
    occ::handle<NCollection_HArray1<gp_Pnt>> pts = new NCollection_HArray1<gp_Pnt>(1, n);
    for (int i = 0; i < n; ++i) {
      const double x = points_xy[2 * i];
      const double y = points_xy[2 * i + 1];
      if (!std::isfinite(x) || !std::isfinite(y)) {
        throw InputError("Closed B-spline contains non-finite coordinates");
      }
      pts->SetValue(i + 1, gp_Pnt(x, y, 0.0));
    }

    GeomAPI_Interpolate interp(pts, /*PeriodicFlag=*/true, 1e-7);
    interp.Perform();
    if (!interp.IsDone()) {
      throw InputError("GeomAPI_Interpolate failed for closed periodic B-spline");
    }
    const occ::handle<Geom_BSplineCurve> curve = interp.Curve();
    BRepBuilderAPI_MakeEdge me(curve);
    if (!me.IsDone()) {
      throw InputError("Failed to make B-spline edge");
    }
    BRepBuilderAPI_MakeWire mw(me.Edge());
    if (!mw.IsDone()) {
      throw InputError("Failed to make closed B-spline wire");
    }
    BRepBuilderAPI_MakeFace mf(mw.Wire(), true);
    if (!mf.IsDone()) {
      throw InputError("Failed to make planar face from closed B-spline wire");
    }
    BRepPrimAPI_MakePrism mp(mf.Face(), gp_Vec(0.0, 0.0, height), false, true);
    mp.Build(Message_ProgressRange());
    if (!mp.IsDone()) {
      throw InputError("BRepPrimAPI_MakePrism failed on closed B-spline face");
    }
    TopoDS_Shape solid = mp.Shape();
    GProp_GProps props;
    BRepGProp::VolumeProperties(solid, props, false, false, false);
    if (props.Mass() < 0.0) {
      solid.Reverse();
    }
    out.handle = reg.impl()->insert(solid);
  OCCT_GUARD_END(out)
  return out;
}

FfiShapeOut make_thread_tool(
  const OcctRegistry& reg,
  const FfiFrame& frame,
  rust::Slice<const double> profile_xy,
  const FfiThreadSpec& spec
) {
  FfiShapeOut out{status_ok(), 0};
  OCCT_GUARD_BEGIN
    if (profile_xy.size() < 6 || (profile_xy.size() % 2) != 0) {
      throw InputError("Thread profile requires at least 3 2D points");
    }
    if (!(std::isfinite(spec.pitch) && spec.pitch > 0.0)) {
      throw InputError("Invalid thread pitch: must be finite and > 0");
    }
    if (!(spec.starts >= 1 && spec.starts <= kThreadMaxStarts)) {
      throw InputError("Invalid thread starts: must be an integer in [1, 16]");
    }
    if (!(std::isfinite(spec.from) && std::isfinite(spec.to) && spec.to > spec.from)) {
      throw InputError("Invalid thread axial range: require finite from < to");
    }
    if (!(std::isfinite(spec.taper) && std::abs(spec.taper) <= kThreadMaxTaper)) {
      throw InputError("Invalid thread taper: exceeds 30 degrees");
    }
    if (!std::isfinite(spec.phase)) {
      throw InputError("Invalid thread phase: must be finite");
    }
    if (!(std::isfinite(spec.fade_turns_in) && spec.fade_turns_in >= 0.0 &&
          std::isfinite(spec.fade_turns_out) && spec.fade_turns_out >= 0.0)) {
      throw InputError("Invalid thread fade turns");
    }

    const double lead = spec.pitch * static_cast<double>(spec.starts);
    const double l_in = spec.fade_turns_in * lead;
    const double l_out = spec.fade_turns_out * lead;
    if (l_in + l_out >= spec.to - spec.from) {
      throw InputError("Thread fade-in + fade-out length exceeds total thread span");
    }

    const double axis_len = v_norm(spec.axis_dir);
    if (!(axis_len > 0.0)) {
      throw InputError("Zero-length thread axis direction");
    }
    const Vec3 Z = {spec.axis_dir[0] / axis_len, spec.axis_dir[1] / axis_len, spec.axis_dir[2] / axis_len};
    const Vec3 O = spec.axis_origin;

    const std::size_t n_pts = profile_xy.size() / 2;
    std::vector<Vec3> samples;
    samples.reserve(n_pts * 2);
    for (std::size_t i = 0; i < n_pts; ++i) {
      const std::size_t j = (i + 1) % n_pts;
      samples.push_back(frame_at(frame, profile_xy[2 * i], profile_xy[2 * i + 1]));
      samples.push_back(frame_at(frame, profile_xy[2 * j], profile_xy[2 * j + 1]));
    }

    double scale = 1.0;
    for (const Vec3& p : samples) {
      scale = std::max(scale, v_norm(v_sub(p, O)));
    }
    if (std::abs(v_dot(frame.normal, Z)) > 1e-7 || std::abs(v_dot(v_sub(O, frame.origin), frame.normal)) > 1e-7 * scale) {
      throw InputError("Thread axis does not lie in the profile sketch plane");
    }

    std::vector<Vec3> radial;
    radial.reserve(samples.size());
    Vec3 mean = {0.0, 0.0, 0.0};
    const double inv_count = 1.0 / static_cast<double>(samples.size());
    for (const Vec3& p : samples) {
      const Vec3 d = v_sub(p, O);
      const Vec3 r_vec = v_add(d, Z, -v_dot(d, Z));
      radial.push_back(r_vec);
      mean = v_add(mean, r_vec, inv_count);
    }
    const double mlen = v_norm(mean);
    if (!(mlen > 1e-9 * scale)) {
      throw InputError("Thread profile crosses or centers on axis");
    }
    const Vec3 X = {mean[0] / mlen, mean[1] / mlen, mean[2] / mlen};

    double r_min = std::numeric_limits<double>::infinity();
    double r_max = -std::numeric_limits<double>::infinity();
    double z_min = std::numeric_limits<double>::infinity();
    double z_max = -std::numeric_limits<double>::infinity();
    for (std::size_t i = 0; i < samples.size(); ++i) {
      const double r = v_dot(radial[i], X);
      const double z = v_dot(v_sub(samples[i], O), Z);
      r_min = std::min(r_min, r);
      r_max = std::max(r_max, r);
      z_min = std::min(z_min, z);
      z_max = std::max(z_max, z);
    }
    if (!(r_min > 1e-6 * scale)) {
      throw InputError("Thread profile crosses the thread axis");
    }
    // AGENTS.md §2.1 #2: geometric self-intersection pre-check before touching OCCT booleans!
    if (z_max - z_min >= spec.pitch - 1e-9 * scale) {
      throw InputError("Thread profile width >= pitch (self-intersecting helical turns)");
    }

    const int back = static_cast<int>(std::ceil((z_max - spec.from) / lead)) + 1;
    const int turns = back + static_cast<int>(std::ceil((spec.to - z_min) / lead)) + 1;
    if (turns > kThreadMaxTurns) {
      throw InputError("Thread turn count exceeds THREAD_MAX_TURNS (400)");
    }

    const double tan_taper = std::tan(spec.taper);
    const double shift0 = -static_cast<double>(back) * lead;
    const double shift1 = shift0 + static_cast<double>(turns) * lead;
    if (!(r_min + tan_taper * shift0 > 1e-6 * scale && r_min + tan_taper * shift1 > 1e-6 * scale)) {
      throw InputError("Tapered thread profile crosses the axis along sweep span");
    }

    // Build helix spine wire (1 edge per turn, exact match to packages/kernel/src/kernel.ts:1806-1825)
    const double r_ref = 0.5 * (r_min + r_max) + tan_taper * shift0;
    const double z_ref = 0.5 * (z_min + z_max) + shift0;
    const gp_Ax3 ax3(to_pnt(v_add(O, Z, z_ref)), to_dir(Z), to_dir(X));
    occ::handle<Geom_Surface> surface;
    if (spec.taper == 0.0) {
      surface = new Geom_CylindricalSurface(ax3, r_ref);
    } else {
      surface = new Geom_ConicalSurface(ax3, spec.taper, r_ref);
    }

    const double dv = lead / std::cos(spec.taper);
    const double hand_sign = spec.left_hand ? -1.0 : 1.0;
    occ::handle<Geom2d_Line> line2d = new Geom2d_Line(gp_Pnt2d(0.0, 0.0), gp_Dir2d(hand_sign * 2.0 * kPi, dv));
    const double per_turn = std::hypot(2.0 * kPi, dv);

    BRepBuilderAPI_MakeWire mw_spine;
    for (int i = 0; i < turns; ++i) {
      BRepBuilderAPI_MakeEdge me(line2d, surface, i * per_turn, (i + 1) * per_turn);
      TopoDS_Edge edge = me.Edge();
      if (!BRepLib::BuildCurves3d(edge, 1e-7, GeomAbs_C1, 14, 30)) {
        throw InputError("BRepLib::BuildCurves3d failed on helix turn");
      }
      mw_spine.Add(edge);
      if (!mw_spine.IsDone()) {
        throw InputError("Failed to assemble helix spine wire");
      }
    }
    const TopoDS_Wire spine = mw_spine.Wire();

    // Sweep one start using BRepOffsetAPI_MakePipeShell with constant binormal Z and (1e-6, 1e-6, 1e-4) tolerances
    FfiFrame moved = frame;
    moved.origin = v_add(v_add(frame.origin, Z, shift0), X, tan_taper * shift0);
    const TopoDS_Wire profile_wire = make_polygon_wire_on_frame(moved, profile_xy, false);

    BRepOffsetAPI_MakePipeShell pipe(spine);
    pipe.SetMode(to_dir(Z));
    pipe.SetTolerance(1e-6, 1e-6, 1e-4);
    pipe.Add(profile_wire, false, false);
    pipe.Build(Message_ProgressRange());
    if (!pipe.IsReady() || !pipe.MakeSolid()) {
      throw InputError("BRepOffsetAPI_MakePipeShell failed to produce helical solid");
    }
    TopoDS_Shape base_start = pipe.Shape();
    {
      GProp_GProps props;
      BRepGProp::VolumeProperties(base_start, props, false, false, false);
      if (props.Mass() < 0.0) {
        base_start.Reverse();
      }
    }

    // Replicate all starts rotated around axis by phase + 2*pi*k/starts
    const gp_Ax1 axis1(to_pnt(O), to_dir(Z));
    TopoDS_Shape all_starts;
    if (spec.starts == 1 && std::abs(spec.phase) == 0.0) {
      all_starts = base_start;
    } else {
      TopoDS_Compound comp;
      BRep_Builder builder;
      builder.MakeCompound(comp);
      for (int k = 0; k < spec.starts; ++k) {
        gp_Trsf trsf;
        trsf.SetRotation(axis1, spec.phase + (2.0 * kPi * static_cast<double>(k)) / static_cast<double>(spec.starts));
        BRepBuilderAPI_Transform xform(base_start, trsf, /*theCopyGeom=*/true, /*theCopyMesh=*/false);
        builder.Add(comp, xform.Shape());
      }
      all_starts = comp;
    }

    // Trim to [from, to] envelope via BRepAlgoAPI_Common
    const double r_outer = std::max(r_max + tan_taper * shift0, r_max + tan_taper * shift1) + std::abs(z_max - z_min) + 1.0;
    TopoDS_Shape envelope;
    if (l_in > 0.0 || l_out > 0.0) {
      const double z0 = spec.from;
      const double z1 = spec.from + l_in;
      const double z2 = spec.to - l_out;
      const double z3 = spec.to;
      const double r_in = std::max(1e-5, r_min + tan_taper * z0);
      const double r_out = std::max(1e-5, r_min + tan_taper * z3);

      BRepBuilderAPI_MakePolygon poly;
      poly.Add(to_pnt(v_add(O, Z, z0)));
      poly.Add(to_pnt(v_add(v_add(O, Z, z0), X, r_in)));
      poly.Add(to_pnt(v_add(v_add(O, Z, z1), X, r_outer)));
      poly.Add(to_pnt(v_add(v_add(O, Z, z2), X, r_outer)));
      poly.Add(to_pnt(v_add(v_add(O, Z, z3), X, r_out)));
      poly.Add(to_pnt(v_add(O, Z, z3)));
      poly.Close();

      BRepBuilderAPI_MakeFace mf(poly.Wire(), true);
      if (!mf.IsDone()) {
        throw InputError("Failed to build thread fade envelope face");
      }
      BRepPrimAPI_MakeRevol mr(mf.Face(), axis1, 2.0 * kPi, false);
      if (!mr.IsDone()) {
        throw InputError("Failed to revolve thread fade envelope");
      }
      envelope = mr.Shape();
    } else {
      const gp_Ax2 ax2(to_pnt(v_add(O, Z, spec.from)), to_dir(Z), to_dir(X));
      BRepPrimAPI_MakeCylinder mc(ax2, r_outer, spec.to - spec.from);
      envelope = mc.Shape();
    }

    // Use empty constructor + SetRunParallel(true) + single Build() (avoiding obsolete 2-arg double-Build).
    const TopoDS_Shape trimmed = run_boolean_parallel(2, all_starts, envelope, "Thread envelope boolean common failed");
    if (!check_valid(trimmed)) {
      throw InputError("Trimmed thread tool failed BRepCheck_Analyzer");
    }
    out.handle = reg.impl()->insert(trimmed);
  OCCT_GUARD_END(out)
  return out;
}

FfiShapeOut boolean_op(
  const OcctRegistry& reg,
  std::uint8_t op_code,
  std::uint64_t target_handle,
  std::uint64_t tool_handle,
  bool merge_faces
) {
  FfiShapeOut out{status_ok(), 0};
  OCCT_GUARD_BEGIN
    const TopoDS_Shape a = reg.impl()->get(target_handle);
    const TopoDS_Shape b = reg.impl()->get(tool_handle);
    const char* label = (op_code == 0)
      ? "BRepAlgoAPI_Fuse failed"
      : (op_code == 1)
        ? "BRepAlgoAPI_Cut failed"
        : "BRepAlgoAPI_Common failed";
    const TopoDS_Shape raw = run_boolean_parallel(op_code, a, b, label);

    if (!merge_faces) {
      out.handle = reg.impl()->insert(raw);
    } else {
      ShapeUpgrade_UnifySameDomain unify(raw, true, true, false);
      unify.Build();
      out.handle = reg.impl()->insert(unify.Shape());
    }
  OCCT_GUARD_END(out)
  return out;
}

FfiShapeOut fillet_edges(
  const OcctRegistry& reg,
  std::uint64_t target_handle,
  rust::Slice<const std::uint32_t> edge_indices,
  double radius
) {
  FfiShapeOut out{status_ok(), 0};
  OCCT_GUARD_BEGIN
    const TopoDS_Shape target = reg.impl()->get(target_handle);
    if (edge_indices.empty()) {
      throw InputError("Fillet requires at least one edge index");
    }
    if (!std::isfinite(radius) || !(radius > 0.0)) {
      throw InputError("Fillet radius must be finite and > 0");
    }
    ShapeIndexedMap edges;
    TopExp::MapShapes(target, TopAbs_EDGE, edges);
    BRepFilletAPI_MakeFillet mk(target);
    for (std::uint32_t idx : edge_indices) {
      if (idx >= static_cast<std::uint32_t>(edges.Extent())) {
        throw InputError("Fillet edge index out of range");
      }
      mk.Add(radius, TopoDS::Edge(edges.FindKey(static_cast<int>(idx) + 1)));
    }
    // Calling mk.Shape() directly when Build() fails raises OCCT StdFail_NotDone (a Standard_Failure),
    // verifying OCCT_GUARD captures solver refusals without crashing the worker process.
    mk.Build(Message_ProgressRange());
    const TopoDS_Shape res = mk.Shape();
    if (!check_valid(res)) {
      throw InputError("Fillet produced an invalid B-Rep solid");
    }
    out.handle = reg.impl()->insert(res);
  OCCT_GUARD_END(out)
  return out;
}

FfiShapeOut located_shape(
  const OcctRegistry& reg,
  std::uint64_t source_handle,
  rust::Slice<const double> m
) {
  FfiShapeOut out{status_ok(), 0};
  OCCT_GUARD_BEGIN
    const TopoDS_Shape src = reg.impl()->get(source_handle);
    if (m.size() != 12) {
      throw InputError("Rigid 3x4 motion matrix requires exactly 12 elements");
    }
    const gp_Trsf trsf = validate_and_make_rigid_trsf(m.data());
    const TopoDS_Shape moved = src.Moved(TopLoc_Location(trsf), /*theRaiseExc=*/false);
    out.handle = reg.impl()->insert(moved);
  OCCT_GUARD_END(out)
  return out;
}

void capture_messages() {
  const occ::handle<Message_Messenger>& messenger = Message::DefaultMessenger();
  messenger->ChangePrinters().Clear();
  messenger->AddPrinter(new MessageCollector());
}

FfiMessages take_messages() {
  FfiMessages out;
  std::lock_guard<std::mutex> lock(g_messages_mutex);
  for (const auto& [gravity, text] : g_messages) {
    // lossy: names in old files are often not UTF-8
    out.messages.push_back(FfiMessage{gravity, rust::String::lossy(text)});
  }
  out.dropped = g_messages_dropped;
  g_messages.clear();
  g_messages_dropped = 0;
  return out;
}

void send_test_messages(std::size_t count) {
  for (std::size_t i = 0; i < count; ++i) {
    const std::string text = "message " + std::to_string(i);
    Message::DefaultMessenger()->Send(text.c_str(), static_cast<Message_Gravity>(Message_Info + i % 4));
  }
}

FfiIgesReadOut read_iges_file(rust::Str path) {
  FfiIgesReadOut out{status_ok(), 0, 0, 0};
  OCCT_GUARD_BEGIN
    ensure_occt_signals_disabled();
    std::lock_guard<std::mutex> lock(g_exchange_mutex);
    IGESControl_Reader reader;
    if (reader.ReadFile(std::string(path).c_str()) != IFSelect_RetDone) {
      throw InputError("IGESControl_Reader::ReadFile failed");
    }
    out.entities = static_cast<std::uint32_t>(reader.Model()->NbEntities());
    reader.TransferRoots(Message_ProgressRange());
    out.shapes = static_cast<std::uint32_t>(reader.NbShapes());
    if (out.shapes > 0) {
      out.faces = static_cast<std::uint32_t>(count_subshapes(reader.OneShape(), TopAbs_FACE));
    }
  OCCT_GUARD_END(out)
  return out;
}

namespace {
TopoDS_Shape one_shape(const std::vector<TopoDS_Shape>& shapes) {
  if (shapes.size() == 1) return shapes[0];
  TopoDS_Compound compound;
  BRep_Builder builder;
  builder.MakeCompound(compound);
  for (const auto& s : shapes) builder.Add(compound, s);
  return compound;
}
}  // namespace

FfiIgesImportOut import_iges_file(const OcctRegistry& reg, rust::Str path, double sew_tolerance) {
  FfiIgesImportOut out{status_ok(), 0, 0, 0, 0, 0, false, false, false, false};
  OCCT_GUARD_BEGIN
    if (!std::isfinite(sew_tolerance) || sew_tolerance <= 0.0) {
      throw InputError("the sewing tolerance must be a positive number");
    }
    ensure_occt_signals_disabled();
    TopoDS_Shape read;
    {
      std::lock_guard<std::mutex> lock(g_exchange_mutex);
      IGESControl_Reader reader;
      if (reader.ReadFile(std::string(path).c_str()) != IFSelect_RetDone) {
        throw InputError("not an IGES file, or a broken one");
      }
      reader.TransferRoots(Message_ProgressRange());
      if (reader.NbShapes() == 0) throw InputError("the IGES file has no shapes");
      read = reader.OneShape();
    }
    out.solids = count_subshapes(read, TopAbs_SOLID);
    out.faces = count_subshapes(read, TopAbs_FACE);
    out.valid_before = check_valid(read);

    TopoDS_Shape current = read;
    if (!out.valid_before) {
      ShapeFix_Shape fix(read);
      fix.Perform(Message_ProgressRange());
      current = fix.Shape();
      out.healed = true;
    }

    std::vector<TopoDS_Shape> parts;
    ShapeIndexedMap solids;
    TopExp::MapShapes(current, TopAbs_SOLID, solids);
    if (solids.Extent() == 0) {
      ShapeIndexedMap faces;
      TopExp::MapShapes(current, TopAbs_FACE, faces);
      if (faces.Extent() == 0) throw InputError("the file has no solid and no surfaces");
      BRepBuilderAPI_Sewing sewing(sew_tolerance, true, true, true, false);
      for (int i = 1; i <= faces.Extent(); ++i) sewing.Add(faces.FindKey(i));
      sewing.Perform(Message_ProgressRange());
      out.sewn = true;
      if (sewing.NbFreeEdges() > 0) {
        throw InputError(std::to_string(sewing.NbFreeEdges()) + " edges are open after sewing");
      }
      ShapeIndexedMap shells;
      TopExp::MapShapes(sewing.SewedShape(), TopAbs_SHELL, shells);
      ShapeFix_Solid fix;
      for (int i = 1; i <= shells.Extent(); ++i) {
        parts.push_back(fix.SolidFromShell(TopoDS::Shell(shells.FindKey(i))));
      }
      if (parts.empty()) throw InputError("the surfaces do not make a solid");
    } else {
      for (int i = 1; i <= solids.Extent(); ++i) parts.push_back(solids.FindKey(i));
    }
    const TopoDS_Shape result = one_shape(parts);
    out.faces_after = count_subshapes(result, TopAbs_FACE);
    const std::uint32_t current_faces = count_subshapes(current, TopAbs_FACE);
    if (!out.sewn && current_faces > out.faces_after) out.loose_faces = current_faces - out.faces_after;
    out.valid_after = check_valid(result);
    out.handle = reg.impl()->insert(result);
  OCCT_GUARD_END(out)
  return out;
}

namespace {
// "#rrggbb" of a color XCAF gives in linear light: the file's numbers are sRGB. The formula and the rounding of
// `readAssemblyStep` in packages/kernel/src/kernel.ts (Math.round is floor(x + 0.5)), so both engines give the same text.
std::string hex_of(const Quantity_Color& c) {
  const auto srgb = [](double v) { return v <= 0.0031308 ? 12.92 * v : 1.055 * std::pow(v, 1.0 / 2.4) - 0.055; };
  static const char* digits = "0123456789abcdef";
  std::string out = "#";
  for (double v : {c.Red(), c.Green(), c.Blue()}) {
    const int n = static_cast<int>(std::floor(std::min(1.0, std::max(0.0, srgb(v))) * 255.0 + 0.5));
    out += digits[(n >> 4) & 15];
    out += digits[n & 15];
  }
  return out;
}

// The name of a label as UTF-8; empty when it has none (the TS side's null).
std::string name_of(const TDF_Label& label) {
  occ::handle<TDataStd_Name> name;
  if (!label.FindAttribute(TDataStd_Name::GetID(), name)) return std::string();
  const TCollection_AsciiString utf8(name->Get());
  return std::string(utf8.ToCString(), static_cast<std::size_t>(utf8.Length()));
}

bool color_of(const occ::handle<XCAFDoc_ColorTool>& tool, const TopoDS_Shape& shape, std::string& hex) {
  for (const XCAFDoc_ColorType type : {XCAFDoc_ColorSurf, XCAFDoc_ColorGen}) {
    Quantity_Color c;
    if (tool->GetColor(shape, type, c)) {
      hex = hex_of(c);
      return true;
    }
  }
  return false;
}

struct AssemblyReader {
  const OcctRegistry& reg;
  occ::handle<XCAFDoc_ColorTool> colors;
  std::vector<TDF_Label> labels;
  rust::Vec<FfiStepAsmProto> prototypes;
  std::vector<std::uint64_t> made;

  // `protoOf` of `readAssemblyStep`: every product once, in the order first reached; a product is listed before its
  // components, so a loop in a broken file ends at a product already known.
  std::uint32_t proto_of(const TDF_Label& label) {
    for (std::size_t i = 0; i < labels.size(); ++i) {
      if (labels[i].IsEqual(label)) return static_cast<std::uint32_t>(i);
    }
    const std::uint32_t index = static_cast<std::uint32_t>(labels.size());
    labels.push_back(label);
    {
      FfiStepAsmProto proto{};
      proto.name = rust::String(name_of(label));
      proto.assembly = XCAFDoc_ShapeTool::IsAssembly(label);
      prototypes.push_back(std::move(proto));
    }
    if (prototypes[index].assembly) {
      NCollection_Sequence<TDF_Label> components;
      XCAFDoc_ShapeTool::GetComponents(label, components, false);
      for (int i = 1; i <= components.Length(); ++i) {
        const TDF_Label component = components.Value(i);
        TDF_Label referred;
        XCAFDoc_ShapeTool::GetReferredShape(component, referred);
        const gp_Trsf trsf = XCAFDoc_ShapeTool::GetLocation(component).Transformation();
        const std::string component_name = name_of(component);
        if (trsf.IsNegative() || std::abs(trsf.ScaleFactor() - 1.0) > 1e-9) {
          const std::string shown = component_name.empty() ? name_of(referred) : component_name;
          throw InputError("the component " + shown + " is mirrored or scaled");
        }
        FfiStepAsmChild child{};
        child.name = rust::String(component_name);
        for (int r = 1; r <= 3; ++r) {
          for (int c = 1; c <= 3; ++c) child.rotation[(r - 1) * 3 + (c - 1)] = trsf.Value(r, c);
        }
        const gp_XYZ& t = trsf.TranslationPart();
        child.translation = {t.X(), t.Y(), t.Z()};
        child.prototype = proto_of(referred);
        prototypes[index].children.push_back(std::move(child));
      }
    } else {
      const TopoDS_Shape shape = XCAFDoc_ShapeTool::GetShape(label);
      const std::uint64_t handle = reg.impl()->insert(shape);
      made.push_back(handle);
      prototypes[index].handle = handle;
      ShapeIndexedMap faces;
      TopExp::MapShapes(shape, TopAbs_FACE, faces);
      std::vector<std::string> face_colors(static_cast<std::size_t>(faces.Extent()));
      bool any = false;
      NCollection_Sequence<TDF_Label> subs;
      XCAFDoc_ShapeTool::GetSubShapes(label, subs);
      for (int i = 1; i <= subs.Length(); ++i) {
        const TopoDS_Shape sub = XCAFDoc_ShapeTool::GetShape(subs.Value(i));
        std::string hex;
        if (!color_of(colors, sub, hex)) continue;
        // a colored face, or a shell or solid whose faces all take the color
        ShapeIndexedMap inside;
        TopExp::MapShapes(sub, TopAbs_FACE, inside);
        for (int k = 1; k <= inside.Extent(); ++k) {
          const int at = faces.FindIndex(inside.FindKey(k));
          if (at > 0) {
            face_colors[static_cast<std::size_t>(at - 1)] = hex;
            any = true;
          }
        }
      }
      if (any) {
        for (const auto& hex : face_colors) prototypes[index].face_colors.push_back(rust::String(hex));
      }
      std::string whole;
      if (color_of(colors, shape, whole)) prototypes[index].color = rust::String(whole);
    }
    return index;
  }
};

// The shape as it is written to STEP: every closed torus or sphere face cut in two (`seamless` in packages/kernel/src/kernel.ts,
// which says why). The shape as it is when the cut fails or makes an invalid shape.
TopoDS_Shape seamless(const TopoDS_Shape& shape, bool& kept, occ::handle<ShapeBuild_ReShape>& context) {
  kept = false;
  context = new ShapeBuild_ReShape();
  TopoDS_Shape cut;
  try {
    bool any = false;
    for (TopExp_Explorer ex(shape, TopAbs_FACE); ex.More(); ex.Next()) {
      const TopoDS_Face face = TopoDS::Face(ex.Current());
      const GeomAbs_SurfaceType type = BRepAdaptor_Surface(face, true).GetType();
      if (type != GeomAbs_Torus && type != GeomAbs_Sphere) continue;
      ShapeUpgrade_ClosedFaceDivide divide(face);
      divide.SetNbSplitPoints(1);
      divide.SetContext(context);
      if (!divide.Perform()) continue; // not closed: a fillet that is not a whole turn
      context->Replace(face, divide.Result());
      any = true;
    }
    if (!any) {
      context.Nullify();
      return shape;
    }
    cut = context->Apply(shape, TopAbs_SHAPE);
  } catch (const Standard_Failure&) {
    kept = true;
    context.Nullify();
    return shape;
  }
  if (cut.IsNull() || !BRepCheck_Analyzer(cut, true, false, false).IsValid()) {
    kept = true;
    context.Nullify();
    return shape;
  }
  return cut;
}
}  // namespace

FfiStepAsmOut read_step_assembly(const OcctRegistry& reg, rust::Str path) {
  FfiStepAsmOut out{status_ok(), rust::Vec<FfiStepAsmProto>(), 0};
  std::vector<std::uint64_t> made;
  OCCT_GUARD_BEGIN
    ensure_occt_signals_disabled();
    std::lock_guard<std::mutex> lock(g_exchange_mutex);
    occ::handle<TDocStd_Document> doc = new TDocStd_Document("MDTV-XCAF");
    STEPCAFControl_Reader reader;
    reader.SetNameMode(true);
    reader.SetColorMode(true);
    if (reader.ReadFile(std::string(path).c_str()) != IFSelect_RetDone) throw InputError("not a STEP file, or a broken one");
    if (!reader.Transfer(doc, Message_ProgressRange())) throw InputError("the STEP file could not be transferred");
    const occ::handle<XCAFDoc_ShapeTool> tool = XCAFDoc_DocumentTool::ShapeTool(doc->Main());
    AssemblyReader read{reg, XCAFDoc_DocumentTool::ColorTool(doc->Main()), {}, {}, {}};
    try {
      NCollection_Sequence<TDF_Label> roots;
      tool->GetFreeShapes(roots);
      if (roots.Length() == 0) throw InputError("the STEP file has no shapes");
      if (roots.Length() == 1) {
        out.root = read.proto_of(roots.Value(1));
      } else {
        // several free shapes: they are the components of an assembly the file does not name
        FfiStepAsmProto top{};
        top.assembly = true;
        for (int i = 1; i <= roots.Length(); ++i) {
          FfiStepAsmChild child{};
          child.name = rust::String(name_of(roots.Value(i)));
          child.prototype = read.proto_of(roots.Value(i));
          child.rotation = {1, 0, 0, 0, 1, 0, 0, 0, 1};
          child.translation = {0, 0, 0};
          top.children.push_back(std::move(child));
        }
        read.prototypes.push_back(std::move(top));
        out.root = static_cast<std::uint32_t>(read.prototypes.size() - 1);
      }
    } catch (...) {
      made = std::move(read.made);
      throw;
    }
    out.prototypes = std::move(read.prototypes);
  OCCT_GUARD_END(out)
  if (!out.status.ok) {
    for (const std::uint64_t h : made) reg.release(h);
  }
  return out;
}

FfiStepPartOut write_step_part(
  const OcctRegistry& reg,
  std::uint64_t handle,
  rust::Str product_name,
  rust::Slice<const rust::String> face_colors
) {
  FfiStepPartOut out{status_ok(), rust::Vec<std::uint8_t>(), 0, false, rust::Vec<rust::String>()};
  OCCT_GUARD_BEGIN
    const TopoDS_Shape shape = reg.impl()->get(handle);
    std::lock_guard<std::mutex> lock(g_exchange_mutex);
    occ::handle<TDocStd_Document> doc = new TDocStd_Document("XmlXCAF");
    // The writer makes the library's STEP settings exist (before the first one is made, setting them does nothing), so it comes first.
    STEPCAFControl_Writer writer;
    Interface_Static::SetCVal("write.step.unit", "MM");
    Interface_Static::SetCVal("write.step.schema", "AP214IS");
    const occ::handle<XCAFDoc_ShapeTool> tool = XCAFDoc_DocumentTool::ShapeTool(doc->Main());
    bool kept = false;
    occ::handle<ShapeBuild_ReShape> context;
    const TopoDS_Shape written = seamless(shape, kept, context);
    out.seam_kept = kept;
    // `seamColors` of `exportStep`: the colors of the faces as written, each piece of a cut face taking the face's color
    ShapeIndexedMap after;
    TopExp::MapShapes(written, TopAbs_FACE, after);
    out.faces = static_cast<std::uint32_t>(after.Extent());
    if (!face_colors.empty()) {
      ShapeIndexedMap before;
      TopExp::MapShapes(shape, TopAbs_FACE, before);
      std::vector<std::string> colors(static_cast<std::size_t>(after.Extent()));
      for (int i = 1; i <= before.Extent() && static_cast<std::size_t>(i) <= face_colors.size(); ++i) {
        const std::string color(face_colors[static_cast<std::size_t>(i - 1)]);
        if (color.empty()) continue;
        const TopoDS_Shape value = context.IsNull() ? before.FindKey(i) : context->Value(before.FindKey(i));
        for (TopExp_Explorer ex(value, TopAbs_FACE); ex.More(); ex.Next()) {
          const int at = after.FindIndex(ex.Current());
          if (at > 0) colors[static_cast<std::size_t>(at - 1)] = color;
        }
      }
      for (const auto& c : colors) out.written_colors.push_back(rust::String(c));
    }
    const TDF_Label label = tool->AddShape(written, false, true);
    const std::string name(product_name);
    TDataStd_Name::Set(label, TCollection_ExtendedString(name.c_str(), true));
    writer.SetNameMode(true);
    writer.SetColorMode(true);
    if (!writer.Transfer(doc, STEPControl_AsIs, nullptr, Message_ProgressRange())) throw InputError("the part could not be written as STEP");
    std::ostringstream stream(std::ios::out | std::ios::binary);
    if (writer.WriteStream(stream) != IFSelect_RetDone || !stream) throw InputError("the part could not be written as STEP");
    const std::string data = stream.str();
    out.bytes.reserve(data.size());
    for (unsigned char c : data) out.bytes.push_back(c);
  OCCT_GUARD_END(out)
  return out;
}

void write_to_stdout(std::size_t count) {
  const std::string line(63, 'x');
  for (std::size_t n = 0; n < count; n += 64) {
    std::cout << line << '\n';
    std::printf("%s\n", line.c_str());
  }
  std::cout.flush();
  std::fflush(stdout);
}

FfiStepImportOut import_step_bytes(
  const OcctRegistry& reg,
  rust::Slice<const std::uint8_t> step_bytes,
  double sew_tolerance
) {
  FfiStepImportOut out{status_ok(), 0, 0, 0, 0, 0, false, false, false, false};
  OCCT_GUARD_BEGIN
    if (step_bytes.empty()) {
      throw InputError("STEP input byte buffer is empty");
    }
    const double tol = (std::isfinite(sew_tolerance) && sew_tolerance > 0.0) ? sew_tolerance : 1e-3;
    TopoDS_Shape read_shape;
    {
      // Serialize STEPControl_Reader global Interface_Static state across threads.
      std::lock_guard<std::mutex> lock(g_exchange_mutex);
      std::string buf(reinterpret_cast<const char*>(step_bytes.data()), step_bytes.size());
      std::istringstream stream(buf, std::ios::in | std::ios::binary);
      STEPControl_Reader reader;
      const IFSelect_ReturnStatus stat = reader.ReadStream("memory.step", stream);
      if (stat != IFSelect_RetDone) {
        throw InputError("STEPControl_Reader::ReadStream failed to parse STEP data");
      }
      reader.TransferRoots(Message_ProgressRange());
      if (reader.NbShapes() == 0) {
        throw InputError("STEP stream contains zero transferable shapes");
      }
      read_shape = reader.OneShape();
    }

    // Exact repairImport pipeline matching packages/kernel/src/kernel.ts:8551-8604
    out.solids_before = count_subshapes(read_shape, TopAbs_SOLID);
    out.faces_before = count_subshapes(read_shape, TopAbs_FACE);
    out.valid_before = check_valid(read_shape);

    TopoDS_Shape current = read_shape;
    if (!out.valid_before) {
      ShapeFix_Shape fix(read_shape);
      fix.Perform(Message_ProgressRange());
      current = fix.Shape();
      out.healed = true;
    }

    TopoDS_Shape result;
    if (count_subshapes(current, TopAbs_SOLID) == 0) {
      ShapeIndexedMap faces;
      TopExp::MapShapes(current, TopAbs_FACE, faces);
      if (faces.Extent() == 0) {
        throw InputError("Imported STEP has neither solids nor faces");
      }
      BRepBuilderAPI_Sewing sewing(tol, true, true, true, false);
      for (int i = 1; i <= faces.Extent(); ++i) {
        sewing.Add(faces.FindKey(i));
      }
      sewing.Perform(Message_ProgressRange());
      out.sewn = true;
      if (sewing.NbFreeEdges() > 0) {
        throw InputError("Imported surface shell has open free edges and cannot enclose a solid");
      }
      const TopoDS_Shape sewn = sewing.SewedShape();
      ShapeIndexedMap shells;
      TopExp::MapShapes(sewn, TopAbs_SHELL, shells);
      if (shells.Extent() == 0) {
        throw InputError("Sewing produced zero shells");
      }
      std::vector<TopoDS_Shape> made_solids;
      for (int i = 1; i <= shells.Extent(); ++i) {
        BRepBuilderAPI_MakeSolid ms(TopoDS::Shell(shells.FindKey(i)));
        if (ms.IsDone()) {
          TopoDS_Shape solid = ms.Shape();
          GProp_GProps props;
          BRepGProp::VolumeProperties(solid, props, false, false, false);
          if (props.Mass() < 0.0) solid.Reverse();
          made_solids.push_back(solid);
        }
      }
      if (made_solids.empty()) {
        throw InputError("Failed to form solid from sewn shells");
      }
      if (made_solids.size() == 1) {
        result = made_solids[0];
      } else {
        TopoDS_Compound comp;
        BRep_Builder builder;
        builder.MakeCompound(comp);
        for (const auto& s : made_solids) builder.Add(comp, s);
        result = comp;
      }
    } else {
      ShapeIndexedMap solids;
      TopExp::MapShapes(current, TopAbs_SOLID, solids);
      if (solids.Extent() == 1) {
        const TopoDS_Shape& s = solids.FindKey(1);
        result = s.Oriented(s.Orientation());
      } else {
        TopoDS_Compound comp;
        BRep_Builder builder;
        builder.MakeCompound(comp);
        for (int i = 1; i <= solids.Extent(); ++i) {
          builder.Add(comp, solids.FindKey(i));
        }
        result = comp;
      }
      const std::uint32_t cur_faces = count_subshapes(current, TopAbs_FACE);
      const std::uint32_t res_faces = count_subshapes(result, TopAbs_FACE);
      out.loose_faces = cur_faces >= res_faces ? (cur_faces - res_faces) : 0;
    }

    out.valid_after = check_valid(result);
    out.faces_after = count_subshapes(result, TopAbs_FACE);
    out.handle = reg.impl()->insert(result);
  OCCT_GUARD_END(out)
  return out;
}

bool is_shape_valid(const OcctRegistry& reg, std::uint64_t handle) {
  try {
    const TopoDS_Shape s = reg.impl()->get(handle);
    return check_valid(s);
  } catch (...) {
    return false;
  }
}

FfiTopologyOut topology_counts(const OcctRegistry& reg, std::uint64_t handle) {
  FfiTopologyOut out{status_ok(), 0, 0, 0, 0, 0};
  OCCT_GUARD_BEGIN
    const TopoDS_Shape s = reg.impl()->get(handle);
    out.solids = count_subshapes(s, TopAbs_SOLID);
    out.shells = count_subshapes(s, TopAbs_SHELL);
    out.faces = count_subshapes(s, TopAbs_FACE);
    out.edges = count_subshapes(s, TopAbs_EDGE);
    out.vertices = count_subshapes(s, TopAbs_VERTEX);
  OCCT_GUARD_END(out)
  return out;
}

FfiMassPropsOut mass_props(const OcctRegistry& reg, std::uint64_t handle, double eps) {
  FfiMassPropsOut out{status_ok(), 0.0, 0.0, {0.0, 0.0, 0.0}};
  OCCT_GUARD_BEGIN
    const TopoDS_Shape s = reg.impl()->get(handle);
    GProp_GProps vprops;
    GProp_GProps sprops;
    if (std::isfinite(eps) && eps > 0.0) {
      BRepGProp::VolumeProperties(s, vprops, eps, false, false);
      BRepGProp::SurfaceProperties(s, sprops, eps, false);
    } else {
      BRepGProp::VolumeProperties(s, vprops, false, false, false);
      BRepGProp::SurfaceProperties(s, sprops, false, false);
    }
    const gp_Pnt com = vprops.CentreOfMass();
    out.volume = vprops.Mass();
    out.area = sprops.Mass();
    out.center = {com.X(), com.Y(), com.Z()};
  OCCT_GUARD_END(out)
  return out;
}

FfiDistanceOut shape_distance(
  const OcctRegistry& reg,
  std::uint64_t handle_a,
  std::uint64_t handle_b
) {
  FfiDistanceOut out{status_ok(), 0.0, {0.0, 0.0, 0.0}, {0.0, 0.0, 0.0}};
  OCCT_GUARD_BEGIN
    const TopoDS_Shape a = reg.impl()->get(handle_a);
    const TopoDS_Shape b = reg.impl()->get(handle_b);
    BRepExtrema_DistShapeShape dist;
    dist.SetMultiThread(true);
    dist.LoadS1(a);
    dist.LoadS2(b);
    dist.Perform(Message_ProgressRange());
    if (!dist.IsDone() || dist.NbSolution() < 1) {
      throw InputError("BRepExtrema_DistShapeShape found no distance solution");
    }
    const gp_Pnt pa = dist.PointOnShape1(1);
    const gp_Pnt pb = dist.PointOnShape2(1);
    out.distance = dist.Value();
    out.point_a = {pa.X(), pa.Y(), pa.Z()};
    out.point_b = {pb.X(), pb.Y(), pb.Z()};
  OCCT_GUARD_END(out)
  return out;
}

FfiSweepDistanceOut sweep_located_distances(
  const OcctRegistry& reg,
  std::uint64_t stationary_a_handle,
  std::uint64_t moving_b_handle,
  rust::Slice<const double> frames_row_major_3x4
) {
  FfiSweepDistanceOut out{status_ok(), rust::Vec<double>()};
  OCCT_GUARD_BEGIN
    const TopoDS_Shape base_a = reg.impl()->get(stationary_a_handle);
    const TopoDS_Shape base_b = reg.impl()->get(moving_b_handle);
    if ((frames_row_major_3x4.size() % 12) != 0) {
      throw InputError("Sweep frame buffer length must be a multiple of 12 (row-major 3x4 matrices)");
    }
    const std::size_t frame_count = frames_row_major_3x4.size() / 12;
    if (frame_count == 0) {
      return out;
    }

    // Validate all rigid transformations upfront (AGENTS.md §2.1 #1: zero silent corruption).
    std::vector<gp_Trsf> transforms;
    transforms.reserve(frame_count);
    for (std::size_t i = 0; i < frame_count; ++i) {
      transforms.push_back(validate_and_make_rigid_trsf(frames_row_major_3x4.data() + i * 12));
    }

    std::vector<double> results(frame_count, 0.0);
    const unsigned int hw = std::max(1u, std::thread::hardware_concurrency());
    constexpr std::size_t kChunk = 16;
    const std::size_t max_workers = std::max<std::size_t>(1, (frame_count + kChunk - 1) / kChunk);
    const std::size_t num_workers = std::min<std::size_t>(static_cast<std::size_t>(hw), max_workers);

    if (num_workers == 1) {
      for (std::size_t i = 0; i < frame_count; ++i) {
        const TopoDS_Shape moved_b = base_b.Moved(TopLoc_Location(transforms[i]), /*theRaiseExc=*/false);
        BRepExtrema_DistShapeShape dist(base_a, moved_b);
        if (!dist.IsDone() || dist.NbSolution() < 1) {
          throw InputError("BRepExtrema_DistShapeShape found no distance solution during sweep");
        }
        results[i] = dist.Value();
      }
    } else {
      // Pre-create one isolated geometry copy per worker thread on the calling thread so concurrent
      // B-spline surface evaluators never share mutable OCCT curve/surface caches across threads,
      // while inside each worker thread every frame strictly uses zero-copy `Moved(TopLoc_Location)`.
      std::vector<TopoDS_Shape> thread_a;
      std::vector<TopoDS_Shape> thread_b;
      thread_a.reserve(num_workers);
      thread_b.reserve(num_workers);
      for (std::size_t w = 0; w < num_workers; ++w) {
        BRepBuilderAPI_Copy ca(base_a, /*copyGeom=*/true, /*copyMesh=*/false);
        BRepBuilderAPI_Copy cb(base_b, /*copyGeom=*/true, /*copyMesh=*/false);
        thread_a.push_back(ca.Shape());
        thread_b.push_back(cb.Shape());
      }

      std::atomic<std::size_t> next_frame{0};
      std::atomic<bool> failed{false};
      std::mutex err_mu;
      FfiStatus worker_err = status_ok();

      auto record_err = [&](std::uint8_t code, const char* cls, const std::string& msg) {
        bool expected = false;
        if (failed.compare_exchange_strong(expected, true)) {
          std::lock_guard<std::mutex> lk(err_mu);
          worker_err = status_err(code, cls, msg);
        }
      };

      std::vector<std::thread> workers;
      workers.reserve(num_workers);
      for (std::size_t w = 0; w < num_workers; ++w) {
        workers.emplace_back([&, w]() {
          const TopoDS_Shape& local_a = thread_a[w];
          const TopoDS_Shape& local_b = thread_b[w];
          while (!failed.load(std::memory_order_relaxed)) {
            const std::size_t start = next_frame.fetch_add(kChunk, std::memory_order_relaxed);
            if (start >= frame_count) break;
            const std::size_t end = std::min(frame_count, start + kChunk);
            try {
              for (std::size_t i = start; i < end; ++i) {
                const TopoDS_Shape moved_b = local_b.Moved(TopLoc_Location(transforms[i]), /*theRaiseExc=*/false);
                BRepExtrema_DistShapeShape dist(local_a, moved_b);
                if (!dist.IsDone() || dist.NbSolution() < 1) {
                  record_err(kStatusInvalidInput, "InputError", "BRepExtrema_DistShapeShape found no solution");
                  return;
                }
                results[i] = dist.Value();
              }
            } catch (const Standard_Failure& e) {
              const char* cls = e.ExceptionType() ? e.ExceptionType() : "Standard_Failure";
              const char* msg = e.what();
              record_err(kStatusOcctRefusal, cls, (msg && msg[0] != '\0') ? std::string(msg) : std::string(cls));
              return;
            } catch (const std::bad_alloc& e) {
              record_err(kStatusOutOfMemory, "std::bad_alloc", e.what());
              return;
            } catch (const std::exception& e) {
              record_err(kStatusStdException, "std::exception", e.what());
              return;
            } catch (...) {
              record_err(kStatusUnknownException, "unknown", "Unknown C++ exception in sweep worker");
              return;
            }
          }
        });
      }
      for (std::thread& t : workers) {
        t.join();
      }
      if (failed.load()) {
        out.status = worker_err;
        return out;
      }
    }

    out.distances.reserve(frame_count);
    for (double d : results) {
      out.distances.push_back(d);
    }
  OCCT_GUARD_END(out)
  return out;
}

FfiMeshOut mesh_shape(
  const OcctRegistry& reg,
  std::uint64_t handle,
  double tolerance,
  double relative,
  double angular,
  bool in_parallel
) {
  FfiMeshOut out{
    status_ok(),
    rust::Vec<float>(),
    rust::Vec<std::uint32_t>(),
    rust::Vec<std::int32_t>(),
    0,
    0,
    0.0
  };
  OCCT_GUARD_BEGIN
    const TopoDS_Shape shape = reg.impl()->get(handle);
    const double rel = (std::isfinite(relative) && relative > 0.0) ? relative : 5e-4;
    const double ang = (std::isfinite(angular) && angular > 0.0) ? angular : 0.25;

    double tol = tolerance;
    if (!(std::isfinite(tol) && tol > 0.0)) {
      Bnd_Box box;
      BRepBndLib::Add(shape, box, false);
      const gp_Pnt cmin = box.CornerMin();
      const gp_Pnt cmax = box.CornerMax();
      const double diag = std::hypot(cmax.X() - cmin.X(), cmax.Y() - cmin.Y(), cmax.Z() - cmin.Z());
      tol = std::min(1.0, std::max(0.002, diag * rel));
    }

    BRepTools::Clean(shape, true);
    BRepMesh_IncrementalMesh mesher(shape, tol, false, ang, in_parallel);
    (void)mesher;

    ShapeIndexedMap faces;
    TopExp::MapShapes(shape, TopAbs_FACE, faces);

    std::size_t total_nodes = 0;
    std::size_t total_tris = 0;
    for (int fi = 1; fi <= faces.Extent(); ++fi) {
      TopLoc_Location loc;
      const occ::handle<Poly_Triangulation> tri = BRep_Tool::Triangulation(TopoDS::Face(faces.FindKey(fi)), loc, 0);
      if (!tri.IsNull()) {
        total_nodes += static_cast<std::size_t>(tri->NbNodes());
        total_tris += static_cast<std::size_t>(tri->NbTriangles());
      }
    }

    out.positions.reserve(total_nodes * 3);
    out.indices.reserve(total_tris * 3);
    out.face_ranges.reserve(static_cast<std::size_t>(faces.Extent()) * 3);

    for (int fi = 1; fi <= faces.Extent(); ++fi) {
      const TopoDS_Face face = TopoDS::Face(faces.FindKey(fi));
      TopLoc_Location loc;
      const occ::handle<Poly_Triangulation> tri = BRep_Tool::Triangulation(face, loc, 0);
      if (tri.IsNull()) continue;

      const gp_Trsf trsf = loc.Transformation();
      const bool has_loc = !loc.IsIdentity();
      const auto base = static_cast<std::uint32_t>(out.positions.size() / 3);
      const int nb_nodes = tri->NbNodes();
      for (int n = 1; n <= nb_nodes; ++n) {
        gp_Pnt p = tri->Node(n);
        if (has_loc) p.Transform(trsf);
        out.positions.push_back(static_cast<float>(p.X()));
        out.positions.push_back(static_cast<float>(p.Y()));
        out.positions.push_back(static_cast<float>(p.Z()));
      }

      const bool reversed = (face.Orientation() == TopAbs_REVERSED);
      const auto start = static_cast<std::int32_t>(out.indices.size());
      const int nb_tris = tri->NbTriangles();
      for (int k = 1; k <= nb_tris; ++k) {
        int n1 = 0, n2 = 0, n3 = 0;
        tri->Triangle(k).Get(n1, n2, n3);
        out.indices.push_back(base + static_cast<std::uint32_t>(n1 - 1));
        out.indices.push_back(base + static_cast<std::uint32_t>((reversed ? n3 : n2) - 1));
        out.indices.push_back(base + static_cast<std::uint32_t>((reversed ? n2 : n3) - 1));
      }
      const auto count = static_cast<std::int32_t>(out.indices.size()) - start;
      out.face_ranges.push_back(start);
      out.face_ranges.push_back(count);
      out.face_ranges.push_back(fi - 1);
    }

    out.vertex_count = static_cast<std::uint32_t>(out.positions.size() / 3);
    out.triangle_count = static_cast<std::uint32_t>(out.indices.size() / 3);
    out.tolerance_used = tol;
  OCCT_GUARD_END(out)
  return out;
}

FfiBytesOut bintools_write_bytes(const OcctRegistry& reg, std::uint64_t handle) {
  FfiBytesOut out{status_ok(), rust::Vec<std::uint8_t>()};
  OCCT_GUARD_BEGIN
    const TopoDS_Shape shape = reg.impl()->get(handle);
    std::ostringstream stream(std::ios::out | std::ios::binary);
    // Same defaults as BinTools.Write(shape, file): triangles included, normals omitted, current format version.
    BinTools::Write(shape, stream);
    if (!stream) {
      throw InputError("BinTools::Write stream failed");
    }
    const std::string data = stream.str();
    if (data.empty()) {
      throw InputError("BinTools::Write produced no bytes");
    }
    out.bytes.reserve(data.size());
    for (unsigned char c : data) {
      out.bytes.push_back(c);
    }
  OCCT_GUARD_END(out)
  return out;
}

FfiShapeOut bintools_read_bytes(const OcctRegistry& reg, rust::Slice<const std::uint8_t> bytes) {
  FfiShapeOut out{status_ok(), 0};
  OCCT_GUARD_BEGIN
    if (bytes.empty()) {
      throw InputError("BinTools::Read received empty bytes");
    }
    const std::string data(reinterpret_cast<const char*>(bytes.data()), bytes.size());
    std::istringstream stream(data, std::ios::in | std::ios::binary);
    TopoDS_Shape shape;
    BinTools::Read(shape, stream);
    if (shape.IsNull()) {
      throw InputError("BinTools::Read did not produce a shape");
    }
    out.handle = reg.impl()->insert(shape);
  OCCT_GUARD_END(out)
  return out;
}

FfiTriangulationOut triangulation_counts(const OcctRegistry& reg, std::uint64_t handle) {
  FfiTriangulationOut out{status_ok(), 0, 0, 0, 0};
  OCCT_GUARD_BEGIN
    const TopoDS_Shape shape = reg.impl()->get(handle);
    ShapeIndexedMap faces;
    TopExp::MapShapes(shape, TopAbs_FACE, faces);
    out.faces = static_cast<std::uint32_t>(faces.Extent());
    for (int fi = 1; fi <= faces.Extent(); ++fi) {
      const TopoDS_Face face = TopoDS::Face(faces.FindKey(fi));
      TopLoc_Location loc;
      const occ::handle<Poly_Triangulation> tri = BRep_Tool::Triangulation(face, loc, 0);
      if (tri.IsNull()) continue;
      out.meshed_faces += 1;
      out.nodes += static_cast<std::uint32_t>(tri->NbNodes());
      out.triangles += static_cast<std::uint32_t>(tri->NbTriangles());
    }
  OCCT_GUARD_END(out)
  return out;
}

} // namespace craft::occt
