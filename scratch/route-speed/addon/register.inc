// Q12 probe, approach B: defines one JS class per bound OCCT class from the generated tables (included at the end of gen.cpp).
#include "approach_a.inc"
#include <BinTools.hxx>
#include <windows.h>
#include <cstdio>
#include <sstream>

namespace {

napi_value noConstructor(napi_env env, napi_callback_info info) {
  size_t n = 1; napi_value a[1]; napi_value self;
  napi_get_cb_info(env, info, &n, a, &self, nullptr);
  if (napi_value adopted = rt::adoptSentinel(env, self, n, a)) return adopted;
  napi_throw_type_error(env, nullptr, "BindingError: this class has no constructor in this binding");
  return nullptr;
}
/** libcascade's isNull()/nullify() on handle objects. */
napi_value handleIsNull(napi_env env, napi_callback_info info) {
  return rt::guard(env, [&]() -> napi_value { size_t n = 0; napi_value self; napi_get_cb_info(env, info, &n, nullptr, &self, nullptr); return rt::from(env, rt::holder(env, self)->h.IsNull()); });
}
napi_value handleNullify(napi_env env, napi_callback_info info) {
  return rt::guard(env, [&]() -> napi_value { size_t n = 0; napi_value self; napi_get_cb_info(env, info, &n, nullptr, &self, nullptr); rt::holder(env, self)->h.Nullify(); return rt::undefined(env); });
}

napi_value deleteMe(napi_env env, napi_callback_info info) {
  rt::enter("(delete)");
  napi_value self; napi_get_cb_info(env, info, nullptr, nullptr, &self, nullptr);
  void* p = nullptr;
  if (napi_unwrap(env, self, &p) != napi_ok || !p) return rt::throwType(env, "an object of a bound class");
  auto* h = static_cast<rt::Holder*>(p);
  if (h->deleted) { napi_throw_error(env, nullptr, "BindingError: Object already scheduled for deletion"); return nullptr; }
  h->release();
  return rt::undefined(env);
}
napi_value isDeleted(napi_env env, napi_callback_info info) {
  napi_value self; napi_get_cb_info(env, info, nullptr, nullptr, &self, nullptr);
  void* p = nullptr;
  napi_unwrap(env, self, &p);
  return rt::from(env, !p || static_cast<rt::Holder*>(p)->deleted);
}
napi_value setRoot(napi_env env, napi_callback_info info) {
  size_t n = 1; napi_value a[1];
  napi_get_cb_info(env, info, &n, a, nullptr, nullptr);
  rt::root() = rt::str(env, a[0]);
  return rt::undefined(env);
}

LONG WINAPI onCrash(EXCEPTION_POINTERS* e) {
  std::fprintf(stderr, "[q12] native crash 0x%08lx in %s\n", e->ExceptionRecord->ExceptionCode, rt::last());
  std::fflush(stderr);
  if (FILE* f = std::fopen("q12-crash.txt", "a")) {
    std::fprintf(f, "0x%08lx %s\n", e->ExceptionRecord->ExceptionCode, rt::last());
    for (unsigned k = 0; k < 16; k++) { const char* m = rt::ring()[(rt::ringAt() + k) & 15]; if (m) std::fprintf(f, "  %s\n", m); }
    std::fclose(f);
  }
  return EXCEPTION_CONTINUE_SEARCH;
}

/** Probe: the same 2 x 3 surface built in plain C++, to tell the binding from OCCT. */
napi_value bssSelfTest(napi_env env, napi_callback_info) {
  return rt::guard(env, [&]() -> napi_value {
    NCollection_Array2<gp_Pnt> P(1, 2, 1, 3); NCollection_Array2<double> W(1, 2, 1, 3);
    for (int i = 1; i <= 2; i++) for (int j = 1; j <= 3; j++) { P.SetValue(i, j, gp_Pnt(i, j, 0)); W.SetValue(i, j, 1.0); }
    NCollection_Array1<double> UK(1, 2), VK(1, 2); NCollection_Array1<int> UM(1, 2), VM(1, 2);
    UK.SetValue(1, 0); UK.SetValue(2, 1); VK.SetValue(1, 0); VK.SetValue(2, 1); UM.SetValue(1, 2); UM.SetValue(2, 2); VM.SetValue(1, 3); VM.SetValue(2, 3);
    occ::handle<Geom_BSplineSurface> s = new Geom_BSplineSurface(P, W, UK, VK, UM, VM, 1, 2, false, false);
    return rt::from(env, s->NbUPoles() * 10 + s->NbVPoles());
  });
}

napi_value binWrite(napi_env env, napi_callback_info info) {
  return rt::guard(env, [&]() -> napi_value { size_t n = 1; napi_value a[1]; napi_get_cb_info(env, info, &n, a, nullptr, nullptr);
    TopoDS_Shape* s = gen::as_TopoDS_Shape(rt::holder(env, a[0])); if (!s) return rt::throwType(env, "TopoDS_Shape");
    std::ostringstream o(std::ios::binary); BinTools::Write(*s, o); if (!o.good()) return rt::null(env);
    const std::string b = o.str(); napi_value out; napi_create_buffer_copy(env, b.size(), b.data(), nullptr, &out); return out; });
}
napi_value binRead(napi_env env, napi_callback_info info) {
  return rt::guard(env, [&]() -> napi_value { size_t n = 2; napi_value a[2]; napi_get_cb_info(env, info, &n, a, nullptr, nullptr);
    TopoDS_Shape* s = gen::as_TopoDS_Shape(rt::holder(env, a[0])); if (!s) return rt::throwType(env, "TopoDS_Shape");
    void* d = nullptr; size_t len = 0; if (napi_get_buffer_info(env, a[1], &d, &len) != napi_ok) return rt::throwType(env, "Buffer");
    std::istringstream i(std::string(static_cast<const char*>(d), len), std::ios::binary); BinTools::Read(*s, i); return rt::from(env, !s->IsNull()); });
}

napi_value Init(napi_env env, napi_value exports) {
  using namespace gen;
  SetUnhandledExceptionFilter(onCrash);
  rt::ctors().assign(T_COUNT, nullptr);
  for (int t = 0; t < T_COUNT; t++) if (TRANSIENT[t]) rt::typeByName()[NAMES[t]] = t;
  std::vector<napi_value> classes(T_COUNT);
  for (int t = 0; t < T_COUNT; t++) {
    napi_callback ctorFn = noConstructor;
    for (size_t i = 0; i < MEMBER_COUNT; i++) if (MEMBERS[i].type == t && MEMBERS[i].kind == rt::CTOR) ctorFn = MEMBERS[i].fn;
    napi_define_class(env, NAMES[t], NAPI_AUTO_LENGTH, ctorFn, nullptr, 0, nullptr, &classes[t]);
    napi_create_reference(env, classes[t], 1, &rt::ctors()[t]);
    napi_set_named_property(env, exports, NAMES[t], classes[t]);
    // methods as plain functions on the prototype: a class template's methods refuse receivers of other templates
    // ("Illegal invocation"), and libcascade's derived objects call their bases' methods
    napi_value proto;
    napi_get_named_property(env, classes[t], "prototype", &proto);
    auto put = [&](napi_value target, const char* name, napi_callback cb) {
      napi_value fn;
      napi_create_function(env, name, NAPI_AUTO_LENGTH, cb, nullptr, &fn);
      napi_set_named_property(env, target, name, fn);
    };
    for (size_t i = 0; i < MEMBER_COUNT; i++) {
      const auto& m = MEMBERS[i];
      if (m.type != t || m.kind == rt::CTOR) continue;
      put(m.kind == rt::STATIC ? classes[t] : proto, m.name, m.fn);
    }
    put(proto, "delete", deleteMe);
    if (TRANSIENT[t]) { put(proto, "isNull", handleIsNull); put(proto, "nullify", handleNullify); }
    put(proto, "isDeleted", isDeleted);
  }
  // the prototype chain of libcascade's classes (instanceof a base, and the base's methods)
  napi_value global, objectCtor, setProto;
  napi_get_global(env, &global);
  napi_get_named_property(env, global, "Object", &objectCtor);
  napi_get_named_property(env, objectCtor, "setPrototypeOf", &setProto);
  for (int t = 0; t < T_COUNT; t++) {
    if (BASE[t] < 0) continue;
    napi_value dp, bp, r;
    napi_get_named_property(env, classes[t], "prototype", &dp);
    napi_get_named_property(env, classes[BASE[t]], "prototype", &bp);
    napi_value args[2] = { dp, bp };
    napi_call_function(env, objectCtor, setProto, 2, args, &r);
  }
  napi_value fn;
  if (std::getenv("OCCT_PARALLEL")) BOPAlgo_Options::SetParallelMode(true);
  napi_create_function(env, "binWrite", NAPI_AUTO_LENGTH, binWrite, nullptr, &fn); napi_set_named_property(env, exports, "binWrite", fn);
  napi_create_function(env, "binRead", NAPI_AUTO_LENGTH, binRead, nullptr, &fn); napi_set_named_property(env, exports, "binRead", fn);
  napi_create_function(env, "setRoot", NAPI_AUTO_LENGTH, setRoot, nullptr, &fn);
  napi_set_named_property(env, exports, "setRoot", fn);
  napi_create_function(env, "massPropsA", NAPI_AUTO_LENGTH, approach_a::massProps, nullptr, &fn);
  napi_set_named_property(env, exports, "massPropsA", fn);
  napi_create_function(env, "bssSelfTest", NAPI_AUTO_LENGTH, bssSelfTest, nullptr, &fn);
  napi_set_named_property(env, exports, "bssSelfTest", fn);
  return exports;
}

} // namespace

NAPI_MODULE(occt_napi, Init)
