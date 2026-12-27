import type { Id, SplineNurbs } from '@3db/model';
import { catmullPole, splineNearestAt } from './interact';
import type { P2, SolvedGeometry } from './types';

/**
 * Cutting a spline without changing its shape (ADR 0314). Every spline of a sketch is one clamped B-spline: a Bézier and a `nurbs` as they stand, a curve
 * through its points as the cubic it is drawn with (uniform Catmull-Rom, ADR 0244), with a triple knot at each point so that the point itself is a pole. A cut
 * is then knot insertion, which is exact, and leaves every pole away from the cut where it was: those keep their ids, with the relations put on them.
 */
export type Spline = Extract<SolvedGeometry, { type: 'spline' }>;

/** A pole in homogeneous coordinates, and the sketch point it is, when it is one. */
export interface Pole { h: [number, number, number]; id?: Id }
export interface Curve { degree: number; poles: Pole[]; knots: number[] } // knots: the flat vector
/** One side of a cut; its first and last poles are the ends. */
export interface SplinePiece { poles: { at: P2; id?: Id }[]; form: { bezier: true } | { nurbs: SplineNurbs } }

const at = (p: Pole): P2 => [p.h[0] / p.h[2], p.h[1] / p.h[2]];
const pole = (p: P2, id?: Id, w = 1): Pole => ({ h: [p[0] * w, p[1] * w, w], ...(id ? { id } : {}) });
const apart = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The whole curve; a closed one as its spans from `from` on, once round and one more, so that a turn starting inside the first span is in it. */
export function curveOf(g: Spline, from = 0): Curve {
  if (g.bezier || g.nurbs) {
    const n = g.points.length;
    return {
      degree: g.nurbs?.degree ?? n - 1,
      poles: g.points.map((p, i) => pole(p, g.pointIds[i], g.nurbs?.weights?.[i])),
      knots: g.nurbs ? g.nurbs.knots.flatMap((k, i) => Array<number>(g.nurbs!.mults[i]!).fill(k)) : [...Array<number>(n).fill(0), ...Array<number>(n).fill(1)],
    };
  }
  const n = g.points.length, spans = g.closed ? n + 1 : n - 1;
  const through = (i: number) => pole(catmullPole(g, i), g.pointIds[((i % n) + n) % n]);
  const poles = [through(from)], knots = [from, from, from, from];
  for (let i = from; i < from + spans; i++) {
    const [a, b, c, d] = [catmullPole(g, i - 1), catmullPole(g, i), catmullPole(g, i + 1), catmullPole(g, i + 2)];
    poles.push(pole([b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6]), pole([c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6]), through(i + 1));
    knots.push(i + 1, i + 1, i + 1);
  }
  return { degree: 3, poles, knots: [...knots, from + spans] };
}

/** Cuts at a parameter strictly inside: Boehm's insertion until the curve passes through a pole there. */
export function cut(c: Curve, u: number): [Curve, Curve] {
  const p = c.degree;
  let { poles, knots } = c;
  for (let s = knots.filter((k) => k === u).length; s < p; s++) {
    const k = knots.findLastIndex((x) => x <= u);
    const next = poles.slice(0, k - p + 1);
    for (let i = k - p + 1; i <= k - s; i++) {
      const a = (u - knots[i]!) / (knots[i + p]! - knots[i]!), [x, y] = [poles[i - 1]!.h, poles[i]!.h];
      next.push({ h: [x[0] * (1 - a) + y[0] * a, x[1] * (1 - a) + y[1] * a, x[2] * (1 - a) + y[2] * a] });
    }
    poles = [...next, ...poles.slice(k - s)];
    knots = [...knots.slice(0, k + 1), u, ...knots.slice(k + 1)];
  }
  const first = knots.indexOf(u), n = first - 1; // the pole on the cut
  return [
    { degree: p, poles: poles.slice(0, n + 1), knots: [...knots.slice(0, first + p), u] },
    { degree: p, poles: poles.slice(n), knots: [u, ...knots.slice(first)] },
  ];
}

function pieceOf(c: Curve): SplinePiece {
  const poles = c.poles.map((q) => ({ at: at(q), ...(q.id ? { id: q.id } : {}) })), n = poles.length;
  const w0 = c.poles[0]!.h[2], weights = c.poles.map((q) => q.h[2]), plain = weights.every((w) => Math.abs(w - w0) <= 1e-12 * w0);
  // one plain span is a Bézier, which takes tangency at its ends; the rules want its end tangents to have a length
  if (n === c.degree + 1 && n <= 4 && plain && apart(poles[0]!.at, poles[1]!.at) > 1e-7 && apart(poles[n - 1]!.at, poles[n - 2]!.at) > 1e-7) return { poles, form: { bezier: true } };
  const knots = [...new Set(c.knots)];
  return { poles, form: { nurbs: { degree: c.degree, knots, mults: knots.map((k) => c.knots.filter((x) => x === k).length), ...(plain ? {} : { weights }) } } };
}

