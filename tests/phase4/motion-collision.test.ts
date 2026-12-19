/**
 * Motion studies with collisions on real parts (ADR 0301 S3, §3.5): the kernel's distance (BRepExtrema) frame by frame. Every truth is worked out from
 * the parts' sizes, never read back from the sweep:
 * - a pin (shaft r 4, 20 mm below a head r 7) lowered into a plate's hole (r 5): the head meets the plate top where the driven gap is 0.01 mm, and
 *   on the way the closest the two come is the shaft's 1 mm all round;
 * - a bar 0.5 mm wide turned about an axle toward a fin 0.3 mm thick, 25 mm out: steps of 5° there are 2.2 mm, and from 2.5° on they land either
 *   side of the fin, so only the distance-bounded step finds it.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { applyAssemblyCommand, axisAngle, createEmptyAssembly, leavesOf, type AssemblyDoc, type Mate, type MateType, type MotionStudy, type PartDoc, type Pose, type SourceTree, type Vec3 } from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { CONTACT_DISTANCE, motionComponentsOf } from '@3db/assembly';
import { mateGeometry, Regenerator, sweepAssemblyCollisions, sweepAssemblyMotion, type MatePart } from '@3db/regen';
import { build, circle, extrude, front, rectangle, sketch } from '../phase1/builders';

let kernel: Kernel;
let solver: PlaneGcsSolver;
const parts: Record<string, MatePart> = {};
const shapes: Record<string, ShapeId> = {};
const kept: Regenerator[] = [];

const docs: Record<string, PartDoc> = {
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
const pinDoc = (from: string, to: string) =>
  assembly(
    ['plate', 'plate', at([0, 0, 0])],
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
const barDoc = (fromDeg: number, toDeg: number) => {
  const axis = mateGeometry({ kind: 'face', name: 'e2:side:s2.ax' }, parts.base!);
  if (typeof axis === 'string' || axis.kind !== 'cylinder' || Math.abs(Math.abs(axis.axis[2]) - 1) > 1e-12) throw new Error('the axle is not along z');
  const ccw = Math.sign(axis.axis[2]);
  return barDocSigned(String(ccw * fromDeg), String(ccw * toDeg));
};
const barDocSigned = (from: string, to: string) =>
  assembly(
    ['base', 'base', at([0, 0, 0])],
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

const trees = (doc: AssemblyDoc): Record<string, SourceTree> => Object.fromEntries(doc.components.map((c) => [c.id, { kind: 'part', key: c.id }]));

function run(doc: AssemblyDoc, options: Parameters<typeof sweepAssemblyCollisions>[6] = {}) {
  const asIs = sweepAssemblyMotion(doc, (c) => parts[c] ?? null, 'motion1', { steps: 1 }).frames[0]!.poses; // where the study starts: the units' coordinates
  const { components, unchecked } = motionComponentsOf(leavesOf(doc, trees(doc), (id) => asIs.get(id) ?? null), (id) => asIs.get(id) ?? null, (k) => k);
  expect(unchecked).toEqual([]);
  return sweepAssemblyCollisions(kernel, doc, (c) => parts[c] ?? null, 'motion1', components, (k) => shapes[k] ?? null, options);
}

/** The solver puts each mate to ≤ 1e-10·max(1, L) (ADR 0012), L the mean size of the bodies (here < 200 mm): a distance read off the poses is good to this. */
const SOLVED = 1e-10 * 200;

