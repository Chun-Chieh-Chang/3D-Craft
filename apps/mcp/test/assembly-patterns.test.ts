/**
 * Assemblies with component patterns and mirrors over MCP (ADR 0305). The parts are unions of boxes, so every truth is worked out here from their
 * sizes and from matrices written out from each pattern's definition, not with the product's pattern code: where each copy is, the volume and the box
 * of the whole, which pairs share volume, what the STEP file holds when it is read again, and where a copy meets something in a motion study.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyAssemblyCommand, AssemblyHistory, createEmptyAssembly, createEmptyPart, DocHistory, type AssemblyCommand, type AssemblyDoc, type ComponentPattern, type Id, type PartDoc, type Pose, type Vec3 } from '@3db/model';
import { readDocumentFile, writeAssemblyFile, writePartFile } from '@3db/io';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { Regenerator } from '@3db/regen';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { copyCount, MAX_ASSEMBLY_PLACED, subsetProblems } from '../src/assemblySession';
import { LiveBridge } from '../src/bridge';
import { AiBridge } from '../../web/src/state/aiBridge';
import { build, extrude, front, rectangle, sketch } from '../../../tests/phase1/builders';

// ---- matrices (row-major 3×4) and boxes, by hand
type M = number[];
const apply = (m: M, p: readonly number[], w = 1): Vec3 => [0, 1, 2].map((r) => m[4 * r]! * p[0]! + m[4 * r + 1]! * p[1]! + m[4 * r + 2]! * p[2]! + w * m[4 * r + 3]!) as Vec3;
const mul = (a: M, b: M): M => {
  const out: M = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) out.push(a[4 * r]! * b[c]! + a[4 * r + 1]! * b[4 + c]! + a[4 * r + 2]! * b[8 + c]! + (c === 3 ? a[4 * r + 3]! : 0));
  return out;
};
const shift = (v: readonly number[]): M => [1, 0, 0, v[0]!, 0, 1, 0, v[1]!, 0, 0, 1, v[2]!];
/** A turn by `t` about the line through `o` along the unit `d` (Rodrigues). */
const turnAbout = (o: readonly number[], d: readonly number[], t: number): M => {
  const [c, s] = [Math.cos(t), Math.sin(t)];
  const [x, y, z] = d as Vec3;
  const k = 1 - c;
  const r: M = [c + x * x * k, x * y * k - z * s, x * z * k + y * s, 0, y * x * k + z * s, c + y * y * k, y * z * k - x * s, 0, z * x * k - y * s, z * y * k + x * s, c + z * z * k, 0];
  const q = apply(r, o);
  return mul(shift([o[0]! - q[0], o[1]! - q[1], o[2]! - q[2]]), r);
};
const matrixOf = ({ position: [px, py, pz], rotation: [x, y, z, w] }: Pose): M =>
  [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), px, 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), py, 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), pz];
const REFLECT: Record<string, M> = { 'plane:right': [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], 'plane:top': [1, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1, 0], 'plane:front': [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0] };
const DIR: Record<'x' | 'y' | 'z', Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };

interface Box { lo: Vec3; hi: Vec3 }
/** `ell` is no mirror image of itself; its two boxes only share a face, so its volume is theirs together: 240 + 36. */
const BOXES: Record<string, Box[]> = {
  ell: [{ lo: [0, 0, 0], hi: [12, 4, 5] }, { lo: [0, -6, 0], hi: [3, 0, 2] }],
  block: [{ lo: [-3, -2, 0], hi: [3, 2, 4] }],
};
const volumeOf = (part: string) => BOXES[part]!.reduce((v, b) => v + (b.hi[0] - b.lo[0]) * (b.hi[1] - b.lo[1]) * (b.hi[2] - b.lo[2]), 0);
const cornersOf = (b: Box): Vec3[] => [0, 1, 2, 3, 4, 5, 6, 7].map((i) => [i & 1 ? b.hi[0] : b.lo[0], i & 2 ? b.hi[1] : b.lo[1], i & 4 ? b.hi[2] : b.lo[2]]);
const partOf = (boxes: Box[]): PartDoc =>
  build(...boxes.flatMap((b, i) => [sketch(`s${i}`, front, rectangle(`r${i}`, b.lo[0], b.lo[1], b.hi[0] - b.lo[0], b.hi[1] - b.lo[1])), extrude(`e${i}`, `s${i}`, 'boss', { type: 'blind', depth: String(b.hi[2]) })]));
