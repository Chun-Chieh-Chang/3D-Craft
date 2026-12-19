import type { ClearancePair, MotionClearance, MotionComponent, MotionSweepOptions } from '@3db/assembly';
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
 * The collision check of `components` for a sweep. Every pair of components on different bodies, not both `fixed`, is a pair; parts of one
 * component, and components on one body, are not compared (ADR 0058). Release with `dispose`.
 */
export function motionClearance(kernel: Kernel, components: readonly MotionComponent[], shapeOf: (part: string) => ShapeId | null, fixed: ReadonlySet<string>, name?: (id: string) => string): MotionClearanceKernel {
  const made: ShapeId[] = [];
  const unknown: string[] = [];
  type Placed = { shape: ShapeId; corners: Vec3[] };
  const units: { id: string; body: string; parts: Placed[] }[] = [];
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
      else if (parts.length > 0) units.push({ id: c.id, body: c.body, parts });
    }
  } catch (e) {
    for (const s of made) kernel.release(s);
    throw e;
  }
  const pairs: [number, number][] = [];
  for (let i = 0; i < units.length; i++) {
    for (let j = i + 1; j < units.length; j++) {
      const a = units[i]!;
      const b = units[j]!;
      if (a.body !== b.body && !(fixed.has(a.body) && fixed.has(b.body))) pairs.push([i, j]);
    }
  }
  let disposed = false;

  return {
    unknown,
    ...(name ? { name } : {}),
    reach(body, pivot) {
      let r = 0;
      for (const u of units) if (u.body === body) for (const p of u.parts) for (const c of p.corners) r = Math.max(r, Math.hypot(c[0] - pivot[0], c[1] - pivot[1], c[2] - pivot[2]));
      return r;
    },
    measure(poses, horizon) {
      if (disposed) throw new Error('motionClearance: disposed');
      const boxes = units.map((u) => {
        const pose = poses.get(u.body);
        if (!pose) throw new Error(`motionClearance: no pose for ${u.body}`);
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
        return pairs.map(([i, j]): ClearancePair => {
          const a = units[i]!;
          const b = units[j]!;
          const base = { a: a.id, b: b.id, bodies: [a.body, b.body] as [string, string] };
          const lower = boxGap(unitBox[i]!, unitBox[j]!);
          if (lower > horizon) return { ...base, lower, exact: null };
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
          return { ...base, lower: best!.distance, exact: best };
        });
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
