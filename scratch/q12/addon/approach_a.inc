// Q12 probe, approach A: Kernel.massProps (and the methods it reaches: integralFor, sweptVolume, massPropsOf, xyz) written by hand
// in C++, called with a shape of the binding. Same OCCT calls in the same order as packages/kernel/src/kernel.ts.
#include <BRepAdaptor_Surface.hxx>
#include <BRepGProp.hxx>
#include <GProp_GProps.hxx>
#include <TopExp_Explorer.hxx>
#include <TopoDS.hxx>

namespace approach_a {

enum class Integral { Analytic, Knotted, Swept };

static Integral integralFor(const TopoDS_Shape& shape) {
  Integral kind = Integral::Analytic;
  for (TopExp_Explorer ex(shape, TopAbs_FACE, TopAbs_SHAPE); ex.More(); ex.Next()) {
    BRepAdaptor_Surface ad(TopoDS::Face(ex.Current()), true);
    switch (ad.GetType()) {
      case GeomAbs_SurfaceOfExtrusion:
      case GeomAbs_SurfaceOfRevolution: return Integral::Swept;
      case GeomAbs_BSplineSurface:
      case GeomAbs_BezierSurface:
      case GeomAbs_OffsetSurface:
      case GeomAbs_OtherSurface: kind = Integral::Knotted; break;
      default: break;
    }
  }
  return kind;
}

static double sweptVolume(const TopoDS_Shape& shape) {
  GProp_GProps p;
  BRepGProp::VolumePropertiesGK(shape, p, 1e-8, false, true, false, false, false);
  return p.Mass();
}

/** massProps(shape, eps | undefined, adaptive | undefined) → { volume, area, center, inertia } */
static napi_value massProps(napi_env env, napi_callback_info info) {
  return rt::guard(env, [&]() -> napi_value {
    size_t n = 3; napi_value a[3];
    napi_get_cb_info(env, info, &n, a, nullptr, nullptr);
    TopoDS_Shape* shape = gen::as_TopoDS_Shape(rt::holder(env, a[0]));
    if (!shape) return rt::throwType(env, "TopoDS_Shape");
    const bool hasEps = n > 1 && rt::isNumber(env, a[1]);
    const double epsIn = hasEps ? rt::num(env, a[1]) : 0;
    const bool adaptive = n > 2 && rt::isBool(env, a[2]) ? rt::boolean(env, a[2]) : true;

    const Integral kind = !hasEps && adaptive ? integralFor(*shape) : Integral::Analytic;
    const bool useEps = hasEps || kind == Integral::Knotted;
    const double eps = hasEps ? epsIn : 1e-6;
    GProp_GProps v;
    if (useEps) BRepGProp::VolumeProperties(*shape, v, eps, false, false);
    else BRepGProp::VolumeProperties(*shape, v, false, false, false);
    GProp_GProps s;
    BRepGProp::SurfaceProperties(*shape, s, false, false);
    const double swept = kind == Integral::Swept ? sweptVolume(*shape) : NAN;
    const double volume = std::isfinite(swept) ? swept : v.Mass();

    const gp_Mat m = v.MatrixOfInertia();
    const gp_Pnt c = v.CentreOfMass();
    napi_value r = rt::object(env), center, inertia;
    napi_create_array_with_length(env, 3, &center);
    napi_create_array_with_length(env, 9, &inertia);
    const double xyz[3] = { c.X(), c.Y(), c.Z() };
    for (uint32_t i = 0; i < 3; i++) napi_set_element(env, center, i, rt::from(env, xyz[i]));
    for (int row = 1; row <= 3; row++)
      for (int col = 1; col <= 3; col++) napi_set_element(env, inertia, (row - 1) * 3 + (col - 1), rt::from(env, m.Value(row, col)));
    rt::set(env, r, "volume", rt::from(env, volume));
    rt::set(env, r, "area", rt::from(env, s.Mass()));
    rt::set(env, r, "center", center);
    rt::set(env, r, "inertia", inertia);
    return r;
  });
}

} // namespace approach_a