/** How far two boxes are apart along the best of their fifteen separating axes: below 0, how deep the one is in the other. */
function gap(m: M, a: Box, n: M, b: Box): number {
  const side = (t: M, q: Box) => ({ mid: apply(t, [0, 1, 2].map((k) => (q.lo[k]! + q.hi[k]!) / 2)), axes: [0, 1, 2].map((c) => [t[c]!, t[4 + c]!, t[8 + c]!] as Vec3), half: [0, 1, 2].map((k) => (q.hi[k]! - q.lo[k]!) / 2) });
  const [p, q] = [side(m, a), side(n, b)];
  const dot = (u: Vec3, v: Vec3) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  const cross = (u: Vec3, v: Vec3): Vec3 => [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
  const d = [0, 1, 2].map((k) => q.mid[k]! - p.mid[k]!) as Vec3;
  let best = -Infinity;
  for (const raw of [...p.axes, ...q.axes, ...p.axes.flatMap((u) => q.axes.map((v) => cross(u, v)))]) {
    const l = Math.hypot(...raw);
    if (l < 1e-6) continue;
    const u = raw.map((v) => v / l) as Vec3;
    const reach = (s: typeof p) => s.axes.reduce((r, v, k) => r + s.half[k]! * Math.abs(dot(v, u)), 0);
    best = Math.max(best, Math.abs(dot(d, u)) - reach(p) - reach(q));
  }
  return best;
}
/** A placed part by hand: which part, and the matrix that takes its own coordinates (of a mirror: the unmirrored part's) to the assembly. */
type Truth = Map<string, { part: string; m: M }>;
const boxOfAll = (truth: Truth): { min: Vec3; max: Vec3 } => {
  const all = [...truth.values()].flatMap(({ part, m }) => BOXES[part]!.flatMap(cornersOf).map((c) => apply(m, c)));
  return { min: [0, 1, 2].map((k) => Math.min(...all.map((c) => c[k]!))) as Vec3, max: [0, 1, 2].map((k) => Math.max(...all.map((c) => c[k]!))) as Vec3 };
};

let root: string;
let session: CadSession;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), '3db-mcp-patterns-'));
  session = await CadSession.create({ root, locale: 'en' });
  for (const [name, boxes] of Object.entries(BOXES)) await writeFile(join(root, `${name}.3dbx`), await writePartFile(partOf(boxes)));
});
afterAll(async () => {
  session?.dispose();
  if (root) await rm(root, { recursive: true, force: true });
});

const text = (result: CallToolResult) => (result.content[0] as { text: string }).text;
const data = (result: CallToolResult) => {
  expect(result.isError, text(result)).toBeFalsy();
  return JSON.parse(text(result));
};
const call = (name: string, args = {}) => callTool(session, name, args);
const at = (position: Vec3, rotation: Pose['rotation'] = [0, 0, 0, 1]): Pose => ({ position, rotation });

/** An assembly of [id, part, placement, fixed], with the commands after them. */
function assembly(puts: [Id, string, Pose, boolean][], ...then: AssemblyCommand[]): AssemblyDoc {
  let doc = createEmptyAssembly();
  for (const [id, part, placement, fixed] of puts) {
    const known = doc.files.some((f) => f.id === part);
    const instance = 1 + doc.components.filter((c) => c.file === part).length;
    doc = applyAssemblyCommand(doc, { type: 'insertComponent', ...(known ? {} : { file: { id: part, path: `${part}.3dbx` } }), component: { id, file: part, instance, fixed, placement } });
  }
  for (const command of then) doc = applyAssemblyCommand(doc, command);
  return doc;
}
const pattern = (p: ComponentPattern): AssemblyCommand => ({ type: 'insertPattern', pattern: p });
let files = 0;
async function open(doc: AssemblyDoc) {
  const path = `a${++files}.3dba`;
  await writeFile(join(root, path), await writeAssemblyFile(doc));
  return { path, result: await call('assembly_open', { path }) };
}

interface Reported { components: { id: string; file: string; pose: Pose }[]; patterns?: { id: string; count: number; problem?: string; copies: { id: string; pose: Pose; mirrored?: boolean }[] }[] }
/** The places a report gives, each as the matrix it means (a mirrored copy: the part reflected in its own x = 0 plane, then the pose). */
const reportedPlaces = (r: Reported) =>
  new Map([...r.components.map((c) => [c.id, matrixOf(c.pose)] as const), ...(r.patterns ?? []).flatMap((p) => p.copies.map((c) => [c.id, c.mirrored ? mul(matrixOf(c.pose), REFLECT['plane:right']!) : matrixOf(c.pose)] as const))]);
function expectPlaces(got: Map<string, M>, truth: Truth, tolerance = 1e-9) {
  expect([...got.keys()].sort()).toEqual([...truth.keys()].sort());
  for (const [id, { m }] of truth) got.get(id)!.forEach((v, i) => expect(Math.abs(v - m[i]!), `${id}[${i}]`).toBeLessThan(tolerance));
}

/** Every part of a STEP file read again: its volume and box where the file puts it. */
async function readStep(path: string) {
  const { kernel } = await session.assemblyGeometry();
  const contents = kernel.readAssemblyStep(await readFile(join(root, path)));
  try {
    const top = contents.prototypes[contents.root]!;
    return top.children!.map((c) => {
      const proto = contents.prototypes[c.prototype]!;
      const r = c.rotation;
      const placed = kernel.located(proto.shape!, [r[0]!, r[1]!, r[2]!, c.translation[0]!, r[3]!, r[4]!, r[5]!, c.translation[1]!, r[6]!, r[7]!, r[8]!, c.translation[2]!]);
      const [box, volume] = [kernel.extent(placed), kernel.massProps(placed).volume];
      kernel.release(placed);
      return { product: proto.name!, box, volume };
    });
  } finally {
    for (const p of contents.prototypes) if (p.shape) kernel.release(p.shape);
  }
}
/** The file holds exactly the parts of `truth`: as many solids, each with a part's volume where that part is. */
async function expectStep(path: string, truth: Truth) {
  const solids = await readStep(path);
  expect(solids).toHaveLength(truth.size);
  const left = [...solids];
  for (const [id, place] of truth) {
    const box = boxOfAll(new Map([[id, place]]));
    const i = left.findIndex((s) => Math.abs(s.volume - volumeOf(place.part)) < 1e-6 && [0, 1, 2].every((k) => Math.abs(s.box.min[k]! - box.min[k]!) < 1e-5 && Math.abs(s.box.max[k]! - box.max[k]!) < 1e-5));
    expect(i, `${id} is in the file at ${JSON.stringify(box)}`).toBeGreaterThanOrEqual(0);
    left.splice(i, 1);
  }
}

