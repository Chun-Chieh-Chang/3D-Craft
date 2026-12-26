import { controlPoint } from '@3db/sketch/interact';
import type { SolvedGeometry } from '@3db/sketch';

type P2 = readonly [number, number];
// the first and second derivative at 0 from values at 0, 1, … 8 steps: exact for a polynomial up to degree 8
const D1 = [-761 / 280, 8, -14, 56 / 3, -35 / 2, 56 / 5, -14 / 3, 8 / 7, -1 / 8];
const D2 = [29531 / 5040, -962 / 35, 621 / 10, -4006 / 45, 691 / 8, -282 / 5, 2143 / 90, -206 / 35, 363 / 560];

/** The way a curve leaves its end (a unit vector into it) and its curvature vector there, from points of the curve alone: nothing of how the solver says it. */
export function endShape(g: SolvedGeometry, end: 'start' | 'end'): { p: P2; dir: P2; k: P2 } {
  if (g.type === 'line') {
    const [a, b] = end === 'start' ? [g.a, g.b] : [g.b, g.a], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    return { p: a, dir: [(b[0] - a[0]) / l, (b[1] - a[1]) / l], k: [0, 0] };
  }
  if (g.type === 'arc') {
    const a = end === 'start' ? g.a0 : g.a1, s = end === 'start' ? 1 : -1, n: P2 = [Math.cos(a), Math.sin(a)];
    return { p: [g.c[0] + g.r * n[0], g.c[1] + g.r * n[1]], dir: [-n[1] * s, n[0] * s], k: [-n[0] / g.r, -n[1] / g.r] };
  }
  if (g.type !== 'spline') throw new Error(g.type);
  const step = (g.nurbs ? (end === 'start' ? g.nurbs.knots[1]! - g.nurbs.knots[0]! : g.nurbs.knots.at(-1)! - g.nurbs.knots.at(-2)!) / (g.nurbs.knots.at(-1)! - g.nurbs.knots[0]!) : 1) / (g.nurbs?.weights ? 200 : 8);
  const at = D1.map((_, i) => controlPoint(g.points, g.nurbs, end === 'start' ? i * step : 1 - i * step));
  const sum = (w: number[], i: 0 | 1) => w.reduce((n, v, j) => n + v * (at[j]![i] - at[0]![i]), 0);
  const d: P2 = [sum(D1, 0), sum(D1, 1)], e: P2 = [sum(D2, 0), sum(D2, 1)], l = Math.hypot(d[0], d[1]), kn = (d[0] * e[1] - d[1] * e[0]) / l ** 3;
  return { p: at[0]!, dir: [d[0] / l, d[1] / l], k: [(-d[1] / l) * kn, (d[0] / l) * kn] };
}
