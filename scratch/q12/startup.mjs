// Q12 probe: what starting a JS engine with the kernel costs. One mode per process: bare | native | wasm. Prints JSON.
import { createRequire } from 'node:module';
import { join } from 'node:path';
const mode = process.argv[2];
const t0 = performance.now();
const out = { mode, node: process.version };
if (mode === 'native') {
  process.env.PATH = `${join(process.cwd(), 'native/.deps/occt-8.0.1/bin')};${process.env.PATH}`;
  createRequire(import.meta.url)(join(process.cwd(), 'scratch/q12/addon/build/occt_napi.node'));
} else if (mode === 'wasm') {
  const { createInstance } = await import('libcascade/single/init');
  await createInstance({ print() {}, printErr() {} });
}
out.loadMs = +(performance.now() - t0).toFixed(1);
out.sinceProcessStartMs = +performance.now().toFixed(1);
const m = process.memoryUsage();
out.rssMiB = +(m.rss / 1048576).toFixed(1);
out.externalMiB = +(m.external / 1048576).toFixed(1);
out.arrayBuffersMiB = +(m.arrayBuffers / 1048576).toFixed(1);
console.log(JSON.stringify(out));