const GRID: ComponentPattern = { id: 'pattern1', name: 'Grid', kind: 'linear', seed: 'ell1', axis1: { kind: 'axis', axis: 'x' }, count1: 3, spacing1: '20', axis2: { kind: 'axis', axis: 'y' }, count2: 2, spacing2: '15', flip2: true, skip: ['2x2'] };
const RING: ComponentPattern = { id: 'pattern2', name: 'Ring', kind: 'circular', seed: 'ell1', axis1: { kind: 'ref', ref: { component: 'post', ref: { kind: 'datum', name: 'plane:right' } } }, count1: 4, spacing1: '360', equal: true };
const MIRROR: ComponentPattern = { id: 'pattern3', name: 'Mirror', kind: 'mirror', seed: 'ell1', plane: 'plane:right' };
const SEED = at([5, 30, 0]);
const POST = at([0, 0, 40], [0, 0, Math.sin(Math.PI / 12), Math.cos(Math.PI / 12)]); // turned 30° about z: its x axis is (cos 30°, sin 30°, 0)
const threeKinds = () => assembly([['post', 'block', POST, true], ['ell1', 'ell', SEED, true]], pattern(GRID), pattern(RING), pattern(MIRROR));
function threeKindsTruth(): Truth {
  const seed = matrixOf(SEED);
  const ell = (m: M) => ({ part: 'ell', m });
  const truth: Truth = new Map([['post', { part: 'block', m: matrixOf(POST) }], ['ell1', ell(seed)]]);
  for (const [label, v] of [['2x1', [20, 0, 0]], ['3x1', [40, 0, 0]], ['1x2', [0, -15, 0]], ['3x2', [40, -15, 0]]] as const) truth.set(`ell1@pattern1#${label}`, ell(mul(shift(v), seed)));
  for (const i of [1, 2, 3]) truth.set(`ell1@pattern2#${i + 1}`, ell(mul(turnAbout(POST.position, [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), 0], (i * Math.PI) / 2), seed)));
  truth.set('ell1@pattern3', ell(mul(REFLECT['plane:right']!, seed)));
  return truth;
}

