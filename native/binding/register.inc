// Defines one JS class per bound OCCT class from the generated tables (included at the end of gen.cpp).
#include <BinTools.hxx>
#include <windows.h>
#include <psapi.h>
#include <fcntl.h>
#include <io.h>
#include <thread>
#include <cstdio>
#include <iostream>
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
  std::fprintf(stderr, "[occt] native crash 0x%08lx in %s\n", e->ExceptionRecord->ExceptionCode, rt::last());
  std::fflush(stderr);
  if (FILE* f = rt::logFile() ? std::fopen(rt::logFile(), "a") : nullptr) {
    std::fprintf(f, "0x%08lx %s\n", e->ExceptionRecord->ExceptionCode, rt::last());
    for (unsigned k = 0; k < 16; k++) { const char* m = rt::ring()[(rt::ringAt() + k) & 15]; if (m) std::fprintf(f, "  %s\n", m); }
    std::fclose(f);
  }
  return EXCEPTION_CONTINUE_SEARCH;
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

/**
 * Leaves standard output to the caller alone (ADR 1001): OCCT and the C++ runtime print to file descriptor 1 of the shared C runtime, which goes to a pipe
 * that a thread drains, not NUL (some Windows versions refuse it in an AppContainer). node.exe has a C runtime of its own, whose descriptor 1 stays the
 * pipe of the host: it holds the same handle, so that handle must not be closed here.
 */
napi_value silenceStdout(napi_env env, napi_callback_info) {
  const HANDLE host = GetStdHandle(STD_OUTPUT_HANDLE);
  HANDLE read = nullptr, write = nullptr;
  if (!CreatePipe(&read, &write, nullptr, 0)) { napi_throw_error(env, nullptr, "silenceStdout: no pipe"); return nullptr; }
  std::thread([read] { char b[4096]; DWORD n; while (ReadFile(read, b, sizeof b, &n, nullptr) && n) {} }).detach();
  const int sink = _open_osfhandle(reinterpret_cast<intptr_t>(write), _O_WRONLY | _O_BINARY);
  SetHandleInformation(host, HANDLE_FLAG_PROTECT_FROM_CLOSE, HANDLE_FLAG_PROTECT_FROM_CLOSE);
  const int replaced = sink < 0 ? -1 : _dup2(sink, 1);
  SetHandleInformation(host, HANDLE_FLAG_PROTECT_FROM_CLOSE, 0);
  if (sink >= 0) _close(sink);
  if (replaced != 0 || !SetStdHandle(STD_OUTPUT_HANDLE, reinterpret_cast<HANDLE>(_get_osfhandle(1)))) { napi_throw_error(env, nullptr, "silenceStdout: cannot redirect"); return nullptr; }
  return rt::undefined(env);
}
/** What this process has committed (PrivateUsage, AGENTS.md §3.1), in bytes. */
napi_value privateBytes(napi_env env, napi_callback_info) {
  PROCESS_MEMORY_COUNTERS_EX m = {};
  if (!GetProcessMemoryInfo(GetCurrentProcess(), reinterpret_cast<PROCESS_MEMORY_COUNTERS*>(&m), sizeof m) || !m.PrivateUsage) { napi_throw_error(env, nullptr, "privateBytes: cannot read"); return nullptr; }
  return rt::from(env, static_cast<double>(m.PrivateUsage));
}
/** For the host's tests: prints as OCCT does, and ends the process by a real access violation. */
napi_value printProbe(napi_env env, napi_callback_info) {
  std::printf("printed by C\n"); std::fflush(stdout);
  std::cout << "printed by C++" << std::endl;
  return rt::undefined(env);
}
napi_value crashProbe(napi_env env, napi_callback_info) {
  volatile int* nowhere = nullptr;
  *nowhere = 1;
  return rt::undefined(env);
}

/** What this build binds, as "class|new, static or inst|name|argument counts": checked against tests/native-parity/occt-members.json. */
napi_value boundMembers(napi_env env, napi_callback_info) {
  napi_value out; napi_create_array_with_length(env, gen::MEMBER_COUNT, &out);
  for (size_t i = 0; i < gen::MEMBER_COUNT; i++) {
    const auto& m = gen::MEMBERS[i];
    const std::string s = std::string(gen::NAMES[m.type]) + "|" + (m.kind == rt::CTOR ? "new" : m.kind == rt::STATIC ? "static" : "inst") + "|" + m.name + "|" + m.arities;
    napi_set_element(env, out, (uint32_t)i, rt::fromStr(env, s.c_str()));
  }
  return out;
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
  napi_create_function(env, "boundMembers", NAPI_AUTO_LENGTH, boundMembers, nullptr, &fn);
  napi_set_named_property(env, exports, "boundMembers", fn);
  for (const auto& [name, cb] : { std::pair<const char*, napi_callback>{ "silenceStdout", silenceStdout }, { "privateBytes", privateBytes }, { "printProbe", printProbe }, { "crashProbe", crashProbe } }) {
    napi_create_function(env, name, NAPI_AUTO_LENGTH, cb, nullptr, &fn);
    napi_set_named_property(env, exports, name, fn);
  }
  return exports;
}

} // namespace

NAPI_MODULE(occt_napi, Init)
