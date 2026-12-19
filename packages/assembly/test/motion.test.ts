/**
 * Motion studies (ADR 0301 S1, S2): the sweep against closed forms. Every truth here is worked out from the mechanism's geometry, never read back from
 * the solver: the slider of a slider-crank at x = r·cosθ + √(l² − r²·sin²θ); a short rod (l < r) that cannot pass r·sinθ = l; an arm whose limit
 * leaves it only the other solution.
 */
import { describe, expect, it } from 'vitest';
import { axisAngle, IDENTITY_ROTATION, transformPoint, type Pose, type Vec3 } from '@3db/model';
import { driverValue, measureMate, measureTurn, MotionError, placed, sweepMotion, turnValue, type MateGeometry, type MateSpec, type MateType, type MotionDrive, type SolverBody, type TurnSpec } from '../src';

const at = (position: Vec3, rotation = IDENTITY_ROTATION): Pose => ({ position, rotation: [...rotation] });
const aboutZ = (position: Vec3, deg: number): Pose => at(position, axisAngle([0, 0, 1], (deg * Math.PI) / 180));
const plane = (origin: Vec3, normal: Vec3): MateGeometry => ({ kind: 'plane', origin, normal });
const line = (origin: Vec3, dir: Vec3): MateGeometry => ({ kind: 'line', origin, dir });
const point = (p: Vec3): MateGeometry => ({ kind: 'point', point: p });
const pin = (origin: Vec3): MateGeometry => ({ kind: 'cylinder', origin, axis: [0, 0, 1], radius: 5, convex: true });
const hole = (origin: Vec3): MateGeometry => ({ kind: 'cylinder', origin, axis: [0, 0, 1], radius: 5, convex: false });
const rad = (deg: number) => (deg * Math.PI) / 180;

const mate = (id: string, type: MateType, a: [string | null, MateGeometry], b: [string | null, MateGeometry], extra: Partial<MateSpec> = {}): MateSpec => ({
  id,
  type,
  a: { body: a[0], geom: a[1] },
  b: { body: b[0], geom: b[1] },
  ...extra,
});

const BASE_TOP = plane([0, 0, 0], [0, 0, 1]);
const BOTTOM = plane([0, 0, 0], [0, 0, -1]);
const X_AXIS = line([0, 0, 0], [1, 0, 0]);
const Z_AXIS = line([0, 0, 0], [0, 0, 1]);

/**
 * A slider-crank in the plane z = 0: the crank turns about the z axis (its pivot hole at its origin, its pin at (r, 0, 0)); the rod's holes are at its
 * origin and at (l, 0, 0); the slider's pin is at its origin and stays on the x axis. The driver is the angle between the crank's x line and the
 * assembly's x axis. Placed near the solution with the slider on +x, so the sweep follows the + root.
 */
function sliderCrank(r: number, l: number, startDeg: number) {
  const th = rad(startDeg);
  const px = r * Math.cos(th);
  const py = r * Math.sin(th);
  const sx = px + Math.sqrt(Math.max(0, l * l - py * py));
  const rodDeg = (Math.atan2(-py, sx - px) * 180) / Math.PI;
  const bodies: SolverBody[] = [
    { id: 'base', fixed: true, pose: at([0, 0, 0]) },
    { id: 'crank', fixed: false, pose: aboutZ([0.3, -0.2, 0.1], startDeg + 2), pivot: [r / 2, 0, 0], size: r / 2 + 5 },
    { id: 'rod', fixed: false, pose: aboutZ([px + 0.4, py - 0.3, 0], rodDeg - 1.5), pivot: [l / 2, 0, 0], size: l / 2 + 5 },
    { id: 'slider', fixed: false, pose: aboutZ([sx + 0.5, 0.2, 0], 1), pivot: [0, 0, 0], size: 10 },
  ];
  const specs: MateSpec[] = [
    mate('crankAxis', 'concentric', [null, Z_AXIS], ['crank', hole([0, 0, 0])]),
    mate('crankFlat', 'coincident', [null, BASE_TOP], ['crank', BOTTOM], { align: 'antiAligned' }),
    mate('drive', 'angle', [null, X_AXIS], ['crank', line([0, 0, 0], [1, 0, 0])], { value: th }),
    mate('rodOnCrank', 'concentric', ['crank', pin([r, 0, 0])], ['rod', hole([0, 0, 0])]),
    mate('rodFlat', 'coincident', [null, BASE_TOP], ['rod', BOTTOM], { align: 'antiAligned' }),
    mate('rodOnSlider', 'concentric', ['rod', hole([l, 0, 0])], ['slider', pin([0, 0, 0])]),
    mate('sliderOnAxis', 'coincident', [null, X_AXIS], ['slider', point([0, 0, 0])]),
    mate('sliderFlat', 'coincident', [null, BASE_TOP], ['slider', BOTTOM], { align: 'antiAligned' }),
    mate('sliderSquare', 'parallel', [null, X_AXIS], ['slider', line([0, 0, 0], [1, 0, 0])]),
  ];
  return { bodies, specs };
}

