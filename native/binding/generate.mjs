/**
 * Generates the Node-API binding of OCCT 8.0.1 (ADR 1006): the same classes and calls as libcascade 3.0.2, for the members listed in
 * tests/native-parity/occt-members.json (kept complete by scripts/occt-members.mjs and its test).
 *
 * - Types come from the OCCT headers (libcascade's api-reference.json writes every number as `number`).
 * - Same-arity overloads are told apart as libcascade's generator does (taucad/opencascade.js, src/ocjs_bindgen/codegen/dispatch.py):
 *   the argument position with the most distinct JS categories decides; primitives are tried first (enum string, boolean, integer,
 *   number, string), then classes by `instanceof`; integer and number are separated only when both occur; the last branch has no test.
 * - Anything this generator does not know how to bind stops it with a message; what it was told by hand is in OVERRIDES and counted.
 *
 * Usage: node native/binding/generate.mjs <list.json> <folder for gen.cpp and gen-meta.json>; build.mjs runs it.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '../..');
const INC = join(root, 'native/.deps/occt-8.0.1/include/opencascade');
const usageFile = JSON.parse(readFileSync(process.argv[2], 'utf8'));
// a recording (key → count), or the kept list (tests/native-parity/occt-members.json)
const usage = usageFile.members ? Object.fromEntries(usageFile.members.map((k) => [k, 1])) : usageFile;
const ref = JSON.parse(readFileSync(join(root, 'node_modules/libcascade/dist/api-reference.json'), 'utf8'));

// ---------------------------------------------------------------- libcascade's class list
const REF = new Map();
for (const m of ref.modules) for (const t of m.toolkits) for (const p of t.packages) for (const c of p.classes) REF.set(c.name, c);
for (const n of OVERRIDES_NS()) REF.set(n, { name: n, kind: 'class', extends: [], ancestors: [], namespace: true });
function OVERRIDES_NS() { return ['TopoDS']; }
const isEnum = (n) => REF.get(n)?.kind === 'enum';
const enumValues = (n) => REF.get(n).properties.map((p) => p.name);
const ancestors = (n) => REF.get(n)?.ancestors ?? [];
// template instances have no ancestors in libcascade's reference: their header says (NCollection_HArray1 : ..., public Standard_Transient)
const isTransient = (n) => n === 'Standard_Transient' || ancestors(n).includes('Standard_Transient')
  || (templateLike(n) && !!templateOf(n) && new RegExp(`class\\s+${templateOf(n).name}\\s*:[^{]*\\bpublic\\s+Standard_Transient\\b`).test(header(templateOf(n).file) ?? ''));

/** What could not be derived and was written by hand; the count is part of the probe's result. */
const OVERRIDES = {
  // namespaces libcascade binds as classes of static functions (not in api-reference.json)
  namespaces: ['TopoDS'],
  // nested structs returned by value: libcascade returns them as plain objects of their fields
  structs: {
    'Geom_Surface::ResD1': [['Point', 'gp_Pnt'], ['D1U', 'gp_Vec'], ['D1V', 'gp_Vec']],
    'Geom_Curve::ResD1': [['Point', 'gp_Pnt'], ['D1', 'gp_Vec']],
  },
};
const hand = new Set(); // which overrides were used
const PRIMS = new Set(['double', 'int', 'bool', 'float', 'char', 'unsigned', 'Standard_Real', 'Standard_Integer', 'Standard_Boolean', 'Standard_Character', 'Standard_ExtCharacter', 'size_t']);
const templCache = new Map();

