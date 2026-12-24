// Every OCCT member packages/kernel can call, from its source, for the native binding (ADR 1006): what the tests happen to reach is not all of it.
//   node scripts/occt-members.mjs            compare with the binding's list and report the gaps
//   node scripts/occt-members.mjs --write    add the gaps to the list (then rebuild the binding: node scratch/route-speed/setup.mjs)
// The TypeScript language server says which class declares each member called. Where a receiver is `any`, every bound class with a member of that name
// and argument count is asked for: more than needed, but nothing is guessed away.
import { spawn } from 'node:child_process';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseAst } from 'rolldown/parseAst';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'packages/kernel/src');
export const LIST = join(ROOT, 'tests/native-parity/occt-members.json');
/** Members of the instance that are not OCCT classes: the heap and the exception text, which the kernel does without where they are absent. */
const NOT_OCCT = new Set(['wasmMemory', 'HEAPU8', 'getExceptionMessage']);
/** Members libcascade lists but cannot call (its embind has no char16_t: "unbound types"), so the kernel cannot be calling them. */
const NOT_CALLABLE = new Set(['TCollection_ExtendedString.Value(?)']);
/** What scratch/route-speed/native-oc.ts writes by hand instead of the generated binding. */
export const BY_HAND = { FS: ['writeFile', 'readFile', 'unlink', 'readdir'], BinTools: ['Write', 'Read'] };
/** What embind puts on every object, and libcascade on every handle. */
const RUNTIME = new Set(['delete', 'isDeleted', 'clone', 'isAliasOf', 'deleteLater', 'isNull', 'nullify']);

// ---------------------------------------------------------------- libcascade's classes
const REF = new Map();
for (const m of JSON.parse(readFileSync(join(ROOT, 'node_modules/libcascade/dist/api-reference.json'), 'utf8')).modules)
  for (const t of m.toolkits) for (const p of t.packages) for (const c of p.classes) REF.set(c.name, c);
// a namespace libcascade binds as a class of static functions; its reference leaves it out
REF.set('TopoDS', { name: 'TopoDS', kind: 'class', ancestors: [], namespace: true });
const ancestors = (c) => REF.get(c)?.ancestors ?? [];
/** Whether libcascade's class itself has the member, with this many arguments (trailing ones may be left out). */
const has = (c, kind, name, argc) => {
  const e = REF.get(c);
  if (e?.namespace) return kind === 'static';
  return ((kind === 'new' ? e?.constructors : kind === 'static' ? e?.staticMethods : e?.instanceMethods) ?? [])
    .some((x) => (kind === 'new' || x.name === name) && argc <= x.parameters.length && x.parameters.slice(argc).every((p) => p.optional));
};
const named = (c, kind, name) => !!REF.get(c)?.namespace || ((kind === 'static' ? REF.get(c)?.staticMethods : REF.get(c)?.instanceMethods) ?? []).some((x) => x.name === name);

