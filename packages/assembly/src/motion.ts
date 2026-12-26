import { t } from '@3db/i18n';
import {
  ANGLE_DRIVER_MARGIN,
  componentPatternInstances,
  composePose,
  evalAngle,
  evalLength,
  interferenceGroups,
  interferencePart,
  mirroredInside,
  mirroredPose,
  motionRangeProblem,
  relativePose,
  toPartPoint,
  type ComponentPattern,
  type Leaf,
  type PatternAxis,
  type PatternLine,
  type Pose,
  type Quat,
  type Vec3,
} from '@3db/model';
import { measureMate, measureTurn, turnHolds, turnProblem, turnResidual, type MateSpec, type TurnSpec } from './equations';
import { placed, type MateGeometry } from './geometry';
import { across, add, norm, qmul, qnormalize, rotate, sub, unit } from './math';
import { solve, type ExtraEquation, type MateResult, type SolverBody } from './solver';

/**
 * Motion studies (ADR 0301 §3.4): the assembly driven frame by frame by one distance or angle mate, each frame solved from the one before.
 * Pure: no geometry kernel. Collisions (ADR 0301 §3.5) are not here; they come with the worker's sweep (S3).
 */

/**
 * A study's driver as the solver sees it, and where its value goes from and to: a mate (mm, or radians), or a turn about an axis (ADR 0301 §3.3;
 * radians, any number of turns).
 */
export type MotionDrive = { mate: string; from: number; to: number } | { turn: TurnSpec; from: number; to: number };

/** One frame: the driver's value, and where every component is. */
export interface MotionFrame {
  value: number;
  poses: Map<string, Pose>;
}

/** Why a sweep ended (ADR 0301 §3.4): it got to the end, or it stopped after the last frame it could solve, and why. */
export type MotionStop =
  | { reason: 'done' }
  /** The mates that held at the start do not all hold past `value`, even in the smallest step (e.g. past a dead point). */
  | { reason: 'unsolvable'; value: number; message: string }
  /** Past `value` a component jumps further than the steps before it lead to expect, even in the smallest step: the mechanism went over to another solution. */
  | { reason: 'branch'; value: number; message: string }
  /** Past `value` two components would touch (ADR 0301 §3.5): `value` is the first driver value found where they are within `CONTACT_DISTANCE`. */
  | { reason: 'contact'; value: number; message: string; a: string; b: string };

/** Two components within this (mm) touch (ADR 0301 §3.5). */
export const CONTACT_DISTANCE = 0.01;

/**
 * How finely the least clearance is told (mm): a pair that could be nearer than the closest found by less than this is not measured. Contact is not
 * told this way: a pair that may be within `CONTACT_DISTANCE` is always measured.
 */
export const LEAST_RESOLUTION = 1e-6;

/**
 * A body or copy no point of which has gone further than this (mm) from where it started has not moved in the study: the solver leaves a rounding of
 * its own (≤ 1e-10 of the bodies' size), which a pattern's direction carries out to a copy that stands still.
 */
const STILL = 1e-6;

/** Where two components are closest at one frame (mm, the points in the assembly's frame). */
export interface ClearancePoint {
  value: number;
  a: string;
  b: string;
  distance: number;
  pointA: Vec3;
  pointB: Vec3;
}

/** One pair that may collide, at one frame (ADR 0301 §3.5). */
export interface ClearancePair {
  /** The two, by the ids the caller reports them by (a component, a sub-assembly, a copy of a pattern). */
  a: string;
  b: string;
  /** What each moves as: a solver body, or a copy of a pattern or mirror (`MotionClearance.copies`). How far they moved bounds how far the pair can have closed. */
  bodies: [string, string];
  /** A distance the pair is at least apart (mm): the exact one where measured, else what their boxes say. */
  lower: number;
  /** Measured exactly (`kernel.distance`): the distance and the closest points. */
  exact: { distance: number; pointA: Vec3; pointB: Vec3 } | null;
}

/**
 * What a sweep asks of the geometry to find collisions (ADR 0301 §3.5); the kernel's side lives in `@3db/regen`. Only pairs with at least one
 * component that can move are asked about.
 */
export interface MotionClearance {
  /**
   * The pairs where the components are, each measured exactly when its lower bound is within `horizon` (mm). `want` says what a pair is asked for
   * (default 'nearest'): 'nearest' pairs only for the closest of them, so the horizon may shrink to the least distance found among them;
   * 'contact' pairs only whether they are within `CONTACT_DISTANCE`; 'skip' pairs nothing (their `lower` is only the boxes').
   */
  measure(poses: ReadonlyMap<string, Pose>, horizon: number, want?: (pair: { a: string; b: string; bodies: [string, string] }) => 'nearest' | 'contact' | 'skip'): ClearancePair[];
  /** The copies patterns and mirrors make: they are no solver bodies, `place` says where they are. `pivot`: in the copy's own coordinates. */
  copies?: readonly { id: string; pivot: Vec3 }[];
  /** The poses of the solver bodies, and of every copy with the bodies there. */
  place?(poses: ReadonlyMap<string, Pose>): ReadonlyMap<string, Pose>;
  /**
   * Bounds on how far pairs can have closed between two placings (`place`d), where more is known of them than how far each of the two moved: the
   * copies of a linear pattern move together with their seed (`rowDrift`). Infinity for a pair nothing is known of.
   */
  drift?(was: ReadonlyMap<string, Pose>, is: ReadonlyMap<string, Pose>): (pair: { a: string; b: string }) => number;
  /** How far from `pivot` (in the body's own coordinates) any point of the body is (mm): a turn of θ moves no point of it more than θ times this. */
  reach(body: string, pivot: Vec3): number;
  /** A pair member's name as the user knows it, for messages (default: its id). */
  name?(id: string): string;
}