// ---------------------------------------------------------------- what the test reached
const want = new Map(); // key `${cls}|${kind}|${name}|${argc}` → { cls, kind, name, argc }
const enumsUsed = new Set();
for (const k of Object.keys(usage)) {
  let m;
  if ((m = k.match(/^oc\.(\w+)$/))) { if (isEnum(m[1])) enumsUsed.add(m[1]); continue; }
  if ((m = k.match(/^new (\w+)\((.*)\)$/))) add(m[1], 'ctor', m[1], m[2]);
  else if ((m = k.match(/^(\w+)::(\w+)\((.*)\)$/))) add(m[1], 'static', m[2], m[3]);
  else if ((m = k.match(/^(\w+)\.(\w+)\((.*)\)$/))) add(m[1], 'inst', m[2], m[3]);
  else if ((m = k.match(/^(\w+)#(\w+)$/))) add(m[1], 'prop', m[2], '');
  else throw new Error(`usage key not understood: ${k}`);
}
function add(cls, kind, name, sig) {
  const argc = sig === '' ? 0 : sig.split(',').length;
  want.set(`${cls}|${kind}|${name}|${argc}`, { cls, kind, name, argc });
}

// ---------------------------------------------------------------- header parsing
const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' ')).replace(/\/\/[^\n]*/g, (c) => ' '.repeat(c.length));
const headerCache = new Map();
function header(file) {
  if (!headerCache.has(file)) headerCache.set(file, existsSync(join(INC, file)) ? stripComments(readFileSync(join(INC, file), 'utf8')) : null);
  return headerCache.get(file);
}
function splitTop(s) {
  const out = [];
  let depth = 0, cur = '';
  for (const ch of s) {
    if ('<(['.includes(ch)) depth++;
    if ('>)]'.includes(ch)) depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out.map((x) => x.trim()).filter(Boolean);
}
/** Declarations of `name` (a constructor when name is the class) in the class's header, public only, in declaration order. */
function declarations(cls, name) {
  const t = templateLike(cls) ? templateOf(cls) : null;
  let src = header(t ? t.file : `${cls}.hxx`);
  if (!src) return [];
  if (t) for (const [a, b] of Object.entries(t.subst)) src = src.replace(new RegExp(`\\b${a}\\b`, 'g'), b);
  const classStart = src.search(new RegExp(`\\b(class|struct)\\s+(Standard_EXPORT\\s+)?${t ? '\\w+' : cls}\\b[^;]*?\\{`));
  const access = [...src.matchAll(/\b(public|protected|private)\s*:/g)].map((a) => [a.index, a[1]]);
  const out = [];
  const re = new RegExp(`(?<![\\w:~.>])${name}\\s*\\(`, 'g');
  for (const m of src.matchAll(re)) {
    const open = m.index + m[0].length - 1;
    let depth = 0, close = open;
    for (; close < src.length; close++) { if (src[close] === '(') depth++; if (src[close] === ')' && --depth === 0) break; }
    const after = src.slice(close + 1, close + 60).trim();
    if (!/^(const\b|noexcept|override|final|;|\{|=|:|Standard_OVERRIDE|$)/.test(after)) continue;
    let b = m.index - 1;
    while (b >= 0 && !';{}'.includes(src[b])) b--;
    let prefix = src.slice(b + 1, m.index).replace(/\b(public|protected|private)\s*:/g, '').trim();
    if (/\breturn\b|=|\(|\.|->|\boperator\b/.test(prefix)) continue;
    if (classStart >= 0 && m.index > classStart) {
      const last = access.filter(([i]) => i < m.index && i > classStart).pop();
      if (last && last[1] !== 'public') continue;
    }
    // a method needs a return type: `Append(anItem);` with nothing before it is a call inside a body
    if (!prefix && name !== cls && name !== templateCtorName(cls)) continue;
    const isStatic = /\bstatic\b/.test(prefix);
    prefix = prefix.replace(/\[\[[^\]]*\]\]|\b(Standard_EXPORT|static|virtual|inline|constexpr|explicit|friend|DEFINE_STANDARD_ALLOC)\b/g, ' ').replace(/\s+/g, ' ').trim();
    const params = splitTop(src.slice(open + 1, close)).filter((p) => p !== 'void').map(param);
    // inside a template, its own name without arguments is the instance (the injected class name), and its member aliases
    // (using value_type = TheItemType;) stand for what they alias
    if (t) for (const p of params) {
      p.type = p.type.replace(new RegExp(`\\b${templateCtorName(cls)}\\b(?!\\s*<)`), cls);
      for (let k = 0; k < 4; k++) for (const [n, v] of aliases(src)) p.type = p.type.replace(new RegExp(`\\b${n}\\b`), v);
    }
    // member aliases in the return type too (const SequenceType& Sequence() in NCollection_HSequence)
    let ret = prefix;
    if (t) for (let k = 0; k < 4; k++) for (const [n, v] of aliases(src)) ret = ret.replace(new RegExp(`\\b${n}\\b`), v);
    out.push({ ret, isStatic, params, isConst: /^const\b/.test(after), text: `${prefix} ${name}(${src.slice(open + 1, close).replace(/\s+/g, ' ')})` });
  }
  return out;
}
const aliasCache = new Map();
function aliases(src) {
  if (!aliasCache.has(src)) {
    const out = [];
    for (const m of src.matchAll(/\busing\s+(\w+)\s*=\s*([^;]+);/g)) if (!/[<(]/.test(m[2]) || /^\w+$/.test(m[2].trim())) out.push([m[1], m[2].trim()]);
    for (const m of src.matchAll(/\btypedef\s+([\w:\s<>,]+?)\s+(\w+)\s*;/g)) out.push([m[2], m[1].trim()]);
    aliasCache.set(src, out);
  }
  return aliasCache.get(src);
}
function param(p) {
  let def = null;
  let depth = 0;
  for (let i = 0; i < p.length; i++) {
    if ('<(['.includes(p[i])) depth++;
    if ('>)]'.includes(p[i])) depth--;
    if (p[i] === '=' && depth === 0) { def = p.slice(i + 1).trim(); p = p.slice(0, i).trim(); break; }
  }
  const m = p.match(/^(.*?[\s&*>])(\w+)$/);
  const type = (m ? m[1] : p).trim();
  return { type, name: m ? m[2] : null, hasDefault: def !== null };
}

// ---------------------------------------------------------------- types
const NUM_F = /^(const )?(double|float|Standard_Real)$|^const (double|float|Standard_Real)&$/;
const NUM_I = /^(const )?(int|Standard_Integer|size_t|Standard_Size|unsigned|long|int64_t|uint64_t|unsigned char|Standard_Byte|short)$|^const (int|Standard_Integer|size_t)&$/;
const BOOL = /^(const )?(bool|Standard_Boolean)$|^const bool&$/;
/** `typedef unsigned int Poly_MeshPurpose;` and the like: the primitive behind a name libcascade does not list as a class. */
function primitiveTypedef(name) {
  const src = header(`${name}.hxx`);
  if (!src) return null;
  const m = src.match(new RegExp(`typedef\\s+([\\w\\s]+?)\\s+${name}\\s*;`)) ?? src.match(new RegExp(`using\\s+${name}\\s*=\\s*([\\w\\s]+?)\\s*;`));
  return m ? m[1].trim().replace(/^unsigned int$|^unsigned$/, 'unsigned') : null;
}
function classify(typeRaw) {
  const t0 = typeRaw.replace(/\s+/g, ' ').replace(/\s*([&*<>,])\s*/g, '$1').trim();
  const bare = t0.replace(/^const /, '').replace(/&$/, '');
  if (/^\w+$/.test(bare) && !REF.has(bare)) { const p = primitiveTypedef(bare); if (p) return classifyCore(t0.replace(bare, p), bare); }
  return classifyCore(t0);
}
function classifyCore(typeRaw, typedefName) {
  const t = typeRaw.replace(/\s+/g, ' ').replace(/\s*([&*<>,])\s*/g, '$1').trim();
  if (NUM_F.test(t)) return { cat: 'float', cpp: 'double' };
  if (NUM_I.test(t)) return { cat: 'int', cpp: typedefName ?? t.replace(/^const /, '').replace(/&$/, '') };
  if (BOOL.test(t)) return { cat: 'bool', cpp: 'bool' };
  if (/^(const )?(char\*|Standard_CString)( ?const)?$/.test(t)) return { cat: 'string', cpp: 'cstr' };
  if (/^(const )?TCollection_AsciiString&?$/.test(t)) return { cat: 'string', cpp: 'ascii' };
  // libcascade takes a char as a one-character string (the kernel passes '\0')
  if (/^(const )?(char|Standard_Character)$/.test(t)) return { cat: 'string', cpp: 'char' };
  // a handle to a template instance: occ::handle<NCollection_HArray1<gp_Pnt>> is libcascade's NCollection_HArray1_gp_Pnt
  const ht = t.match(/^(const )?(?:occ::handle|opencascade::handle|Handle)<(NCollection_\w+)<(.*)>>(&?)$/);
  if (ht) {
    const js = `${ht[2]}_${ht[3].split(',').map((x) => x.trim()).join('_')}`;
    if (REF.has(js)) return !ht[1] && ht[4] === '&' ? { cat: 'hout', cls: js } : { cat: 'obj', cls: js, handle: true };
  }
  let m = t.match(/^(const )?(occ::handle|opencascade::handle|Handle)<(\w+)>&?$/) ?? t.match(/^(const )?Handle\((\w+)\)&?$/);
  if (m && !m[1] && t.endsWith('&') && REF.has(m[3] ?? m[2])) return { cat: 'hout', cls: m[3] ?? m[2] };
  if (m) return { cat: 'obj', cls: m[3] ?? m[2], handle: true };
  m = t.match(/^(const )?(\w+)(&?)$/);
  if (m && isEnum(m[2])) return { cat: 'enum', cls: m[2] };
  if (m && /^(int|double|bool)$/.test(m[2]) && m[3] === '&' && !m[1]) return { cat: 'out', prim: m[2] };
  if (m && REF.has(m[2])) return { cat: 'obj', cls: m[2], handle: false, mutable: m[3] === '&' && !m[1] };
  m = t.match(/^(const )?(NCollection_\w+)<(.*)>(&?)$/);
  if (m) {
    const js = `${m[2]}_${m[3].split(',').map((x) => x.trim().replace(/^(?:occ::handle|opencascade::handle|Handle)<(\w+)>$/, 'handle_$1')).join('_')}`;
    if (REF.has(js)) return { cat: 'obj', cls: js, handle: false, mutable: m[4] === '&' && !m[1] };
  }
  return { cat: 'unknown', raw: t };
}
const cppOf = (cls) => {
  if (templateLike(cls)) { const t = templateOf(cls); if (!t) throw new Error(`template instance not understood: ${cls}`); return t.cpp; }
  return cls;
};

function apiOverloads(w) {
  const key = w.kind === 'ctor' ? 'constructors' : w.kind === 'static' ? 'staticMethods' : 'instanceMethods';
  const chain = w.kind === 'ctor' ? [w.cls] : [w.cls, ...ancestors(w.cls)];
  for (const c of chain) {
    const e = REF.get(c);
    if (e?.namespace) return declarations(c, w.name).map((d) => ({ signature: `(${d.params.map((p) => p.name).join(', ')}) (namespace, from the header)`, parameters: d.params.map((p) => ({ name: p.name, type: jsTypeOf(p), optional: false })) }));
    const xs = (e?.[key] ?? []).filter((x) => w.kind === 'ctor' || x.name === w.name);
    if (xs.length) return xs;
  }
  return [];
}
/** The libcascade type a C++ parameter shows as (for namespace functions, which libcascade's reference leaves out). */
function jsTypeOf(p) { const k = classify(p.type); return k.cat === 'obj' ? k.cls : k.cat === 'enum' ? k.cls : k.cat === 'bool' ? 'boolean' : k.cat === 'string' ? 'string' : k.cat === 'int' || k.cat === 'float' ? 'number' : k.cat === 'out' ? (k.prim === 'bool' ? 'boolean' : 'number') : 'unknown'; }
/** Whether a C++ parameter can take what libcascade's signature shows for it. */
function compat(apiType, p) {
  const k = classify(p.type);
  if (apiType === 'number') return k.cat === 'int' || k.cat === 'float' || (k.cat === 'out' && k.prim !== 'bool');
  if (apiType === 'boolean') return k.cat === 'bool' || (k.cat === 'out' && k.prim === 'bool');
  if (apiType === 'string') return k.cat === 'string';
  if (apiType === 'unknown') return k.cat === 'obj' || k.cat === 'unknown';
  if (k.cat === 'obj' || k.cat === 'enum') return k.cls === apiType;
  if (k.cat === 'unknown') return String(k.raw).replace(/^const\s+/, '').replace(/[&*\s]/g, '').replace(/::/g, '_') === apiType;
  return false;
}
function apiOverload(w, names) {
  const key = w.kind === 'ctor' ? 'constructors' : w.kind === 'static' ? 'staticMethods' : 'instanceMethods';
  for (const c of [w.cls, ...ancestors(w.cls)]) {
    const e = REF.get(c);
    for (const x of e?.[key] ?? []) {
      if (w.kind !== 'ctor' && x.name !== w.name) continue;
      const ps = x.parameters ?? [];
      if (ps.length === names.length && ps.every((p, i) => p.name === names[i])) return x;
    }
  }
  return null;
}
// ---------------------------------------------------------------- resolve every wanted member to its candidate overloads
const bound = new Set();
const bind = (c) => { if (!REF.has(c)) throw new Error(`no libcascade class ${c}`); for (const a of [c, ...ancestors(c)]) if (REF.has(a) && REF.get(a).kind === 'class') bound.add(a); };
const groups = []; // { cls, kind, name, argc, cands: [{ params, ret, isStatic }] }
const problems = [];
const runtimeProvided = new Set(['isNull', 'nullify']); // libcascade adds these to every handle class; register.inc provides them
for (const w of want.values()) {
  bind(w.cls);
  if (w.kind === 'inst' && runtimeProvided.has(w.name)) { hand.add(`runtime:${w.name}`); continue; }
  if (w.kind === 'prop') { problems.push(`property ${w.cls}#${w.name}`); continue; }
  const ns = REF.get(w.cls).namespace;
  let decls = declarations(w.cls, w.kind === 'ctor' ? (templateLike(w.cls) ? templateCtorName(w.cls) : w.cls) : w.name)
    .filter((d) => (w.kind === 'static') === (d.isStatic || !!ns) || w.kind === 'ctor');
  // members libcascade binds on a class but that are declared on an ancestor
  for (const a of headerAncestors(w.cls)) if (!decls.length && w.kind !== 'ctor') decls = declarations(a, w.name).filter((d) => (w.kind === 'static') === d.isStatic);
  // the implicit default constructor
  if (!decls.length && w.kind === 'ctor' && w.argc === 0) decls = [{ ret: '', isStatic: false, params: [], text: `${w.cls}() (implicit)` }];
  // libcascade's argument rules (taucad/opencascade.js codegen/rbv.py emit_output_param_binding, codegen/bindings.py):
  // - a primitive out-parameter (double&, int&, bool&, enum&) stays an argument; a trailing run of them may be left out
  //   only when the arity is unambiguous: the method is not virtual and no sibling of the same name and static-ness has
  //   the same number of parameters;
  // - with out-parameters present, C++ defaults are not expanded (the "legacy" strategy): every other argument is passed;
  // - otherwise trailing C++ defaults (not raw pointers) may be left out.
  // handle out-parameters (occ::handle<T>&) are stripped from the call and returned (rbv.py shouldStripParam)
  const isOut = (p) => classify(p.type).cat === 'out';
  const isHout = (p) => classify(p.type).cat === 'hout';
  const pick = (decls, via) => {
  const usable = decls.filter((d) => !d.params.some((p) => /&&|initializer_list|char16_t/.test(p.type)) && !/^\s*template\b/.test(d.text));
  const kept = (d) => d.params.filter((p) => !isHout(p));
  for (const d of usable) {
    const ks = kept(d), n = ks.length;
    let min = n;
    if (d.params.some((p) => isOut(p) || isHout(p))) {
      const unambiguous = !/\bvirtual\b/.test(d.text) && !usable.some((o) => o !== d && o.isStatic === d.isStatic && kept(o).length === n);
      if (unambiguous) while (min > 0 && isOut(ks[min - 1])) min--;
    } else {
      while (min > 0 && ks[min - 1].hasDefault && !/\*\s*$/.test(ks[min - 1].type)) min--;
    }
    if (w.argc < min || w.argc > n) continue;
    cands.push({ ...d, via, ins: ks.slice(0, w.argc), outs: d.params.filter((p) => isOut(p) || isHout(p)) });
  }
  };
  const cands = [];
  pick(decls);
  // libcascade also offers a base class's overload of the same name with another argument count, which C++ hides: called by its qualified name
  if (w.kind === 'inst') for (const a of headerAncestors(w.cls)) { if (cands.length) break; pick(declarations(a, w.name).filter((d) => !d.isStatic), a); }
  if (!cands.length) { problems.push(`no declaration: ${w.kind} ${w.cls}.${w.name}/${w.argc} (found ${decls.length}: ${decls.map((d) => d.text).join(' | ')})`); continue; }
  // where a char and a const char* overload both take a string, the string one comes first (it is the one a call means)
  const hasChar = (c) => c.ins.some((p) => classify(p.type).cpp === 'char');
  cands.sort((x, y) => Number(hasChar(x)) - Number(hasChar(y)));
  groups.push({ ...w, cands });
}
/** Base classes from the headers (libcascade's ancestors leave out second bases, e.g. BOPAlgo_Options of BRepAlgoAPI_Algo). */
function headerAncestors(cls, seen = new Set()) {
  const src = header(`${cls}.hxx`);
  if (!src) return [];
  const m = src.match(new RegExp(`\\b(?:class|struct)\\s+(?:Standard_EXPORT\\s+)?${cls}\\s*(?:final\\s*)?:([^{]*)\\{`));
  if (!m) return [];
  const out = [];
  for (const b of m[1].split(',')) {
    const n = b.replace(/\b(public|protected|private|virtual)\b/g, '').trim().replace(/<.*$/, '');
    if (!n || seen.has(n)) continue;
    seen.add(n);
    out.push(n, ...headerAncestors(n, seen));
  }
  return out;
}
/**
 * libcascade names a template instance by joining the template and its arguments with "_" (NCollection_List_TopoDS_Shape,
 * NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher). Split it back: the longest template header that prefixes the
 * name, then the rest as known type names; the template's parameter names come from its header.
 */
function templateOf(js) {
  if (templCache.has(js)) return templCache.get(js);
  let found = null;
  // an alias header: using BRepLProp_SLProps = GeomLProp_SLPropsBase<BRepAdaptor_Surface>;
  const own = header(`${js}.hxx`);
  const al = own?.match(new RegExp(`using\\s+${js}\\s*=\\s*(\\w+)\\s*<([^;]*)>\\s*;`));
  if (al) {
    // the template lives in its own header or in one the alias header includes
    const files = [`${al[1]}.hxx`, ...[...own.matchAll(/#include\s*<(\w+\.hxx)>/g)].map((x) => x[1])];
    const tre = new RegExp(`template\\s*<([^;{]*?)>\\s*class\\s+(?:Standard_EXPORT\\s+)?${al[1]}\\b`);
    const file = files.find((f) => tre.test(header(f) ?? ''));
    const m = file ? header(file).match(tre) : null;
    if (m) {
      const params = splitTop(m[1]).map((p) => { const q = p.split('=')[0].trim().split(/\s+/); return q[q.length - 1]; });
      const args = splitTop(al[2]).map((x) => x.trim());
      found = { name: al[1], file, subst: Object.fromEntries(args.map((a, i) => [params[i], a])), cpp: js, alias: true };
    }
    templCache.set(js, found);
    return found;
  }
  const parts = js.split('_');
  for (let k = parts.length - 1; k >= 2 && !found; k--) {
    const name = parts.slice(0, k).join('_');
    const src = header(`${name}.hxx`);
    if (!src) continue;
    const m = src.match(new RegExp(`template\\s*<([^;{]*?)>\\s*class\\s+(?:Standard_EXPORT\\s+)?${name}\\b`));
    if (!m) continue;
    const params = splitTop(m[1]).map((p) => { const q = p.split('=')[0].trim().split(/\s+/); return { name: q[q.length - 1], optional: p.includes('=') }; });
    const args = splitArgs(parts.slice(k), params.filter((p) => !p.optional).length, params.length);
    if (args) found = { name, file: `${name}.hxx`, subst: Object.fromEntries(args.map((a, i) => [params[i].name, a])), cpp: `${name}<${args.join(', ')}>` };
  }
  templCache.set(js, found);
  return found;
}
function splitArgs(parts, min, max) {
  // fewest-surprise split: each argument is a known class, enum, primitive or itself a template instance
  const known = (t) => PRIMS.has(t) || (REF.has(t) && !templateLike(t)) || (templateLike(t) && templateOf(t)) || (/^handle_\w+$/.test(t) && REF.has(t.slice(7)));
  const cppArg = (t) => (/^handle_/.test(t) && !REF.has(t) ? `occ::handle<${t.slice(7)}>` : templateLike(t) ? templateOf(t).cpp : t);
  const go = (i, acc) => {
    if (i === parts.length) return acc.length >= min && acc.length <= max ? acc : null;
    if (acc.length >= max) return null;
    for (let j = parts.length; j > i; j--) {
      const t = parts.slice(i, j).join('_');
      if (known(t)) { const r = go(j, [...acc, cppArg(t)]); if (r) return r; }
    }
    return null;
  };
  return go(0, []);
}
function templateLike(t) {
  if (/^NCollection_/.test(t) && !header(`${t}.hxx`)) return true;
  return new RegExp(`using\\s+${t}\\s*=\\s*\\w+\\s*<`).test(header(`${t}.hxx`) ?? '');
}
function templateCtorName(js) { return templateOf(js)?.name; }

// classes reached through parameters and results
const returned = new Set();
for (const g of groups) for (const c of g.cands) {
  for (const p of c.params) {
    const k = classify(p.type);
    if (k.cat === 'enum') enumsUsed.add(k.cls);
    if (k.cat === 'hout') { bind(k.cls); returned.add(k.cls); }
    // every class an overload takes is bound (without members), so that each branch of libcascade's dispatch exists here too
    if (k.cat === 'obj' && REF.get(k.cls)?.kind === 'class' && (header(`${k.cls}.hxx`) || (templateLike(k.cls) && templateOf(k.cls)))) bind(k.cls);
  }
  const r = retKind(c.ret, g);
  if (r.cls) { bind(r.cls); returned.add(r.cls); }
  for (const [, t] of r.fields ?? []) { bind(t); returned.add(t); }
  if (r.cat === 'enum') enumsUsed.add(r.cls);
}
function retKind(ret, g) {
  if (g.kind === 'ctor') return { cat: 'ctor' };
  const t = ret.replace(/\s+/g, ' ').trim();
  if (t === 'void') return { cat: 'void' };
  const nested = t.match(/^(?:const )?(\w+)::(\w+)&?$/);
  if (nested) {
    // a nested struct returned by value: libcascade returns a plain object of its fields; the fields come from the header
    const src = header(`${nested[1]}.hxx`);
    const m = src?.match(new RegExp(`struct\\s+${nested[2]}\\s*\\{([^}]*)\\}`));
    if (m) return { cat: 'struct', fields: m[1].split(';').map((f) => f.trim().split(/\s+/)).filter((f) => f.length === 2).map(([ty, n]) => [n, ty]) };
    if (OVERRIDES.structs[t]) { hand.add(`struct:${t}`); return { cat: 'struct', fields: OVERRIDES.structs[t] }; }
  }
  const k = classify(t);
  // a char comes back as its code, though it goes in as a one-character string (measured on libcascade 3.0.2)
  if (k.cat === 'string' && k.cpp === 'char') return { cat: 'int' };
  // a primitive returned by non-const reference (int& FixWireMode()): libcascade returns its value
  if (k.cat === 'out') return { cat: k.prim === 'double' ? 'float' : k.prim === 'bool' ? 'bool' : 'int' };
  return k;
}
if (problems.length) { console.error(problems.join('\n')); process.exit(1); }

// ---------------------------------------------------------------- the dispatch tree (dispatch.py)
const PRIM_ORDER = ['enum', 'bool', 'int', 'float', 'number', 'string'];
function catKey(p, merged) {
  const k0 = classify(p.type);
  const k = k0.cat === 'out' ? { cat: outCat(k0.prim) } : k0;
  if (k.cat === 'obj') return `obj:${k.cls}`;
  if (k.cat === 'unknown') return `obj:?${k.raw}`;
  if ((k.cat === 'int' || k.cat === 'float') && merged) return 'number';
  return k.cat;
}
function tree(cands, positions) {
  if (cands.length === 1) return { leaf: cands[0] };
  let best = -1, bestCount = 1;
  for (const i of positions) {
    const kinds = new Set(cands.map((c) => rawCat(c.ins[i])));
    const n = splitCats(kinds).size;
    if (n > bestCount) { best = i; bestCount = n; }
  }
  if (best < 0) return { leaf: cands[0], ambiguous: cands.length };
  const raw = new Set(cands.map((c) => rawCat(c.ins[best])));
  const merged = !(raw.has('int') && raw.has('float'));
  const by = new Map();
  for (const c of cands) { const k = catKey(c.ins[best], merged); if (!by.has(k)) by.set(k, []); by.get(k).push(c); }
  const order = [...by.keys()].sort((a, b) => rank(a) - rank(b));
  const rest = positions.filter((i) => i !== best);
  return { pos: best, branches: order.map((k) => ({ key: k, sub: tree(by.get(k), rest) })) };
}
function rawCat(p) { const k = classify(p.type); return k.cat === 'obj' ? `obj:${k.cls}` : k.cat === 'unknown' ? `obj:?${k.raw}` : k.cat === 'out' ? outCat(k.prim) : k.cat; }
function outCat(prim) { return prim === 'double' ? 'float' : prim === 'int' ? 'int' : 'bool'; }
function splitCats(kinds) { const s = new Set(kinds); if (!(s.has('int') && s.has('float'))) { if (s.delete('int') | s.delete('float')) s.add('number'); } return s; }
function rank(k) { const i = PRIM_ORDER.indexOf(k); return i >= 0 ? i : 100; }

// ---------------------------------------------------------------- C++
const id = new Map([...bound].sort().map((c, i) => [c, i]));
const cname = (s) => s.replace(/\W/g, '_');
let out = [];
const emit = (s) => out.push(s);
const headersNeeded = new Set(['Standard_Failure.hxx', 'Standard_Transient.hxx']);
for (const c of bound) if (existsSync(join(INC, `${c}.hxx`))) headersNeeded.add(`${c}.hxx`);
for (const c of bound) if (templateLike(c) && templateOf(c)) headersNeeded.add(templateOf(c).file);
headersNeeded.add('TopTools_ShapeMapHasher.hxx');
for (const e of enumsUsed) if (existsSync(join(INC, `${e}.hxx`))) headersNeeded.add(`${e}.hxx`);

emit(`// generated by native/binding/generate.mjs — do not edit\n#include "runtime.h"`);
for (const h of [...headersNeeded].sort()) emit(`#include <${h}>`);
emit(`\nnamespace gen {`);
emit(`enum : int { ${[...id].map(([c, i]) => `T_${cname(c)} = ${i}`).join(', ')}, T_COUNT = ${id.size} };`);
emit(`static const char* NAMES[] = { ${[...id.keys()].map((c) => `"${c}"`).join(', ')} };`);
emit(`static const int BASE[] = { ${[...id.keys()].map((c) => { const b = REF.get(c).extends?.[0]; return b && id.has(b) ? `T_${cname(b)}` : -1; }).join(', ')} };`);
emit(`static const bool TRANSIENT[] = { ${[...id.keys()].map((c) => (isTransient(c) ? 'true' : 'false')).join(', ')} };`);

// enums
for (const e of [...enumsUsed].sort()) {
  const vals = enumValues(e);
  emit(`static bool enum_${e}(const std::string& s, ${e}& v) { ${vals.map((n) => `if (s == "${n}") { v = ${n}; return true; }`).join(' ')} return false; }`);
  emit(`static const char* enumName_${e}(${e} v) { switch (v) { ${vals.map((n) => `case ${n}: return "${n}";`).join(' ')} default: return "?"; } }`);
}

// value casts: a pointer of the stored (most derived) type to a base
for (const c of bound) {
  if (isTransient(c) || REF.get(c).namespace) continue;
  const derived = [...bound].filter((d) => !isTransient(d) && (d === c || ancestors(d).includes(c)));
  emit(`static ${cppOf(c)}* as_${cname(c)}(rt::Holder* h) { switch (h->type) { ${derived.map((d) => `case T_${cname(d)}: return static_cast<${cppOf(c)}*>(static_cast<${cppOf(d)}*>(h->ptr));`).join(' ')} default: return nullptr; } }`);
}
// wrapping results (only classes some bound member returns: many builders cannot be copied)
for (const c of returned) {
  if (REF.get(c).kind !== 'class' || REF.get(c).namespace) continue;
  if (isTransient(c)) emit(`static napi_value wrap_${cname(c)}(napi_env env, const occ::handle<${cppOf(c)}>& v) { if (v.IsNull()) return rt::null(env); return rt::wrapHandle(env, T_${cname(c)}, v); }`);
  else emit(`static napi_value wrap_${cname(c)}(napi_env env, const ${cppOf(c)}& v) { return rt::wrapValue(env, T_${cname(c)}, new ${cppOf(c)}(v), [](void* p) { delete static_cast<${cppOf(c)}*>(p); }); }`);
}

// argument tests and conversions
function test(key, i) {
  if (key === 'enum') return `rt::isString(env, a[${i}])`; // refined below
  if (key === 'bool') return `rt::isBool(env, a[${i}])`;
  if (key === 'int') return `rt::isInteger(env, a[${i}])`;
  if (key === 'float' || key === 'number') return `rt::isNumber(env, a[${i}])`;
  if (key === 'string') return `rt::isString(env, a[${i}])`;
  const cls = key.slice(4);
  return !cls.startsWith('?') && id.has(cls) ? `rt::isInstance(env, a[${i}], T_${cname(cls)})` : 'false';
}
function testFor(branch, i, cands) {
  if (branch.key === 'enum') { const e = classify(cands[0].ins[i].type).cls; return `rt::isEnum(env, a[${i}], [](const std::string& s) { ${e} v; return enum_${e}(s, v); })`; }
  return test(branch.key, i);
}
function conv(p, i, pre) {
  const k = classify(p.type);
  const v = `v${i}`;
  switch (k.cat) {
    case 'float': pre.push(`double ${v} = rt::num(env, a[${i}]);`); return v;
    case 'int': pre.push(`${k.cpp} ${v} = (${k.cpp})rt::i64(env, a[${i}]);`); return v;
    case 'bool': pre.push(`bool ${v} = rt::boolean(env, a[${i}]);`); return v;
    case 'string': pre.push(`std::string ${v} = rt::path(rt::str(env, a[${i}]));`); return k.cpp === 'ascii' ? `TCollection_AsciiString(${v}.c_str())` : k.cpp === 'char' ? `(${v}.empty() ? '\\0' : ${v}[0])` : `${v}.c_str()`;
    case 'enum': pre.push(`${k.cls} ${v}; if (!enum_${k.cls}(rt::str(env, a[${i}]), ${v})) return rt::throwType(env, "${k.cls}");`); return v;
    case 'obj': {
      if (!id.has(k.cls)) throw new Unbound(k.cls);
      const h = `rt::holder(env, a[${i}])`;
      if (isTransient(k.cls)) {
        pre.push(`occ::handle<${cppOf(k.cls)}> ${v} = occ::handle<${cppOf(k.cls)}>::DownCast(${h}->h); if (${v}.IsNull()) return rt::throwType(env, "${k.cls}");`);
        return k.handle ? v : `*${v}`;
      }
      pre.push(`${cppOf(k.cls)}* ${v} = as_${cname(k.cls)}(${h}); if (!${v}) return rt::throwType(env, "${k.cls}");`);
      return `*${v}`;
    }
    default: throw new Unbound(p.type);
  }
}
/** A C++ result as a napi_value expression (not for structs). */
function toJs(r, expr) {
  switch (r.cat) {
    case 'float': case 'int': case 'bool': return `rt::from(env, ${expr})`;
    case 'string': return `rt::fromStr(env, ${expr})`;
    case 'enum': return `rt::fromStr(env, enumName_${r.cls}(${expr}))`;
    case 'obj': if (!r.cls) throw new Error(`unknown result ${r.bad}`); return `wrap_${cname(r.cls)}(env, ${expr})`;
    default: throw new Error(`result ${JSON.stringify(r)}`);
  }
}
function result(r, expr, outs) {
  const outVal = (o) => { const k = classify(o.type); return k.cat === 'hout' ? `wrap_${cname(k.cls)}(env, o_${o.name})` : `rt::from(env, o_${o.name})`; };
  const outSet = (obj) => outs.map((o) => `rt::set(env, ${obj}, "${o.name}", ${outVal(o)});`).join(' ');
  if (r.cat === 'struct') {
    if (outs.length) throw new Error('outs with a struct result');
    return `auto res = ${expr}; napi_value r = rt::object(env); ${r.fields.map(([f, t]) => `rt::set(env, r, "${f}", wrap_${cname(t)}(env, res.${f}));`).join(' ')} return r;`;
  }
  if (r.cat === 'void') return outs.length ? `${expr}; napi_value r = rt::object(env); ${outSet('r')} return r;` : `${expr}; return rt::undefined(env);`;
  if (!outs.length) return `return ${toJs(r, expr)};`;
  return `napi_value rv = ${toJs(r, expr)}; napi_value r = rt::object(env); rt::set(env, r, "returnValue", rv); ${outSet('r')} return r;`;
}
const unbindable = []; // overloads that take a class this binding does not have: their branch can only throw
function leafCall(g, c) {
  try { return leafCall1(g, c); } catch (e) {
    if (!(e instanceof Unbound)) throw e;
    unbindable.push(`${g.cls}.${g.name}/${g.argc}: ${e.message}`);
    return `return rt::throwType(env, "${g.cls}.${g.name}: overload not in this binding (${e.message})");`;
  }
}
class Unbound extends Error {}
function leafCall1(g, c) {
  const pre = [];
  const args = [];
  let j = 0; // the JS argument for the next kept parameter
  for (let i = 0; i < c.params.length; i++) {
    const p = c.params[i];
    const k = classify(p.type);
    if (k.cat === 'hout') { bind(k.cls); pre.push(`occ::handle<${cppOf(k.cls)}> o_${p.name};`); args.push(`o_${p.name}`); continue; }
    if (k.cat === 'out') {
      const init = j < g.argc ? (k.prim === 'bool' ? `rt::isBool(env, a[${j}]) && rt::boolean(env, a[${j}])` : `rt::isNumber(env, a[${j}]) ? (${k.prim})rt::num(env, a[${j}]) : 0`) : '{}';
      pre.push(j < g.argc ? `${k.prim} o_${p.name} = ${init};` : `${k.prim} o_${p.name}{};`);
      args.push(`o_${p.name}`); j++;
    } else if (j < g.argc) { args.push(conv(p, j, pre)); j++; }
    else break; // a defaulted argument left out, and the ones after it
  }
  const cpp = cppOf(g.cls);
  const scope = REF.get(g.cls).namespace ? `${g.cls}::` : `${cpp}::`;
  if (g.kind === 'ctor') {
    if (isTransient(g.cls)) return `${pre.join(' ')} rt::adoptHandle(env, self, T_${cname(g.cls)}, occ::handle<Standard_Transient>(new ${cpp}(${args.join(', ')}))); return self;`;
    return `${pre.join(' ')} rt::adoptValue(env, self, T_${cname(g.cls)}, new ${cpp}(${args.join(', ')}), [](void* p) { delete static_cast<${cpp}*>(p); }); return self;`;
  }
  const r = retKind(c.ret, g);
  if (g.kind === 'static') return `${pre.join(' ')} ${result(r, `${scope}${g.name}(${args.join(', ')})`, c.outs)}`;
  const self = isTransient(g.cls)
    ? `occ::handle<${cppOf(g.cls)}> me = occ::handle<${cppOf(g.cls)}>::DownCast(rt::holder(env, self)->h); if (me.IsNull()) return rt::throwType(env, "${g.cls}");`
    : `${cpp}* me = as_${cname(g.cls)}(rt::holder(env, self)); if (!me) return rt::throwType(env, "${g.cls}");`;
  return `${self} ${pre.join(' ')} ${result(r, `me->${c.via ? `${c.via}::` : ''}${g.name}(${args.join(', ')})`, c.outs)}`;
}
function emitTree(g, t, depth = 1) {
  const ind = '  '.repeat(depth);
  if (t.leaf) return `${ind}{ ${leafCall(g, t.leaf)} }`;
  return t.branches
    .map((b, i) => {
      const last = i === t.branches.length - 1;
      const head = i === 0 ? (last ? '' : `if (${testFor(b, t.pos, leaves(b.sub))}) `) : last ? 'else ' : `else if (${testFor(b, t.pos, leaves(b.sub))}) `;
      return `${ind}${head}{\n${emitTree(g, b.sub, depth + 1)}\n${ind}}`;
    })
    .join('\n');
}
function leaves(t) { return t.leaf ? [t.leaf] : t.branches.flatMap((b) => leaves(b.sub)); }

// one callback per (class, kind, name); arity picks the group (embind's overload table)
const byMember = new Map();
for (const g of groups) {
  const k = `${g.cls}|${g.kind}|${g.name}`;
  if (!byMember.has(k)) byMember.set(k, []);
  byMember.get(k).push(g);
}
const meta = { classes: [...id.keys()], extends: Object.fromEntries([...id.keys()].map((c) => [c, REF.get(c).extends?.[0] ?? null])), members: [], enums: {}, ambiguous: [] };
for (const e of enumsUsed) meta.enums[e] = enumValues(e);
for (const [k, gs] of byMember) {
  const [cls, kind, name] = k.split('|');
  const fn = `m_${cname(cls)}_${kind}_${name}`;
  emit(`static napi_value ${fn}(napi_env env, napi_callback_info info) {\n  rt::enter("${cls}.${name}");\n  return rt::guard(env, [&]() -> napi_value {\n  size_t n = 16; napi_value a[16]; napi_value self; napi_get_cb_info(env, info, &n, a, &self, nullptr); if (n > 16) return rt::throwArity(env, \"too many arguments\", n);`);
  if (kind === 'ctor') emit(`  if (napi_value adopted = rt::adoptSentinel(env, self, n, a)) return adopted;`);
  emit(`  switch (n) {`);
  for (const g of gs) {
    const t = tree(g.cands, [...Array(g.argc).keys()]);
    if (t.ambiguous) meta.ambiguous.push(`${cls}.${name}/${g.argc}: ${t.ambiguous} overloads, first taken`);
    emit(`  case ${g.argc}: {\n${emitTree(g, t, 2)}\n  }`);
  }
  emit(`  default: return rt::throwArity(env, "${cls}.${name}", n);\n  }\n  });\n}`);
  meta.members.push({ cls, kind, name, fn, arities: gs.map((g) => g.argc), candidates: gs.reduce((s, g) => s + g.cands.length, 0) });
}

// registration
emit(`static const rt::Member MEMBERS[] = {`);
for (const m of meta.members) emit(`  { T_${cname(m.cls)}, "${m.name}", ${m.kind === 'ctor' ? 'rt::CTOR' : m.kind === 'static' ? 'rt::STATIC' : 'rt::METHOD'}, ${m.fn}, "${[...m.arities].sort((a, b) => a - b).join(',')}" },`);
emit(`};\nstatic const size_t MEMBER_COUNT = sizeof(MEMBERS) / sizeof(MEMBERS[0]);\n} // namespace gen\n#include "register.inc"`);

writeFileSync(join(process.argv[3], 'gen.cpp'), out.join('\n') + '\n');
meta.overridesUsed = [...hand].sort();
meta.unbindable = unbindable;
writeFileSync(join(process.argv[3], 'gen-meta.json'), JSON.stringify(meta, null, 1));
console.log(`classes ${id.size}, members ${meta.members.length}, arity groups ${groups.length}, candidates ${groups.reduce((s, g) => s + g.cands.length, 0)}, enums ${enumsUsed.size}, hand-written overrides used ${hand.size}, ambiguous ${meta.ambiguous.length}, overloads left as throw ${unbindable.length}`);
