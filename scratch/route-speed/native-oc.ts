/**
 * Q12 probe, approach B: an `oc` object made of the Node-API binding (scratch/q12/addon) in place of libcascade's WASM instance,
 * with libcascade's string enums and the three file-system calls the kernel makes (its files live in a real temporary folder).
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const here = join(process.cwd(), 'scratch/route-speed');
process.env.PATH = `${join(process.cwd(), 'native/.deps/occt-8.0.1/bin')};${process.env.PATH}`;

export function loadNativeOc(): { oc: Record<string, unknown>; loadMs: number } {
  const t0 = performance.now();
  const addon = createRequire(import.meta.url)(join(here, 'addon/build/occt_napi.node')) as Record<string, unknown> & { setRoot(dir: string): void };
  const loadMs = performance.now() - t0;
  const meta = JSON.parse(readFileSync(join(here, 'addon/gen-meta.json'), 'utf8')) as { enums: Record<string, string[]> };
  const root = mkdtempSync(join(tmpdir(), 'q12-fs-'));
  process.on('exit', () => rmSync(root, { recursive: true, force: true }));
  addon.setRoot(root);
  const at = (p: string) => join(root, p);
  const oc: Record<string, unknown> = { ...addon };
  for (const [e, names] of Object.entries(meta.enums)) oc[e] = Object.fromEntries(names.map((n) => [n, n]));
  if (process.env.OCCT_PARALLEL) {
    const Mesh = oc.BRepMesh_IncrementalMesh as any;
    oc.BRepMesh_IncrementalMesh = new Proxy(Mesh, { construct: (T, a) => new T(...(a.length === 5 ? [...a.slice(0, 4), true] : a)) });
  }
  oc.BinTools = { Write: (s: unknown, f: string) => (addon as any).binWrite(s, f), Read: (s: unknown, f: string) => (addon as any).binRead(s, f) };
  oc.FS = {
    writeFile: (p: string, data: string | Uint8Array) => writeFileSync(at(p), data),
    readFile: (p: string, o?: { encoding?: string }) => (o?.encoding === 'utf8' ? readFileSync(at(p), 'utf8') : new Uint8Array(readFileSync(at(p)))),
    unlink: (p: string) => unlinkSync(at(p)),
    // Emscripten lists . and .. too
    readdir: (p: string) => ['.', '..', ...readdirSync(at(p))],
  };
  return { oc, loadMs };
}