/** What a sweep found of the clearances (ADR 0301 §3.6). */
export interface MotionClearanceReport {
  /**
   * The closest two components came, over the frames (and the contact search), of the pairs where at least one moves in the study; not counting
   * pairs that touch at the start.
   */
  least: ClearancePoint | null;
  /** Where the motion first brings two components into contact, when it does. */
  contact: ClearancePoint | null;
  /** Pairs already within `CONTACT_DISTANCE` at the start: not asked about after (ADR 0058: a pin seated in its hole). */
  startContacts: { a: string; b: string; distance: number }[];
  /** How many exact distances were measured. */
  measured: number;
}

export interface MotionSweep {
  /** From the start value on, in order; the last is where it stopped. */
  frames: MotionFrame[];
  stop: MotionStop;
  /** How many times the mates were solved (frames, and steps tried and halved). */
  solves: number;
  ms: number;
  /** With `MotionSweepOptions.clearance`: what was found of the clearances. */
  clearance?: MotionClearanceReport;
}

export interface MotionSweepOptions {
  /** A mate's name as the user knows it, for messages (default: its id). */
  nameOf?: (mateId: string) => string;
  /** The nominal number of steps from start to end. Default 200. */
  steps?: number;
  /** The smallest step, as a fraction of the nominal one: 1/`refine`. Default 64. */
  refine?: number;
  /** A step jumps when a component moves more than `jump` times what the step before it leads to expect. Default 4. */
  jump?: number;
  /** ... and more than this (mm): small movements are never jumps. Default 0.01. */
  floor?: number;
  /** A turn's nominal step is at most this (radians), however many turns it makes. Default 5°. */
  turnStep?: number;
  /** Collisions and clearances (ADR 0301 §3.5): without it, the components are not asked about. */
  clearance?: MotionClearance;
  /** How closely the contact's driver value is found: the driver's units (mm, radians). Default 1e-3 mm, or 1e-3° for an angle or a turn. */
  contactTolerance?: number;
  /** Hears each frame's driver value as it is kept (ADR 0301 §3.7: the job's progress). */
  progress?: (value: number) => void;
}

/** A study that cannot be swept, and why (said in the user's language). */
export class MotionError extends Error {
  override name = 'MotionError';
}

const AXES: Vec3[] = [
  [0, 0, 0],
  [1, 0, 0],
  [0, 1, 0],
  [0, 0, 1],
];

/** Points that move as each component does: its pivot and a size away from it along its three axes (in its part's coordinates). */
function markersOf(b: SolverBody): Vec3[] {
  const p = b.pivot ?? [0, 0, 0];
  const s = b.size && b.size > 0 ? b.size : 50;
  return AXES.map((e) => add(p, [e[0] * s, e[1] * s, e[2] * s]));
}

/** The angle (radians) between two orientations. From how far apart the quaternions are (2 sin θ/4), not their product: an acos near 1 makes 3e-8 rad of rounding. */
function turnedBy(a: Pose, b: Pose): number {
  const chord = (sign: number) => Math.hypot(...a.rotation.map((v, i) => v - sign * b.rotation[i]!));
  return 4 * Math.asin(Math.min(1, Math.min(chord(1), chord(-1)) / 2));
}

const at = (pose: Pose, v: Vec3): Vec3 => add(rotate(pose.rotation, v), pose.position);

/** How far the farthest marker of any component moved between two frames (mm). */
function displacement(markers: Map<string, Vec3[]>, a: ReadonlyMap<string, Pose>, b: ReadonlyMap<string, Pose>): number {
  let most = 0;
  for (const [id, points] of markers) {
    const pa = a.get(id);
    const pb = b.get(id);
    if (!pa || !pb) continue;
    for (const v of points) {
      const d = sub(at(pb, v), at(pa, v));
      most = Math.max(most, Math.hypot(d[0], d[1], d[2]));
    }
  }
  return most;
}

const why = (r: MateResult | undefined): string => (!r ? '' : r.status === 'unsupported' ? r.message : r.status === 'conflict' ? t('motion.mateConflict', { residual: r.residual.toExponential(2) }) : '');

/** The driver's value as the user reads it: mm, or degrees. */
export function motionValueText(spec: { type: MateSpec['type'] | 'turn' }, value: number): string {
  return spec.type === 'angle' || spec.type === 'turn' ? `${+((value * 180) / Math.PI).toFixed(4)}°` : `${+value.toFixed(4)} mm`;
}

const IDENTITY: Pose = { position: [0, 0, 0], rotation: [0, 0, 0, 1] };

/** An element placed where its component is (null: the assembly itself, which never moves); null when its component has no pose. */
function placedEnd(end: { body: string | null; geom: MateGeometry }, poses: ReadonlyMap<string, Pose>): MateGeometry | null {
  const pose = end.body === null ? IDENTITY : poses.get(end.body);
  return pose ? placed(end.geom, pose) : null;
}

/**
 * The value a study's driving mate has where the components are (ADR 0301 §3.2: a start or end taken from where the user dragged them), or
 * null when the mate is not a distance or angle mate, or its elements' components have no pose.
 */
export function driverValue(spec: MateSpec, poses: ReadonlyMap<string, Pose>): number | null {
  const a = placedEnd(spec.a, poses);
  const b = placedEnd(spec.b, poses);
  return a && b ? measureMate(spec, a, b) : null;
}

/**
 * A turn's angle where the components are (radians, in (−π, π]; ADR 0301 §3.2, §3.3), or null where it is not defined or a component has no
 * pose. A study's turn values may go round many times; this is the angle the components show.
 */
export function turnValue(turn: TurnSpec, poses: ReadonlyMap<string, Pose>): number | null {
  const axis = placedEnd(turn.axis, poses);
  const a = placedEnd(turn.a, poses);
  const b = placedEnd(turn.b, poses);
  return axis && a && b ? measureTurn(axis, a, b) : null;
}

/** x brought into (−π, π]. */
const wrap = (x: number) => x - 2 * Math.PI * Math.ceil((x - Math.PI) / (2 * Math.PI));

