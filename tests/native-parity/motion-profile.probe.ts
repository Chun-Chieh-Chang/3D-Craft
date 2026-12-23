/**
 * Where a motion sweep spends its time (ADR 1005; manual probe, not in `npm test`):
 * `npx vitest run --config tests/native-parity/vitest.probe.config.ts tests/native-parity/motion-profile.probe.ts`, output in
 * `out/motion-profile.json`. The sweeps of tests/phase4/motion-collision.test.ts (a pin lowered into a plate's hole, a bar turned toward a thin fin),
 * and the same with a spline face on the fixed part (a bump beside the hole, a spline fin). `kernel.distance` is wrapped and timed; the rest is the
 * pose solves, the boxes and `located`. Each sweep runs twice and the second is kept (the first warms the WASM up).
 */
import { writeFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyAssemblyCommand, axisAngle, createEmptyAssembly, leavesOf, type AssemblyDoc, type Mate, type MateType, type MotionStudy, type PartDoc, type Pose, type SourceTree, type Vec3 } from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { motionComponentsOf } from '@3db/assembly';
import { mateGeometry, Regenerator, sweepAssemblyCollisions, sweepAssemblyMotion, type MatePart } from '@3db/regen';
import { build, circle, extrude, front, rectangle, sketch, spline } from '../phase1/builders';

let kernel: Kernel;
let solver: PlaneGcsSolver;
const parts: Record<string, MatePart> = {};
const shapes: Record<string, ShapeId> = {};
const kept: Regenerator[] = [];

const blob = (cx: number, cy: number, r: number) =>
  ([0, 1, 2, 3, 4, 5, 6] as const).map((i) => {
    const a = (i / 7) * 2 * Math.PI;
    const k = 1 + 0.18 * Math.sin(3 * a);
    return [cx + r * k * Math.cos(a), cy + 0.7 * r * k * Math.sin(a)] as [number, number];
  });
const docs: Record<string, PartDoc> = {
  // the plate with a spline bump up to z 13 beside the hole: x about 12 to 20
  plateSpline: build(
    sketch('s1', front, rectangle('r', -30, -20, 60, 40)),
    extrude('e1', 's1', 'boss', { type: 'blind', depth: '10' }),
    sketch('s2', front, circle('h', 0, 0, 5)),
    extrude('c1', 's2', 'cut', { type: 'throughAll', reverse: true }),
    sketch('s3', front, spline('bp', blob(16, 0, 4), true)),
    extrude('e3', 's3', 'boss', { type: 'blind', depth: '13' }),
  ),
  // the base with its fin a spline blob about (0, 32)
  baseSpline: build(
    sketch('s1', front, rectangle('r', -50, -50, 100, 100)),
    extrude('e1', 's1', 'boss', { type: 'blind', depth: '5' }),
    sketch('s2', front, circle('ax', 0, 0, 2)),
    extrude('e2', 's2', 'boss', { type: 'blind', depth: '15' }),
    sketch('s3', front, spline('fb', ([[-0.5, 26], [0.6, 27], [0.8, 35], [0.3, 44], [-0.6, 40], [-0.9, 30]] as [number, number][]), true)),
    extrude('e3', 's3', 'boss', { type: 'blind', depth: '15' }),
  ),
  // 60 × 40 × 10, a hole r 5 through it at the origin
  plate: build(sketch('s1', front, rectangle('r', -30, -20, 60, 40)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '10' }), sketch('s2', front, circle('h', 0, 0, 5)), extrude('c1', 's2', 'cut', { type: 'throughAll', reverse: true })),
  // a shaft r 4 from z 0 to 24 and a head r 7 from z 0 to 4: 20 mm of shaft beyond the head's face at z 4
  pin: build(sketch('s1', front, circle('a', 0, 0, 4)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '24' }), sketch('s2', front, circle('b', 0, 0, 7)), extrude('e2', 's2', 'boss', { type: 'blind', depth: '4' })),
  // a block 100 × 100 × 5, an axle r 2 up to z 15 at the origin, a fin x ∈ [−0.15, 0.15], y ∈ [25, 45] up to z 15
  base: build(
    sketch('s1', front, rectangle('r', -50, -50, 100, 100)),
    extrude('e1', 's1', 'boss', { type: 'blind', depth: '5' }),
    sketch('s2', front, circle('ax', 0, 0, 2)),
    extrude('e2', 's2', 'boss', { type: 'blind', depth: '15' }),
    sketch('s3', front, rectangle('f', -0.15, 25, 0.3, 20)),
    extrude('e3', 's3', 'boss', { type: 'blind', depth: '15' }),
  ),
  // a hub r 4 with a hole r 2.5, and a bar 0.5 wide (y ∈ [−0.25, 0.25]) out to x 40, 2 thick
  bar: build(
    sketch('s1', front, circle('hub', 0, 0, 4)),
    extrude('e1', 's1', 'boss', { type: 'blind', depth: '2' }),
    sketch('s2', front, rectangle('b', 0, -0.25, 40, 0.5)),
    extrude('e2', 's2', 'boss', { type: 'blind', depth: '2' }),
    sketch('s3', front, circle('h', 0, 0, 2.5)),
    extrude('c1', 's3', 'cut', { type: 'throughAll', reverse: true }),
  ),
};