describe('patterns and mirrors over MCP (ADR 0305)', () => {
  it('opens, counts and places every copy, and keeps the patterns through saving and opening again', async () => {
    const doc = threeKinds();
    const truth = threeKindsTruth();
    const opened = data((await open(doc)).result);
    expect(opened).toMatchObject({ opened: true, valid: true });
    expect(opened.patterns.map((p: { id: string; count: number }) => [p.id, p.count])).toEqual([['pattern1', 4], ['pattern2', 3], ['pattern3', 1]]);
    expect(copyCount(doc)).toBe(8);
    expectPlaces(reportedPlaces(opened), truth);

    const seen = data(await call('assembly_inspect'));
    expectPlaces(reportedPlaces(seen), truth);
    expect(seen.totals).toMatchObject({ parts: 10, copies: 8 });
    expect(seen.totals.volume).toBeCloseTo(96 + 9 * 276, 6);
    const box = boxOfAll(truth);
    for (const k of [0, 1, 2]) {
      expect(seen.totals.box.min[k]).toBeCloseTo(box.min[k]!, 5);
      expect(seen.totals.box.max[k]).toBeCloseTo(box.max[k]!, 5);
    }

    await mkdir(join(root, 'kept'));
    data(await call('assembly_save', { path: 'kept/three.3dba' }));
    const back = await readDocumentFile(await readFile(join(root, 'kept/three.3dba')));
    if (back.kind !== 'assembly') throw new Error('expected an assembly');
    expect(back.doc.patterns).toEqual([GRID, RING, MIRROR]);
    expect(back.doc.components).toEqual(doc.components);
    expect(reportedPlaces(data(await call('assembly_open', { path: 'kept/three.3dba' })))).toEqual(reportedPlaces(opened));
  });

  it('writes every copy to the STEP file and the parts list', async () => {
    data((await open(threeKinds())).result);
    const step = data(await call('assembly_export', { path: 'three.step', format: 'step' }));
    // three products: the block, the ell and its mirror image; ten uses of them
    expect(step).toMatchObject({ parts: 3, instances: 10, warnings: [] });
    const truth = threeKindsTruth();
    await expectStep('three.step', truth);
    const solids = await readStep('three.step');
    expect(solids.map((s) => s.product).sort()).toEqual(['block', ...Array(8).fill('ell'), 'ell (mirrored)'].sort());
    expect(solids.reduce((v, s) => v + s.volume, 0)).toBeCloseTo(96 + 9 * 276, 5);
    const bom = data(await call('assembly_export', { path: 'three.csv', format: 'bom_csv' }));
    expect(bom.rows).toHaveLength(3);
    expect(Object.fromEntries(bom.rows.map((r: { name: string; qty: number }) => [r.name, r.qty]))).toEqual({ block: 1, ell: 8, 'ell (mirrored)': 1 });
  });

  it('draws the copies and finds what they share', async () => {
    // three blocks 6 wide, 7 apart in x: 6 + 14 = 20 wide and 4 high from the front. The last is 1 mm into a wall 6 wide at x 19 (16 … 22)
    const row: ComponentPattern = { id: 'pattern1', name: 'Row', kind: 'linear', seed: 'b', axis1: { kind: 'axis', axis: 'x' }, count1: 3, spacing1: '7' };
    data((await open(assembly([['b', 'block', at([0, 0, 0]), true]], pattern(row)))).result);
    const reply = await call('assembly_inspect', { preview: { view: 'front', size: 432 }, interference: true });
    expect(data(reply).interference).toMatchObject({ status: 'clear', overlaps: [] });
    const png = Buffer.from((reply.content[1] as { data: string }).data, 'base64');
    // 16 px of margin round the picture: 400 px are 20 mm, so 4 mm are 80 px (a pixel or two for the edges' width)
    expect(Math.abs(png.readUInt32BE(16) - 432)).toBeLessThanOrEqual(3);
    expect(Math.abs(png.readUInt32BE(20) - 112)).toBeLessThanOrEqual(3);

    data(await call('assembly_new'));
    data((await open(assembly([['b', 'block', at([0, 0, 0]), true], ['wall', 'block', at([19, 0, 0]), true]], pattern(row)))).result);
    const hit = data(await call('assembly_inspect', { interference: true })).interference;
    expect(hit).toMatchObject({ status: 'overlap', unknown: [], failed: [] });
    expect(hit.unchecked).toBeUndefined();
    expect(hit.overlaps.map((o: { a: string; b: string }) => [o.a, o.b].sort())).toEqual([['b@pattern1#3', 'wall']]);
    expect(hit.overlaps[0].volume).toBeCloseTo(1 * 4 * 4, 6);
  });

  it('stops a motion study where a copy touches, and names the copy', async () => {
    const lift = (seedX: number, p: ComponentPattern) =>
      assembly(
        [['base', 'block', at([0, 200, 0]), true], ['mover', 'block', at([seedX, 0, 10]), false], ['stop', 'block', at([20, 0, 50]), true]],
        { type: 'insertMate', mate: { id: 'rise', name: 'Rise', type: 'distance', value: '10', align: 'aligned', suppressed: false, a: { component: 'base', ref: { kind: 'datum', name: 'plane:front' } }, b: { component: 'mover', ref: { kind: 'datum', name: 'plane:front' } } } },
        pattern(p),
        { type: 'insertMotion', motion: { id: 'm', name: 'Up', driver: { kind: 'mate', mate: 'rise' }, from: '10', to: '70', suppressed: false } },
      );
    const cases: [number, ComponentPattern, string][] = [
      [0, { id: 'pattern1', name: 'Row', kind: 'linear', seed: 'mover', axis1: { kind: 'axis', axis: 'x' }, count1: 3, spacing1: '20' }, 'mover@pattern1#2'],
      [-20, { id: 'pattern1', name: 'Mirror', kind: 'mirror', seed: 'mover', plane: 'plane:right' }, 'mover@pattern1'],
      [-20, { id: 'pattern1', name: 'Ring', kind: 'circular', seed: 'mover', axis1: { kind: 'axis', axis: 'z' }, count1: 2, spacing1: '180', equal: false }, 'mover@pattern1#2'],
    ];
    for (const [x, p, copy] of cases) {
      const doc = lift(x, p);
      data((await open(doc)).result);
      const { motion } = data(await call('assembly_inspect', { motion: 'm' }));
      // the copy is under the stop, whose underside is at 50; it is 4 high, and the seed never comes near
      expect(motion.stop.reason, copy).toBe('contact');
      expect([motion.stop.a, motion.stop.b].sort()).toEqual([copy, 'stop']);
      expect(motion.stop.value).toBeLessThanOrEqual(46 + 1e-6);
      expect(motion.stop.value).toBeGreaterThan(46 - 0.02);
      expect(motion).toMatchObject({ unknown: [] });
      expect(motion.unchecked).toBeUndefined();
      // the same study without the pattern goes all the way: it is the copy that was seen
      data((await open(applyAssemblyCommand(doc, { type: 'deletePatterns', patternIds: ['pattern1'] }))).result);
      expect(data(await call('assembly_inspect', { motion: 'm' })).motion.stop).toEqual({ reason: 'done' });
    }
  });

  it('moves the copies when a batch moves the seed or the component the direction is on, and leaves the pattern as it was', async () => {
    data((await open(threeKinds())).result);
    const moved = data(await call('assembly_apply_commands', { commands: [{ type: 'setPlacements', placements: [{ componentId: 'ell1', placement: at([1, 2, 3]) }, { componentId: 'post', placement: at([0, 0, 0]) }] }] }));
    const places = reportedPlaces(moved);
    const seed = matrixOf(at([1, 2, 3]));
    for (const [id, m] of [['ell1@pattern1#3x2', mul(shift([40, -15, 0]), seed)], ['ell1@pattern2#2', mul(turnAbout([0, 0, 0], [1, 0, 0], Math.PI / 2), seed)], ['ell1@pattern3', mul(REFLECT['plane:right']!, seed)]] as const) {
      places.get(id)!.forEach((v, i) => expect(v, `${id}[${i}]`).toBeCloseTo(m[i]!, 9));
    }
    data(await call('assembly_save', { path: 'moved.3dba' }));
    const back = await readDocumentFile(await readFile(join(root, 'moved.3dba')));
    expect(back.kind === 'assembly' && back.doc.patterns).toEqual([GRID, RING, MIRROR]);
  });

  it('takes a direction from a face, a straight edge and a hole, where their component is', async () => {
    // the block turned 30° about z: the normal of its x = 3 face, and its edges along its own x, are (cos 30°, sin 30°, 0)
    const u: Vec3 = [Math.cos(Math.PI / 6), Math.sin(Math.PI / 6), 0];
    const { kernel, solver } = await session.assemblyGeometry();
    const regen = new Regenerator(kernel, solver);
    const body = regen.rebuild(partOf(BOXES.block!)).body!;
    const faceName = body.names.faces[body.topology.faces.findIndex((f) => Math.abs(f.center[0] - 3) < 1e-9)]!;
    const edgeName = body.names.edges[body.topology.edges.findIndex((e) => e.geometry?.type === 'line' && Math.abs(e.geometry.dir[0]) > 0.999)]!;
    regen.dispose();
    const along = (id: string, ref: { kind: 'face' | 'edge'; name: string }): ComponentPattern => ({ id, name: id, kind: 'linear', seed: 'ell1', axis1: { kind: 'ref', ref: { component: 'post', ref } }, count1: 2, spacing1: '10' });
    const opened = data((await open(assembly([['post', 'block', POST, true], ['ell1', 'ell', SEED, true]], pattern(along('f', { kind: 'face', name: faceName })), pattern(along('e', { kind: 'edge', name: edgeName }))))).result);
    const places = reportedPlaces(opened);
    const [f, e] = ['ell1@f#2', 'ell1@e#2'].map((id) => { const m = places.get(id)!; return [m[3]! - SEED.position[0], m[7]! - SEED.position[1], m[11]! - SEED.position[2]]; });
    // a face's normal points out of the block; which way an edge runs is the kernel's
    for (const k of [0, 1, 2]) {
      expect(f![k]).toBeCloseTo(10 * u[k]!, 9);
      expect(e![k]! * Math.sign(e![0]!)).toBeCloseTo(10 * u[k]!, 9);
    }

    // half a turn about the plate's hole, which runs along y through x −40, z 0, the plate moved by (7, 5, 0): (x, y, z) goes to (2·(−33) − x, y, −z)
    await writeFile(join(root, 'locating-plate.3dbx'), await readFile(new URL('../../../tests/golden/locating-plate.3dbx', import.meta.url)));
    const half: ComponentPattern = { id: 'h', name: 'h', kind: 'circular', seed: 'ell1', axis1: { kind: 'ref', ref: { component: 'plate', ref: { kind: 'face', name: 'cut1:side:sketch2.ci6' } } }, count1: 2, spacing1: '180', equal: false };
    const turned = reportedPlaces(data((await open(assembly([['plate', 'locating-plate', at([7, 5, 0]), true], ['ell1', 'ell', SEED, true]], pattern(half)))).result)).get('ell1@h#2')!;
    [-1, 0, 0, -66 - 5, 0, 1, 0, 30, 0, 0, -1, 0].forEach((v, i) => expect(turned[i], `[${i}]`).toBeCloseTo(v, 6));
  });

  it('refuses to use a copy as a component, and a component whose id would read as a copy', async () => {
    data((await open(threeKinds())).result);
    const plane = { kind: 'datum', name: 'plane:front' };
    const on = (component: string) => ({ component, ref: plane });
    const before = text(await call('assembly_inspect'));
    for (const commands of [
      [{ type: 'setFixed', componentIds: ['ell1@pattern1#2x1'], value: true }],
      [{ type: 'setPlacements', placements: [{ componentId: 'ell1@pattern3', placement: at([0, 0, 0]) }] }],
      [{ type: 'insertMate', mate: { id: 'm1', name: 'M', type: 'coincident', a: on('post'), b: on('ell1@pattern2#2') } }],
      [{ type: 'insertMotion', motion: { id: 'm1', name: 'M', driver: { kind: 'turn', axis: on('post'), a: on('post'), b: on('ell1@pattern2#2') }, from: '0', to: '10', suppressed: false } }],
    ]) {
      const refused = await call('assembly_apply_commands', { commands });
      expect(refused.isError, commands[0]!.type).toBe(true);
      expect(text(refused), commands[0]!.type).toMatch(/is a copy made by the pattern .* use the component ell1/);
    }
    expect(text(await call('assembly_query_elements', { component: 'ell1@pattern3' }))).toMatch(/is a copy made by the pattern Mirror/);
    expect(data(await call('assembly_query_elements', { component: 'ell1' })).elements.length).toBeGreaterThan(3);
    const named = await call('assembly_apply_commands', { commands: [{ type: 'insertComponent', component: { id: 'ell1@pattern3', file: 'ell', instance: 2, fixed: true, placement: at([0, 0, 0]) } }] });
    expect(named.isError).toBe(true);
    expect(text(named)).toMatch(/contains "@"/);
    // nor can the seed be deleted from under its copies: the tools have no command for it
    expect((await call('assembly_apply_commands', { commands: [{ type: 'deleteComponents', componentIds: ['ell1'] }] })).isError).toBe(true);
    expect(text(await call('assembly_inspect'))).toBe(before);
  });

  it('says so everywhere when a pattern has lost its direction, and writes no file without its copies', async () => {
    const lost: ComponentPattern = { ...GRID, name: 'Lost', axis1: { kind: 'ref', ref: { component: 'post', ref: { kind: 'face', name: 'e0:cap:end#1' } } } }; // the face is e0:cap:end: near enough for a mate, not for the app's patterns
    const doc = assembly(
      [['post', 'block', at([0, 50, 0]), true], ['ell1', 'ell', at([0, 0, 5]), false]],
      { type: 'insertMate', mate: { id: 'rise', name: 'Rise', type: 'distance', value: '5', align: 'aligned', suppressed: false, a: { component: 'post', ref: { kind: 'datum', name: 'plane:front' } }, b: { component: 'ell1', ref: { kind: 'datum', name: 'plane:front' } } } },
      pattern(lost), pattern(MIRROR),
      { type: 'insertMotion', motion: { id: 'm', name: 'Up', driver: { kind: 'mate', mate: 'rise' }, from: '5', to: '6', suppressed: false } },
    );
    const opened = data((await open(doc)).result);
    expect(opened.patterns.map((p: { id: string; count: number }) => [p.id, p.count])).toEqual([['pattern1', 0], ['pattern3', 1]]);
    expect(opened.patterns[0].problem).toBeTruthy();
    expect(opened.patterns[1].problem).toBeUndefined();
    const seen = data(await call('assembly_inspect', { interference: true, motion: 'm' }));
    expect(seen.interference).toMatchObject({ status: 'incomplete', unchecked: ['pattern1'] });
    expect(seen.motion.unchecked).toEqual(['pattern1']);
    const before = await readdir(root);
    for (const args of [{ path: 'lost.step', format: 'step' }, { path: 'lost.csv', format: 'bom_csv' }]) {
      const refused = await call('assembly_export', args);
      expect(refused.isError, args.format).toBe(true);
      expect(text(refused)).toMatch(/pattern Lost has no copies/);
    }
    expect(await readdir(root)).toEqual(before);
  });

  it('counts copies in the size limit, and gives every reason an assembly is refused at once', async () => {
    // one block and its copies: the most there may be, and one more
    const wide = (count1: number) => assembly([['b', 'block', at([0, 0, 0]), true]], pattern({ id: 'pattern1', name: 'Row', kind: 'linear', seed: 'b', axis1: { kind: 'axis', axis: 'x' }, count1, spacing1: '10' }));
    expect(MAX_ASSEMBLY_PLACED).toBe(256);
    expect(data((await open(wide(256))).result).patterns[0].count).toBe(255);
    const more = await call('assembly_apply_commands', { commands: [{ type: 'insertComponent', component: { id: 'c', file: 'block', instance: 2, fixed: true, placement: at([0, 50, 0]) } }] });
    expect(more.isError).toBe(true);
    expect(text(more)).toMatch(/2 components and 255 copies/);
    const over = (await open(wide(257))).result;
    expect(over.isError).toBe(true);
    expect(text(over)).toMatch(/1 components and 256 copies/);

    const doc = applyAssemblyCommand(applyAssemblyCommand(threeKinds(), { type: 'setComponentState', componentIds: ['post'], state: 'hidden', value: true }), {
      type: 'insertMate', mate: { id: 'p', name: 'P', type: 'tangent', suppressed: true, a: { component: 'post', ref: { kind: 'datum', name: 'plane:front' } }, b: { component: 'ell1', ref: { kind: 'datum', name: 'plane:front' } } },
    });
    expect(subsetProblems(threeKinds())).toEqual([]);
    expect(subsetProblems(doc)).toHaveLength(3);
    const refused = (await open(doc)).result;
    expect(refused.isError).toBe(true);
    for (const why of [/hidden/, /mates are suppressed/, /tangent/]) expect(text(refused)).toMatch(why);
    const orphan = { ...threeKinds(), files: [{ id: 'block', path: 'block.3dbx' }] };
    const unlisted = (await open(orphan)).result;
    expect(unlisted.isError).toBe(true);
    expect(text(unlisted)).toMatch(/ell1 uses the file ell, which the assembly does not list/);
    const deep = assembly([['post', 'block', at([0, 0, 0]), true], ['ell1', 'ell', at([0, 0, 0]), true]], pattern({ ...RING, axis1: { kind: 'ref', ref: { component: 'post', path: ['x'], ref: { kind: 'datum', name: 'plane:right' } } } }));
    expect(subsetProblems(deep)).toEqual([expect.stringMatching(/pattern directions/)]);
  });

  it('opens the assembly of the format 4 fixture, written by the app of its time, with its linear pattern and mirror', async () => {
    const fixture = await readFile(new URL('../../../tests/fixtures/old-versions/v4-assembly.3dba', import.meta.url));
    const read = await readDocumentFile(fixture);
    if (read.kind !== 'assembly') throw new Error('expected an assembly');
    await mkdir(join(root, 'old/asm'), { recursive: true });
    await writeFile(join(root, 'old/asm/v4.3dba'), fixture);
    const golden = ['locating-plate', 'diamond-pin'];
    for (const [i, f] of read.doc.files.entries()) {
      const to = join(root, 'old/asm', f.path);
      await mkdir(join(to, '..'), { recursive: true });
      await writeFile(to, await readFile(new URL(`../../../tests/golden/${golden[i]}.3dbx`, import.meta.url)));
    }
    const opened = data(await call('assembly_open', { path: 'old/asm/v4.3dba' }));
    expect(opened.patterns.map((p: { kind: string }) => p.kind)).toEqual(['linear', 'mirror']);
    for (const p of opened.patterns) expect(p.problem, p.id).toBeUndefined();
    const copies = opened.patterns.reduce((n: number, p: { count: number }) => n + p.count, 0);
    const step = data(await call('assembly_export', { path: 'v4.step', format: 'step' }));
    expect(copies).toBeGreaterThan(1);
    expect(step.instances).toBe(read.doc.components.length + copies);
    expect(await readStep('v4.step')).toHaveLength(step.instances);
  });

  it('works on the app\'s assembly with its patterns over the live link, and a batch and its undo leave them alone', async () => {
    const bridge = new LiveBridge({});
    await bridge.start();
    const history = new AssemblyHistory(threeKinds());
    let on = false;
    const app = new AiBridge({
      history: new DocHistory(createEmptyPart()), blobs: () => new Map(), isPart: () => false, onStatus: (s) => { on = s.state === 'on'; },
      assembly: () => ({ history, busy: () => false, read: async () => { throw new Error('nothing to read'); }, sources: async (d) => new Map(await Promise.all(d.files.map(async (f) => [f.id, new Uint8Array(await readFile(join(root, f.path)))] as const))) }),
    });
    try {
      app.connect(bridge.code);
      for (const t0 = Date.now(); !on; await new Promise((r) => setTimeout(r, 10))) if (Date.now() - t0 > 20_000) throw new Error('the link did not come up');
      const live = (name: string, args = {}) => callTool(session, name, args, bridge);
      expectPlaces(reportedPlaces(data(await live('assembly_inspect'))), threeKindsTruth());
      data(await live('assembly_apply_commands', { commands: [{ type: 'setPlacements', placements: [{ componentId: 'ell1', placement: at([0, 0, 0]) }] }] }));
      expect(history.doc.components[1]!.placement.position).toEqual([0, 0, 0]);
      expect(history.doc.patterns).toEqual([GRID, RING, MIRROR]);
      data(await live('undo'));
      expect(history.doc).toEqual(threeKinds());
      expectPlaces(reportedPlaces(data(await live('assembly_inspect'))), threeKindsTruth());
    } finally {
      app.disconnect();
      await bridge.stop();
    }
  });
});

