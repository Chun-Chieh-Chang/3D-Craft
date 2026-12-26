import { CONTACT_DISTANCE, LEAST_RESOLUTION, motionCopyPoses, moverOf, rigidTogether, ringDrift, rowDrift, type ClearancePair, type MotionClearance, type MotionComponent, type MotionSweepOptions } from '@3db/assembly';
import type { Kernel, ShapeId } from '@3db/kernel';
import { placementRows, transformPoint, type AssemblyDoc, type Id, type Pose, type Vec3 } from '@3db/model';
import { sweepAssemblyMotion, type AssemblyMotion, type MateSource } from './assembly';

/**
 * Collisions and clearances of a motion study, the kernel's side (ADR 0301 §3.5): what `sweepMotion` asks of the geometry, frame by frame. Boxes
 * first (transformed from each part's box, no kernel call), the exact distance (`kernel.distance`, BRepExtrema) only for the pairs whose boxes are
 * within the horizon the sweep gives, and no boolean on the way (AGENTS §3.5: a Common every frame grows the heap whether or not anything touches).
 */

type Box = { min: Vec3; max: Vec3 };

const corners = (b: Box): Vec3[] => {
  const out: Vec3[] = [];
  for (const x of [b.min[0], b.max[0]]) for (const y of [b.min[1], b.max[1]]) for (const z of [b.min[2], b.max[2]]) out.push([x, y, z]);
  return out;
};

/** The box, in the assembly's frame, of a box in a body's coordinates with the body at `pose`: it holds every point the box holds. */
function boxAt(pose: Pose, local: readonly Vec3[]): Box {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const c of local) {
    const p = transformPoint(pose, c);
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k]!, p[k]!);
      max[k] = Math.max(max[k]!, p[k]!);
    }
  }
  return { min, max };
}

/** How far apart two boxes are (0 when they overlap): no point of one is nearer than this to any point of the other. */
function boxGap(p: Box, q: Box): number {
  let s = 0;
  for (let k = 0; k < 3; k++) {
    const d = Math.max(0, p.min[k]! - q.max[k]!, q.min[k]! - p.max[k]!);
    s += d * d;
  }
  return Math.sqrt(s);
}

export interface MotionClearanceKernel extends MotionClearance {
  /** Components with a part whose shape was not there: they are left out of the check (and the caller says so). */
  unknown: string[];
  /** Releases the shapes it made. */
  dispose(): void;
}

/**
 * The collision check of `components` for a sweep. Every pair of components that can move against each other (`rigidTogether`: not on one body, not
 * both `fixed`) is a pair, copies of patterns and mirrors included; parts of one component are not compared (ADR 0058). Release with `dispose`.
 */