const sliderX = (poses: ReadonlyMap<string, Pose>) => transformPoint(poses.get('slider')!, [0, 0, 0]);
const crankPin = (poses: ReadonlyMap<string, Pose>, r: number) => transformPoint(poses.get('crank')!, [r, 0, 0]);

describe('sweepMotion against closed forms (ADR 0301 S1)', () => {
  it('slider-crank r = 20, l = 60 from 10° to 170°: every frame has the slider at r·cosθ + √(l² − r²·sin²θ), the crank at θ, and the driver measures θ', () => {
    const r = 20;
    const l = 60;
    const { bodies, specs } = sliderCrank(r, l, 10);
    const sweep = sweepMotion(bodies, specs, { mate: 'drive', from: rad(10), to: rad(170) });
    expect(sweep.stop).toEqual({ reason: 'done' });
    expect(sweep.frames[0]!.value).toBe(rad(10));
    expect(sweep.frames.at(-1)!.value).toBe(rad(170));
    // 200 nominal steps, the first ones smaller: about 200 frames, every value larger than the one before
    expect(sweep.frames.length).toBeGreaterThanOrEqual(201);
    expect(sweep.frames.length).toBeLessThan(220);
    const spec = specs.find((s) => s.id === 'drive')!;
    let worst = 0;
    for (const [i, f] of sweep.frames.entries()) {
      if (i > 0) expect(f.value).toBeGreaterThan(sweep.frames[i - 1]!.value);
      const th = f.value;
      const s = sliderX(f.poses);
      const truth = r * Math.cos(th) + Math.sqrt(l * l - r * r * Math.sin(th) ** 2);
      worst = Math.max(worst, Math.abs(s[0] - truth), Math.abs(s[1]), Math.abs(s[2]));
      const p = crankPin(f.poses, r);
      worst = Math.max(worst, Math.abs(p[0] - r * Math.cos(th)), Math.abs(p[1] - r * Math.sin(th)));
      // the solver stops at every residual ≤ 1e-10·max(1, L); an angle mate's residual is L·(cos φ − cos θ), so φ is good to 1e-10 / sin θ
      expect(Math.abs(driverValue(spec, f.poses)! - th)).toBeLessThanOrEqual(1e-10 / Math.sin(th));
    }
    // the solver converges to 1e-10·L (L ≈ 20 here): a few 1e-9 mm
    expect(worst).toBeLessThan(1e-7);
  });

  it('runs backwards the same way: from 170° to 10° gives the same slider positions', () => {
    const { bodies, specs } = sliderCrank(20, 60, 170);
    const sweep = sweepMotion(bodies, specs, { mate: 'drive', from: rad(170), to: rad(10) });
    expect(sweep.stop).toEqual({ reason: 'done' });
    for (const f of sweep.frames) {
      const truth = 20 * Math.cos(f.value) + Math.sqrt(3600 - 400 * Math.sin(f.value) ** 2);
      expect(sliderX(f.poses)[0]).toBeCloseTo(truth, 7);
    }
  });

  it('a rod shorter than the crank (r = 40, l = 20) cannot pass r·sinθ = l (30°): the sweep stops just before 30° and says so; every frame it kept is right', () => {
    const r = 40;
    const l = 20;
    const { bodies, specs } = sliderCrank(r, l, 10);
    const sweep = sweepMotion(bodies, specs, { mate: 'drive', from: rad(10), to: rad(80) });
    expect(sweep.stop.reason).not.toBe('done');
    const stop = sweep.stop as Exclude<typeof sweep.stop, { reason: 'done' }>;
    expect(stop.value).toBe(sweep.frames.at(-1)!.value);
    // the last frame is within the smallest step (0.35°/64 … two of them) of the dead point, and never past it
    expect(stop.value).toBeLessThanOrEqual(rad(30) + 1e-12);
    expect(stop.value).toBeGreaterThan(rad(29.5));
    expect(stop.message).toMatch(/°/);
    for (const f of sweep.frames) {
      const truth = r * Math.cos(f.value) + Math.sqrt(Math.max(0, l * l - r * r * Math.sin(f.value) ** 2));
      expect(sliderX(f.poses)[0]).toBeCloseTo(truth, 4); // near the dead point x moves like √(30° − θ): the slope is unbounded, so 1e-4 mm
    }
  });

  it('an arm whose limit leaves it only the other solution, a few degrees away: the solver takes it, and the sweep stops there as a change of solution', () => {
    // The arm turns about z; the driver is its angle to the x axis, θ, which either way round satisfies (the angle mate compares cosines). A limit
    // keeps its angle to the 45° line at most 49°. It starts at −2°: 47° from that line. On the −θ side the angle to it is 45° + θ, so past
    // θ = 4° only +θ is left (45° − θ), 2θ ≈ 8° of turn away. The arm's far end is 40 mm out: such a turn moves it about 5.6 mm at once.
    const W = line([0, 0, 0], [Math.SQRT1_2, Math.SQRT1_2, 0]);
    const bodies: SolverBody[] = [
      { id: 'base', fixed: true, pose: at([0, 0, 0]) },
      { id: 'arm', fixed: false, pose: aboutZ([0, 0, 0], -2), pivot: [20, 0, 0], size: 25 },
    ];
    const specs: MateSpec[] = [
      mate('axis', 'concentric', [null, Z_AXIS], ['arm', hole([0, 0, 0])]),
      mate('flat', 'coincident', [null, BASE_TOP], ['arm', BOTTOM], { align: 'antiAligned' }),
      mate('drive', 'angle', [null, X_AXIS], ['arm', line([0, 0, 0], [1, 0, 0])], { value: rad(2) }),
      mate('limit', 'angle', [null, W], ['arm', line([0, 0, 0], [1, 0, 0])], { value: rad(47), max: rad(49) }),
    ];
    const sweep = sweepMotion(bodies, specs, { mate: 'drive', from: rad(2), to: rad(10) });
    const tip = (p: ReadonlyMap<string, Pose>) => transformPoint(p.get('arm')!, [40, 0, 0]);
    // every frame kept is on the −θ side: the jump to +θ was not taken as a frame
    for (const f of sweep.frames) expect(tip(f.poses)[1]).toBeLessThan(0);
    expect(sweep.stop.reason).toBe('branch');
    const stop = sweep.stop as Extract<typeof sweep.stop, { reason: 'branch' }>;
    // A mate holds at |residual| ≤ 1e-6·max(1, L) (ADR 0012); for an angle that is |cos φ − cos θ| ≤ 1e-6, so the driver may sit 1e-6 / sin 4° and the
    // limit 1e-6 / sin 49° from exact: the −θ side is accepted that far past 4°, and no farther.
    expect(stop.value).toBeLessThanOrEqual(rad(4) + 1e-6 / Math.sin(rad(4)) + 1e-6 / Math.sin(rad(49)));
    expect(stop.value).toBeGreaterThan(rad(3.9));
  });
});