/**
 * Sweeps a study (ADR 0301 §3.4). Frame 0 is where the driver is at `from`; every later frame is solved from the frame before, so the motion stays
 * on one solution. A mate that drives has its limits lifted: its value is what the study sets.
 *
 * Frame 0 of a mate is solved from the components' placements. Frame 0 of a turn is reached from the assembly as it is, by turning from the angle
 * it has there to the start (the nearer way round, at most half a turn), without keeping the frames on the way: a turn's equation also holds half
 * a turn from its target, and a solve that starts far from the target may end there (ADR 0301 §3.3).
 *
 * The mates that hold in the assembly as it is (its own driver value) must all hold at the start and in every frame, and so must the driver; a
 * start where one does not is refused, naming it. A mate that does not hold in the assembly itself (a conflict already there) is not the motion's
 * doing and is not asked. A turn must also be at its target and not half a turn from it (cos(θ − θ*) > 0).
 *
 * Steps: the first is the smallest (nothing yet says how fast things move, so the first step is the one least able to jump unseen); after a step
 * that holds and does not jump, the next may be twice as large, up to the nominal (for a turn, at most `turnStep`). A step whose mates do not all
 * hold, or that jumps, is halved; below the smallest step the sweep stops and says why. The values are refused before anything is solved when the
 * study could not run (the same rule as the command layer).
 */