// ---- random assemblies (AGENTS §3.4)
/** mulberry32: the same sequence every run. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

function randomAssembly(seed: number): { doc: AssemblyDoc; truth: Truth } {
  const r = random(seed);
  const within = (a: number, b: number) => a + (b - a) * r();
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const pose = (): Pose => {
    const q = [r() - 0.5, r() - 0.5, r() - 0.5, r() - 0.5];
    const l = Math.hypot(...q);
    return at([within(-30, 30), within(-30, 30), within(-30, 30)], q.map((v) => v / l) as Pose['rotation']);
  };
  const poses: Record<string, Pose> = { c1: pose(), c2: pose() };
  const parts: Record<string, string> = { c1: 'ell', c2: pick(['ell', 'block']) };
  const truth: Truth = new Map(Object.entries(poses).map(([id, p]) => [id, { part: parts[id]!, m: matrixOf(p) }]));
  const patterns: ComponentPattern[] = [];
  /** A direction: an axis of the assembly, or the normal of a plane of a component (its x, y or z axis through its origin). */
  const direction = () => {
    if (r() < 0.5) {
      const axis = pick(['x', 'y', 'z'] as const);
      return { axis: { kind: 'axis' as const, axis }, o: [0, 0, 0] as Vec3, d: DIR[axis] };
    }
    const component = pick(['c1', 'c2']);
    const [name, own] = pick([['plane:right', DIR.x], ['plane:top', DIR.y], ['plane:front', DIR.z]] as const);
    return { axis: { kind: 'ref' as const, ref: { component, ref: { kind: 'datum' as const, name } } }, o: poses[component]!.position, d: apply(matrixOf(poses[component]!), own, 0) };
  };
  for (let n = 1; n <= 1 + Math.floor(r() * 2); n++) {
    const [id, from] = [`pattern${n}`, pick(['c1', 'c2'])];
    const place = (suffix: string, m: M) => truth.set(`${from}@${id}${suffix}`, { part: parts[from]!, m: mul(m, matrixOf(poses[from]!)) });
    const kind = pick(['linear', 'grid', 'circular', 'mirror'] as const);
    if (kind === 'mirror') {
      const plane = pick(['plane:front', 'plane:top', 'plane:right'] as const);
      patterns.push({ id, name: id, kind, seed: from, plane });
      place('', REFLECT[plane]!);
      continue;
    }
    const [u, v] = [direction(), direction()];
    const flip = r() < 0.5;
    const s = flip ? -1 : 1;
    const count1 = 2 + Math.floor(r() * 3);
    if (kind === 'circular') {
      const equal = r() < 0.5;
      const angle = equal ? pick([90, 200, 360]) : Number(within(20, 80).toFixed(2));
      const step = !equal ? angle : angle === 360 ? angle / count1 : angle / (count1 - 1);
      const skip = count1 > 2 && r() < 0.5 ? ['2'] : [];
      patterns.push({ id, name: id, kind, seed: from, axis1: u.axis, count1, spacing1: String(angle), equal, ...(flip ? { flip1: true } : {}), ...(skip.length ? { skip } : {}) });
      for (let i = 1; i < count1; i++) if (!skip.includes(String(i + 1))) place(`#${i + 1}`, turnAbout(u.o, u.d, (s * i * step * Math.PI) / 180));
      continue;
    }
    const [d1, d2] = [Number(within(5, 25).toFixed(2)), Number(within(5, 25).toFixed(2))];
    const count2 = kind === 'grid' ? 2 : 1;
    patterns.push({ id, name: id, kind: 'linear', seed: from, axis1: u.axis, count1, spacing1: String(d1), ...(flip ? { flip1: true } : {}), ...(kind === 'grid' ? { axis2: v.axis, count2, spacing2: String(d2) } : {}) });
    for (let j = 0; j < count2; j++) for (let i = 0; i < count1; i++) if (i || j) place(kind === 'grid' ? `#${i + 1}x${j + 1}` : `#${i + 1}`, shift([0, 1, 2].map((k) => s * i * d1 * u.d[k]! + j * d2 * v.d[k]!)));
  }
  return { doc: assembly([['c1', 'ell', poses.c1!, true], ['c2', parts.c2!, poses.c2!, true]], ...patterns.map(pattern)), truth };
}