beforeAll(async () => {
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
  for (const [key, doc] of Object.entries(docs)) {
    const regen = new Regenerator(kernel, solver); // one each: a regenerator releases its last body when it rebuilds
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

function assembly(fixed: [string, string, Pose], moving: [string, string, Pose], mates: Mate[], motion: MotionStudy): AssemblyDoc {
  let doc = createEmptyAssembly();
  for (const [i, [id, key, placement]] of [fixed, moving].entries()) {
    doc = applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: `file${i + 1}`, path: `${key}.3dbx` }, component: { id, file: `file${i + 1}`, instance: 1, fixed: i === 0, placement } });
  }
  for (const m of mates) doc = applyAssemblyCommand(doc, { type: 'insertMate', mate: m });
  return applyAssemblyCommand(doc, { type: 'insertMotion', motion });
}

/** The pin in the plate, the gap under its head driven from `from` to `to`. */
const pinDoc = (from: string, to: string, plate = 'plate') =>
  assembly(
    ['plate', plate, at([0, 0, 0])],
    // upside down (the shaft down), a little off the hole and tilted: the mates put it there
    ['pin', 'pin', at([0.4, -0.3, 40], axisAngle([1 / Math.hypot(1, 0.05), 0.05 / Math.hypot(1, 0.05), 0], Math.PI - 0.05))],
    [
      mate('shaft', 'concentric', face('plate', 'c1:side:s2.h'), face('pin', 'e1:side:s1.a')),
      mate('gap', 'distance', face('plate', 'e1:cap:end'), face('pin', 'e2:cap:end'), { value: from, align: 'antiAligned' }),
    ],
    { id: 'motion1', name: 'lower', driver: { kind: 'mate', mate: 'gap' }, from, to, suppressed: false },
  );

/**
 * The bar on the axle 3 mm above the block, turned about the axle from `from`° to `to`° counterclockwise seen from +z, 0° with its length along +x.
 * A turn is positive about its axis element's direction (right-hand rule): the axle's cylinder gives the sign.
 */
const barDoc = (fromDeg: number, toDeg: number, base = 'base') => {
  const axis = mateGeometry({ kind: 'face', name: 'e2:side:s2.ax' }, parts.base!);
  if (typeof axis === 'string' || axis.kind !== 'cylinder' || Math.abs(Math.abs(axis.axis[2]) - 1) > 1e-12) throw new Error('the axle is not along z');
  const ccw = Math.sign(axis.axis[2]);
  return barDocSigned(String(ccw * fromDeg), String(ccw * toDeg), base);
};
const barDocSigned = (from: string, to: string, base = 'base') =>
  assembly(
    ['base', base, at([0, 0, 0])],
    ['bar', 'bar', at([0.2, 0.1, 8.5], axisAngle([0, 0, 1], 0.3))],
    [mate('axle', 'concentric', face('base', 'e2:side:s2.ax'), face('bar', 'c1:side:s3.h')), mate('height', 'distance', face('base', 'e1:cap:end'), face('bar', 'e1:cap:start'), { value: '3', align: 'antiAligned' })],
    {
      id: 'motion1',
      name: 'swing',
      // about the axle, from the block's +x side to the bar's end face (along +x when the bar is)
      driver: { kind: 'turn', axis: face('base', 'e2:side:s2.ax'), a: face('base', 'e1:side:s1.rl1'), b: face('bar', 'e2:side:s2.bl1') },
      from,
      to,
      suppressed: false,
    },
  );