describe('sweepMotion refuses what cannot run, before solving anything (ADR 0301 §3.2)', () => {
  const { bodies, specs } = sliderCrank(20, 60, 10);
  const refused = (drive: { mate: string; from: number; to: number }, specList = specs) => {
    try {
      sweepMotion(bodies, specList, drive);
    } catch (e) {
      expect(e).toBeInstanceOf(MotionError);
      return (e as Error).message;
    }
    throw new Error('not refused');
  };
  it('a mate that is not there, or is not a distance or angle mate', () => {
    expect(refused({ mate: 'nope', from: 0.5, to: 1 })).toMatch(/nope/);
    expect(refused({ mate: 'crankAxis', from: 0.5, to: 1 })).toMatch(/concentric/);
  });
  it('NaN, infinities and equal ends', () => {
    expect(refused({ mate: 'drive', from: Number.NaN, to: 1 })).toBeTruthy();
    expect(refused({ mate: 'drive', from: 0.5, to: Number.POSITIVE_INFINITY })).toBeTruthy();
    expect(refused({ mate: 'drive', from: 1, to: 1 })).toBeTruthy();
  });
  it('an angle at or past 0° or 180° (within 1°), never moved inside', () => {
    expect(refused({ mate: 'drive', from: rad(0.5), to: rad(90) })).toMatch(/°/);
    expect(refused({ mate: 'drive', from: rad(90), to: rad(179.5) })).toMatch(/°/);
    expect(refused({ mate: 'drive', from: rad(-20), to: rad(90) })).toMatch(/°/);
  });
  it('a negative distance, and values outside the mate limits', () => {
    const dist = specs.map((s) => (s.id === 'drive' ? { ...s, type: 'distance' as const, value: 5 } : s));
    expect(refused({ mate: 'drive', from: -1, to: 5 }, dist)).toBeTruthy();
    const limited = specs.map((s) => (s.id === 'drive' ? { ...s, min: rad(20), max: rad(100) } : s));
    expect(refused({ mate: 'drive', from: rad(10), to: rad(90) }, limited)).toMatch(/20°.*100°/);
    expect(refused({ mate: 'drive', from: rad(30), to: rad(110) }, limited)).toMatch(/20°.*100°/);
  });
  it('a start the mechanism cannot reach (r = 40, l = 20 at 60°)', () => {
    const short = sliderCrank(40, 20, 10);
    expect(() => sweepMotion(short.bodies, short.specs, { mate: 'drive', from: rad(60), to: rad(70) }, { nameOf: (id) => `«${id}»` })).toThrow(/«rod|«slider/);
  });
  it('a limited driver inside its limits is driven to the values asked, its limits lifted while it is driven', () => {
    const limited = specs.map((s) => (s.id === 'drive' ? { ...s, min: rad(5), max: rad(100) } : s));
    const sweep = sweepMotion(bodies, limited, { mate: 'drive', from: rad(20), to: rad(90) }, { steps: 20 });
    expect(sweep.stop).toEqual({ reason: 'done' });
    const truth = 20 * Math.cos(rad(90)) + Math.sqrt(3600 - 400);
    expect(sliderX(sweep.frames.at(-1)!.poses)[0]).toBeCloseTo(truth, 7);
  });
});