export function sweepMotion(bodies: SolverBody[], specs: MateSpec[], drive: MotionDrive, options: MotionSweepOptions = {}): MotionSweep {
  const t0 = performance.now();
  const turn = 'turn' in drive ? drive.turn : null;
  const spec = 'mate' in drive ? specs.find((s) => s.id === drive.mate) : undefined;
  if ('mate' in drive && !spec) throw new MotionError(t('motion.mateNotFound', { id: drive.mate }));
  const type = spec ? spec.type : 'turn';
  const problem = motionRangeProblem(type, drive.from, drive.to, spec?.min, spec?.max);
  if (problem) throw new MotionError(problem);
  const steps = options.steps ?? 200;
  const refine = options.refine ?? 64;
  const jump = options.jump ?? 4;
  const floor = options.floor ?? 0.01;
  const turnStep = options.turnStep ?? (5 * Math.PI) / 180;
  if (!(Number.isInteger(steps) && steps >= 1) || !(refine >= 1) || !(jump > 1) || !(floor >= 0) || !(turnStep > 0 && turnStep <= Math.PI)) throw new RangeError('sweepMotion: bad options');
  if (turn) {
    const ids = new Set(bodies.map((b) => b.id));
    for (const e of [turn.axis, turn.a, turn.b]) if (e.body !== null && !ids.has(e.body)) throw new MotionError(t('motion.turnComponentNotFound', { id: e.body }));
    if (turn.axis.body !== turn.a.body) throw new MotionError(t('motion.turnAxisSide'));
    if (turn.b.body === turn.a.body) throw new MotionError(t('motion.turnSameSide'));
  }
  // the turn's equation goes to the solver under an id no mate has
  let turnId = 'motion:turn';
  while (specs.some((s) => s.id === turnId)) turnId += "'";
  const driverId = spec ? spec.id : turnId;
  const nameOf = (id: string) => (id === turnId && turn ? t('motion.turnName') : (options.nameOf?.(id) ?? id));
  const show = (value: number) => motionValueText({ type }, value);

  const unlimited = spec ? (({ min: _min, max: _max, ...rest }) => rest)(spec) : null;
  const solveAt = (value: number, from: ReadonlyMap<string, Pose> | null) => {
    solves++;
    const start = from ? bodies.map((b) => ({ ...b, pose: from.get(b.id) ?? b.pose })) : bodies;
    if (!turn) return solve(start, specs.map((s) => (s === spec ? { ...unlimited!, value } : s)));
    const extra: ExtraEquation = { id: turnId, ends: [turn.axis, turn.b, turn.a], residual: turnResidual(value) };
    return solve(start, specs, { extra: [extra] });
  };
  const markers = new Map(bodies.map((b) => [b.id, markersOf(b)]));
  let solves = 0;

  // ---- clearances (ADR 0301 §3.5)
  const clearance = options.clearance ?? null;
  const contactTolerance = options.contactTolerance ?? (type === 'distance' ? 1e-3 : (1e-3 * Math.PI) / 180);
  if (clearance && !(contactTolerance > 0)) throw new RangeError('sweepMotion: bad options');
  /** What moves: the solver bodies, and the copies that follow them (each has a rigid pose at every frame, so one bound serves both). */
  const pivots = new Map([...bodies.map((b): [string, Vec3] => [b.id, b.pivot ?? [0, 0, 0]]), ...(clearance?.copies ?? []).map((c): [string, Vec3] => [c.id, c.pivot])]);
  const movers = [...pivots.keys()];
  const reach = new Map(clearance ? movers.map((id) => [id, clearance.reach(id, pivots.get(id)!)]) : []);
  const placedAll = (p: ReadonlyMap<string, Pose>) => clearance?.place?.(p) ?? p;
  /** How far any point of a body or copy can have moved from one pose to another (`placedAll` of each): its pivot's move, and the turn times its reach. */
  const moveBound = (id: string, p: ReadonlyMap<string, Pose>, q: ReadonlyMap<string, Pose>) => {
    const a = p.get(id);
    const b = q.get(id);
    if (!a || !b) return 0;
    const pivot = pivots.get(id) ?? [0, 0, 0];
    const d = sub(at(b, pivot), at(a, pivot));
    return Math.hypot(d[0], d[1], d[2]) + turnedBy(a, b) * (reach.get(id) ?? 0);
  };
  /** How far each pair can have closed between two placings of the solver bodies: no more than its two moved, nor than its `drift`. */
  const closing = (p: ReadonlyMap<string, Pose>, q: ReadonlyMap<string, Pose>) => {
    const [was, is] = [placedAll(p), placedAll(q)];
    const bound = new Map(movers.map((id) => [id, moveBound(id, was, is)]));
    const drift = clearance?.drift?.(was, is);
    return (pair: { a: string; b: string; bodies: [string, string] }) => {
      const moved = (bound.get(pair.bodies[0]) ?? 0) + (bound.get(pair.bodies[1]) ?? 0);
      return moved > 0 && drift ? Math.min(moved, drift(pair)) : moved;
    };
  };
  /**
   * How far any point of a pair's second can have moved as seen from the first, between two placings: their distance there differs by no more. It
   * says nothing of the way between (two on arcs come together and part in one step), so it may spare a measurement, never lengthen a step.
   */
  const shifting = (p: ReadonlyMap<string, Pose>, q: ReadonlyMap<string, Pose>) => {
    const [was, is] = [placedAll(p), placedAll(q)];
    return ({ bodies: [a, b] }: { bodies: [string, string] }) => {
      const [a0, b0, a1, b1] = [was.get(a), was.get(b), is.get(a), is.get(b)];
      if (!a0 || !b0 || !a1 || !b1) return Infinity;
      const [r0, r1] = [relativePose(a0, b0), relativePose(a1, b1)];
      const pivot = pivots.get(b) ?? [0, 0, 0];
      const d = sub(at(r1, pivot), at(r0, pivot));
      return Math.hypot(d[0], d[1], d[2]) + turnedBy(r0, r1) * (reach.get(b) ?? 0);
    };
  };
  const pairKey = (p: { a: string; b: string }) => `${p.a}|${p.b}`;
  const excluded = new Set<string>();
  const report: MotionClearanceReport = { least: null, contact: null, startContacts: [], measured: 0 };
  const watched = (pairs: ClearancePair[]) => pairs.filter((p) => !excluded.has(pairKey(p)));
  /** The closest each pair came; which bodies have moved from the start (a pair of two that never move is no part of the study's clearances). */
  const closest = new Map<string, ClearancePoint>();
  const movedBodies = new Set<string>();
  let startPoses: ReadonlyMap<string, Pose> | null = null;
  const leastOfMoving = () => {
    let least: ClearancePoint | null = null;
    for (const [key, c] of closest) {
      if (!pairBodies.get(key)?.some((b) => movedBodies.has(b))) continue;
      if (!least || c.distance < least.distance) least = c;
    }
    return least;
  };
  const pairBodies = new Map<string, [string, string]>();
  /**
   * `known`: a distance each pair is at least apart there, from where it was before. One that is neither in contact nor nearer than the closest found
   * (to `LEAST_RESOLUTION`) is not measured again: copies that move together keep the gap they had.
   */
  const ask = (p: ReadonlyMap<string, Pose>, horizon: number, nearest: (pair: { bodies: [string, string] }) => boolean, known?: (key: string, pair: { a: string; b: string; bodies: [string, string] }) => number) => {
    const least = new Map<string, number>();
    const pairs = clearance!.measure(p, horizon, (x) => {
      const key = pairKey(x);
      if (excluded.has(key)) return 'skip';
      const lower = known?.(key, x) ?? 0;
      const asked = nearest(x) ? 'nearest' : 'contact';
      if (lower > CONTACT_DISTANCE) {
        least.set(key, lower);
        if (asked === 'contact' || lower >= horizon - LEAST_RESOLUTION) return 'skip';
      }
      return asked;
    });
    report.measured += pairs.filter((x) => x.exact).length;
    return least.size === 0 ? pairs : pairs.map((x) => (x.exact || !((least.get(pairKey(x)) ?? 0) > x.lower) ? x : { ...x, lower: least.get(pairKey(x))! }));
  };
  const horizonNow = () => Math.max(CONTACT_DISTANCE, leastOfMoving()?.distance ?? Infinity);
  const point = (pair: ClearancePair, value: number): ClearancePoint => ({ value, a: pair.a, b: pair.b, distance: pair.exact!.distance, pointA: pair.exact!.pointA, pointB: pair.exact!.pointB });
  const noteLeast = (pairs: ClearancePair[], value: number) => {
    for (const p of watched(pairs)) {
      const key = pairKey(p);
      pairBodies.set(key, p.bodies);
      const was = closest.get(key);
      if (p.exact && (!was || p.exact.distance < was.distance)) closest.set(key, point(p, value));
    }
  };
  /**
   * The pairs with the components at `poses`. What has moved from the start by now is found first: a pair one of which moves for the first time was
   * as far apart until now as at the start, which is measured then (at the start itself nothing says which pairs the study moves, and measuring
   * every pair of a large pattern exactly would take minutes).
   */
  const measure = (poses: ReadonlyMap<string, Pose>) => {
    if (startPoses) {
      const from = placedAll(startPoses);
      const to = placedAll(poses);
      const fresh = new Set(movers.filter((id) => !movedBodies.has(id) && moveBound(id, from, to) > STILL));
      if (fresh.size > 0) {
        const before = (p: { bodies: [string, string] }) => p.bodies.some((b) => movedBodies.has(b));
        noteLeast(ask(startPoses, horizonNow(), (p) => !before(p) && p.bodies.some((b) => fresh.has(b))), drive.from);
        for (const id of fresh) movedBodies.add(id);
      }
    }
    const horizon = horizonNow();
    const nearest = (p: { bodies: [string, string] }) => p.bodies.some((b) => movedBodies.has(b));
    if (!standingAt) return ask(poses, horizon, nearest);
    const [closes, shifts] = [closing(standingAt, poses), shifting(standingAt, poses)];
    return ask(poses, horizon, nearest, (key, p) => {
      const lower = stood.get(key) ?? 0;
      const quick = lower - closes(p);
      // the closer look only where it can spare the measurement
      return quick >= horizon - LEAST_RESOLUTION || lower < horizon - LEAST_RESOLUTION ? quick : Math.max(quick, lower - shifts(p));
    });
  };
  /** The closest pair within `CONTACT_DISTANCE`, if any. */
  const touching = (pairs: ClearancePair[]) =>
    watched(pairs)
      .filter((p) => p.exact && p.exact.distance <= CONTACT_DISTANCE)
      .sort((x, y) => x.exact!.distance - y.exact!.distance)[0];
  /** The pairs of the frame the march stands on, where it stands, and how far apart each is there at least. */
  let standing: ClearancePair[] = [];
  let standingAt: ReadonlyMap<string, Pose> | null = null;
  let stood = new Map<string, number>();
  const stand = (pairs: ClearancePair[], poses: ReadonlyMap<string, Pose>) => {
    standing = pairs;
    standingAt = poses;
    stood = new Map(pairs.map((p) => [pairKey(p), p.lower]));
  };

  // the mates that hold in the assembly as it is must go on holding, and so must the driver
  solves++;
  const asIs = solve(bodies, specs);
  const holding = [...asIs.mates].filter(([, r]) => r.status === 'ok').map(([id]) => id);
  if (!holding.includes(driverId)) holding.push(driverId);
  /** The first of the mates (and the driver) that does not hold in a solve at `value`; a turn half a turn from its target is the driver's. */
  const broken = (m: Map<string, MateResult>, poses: ReadonlyMap<string, Pose>, value: number): string | undefined => {
    const gone = holding.find((id) => m.get(id)?.status !== 'ok');
    if (gone !== undefined || !turn) return gone;
    const theta = turnValue(turn, poses);
    return theta !== null && turnHolds(theta, value) ? undefined : turnId;
  };
  const refuseStart = (id: string, r: MateResult | undefined): never => {
    throw new MotionError(t('motion.startUnsolvable', { message: `${nameOf(id)}: ${why(r)}` }));
  };

  /**
   * Drives the value from `from` to `to`, starting from `poses` (where the driver is at `from`), each step from the one before. Hands each frame
   * to `keep`; returns where it got to, and why it stopped there if that is not `to`.
   */
  const march = (from: number, to: number, poses: ReadonlyMap<string, Pose>, keep: (frame: MotionFrame) => void, watch = false) => {
    let nominal = (to - from) / steps;
    if (turn && Math.abs(nominal) > turnStep) nominal = Math.sign(nominal) * turnStep;
    const smallest = Math.abs(nominal) / refine;
    let step = Math.sign(nominal) * smallest;
    /** mm a marker moved per unit of the driver in the last step that was taken; unknown before the first */
    let rate: number | null = null;
    let value = from;
    const ahead = (v: number) => (to > from ? v < to : v > to);
    while (ahead(value)) {
      const next = ahead(value + step) ? value + step : to; // the last step ends on the end value
      const taken = next - value;
      const s = solveAt(next, poses);
      let failed: 'unsolvable' | 'branch' | null = null;
      let moved = 0;
      const gone = broken(s.mates, s.poses, next);
      // a turn found half a turn from its target went over to the other solution of its equation
      if (gone !== undefined) failed = gone === turnId && s.mates.get(turnId)?.status === 'ok' ? 'branch' : 'unsolvable';
      else {
        moved = displacement(markers, poses, s.poses);
        if (rate !== null && moved > floor && moved > jump * rate * Math.abs(taken)) failed = 'branch';
      }
      if (failed) {
        if (Math.abs(taken) / 2 < smallest) return { value, poses, stop: failed };
        step = taken / 2;
        continue;
      }
      let cap = Infinity;
      if (watch && clearance) {
        // a step may not move a pair further than it was apart: then no part can have passed through another unseen (ADR 0301 §3.5)
        const closes = closing(poses, s.poses);
        // bounded by the geometry, not by `refine`: the pairs' gaps (> CONTACT_DISTANCE) keep it from going to nothing
        if (watched(standing).some((p) => closes(p) > p.lower)) {
          step = taken / 2;
          continue;
        }
        const pairs = measure(s.poses);
        const hit = touching(pairs);
        if (hit) {
          // between `value` (apart) and `next` (touching): halve to the contact
          let lo = value;
          let loPoses: Map<string, Pose> = new Map(poses);
          let hi = next;
          let hiPair = hit;
          while (Math.abs(hi - lo) > contactTolerance) {
            const mid = (lo + hi) / 2;
            const m = solveAt(mid, loPoses);
            if (broken(m.mates, m.poses, mid) !== undefined) break;
            const there = measure(m.poses);
            const h = touching(there);
            if (h) {
              hi = mid;
              hiPair = h;
            } else {
              lo = mid;
              loPoses = m.poses;
              noteLeast(there, mid);
            }
          }
          if (lo !== value) keep({ value: lo, poses: loPoses });
          report.contact = point(hiPair, hi);
          for (const b of hiPair.bodies) movedBodies.add(b);
          return { value: hi, poses: loPoses, stop: 'contact' as const };
        }
        noteLeast(pairs, next);
        stand(pairs, s.poses);
        // the next step no more than closes any pair by half its gap, at the rate its two moved in this one
        for (const p of watched(pairs)) {
          const rate = closes(p) / Math.abs(taken);
          if (rate > 0) cap = Math.min(cap, (0.5 * p.lower) / rate);
        }
      }
      rate = moved / Math.abs(taken);
      value = next;
      poses = s.poses;
      keep({ value, poses: s.poses });
      step = Math.sign(nominal) * Math.min(Math.abs(nominal), Math.abs(taken) * 2, cap);
    }
    return { value, poses, stop: null };
  };

  let first: ReturnType<typeof solve>;
  if (!turn) first = solveAt(drive.from, null);
  else {
    const [axis, a, b] = [turn.axis, turn.a, turn.b].map((e) => placedEnd(e, asIs.poses)!) as [MateGeometry, MateGeometry, MateGeometry];
    const bad = turnProblem(axis, a, b, ANGLE_DRIVER_MARGIN);
    if (bad) throw new MotionError(bad);
    const theta0 = measureTurn(axis, a, b)!;
    // the start's angle the nearer way round from where the assembly is
    const near = theta0 + wrap(drive.from - theta0);
    let poses: ReadonlyMap<string, Pose> = asIs.poses;
    if (Math.abs(near - theta0) > 1e-12) {
      const lead = march(theta0, near, poses, () => {});
      if (lead.stop) throw new MotionError(t('motion.startUnsolvable', { message: t(lead.stop === 'branch' ? 'motion.stopBranch' : 'motion.stopUnsolvable', { value: show(lead.value) }) }));
      poses = lead.poses;
    }
    first = solveAt(drive.from, poses);
  }
  const gone = broken(first.mates, first.poses, drive.from);
  if (gone !== undefined) refuseStart(gone, first.mates.get(gone));

  const frames: MotionFrame[] = [{ value: drive.from, poses: first.poses }];
  if (clearance) {
    // at the start every pair is asked whether it touches; those that do are reported apart and not asked about again
    const pairs = ask(first.poses, CONTACT_DISTANCE, () => false);
    for (const p of pairs) {
      if (p.exact && p.exact.distance <= CONTACT_DISTANCE) {
        excluded.add(pairKey(p));
        report.startContacts.push({ a: p.a, b: p.b, distance: p.exact.distance });
      }
    }
    startPoses = first.poses;
    stand(pairs, first.poses);
  }
  const end = march(
    drive.from,
    drive.to,
    first.poses,
    (f) => {
      frames.push(f);
      options.progress?.(f.value);
    },
    true,
  );
  const ms = performance.now() - t0;
  report.least = leastOfMoving();
  const found = clearance ? { clearance: report } : {};
  if (!end.stop) return { frames, stop: { reason: 'done' }, solves, ms, ...found };
  if (end.stop === 'contact') {
    const c = report.contact!;
    const name = (id: string) => clearance!.name?.(id) ?? id;
    const message = t('motion.stopContact', { value: show(c.value), a: name(c.a), b: name(c.b) });
    return { frames, stop: { reason: 'contact', value: c.value, message, a: c.a, b: c.b }, solves, ms, ...found };
  }
  const message = t(end.stop === 'branch' ? 'motion.stopBranch' : 'motion.stopUnsolvable', { value: show(end.value) });
  return { frames, stop: { reason: end.stop, value: end.value, message }, solves, ms, ...found };
}

