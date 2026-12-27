import type { Id, SketchConstraint, SplineNurbs } from '@3db/model';
import type { SolvedGeometry } from './types';

/**
 * Equal curvature where two curves meet (G2, ADR 0317). planegcs has no relation for it, but at the end of a curve drawn by its poles P0, P1, P2, … the
 * curvature is `c · h / L²`: L how far P1 is from P0, h how far P2 is off the tangent P0–P1, and c a number of the curve's form alone. So with the
 * tangents in line, equal curvature is a matter of similar triangles, which the solver's own relations (parallel, square, on a line) can say.
 */
export interface PoleEnd { poles: [Id, Id, Id]; c: number }

/** The three poles at an end and `c`; null when the form has no curvature there to choose (two poles, or a chain of lines). */
export function poleEnd(points: readonly Id[], end: 'start' | 'end', nurbs?: SplineNurbs): PoleEnd | null {
  const n = points.length, degree = nurbs?.degree ?? n - 1;
  if (n < 3 || degree < 2) return null;
  const at = (i: number) => (end === 'start' ? i : n - 1 - i);
  let c = (degree - 1) / degree;
  if (nurbs) {
    const flat = nurbs.knots.flatMap((k, i) => Array<number>(nurbs.mults[i]!).fill(k));
    const knot = (i: number) => (end === 'start' ? flat[i]! - flat[0]! : flat.at(-1)! - flat[flat.length - 1 - i]!), w = (i: number) => nurbs.weights?.[at(i)] ?? 1;
    c *= ((knot(degree + 1) / knot(degree + 2)) * w(0) * w(2)) / w(1) ** 2;
  }
  return { poles: [points[at(0)]!, points[at(1)]!, points[at(2)]!], c };
}

type P2 = readonly [number, number];
const unit = (a: P2, b: P2): P2 => { const l = Math.hypot(b[0] - a[0], b[1] - a[1]); return [(b[0] - a[0]) / l, (b[1] - a[1]) / l]; };

/** The unit way from an end into its curve; null for what has no ends. */
function wayIn(g: SolvedGeometry | undefined, end: 'start' | 'end'): P2 | null {
  const first = end === 'start';
  if (g?.type === 'line') return first ? unit(g.a, g.b) : unit(g.b, g.a);
  if (g?.type === 'arc') { const a = first ? g.a0 : g.a1, s = first ? 1 : -1; return [-Math.sin(a) * s, Math.cos(a) * s]; }
  if (g?.type === 'spline') return first ? unit(g.points[0]!, g.points[1]!) : unit(g.points.at(-1)!, g.points.at(-2)!);
  return null;
}

/** How long what gives a curve its way at an end is: the radius of an arc, the first handle of a spline (a line shrunk to a point is found by ADR 0211). */
function reach(g: SolvedGeometry | undefined, end: 'start' | 'end'): number {
  if (g?.type === 'arc') return Math.abs(g.r);
  if (g?.type !== 'spline') return Infinity;
  const [a, b] = end === 'start' ? [g.points[0]!, g.points[1]!] : [g.points.at(-1)!, g.points.at(-2)!];
  return Math.hypot(b[0] - a[0], b[1] - a[1]);
}

/** Below this (mm) an arc or a handle is a point: every relation of directions and heights holds for it, whatever the other curve does. */
const NO_REACH = 1e-4;

/**
 * Why the first equal-curvature relation that is only met in name is no answer: `gone`, an arc or a handle at the join shrank to a point; `folded`, the
 * curves turn back on each other (tangents in line and curvatures equal, and yet a point, not a smooth run). Null when every one is a smooth join.
 */
export function brokenJoin(constraints: readonly SketchConstraint[], geometry: ReadonlyMap<Id, SolvedGeometry>): 'gone' | 'folded' | null {
  for (const c of constraints) {
    if (c.type !== 'endpointCurvature') continue;
    const [ga, gb] = [geometry.get(c.a), geometry.get(c.b)];
    if (Math.min(reach(ga, c.aEnd), reach(gb, c.bEnd)) < NO_REACH) return 'gone';
    const [a, b] = [wayIn(ga, c.aEnd), wayIn(gb, c.bEnd)];
    if (a && b && !(a[0] * b[0] + a[1] * b[1] < 0)) return 'folded';
  }
  return null;
}

/** Whether two curves run on into each other at these ends, rather than turn back; false when either has no way there. */
export function runsOn(a: SolvedGeometry | undefined, aEnd: 'start' | 'end', b: SolvedGeometry | undefined, bEnd: 'start' | 'end'): boolean {
  const [x, y] = [wayIn(a, aEnd), wayIn(b, bEnd)];
  return x !== null && y !== null && x[0] * y[0] + x[1] * y[1] < 0;
}

/** Whether a tangency that was made smooth (ADR 0318) is met by curves that turn back on each other. */
export const turnedBack = (constraints: readonly SketchConstraint[], geometry: ReadonlyMap<Id, SolvedGeometry>): boolean =>
  constraints.some((c) => c.type === 'endpointTangent' && c.smooth === true && !runsOn(geometry.get(c.a), c.aEnd, geometry.get(c.b), c.bEnd));

/** How long the handles of a spline joined at both ends are tried, in lengths of its chord, when where they are leads nowhere. */
export const HANDLE_TRIES: readonly (readonly [number, number])[] = [[1 / 3, 1 / 3], [0.15, 0.15], [0.6, 0.6], [0.15, 0.5], [0.5, 0.15], [1, 1]];
