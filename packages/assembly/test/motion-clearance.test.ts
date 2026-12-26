/**
 * Motion studies with collisions (ADR 0301 S3, §3.5): the sweep's side of it, against closed forms. The geometry is given by a clearance written
 * here from the shapes' formulas (a box against a wall, a bar against a post), so every truth is worked out from geometry, never read back from
 * the sweep. The kernel's side (`@3db/regen`) is tested with real parts in tests/phase4.
 */
import { describe, expect, it } from 'vitest';
import { axisAngle, IDENTITY_ROTATION, transformPoint, type Pose, type Vec3 } from '@3db/model';
import { CONTACT_DISTANCE, sweepMotion, type ClearancePair, type MateGeometry, type MateSpec, type MateType, type MotionClearance, type SolverBody, type TurnSpec } from '../src';

const at = (position: Vec3, rotation = IDENTITY_ROTATION): Pose => ({ position, rotation: [...rotation] });
const aboutZ = (position: Vec3, deg: number): Pose => at(position, axisAngle([0, 0, 1], (deg * Math.PI) / 180));
const plane = (origin: Vec3, normal: Vec3): MateGeometry => ({ kind: 'plane', origin, normal });
const line = (origin: Vec3, dir: Vec3): MateGeometry => ({ kind: 'line', origin, dir });
const point = (p: Vec3): MateGeometry => ({ kind: 'point', point: p });
const hole = (origin: Vec3): MateGeometry => ({ kind: 'cylinder', origin, axis: [0, 0, 1], radius: 5, convex: false });
const pin = (origin: Vec3): MateGeometry => ({ kind: 'cylinder', origin, axis: [0, 0, 1], radius: 5, convex: true });
const rad = (deg: number) => (deg * Math.PI) / 180;
const mate = (id: string, type: MateType, a: [string | null, MateGeometry], b: [string | null, MateGeometry], extra: Partial<MateSpec> = {}): MateSpec => ({ id, type, a: { body: a[0], geom: a[1] }, b: { body: b[0], geom: b[1] }, ...extra });
const X_AXIS = line([0, 0, 0], [1, 0, 0]);
const Z_AXIS = line([0, 0, 0], [0, 0, 1]);
const TOP = plane([0, 0, 0], [0, 0, 1]);
const BOTTOM = plane([0, 0, 0], [0, 0, -1]);
/**
 * The block's position is solved to every residual ≤ 1e-10·max(1, L) (ADR 0012), L the mean size of the bodies (the base 50 by default, the block
 * 2): a distance read from where the block is, is good to that.
 */
const SOLVED = 1e-10 * ((50 + 2) / 2);

/**
 * A block 2 mm long along x (x − 1 … x + 1 about its origin) that slides on the x axis, driven by its distance from the plane x = 0, toward a wall:
 * a slab from `wall` to `wall + thick` along x. Their distance is the gap along x, 0 once they overlap.
 */
function slider(wall: number, thick: number, horizonCut = true) {
  const bodies: SolverBody[] = [
    { id: 'base', fixed: true, pose: at([0, 0, 0]) },
    { id: 'block', fixed: false, pose: at([5, 0.2, 0.1]), pivot: [0, 0, 0], size: 2 },
  ];
  const specs: MateSpec[] = [
    mate('onAxis', 'coincident', [null, X_AXIS], ['block', point([0, 0, 0])]),
    mate('flat', 'coincident', [null, TOP], ['block', BOTTOM], { align: 'antiAligned' }),
    mate('square', 'parallel', [null, X_AXIS], ['block', line([0, 0, 0], [1, 0, 0])]),
    mate('drive', 'distance', [null, plane([0, 0, 0], [1, 0, 0])], ['block', plane([0, 0, 0], [-1, 0, 0])], { value: 5 }),
  ];
  const calls: number[] = [];
  const clearance: MotionClearance = {
    reach: (id, pivot) => (id === 'block' ? Math.hypot(1 + Math.abs(pivot[0]), 1 + Math.abs(pivot[1]), 1 + Math.abs(pivot[2])) : 0),
    measure(poses, horizon) {
      const x = transformPoint(poses.get('block')!, [0, 0, 0])[0];
      const gap = Math.max(0, wall - (x + 1), x - 1 - (wall + thick));
      calls.push(x);
      const exact = !horizonCut || gap <= horizon;
      const pair: ClearancePair = {
        a: 'block',
        b: 'wall',
        bodies: ['block', 'base'],
        lower: exact ? gap : 0.9 * gap,
        exact: exact ? { distance: gap, pointA: [x + 1, 0, 0], pointB: [wall, 0, 0] } : null,
      };
      return [pair];
    },
    name: (id) => `«${id}»`,
  };
  return { bodies, specs, clearance, calls };
}