export function motionClearance(kernel: Kernel, components: readonly MotionComponent[], shapeOf: (part: string) => ShapeId | null, fixed: ReadonlySet<string>, name?: (id: string) => string): MotionClearanceKernel {
  const made: ShapeId[] = [];
  const unknown: string[] = [];
  type Placed = { shape: ShapeId; corners: Vec3[] };
  /** `mover`: what the unit moves as, its body or (a copy) itself. */
  const units: { id: string; mover: string; of: MotionComponent; parts: Placed[] }[] = [];
  try {
    for (const c of components) {
      const parts: Placed[] = [];
      let missing = false;
      for (const p of c.parts) {
        const base = shapeOf(p.part);
        if (base === null) {
          missing = true;
          continue;
        }
        // the part in its body's coordinates, once; each frame only moves it with the body
        const shape = kernel.transformed(base, placementRows(p.pose, p.mirrored));
        made.push(shape);
        parts.push({ shape, corners: corners(kernel.bounds(shape)) });
      }
      if (missing) unknown.push(c.id);
      else if (parts.length > 0) units.push({ id: c.id, mover: moverOf(c), of: c, parts });
    }
  } catch (e) {
    for (const s of made) kernel.release(s);
    throw e;
  }
  const pairs: [number, number][] = [];
  for (let i = 0; i < units.length; i++) {
    for (let j = i + 1; j < units.length; j++) {
      if (!rigidTogether(units[i]!.of, units[j]!.of, fixed)) pairs.push([i, j]);
    }
  }
  const byId = new Map(units.map((u) => [u.id, u.of]));
  const copied = units.filter((u) => u.of.copy);
  const placedAt = new WeakMap<ReadonlyMap<string, Pose>, ReadonlyMap<string, Pose>>();
  const place = (poses: ReadonlyMap<string, Pose>) => {
    if (copied.length === 0) return poses;
    let all = placedAt.get(poses);
    if (!all) placedAt.set(poses, (all = new Map([...poses, ...motionCopyPoses(copied.map((u) => u.of), poses)])));
    return all;
  };
  const middle = (parts: readonly Placed[]): Vec3 => {
    const all = parts.flatMap((p) => p.corners);
    return [0, 1, 2].map((k) => (Math.min(...all.map((c) => c[k]!)) + Math.max(...all.map((c) => c[k]!))) / 2) as Vec3;
  };
  const unitReach = new Map<string, { pivot: Vec3; reach: number }>();
  for (const u of units) {
    const pivot = middle(u.parts);
    let r = 0;
    for (const p of u.parts) for (const c of p.corners) r = Math.max(r, Math.hypot(c[0] - pivot[0], c[1] - pivot[1], c[2] - pivot[2]));
    unitReach.set(u.id, { pivot, reach: r });
  }
  let disposed = false;

  return {
    unknown,
    ...(name ? { name } : {}),
    copies: copied.map((u) => ({ id: u.mover, pivot: unitReach.get(u.id)!.pivot })),
    place,
    drift(was, is) {
      const row = rowDrift(was, is);
      const ring = ringDrift(was, is, (c) => unitReach.get(c.id)!);
      return (pair) => {
        const a = byId.get(pair.a)!;
        const b = byId.get(pair.b)!;
        return Math.min(row(a, b), ring(a, b));
      };
    },
    reach(body, pivot) {
      let r = 0;
      for (const u of units) if (u.mover === body) for (const p of u.parts) for (const c of p.corners) r = Math.max(r, Math.hypot(c[0] - pivot[0], c[1] - pivot[1], c[2] - pivot[2]));
      return r;
    },
    measure(bodies, horizon, want) {
      if (disposed) throw new Error('motionClearance: disposed');
      const poses = place(bodies);
      const boxes = units.map((u) => {
        const pose = poses.get(u.mover);
        if (!pose) throw new Error(`motionClearance: no pose for ${u.mover}`);
        return { pose, parts: u.parts.map((p) => boxAt(pose, p.corners)) };
      });
      const unitBox = boxes.map((b) => b.parts.reduce((s, q) => ({ min: s.min.map((v, k) => Math.min(v, q.min[k]!)) as Vec3, max: s.max.map((v, k) => Math.max(v, q.max[k]!)) as Vec3 })));
      const temp = new Map<string, ShapeId>();
      const at = (u: number, k: number) => {
        const key = `${u}:${k}`;
        let s = temp.get(key);
        if (s === undefined) {
          // moved, not copied: the part's geometry is shared, only its location is new (a copy every frame grew the heap most, measured 2026-12-17)
          s = kernel.located(units[u]!.parts[k]!.shape, placementRows(boxes[u]!.pose, false));
          temp.set(key, s);
        }
        return s;
      };
      try {
        const out = pairs.map(([i, j]): ClearancePair => ({ a: units[i]!.id, b: units[j]!.id, bodies: [units[i]!.mover, units[j]!.mover], lower: boxGap(unitBox[i]!, unitBox[j]!), exact: null }));
        const exactly = (n: number) => {
          const [i, j] = pairs[n]!;
          const a = units[i]!;
          const b = units[j]!;
          // the exact distance of the two: part pairs nearest box first, until no box left is nearer than the closest found
          const candidates: { k: number; l: number; gap: number }[] = [];
          for (let k = 0; k < a.parts.length; k++) for (let l = 0; l < b.parts.length; l++) candidates.push({ k, l, gap: boxGap(boxes[i]!.parts[k]!, boxes[j]!.parts[l]!) });
          candidates.sort((x, y) => x.gap - y.gap);
          let best: ClearancePair['exact'] = null;
          for (const c of candidates) {
            if (best && c.gap >= best.distance) break;
            const d = kernel.distance(at(i, c.k), at(j, c.l));
            if (!best || d.distance < best.distance) best = { distance: d.distance, pointA: d.pointA, pointB: d.pointB };
          }
          out[n] = { ...out[n]!, lower: best!.distance, exact: best };
          return best!.distance;
        };
        const nearest: number[] = [];
        out.forEach((p, n) => {
          const asked = want?.(p) ?? 'nearest';
          if (asked === 'nearest' && p.lower <= horizon) nearest.push(n);
          else if (asked === 'contact' && p.lower <= CONTACT_DISTANCE) exactly(n);
        });
        // the closest of them: nearest boxes first, until no box left can be nearer than the closest found (all within contact are measured). A box is
        // wider than its part by the shape's tolerance (1e-7): asked for less than `LEAST_RESOLUTION`, every one of a row of equal gaps is measured
        let least = horizon;
        if (want) nearest.sort((x, y) => out[x]!.lower - out[y]!.lower);
        for (const n of nearest) {
          if (want && out[n]!.lower > CONTACT_DISTANCE && out[n]!.lower >= least - LEAST_RESOLUTION) break;
          const d = exactly(n);
          if (want) least = Math.max(CONTACT_DISTANCE, Math.min(least, d));
        }
        return out;
      } finally {
        for (const s of temp.values()) kernel.release(s);
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const s of made) kernel.release(s);
    },
  };
}

/** A motion study swept with its collisions checked, and what the check could not see. */
export interface AssemblyMotionChecked extends AssemblyMotion {
  /** Components with a part whose shape was not there. */
  unknown: string[];
}

/**
 * Sweeps the motion study `studyId` (as `sweepAssemblyMotion`) with its collisions and clearances checked (ADR 0301 §3.5): `components` are the
 * units compared, `shapeOf` gives each part's shape. The shapes it makes are released however it ends.
 */
export function sweepAssemblyCollisions(
  kernel: Kernel,
  doc: AssemblyDoc,
  partOf: (componentId: Id) => MateSource | null,
  studyId: Id,
  components: readonly MotionComponent[],
  shapeOf: (part: string) => ShapeId | null,
  options: Omit<MotionSweepOptions, 'clearance'> & { name?: (id: string) => string } = {},
): AssemblyMotionChecked {
  const { name, ...rest } = options;
  const fixed = new Set(doc.components.filter((c) => c.fixed).map((c) => c.id));
  const clearance = motionClearance(kernel, components, shapeOf, fixed, name);
  try {
    return { ...sweepAssemblyMotion(doc, partOf, studyId, { ...rest, clearance }), unknown: clearance.unknown };
  } finally {
    clearance.dispose();
  }
}