describe('measureMate and driverValue read the value a mate compares (ADR 0301 §3.2)', () => {
  const D: MateSpec = mate('d', 'distance', [null, plane([0, 0, 0], [0, 0, 1])], ['b', plane([0, 0, 0], [0, 0, -1])], { value: 7 });
  it('plane to plane: the gap along a\'s normal, the other side with flip', () => {
    const poses = new Map([['b', at([3, -2, 12.5])]]);
    expect(driverValue(D, poses)).toBeCloseTo(12.5, 12);
    expect(driverValue({ ...D, flip: true }, poses)).toBeCloseTo(-12.5, 12);
  });
  it('axis to centre and centre to centre: the distances themselves', () => {
    const a = line([0, 0, 0], [0, 0, 1]);
    expect(measureMate({ ...D, a: { body: null, geom: a } }, a, point([3, 4, 9]))).toBeCloseTo(5, 12);
    expect(measureMate(D, point([1, 1, 1]), point([4, 5, 1]))).toBeCloseTo(5, 12);
  });
  it('angle: between two lines, and between a plane and a line; null for a mate that has no value', () => {
    const A: MateSpec = { ...D, type: 'angle' };
    const turned = placed(line([0, 0, 0], [1, 0, 0]), aboutZ([0, 0, 0], 37));
    expect(measureMate(A, X_AXIS, turned)).toBeCloseTo(rad(37), 12);
    expect(measureMate(A, BASE_TOP, line([0, 0, 0], [Math.cos(rad(20)), 0, Math.sin(rad(20))]))).toBeCloseTo(rad(20), 12);
    expect(measureMate({ ...D, type: 'coincident' }, BASE_TOP, BOTTOM)).toBeNull();
  });
  it('a component without a pose reads as null', () => {
    expect(driverValue(D, new Map())).toBeNull();
  });
});