// ---- the collision units (pure: the main thread builds them before the job worker sweeps)

/** A part of a component of a motion study: its file by its key (a mirror: the file's own, with `mirrored`) and where it is in its component. */
export interface MotionPart {
  part: string;
  mirrored: boolean;
  /** In the coordinates of the solver body it moves with (the component of the assembly it is in; for a part in a sub-assembly, the sub-assembly). */
  pose: Pose;
}

/** One unit of the collision check (a component of the assembly, or a part of a sub-assembly when they are compared within it) and its parts. */
export interface MotionComponent {
  id: string;
  /** The solver body it moves with: the component of the assembly it is, or is in (of a copy: its seed). */
  body: string;
  /** Of a copy of a pattern or mirror, whose parts then are in the copy's own coordinates (`motionCopyPoses` says where those are). */
  copy?: { pattern: MotionPattern; label: string | null };
  parts: MotionPart[];
}

/** A pattern or mirror as a motion study follows it: its definition, and its axes where they are in the bodies they belong to. */
export interface MotionPattern {
  def: ComponentPattern;
  axis1?: MotionLine;
  axis2?: MotionLine;
}

/** A line in the coordinates of a solver body, or of the assembly (null). */
export interface MotionLine {
  body: string | null;
  line: PatternLine;
}

