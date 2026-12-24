// Table of replays: node scratch/route-speed/replay-tab.mjs <dir with replay-<engine>-<round>.json>
import { readFileSync, readdirSync } from 'node:fs';
const dir = process.argv[2], by = {};
for (const f of readdirSync(dir)) { const m = f.match(/^replay-(wasm|native)-\d+\.json$/); if (m) for (const r of JSON.parse(readFileSync(`${dir}/${f}`, 'utf8'))) ((by[r.name] ??= {})[m[1]] ??= []).push(r); }
const med = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const sum = { rec: 0, ws: 0, wt: 0, ns: 0, nt: 0 };
for (const [n, e] of Object.entries(by)) {
  const g = (k, p) => med(e[k].map((r) => r[p])), rec = e.wasm[0].recordedMs, [ws, wt, ns, nt] = [g('wasm', 'start'), g('wasm', 'tools'), g('native', 'start'), g('native', 'tools')];
  sum.rec += rec; sum.ws += ws; sum.wt += wt; sum.ns += ns; sum.nt += nt;
  const d = e.wasm[0].calls.map((c, i) => [c, e.native[0].calls[i]]).filter(([a, b]) => a.hash !== b.hash);
  console.log(`${n} | rounds ${e.wasm.length}/${e.native.length} | recorded ${(rec / 1000).toFixed(1)} s | WASM ${ws.toFixed(0)}+${wt.toFixed(0)} ms | native ${ns.toFixed(0)}+${nt.toFixed(0)} ms | tools ${(wt / nt).toFixed(2)}x, with start ${((ws + wt) / (ns + nt)).toFixed(2)}x | answers differ in ${d.length}: ${d.map(([a]) => a.name).join(',')}`);
  if (process.argv[3]) for (const [a, b] of d) { const x = a.text.split('\n'), y = b.text.split('\n'); console.log('   ', a.name, x.flatMap((l, i) => (l !== y[i] ? [`${l.trim().slice(0, 90)} <> ${(y[i] ?? '').trim().slice(0, 90)}`] : [])).slice(0, 4)); }
}
const w = sum.ws + sum.wt, v = sum.ns + sum.nt;
console.log(`all: recorded ${(sum.rec / 1000).toFixed(1)} s; WASM start ${sum.ws.toFixed(0)} tools ${sum.wt.toFixed(0)}; native start ${sum.ns.toFixed(0)} tools ${sum.nt.toFixed(0)}; tools ${(sum.wt / sum.nt).toFixed(2)}x, with start ${(w / v).toFixed(2)}x; share of the recorded time ${(100 * w / sum.rec).toFixed(1)}%; whole benchmark with native ${(sum.rec / (sum.rec - w + v)).toFixed(3)}x, with an engine that takes no time ${(sum.rec / (sum.rec - w)).toFixed(3)}x`);