// ---------------------------------------------------------------- the turn driver (ADR 0301 S2, §3.3)

/** x brought into (−π, π]. */
const wrapPi = (x: number) => x - 2 * Math.PI * Math.ceil((x - Math.PI) / (2 * Math.PI));
const WHEEL_X = line([0, 0, 0], [1, 0, 0]);

/**
 * A wheel on the z axis, flat on the base: it can only turn about z. Its turn is from the assembly's x axis to the wheel's own x line, about +z, so
 * placed at `deg` about z it is at `deg`. Its far mark is 30 mm out along its x.
 */
function wheel(deg: number) {
  const bodies: SolverBody[] = [
    { id: 'base', fixed: true, pose: at([0, 0, 0]) },
    { id: 'wheel', fixed: false, pose: aboutZ([0.2, -0.1, 0.3], deg), pivot: [0, 0, 0], size: 30 },
  ];
  const specs: MateSpec[] = [
    mate('axis', 'concentric', [null, Z_AXIS], ['wheel', hole([0, 0, 0])]),
    mate('flat', 'coincident', [null, BASE_TOP], ['wheel', BOTTOM], { align: 'antiAligned' }),
  ];
  const turn: TurnSpec = { axis: { body: null, geom: Z_AXIS }, a: { body: null, geom: X_AXIS }, b: { body: 'wheel', geom: WHEEL_X } };
  return { bodies, specs, turn };
}

/**
 * The solver stops at every residual ≤ 1e-10·max(1, L) (ADR 0012), L the mean of the components' sizes (50 for one without). The turn's residual is
 * L·sin(θ − θ*) with directions square to the axis, so θ is good to 1e-10·max(1, L) / L.
 */
const turnTolerance = (bodies: SolverBody[]) => {
  const L = bodies.reduce((s, b) => s + (b.size && b.size > 0 ? b.size : 50), 0) / bodies.length;
  return (1e-10 * Math.max(1, L)) / L;
};

/** Checks every frame against its value: the angle the components show is the value (mod a turn), and the unwrapped angle follows the values. */
function followsValues(frames: { value: number; poses: ReadonlyMap<string, Pose> }[], turn: TurnSpec, tol: number) {
  let unwrapped = frames[0]!.value + wrapPi(turnValue(turn, frames[0]!.poses)! - frames[0]!.value);
  let worst = Math.abs(unwrapped - frames[0]!.value);
  for (const [i, f] of frames.entries()) {
    if (i === 0) continue;
    const theta = turnValue(turn, f.poses)!;
    unwrapped += wrapPi(theta - turnValue(turn, frames[i - 1]!.poses)!);
    worst = Math.max(worst, Math.abs(unwrapped - f.value));
  }
  return worst;
}