// ---------------------------------------------------------------- the language server
async function languageServer() {
  const exe = (await import(pathToFileURL(join(dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'lib/getExePath.js')).href)).default();
  const p = spawn(exe, ['--lsp', '--stdio'], { cwd: ROOT, stdio: ['pipe', 'pipe', 'ignore'] });
  const wait = new Map();
  let buf = Buffer.alloc(0), id = 0;
  const fail = (e) => { for (const [, no] of wait.values()) no(e); wait.clear(); };
  p.on('error', fail);
  p.on('exit', (code) => fail(new Error(`the TypeScript language server ended (${code})`)));
  const send = (m) => { const b = Buffer.from(JSON.stringify({ jsonrpc: '2.0', ...m })); p.stdin.write(`Content-Length: ${b.length}\r\n\r\n`); p.stdin.write(b); };
  p.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    for (;;) {
      const h = buf.indexOf('\r\n\r\n');
      if (h < 0) return;
      const n = Number(/Content-Length: (\d+)/i.exec(buf.toString('latin1', 0, h))[1]);
      if (buf.length < h + 4 + n) return;
      const m = JSON.parse(buf.toString('utf8', h + 4, h + 4 + n));
      buf = buf.subarray(h + 4 + n);
      if (m.id !== undefined && m.method) send({ id: m.id, result: m.method === 'workspace/configuration' ? m.params.items.map(() => null) : null });
      else if (m.id !== undefined) { const [yes, no] = wait.get(m.id); wait.delete(m.id); if (m.error) no(new Error(JSON.stringify(m.error))); else yes(m.result); }
    }
  });
  const ask = (method, params) => new Promise((yes, no) => { wait.set(++id, [yes, no]); send({ id, method, params }); });
  await ask('initialize', { processId: process.pid, rootUri: pathToFileURL(ROOT).href, capabilities: { textDocument: { hover: { contentFormat: ['plaintext'] } } } });
  send({ method: 'initialized', params: {} });
  return {
    open: (file, text) => send({ method: 'textDocument/didOpen', params: { textDocument: { uri: pathToFileURL(file).href, languageId: 'typescript', version: 1, text } } }),
    hover: async (file, line, character) => { const r = await ask('textDocument/hover', { textDocument: { uri: pathToFileURL(file).href }, position: { line, character } }); return r ? (r.contents.value ?? r.contents) : ''; },
    close: () => { p.removeAllListeners('exit'); p.kill(); },
  };
}

// ---------------------------------------------------------------- what the source calls
/** The source as the server sees it: the OCCT instance typed where the code takes it untyped (in memory only). */
const typed = (s) => s.replace(/\boc: any\b/g, "oc: import('./occt').OC").replace(/\bthis\.oc as any\b/g, 'this.oc');

/**
 * What the kernel's source calls: `calls` ({ cls, kind: new|static|inst, name, argc, at }; cls is null where the receiver has no type), the classes and
 * enums it names (`names`), and what a reading of the source cannot follow (`unread`). `extra` adds files (for the test).
 */