/** What a component moves as: its solver body, or itself when it is a copy. */
export const moverOf = (c: MotionComponent): string => (c.copy ? c.id : c.body);

/**
 * Where the copies are with the solver bodies at `poses`: as the pattern puts them (`patternLeavesOf`), its axes carried by the components they
 * belong to. A copy's pose takes the seed's coordinates to the copy; of a mirrored one, the seed's reflected in their own x = 0 plane.
 */
export function motionCopyPoses(components: readonly MotionComponent[], poses: ReadonlyMap<string, Pose>): Map<string, Pose> {
  const out = new Map<string, Pose>();
  const motions = new Map<MotionPattern, Map<string, Pose>>();
  const poseOf = (body: string): Pose => {
    const pose = poses.get(body);
    if (!pose) throw new Error(`motionCopyPoses: no pose for ${body}`);
    return pose;
  };
  const lineNow = ({ body, line }: MotionLine): PatternLine => {
    if (body === null) return line;
    const pose = poseOf(body);
    return { origin: at(pose, line.origin), dir: rotate(pose.rotation, line.dir) };
  };
  for (const c of components) {
    if (!c.copy) continue;
    const { pattern, label } = c.copy;
    const seed = poseOf(c.body);
    if (pattern.def.kind === 'mirror') {
      out.set(c.id, mirroredPose(pattern.def.plane!, seed));
      continue;
    }
    let made = motions.get(pattern);
    if (!made) {
      const instances = componentPatternInstances(pattern.def, { axis1: lineNow(pattern.axis1!), ...(pattern.axis2 ? { axis2: lineNow(pattern.axis2) } : {}) });
      if (typeof instances === 'string') throw new Error(`motionCopyPoses: ${instances}`);
      made = new Map(instances.map((i) => [i.label, i.motion]));
      motions.set(pattern, made);
    }
    const motion = made.get(label ?? '');
    if (!motion) throw new Error(`motionCopyPoses: no instance ${label} in ${pattern.def.id}`);
    out.set(c.id, composePose(motion, seed));
  }
  return out;
}

