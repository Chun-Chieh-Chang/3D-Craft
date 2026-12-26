/**
 * Motion studies where a copy of a pattern or mirror is what touches (ADR 0301 §12), on real parts. Every truth is worked out from the parts' sizes:
 * the seed alone never touches anything in these, so a check that leaves the copies out ends 'done' (asserted as the control).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import {
  applyAssemblyCommand,
  ASSEMBLY_AXES,
  axisAngle,
  createEmptyAssembly,
  leavesOf,
  patternLeavesOf,
  type AssemblyDoc,
  type ComponentPattern,
  type Mate,
  type MateType,
  type MotionStudy,
  type PartDoc,
  type PatternAxis,
  type PatternLine,
  type Pose,
  type SourceTree,
  type Vec3,
} from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { CONTACT_DISTANCE, motionComponentsOf, placed, sweepMotion } from '@3db/assembly';
import { mateGeometry, motionClearance, Regenerator, sweepAssemblyCollisions, sweepAssemblyMotion, type MatePart } from '@3db/regen';
import { build, circle, extrude, front, rectangle, sketch } from '../phase1/builders';

let kernel: Kernel;
const parts: Record<string, MatePart> = {};
const shapes: Record<string, ShapeId> = {};
const kept: Regenerator[] = [];

const docs: Record<string, PartDoc> = {
  // 400 × 400 × 5, an axle r 2 up to z 15 at the origin
  base: build(sketch('s1', front, rectangle('r', -200, -200, 400, 400)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '5' }), sketch('s2', front, circle('ax', 0, 0, 2)), extrude('e2', 's2', 'boss', { type: 'blind', depth: '15' })),
  // a hub r 4 with a hole r 2.5, and a bar 0.5 wide out to x 40, 2 thick
  bar: build(
    sketch('s1', front, circle('hub', 0, 0, 4)),
    extrude('e1', 's1', 'boss', { type: 'blind', depth: '2' }),
    sketch('s2', front, rectangle('b', 0, -0.25, 40, 0.5)),
    extrude('e2', 's2', 'boss', { type: 'blind', depth: '2' }),
    sketch('s3', front, circle('h', 0, 0, 2.5)),
    extrude('c1', 's3', 'cut', { type: 'throughAll', reverse: true }),
  ),
  // a wall 0.3 thick, 20 long: x ∈ [−0.15, 0.15], y ∈ [−10, 10], z ∈ [0, 15]
  fin: build(sketch('s1', front, rectangle('f', -0.15, -10, 0.3, 20)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '15' })),
  // a post with an arm toward +x only: x ∈ [0, 30], y ∈ [0, 4], 6 high; the hole is what it slides up by
  arm: build(sketch('s1', front, circle('p', 0, 0, 6)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '6' }), sketch('s2', front, rectangle('b', 0, 0, 30, 4)), extrude('e2', 's2', 'boss', { type: 'blind', depth: '6' })),
  // a cube of 4 about its origin in x and y, z ∈ [0, 4]
  cube: build(sketch('s1', front, rectangle('c', -2, -2, 4, 4)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '4' })),
};

beforeAll(async () => {
  kernel = await Kernel.load();
  const solver = await PlaneGcsSolver.create();
  for (const [key, doc] of Object.entries(docs)) {
    const regen = new Regenerator(kernel, solver);
    kept.push(regen);
    const r = regen.rebuild(doc);
    if (!r.body || r.features.some((f) => f.status !== 'ok')) throw new Error(`${key}: ${r.features.map((f) => `${f.id}=${f.status}`).join(' ')}`);
    parts[key] = { topology: r.body.topology, names: r.body.names, frames: r.frames };
    shapes[key] = r.body.shape;
  }
});

const at = (position: Vec3, rotation: Pose['rotation'] = [0, 0, 0, 1]): Pose => ({ position, rotation });
const face = (component: string, name: string) => ({ component, ref: { kind: 'face' as const, name } });
const mate = (id: string, type: MateType, a: ReturnType<typeof face>, b: ReturnType<typeof face>, extra: Partial<Mate> = {}): Mate => ({ id, name: id, type, a, b, suppressed: false, ...extra });
/** A component: [id, part, placement, fixed]. */
type Put = [string, string, Pose, boolean];

