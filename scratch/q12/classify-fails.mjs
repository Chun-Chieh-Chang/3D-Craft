// Q12: sort the failures of a native run by cause, reading each FAIL block (header to the next ⎯ separator)
import { readFileSync, writeFileSync } from 'node:fs';
const log = readFileSync(process.argv[2], 'utf8').replace(/\x1b\[[0-9;]*m/g, '');
// vitest lists several FAIL headers above one error they share: every header gets that body
const blocks = [];
let heads = [], body = [], inBody = false;
const flush = () => { for (const h of heads) blocks.push({ head: h, body }); heads = []; body = []; inBody = false; };
for (const line of log.split(/\r?\n/)) {
  if (/^ FAIL  /.test(line)) { if (inBody) flush(); heads.push(line.slice(7)); continue; }
  if (heads.length && /^⎯{5,}/.test(line)) { flush(); continue; }
  if (heads.length && line.trim()) { inBody = true; body.push(line); }
}
if (heads.length) flush();
const rules = [
  ['wasm heap (no WASM memory natively)', /wasmMemory|WASM Memory|WASM heap|Heap buffer|heap\(\)|reading 'buffer'|HEAPU8|NaN to be greater|heapMiB|\.heap\b|loads with a heap|outcomes and heap|heap and outcomes|heap is printed/i],
  ['wasm trap semantics (a trap is a WASM RuntimeError)', /RuntimeError|KernelCrash|did not trap|function signature mismatch|isTrap|trap/i],
  ['Emscripten FS API', /oc\.FS\.|FS\.readdir/],
  ['binding: overload not bound', /overload not in this binding/],
  ['binding: type error', /BindingError/],
];
const by = new Map();
for (const b of blocks) {
  const text = b.head + '\n' + b.body.join('\n');
  const cat = rules.find(([, re]) => re.test(text))?.[0] ?? 'other';
  if (!by.has(cat)) by.set(cat, []);
  by.get(cat).push({ test: b.head, first: b.body.find((l) => /Error|expected|assert/i.test(l))?.trim().slice(0, 220) ?? '' });
}
const out = [...by].map(([k, v]) => `## ${k} (${v.length})\n${v.map((x) => `- ${x.test}\n    ${x.first}`).join('\n')}`).join('\n\n');
writeFileSync(process.argv[3], out);
console.log([...by].map(([k, v]) => `${v.length}\t${k}`).join('\n'), `\n${blocks.length}\ttotal`);