/**
 * How far two of a row can have closed between two placings (poses of the bodies, and of the copies by their ids): a component and its copies by one
 * linear pattern are the seed moved over without a turn, so seen from one, the other only goes round it, as far as the seed turned and the pattern's
 * directions turned, times how far apart along each they are. Infinity for any other pair. Not simply how the one stands to the other before and
 * after: two that come together and part within a step (on two arcs, a mirror) are where they were, and would pass unseen.
 */
export function rowDrift(was: ReadonlyMap<string, Pose>, is: ReadonlyMap<string, Pose>): (a: MotionComponent, b: MotionComponent) => number {
  const turns = new Map<string, number>();
  const turned = (body: string | null | undefined): number => {
    if (body == null) return 0;
    let t = turns.get(body);
    if (t === undefined) {
      const [p, q] = [was.get(body), is.get(body)];
      turns.set(body, (t = p && q ? turnedBy(p, q) : Infinity));
    }
    return t;
  };
  // of each pattern: how much a place further along each direction moves (asked for every pair in every step, so read once)
  const rows = new Map<MotionPattern, [number, number]>();
  const perPlace = (pattern: MotionPattern, body: string): [number, number] => {
    let row = rows.get(pattern);
    if (!row) {
      const { spacing1, spacing2 } = pattern.def;
      const seed = turned(body);
      row = [Math.abs(evalLength(spacing1!)) * (seed + turned(pattern.axis1?.body)), pattern.axis2 ? Math.abs(evalLength(spacing2!)) * (seed + turned(pattern.axis2.body)) : 0];
      rows.set(pattern, row);
    }
    return row;
  };
  return (a, b) => {
    const pattern = (a.copy ?? b.copy)?.pattern;
    if (!pattern || pattern.def.kind !== 'linear' || a.body !== b.body || (a.copy && b.copy && a.copy.pattern !== b.copy.pattern)) return Infinity;
    const [p, q] = [placeInRow(a), placeInRow(b)];
    const row = perPlace(pattern, a.body);
    return Math.abs(p[0] - q[0]) * row[0] + Math.abs(p[1] - q[1]) * row[1];
  };
}

/**
 * How far two members of one circular pattern can have closed between two placings (ADR 0308):
 * In the pattern axis's own frame, member i is `Turn(L, φ_i) ∘ Q_S`, so the relative pose of b seen from a is
 * `Q_S⁻¹ ∘ Turn(L, Δφ) ∘ Q_S`. Decomposing the seed's step `ΔQ = Q_S1 ∘ Q_S0⁻¹` about axis `L = (o, u)` into a
 * commuting screw motion about `L` plus swing angle `α⊥` and perpendicular shift `w⊥ = across(ΔQ(o) - o, u)` yields
 * the exact commutator bound `2 |sin(Δφ / 2)| · ‖w⊥‖ + 2 α⊥ · R_axis`.
 * Pure spin about `L` and pure translation along `L` give `w⊥ = 0` and `α⊥ = 0` (bound = 0), eliminating the small-gap
 * step bottleneck for circular patterns turning about an assembly axis. Infinity for any other pair.
 */
export function ringDrift(
  was: ReadonlyMap<string, Pose>,
  is: ReadonlyMap<string, Pose>,
  reachOf: (c: MotionComponent) => { pivot: Vec3; reach: number },
): (a: MotionComponent, b: MotionComponent) => number {
  type RingStep = { wPerp: number; alpha: number; stepAngle: number; axisOrigin: Vec3; q0: Pose } | null;
  const rings = new Map<MotionPattern, RingStep>();
  const ringOf = (pattern: MotionPattern, body: string): RingStep => {
    let info = rings.get(pattern);
    if (info !== undefined) return info;
    const axis = pattern.axis1;
    if (!axis || pattern.def.kind !== 'circular' || !pattern.def.count1 || !pattern.def.spacing1) {
      rings.set(pattern, null);
      return null;
    }
    const pL0 = axis.body === null ? IDENTITY : was.get(axis.body);
    const pL1 = axis.body === null ? IDENTITY : is.get(axis.body);
    const pS0 = was.get(body);
    const pS1 = is.get(body);
    if (!pL0 || !pL1 || !pS0 || !pS1) {
      rings.set(pattern, null);
      return null;
    }
    const q0 = relativePose(pL0, pS0);
    const q1 = relativePose(pL1, pS1);
    const q0Inv: Quat = [-q0.rotation[0], -q0.rotation[1], -q0.rotation[2], q0.rotation[3]];
    const dq = qnormalize(qmul(q1.rotation, q0Inv));
    const dt = sub(q1.position, rotate(dq, q0.position));
    const o = axis.line.origin;
    const u = unit(axis.line.dir);
    const w = sub(add(rotate(dq, o), dt), o);
    const wPerp = norm(across(w, u));
    const p = dq[0] * u[0] + dq[1] * u[1] + dq[2] * u[2];
    const tx = p * u[0];
    const ty = p * u[1];
    const tz = p * u[2];
    const tw = dq[3];
    const tLen = Math.hypot(tx, ty, tz, tw);
    let alpha = Math.PI;
    if (tLen >= 1e-12) {
      const twistInv: Quat = [-tx / tLen, -ty / tLen, -tz / tLen, tw / tLen];
      const swing = qmul(dq, twistInv);
      alpha = 2 * Math.atan2(Math.hypot(swing[0], swing[1], swing[2]), Math.abs(swing[3]));
    }
    const spacing = evalAngle(pattern.def.spacing1);
    const stepAngle = pattern.def.equal
      ? spacing >= Math.PI * 2 - 1e-9
        ? spacing / pattern.def.count1
        : spacing / (pattern.def.count1 - 1)
      : spacing;
    info = { wPerp, alpha, stepAngle, axisOrigin: o, q0 };
    rings.set(pattern, info);
    return info;
  };
  const rAxisCache = new Map<string, number>();
  return (a, b) => {
    const pattern = (a.copy ?? b.copy)?.pattern;
    if (!pattern || pattern.def.kind !== 'circular' || a.body !== b.body || (a.copy && b.copy && a.copy.pattern !== b.copy.pattern)) return Infinity;
    const info = ringOf(pattern, a.body);
    if (!info) return Infinity;
    const i = Number(a.copy?.label ?? '1') - 1;
    const j = Number(b.copy?.label ?? '1') - 1;
    if (!Number.isFinite(i) || !Number.isFinite(j)) return Infinity;
    const dPhi = (j - i) * info.stepAngle;
    const wTerm = 2 * Math.abs(Math.sin(dPhi / 2)) * info.wPerp;
    if (info.alpha === 0) return wTerm;
    const cacheKey = `${pattern.def.id}|${a.body}`;
    let rAxis = rAxisCache.get(cacheKey);
    if (rAxis === undefined) {
      const { pivot, reach } = reachOf(a);
      rAxis = norm(sub(at(info.q0, pivot), info.axisOrigin)) + reach;
      rAxisCache.set(cacheKey, rAxis);
    }
    return wTerm + 2 * info.alpha * rAxis;
  };
}