function assembly(puts: Put[], mates: Mate[], motion: MotionStudy, patterns: ComponentPattern[]): AssemblyDoc {
  let doc = createEmptyAssembly();
  const files = new Map<string, string>();
  for (const [id, part, placement, fixed] of puts) {
    const known = files.get(part);
    const file = known ?? `file${files.size + 1}`;
    const instance = 1 + doc.components.filter((c) => c.file === file).length;
    doc = applyAssemblyCommand(doc, { type: 'insertComponent', ...(known ? {} : { file: { id: file, path: `${part}.3dbx` } }), component: { id, file, instance, fixed, placement } });
    files.set(part, file);
  }
  for (const m of mates) doc = applyAssemblyCommand(doc, { type: 'insertMate', mate: m });
  for (const p of patterns) doc = applyAssemblyCommand(doc, { type: 'insertPattern', pattern: p });
  return applyAssemblyCommand(doc, { type: 'insertMotion', motion });
}

const partNameOf = (doc: AssemblyDoc, id: string) => doc.files.find((f) => f.id === doc.components.find((c) => c.id === id)!.file)!.path.replace('.3dbx', '');

/** Runs the study as the app does: the units made where the assembly is, their patterns with them (`copies: false`: as before, left out). */
function run(doc: AssemblyDoc, copies = true, steps?: number) {
  const partOf = (id: string) => parts[partNameOf(doc, id)] ?? null;
  const poses = new Map(doc.components.map((c) => [c.id, c.placement]));
  const trees: Record<string, SourceTree> = Object.fromEntries(doc.components.map((c) => [c.id, { kind: 'part', key: partNameOf(doc, c.id) }]));
  const base = leavesOf(doc, trees, (id) => poses.get(id) ?? null);
  const lineOf = (axis: PatternAxis): PatternLine | null => {
    if (axis.kind === 'axis') return ASSEMBLY_AXES[axis.axis];
    const g = mateGeometry(axis.ref.ref, partOf(axis.ref.component!));
    if (typeof g === 'string' || g.kind !== 'plane') throw new Error('a plane is used here');
    const now = placed(g, poses.get(axis.ref.component!)!);
    return now.kind === 'plane' ? { origin: now.origin, dir: now.normal } : null;
  };
  const leaves = [...base, ...patternLeavesOf(doc, base, lineOf).leaves];
  const { components, unchecked } = motionComponentsOf(leaves, (id) => poses.get(id) ?? null, (k) => k.replace(/:mx$/, ''), false, copies ? { patterns: doc.patterns!, lineOf } : undefined);
  const r = sweepAssemblyCollisions(kernel, doc, partOf, 'motion1', components, (k) => shapes[k] ?? null, steps ? { steps } : {});
  expect(r.unknown).toEqual([]);
  return { ...r, unchecked, frames: r.frames, partOf };
}
const contactOf = (r: ReturnType<typeof run>) => {
  expect(r.stop.reason).toBe('contact');
  const stop = r.stop as Extract<typeof r.stop, { reason: 'contact' }>;
  return { value: stop.value, pair: [stop.a, stop.b].sort() };
};

/** As in motion-collision.test.ts: the solver's residual, for bodies of mean size < 400 mm. */
const SOLVED = 1e-10 * 400;
const deg = (v: number) => (v * 180) / Math.PI;

/** The bar on the axle, its turn driven (a turn is positive about the axle's own direction: `ccw` is its sign seen from +z). */
function barStudy(from: number, to: number, others: Put[], patterns: ComponentPattern[], startDeg = from) {
  const axis = mateGeometry({ kind: 'face', name: 'e2:side:s2.ax' }, parts.base!);
  if (typeof axis === 'string' || axis.kind !== 'cylinder') throw new Error('no axle');
  const ccw = Math.sign(axis.axis[2]);
  return assembly(
    [['base', 'base', at([0, 0, 0]), true], ['bar', 'bar', at([0, 0, 8], axisAngle([0, 0, 1], (startDeg * Math.PI) / 180)), false], ...others],
    [mate('axle', 'concentric', face('base', 'e2:side:s2.ax'), face('bar', 'c1:side:s3.h')), mate('height', 'distance', face('base', 'e1:cap:end'), face('bar', 'e1:cap:start'), { value: '3', align: 'antiAligned' })],
    { id: 'motion1', name: 'swing', driver: { kind: 'turn', axis: face('base', 'e2:side:s2.ax'), a: face('base', 'e1:side:s1.rl1'), b: face('bar', 'e2:side:s2.bl1') }, from: String(ccw * from), to: String(ccw * to), suppressed: false },
    patterns,
  );
}

