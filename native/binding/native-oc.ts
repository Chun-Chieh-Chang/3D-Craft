/**
 * An `oc` object made of the Node-API binding (npm run native:binding, ADR 1006) in place of libcascade's WASM instance, with libcascade's string enums
 * and the file-system calls the kernel makes (its files live in a real temporary folder). The engine process uses it (native/engine).
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** `dir`: the folder with the binding, its gen-meta.json and the OCCT DLLs, else the ones of this repository; `temp`: where the kernel's files go. */
export function loadNativeOc({ dir, temp = tmpdir() }: { dir?: string; temp?: string } = {}): { oc: Record<string, unknown>; loadMs: number } {
  const built = dir ?? join(process.cwd(), 'native/target/binding');
  const sdk = join(process.cwd(), 'native/.deps/occt-8.0.1/bin');
  if (!dir && !process.env.PATH?.startsWith(sdk)) process.env.PATH = `${sdk};${process.env.PATH}`;
  const t0 = performance.now();
  const addon = createRequire(import.meta.url)(join(built, 'occt_napi.node')) as Record<string, unknown> & { setRoot(dir: string): void };
  const loadMs = performance.now() - t0;
  const meta = JSON.parse(readFileSync(join(built, 'gen-meta.json'), 'utf8')) as { enums: Record<string, string[]> };
  const root = mkdtempSync(join(temp, 'occt-fs-'));
  process.on('exit', () => rmSync(root, { recursive: true, force: true }));
  addon.setRoot(root);
  const at = (p: string) => join(root, p);
  const oc: Record<string, unknown> = { ...addon };
  for (const [e, names] of Object.entries(meta.enums)) oc[e] = Object.fromEntries(names.map((n) => [n, n]));
  if (process.env.OCCT_PARALLEL) {
    const Mesh = oc.BRepMesh_IncrementalMesh as any;
    oc.BRepMesh_IncrementalMesh = new Proxy(Mesh, { construct: (T, a) => new T(...(a.length === 5 ? [...a.slice(0, 4), true] : a)) });
  }
  // a shape's bytes stay in memory, as they do in Emscripten's file system: a real file costs 6-9 ms here
  const mem = new Map<string, Uint8Array>();
  oc.BinTools = {
    Write: (s: unknown, f: string) => { const b = (addon as any).binWrite(s); if (b) mem.set(f, b); return !!b; },
    Read: (s: unknown, f: string) => (addon as any).binRead(s, mem.get(f)),
  };
  oc.FS = {
    writeFile: (p: string, data: string | Uint8Array) => { if (/^\/shape-\d+\.bin$/.test(p)) mem.set(p, Buffer.from(data as Uint8Array)); else writeFileSync(at(p), data); },
    readFile: (p: string, o?: { encoding?: string }) => (mem.has(p) ? mem.get(p)! : o?.encoding === 'utf8' ? readFileSync(at(p), 'utf8') : new Uint8Array(readFileSync(at(p)))),
    unlink: (p: string) => { if (!mem.delete(p)) unlinkSync(at(p)); },
    // Emscripten lists . and .. too
    readdir: (p: string) => ['.', '..', ...readdirSync(at(p))],
  };
  return { oc, loadMs };
}