export async function kernelCalls(extra = {}) {
  const files = { ...Object.fromEntries(readdirSync(SRC).filter((f) => f.endsWith('.ts')).map((f) => [f, readFileSync(join(SRC, f), 'utf8')])), ...extra };
  const server = await languageServer();
  const calls = [], names = new Map(), unread = [], jobs = [];
  try {
    for (const [f, text] of Object.entries(files)) server.open(join(SRC, f), typed(text));
    for (const [f, text] of Object.entries(files)) {
      const src = typed(text), starts = [0];
      for (let i = 0; i < src.length; i++) if (src[i] === '\n') starts.push(i + 1);
      const place = (o) => { let a = 0, b = starts.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (starts[m] <= o) a = m; else b = m - 1; } return [a, o - starts[a]]; };
      const bare = (x) => { while (['ParenthesizedExpression', 'TSNonNullExpression', 'TSAsExpression', 'ChainExpression'].includes(x?.type)) x = x.expression; return x; };
      const isOc = (x) => { x = bare(x); return (x?.type === 'Identifier' && x.name === 'oc') || (x?.type === 'MemberExpression' && !x.computed && x.property.name === 'oc'); };
      const WRAP = ['ParenthesizedExpression', 'TSNonNullExpression', 'TSAsExpression', 'ChainExpression'];
      /** `parent` is the nearest node that is not a mere wrapper (parentheses, !, as) of x */
      const visit = (x, parent) => {
        if (Array.isArray(x)) return x.forEach((y) => visit(y, parent));
        if (!x || typeof x !== 'object') return;
        if (typeof x.type === 'string') read(x, parent);
        for (const k in x) if (typeof x[k] === 'object') visit(x[k], WRAP.includes(x.type) ? parent : x);
      };
      const read = (x, parent) => {
        const [line] = place(x.start ?? 0), at = `${f}:${line + 1}`;
        if (x.type === 'VariableDeclarator' && x.id.type === 'ObjectPattern' && isOc(x.init)) unread.push(`${at} takes members of oc apart`);
        if (x.type === 'MemberExpression' && isOc(x.object)) {
          if (x.computed) unread.push(`${at} ${src.slice(x.start, x.end)}`);
          else if (!NOT_OCCT.has(x.property.name)) {
            if (!names.has(x.property.name)) names.set(x.property.name, at);
            // a class kept under another name: what is made or called through that name is not seen
            const used = (parent?.type === 'MemberExpression' && bare(parent.object) === x) || (parent?.type === 'NewExpression' && bare(parent.callee) === x);
            if (!used && REF.get(x.property.name)?.kind === 'class') unread.push(`${at} oc.${x.property.name} used as a value`);
          }
        }
        // a method passed on instead of called
        if (x.type === 'MemberExpression' && !x.computed && /^[A-Z]/.test(x.property.name) && !((parent?.type === 'CallExpression' || parent?.type === 'NewExpression') && bare(parent.callee) === x))
          jobs.push(server.hover(join(SRC, f), ...place(x.property.start)).then((h) => { const c = /^\(method\) (\w+)/.exec(h)?.[1]; if (c && REF.get(c)?.kind === 'class') unread.push(`${at} ${c}.${x.property.name} passed on`); }));
        if (x.type !== 'CallExpression' && x.type !== 'NewExpression') return;
        const callee = bare(x.callee);
        if (callee?.type !== 'MemberExpression') return;
        const argc = x.arguments.length, spread = x.arguments.some((a) => a.type === 'SpreadElement');
        if (x.type === 'NewExpression') {
          if (callee.computed || (!isOc(callee.object) && REF.get(callee.property.name)?.kind !== 'class')) return;
          if (spread) unread.push(`${at} new ${callee.property.name}(…)`);
          else calls.push({ cls: callee.property.name, kind: 'new', name: callee.property.name, argc, at });
          return;
        }
        if (callee.computed) { if (!(bare(callee.property)?.type === 'Literal' && typeof callee.property.value === 'number')) jobs.push(server.hover(join(SRC, f), ...place(bare(callee.object).end - 1)).then((h) => { if (/\bany\b/.test(h) || [...h.matchAll(/\b\w+_\w+\b/g)].some(([c]) => REF.get(c)?.kind === 'class')) unread.push(`${at} ${src.slice(callee.start, callee.end)}(…)`); })); return; }
        const name = callee.property.name, from = bare(callee.object);
        if (RUNTIME.has(name)) return;
        jobs.push(server.hover(join(SRC, f), ...place(callee.property.start)).then((h) => {
          const cls = /^\(method\) (\w+)(?:<[^(]*>)?\.\w+/.exec(h)?.[1];
          const isStatic = from.type === 'MemberExpression' && !from.computed && (isOc(from.object) || REF.get(from.property.name)?.kind === 'class');
          if (isStatic && NOT_OCCT.has(from.property.name)) return;
          if (isStatic) calls.push({ cls: from.property.name, kind: 'static', name, argc, at, spread });
          else if (cls && REF.get(cls)?.kind === 'class') calls.push({ cls, kind: !named(cls, 'inst', name) && named(cls, 'static', name) ? 'static' : 'inst', name, argc, at, spread });
          else if (!h || h === 'any') calls.push({ cls: null, kind: 'inst', name, argc, at, spread });
        }));
      };
      visit(parseAst(src, { lang: 'ts' }).body, null);
    }
    await Promise.all(jobs);
  } finally { server.close(); }
  return { calls, names, unread };
}