describe('random assemblies with patterns over MCP', () => {
  // 120 in four tests, so that each has its own time
  it.each([0, 1, 2, 3])('places, volume, box, shared volume and STEP agree with the hand-made truth (part %i)', async (part) => {
    let [apart, shared] = [0, 0];
    for (let seed = 1 + 30 * part; seed <= 30 * (part + 1); seed++) {
      const { doc, truth } = randomAssembly(seed);
      data((await open(doc)).result);
      const seen = data(await call('assembly_inspect', { interference: true }));
      expectPlaces(reportedPlaces(seen), truth, 1e-8);
      expect(seen.totals.parts, `#${seed}`).toBe(truth.size);
      expect(seen.totals.volume, `#${seed}`).toBeCloseTo([...truth.values()].reduce((v, t) => v + volumeOf(t.part), 0), 5);
      const box = boxOfAll(truth);
      for (const k of [0, 1, 2]) {
        expect(Math.abs(seen.totals.box.min[k] - box.min[k]!), `#${seed} min ${k}`).toBeLessThan(1e-5);
        expect(Math.abs(seen.totals.box.max[k] - box.max[k]!), `#${seed} max ${k}`).toBeLessThan(1e-5);
      }
      // two parts share volume when a box of the one is in a box of the other; those within 0.05 mm of touching are left to the kernel
      const listed = new Set(seen.interference.overlaps.map((o: { a: string; b: string }) => [o.a, o.b].sort().join(' ')));
      expect(seen.interference).toMatchObject({ unknown: [], failed: [] });
      const all = [...truth];
      for (let i = 0; i < all.length; i++) for (let j = i + 1; j < all.length; j++) {
        const [[a, p], [b, q]] = [all[i]!, all[j]!];
        const nearest = Math.min(...BOXES[p.part]!.flatMap((x) => BOXES[q.part]!.map((y) => gap(p.m, x, q.m, y))));
        if (Math.abs(nearest) < 0.05) continue;
        expect(listed.has([a, b].sort().join(' ')), `#${seed} ${a} ${b}: ${nearest}`).toBe(nearest < 0);
        if (nearest < 0) shared++;
        else apart++;
      }
      data(await call('assembly_export', { path: `r${seed}.step`, format: 'step' }));
      await expectStep(`r${seed}.step`, truth);
    }
    // the check saw both answers
    expect(shared).toBeGreaterThan(10);
    expect(apart).toBeGreaterThan(100);
  }, 120_000);
});