describe('copies of patterns and mirrors in motion studies on real parts (ADR 0301 §12)', () => {
  it('circular: the second arm (180° round) meets a fin 0.3 thick the first one turns away from, at the angle worked out; in 5° steps it would pass it', () => {
    // the seed goes from −2.5° to −120°, the copy from 177.5° to 60°: past the fin at 90° (x ± 0.15, y 25 … 45), which the seed never comes near
    const spin: ComponentPattern = { id: 'spin', name: 'spin', kind: 'circular', seed: 'bar', axis1: { kind: 'axis', axis: 'z' }, count1: 2, spacing1: '360', equal: true };
    const doc = barStudy(-2.5, -120, [['fin', 'fin', at([0, 35, 0]), true]], [spin]);
    const without = run(doc, false, 10);
    expect(without.stop).toEqual({ reason: 'done' });
    expect(without.unchecked).toEqual(['bar@spin#2']);
    // the control: some step takes the copy from one side of the fin to the other
    const blind = sweepAssemblyMotion(doc, without.partOf, 'motion1', { steps: 10 });
    const th = blind.frames.map((f) => Math.abs(f.value));
    expect(th.some((t, i) => i > 0 && 25 * Math.cos(th[i - 1]!) - 0.4 > 0 && -25 * Math.cos(t) - 0.4 > 0)).toBe(true);
    const r = run(doc, true, 10);
    expect(r.unchecked).toEqual([]);
    const { value, pair } = contactOf(r);
    expect(pair).toEqual(['bar@spin#2', 'fin']);
    // by symmetry about x = 0, as the seed meets it turning the other way: 25 cos θ − 0.15 sin θ − 0.25 = 0.01
    let [lo, hi] = [80, 90];
    const gap = (d: number) => 25 * Math.cos((d * Math.PI) / 180) - 0.15 * Math.sin((d * Math.PI) / 180) - 0.25 - CONTACT_DISTANCE;
    for (let i = 0; i < 80; i++) [lo, hi] = gap((lo + hi) / 2) > 0 ? [(lo + hi) / 2, hi] : [lo, (lo + hi) / 2];
    const slack = deg(SOLVED / 25);
    expect(Math.abs(deg(value))).toBeGreaterThanOrEqual(lo - slack);
    expect(Math.abs(deg(value))).toBeLessThanOrEqual(lo + 1e-3 + slack);
  });

  it('linear: a turning seed meets its own copy beside it, at the angle worked out (they do not move as one)', () => {
    // the copy's axis is 42 to the right; both bars turn alike. From 90° down to 0° the end of the seed's bar (40 long) reaches the copy's hub (r 4)
    const row: ComponentPattern = { id: 'row', name: 'row', kind: 'linear', seed: 'bar', axis1: { kind: 'axis', axis: 'x' }, count1: 2, spacing1: '42' };
    const doc = barStudy(90, 0, [], [row]);
    expect(run(doc, false).stop).toEqual({ reason: 'done' });
    const { value, pair } = contactOf(run(doc));
    expect(pair).toEqual(['bar', 'bar@row#2']);
    const apart = (t: number) => {
      const [c, s] = [Math.cos(t), Math.sin(t)];
      // the hub's centre in the bar's own coordinates
      const [u, v] = [42 * c, -42 * s];
      const dx = Math.max(0, u - 40);
      const dy = Math.max(0, Math.abs(v) - 0.25);
      return Math.hypot(dx, dy) - 4 - CONTACT_DISTANCE;
    };
    let [lo, hi] = [0, Math.PI / 2];
    for (let i = 0; i < 80; i++) [lo, hi] = apart((lo + hi) / 2) > 0 ? [lo, (lo + hi) / 2] : [(lo + hi) / 2, hi];
    // the contact is found from the apart side (larger θ)
    expect(Math.abs(value)).toBeLessThanOrEqual(hi + SOLVED / 25);
    expect(Math.abs(value)).toBeGreaterThanOrEqual(hi - (1e-3 * Math.PI) / 180 - SOLVED / 25);
  });

  it('mirror: the reflected arm (toward −x) meets a block where a copy only moved over there would miss it', () => {
    // the arm at x 60 reaches x 90; its mirror about x = 0 is at −60 and reaches −90. The cube is at x −85, 50 up: over the reflected arm,
    // and 25 off where an arm toward +x from −60 would be.
    const m: ComponentPattern = { id: 'm', name: 'm', kind: 'mirror', seed: 'arm', plane: 'plane:right' };
    const doc = assembly(
      [['base', 'base', at([0, 0, 0]), true], ['arm', 'arm', at([60, 0, 10]), false], ['cube', 'cube', at([-85, 2, 50]), true]],
      [
        mate('lift', 'distance', face('base', 'e1:cap:end'), face('arm', 'e1:cap:start'), { value: '5', align: 'antiAligned' }),
        // upright and in place: two sides of the arm at their distances from the base's
        mate('sideX', 'distance', face('arm', 'e2:side:s2.bl1'), face('base', 'e1:side:s1.rl1'), { value: '110', align: 'aligned' }),
        mate('sideY', 'distance', face('arm', 'e2:side:s2.bl2'), face('base', 'e1:side:s1.rl2'), { value: '196', align: 'aligned' }),
      ],
      { id: 'motion1', name: 'up', driver: { kind: 'mate', mate: 'lift' }, from: '5', to: '80', suppressed: false },
      [m],
    );
    expect(run(doc, false).stop).toEqual({ reason: 'done' });
    const { value, pair } = contactOf(run(doc));
    expect(pair).toEqual(['arm@m', 'cube']);
    // the arm's top is at 5 + lift + 6, the cube's underside at 50
    const truth = 50 - 5 - 6 - CONTACT_DISTANCE;
    expect(value).toBeGreaterThanOrEqual(truth - SOLVED);
    expect(value).toBeLessThanOrEqual(truth + 1e-3 + SOLVED);
  });

  it('a copy that moves though its seed is fixed (the direction is on the turning bar) meets a wall at the angle worked out', () => {
    // the cube's copy is 100 from it along the bar: at (100 cos θ, 100 sin θ) from (0, −150), never turned, its right side at 100 cos θ + 2.
    // Turning from 90° to 20° it comes to the wall's near side at x 60 − 0.15
    const along: PatternAxis = { kind: 'ref', ref: face('bar', 'e2:side:s2.bl1') };
    const row: ComponentPattern = { id: 'row', name: 'row', kind: 'linear', seed: 'cube', axis1: along, count1: 2, spacing1: '100' };
    const truth = Math.acos((60 - 0.15 - 2 - CONTACT_DISTANCE) / 100);
    const wall = at([60, -150 + 100 * Math.sin(truth), 20]);
    const doc = barStudy(90, 20, [['cube', 'cube', at([0, -150, 25]), true], ['fin', 'fin', wall, true]], [row]);
    expect(run(doc, false).stop).toEqual({ reason: 'done' });
    const { value, pair } = contactOf(run(doc));
    expect(pair).toEqual(['cube@row#2', 'fin']);
    expect(Math.abs(value)).toBeLessThanOrEqual(truth + SOLVED / 25);
    expect(Math.abs(value)).toBeGreaterThanOrEqual(truth - (1e-3 * Math.PI) / 180 - SOLVED / 25);
  });

  it('linear: a row of copies 0.06 apart that goes up together is not crept along, and its gap is not measured in every frame', () => {
    // the arm is 6 round and its bar 4 deep: copies 12.06 apart along y are 0.06 from each other. Taken as closing by what the two move, a step
    // could be no more than 0.015 mm: over 5000 frames for 75 mm
    const row: ComponentPattern = { id: 'row', name: 'row', kind: 'linear', seed: 'arm', axis1: { kind: 'axis', axis: 'y' }, count1: 6, spacing1: '12.06' };
    const doc = assembly(
      [['base', 'base', at([0, 0, 0]), true], ['arm', 'arm', at([60, 0, 10]), false]],
      [
        mate('lift', 'distance', face('base', 'e1:cap:end'), face('arm', 'e1:cap:start'), { value: '5', align: 'antiAligned' }),
        mate('sideX', 'distance', face('arm', 'e2:side:s2.bl1'), face('base', 'e1:side:s1.rl1'), { value: '110', align: 'aligned' }),
        mate('sideY', 'distance', face('arm', 'e2:side:s2.bl2'), face('base', 'e1:side:s1.rl2'), { value: '196', align: 'aligned' }),
      ],
      { id: 'motion1', name: 'up', driver: { kind: 'mate', mate: 'lift' }, from: '5', to: '80', suppressed: false },
      [row],
    );
    const r = run(doc);
    expect(r.unchecked).toEqual([]);
    expect(r.stop).toEqual({ reason: 'done' });
    expect(Math.abs(r.clearance!.least!.distance - 0.06)).toBeLessThan(1e-6);
    expect(r.frames.length).toBeLessThan(250);
    // each of the six against the base, whose box they are in, at the start (does it touch?), as they first move, and at the first step; from then on
    // they are known to be too far. Of the five equal gaps between them one, once
    expect(r.clearance!.measured).toBe(6 * 3 + 1);
  });

  it('circular: a ring that turns with its seed about an axis of the assembly keeps its gaps, and they are not measured in every frame', () => {
    // eight cubes of 4 with their middles 20 from the z axis, turned a quarter. The corners nearest each other of one at 0° and the next at 45°:
    // (18, 2), and (20 / √2, 20 / √2 − 2√2) = (10√2, 8√2)
    const truth = Math.hypot(18 - 10 * Math.SQRT2, 8 * Math.SQRT2 - 2);
    const ring: ComponentPattern = { id: 'ring', name: 'ring', kind: 'circular', seed: 'cube', axis1: { kind: 'axis', axis: 'z' }, count1: 8, spacing1: '360', equal: true };
    const line = (origin: Vec3, dir: Vec3) => ({ kind: 'line' as const, origin, dir });
    const pattern = { def: ring, axis1: { body: null, line: line([0, 0, 0], [0, 0, 1]) } };
    const part = [{ part: 'cube', mirrored: false, pose: at([0, 0, 0]) }];
    const units = [{ id: 'cube', body: 'cube', parts: part }, ...Array.from({ length: 7 }, (_, i) => ({ id: `cube@ring#${i + 2}`, body: 'cube', copy: { pattern, label: String(i + 2) }, parts: part }))];
    const clearance = motionClearance(kernel, units, (k) => shapes[k] ?? null, new Set());
    try {
      const round = (origin: Vec3) => ({ kind: 'cylinder' as const, origin, axis: [0, 0, 1] as Vec3, radius: 5, convex: true });
      const plane = (normal: Vec3) => ({ kind: 'plane' as const, origin: [0, 0, 0] as Vec3, normal });
      const r = sweepMotion(
        [{ id: 'cube', fixed: false, pose: at([20, 0, 0]), pivot: [0, 0, 2], size: 4 }],
        [
          { id: 'flat', type: 'coincident', a: { body: null, geom: plane([0, 0, 1]) }, b: { body: 'cube', geom: plane([0, 0, -1]) }, align: 'antiAligned' },
          { id: 'axle', type: 'concentric', a: { body: null, geom: round([0, 0, 0]) }, b: { body: 'cube', geom: round([-20, 0, 0]) } },
        ],
        { turn: { axis: { body: null, geom: line([0, 0, 0], [0, 0, 1]) }, a: { body: null, geom: line([0, 0, 0], [1, 0, 0]) }, b: { body: 'cube', geom: line([0, 0, 0], [1, 0, 0]) } }, from: 0, to: Math.PI / 2 },
        { clearance },
      );
      expect(r.stop).toEqual({ reason: 'done' });
      expect(Math.abs(r.clearance!.least!.distance - truth)).toBeLessThan(1e-6);
      expect(r.frames.length).toBeGreaterThan(20);
      const end = r.frames.at(-1)!.poses.get('cube')!.position; // it did go round, not turn where it was
      expect(Math.hypot(end[0], end[1] - 20)).toBeLessThan(1e-6);
      // eight gaps, found at the start and at the first step, and kept from then on
      expect(r.clearance!.measured).toBeLessThanOrEqual(16);
    } finally {
      clearance.dispose();
    }
  });

  it('circular multi-turn shortcut (ADR 0308): 60 copies with ~1 mm gap turning 3 full turns stay at nominal 5° step (~225 frames) with exact least clearance', () => {
    const count = 60;
    const radius = 48; // 2π*48/60 ≈ 5.0265 mm pitch vs 4 mm cube → ~0.95 mm corner gap
    const theta = (2 * Math.PI) / count;
    // Nearest corners of cube 0 at (R, 0) and cube 1 rotated by theta: (R - 2, +2) vs rotated (R - 2, -2)
    const x1 = (radius - 2) * Math.cos(theta) + 2 * Math.sin(theta);
    const y1 = (radius - 2) * Math.sin(theta) - 2 * Math.cos(theta);
    const truth = Math.hypot(radius - 2 - x1, 2 - y1);
    const ring: ComponentPattern = { id: 'ring60', name: 'ring60', kind: 'circular', seed: 'cube', axis1: { kind: 'axis', axis: 'z' }, count1: count, spacing1: '360', equal: true };
    const line = (origin: Vec3, dir: Vec3) => ({ kind: 'line' as const, origin, dir });
    const pattern = { def: ring, axis1: { body: null, line: line([0, 0, 0], [0, 0, 1]) } };
    const part = [{ part: 'cube', mirrored: false, pose: at([0, 0, 0]) }];
    const units = [{ id: 'cube', body: 'cube', parts: part }, ...Array.from({ length: count - 1 }, (_, i) => ({ id: `cube@ring60#${i + 2}`, body: 'cube', copy: { pattern, label: String(i + 2) }, parts: part }))];
    const clearance = motionClearance(kernel, units, (k) => shapes[k] ?? null, new Set());
    try {
      const round = (origin: Vec3) => ({ kind: 'cylinder' as const, origin, axis: [0, 0, 1] as Vec3, radius: 5, convex: true });
      const plane = (normal: Vec3) => ({ kind: 'plane' as const, origin: [0, 0, 0] as Vec3, normal });
      const r = sweepMotion(
        [{ id: 'cube', fixed: false, pose: at([radius, 0, 0]), pivot: [0, 0, 2], size: 4 }],
        [
          { id: 'flat', type: 'coincident', a: { body: null, geom: plane([0, 0, 1]) }, b: { body: 'cube', geom: plane([0, 0, -1]) }, align: 'antiAligned' },
          { id: 'axle', type: 'concentric', a: { body: null, geom: round([0, 0, 0]) }, b: { body: 'cube', geom: round([-radius, 0, 0]) } },
        ],
        { turn: { axis: { body: null, geom: line([0, 0, 0], [0, 0, 1]) }, a: { body: null, geom: line([0, 0, 0], [1, 0, 0]) }, b: { body: 'cube', geom: line([0, 0, 0], [1, 0, 0]) } }, from: 0, to: 6 * Math.PI },
        { clearance },
      );
      expect(r.stop).toEqual({ reason: 'done' });
      expect(Math.abs(r.clearance!.least!.distance - truth)).toBeLessThan(1e-6);
      // 3 turns = 1080° at 5° turnStep = 216 nominal frames (+ initial step ramp-up); without ringDrift this took > 7000 frames
      expect(r.frames.length).toBeLessThan(240);
      expect(r.clearance!.measured).toBeLessThanOrEqual(count * 2);
    } finally {
      clearance.dispose();
    }
  });

  it('leaves no shape behind, copies and mirrors included (liveShapes the same after each run)', () => {
    const before = kernel.liveShapes;
    expect(before).toBeGreaterThan(0);
    const spin: ComponentPattern = { id: 'spin', name: 'spin', kind: 'circular', seed: 'bar', axis1: { kind: 'axis', axis: 'z' }, count1: 4, spacing1: '360', equal: true };
    const m: ComponentPattern = { id: 'm', name: 'm', kind: 'mirror', seed: 'bar', plane: 'plane:right' };
    for (let i = 0; i < 2; i++) {
      run(barStudy(5, 20, [], [spin, m]), true, 4);
      expect(kernel.liveShapes).toBe(before);
    }
  });
});