/**
 * A bar from its pivot out to 40 mm along its x, 2 mm thick (1 mm either side), turning about z; a post of radius 0.5 at (0, 35). The bar comes
 * within d of the post's axis where 35·sin φ = d, φ the angle left between them (bar at θ, post at 90°): contact at 35·sin φ = 0.5 + 1 + 0.01.
 */
function barAndPost() {
  const bodies: SolverBody[] = [
    { id: 'base', fixed: true, pose: at([0, 0, 0]) },
    { id: 'bar', fixed: false, pose: aboutZ([0, 0, 0], 0), pivot: [20, 0, 0], size: 21 },
  ];
  const specs: MateSpec[] = [
    mate('axis', 'concentric', [null, Z_AXIS], ['bar', hole([0, 0, 0])]),
    mate('flat', 'coincident', [null, TOP], ['bar', BOTTOM], { align: 'antiAligned' }),
  ];
  const turn: TurnSpec = { axis: { body: null, geom: Z_AXIS }, a: { body: null, geom: X_AXIS }, b: { body: 'bar', geom: line([0, 0, 0], [1, 0, 0]) } };
  const post: Vec3 = [0, 35, 0];
  const clearance: MotionClearance = {
    reach: (id, pivot) => (id === 'bar' ? Math.max(Math.hypot(pivot[0], 1 + Math.abs(pivot[1])), Math.hypot(40 - pivot[0], 1 + Math.abs(pivot[1]))) : 0), // the bar's corners, from its pivot
    measure(poses) {
      const pose = poses.get('bar')!;
      const o = transformPoint(pose, [0, 0, 0]);
      const e = transformPoint(pose, [40, 0, 0]);
      const d: Vec3 = [e[0] - o[0], e[1] - o[1], 0];
      const s = Math.max(0, Math.min(1, ((post[0] - o[0]) * d[0] + (post[1] - o[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1])));
      const near: Vec3 = [o[0] + s * d[0], o[1] + s * d[1], 0];
      const gap = Math.max(0, Math.hypot(post[0] - near[0], post[1] - near[1]) - 0.5 - 1);
      return [{ a: 'bar', b: 'post', bodies: ['bar', 'base'], lower: gap, exact: { distance: gap, pointA: near, pointB: post } }];
    },
  };
  return { bodies, specs, turn, clearance };
}

/**
 * A slider-crank driven by the crank's turn about z (S1's fixture): the crank r, the rod l, the slider's pin at x(θ) = r cos θ + √(l² − r² sin² θ),
 * placed near θ = `startDeg` on the + root. The slider is a plate 0.02 thick (x ± 0.01) moving toward a wall x ∈ [W − 0.02, W].
 */
function crankToWall(r: number, l: number, startDeg: number, W: number) {
  const th = rad(startDeg);
  const px = r * Math.cos(th);
  const py = r * Math.sin(th);
  const sx = px + Math.sqrt(Math.max(0, l * l - py * py));
  const rodDeg = (Math.atan2(-py, sx - px) * 180) / Math.PI;
  const x = (t: number) => r * Math.cos(t) + Math.sqrt(l * l - r * r * Math.sin(t) ** 2);
  const bodies: SolverBody[] = [
    { id: 'base', fixed: true, pose: at([0, 0, 0]) },
    { id: 'crank', fixed: false, pose: aboutZ([0.3, -0.2, 0.1], startDeg + 2), pivot: [r / 2, 0, 0], size: r / 2 + 5 },
    { id: 'rod', fixed: false, pose: aboutZ([px + 0.4, py - 0.3, 0], rodDeg - 1.5), pivot: [l / 2, 0, 0], size: l / 2 + 5 },
    { id: 'slider', fixed: false, pose: aboutZ([sx + 0.5, 0.2, 0], 1), pivot: [0, 0, 0], size: 10 },
  ];
  const specs: MateSpec[] = [
    mate('crankAxis', 'concentric', [null, Z_AXIS], ['crank', hole([0, 0, 0])]),
    mate('crankFlat', 'coincident', [null, TOP], ['crank', BOTTOM], { align: 'antiAligned' }),
    mate('rodOnCrank', 'concentric', ['crank', pin([r, 0, 0])], ['rod', hole([0, 0, 0])]),
    mate('rodFlat', 'coincident', [null, TOP], ['rod', BOTTOM], { align: 'antiAligned' }),
    mate('rodOnSlider', 'concentric', ['rod', hole([l, 0, 0])], ['slider', pin([0, 0, 0])]),
    mate('sliderOnAxis', 'coincident', [null, X_AXIS], ['slider', point([0, 0, 0])]),
    mate('sliderFlat', 'coincident', [null, TOP], ['slider', BOTTOM], { align: 'antiAligned' }),
    mate('sliderSquare', 'parallel', [null, X_AXIS], ['slider', line([0, 0, 0], [1, 0, 0])]),
  ];
  const turn: TurnSpec = { axis: { body: null, geom: Z_AXIS }, a: { body: null, geom: X_AXIS }, b: { body: 'crank', geom: line([0, 0, 0], [1, 0, 0]) } };
  const clearance: MotionClearance = {
    reach: (id, pivot) => (id === 'slider' ? Math.hypot(0.01 + Math.abs(pivot[0]), Math.abs(pivot[1]), Math.abs(pivot[2])) : 0),
    measure(poses) {
      const s = transformPoint(poses.get('slider')!, [0, 0, 0])[0];
      const gap = Math.max(0, s - 0.01 - W, W - 0.02 - (s + 0.01));
      return [{ a: 'slider', b: 'wall', bodies: ['slider', 'base'], lower: gap, exact: { distance: gap, pointA: [s - 0.01, 0, 0], pointB: [W, 0, 0] } }];
    },
  };
  const sliderAt = (f: { poses: ReadonlyMap<string, Pose> }): number => transformPoint(f.poses.get('slider')!, [0, 0, 0])[0];
  /** The driver value where the plate is 0.01 from the wall, between `lo` and `hi` (x falls from one to the other). */
  const contact = (lo: number, hi: number) => {
    for (let i = 0; i < 100; i++) [lo, hi] = x((lo + hi) / 2) - 0.01 - W > CONTACT_DISTANCE ? [(lo + hi) / 2, hi] : [lo, (lo + hi) / 2];
    return hi;
  };
  return { bodies, specs, turn, clearance, x, sliderAt, contact };
}

describe('collisions in a motion study, against closed forms (ADR 0301 S3)', () => {
  it('a block slid toward a wall stops at the contact, found within 1e-3 mm of where the gap is 0.01 mm; the frames end before it', () => {
    const { bodies, specs, clearance } = slider(30, 5);
    const sweep = sweepMotion(bodies, specs, { mate: 'drive', from: 5, to: 50 }, { clearance });
    expect(sweep.stop.reason).toBe('contact');
    const stop = sweep.stop as Extract<typeof sweep.stop, { reason: 'contact' }>;
    // touching where 30 − (x + 1) = 0.01: x = 28.99; the contact value found is on the touching side, within the tolerance
    const truth = 30 - 1 - CONTACT_DISTANCE;
    expect(stop.value).toBeGreaterThanOrEqual(truth - 1e-9);
    expect(stop.value).toBeLessThanOrEqual(truth + 1e-3);
    expect([stop.a, stop.b]).toEqual(['block', 'wall']);
    expect(stop.message).toMatch(/«block»/);
    const last = sweep.frames.at(-1)!.value;
    expect(last).toBeLessThan(truth);
    expect(stop.value - last).toBeLessThanOrEqual(1e-3 + 1e-9);
    expect(sweep.clearance!.contact!.distance).toBeLessThanOrEqual(CONTACT_DISTANCE);
    // the least clearance before the contact is just over 0.01 mm, at the last frame kept
    expect(sweep.clearance!.least!.distance).toBeGreaterThan(CONTACT_DISTANCE);
    expect(sweep.clearance!.least!.distance).toBeLessThan(CONTACT_DISTANCE + 1e-3 + 1e-9);
  });

  it('a wall thinner than the nominal step (0.05 mm, steps of 5 mm) is not passed through, though the frames without the check land either side of it', () => {
    const { bodies, specs, clearance } = slider(30, 0.05);
    // the control: without the check one step takes the block (x − 1 … x + 1) from short of the wall (x 30 … 30.05) to past it
    const blind = sweepMotion(bodies, specs, { mate: 'drive', from: 2.5, to: 47.5 }, { steps: 9 });
    expect(blind.stop).toEqual({ reason: 'done' });
    const xs = blind.frames.map((f) => transformPoint(f.poses.get('block')!, [0, 0, 0])[0]);
    expect(xs.some((x, i) => i > 0 && xs[i - 1]! + 1 < 30 && x - 1 > 30.05)).toBe(true);
    const sweep = sweepMotion(bodies, specs, { mate: 'drive', from: 2.5, to: 47.5 }, { steps: 9, clearance });
    expect(sweep.stop.reason).toBe('contact');
    expect((sweep.stop as { value: number }).value).toBeLessThanOrEqual(30 - 1 - CONTACT_DISTANCE + 1e-3);
    expect((sweep.stop as { value: number }).value).toBeGreaterThanOrEqual(30 - 1 - CONTACT_DISTANCE - 1e-9);
    for (const f of sweep.frames) expect(transformPoint(f.poses.get('block')!, [0, 0, 0])[0]).toBeLessThan(29);
  });

  it('a clear path: done, the least clearance is the closest it came (exact at the end value), and no contact', () => {
    const { bodies, specs, clearance } = slider(30, 5);
    const sweep = sweepMotion(bodies, specs, { mate: 'drive', from: 5, to: 20 }, { clearance });
    expect(sweep.stop).toEqual({ reason: 'done' });
    expect(sweep.clearance!.contact).toBeNull();
    expect(sweep.clearance!.least!.value).toBe(20);
    expect(Math.abs(sweep.clearance!.least!.distance - (30 - 21))).toBeLessThanOrEqual(SOLVED);
  });

  it('a pair touching at the start is reported apart and not asked about: the block starts against the wall and slides away from it', () => {
    const { bodies, specs, clearance } = slider(30, 5);
    const sweep = sweepMotion(bodies, specs, { mate: 'drive', from: 29, to: 10 }, { clearance });
    expect(sweep.stop).toEqual({ reason: 'done' });
    expect(sweep.clearance!.startContacts.map((c) => [c.a, c.b])).toEqual([['block', 'wall']]);
    expect(sweep.clearance!.startContacts[0]!.distance).toBeLessThan(1e-9);
    expect(sweep.clearance!.least).toBeNull();
  });

  it('a bar turning toward a thin post stops where 35·sin φ = 1.51 (φ the angle left), within 1e-3°', () => {
    const { bodies, specs, turn, clearance } = barAndPost();
    const sweep = sweepMotion(bodies, specs, { turn, from: 0, to: rad(180) }, { clearance });
    expect(sweep.stop.reason).toBe('contact');
    const truth = Math.PI / 2 - Math.asin((0.5 + 1 + CONTACT_DISTANCE) / 35);
    const value = (sweep.stop as { value: number }).value;
    expect(value).toBeGreaterThanOrEqual(truth - 1e-9);
    expect(value).toBeLessThanOrEqual(truth + rad(1e-3) + 1e-9);
    // a post 1 mm thick, 35 mm out: without the reach bound a step of 5° moves the bar 3 mm there
    for (const f of sweep.frames) expect(f.value).toBeLessThan(truth);
  });

  it('a pair further apart than the least clearance so far is only bounded, not measured: a block moving away from the wall is measured once', () => {
    const { bodies, specs, clearance, calls } = slider(30, 5);
    const sweep = sweepMotion(bodies, specs, { mate: 'drive', from: 25, to: 5 }, { clearance });
    expect(sweep.stop).toEqual({ reason: 'done' });
    expect(calls.length).toBe(sweep.frames.length + 1); // and the start once more, when the block is first seen to move
    // at the start the pair is only asked whether it touches (it does not); once the block is seen to move, its start's 4 mm is measured and is the
    // least, and the wall is further than that in every frame
    expect(sweep.clearance!.measured).toBe(1);
    expect(sweep.clearance!.least!.value).toBe(25);
    expect(Math.abs(sweep.clearance!.least!.distance - 4)).toBeLessThanOrEqual(SOLVED);
  });

  it('a close pair where nothing moves is no clearance of the study and does not shorten the steps', () => {
    const plain = slider(30, 5);
    const without = sweepMotion(plain.bodies, plain.specs, { mate: 'drive', from: 5, to: 20 }, { clearance: plain.clearance });
    // 0.05 apart: were its gap shared with the block's rate (≈ 1 mm per mm), steps of 0.025 mm; the block's own steps are 0.075
    const idle: ClearancePair = { a: 'shelf', b: 'wall', bodies: ['base', 'base2'], lower: 0.05, exact: { distance: 0.05, pointA: [0, 9, 0], pointB: [0, 9.05, 0] } };
    const withIdle: MotionClearance = { ...plain.clearance, measure: (poses, horizon) => [...plain.clearance.measure(poses, horizon), idle] };
    const sweep = sweepMotion(plain.bodies, plain.specs, { mate: 'drive', from: 5, to: 20 }, { clearance: withIdle });
    expect(sweep.stop).toEqual({ reason: 'done' });
    expect(sweep.frames.map((f) => f.value)).toEqual(without.frames.map((f) => f.value));
    expect(sweep.clearance!.least!.a).toBe('block');
  });

  it('the next step is sized from the distance (not found by trial): a block slid at a constant rate toward a wall has no step tried and halved', () => {
    const { bodies, specs, clearance } = slider(30, 5);
    const sweep = sweepMotion(bodies, specs, { mate: 'drive', from: 2.5, to: 47.5 }, { steps: 9, clearance });
    expect(sweep.stop.reason).toBe('contact');
    // one solve for the start, one per frame kept after it, one for the step that touched, one per halving of the contact's interval (5 mm to 1e-3 mm:
    // at most ⌈log2(5000)⌉ = 13); a step tried and halved would be one more
    const kept = sweep.frames.length - 1;
    expect(sweep.solves).toBeLessThanOrEqual(1 + kept + 1 + 13);
  });

  it('a slider-crank from 0°: the slider speeds up (its drop grows as θ²), so the last step understates the next; it still stops at a wall 0.02 thick', () => {
    const W = 79.5;
    const { bodies, specs, turn, clearance, x, sliderAt, contact } = crankToWall(20, 60, 0, W);
    expect(x(0)).toBe(80);
    // the control: without the check one step takes the plate from short of the wall to past it
    const blind = sweepMotion(bodies, specs, { turn, from: 0, to: rad(60) }, { steps: 12 });
    expect(blind.stop).toEqual({ reason: 'done' });
    const xs = blind.frames.map(sliderAt);
    expect(xs.some((v, i) => i > 0 && xs[i - 1]! - 0.01 > W && v + 0.01 < W - 0.02)).toBe(true);
    const sweep = sweepMotion(bodies, specs, { turn, from: 0, to: rad(60) }, { steps: 12, clearance });
    expect(sweep.stop.reason).toBe('contact');
    const truth = contact(0, rad(60));
    const value = (sweep.stop as { value: number }).value;
    // x moves ≈ 27 mm per radian there: the solver's 2e-8 mm is ≈ 1e-9 rad
    expect(value).toBeGreaterThanOrEqual(truth - 1e-8);
    expect(value).toBeLessThanOrEqual(truth + rad(1e-3) + 1e-8);
  });

  it('a short rod (r 40, l 20) near its dead point at 30°: the slider moves like √(30° − θ), no step can be judged by the last one; the wall is still met', () => {
    // x(29°) ≈ 39.9, x(30°) = 34.64: the last degree moves the slider 5 mm, faster and faster. A wall at 37: without the check made before each
    // step (the bound of how far the step moved the pair), sizing steps from the last one's rate lets the slider through it (measured 2026-12-17)
    const W = 37;
    const { bodies, specs, turn, clearance, x, sliderAt, contact } = crankToWall(40, 20, 10, W);
    const blind = sweepMotion(bodies, specs, { turn, from: rad(10), to: rad(29.9999) }, { steps: 4 });
    const xs = blind.frames.map(sliderAt);
    expect(xs.some((v, i) => i > 0 && xs[i - 1]! - 0.01 > W && v + 0.01 < W - 0.02)).toBe(true);
    const sweep = sweepMotion(bodies, specs, { turn, from: rad(10), to: rad(29.9999) }, { steps: 4, clearance });
    expect(sweep.stop.reason).toBe('contact');
    const truth = contact(rad(10), rad(29.9999));
    expect(x(truth) - 0.01 - W).toBeCloseTo(CONTACT_DISTANCE, 9);
    const value = (sweep.stop as { value: number }).value;
    // x′ is large here: the contact is placed in the driver to 1e-3°, which is a gap well within the plate's thickness
    expect(value).toBeGreaterThanOrEqual(truth - 1e-7);
    expect(value).toBeLessThanOrEqual(truth + rad(1e-3) + 1e-7);
    for (const f of sweep.frames) expect(sliderAt(f) - 0.01).toBeGreaterThan(W);
  });

  it('a wheel turning about its own pivot (no move of the pivot to bound it) does not pass a thin post: the reach bounds the turn', () => {
    // a spoke from the wheel's centre out to 40 along its x, 0.4 wide; a post r 0.2 at (0, 30); the wheel's pivot is its centre, on the axis
    const bodies: SolverBody[] = [
      { id: 'base', fixed: true, pose: at([0, 0, 0]) },
      { id: 'wheel', fixed: false, pose: aboutZ([0.2, -0.1, 0.1], 3), pivot: [0, 0, 0], size: 40 },
    ];
    const specs: MateSpec[] = [mate('axis', 'concentric', [null, Z_AXIS], ['wheel', hole([0, 0, 0])]), mate('flat', 'coincident', [null, TOP], ['wheel', BOTTOM], { align: 'antiAligned' })];
    const turn: TurnSpec = { axis: { body: null, geom: Z_AXIS }, a: { body: null, geom: X_AXIS }, b: { body: 'wheel', geom: line([0, 0, 0], [1, 0, 0]) } };
    const post: Vec3 = [0, 30, 0];
    const clearance: MotionClearance = {
      reach: (id, pivot) => (id === 'wheel' ? Math.hypot(40 - pivot[0], 0.2 + Math.abs(pivot[1])) : 0),
      measure(poses) {
        const pose = poses.get('wheel')!;
        const o = transformPoint(pose, [0, 0, 0]);
        const e = transformPoint(pose, [40, 0, 0]);
        const d: Vec3 = [e[0] - o[0], e[1] - o[1], 0];
        const s = Math.max(0, Math.min(1, ((post[0] - o[0]) * d[0] + (post[1] - o[1]) * d[1]) / (d[0] * d[0] + d[1] * d[1])));
        const near: Vec3 = [o[0] + s * d[0], o[1] + s * d[1], 0];
        const gap = Math.max(0, Math.hypot(post[0] - near[0], post[1] - near[1]) - 0.2 - 0.2);
        return [{ a: 'wheel', b: 'post', bodies: ['wheel', 'base'], lower: gap, exact: { distance: gap, pointA: near, pointB: post } }];
      },
    };
    // the control: 5° at 30 mm is 2.6 mm, more than the 0.8 of spoke and post: one step goes from one side of the post to the other
    const blind = sweepMotion(bodies, specs, { turn, from: rad(2.5), to: rad(120) }, { steps: 10 });
    const side = (f: { poses: ReadonlyMap<string, Pose> }) => Math.sign(transformPoint(f.poses.get('wheel')!, [30, 0, 0])[0]);
    expect(blind.frames.some((f, i) => i > 0 && side(blind.frames[i - 1]!) > 0 && side(f) < 0)).toBe(true);
    const sweep = sweepMotion(bodies, specs, { turn, from: rad(2.5), to: rad(120) }, { steps: 10, clearance });
    expect(sweep.stop.reason).toBe('contact');
    // touching where 30 sin φ = 0.41 (φ = 90° − θ, the post's centre from the spoke's axis)
    const truth = Math.PI / 2 - Math.asin((0.4 + CONTACT_DISTANCE) / 30);
    const value = (sweep.stop as { value: number }).value;
    expect(value).toBeGreaterThanOrEqual(truth - 1e-9);
    expect(value).toBeLessThanOrEqual(truth + rad(1e-3) + 1e-9);
  });
});
