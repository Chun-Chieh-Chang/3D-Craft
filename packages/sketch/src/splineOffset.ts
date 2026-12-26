import { t } from '@3db/i18n';
import type { SplineNurbs } from '@3db/model';
import { curveOf, cut, type Spline } from './splineSplit';
import type { P2 } from './types';

/**
 * The curve at a constant distance from a spline (ADR 0315). It is no B-spline itself, so it is drawn as one that stays within `OFFSET_TOLERANCE` of it: quintic
 * pieces that meet the true offset at both ends in place, tangent and second derivative, halved until they are that near in between.
 */
export const OFFSET_TOLERANCE = 1e-7;
/** Halvings of one span of the source, and pieces of a whole curve, before it is given up: only a curve next to a cusp comes near either. */
const MAX_DEPTH = 14;
const MAX_PIECES = 2000;
/** The offset runs at `1 - d·κ` of the source's speed: at 0 it stops and turns back (a cusp). */
const MIN_SPEED = 1e-6;
/** Neighbouring spans whose directions differ by more (radians) meet in a corner. */
const CORNER = 1e-6;

export type OffsetProblem = 'corner' | 'tight' | 'crosses' | 'degenerate';
/** Why there is no offset, in the user's words. */
export const offsetProblemText = (p: OffsetProblem): string => t(({ corner: 'sketch.offsetCorner', tight: 'sketch.offsetTight', crosses: 'sketch.offsetCrosses', degenerate: 'sketch.offsetDegenerate' } as const)[p]);
export type SplineOffset = { poles: P2[]; nurbs: SplineNurbs };

type H3 = [number, number, number];
/** A place of the offset, its first two derivatives by the span's own 0..1, the source's direction there and the speed left. */
interface Jet { p: P2; d1: P2; d2: P2; dir: P2; speed: number }
interface Piece { poles: P2[]; width: number }

const sub = (a: P2, b: P2): P2 => [a[0] - b[0], a[1] - b[1]];
const along = (a: P2, b: P2, k: number): P2 => [a[0] + b[0] * k, a[1] + b[1] * k];
const size = (a: P2) => Math.hypot(a[0], a[1]);

/** A Bézier's value at `t`. */
function casteljau<T extends number[]>(poles: T[], t: number): T {
  let row = poles;
  while (row.length > 1) row = row.slice(1).map((b, i) => b.map((x, k) => row[i]![k]! * (1 - t) + x * t) as T);
  return row[0]!;
}
const slope = (poles: H3[]): H3[] => (poles.length < 2 ? [[0, 0, 0]] : poles.slice(1).map((b, i) => b.map((x, k) => (x - poles[i]![k]!) * (poles.length - 1)) as H3));

/** The spans of a spline as (rational) Béziers, each in homogeneous poles. */
function spansOf(g: Spline): H3[][] {
  let rest = curveOf(g);
  if (g.closed) rest = cut(rest, g.points.length)[0]; // `curveOf` goes one span further round
  const out: H3[][] = [];
  for (const k of [...new Set(rest.knots)].slice(1, -1)) {
    const [a, b] = cut(rest, k);
    out.push(a.poles.map((p) => p.h));
    rest = b;
  }
  return [...out, rest.poles.map((p) => p.h)];
}

/** The offset by `d` to the left of the way a span runs, with its derivatives. */
function jets(span: H3[], d: number): (t: number) => Jet | null {
  const ds = [span];
  for (let i = 0; i < 3; i++) ds.push(slope(ds[i]!));
  return (t) => {
    const [h0, h1, h2, h3] = ds.map((s) => casteljau(s, t)) as [H3, H3, H3, H3], w = h0[2];
    const c = [0, 1].map((k) => {
      const x0 = h0[k]! / w, x1 = (h1[k]! - h1[2] * x0) / w, x2 = (h2[k]! - 2 * h1[2] * x1 - h2[2] * x0) / w;
      return [x0, x1, x2, (h3[k]! - 3 * h1[2] * x2 - 3 * h2[2] * x1 - h3[2] * x0) / w];
    });
    const [p, v, a, j] = [0, 1, 2, 3].map((k): P2 => [c[0]![k]!, c[1]![k]!]) as [P2, P2, P2, P2], s = size(v);
    if (!(s > 1e-9)) return null; // the source stands still: it has no direction there
    const bend = (v[0] * a[1] - v[1] * a[0]) / s ** 3;
    const bend1 = (v[0] * j[1] - v[1] * j[0]) / s ** 3 - (3 * bend * (v[0] * a[0] + v[1] * a[1])) / s ** 2;
    const speed = 1 - d * bend;
    return { p: [p[0] - (d * v[1]) / s, p[1] + (d * v[0]) / s], d1: [v[0] * speed, v[1] * speed], d2: along([a[0] * speed, a[1] * speed], v, -d * bend1), dir: [v[0] / s, v[1] / s], speed };
  };
}

/** The quintic with the place and first two derivatives of `a` and `b`, a stretch `h` of the span apart. */
const quintic = (a: Jet, b: Jet, h: number): P2[] => [
  a.p, along(a.p, a.d1, h / 5), along(along(a.p, a.d1, (2 * h) / 5), a.d2, (h * h) / 20),
  along(along(b.p, b.d1, (-2 * h) / 5), b.d2, (h * h) / 20), along(b.p, b.d1, -h / 5), b.p,
];