describe('the turn driver against closed forms (ADR 0301 S2)', () => {
  it('a wheel from 0° to 720°: two turns, every frame at its value, the values rising, through 0° and 180° without a jump', () => {
    const { bodies, specs, turn } = wheel(0);
    const sweep = sweepMotion(bodies, specs, { turn, from: 0, to: rad(720) });
    expect(sweep.stop).toEqual({ reason: 'done' });
    expect(sweep.frames[0]!.value).toBe(0);
    expect(sweep.frames.at(-1)!.value).toBe(rad(720));
    // 200 nominal steps of 3.6° (under the 5° most a turn's step may be), the first ones smaller
    expect(sweep.frames.length).toBeGreaterThanOrEqual(201);
    expect(sweep.frames.length).toBeLessThan(220);
    for (const [i, f] of sweep.frames.entries()) if (i > 0) expect(f.value).toBeGreaterThan(sweep.frames[i - 1]!.value);
    // the values cross 180°, 360°, 540°: the angle shown passes ±180° and 0° on the way
    for (const k of [1, 2, 3]) expect(sweep.frames.some((f, i) => i > 0 && sweep.frames[i - 1]!.value < k * Math.PI && f.value >= k * Math.PI)).toBe(true);
    expect(followsValues(sweep.frames, turn, 0)).toBeLessThanOrEqual(turnTolerance(bodies));
    // and the wheel only turns: its mark 30 mm out is on the circle at its value
    for (const f of sweep.frames) {
      const m = transformPoint(f.poses.get('wheel')!, [30, 0, 0]);
      expect(Math.hypot(m[0] - 30 * Math.cos(f.value), m[1] - 30 * Math.sin(f.value), m[2])).toBeLessThan(1e-6);
    }
  });

  it('backwards and through zero: from 360° to −360°, every frame at its value', () => {
    const { bodies, specs, turn } = wheel(0);
    const sweep = sweepMotion(bodies, specs, { turn, from: rad(360), to: rad(-360) });
    expect(sweep.stop).toEqual({ reason: 'done' });
    for (const [i, f] of sweep.frames.entries()) if (i > 0) expect(f.value).toBeLessThan(sweep.frames[i - 1]!.value);
    expect(followsValues(sweep.frames, turn, 0)).toBeLessThanOrEqual(turnTolerance(bodies));
  });

  it('a slider-crank (r = 20, l = 60) turned by its crank through two full turns: the slider at r·cosθ + √(l² − r²·sin²θ) in every frame, 0° and 180° included', () => {
    // the angle mate can only drive 1°…179°; a turn drives the whole way round
    const r = 20;
    const l = 60;
    const { bodies, specs } = sliderCrank(r, l, 10);
    const free = specs.filter((s) => s.id !== 'drive');
    const turn: TurnSpec = { axis: { body: null, geom: Z_AXIS }, a: { body: null, geom: X_AXIS }, b: { body: 'crank', geom: line([0, 0, 0], [1, 0, 0]) } };
    const sweep = sweepMotion(bodies, free, { turn, from: rad(10), to: rad(730) });
    expect(sweep.stop).toEqual({ reason: 'done' });
    let worst = 0;
    for (const f of sweep.frames) {
      const th = f.value;
      const s = sliderX(f.poses);
      worst = Math.max(worst, Math.abs(s[0] - (r * Math.cos(th) + Math.sqrt(l * l - r * r * Math.sin(th) ** 2))), Math.abs(s[1]), Math.abs(s[2]));
    }
    expect(worst).toBeLessThan(1e-7);
    expect(followsValues(sweep.frames, turn, 0)).toBeLessThanOrEqual(turnTolerance(bodies));
    // the crank passes both dead centres of the slider (0° and 180° of the crank, twice each)
    for (const k of [1, 2, 3, 4]) expect(sweep.frames.some((f, i) => i > 0 && sweep.frames[i - 1]!.value < k * Math.PI && f.value >= k * Math.PI)).toBe(true);
  });

  it('a start half a turn from where the assembly is: frame 0 is reached by turning there, not left half a turn off', () => {
    // placed at 170°; a solve at 0° straight from there would find the equation's other zero, 180° (L·sin(θ − θ*) is zero there too)
    const { bodies, specs, turn } = wheel(170);
    const sweep = sweepMotion(bodies, specs, { turn, from: 0, to: rad(90) });
    expect(sweep.stop).toEqual({ reason: 'done' });
    expect(Math.abs(wrapPi(turnValue(turn, sweep.frames[0]!.poses)! - 0))).toBeLessThanOrEqual(turnTolerance(bodies));
    expect(followsValues(sweep.frames, turn, 0)).toBeLessThanOrEqual(turnTolerance(bodies));
    // the start may be given as any number of turns: 720° is where 0° is
    const turns = sweepMotion(bodies, specs, { turn, from: rad(720), to: rad(800) });
    expect(Math.abs(wrapPi(turnValue(turn, turns.frames[0]!.poses)!))).toBeLessThanOrEqual(turnTolerance(bodies));
  });

  it('ten turns: each nominal step at most 5° (here 3600° / 200 would be 18°), so about 720 frames, every one at its value', () => {
    const { bodies, specs, turn } = wheel(0);
    const sweep = sweepMotion(bodies, specs, { turn, from: 0, to: rad(3600) });
    expect(sweep.stop).toEqual({ reason: 'done' });
    expect(sweep.frames.length).toBeGreaterThanOrEqual(721);
    expect(sweep.frames.length).toBeLessThan(740);
    for (const [i, f] of sweep.frames.entries()) if (i > 0) expect(f.value - sweep.frames[i - 1]!.value).toBeLessThanOrEqual(rad(5) + 1e-12);
    expect(followsValues(sweep.frames, turn, 0)).toBeLessThanOrEqual(turnTolerance(bodies));
  });

  it('a step that lands half a turn from its target is not a frame: the sweep says the mechanism went over to another solution', () => {
    // One step from 0° to 170° (steps 1, no smaller step, a turn's step allowed up to 180°): from 0° the solve goes to −10°, where
    // sin(θ − 170°) is zero too. The jump check cannot see it (the first step has no step before it), so only cos(θ − θ*) > 0 does.
    const { bodies, specs, turn } = wheel(0);
    const sweep = sweepMotion(bodies, specs, { turn, from: 0, to: rad(170) }, { steps: 1, refine: 1, turnStep: Math.PI });
    expect(sweep.stop.reason).toBe('branch');
    expect(sweep.frames).toHaveLength(1);
    expect(followsValues(sweep.frames, turn, 0)).toBeLessThanOrEqual(turnTolerance(bodies));
  });

  it('a turn its mates do not let happen: locked at 30°, the sweep from 30° stops at once as not assembled; a start of 60° is refused, naming the turn', () => {
    const { bodies, specs, turn } = wheel(30);
    const locked = [...specs, mate('stop', 'parallel', [null, line([0, 0, 0], [Math.cos(rad(30)), Math.sin(rad(30)), 0])], ['wheel', WHEEL_X], { align: 'aligned' })];
    const sweep = sweepMotion(bodies, locked, { turn, from: rad(30), to: rad(60) });
    expect(sweep.stop.reason).toBe('unsolvable');
    expect(sweep.frames).toHaveLength(1);
    expect(() => sweepMotion(bodies, locked, { turn, from: rad(60), to: rad(90) })).toThrow(MotionError);
  });
});