/** The part key of each component: its file's name. */
const keyOf = (doc: AssemblyDoc) => {
  const m = new Map(doc.components.map((c) => [c.id, doc.files.find((f) => f.id === c.file)!.path.replace(/\.3dbx$/, '')]));
  return (c: string) => m.get(c)!;
};

/** A sweep, with the time in the kernel's distance (wrapped) and the rest (the pose solves, boxes, located). */
function profile(name: string, doc: AssemblyDoc, options: Parameters<typeof sweepAssemblyCollisions>[6] = {}) {
  const key = keyOf(doc);
  const partOf = (c: string) => parts[key(c)] ?? null;
  const trees = Object.fromEntries(doc.components.map((c) => [c.id, { kind: 'part', key: key(c.id) } as SourceTree]));
  const asIs = sweepAssemblyMotion(doc, partOf, 'motion1', { steps: 1 }).frames[0]!.poses;
  const { components } = motionComponentsOf(leavesOf(doc, trees, (id) => asIs.get(id) ?? null), (id) => asIs.get(id) ?? null, (k) => k);
  const real = kernel.distance.bind(kernel);
  let inDistance = 0;
  let calls = 0;
  const times: number[] = [];
  (kernel as unknown as { distance: typeof real }).distance = (a, b) => {
    const t = performance.now();
    try {
      return real(a, b);
    } finally {
      const d = performance.now() - t;
      inDistance += d;
      times.push(d);
      calls++;
    }
  };
  const t0 = performance.now();
  let r;
  try {
    r = sweepAssemblyCollisions(kernel, doc, partOf, 'motion1', components, (k) => shapes[k] ?? null, options);
  } finally {
    (kernel as unknown as { distance: typeof real }).distance = real;
  }
  const total = performance.now() - t0;
  times.sort((x, y) => x - y);
  const line = {
    name,
    stop: r.stop.reason,
    frames: r.frames.length,
    solves: r.solves,
    distanceCalls: calls,
    measured: r.clearance!.measured,
    totalMs: +total.toFixed(1),
    distanceMs: +inDistance.toFixed(1),
    share: +(inDistance / total).toFixed(3),
    perDistanceMedianMs: +(times[Math.floor(times.length / 2)] ?? 0).toFixed(3),
    perDistanceMaxMs: +(times[times.length - 1] ?? 0).toFixed(3),
    restPerSolveMs: +((total - inDistance) / r.solves).toFixed(3),
  };
  out.push(line);
  return r;
}
const out: object[] = [];

describe('where a motion sweep spends its time (probe, M2 motionSweep)', () => {
  it('pin into the plate, analytic and spline; bar to the fin, analytic and spline', () => {
    for (let round = 0; round < 2; round++) {
      out.length = 0;
      profile('pin 15→3 analytic (done)', pinDoc('15', '3'));
      profile('pin 15→0 analytic (contact)', pinDoc('15', '0'));
      profile('pin 15→3 spline bump (done or contact)', pinDoc('15', '3', 'plateSpline'));
      profile('pin 15→3 spline bump, 60 steps', pinDoc('15', '3', 'plateSpline'), { steps: 60 });
      profile('bar 2.5→120 analytic fin (contact)', barDoc(2.5, 120), { steps: 10 });
      profile('bar 2.5→120 spline fin (contact)', barDoc(2.5, 120, 'baseSpline'), { steps: 10 });
      profile('bar 2.5→60 spline fin, 60 steps', barDoc(2.5, 60, 'baseSpline'), { steps: 60 });
    }
    writeFileSync('out/motion-profile.json', JSON.stringify(out, null, 1));
    expect(out.length).toBe(7);
  });
});
