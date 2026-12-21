/**
 * M2 day-1 probe (roadmap §4 M2 前置探針): can the native MSVC OCCT (`BinTools::Read` / `Write`)
 * read the binary B-rep bytes the WASM kernel writes, and does a round trip keep the shape?
 *
 * Sample set (all meshed before writing, so triangulations are part of the stream):
 * - a block, a boss with a torus fillet, a B-spline prism, a boolean fuse (sewn faces with shared edges),
 * - a sphere and a torus run through `Kernel.seamless`, so closed faces are split into two pieces.
 *
 * For each sample the probe checks WASM → native read, native write → WASM read, and one more
 * WASM write → native read hop: volume, area, centroid and topology counts within 1e-9, triangulation
 * counts identical. A missing native probe binary is a hard failure (no skip; AGENTS.md §3.3).
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { Kernel, type ShapeId } from '@3db/kernel';
import { Arena } from '../../packages/kernel/src/occt';

const ROOT = resolve(import.meta.dirname, '../..');
const WASM_TOL = 1e-9;

interface NativeReport {
  ok: boolean;
  error?: string;
  bytesIn?: number;
  bytesOut?: number;
  valid?: boolean;
  volume?: number;
  area?: number;
  center?: [number, number, number];
  solids?: number;
  shells?: number;
  faces?: number;
  edges?: number;
  vertices?: number;
  facesTotal?: number;
  facesMeshed?: number;
  nodes?: number;
  triangles?: number;
}

interface Sample {
  name: string;
  id: ShapeId;
  volume: number;
  area: number;
  center: [number, number, number];
  solids: number;
  faces: number;
  edges: number;
  vertices: number;
  triangles: number;
  nodes: number;
  bytes: Uint8Array;
}

function probeExe(): string {
  for (const profile of ['release', 'debug']) {
    const candidate = join(ROOT, 'native/target', profile, 'examples', process.platform === 'win32' ? 'bintools_probe.exe' : 'bintools_probe');
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('native bintools_probe binary not found: run `cargo build --manifest-path native/Cargo.toml -p craft-kernel --example bintools_probe` first');
}

function runNative(exe: string, work: string, label: string, bytes: Uint8Array): NativeReport {
  const input = join(work, `${label}.in.bin`);
  const output = join(work, `${label}.out.bin`);
  writeFileSync(input, bytes);
  const res = spawnSync(exe, [input, output], {
    cwd: join(ROOT, 'native/target', exe.includes(`${join('target', 'release')}`) ? 'release' : 'debug'),
    encoding: 'utf8',
    timeout: 60_000,
  });
  if (res.error) throw res.error;
  let report: NativeReport;
  try {
    report = JSON.parse(res.stdout.trim()) as NativeReport;
  } catch {
    throw new Error(`native probe gave no JSON (exit ${res.status}): stdout=${JSON.stringify(res.stdout)} stderr=${JSON.stringify(res.stderr)}`);
  }
  if (res.status !== 0 || !report.ok) throw new Error(`native probe failed for ${label}: ${JSON.stringify(report)} stderr=${res.stderr}`);
  (report as NativeReport & { outBytes: Uint8Array }).outBytes = new Uint8Array(readFileSync(output));
  return report;
}

function summarize(kernel: Kernel, id: ShapeId): Omit<Sample, 'name' | 'bytes'> {
  const mass = kernel.massProps(id, { adaptive: false });
  const topo = kernel.topology(id);
  const mesh = kernel.mesh(id, { tolerance: 0.2, angular: 0.4 });
  return {
    id,
    volume: mass.volume,
    area: mass.area,
    center: mass.center as [number, number, number],
    solids: kernel.solidCount(id),
    faces: topo.faces.length,
    edges: topo.edges.length,
    vertices: topo.vertices.length,
    triangles: mesh.indices.length / 3,
    nodes: mesh.positions.length / 3,
  };
}

function seamlessCopy(kernel: Kernel, id: ShapeId): ShapeId {
  const arena = new Arena();
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const k = kernel as unknown as { seamless(id: ShapeId, arena: Arena): { shape: { Oriented(o: unknown): unknown; Orientation(): unknown } }; put(shape: unknown): ShapeId };
    const cut = k.seamless(id, arena);
    const chosen = cut.shape.Oriented(cut.shape.Orientation());
    return k.put(chosen);
  } finally {
    arena.dispose();
  }
}

/** Counts triangulations stored on the shape's faces in WASM without meshing or cleaning (same as native triangulation_counts). */
function wasmTriangulationCounts(kernel: Kernel, id: ShapeId): { faces: number; meshedFaces: number; nodes: number; triangles: number } {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const k = kernel as unknown as { oc: any; get(id: ShapeId): unknown };
  const oc = k.oc;
  const shape = k.get(id);
  const arena = new Arena();
  try {
    const out = { faces: 0, meshedFaces: 0, nodes: 0, triangles: 0 };
    for (const ex = arena.own(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) {
      out.faces++;
      const face = arena.own(oc.TopoDS.Face(ex.Current()));
      const loc = arena.own(new oc.TopLoc_Location());
      const tri = oc.BRep_Tool.Triangulation(face, loc, 0);
      if (!tri) continue;
      arena.own(tri);
      out.meshedFaces++;
      out.nodes += tri.NbNodes();
      out.triangles += tri.NbTriangles();
    }
    return out;
  } finally {
    arena.dispose();
  }
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

describe('M2 day-1 BinTools cross-engine interop probe', () => {
  it('WASM ↔ native binary B-rep keeps geometry, topology and triangulation', async () => {
    const kernel = await Kernel.load();
    const exe = probeExe();
    const work = mkdtempSync(join(tmpdir(), 'bintools-interop-'));
    const owned: ShapeId[] = [];
    const own = (id: ShapeId) => {
      owned.push(id);
      return id;
    };
    try {
      const XY = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
      const L = (a: number[], b: number[], source: string) => ({ kind: 'line', a, b, source });
      const poly = (pts: number[][]) => ({ outer: pts.map((a, i, p) => L(a, p[(i + 1) % pts.length]!, `e${i}`)), holes: [] });
      const circle = (cx: number, cy: number, r: number) => ({ outer: [{ kind: 'circle', c: [cx, cy], r, source: 'c' }], holes: [] });
      const disc = (r: number, h: number) => kernel.extrude(XY as never, [circle(0, 0, r)] as never, [0, 0, h]).shape;

      const shapes: { name: string; id: ShapeId; note: string }[] = [];

      const block = own(kernel.extrude(XY as never, [poly([[0, 0], [40, 0], [40, 30], [0, 30]])] as never, [0, 0, 12]).shape);
      shapes.push({ name: 'block', id: block, note: 'planes, triangulation' });

      const rawDisc = own(disc(15, 8));
      const rim = kernel.topology(rawDisc).edges.flatMap((e, i) => (e.geometry?.type === 'circle' && Math.abs(e.mid[2] - 8) < 1e-9 ? [i] : []));
      const filleted = own(kernel.fillet(rawDisc, rim, 2).shape);
      shapes.push({ name: 'filleted-disc', id: filleted, note: 'torus fillet face' });

      const splineProfile = {
        outer: [
          L([0, 0], [30, 0], 'a'),
          L([30, 0], [30, 20], 'b'),
          { kind: 'spline', points: [[30, 20], [14, 28], [0, 20]], source: 'c' },
          L([0, 20], [0, 0], 'd'),
        ],
        holes: [],
      };
      const spline = own(kernel.extrude(XY as never, [splineProfile] as never, [0, 0, 8]).shape);
      shapes.push({ name: 'spline-prism', id: spline, note: 'B-spline wall' });

      const block2 = own(kernel.extrude({ ...XY, origin: [20, 15, 0] } as never, [poly([[0, 0], [30, 0], [30, 20], [0, 20]])] as never, [0, 0, 12]).shape);
      const fused = own(kernel.boolean('fuse', block, block2).shape);
      shapes.push({ name: 'fused-blocks', id: fused, note: 'boolean fuse, sewn faces' });

      const halfDisc = { outer: [L([0, -9], [0, 9], 'a'), { kind: 'arc', c: [0, 0], r: 9, from: [0, 9], to: [0, -9], ccw: false, source: 'b' }], holes: [] };
      const sphere = own(kernel.revolve(XY as never, [halfDisc] as never, { origin: [0, 0, 0], dir: [0, 1, 0] }, 2 * Math.PI).shape);
      const splitSphere = own(seamlessCopy(kernel, sphere));
      expect(kernel.topology(splitSphere).faces.length, 'seamless must split the closed sphere face').toBeGreaterThan(kernel.topology(sphere).faces.length);
      shapes.push({ name: 'split-sphere', id: splitSphere, note: 'seamless split sphere' });

      const torus = own(kernel.revolve(XY as never, [circle(15, 0, 5)] as never, { origin: [0, 0, 0], dir: [0, 1, 0] }, 2 * Math.PI).shape);
      const splitTorus = own(seamlessCopy(kernel, torus));
      expect(kernel.topology(splitTorus).faces.length, 'seamless must split the closed torus face').toBeGreaterThan(kernel.topology(torus).faces.length);
      shapes.push({ name: 'split-torus', id: splitTorus, note: 'seamless split torus' });

      const samples: Sample[] = shapes.map(({ name, id }) => {
        const info = summarize(kernel, id);
        return { ...info, name, bytes: kernel.shapeBytes(id) };
      });

      const report: Record<string, unknown>[] = [];
      const max = { volume: 0, area: 0, center: 0 };
      const checkAgainst = (native: NativeReport, ref: Omit<Sample, 'name' | 'bytes'>, label: string) => {
        expect(native.valid, `${label}: native validity`).toBe(true);
        const dv = Math.abs(native.volume! - ref.volume);
        const da = Math.abs(native.area! - ref.area);
        const dc = Math.max(...native.center!.map((c, i) => Math.abs(c - ref.center[i]!)));
        max.volume = Math.max(max.volume, dv);
        max.area = Math.max(max.area, da);
        max.center = Math.max(max.center, dc);
        expect(dv, `${label}: volume diff ${dv}`).toBeLessThanOrEqual(WASM_TOL);
        expect(da, `${label}: area diff ${da}`).toBeLessThanOrEqual(WASM_TOL);
        expect(dc, `${label}: center diff ${dc}`).toBeLessThanOrEqual(WASM_TOL);
        expect(native.solids, `${label}: solids`).toBe(ref.solids);
        expect(native.facesTotal, `${label}: faces`).toBe(ref.faces);
        expect(native.edges, `${label}: edges`).toBe(ref.edges);
        expect(native.vertices, `${label}: vertices`).toBe(ref.vertices);
        expect(native.triangles, `${label}: triangles`).toBe(ref.triangles);
        expect(native.nodes, `${label}: nodes`).toBe(ref.nodes);
      };

      for (const s of samples) {
        // Hop 1: WASM writes bytes → native reads, measures and writes back.
        const hop1 = runNative(exe, work, `${s.name}-hop1`, s.bytes);
        checkAgainst(hop1, s, `${s.name} hop1 (WASM→native)`);
        const out1 = (hop1 as NativeReport & { outBytes: Uint8Array }).outBytes;
        duplicateAssert(hop1.bytesOut! > 0);

        // Hop 2: native bytes → WASM reads, measures and writes again.
        const wasmRound = kernel.shapeFromBytes(out1);
        try {
          expect(kernel.isValid(wasmRound), `${s.name} hop2: WASM read validity`).toBe(true);
          // Direct count before Kernel.mesh (which cleans and re-meshes faces with unknown mesh fineness).
          const triRound = wasmTriangulationCounts(kernel, wasmRound);
          expect(triRound.faces, `${s.name} hop2: WASM faces with triangulation`).toBe(s.faces);
          expect(triRound.meshedFaces, `${s.name} hop2: WASM meshed faces`).toBe(s.faces);
          expect(triRound.nodes, `${s.name} hop2: WASM nodes preserved`).toBe(s.nodes);
          expect(triRound.triangles, `${s.name} hop2: WASM triangles preserved`).toBe(s.triangles);
          const back = summarize(kernel, wasmRound);
          expect(Math.abs(back.volume - s.volume), `${s.name} hop2: WASM volume`).toBeLessThanOrEqual(WASM_TOL);
          expect(Math.abs(back.area - s.area), `${s.name} hop2: WASM area`).toBeLessThanOrEqual(WASM_TOL);
          for (let i = 0; i < 3; i++) expect(Math.abs(back.center[i]! - s.center[i]!), `${s.name} hop2: WASM center[${i}]`).toBeLessThanOrEqual(WASM_TOL);
          expect(back.solids, `${s.name} hop2: WASM solids`).toBe(s.solids);
          expect(back.faces, `${s.name} hop2: WASM faces`).toBe(s.faces);
          expect(back.edges, `${s.name} hop2: WASM edges`).toBe(s.edges);
          expect(back.vertices, `${s.name} hop2: WASM vertices`).toBe(s.vertices);
          const wasmBytesAgain = kernel.shapeBytes(wasmRound);

          // Hop 3: WASM writes the re-read shape → native reads again; triangulations must still be there.
          const hop3 = runNative(exe, work, `${s.name}-hop3`, wasmBytesAgain);
          checkAgainst(hop3, s, `${s.name} hop3 (WASM→native again)`);

          report.push({
            name: s.name,
            bytes: s.bytes.length,
            bytesNative: hop1.bytesOut,
            bytesWasmRound: wasmBytesAgain.length,
            bytesNativeIdentical: bytesEqual(s.bytes, out1),
            bytesWasmRoundIdentical: bytesEqual(out1, wasmBytesAgain),
            volumes: [s.volume, hop1.volume, back.volume, hop3.volume],
            areas: [s.area, hop1.area, back.area, hop3.area],
            topology: { solids: s.solids, faces: s.faces, edges: s.edges, vertices: s.vertices },
            triangles: [s.triangles, hop1.triangles, hop3.triangles],
            nodes: [s.nodes, hop1.nodes, hop3.nodes],
          });
        } finally {
          kernel.release(wasmRound);
        }
      }

      const summary = {
        probe: 'BinTools WASM ↔ native interop',
        wasmOcct: 'libcascade 3.0.2 (OCCT 8.0.1)',
        tolerance: WASM_TOL,
        maxDiff: max,
        samples: report,
      };
      // Vitest hides console.log on passing tests (DEV_LOG 2026-11-26); write the report to a file as well.
      const reportPath = join(ROOT, 'out', 'bintools-probe.json');
      mkdirSync(join(ROOT, 'out'), { recursive: true });
      writeFileSync(reportPath, JSON.stringify(summary, null, 2));
      expect(JSON.parse(readFileSync(reportPath, 'utf8')).samples.length).toBe(samples.length);
      console.log(JSON.stringify(summary, null, 2));
    } finally {
      for (const id of owned) kernel.release(id);
      rmSync(work, { recursive: true, force: true });
    }
  });
});

function duplicateAssert(condition: boolean): void {
  expect(condition).toBe(true);
}