describe('collisions in motion studies on real parts (ADR 0301 S3)', () => {
  it('the pin lowered into the plate stops where its head is 0.01 mm above the plate top, within 1e-3 mm', () => {
    const r = run(pinDoc('15', '0'));
    expect(r.unknown).toEqual([]);
    expect(r.stop.reason).toBe('contact');
    const stop = r.stop as Extract<typeof r.stop, { reason: 'contact' }>;
    expect([stop.a, stop.b].sort()).toEqual(['pin', 'plate']);
    // the driven value is the gap: touching where it is 0.01 (and the value found is on the touching side)
    expect(stop.value).toBeLessThanOrEqual(CONTACT_DISTANCE + SOLVED);
    expect(stop.value).toBeGreaterThanOrEqual(CONTACT_DISTANCE - 1e-3 - SOLVED);
    // the contact is on the plate's top (z 10), under the head (radius 4 to 7)
    const c = r.clearance!.contact!;
    expect(Math.abs(c.pointA[2] - 10) < 0.02 || Math.abs(c.pointB[2] - 10) < 0.02).toBe(true);
    expect(r.clearance!.startContacts).toEqual([]);
  });

  it('the closest the pin comes to the plate when the head stays clear is the 1 mm between the shaft (r 4) and the hole (r 5)', () => {
    const r = run(pinDoc('15', '3'));
    expect(r.stop).toEqual({ reason: 'done' });
    expect(r.clearance!.contact).toBeNull();
    expect(Math.abs(r.clearance!.least!.distance - 1)).toBeLessThanOrEqual(SOLVED);
    expect(r.clearance!.measured).toBeGreaterThan(0);
  });

  it('the bar turned toward the thin fin stops where 25·cos θ − 0.15·sin θ = 0.26, within 1e-3°; with steps not bounded by the distance it would pass', () => {
    // the control: without the check one step (up to 5°, the most a turn's step is) takes the bar from short of the fin to past it. Short: its
    // leading side 0.25 off its axis clears the fin's corner (0.15, 25); past: its trailing side clears the corner (−0.15, 25) the other way.
    const blind = sweepAssemblyMotion(barDoc(2.5, 120), (c) => parts[c] ?? null, 'motion1', { steps: 10 });
    expect(blind.stop).toEqual({ reason: 'done' });
    const th = blind.frames.map((f) => Math.abs(f.value));
    const short = (t: number) => 25 * Math.cos(t) - 0.15 * Math.sin(t) - 0.25 > 0;
    const past = (t: number) => -25 * Math.cos(t) - 0.15 * Math.sin(t) - 0.25 > 0;
    expect(th.some((t, i) => i > 0 && short(th[i - 1]!) && past(t))).toBe(true);
    const r = run(barDoc(2.5, 120), { steps: 10 });
    expect(r.unknown).toEqual([]);
    expect(r.stop.reason).toBe('contact');
    // the fin's corner (0.15, 25) against the bar's leading side (0.25 off its axis): 25 cos θ − 0.15 sin θ − 0.25 = 0.01
    let lo = 80;
    let hi = 90;
    const f = (deg: number) => 25 * Math.cos((deg * Math.PI) / 180) - 0.15 * Math.sin((deg * Math.PI) / 180) - 0.25 - CONTACT_DISTANCE;
    for (let i = 0; i < 80; i++) [lo, hi] = f((lo + hi) / 2) > 0 ? [(lo + hi) / 2, hi] : [lo, (lo + hi) / 2];
    const truth = lo;
    const value = (Math.abs((r.stop as { value: number }).value) * 180) / Math.PI;
    // a turn's value is radians in the sweep; the solver's error at 25 mm is SOLVED/25 radians
    const slack = (SOLVED / 25) * (180 / Math.PI);
    expect(value).toBeGreaterThanOrEqual(truth - slack);
    expect(value).toBeLessThanOrEqual(truth + 1e-3 + slack);
    for (const f of r.frames) expect((Math.abs(f.value) * 180) / Math.PI).toBeLessThan(truth);
  });

  it('runs again with the same shapes alive: nothing it made is left (liveShapes the same after each run)', () => {
    const counts: number[] = [];
    for (let i = 0; i < 3; i++) {
      run(pinDoc('15', '0'));
      run(barDoc(2.5, 120), { steps: 10 });
      counts.push(kernel.liveShapes);
    }
    expect(counts[0]).toBeGreaterThan(0);
    expect(new Set(counts).size).toBe(1);
  });
});
