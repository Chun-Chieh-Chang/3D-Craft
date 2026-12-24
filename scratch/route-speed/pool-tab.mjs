// Table of pool runs: node scratch/route-speed/pool-tab.mjs <dir>; files are <set>-<engine>-<round>.json written by pool.mjs
import { readFileSync, readdirSync } from 'node:fs';
const dir = process.argv[2], by = {};
for (const f of readdirSync(dir)) { const m = f.match(/^(?!try)\w+-(wasm|native)-\d+\.json$/); if (m) for (const r of JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'))) ((by[r.name] ??= {})[m[1]] ??= []).push(r); }
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const x = (a, b) => (a / b).toFixed(2);
console.log('part | WASM one/4/5 ms | native one/4/5 ms | same work split: WASM, native | engine only | WASM one -> native best split | native longest view alone, in pool | answers');
for (const [n, e] of Object.entries(by)) {
  const g = (k, i) => med(e[k].flatMap((r) => r.all[i]));
  const w = [0, 1, 2].map((i) => g('wasm', i)), v = [0, 1, 2].map((i) => g('native', i));
  const gap = Math.max(...[...e.wasm, ...e.native].flatMap((r) => r.gap.map((q) => (typeof q === 'number' ? q : Infinity))));
  const counts = new Set([...e.wasm, ...e.native].flatMap((r) => r.counts)).size;
  console.log([n, w.map((q) => q.toFixed(1)).join('/'), v.map((q) => q.toFixed(1)).join('/'), `${x(w[0], Math.min(w[1], w[2]))}, ${x(v[0], Math.min(v[1], v[2]))}`, x(w[0], v[0]), x(w[0], Math.min(v[1], v[2])), `${med(e.native.map((r) => Math.max(...r.jobs)))}, ${med(e.native.map((r) => Math.max(...r.pjobs)))}`, `split gap ${gap.toExponential(1)}, line counts ${counts === 1 ? 'same' : 'DIFFER'}`].join(' | '));
}
