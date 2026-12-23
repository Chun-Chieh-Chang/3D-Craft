// Q12 probe: cost of one small call across the boundary (gp_Pnt.X) and of a same-arity dispatch (new gp_Pnt(x, y, z)), native vs WASM.
import { createRequire } from 'node:module';
import { join } from 'node:path';
process.env.PATH = `${join(process.cwd(), 'native/.deps/occt-8.0.1/bin')};${process.env.PATH}`;
const nat = createRequire(import.meta.url)(join(process.cwd(), 'scratch/q12/addon/build/occt_napi.node'));
const { createInstance } = await import('libcascade/single/init');
const wasm = await createInstance({ print() {}, printErr() {} });
const N = 1_000_000;
const bench = (oc) => {
  const p = new oc.gp_Pnt(1.5, 2, 3);
  let s = 0, t = performance.now();
  for (let i = 0; i < N; i++) s += p.X();
  const x = (performance.now() - t) * 1e6 / N;
  t = performance.now();
  for (let i = 0; i < N / 10; i++) new oc.gp_Pnt(i + 0.5, 2, 3).delete();
  const ctor = (performance.now() - t) * 1e6 / (N / 10);
  p.delete();
  return { xNs: +x.toFixed(0), ctorDeleteNs: +ctor.toFixed(0), s };
};
for (let r = 0; r < 3; r++) console.log(JSON.stringify({ round: r, native: bench(nat), wasm: bench(wasm) }));