describe('the turn driver refuses what cannot run (ADR 0301 S2, §3.2, §3.3)', () => {
  const { bodies, specs, turn } = wheel(0);
  const refused = (drive: MotionDrive) => {
    try {
      sweepMotion(bodies, specs, drive);
    } catch (e) {
      expect(e).toBeInstanceOf(MotionError);
      return (e as Error).message;
    }
    throw new Error('not refused');
  };
  it('NaN, infinities, equal ends, more than 100 turns; any number of turns up to that is a value', () => {
    expect(refused({ turn, from: Number.NaN, to: 1 })).toBeTruthy();
    expect(refused({ turn, from: 0, to: Number.NEGATIVE_INFINITY })).toBeTruthy();
    expect(refused({ turn, from: rad(30), to: rad(30) })).toBeTruthy();
    expect(refused({ turn, from: 0, to: rad(36000) + 1e-9 })).toMatch(/100/);
    expect(refused({ turn, from: rad(-18000), to: rad(18001) })).toMatch(/100/);
  });
  it('an axis that is not straight, a direction that is a point, a direction along the axis (within 1°)', () => {
    expect(refused({ turn: { ...turn, axis: { body: null, geom: BASE_TOP } }, from: 0, to: 1 })).toMatch(/plane/);
    expect(refused({ turn: { ...turn, b: { body: 'wheel', geom: point([1, 0, 0]) } }, from: 0, to: 1 })).toMatch(/point/);
    const tilt = rad(0.5);
    expect(refused({ turn: { ...turn, b: { body: 'wheel', geom: line([0, 0, 0], [Math.sin(tilt), 0, Math.cos(tilt)]) } }, from: 0, to: 1 })).toMatch(/1°/);
    expect(refused({ turn: { ...turn, a: { body: null, geom: Z_AXIS } }, from: 0, to: 1 })).toMatch(/1°/);
  });
  it('the axis and its reference direction on different components; the direction that turns on the axis\'s component; a component that is not there', () => {
    // the reference on the wheel and the turning direction on the assembly: only the axis's side differs
    const axisSide = refused({ turn: { ...turn, a: { body: 'wheel', geom: WHEEL_X }, b: { body: null, geom: X_AXIS } }, from: 0, to: 1 });
    expect(axisSide).toMatch(/same component|同一個零組件/);
    expect(refused({ turn: { ...turn, b: { body: null, geom: X_AXIS } }, from: 0, to: 1 })).toMatch(/another component|另一個零組件/);
    expect(refused({ turn: { ...turn, b: { body: 'ghost', geom: WHEEL_X } }, from: 0, to: 1 })).toMatch(/ghost/);
  });
});