/** The parameter of a place on the curve (on a knot when it is as good as there), or null when it is not on it. */
function parameterAt(g: Spline, p: P2, same: number): number | null {
  const near = splineNearestAt(g, p);
  if (!(apart(near.p, p) <= same)) return null; // nor a place that is no number
  const u = g.nurbs ? g.nurbs.knots[0]! + near.u * (g.nurbs.knots.at(-1)! - g.nurbs.knots[0]!) : near.u;
  return onKnot(g, u, same);
}

/** `u`, or the knot beside it when that is as good as there: the whole stretch between is shorter than two places can be told apart. */
export function onKnot(g: Spline, u: number, same: number): number {
  const n = g.points.length;
  const knots = g.bezier ? [0, 1] : g.nurbs ? g.nurbs.knots : Array.from({ length: n + (g.closed ? 1 : 0) }, (_, i) => i);
  const knot = knots.reduce((a, b) => (Math.abs(b - u) < Math.abs(a - u) ? b : a));
  if (knot === u) return u;
  const c = curveOf(g), [lo, hi] = [Math.min(u, knot), Math.max(u, knot)];
  const inside = (v: number) => v > c.knots[0]! && v < c.knots.at(-1)!;
  let stretch = c;
  if (inside(hi)) stretch = cut(stretch, hi)[0];
  if (inside(lo)) stretch = cut(stretch, lo)[1];
  return stretch.poles.every((q) => apart(at(q), at(stretch.poles[0]!)) <= same) ? knot : u;
}

/** The place nearest to `p` as a parameter of `curveOf`. */
export function nearestParameter(g: Spline, p: P2): number {
  const { u } = splineNearestAt(g, p);
  return g.nurbs ? g.nurbs.knots[0]! + u * (g.nurbs.knots.at(-1)! - g.nurbs.knots[0]!) : u;
}

/** The stretch of a spline from `u` to `v` (undefined: from its start, to its end), of a closed one from `u` on round to `v`. Null when it has no length. */
export function stretchOf(g: Spline, u: number | undefined, v: number | undefined, same: number): SplinePiece | null {
  let c: Curve;
  if (g.closed) {
    if (u === undefined || v === undefined) return null;
    const n = g.points.length, from = Math.floor(u) % n, u0 = from + (u - Math.floor(u)), v0 = u0 + ((((v - u0) % n) + n) % n);
    if (!(v0 > u0)) return null;
    c = cut(curveOf(g, from), v0)[0];
    if (u0 > from) c = cut(c, u0)[1];
  } else {
    c = curveOf(g);
    const [lo, hi] = [c.knots[0]!, c.knots.at(-1)!];
    if ((u !== undefined && !(u > lo && u < hi)) || (v !== undefined && !(v > (u ?? lo) && v < hi))) return null;
    if (v !== undefined) c = cut(c, v)[0];
    if (u !== undefined) c = cut(c, u)[1];
  }
  return c.poles.some((q) => apart(at(q), at(c.poles[0]!)) > same) ? pieceOf(c) : null;
}

/** The two pieces of a spline cut at `first` (a closed one at `second` too: from the first to the second, and on round). Null where a piece would have no length. */
export function splitSpline(g: Spline, first: P2, second: P2 | undefined, same: number): [SplinePiece, SplinePiece] | null {
  const u = parameterAt(g, first, same);
  if (u === null) return null;
  const long = (c: Curve) => c.poles.some((q) => apart(at(q), at(c.poles[0]!)) > same);
  if (!g.closed) {
    const c = curveOf(g);
    if (!(u > c.knots[0]! && u < c.knots.at(-1)!)) return null;
    const [a, b] = cut(c, u);
    return long(a) && long(b) ? [pieceOf(a), pieceOf(b)] : null;
  }
  const v = second && parameterAt(g, second, same), n = g.points.length;
  if (v === null || v === undefined) return null;
  const from = Math.floor(u) % n, u0 = from + (u - Math.floor(u)), v0 = u0 + ((((v - u0) % n) + n) % n);
  if (!(v0 > u0)) return null;
  let c = curveOf(g, from);
  if (u0 > from) c = cut(c, u0)[1];
  const [a, rest] = cut(c, v0), b = cut(rest, u0 + n)[0];
  return long(a) && long(b) ? [pieceOf(a), pieceOf(b)] : null;
}
