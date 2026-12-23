// Q12: the final state of each failing test: run 2 (after the char fix) for its file, run 4 (after all fixes) where the file was re-run
import { readFileSync } from 'node:fs';
const parse = (f) => { const m = new Map(); let cat = null; for (const l of readFileSync(f, 'utf8').split(/\r?\n/)) { const h = l.match(/^## (.*) \(\d+\)$/); if (h) { cat = h[1]; continue; } const t = l.match(/^- (.*)$/); if (t) m.set(t[1], cat); } return m; };
const r2 = parse('scratch/q12/fails-r2.md'), r4 = parse('scratch/q12/fails-r4.md');
const rerun = new Set(readFileSync('scratch/q12/failed2.txt', 'utf8').split(/\r?\n/).filter(Boolean));
const fin = new Map();
for (const [t, c] of r2) if (!rerun.has(t.split(' > ')[0])) fin.set(t, c);
for (const [t, c] of r4) fin.set(t, c);
const by = {}; for (const [t, c] of fin) (by[c] ??= []).push(t);
for (const [c, ts] of Object.entries(by)) console.log(ts.length, c);
console.log(fin.size, 'total');
console.log('\nother:\n' + (by.other ?? []).join('\n'));
console.log('\ntrap:\n' + (by['wasm trap semantics (a trap is a WASM RuntimeError)'] ?? []).join('\n'));
console.log('\nfs:\n' + (by['Emscripten FS API'] ?? []).join('\n'));