describe('measureTurn and turnValue read a signed angle about an axis (ADR 0301 §3.2, §3.3)', () => {
  it('right-handed about the axis\'s direction, in (−π, π]; the other way round about the reversed axis', () => {
    // exactly half a turn is π, never −π (atan2 of a negative zero)
    expect(measureTurn(Z_AXIS, X_AXIS, line([0, 0, 0], [-1, -0, 0]))).toBe(Math.PI);
    for (const deg of [0, 30, 90, 179, 180, -179, -90, -1]) {
      const b = placed(WHEEL_X, aboutZ([0, 0, 0], deg));
      expect(measureTurn(Z_AXIS, X_AXIS, b)).toBeCloseTo(wrapPi(rad(deg)), 12);
      expect(measureTurn(line([0, 0, 0], [0, 0, -1]), X_AXIS, b)).toBeCloseTo(wrapPi(-rad(deg)), 12);
    }
  });
  it('directions tilted out of the plane square to the axis are seen along the axis; plane normals and cylinder axes are directions', () => {
    const tilted = line([5, 5, 5], [Math.cos(rad(40)), Math.sin(rad(40)), 3]);
    expect(measureTurn(Z_AXIS, X_AXIS, tilted)).toBeCloseTo(rad(40), 12);
    expect(measureTurn(pin([0, 0, 0]), plane([0, 0, 0], [0, 1, 0]), plane([1, 1, 1], [-1, 0, 0]))).toBeCloseTo(rad(90), 12);
    expect(measureTurn(Z_AXIS, X_AXIS, Z_AXIS)).toBeNull();
    expect(measureTurn(BASE_TOP, X_AXIS, X_AXIS)).toBeNull();
  });
  it('turnValue reads it where the components are; null for one without a pose', () => {
    const { turn } = wheel(0);
    expect(turnValue(turn, new Map([['wheel', aboutZ([1, 2, 3], -135)]]))).toBeCloseTo(rad(-135), 12);
    expect(turnValue(turn, new Map())).toBeNull();
  });
});
