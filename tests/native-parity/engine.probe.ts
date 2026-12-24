/**
 * The staged engine process (npm run native:engine, roadmap M3) answers KernelApi over its pipe as the engine on WASM does in this process: the whole
 * `rebuild` of saved parts, and a drawing view. Run: npm run verify:engine. That craft-host can run it in the AppContainer, and replace it when it dies, is
 * tested in native/crates/craft-host/tests/engine_process.rs.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Kernel } from '@3db/kernel';
import { readComponentFile } from '@3db/io';
import { faceFingerprint } from '@3db/naming';
import { Regenerator } from '@3db/regen';
import { PlaneGcsSolver } from '@3db/sketch';
import { decodeFrame, encodeFrame, FLAG_ERROR, FLAG_PROGRESS, packBlobs, unpackBlobs, type BlobInput } from '../../apps/web/src/worker/frame';
import type { RebuildPayload } from '../../apps/web/src/worker/protocol';

const DIR = join(process.cwd(), 'native/target/engine');

class Engine {
  private readonly process: ChildProcess;
  private pending = Buffer.alloc(0);
  private waiting: (() => void) | null = null;
  private ended = false;
  private id = 0;
  readonly errors: string[] = [];
  readonly progress: unknown[] = [];

  constructor() {
    this.process = spawn(join(DIR, 'node.exe'), [join(DIR, 'engine.mjs')], { stdio: 'pipe', cwd: 'C:\\' });
    this.process.stdout!.on('data', (d: Buffer) => { this.pending = Buffer.concat([this.pending, d]); this.waiting?.(); });
    this.process.stderr!.on('data', (d: Buffer) => this.errors.push(String(d)));
    this.process.on('exit', () => { this.ended = true; this.waiting?.(); });
  }
  private async take(n: number): Promise<Uint8Array> {
    while (this.pending.length < n) {
      if (this.ended) throw new Error(`the engine ended: ${this.errors.join('')}`);
      await new Promise<void>((r) => (this.waiting = r));
    }
    const out = new Uint8Array(this.pending.subarray(0, n));
    this.pending = this.pending.subarray(n);
    return out;
  }
  async call(method: string, ...args: unknown[]): Promise<unknown> {
    const blobs: BlobInput[] = [];
    const frame = encodeFrame({ id: ++this.id, method, args: packBlobs(args, blobs) }, blobs);
    const length = Buffer.alloc(4);
    length.writeUInt32LE(frame.byteLength);
    this.process.stdin!.write(length);
    this.process.stdin!.write(frame);
    for (;;) {
      const size = Buffer.from(await this.take(4)).readUInt32LE();
      const reply = decodeFrame(await this.take(size));
      const meta = reply.metadata as { id: number; result: unknown; error: { name: string; message: string }; private_bytes: number };
      expect(meta.id).toBe(this.id);
      if (reply.flags & FLAG_PROGRESS) { this.progress.push(meta); continue; }
      expect(meta.private_bytes).toBeGreaterThan(0);
      if (reply.flags & FLAG_ERROR) throw Object.assign(new Error(meta.error.message), { name: meta.error.name });
      return unpackBlobs(meta.result, reply.blobs);
    }
  }
  end(): Promise<number | null> {
    this.process.stdin!.end();
    return new Promise((r) => (this.process.exitCode !== null ? r(this.process.exitCode) : this.process.on('exit', r)));
  }
}

let engine: Engine;
let kernel: Kernel;
let solver: PlaneGcsSolver;
beforeAll(async () => {
  expect(existsSync(join(DIR, 'engine.mjs')), 'run npm run native:engine').toBe(true);
  engine = new Engine();
  await engine.call('init');
  [kernel, solver] = await Promise.all([Kernel.load(), PlaneGcsSolver.create()]);
});
afterAll(async () => { expect(await engine.end()).toBe(0); });

/** Where two answers differ by more than 1e-9; the engines differ in the last digits (ADR 1006), and the frame's MessagePack writes −0 as 0. */
function differences(a: unknown, b: unknown, at = ''): string[] {
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-9 ? [] : [`${at}: ${a} / ${b}`];
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b ? [] : [`${at}: ${String(a)} / ${String(b)}`];
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].flatMap((k) => differences((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${at}.${k}`));
}

const parts = ['fillet-chamfer-equals-wall', 'old-versions/v17-hole', 'old-versions/v18-sweep', 'old-versions/v15-shell'];
it.each(parts)('rebuilds %s as WASM does', async (name) => {
  const bytes = new Uint8Array(readFileSync(`tests/fixtures/${name}.3dbx`));
  const { doc, blobs } = await readComponentFile(bytes, '');
  await engine.call('setBlobs', ...[...blobs].flat());
  await solver.fresh();
  const wasm = new Regenerator(kernel, solver, blobs).rebuild(doc);
  const native = (await engine.call('rebuild', { seq: 1, doc })) as RebuildPayload;
  expect(native.features.map((f) => [f.id, f.status])).toEqual(wasm.features.map((f) => [f.id, f.status]));
  expect(wasm.body, 'a part without a body proves nothing').toBeTruthy();
  expect(native.faceNames).toEqual(wasm.body!.names.faces);
  expect(native.edgeNames).toEqual(wasm.body!.names.edges);
  expect(differences(native.faceFingerprints, wasm.body!.topology.faces.map((_, i) => faceFingerprint(wasm.body!.topology, i)))).toEqual([]);
  expect(native.sketchGeometry).toBeInstanceOf(Map);
  expect(native.mesh!.positions).toBeInstanceOf(Float32Array);
  expect(native.mesh!.indices.length).toBeGreaterThan(0);
  expect(native.mass!.volume).toBeCloseTo(kernel.massProps(wasm.body!.shape).volume, 6);
});

it('builds a part for a drawing, saying the stages, and projects it', async () => {
  const bytes = new Uint8Array(readFileSync('tests/fixtures/old-versions/v17-hole.3dbx'));
  const built = (await engine.call('buildPart', 'k', bytes)) as { mesh: { positions: Float32Array } | null };
  expect(built.mesh!.positions.length).toBeGreaterThan(0);
  expect(engine.progress.length).toBeGreaterThan(0);
  const axes = { dir: [0, 0, -1], up: [0, 1, 0] };
  const pose = { position: [0, 0, 0], rotation: [0, 0, 0, 1] };
  const views = (await engine.call('drawingViews', [{ parts: [{ part: 'k', mirrored: false, pose }], axes }])) as { lines?: unknown; error?: string }[];
  expect(views[0]!.error).toBeUndefined();
  expect(views[0]!.lines).toBeTruthy();
});

it('answers on its state only while it has the part and the rebuild asked about', async () => {
  const bytes = new Uint8Array(readFileSync('tests/fixtures/old-versions/v17-hole.3dbx'));
  const { doc } = await readComponentFile(bytes, '');
  const request = [{ parts: [{ part: 's', mirrored: false, pose: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } }], axes: { dir: [0, 0, -1], up: [0, 1, 0] } }];
  await expect(engine.call('onState', ['s'], null, 'drawingViews', request)).rejects.toThrow('any more');
  expect(await engine.call('forState', 'buildPart', 's', bytes, null)).toBe(true);
  expect(await engine.call('onState', ['s'], null, 'drawingViews', request)).toEqual([expect.objectContaining({ lines: expect.anything() })]);
  expect(await engine.call('forState', 'rebuild', { seq: 41, doc })).toBe(true);
  expect(await engine.call('onState', [], 41, 'analyzeThickness', {})).toBeTruthy();
  await expect(engine.call('onState', [], 40, 'analyzeThickness', {})).rejects.toThrow('any more');
  await engine.call('retainParts', []);
  await expect(engine.call('onState', ['s'], null, 'drawingViews', request)).rejects.toThrow('any more');
});

it('refuses an unknown method and keeps its channel clean', async () => {
  await expect(engine.call('noSuchMethod')).rejects.toThrow('noSuchMethod');
  await expect(engine.call('constructor')).rejects.toThrow('constructor');
  await expect(engine.call('setLocale', 'xx')).rejects.toThrow('locale');
  await engine.call('stdoutProbe');
  expect(engine.errors.join('')).toContain('printed by JavaScript');
  const echo = (await engine.call('echoBlobs', new Float64Array([1.5, 2.5]), new Map([['a', new Uint8Array([7])]]), undefined)) as unknown[];
  expect(echo).toEqual([new Float64Array([1.5, 2.5]), new Map([['a', new Uint8Array([7])]]), undefined]);
});