const places = new WeakMap<MotionComponent, [number, number]>();
/** Which a component is along a linear pattern's directions, the seed (1, 1): from its label, "3" or "3x2". */
function placeInRow(c: MotionComponent): [number, number] {
  let at = places.get(c);
  if (!at) {
    const [i, j] = (c.copy?.label ?? '1').split('x').map(Number);
    places.set(c, (at = [i ?? 1, j ?? 1]));
  }
  return at;
}

/**
 * Whether two components can never move against each other, whatever the mates do, so they are no pair: both on one body (or both fixed), or parts
 * of one copy. A copy is rigid with a body only when nothing else decides where it is: a mirror's plane and an assembly axis do not move with it.
 */
export function rigidTogether(a: MotionComponent, b: MotionComponent, fixed: ReadonlySet<string>): boolean {
  if (a.copy && b.copy && a.body === b.body && a.copy.pattern.def.id === b.copy.pattern.def.id && a.copy.label === b.copy.label) return true;
  const ground = (body: string | null) => (body === null || fixed.has(body) ? '' : body);
  const on = new Set<string>();
  for (const c of [a, b]) {
    on.add(ground(c.body));
    if (!c.copy) continue;
    if (c.copy.pattern.def.kind === 'mirror') on.add('');
    for (const axis of [c.copy.pattern.axis1, c.copy.pattern.axis2]) if (axis) on.add(ground(axis.body));
  }
  return on.size === 1;
}

/**
 * The collision units of an assembly for a motion study, from its parts where they are now (`leaves`, as `leavesOf` gives them): each component
 * (with `within`, each part) as for interference (`interferenceGroups`), its parts in the coordinates of the component of the assembly they move
 * with. A copy made by a pattern or a mirror follows its seed through the pattern's axis or plane, not rigidly with a body: it is a unit of its own
 * with its pattern (`copies.patterns`, its axes found where the components are by `copies.lineOf`). One that cannot be followed is left out and
 * listed in `unchecked`.
 */
export function motionComponentsOf(
  leaves: readonly Leaf[],
  topPose: (componentId: string) => Pose | null,
  unmirror: (key: string) => string,
  within = false,
  copies?: { patterns: readonly ComponentPattern[]; lineOf: (axis: PatternAxis) => PatternLine | null },
): { components: MotionComponent[]; unchecked: string[] } {
  const byId = new Map(leaves.map((l) => [l.id, l]));
  const patterns = new Map<string, MotionPattern | null>();
  const inBody = (axis: PatternAxis | undefined): MotionLine | null | undefined => {
    if (!axis) return undefined;
    const line = copies!.lineOf(axis);
    if (!line) return null;
    if (axis.kind === 'axis') return { body: null, line };
    const { component } = axis.ref;
    if (component === null) return { body: null, line };
    const pose = topPose(component);
    if (!pose) return null;
    const origin = toPartPoint(pose, line.origin);
    return { body: component, line: { origin, dir: sub(toPartPoint(pose, add(line.origin, line.dir)), origin) } };
  };
  const patternOf = (id: string): MotionPattern | null => {
    if (patterns.has(id)) return patterns.get(id)!;
    const def = copies?.patterns.find((p) => p.id === id);
    let made: MotionPattern | null = null;
    if (def?.kind === 'mirror') made = { def };
    else if (def) {
      const axis1 = inBody(def.axis1);
      const axis2 = inBody(def.axis2);
      if (axis1 && axis2 !== null) made = { def, axis1, ...(axis2 ? { axis2 } : {}) };
    }
    patterns.set(id, made);
    return made;
  };
  const components: MotionComponent[] = [];
  const unchecked: string[] = [];
  for (const g of interferenceGroups(leaves, { parts: within })) {
    const top = topPose(g.top);
    const pattern = g.instance ? patternOf(g.instance.pattern) : null;
    // each part of a copy, as the seed's part it was made from
    const seeds = g.instance ? g.leaves.map((l) => byId.get(l.id.slice(0, l.id.indexOf('@')))) : [];
    if (!top || (g.instance && (!pattern || seeds.some((l) => !l)))) {
      unchecked.push(g.id);
      continue;
    }
    if (g.instance) {
      const mirrored = pattern!.def.kind === 'mirror';
      const parts = seeds.map((l) => {
        const pose = relativePose(top, l!.pose);
        return { part: l!.key, mirrored, pose: mirrored ? mirroredInside(pose) : pose };
      });
      components.push({ id: g.id, body: g.top, copy: { pattern: pattern!, label: g.instance.label }, parts });
      continue;
    }
    components.push({ id: g.id, body: g.top, parts: g.leaves.map((l) => ({ ...interferencePart(l, unmirror), pose: relativePose(top, l.pose) })) });
  }
  return { components, unchecked };
}