/** Whether two stretches of a polyline that are not neighbours cross. */
function crossesItself(ps: P2[], closed: boolean): boolean {
  const turn = (a: P2, b: P2, c: P2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  for (let i = 0; i + 1 < ps.length; i++) {
    const [a, b] = [ps[i]!, ps[i + 1]!], [x0, x1, y0, y1] = [Math.min(a[0], b[0]), Math.max(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[1], b[1])];
    for (let j = i + 2; j + 1 < ps.length; j++) {
      if (closed && i === 0 && j + 2 === ps.length) continue;
      const [c, e] = [ps[j]!, ps[j + 1]!];
      if (Math.max(c[0], e[0]) < x0 || Math.min(c[0], e[0]) > x1 || Math.max(c[1], e[1]) < y0 || Math.min(c[1], e[1]) > y1) continue;
      if (turn(a, b, c) * turn(a, b, e) <= 0 && turn(c, e, a) * turn(c, e, b) <= 0) return true;
    }
  }
  return false;
}

/**
 * A spline's offset by `d` to the left of the way it runs (negative: to the right), as a clamped quintic B-spline that runs the same way; that of a closed one
 * ends where it starts. Refused where there is no such curve: a corner, a bend tighter than the distance, or an offset that runs across itself.
 */
export function offsetSpline(g: Spline, d: number): SplineOffset | { problem: OffsetProblem } {
  if (!Number.isFinite(d) || !g.points.flat().every(Number.isFinite)) return { problem: 'degenerate' };
  const spans = spansOf(g), pieces: Piece[] = [], ends: [Jet, Jet][] = [], [traced, drawn]: [P2[], P2[]] = [[], []];
  let scale = 1;
  for (const span of spans) {
    const jet = jets(span, d), [first, last] = [jet(0), jet(1)];
    if (!first || !last) return { problem: 'degenerate' };
    const before = ends.at(-1)?.[1];
    if (before) {
      if (size(sub(before.dir, first.dir)) > CORNER) return { problem: 'corner' };
      if (!(before.speed > MIN_SPEED && first.speed > MIN_SPEED)) return { problem: 'tight' };
      scale *= size(first.d1) / size(before.d1); // the knots so spaced that the speed runs on through the joint
    }
    ends.push([first, last]);
    const go = (t0: number, a: Jet, t1: number, b: Jet, depth: number): OffsetProblem | null => {
      const h = t1 - t0, poles = quintic(a, b, h);
      let near = true;
      const seen: P2[] = [];
      for (let i = 1; i < 12; i++) {
        const q = jet(t0 + (h * i) / 12);
        if (!q) return 'degenerate';
        if (!(q.speed > MIN_SPEED)) return 'tight';
        const at = casteljau(poles, i / 12);
        near &&= size(sub(at, q.p)) <= OFFSET_TOLERANCE / 2;
        if (i % 3 === 0) seen.push(at);
      }
      if (near) {
        if (pieces.length >= MAX_PIECES) return 'tight';
        pieces.push({ poles, width: h * scale });
        drawn.push(a.p, ...seen);
        for (let i = 0; i < 4; i++) { const p = casteljau(span, t0 + (h * i) / 4); traced.push([p[0] / p[2], p[1] / p[2]]); }
        return null;
      }
      if (depth >= MAX_DEPTH) return 'tight';
      const tm = (t0 + t1) / 2, m = jet(tm)!;
      return go(t0, a, tm, m, depth + 1) ?? go(tm, m, t1, b, depth + 1);
    };
    if (!(first.speed > MIN_SPEED && last.speed > MIN_SPEED)) return { problem: 'tight' };
    const problem = go(0, first, 1, last, 0);
    if (problem) return { problem };
  }
  const [head, tail] = [ends[0]![0], ends.at(-1)![1]], whole = g.points.at(-1)!;
  if (g.closed && size(sub(head.dir, tail.dir)) > CORNER) return { problem: 'corner' };
  if (crossesItself([...drawn, tail.p], g.closed) && !crossesItself([...traced, g.closed ? g.points[0]! : whole], g.closed)) return { problem: 'crosses' };

  // one curve: between two pieces a pole for each derivative that does not run on
  const poles: P2[] = [pieces[0]!.poles[0]!, pieces[0]!.poles[1]!], knots = [0], mults = [6];
  pieces.forEach((a, i) => {
    poles.push(a.poles[2]!, a.poles[3]!);
    knots.push(knots.at(-1)! + a.width);
    const b = pieces[i + 1];
    if (!b) { poles.push(a.poles[4]!, g.closed ? [...head.p] : a.poles[5]!); mults.push(6); return; }
    const [l, r] = [along(a.poles[4]!, sub(a.poles[4]!, a.poles[3]!), b.width / a.width), along(b.poles[1]!, sub(b.poles[1]!, b.poles[2]!), a.width / b.width)];
    if (size(sub(l, r)) <= 1e-10) { poles.push(b.width < a.width ? l : r); mults.push(3); }
    else { poles.push(a.poles[4]!, b.poles[1]!); mults.push(4); }
  });
  return { poles, nurbs: { degree: 5, knots, mults } };
}
