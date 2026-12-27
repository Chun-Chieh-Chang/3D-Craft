/**
 * The geometry behind the handles of a fillet, a chamfer and a revolution (ADR 0312), without the page: where a handle rests for a value, and what value
 * the pointer means. Everything is worked out from the rebuilt model the page has and from the corner the worker finds on it (`valueCorner`).
 */
import type { ValueCorner } from '@3db/regen';

export type V3 = [number, number, number];
export type P2 = [number, number];
const sub = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
export const along = (a: ArrayLike<number>, d: ArrayLike<number>, k: number): V3 => [a[0]! + d[0]! * k, a[1]! + d[1]! * k, a[2]! + d[2]! * k];
const dot = (a: ArrayLike<number>, b: ArrayLike<number>): number => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const cross = (a: ArrayLike<number>, b: ArrayLike<number>): V3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
const unit = (a: V3): V3 | null => { const n = Math.hypot(...a); return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : null; };

/** How far along each face a round of radius 1 begins. */
export const filletSetback = (angle: number): number => 1 / Math.tan(angle / 2);
/** The round's outline square to the edge, from one face to the other. */
export function filletSection(c: ValueCorner, radius: number, steps = 16): V3[] {
  const d = radius * filletSetback(c.angle);
  const bisector = unit(along(c.into[0], c.into[1], 1))!;
  const centre = along(c.at, bisector, radius / Math.sin(c.angle / 2));
  const from = sub(along(c.at, c.into[0], d), centre), to = sub(along(c.at, c.into[1], d), centre);
  const sweep = Math.PI - c.angle;
  return Array.from({ length: steps + 1 }, (_, i) => {
    const t = (sweep * i) / steps;
    const p = along([0, 0, 0], from, Math.sin(sweep - t) / Math.sin(sweep));
    return along(centre, along(p, to, Math.sin(t) / Math.sin(sweep)), 1);
  });
}
/** The second distance of a chamfer given by a distance and the angle it makes with the face the distance is on; null when the cut never meets the other face. */
export function chamferSecond(corner: number, distance: number, angle: number): number | null {
  const rest = Math.PI - corner - angle;
  return angle > 0 && rest > 1e-9 ? (distance * Math.sin(angle)) / Math.sin(rest) : null;
}

/** The other way round: the angle (radians) of a chamfer that takes `distance` off one face and `second` off the other. Zero or less when `second` is. */
export function chamferAngle(corner: number, distance: number, second: number): number {
  return Math.atan2(second * Math.sin(corner), distance - second * Math.cos(corner));
}
/**
 * The angle (degrees) of a chamfer whose end on the second face was at `from` and is dragged along that face, the first distance kept; `axis` is what one mm
 * along the face is on the screen. It is as fine as a pixel is worth where the drag has come to: near a right angle a pixel is a small part of a degree.
 */
export function draggedChamferAngle(corner: number, distance: number, from: number, delta: P2, axis: P2): number {
  const n = axis[0] * axis[0] + axis[1] * axis[1];
  if (![corner, distance, from, n, ...delta].every(Number.isFinite) || n === 0) throw new Error('Invalid pointer coordinates');
  const second = from + (delta[0] * axis[0] + delta[1] * axis[1]) / n;
  const chord = distance * distance + second * second - 2 * distance * second * Math.cos(corner);
  const perPixel = ((distance * Math.sin(corner)) / chord) * (180 / Math.PI) / Math.sqrt(n);
  return toStep((chamferAngle(corner, distance, second) * 180) / Math.PI, Math.min(1, dragStep(perPixel)));
}

/** `p` turned about the axis through `origin` along the unit vector `dir`, by `degrees`. */
export function turned(p: ArrayLike<number>, origin: ArrayLike<number>, dir: V3, degrees: number): V3 {
  const a = (degrees * Math.PI) / 180, v = sub(p, origin), c = Math.cos(a), s = Math.sin(a), k = dot(dir, v) * (1 - c), x = cross(dir, v);
  return [0, 1, 2].map((i) => origin[i]! + v[i]! * c + x[i]! * s + dir[i]! * k) as V3;
}

/** How fine a value a drag gives: the power of ten below what one pixel is worth, so that a drag ends on a number a person would type. */
export function dragStep(valuePerPixel: number): number {
  if (!(valuePerPixel > 0) || !Number.isFinite(valuePerPixel)) throw new Error('The handle has no screen projection');
  return 10 ** Math.floor(Math.log10(valuePerPixel) + 1e-9);
}
export function toStep(value: number, step: number): number {
  return Number((Math.round(value / step) * step).toFixed(Math.max(0, Math.min(12, -Math.round(Math.log10(step))))));
}

/** The value of a handle on a straight line; `axis` is what one unit is on the screen. */
export function draggedAlong(start: number, delta: P2, axis: P2): number {
  if (![start, ...delta, ...axis].every(Number.isFinite)) throw new Error('Invalid pointer coordinates');
  const n = axis[0] * axis[0] + axis[1] * axis[1];
  return toStep(start + (delta[0] * axis[0] + delta[1] * axis[1]) / n, dragStep(1 / Math.sqrt(n)));
}

/**
 * The angle (degrees) on a circle seen from anywhere whose place on the screen is nearest to `target`, looked for within a quarter turn of `last`: the
 * circle passes the same place again after a full turn, and twice when it is seen from the side, and the drag has to go on from where it was.
 */
export function nearestAngle(project: (degrees: number) => ArrayLike<number>, target: P2, last: number, window = 90): number {
  if (![...target, last].every(Number.isFinite)) throw new Error('Invalid pointer coordinates');
  const far = (d: number) => { const p = project(d); return (p[0]! - target[0]) ** 2 + (p[1]! - target[1]) ** 2; };
  let best = last, least = far(last);
  for (let i = 1; i <= window; i++) for (const d of [last + i, last - i]) { const f = far(d); if (f < least - 1e-9) { least = f; best = d; } }
  let lo = best - 1, hi = best + 1;
  for (let i = 0; i < 40; i++) { const m = (hi - lo) / 3; if (far(lo + m) < far(hi - m)) hi -= m; else lo += m; }
  return (lo + hi) / 2;
}

export interface TurnCircle { point: V3; origin: V3; dir: V3 }
/**
 * What the handle of a revolution runs on: the point of the sketch farthest from the axis, where the turn is easiest to see, and the axis it turns about
 * with a positive angle. Null when nothing of the sketch is off the axis.
 */
export function turnCircle(points: readonly P2[], axis: { a: ArrayLike<number>; b: ArrayLike<number> }, frame: { origin: V3; xDir: V3; yDir: V3 }): TurnCircle | null {
  const dx = axis.b[0]! - axis.a[0]!, dy = axis.b[1]! - axis.a[1]!, n = Math.hypot(dx, dy);
  if (!(n > 1e-12)) return null;
  let far = 1e-6, best: P2 | null = null;
  for (const p of points) { const d = Math.abs(dx * (p[1] - axis.a[1]!) - dy * (p[0] - axis.a[0]!)) / n; if (d > far) { far = d; best = p; } }
  if (!best) return null;
  const at = (p: ArrayLike<number>): V3 => along(along(frame.origin, frame.xDir, p[0]!), frame.yDir, p[1]!);
  return { point: at(best), origin: at(axis.a), dir: unit(sub(at(axis.b), at(axis.a)))! };
}
