// The hand-written runtime under the generated binding (gen.cpp, ADR 1006). Plain Node-API (C).
#pragma once
#include <node_api.h>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <string>
#include <vector>
#include <cstdio>
#include <unordered_map>
#include <Standard_Failure.hxx>
#include <Standard_Transient.hxx>
#include <Standard_Type.hxx>

namespace rt {

/** What a JS object of a bound class owns: a value of its exact class (ptr), or a handle (transient classes). */
struct Holder {
  int type = -1;
  void* ptr = nullptr;
  void (*del)(void*) = nullptr;
  occ::handle<Standard_Transient> h;
  bool deleted = false;
  void release() {
    if (ptr && del) del(ptr);
    ptr = nullptr;
    h.Nullify();
    deleted = true;
  }
};

enum Kind { CTOR, STATIC, METHOD };
/** `arities`: the argument counts it takes, as "0,2". */
struct Member { int type; const char* name; Kind kind; napi_callback fn; const char* arities; };

/** A JS exception is pending; unwinds to `guard`. */
struct Pending {};

/** The member last entered, printed if the process dies of an access violation. */
inline const char*& last() { static const char* l = ""; return l; }
/** The last 16 members entered, oldest first. */
inline const char** ring() { static const char* r[16] = {}; return r; }
inline unsigned& ringAt() { static unsigned i = 0; return i; }
inline void enter(const char* m) { last() = m; ring()[ringAt()++ & 15] = m; }
inline std::vector<napi_ref>& ctors() { static std::vector<napi_ref> v; return v; }
/** Bound class name → type id, for handles: embind returns a polymorphic object as its most derived bound class. */
inline std::unordered_map<std::string, int>& typeByName() { static std::unordered_map<std::string, int> m; return m; }
inline int dynamicType(const occ::handle<Standard_Transient>& t, int declared) {
  if (t.IsNull()) return declared;
  for (occ::handle<Standard_Type> ty = t->DynamicType(); !ty.IsNull(); ty = ty->Parent()) {
    auto it = typeByName().find(ty->Name());
    if (it != typeByName().end()) return it->second;
  }
  return declared;
}
inline std::string& root() { static std::string r; return r; }
inline int& sentinelTag() { static int t = 0; return t; }

inline napi_value undefined(napi_env env) { napi_value v; napi_get_undefined(env, &v); return v; }
inline napi_value null(napi_env env) { napi_value v; napi_get_null(env, &v); return v; }
inline napi_value object(napi_env env) { napi_value v; napi_create_object(env, &v); return v; }
inline void set(napi_env env, napi_value o, const char* k, napi_value v) { napi_set_named_property(env, o, k, v); }
inline napi_value from(napi_env env, double d) { napi_value v; napi_create_double(env, d, &v); return v; }
inline napi_value from(napi_env env, int i) { napi_value v; napi_create_int32(env, i, &v); return v; }
inline napi_value from(napi_env env, unsigned i) { napi_value v; napi_create_uint32(env, i, &v); return v; }
inline napi_value from(napi_env env, size_t i) { napi_value v; napi_create_double(env, (double)i, &v); return v; }
inline napi_value from(napi_env env, bool b) { napi_value v; napi_get_boolean(env, b, &v); return v; }
inline napi_value fromStr(napi_env env, const char* s) { napi_value v; napi_create_string_utf8(env, s, NAPI_AUTO_LENGTH, &v); return v; }

/** With OCCT_BINDING_LOG=<file>, binding errors and crashes are also written there: the kernel swallows some errors, and a crash ends the process. */
inline const char* logFile() { static const char* f = std::getenv("OCCT_BINDING_LOG"); return f; }
inline void logBinding(const std::string& m) { if (!logFile()) return; if (FILE* f = std::fopen(logFile(), "a")) { std::fprintf(f, "%s\n", m.c_str()); std::fclose(f); } }
inline napi_value throwType(napi_env env, const std::string& what) {
  logBinding("expected " + what + " (in " + last() + ")");
  napi_throw_type_error(env, nullptr, ("BindingError: expected " + what + " (in " + last() + ")").c_str());
  return nullptr;
}
inline napi_value throwArity(napi_env env, const char* what, size_t n) {
  logBinding(std::string("arity ") + what + " " + std::to_string(n));
  napi_throw_type_error(env, nullptr, (std::string("BindingError: ") + what + " called with " + std::to_string(n) + " arguments").c_str());
  return nullptr;
}

inline napi_valuetype typeOf(napi_env env, napi_value v) { napi_valuetype t; napi_typeof(env, v, &t); return t; }
inline bool isNumber(napi_env env, napi_value v) { return typeOf(env, v) == napi_number; }
inline bool isInteger(napi_env env, napi_value v) {
  if (!isNumber(env, v)) return false;
  double d; napi_get_value_double(env, v, &d);
  return std::isfinite(d) && std::trunc(d) == d; // Number.isInteger
}
inline bool isBool(napi_env env, napi_value v) { return typeOf(env, v) == napi_boolean; }
inline bool isString(napi_env env, napi_value v) { return typeOf(env, v) == napi_string; }
inline double num(napi_env env, napi_value v) { double d = 0; if (napi_get_value_double(env, v, &d) != napi_ok) { throwType(env, "number"); throw Pending(); } return d; }
inline int64_t i64(napi_env env, napi_value v) { int64_t i = 0; if (napi_get_value_int64(env, v, &i) != napi_ok) { throwType(env, "number"); throw Pending(); } return i; }
inline bool boolean(napi_env env, napi_value v) { bool b = false; if (napi_get_value_bool(env, v, &b) != napi_ok) { throwType(env, "boolean"); throw Pending(); } return b; }
inline std::string str(napi_env env, napi_value v) {
  size_t n = 0;
  if (napi_get_value_string_utf8(env, v, nullptr, 0, &n) != napi_ok) { throwType(env, "string"); throw Pending(); }
  std::string s(n, '\0');
  napi_get_value_string_utf8(env, v, s.data(), n + 1, &n);
  return s;
}
/** libcascade reads and writes files in its in-memory file system; here a path that starts with "/" is under a real folder. */
inline std::string path(const std::string& s) { return (!root().empty() && !s.empty() && s[0] == '/') ? root() + s : s; }
inline bool isEnum(napi_env env, napi_value v, bool (*has)(const std::string&)) { return isString(env, v) && has(str(env, v)); }

inline napi_value ctor(napi_env env, int type) { napi_value c; napi_get_reference_value(env, ctors()[type], &c); return c; }
inline bool isInstance(napi_env env, napi_value v, int type) {
  if (typeOf(env, v) != napi_object) return false;
  bool r = false;
  napi_instanceof(env, v, ctor(env, type), &r);
  return r;
}
inline Holder* holder(napi_env env, napi_value v) {
  void* p = nullptr;
  if (typeOf(env, v) != napi_object || napi_unwrap(env, v, &p) != napi_ok || !p) { throwType(env, "an object of a bound class"); throw Pending(); }
  auto* h = static_cast<Holder*>(p);
  if (h->deleted) { napi_throw_error(env, nullptr, "BindingError: Cannot pass deleted object as a pointer of type"); throw Pending(); }
  return h;
}

/** Embind does not free on garbage collection; neither does this (the kernel deletes what it owns). */
inline void finalize(napi_env, void* data, void*) { enter("(finalize holder)"); delete static_cast<Holder*>(data); }
inline void adopt(napi_env env, napi_value self, Holder* h) {
  if (napi_wrap(env, self, h, finalize, nullptr, nullptr) != napi_ok) { delete h; napi_throw_error(env, nullptr, "wrap failed"); throw Pending(); }
}
inline void adoptValue(napi_env env, napi_value self, int type, void* ptr, void (*del)(void*)) { auto* h = new Holder(); h->type = type; h->ptr = ptr; h->del = del; adopt(env, self, h); }
inline void adoptHandle(napi_env env, napi_value self, int type, const occ::handle<Standard_Transient>& t) { auto* h = new Holder(); h->type = type; h->h = t; adopt(env, self, h); }

/** Results are made by `new Class(<sentinel>)`, so their prototype is the class's. */
inline napi_value make(napi_env env, int type, Holder* h) {
  napi_value ext, out;
  napi_create_external(env, h, nullptr, &sentinelTag(), &ext);
  napi_value args[1] = { ext };
  if (napi_new_instance(env, ctor(env, type), 1, args, &out) != napi_ok) { delete h; throw Pending(); }
  return out;
}
inline napi_value wrapValue(napi_env env, int type, void* ptr, void (*del)(void*)) { auto* h = new Holder(); h->type = type; h->ptr = ptr; h->del = del; return make(env, type, h); }
inline napi_value wrapHandle(napi_env env, int declared, const occ::handle<Standard_Transient>& t) { const int type = dynamicType(t, declared); auto* h = new Holder(); h->type = type; h->h = t; return make(env, type, h); }
inline napi_value adoptSentinel(napi_env env, napi_value self, size_t n, napi_value* a) {
  if (n != 1 || typeOf(env, a[0]) != napi_external) return nullptr;
  void* p = nullptr;
  napi_get_value_external(env, a[0], &p);
  adopt(env, self, static_cast<Holder*>(p));
  return self;
}

/** OCCT and C++ exceptions become JS errors with the text libcascade's getExceptionMessage gives ("Type: message"). */
template <class F> napi_value guard(napi_env env, F&& f) {
  try {
    return f();
  } catch (const Pending&) {
    return nullptr;
  } catch (const Standard_Failure& e) {
    std::string type = e.ExceptionType();
    const char* m = e.what();
    std::string text = (m && *m) ? type + ": " + m : type;
    napi_throw_error(env, nullptr, text.c_str());
    return nullptr;
  } catch (const std::exception& e) {
    napi_throw_error(env, nullptr, e.what());
    return nullptr;
  }
}

} // namespace rt