// ---------------------------------------------------------------- the binding's list
/** The list as the generator reads it: `new C(i,f)`, `C::m(…)`, `C.m(…)`, `oc.E`. Only the count of the arguments matters to it. */
export function readList(keys) {
  const m = new Map(), classes = new Set(), enums = new Set();
  for (const k of keys) {
    let x;
    if ((x = /^oc\.(\w+)$/.exec(k))) { (REF.get(x[1])?.kind === 'enum' ? enums : classes).add(x[1]); continue; }
    if (!(x = /^(?:new (\w+)|(\w+)(::|\.)(\w+))\((.*)\)$/.exec(k))) continue; // properties
    const cls = x[1] ?? x[2], kind = x[1] ? 'new' : x[3] === '::' ? 'static' : 'inst', id = `${cls}|${kind}|${x[1] ?? x[4]}`;
    classes.add(cls);
    if (!m.has(id)) m.set(id, new Set());
    m.get(id).add(x[5] === '' ? 0 : x[5].split(',').length);
  }
  // the generator also binds every ancestor of a class it binds
  for (const c of [...classes]) for (const a of ancestors(c)) if (REF.get(a)?.kind === 'class') classes.add(a);
  return { m, classes, enums };
}
/** The members of `calls` and `names` the list lacks: key → where it is called. */
export function gaps({ calls, names }, keys) {
  const { m, classes, enums } = readList(keys);
  const out = new Map();
  const key = (cls, kind, name, argc) => { const a = Array(argc).fill('?').join(','); return kind === 'new' ? `new ${cls}(${a})` : `${cls}${kind === 'static' ? '::' : '.'}${name}(${a})`; };
  const need = (cls, kind, name, argc, at) => { const k = key(cls, kind, name, argc); if (!NOT_CALLABLE.has(k) && !out.has(k)) out.set(k, at); };
  for (const [n, at] of names) { if (BY_HAND[n]) continue; const kind = REF.get(n)?.kind; if (kind === 'enum' ? !enums.has(n) : !classes.has(n)) out.set(`oc.${n}`, at); }
  // the members one class answers a call with: the nearest class up its chain that binds the name (it hides those above, whatever their argument counts)
  const answers = (cls, kind, name) => [cls, ...ancestors(cls)].find((c) => m.has(`${c}|${kind}|${name}`));
  for (const { cls, kind, name, argc, at } of calls) {
    if (BY_HAND[cls]) { if (!BY_HAND[cls].includes(name)) need(cls, kind, name, argc, at); continue; }
    if (cls && kind !== 'inst') { if (!m.get(`${cls}|${kind}|${name}`)?.has(argc) && !(kind === 'static' && ancestors(cls).some((a) => m.get(`${a}|static|${name}`)?.has(argc)))) need(cls, kind, name, argc, at); continue; }
    if (cls && !classes.has(cls)) { need(cls, kind, name, argc, at); continue; }
    // the object may be of any bound class derived from the declared one, or of any bound class at all where it has no type
    for (const c of classes) {
      if (cls ? c !== cls && !ancestors(c).includes(cls) : ![c, ...ancestors(c)].some((a) => named(a, 'inst', name))) continue;
      const by = answers(c, 'inst', name);
      if (by && m.get(`${by}|inst|${name}`).has(argc)) continue;
      // libcascade's own object would answer with the nearest class that has the name; where that one does not take this many, neither does WASM
      const owner = [c, ...ancestors(c)].find((a) => named(a, 'inst', name));
      // libcascade types some members its reference leaves out (from a second base class): taken at the type's word
      if (!owner && c === cls) need(cls, 'inst', name, argc, at);
      if (owner && has(owner, 'inst', name, argc)) need(owner, 'inst', name, argc, at);
    }
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const found = await kernelCalls();
  const list = JSON.parse(readFileSync(LIST, 'utf8'));
  let missing = gaps(found, list.members);
  if (process.argv.includes('--write')) {
    // new classes bring new receivers for the untyped calls: until nothing is missing
    const members = new Set(list.members);
    for (; missing.size; missing = gaps(found, members)) { for (const [k, at] of missing) { members.add(k); console.log(`+ ${k}  (${at})`); } }
    writeFileSync(LIST, `${JSON.stringify({ ...list, members: [...members].sort() }, null, 1)}\n`);
  } else for (const [k, at] of missing) console.log(`missing ${k}  (${at})`);
  console.log(`${found.calls.length} OCCT calls (${found.calls.filter((c) => !c.cls).length} on an untyped object), ${found.names.size} names, ${missing.size} missing; not followed: ${found.unread.length}`);
  if (process.argv.includes('--unread')) console.log(found.unread.join('\n'));
  if (missing.size && !process.argv.includes('--write')) process.exitCode = 1;
}
