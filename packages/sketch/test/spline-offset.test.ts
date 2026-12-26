import { expect, it } from 'vitest';
import { offsetSpline } from '../src/splineOffset';
import type { Spline } from '../src/splineSplit';
import type { P2 } from '../src/types';

const random = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** The curve by the test's own basis functions (Cox–de Boor), so that nothing of the product is in the truth. */
function bspline(poles: P2[], knots: number[], degree: number, weights: number[], u: number): P2 {
  const top = knots[knots.length - 1]!;
  u = Math.min(u, top); // the last place may round past it
  const n = (i: number, p: number): number => {
    if (p === 0) return (u >= knots[i]! && u < knots[i + 1]!) || (u === top && knots[i + 1] === top && knots[i]! < top) ? 1 : 0;
    const [a, b] = [knots[i + p]! - knots[i]!, knots[i + p + 1]! - knots[i + 1]!];
    return (a > 0 ? ((u - knots[i]!) / a) * n(i, p - 1) : 0) + (b > 0 ? ((knots[i + p + 1]! - u) / b) * n(i + 1, p - 1) : 0);
  };
  let [x, y, w] = [0, 0, 0];
  poles.forEach((q, i) => { const b = n(i, degree) * weights[i]!; x += b * q[0]; y += b * q[1]; w += b; });
  return [x / w, y / w];
}
const flat = (k: number[], m: number[]) => k.flatMap((x, i) => Array<number>(m[i]!).fill(x));
/** The source at 0..1, as it is drawn (uniform Catmull-Rom through points by its Hermite form). */
function at(g: Spline, t: number): P2 {
  const ps = g.points, n = ps.length;
  if (g.bezier) return bspline(ps, [...Array<number>(n).fill(0), ...Array<number>(n).fill(1)], n - 1, ps.map(() => 1), t);
  if (g.nurbs) return bspline(ps, flat(g.nurbs.knots, g.nurbs.mults), g.nurbs.degree, g.nurbs.weights ?? ps.map(() => 1), g.nurbs.knots[0]! + t * (g.nurbs.knots.at(-1)! - g.nurbs.knots[0]!));
  const spans = g.closed ? n : n - 1, s = Math.min(spans - 1, Math.floor(t * spans)), v = t * spans - s;
  const past = (a: P2, b: P2): P2 => [2 * a[0] - b[0], 2 * a[1] - b[1]]; // an open curve goes on straight past its ends (ADR 0244)
  const p = (i: number): P2 => (g.closed ? ps[((i % n) + n) % n]! : i < 0 ? past(ps[0]!, ps[1]!) : i >= n ? past(ps[n - 1]!, ps[n - 2]!) : ps[i]!);
  const [a, b, c, e] = [p(s - 1), p(s), p(s + 1), p(s + 2)];
  return [0, 1].map((k) => (2 * v ** 3 - 3 * v * v + 1) * b[k]! + (v ** 3 - 2 * v * v + v) * ((c[k]! - a[k]!) / 2) + (3 * v * v - 2 * v ** 3) * c[k]! + (v ** 3 - v * v) * ((e[k]! - b[k]!) / 2)) as P2;
}
/** How far a place is from the source: a fine scan, then golden section by the nearest stretches. */
function away(g: Spline, line: P2[], q: P2): number {
  const N = line.length - 1, ds = line.map((p) => dist(p, q)), low = ds.map((d, i) => [d, i] as const).sort((a, b) => a[0] - b[0]).slice(0, 3);
  return Math.min(...low.map(([, i]) => {
    let [lo, hi] = [Math.max(0, (i - 1) / N), Math.min(1, (i + 1) / N)];
    for (let k = 0; k < 60; k++) { const [x, y] = [lo + (hi - lo) * 0.381966, lo + (hi - lo) * 0.618034]; if (dist(at(g, x), q) < dist(at(g, y), q)) hi = y; else lo = x; }
    return dist(at(g, (lo + hi) / 2), q);
  }));
}
const curve = (points: P2[], form: Partial<Spline> = {}): Spline => ({ type: 'spline', points, closed: false, pointIds: points.map((_, i) => `p${i}`), construction: false, ...form });

function make(r: () => number, i: number): Spline {
  const n = 4 + Math.floor(r() * 4), kind = i % 5;
  if (kind === 4) return curve(Array.from({ length: n + 1 }, (_, k): P2 => { const a = (2 * Math.PI * k) / (n + 1), s = 25 + 10 * r(); return [s * Math.cos(a), s * Math.sin(a)]; }), { closed: true });
  const ps = Array.from({ length: kind === 0 ? 4 : n }, (_, k): P2 => [k * 14 + 5 * r(), 14 * r()]);
  if (kind === 0) return curve(ps, { bezier: true });
  if (kind === 1) return curve(ps);
  const knots = Array.from({ length: n - 2 }, (_, k) => k * 1.5 + 2);
  return curve(ps, { nurbs: { degree: 3, knots, mults: knots.map((_, k) => (k === 0 || k === knots.length - 1 ? 4 : 1)), ...(kind === 3 ? { weights: ps.map(() => 0.5 + 1.5 * r()) } : {}) } });
}

it('stays the distance away from every kind of spline, on its side, within the bound', () => {
  const r = random(315), done = [0, 0, 0, 0, 0], refused: Record<string, number> = {};
  let worst = 0;
  for (let i = 0; i < 150; i++) {
    const g = make(r, i), d = (r() < 0.5 ? -1 : 1) * (0.2 + 6 * r() ** 2), o = offsetSpline(g, d);
    if ('problem' in o) { refused[o.problem] = (refused[o.problem] ?? 0) + 1; continue; }
    done[i % 5]!++;
    const { knots, mults, degree } = o.nurbs, k = flat(knots, mults);
    expect(k.length).toBe(o.poles.length + degree + 1);
    const line = Array.from({ length: 401 }, (_, j) => at(g, j / 400));
    for (let j = 0; j <= 60; j++) {
      const q = bspline(o.poles, k, degree, o.poles.map(() => 1), knots[0]! + ((knots.at(-1)! - knots[0]!) * j) / 60);
      const off = away(g, line, q) - Math.abs(d);
      worst = Math.max(worst, Math.abs(off));
    }
    // the ends are square to the source's ends, on the left for a positive distance
    for (const [end, t0, t1] of [[o.poles[0]!, 0, 1e-6], [o.poles.at(-1)!, 1 - 1e-6, 1]] as const) {
      const [a, b] = [at(g, t0), at(g, t1)], h = dist(a, b), from = end === o.poles[0] ? a : b;
      expect(dist(end, [from[0] - (d * (b[1] - a[1])) / h, from[1] + (d * (b[0] - a[0])) / h])).toBeLessThan(1e-4);
    }
    if (g.closed) expect(o.poles.at(-1)).toEqual(o.poles[0]);
  }
  expect(worst).toBeLessThan(1e-7);
  expect(Math.min(...done)).toBeGreaterThan(8);
}, 60_000);

it('refuses a corner, a bend tighter than the distance and an offset across itself, right up to the limit', () => {
  // a parabola: its bend is tightest at the vertex, radius 5
  const bend = curve([[-10, 10], [0, -10], [10, 10]], { bezier: true });
  expect(offsetSpline(bend, 4.999)).toHaveProperty('poles');
  expect(offsetSpline(bend, 5)).toEqual({ problem: 'tight' });
  expect(offsetSpline(bend, 6)).toEqual({ problem: 'tight' });
  expect(offsetSpline(bend, -50)).toHaveProperty('poles'); // the outer side has no limit
  // a hairpin whose legs come within 8 of each other: 3 goes, 5 runs across itself although no bend is that tight
  const hairpin = curve([[0, 0], [40, 6], [70, 6], [90, 25], [70, 44], [40, 14], [0, 20]]);
  const inner = [2, 3, 5, 8].map((d) => { const o = offsetSpline(hairpin, d); return 'problem' in o ? o.problem : 'ok'; });
  expect(inner.slice(0, 2)).toEqual(['ok', 'ok']);
  expect(inner.slice(2)).toContain('crosses');
  // a source that crosses itself is offset as it is
  expect(offsetSpline(curve([[0, 0], [60, 40], [-20, 40], [40, 0]], { bezier: true }), -0.5)).toHaveProperty('poles');
  const corner = curve([[0, 0], [10, 0], [20, 5], [30, 20], [40, 0], [50, 0], [60, 5]], { nurbs: { degree: 3, knots: [0, 1, 2], mults: [4, 3, 4] } });
  expect(offsetSpline(corner, 0.5)).toEqual({ problem: 'corner' });
  for (const d of [NaN, Infinity]) expect(offsetSpline(bend, d)).toEqual({ problem: 'degenerate' });
  expect(offsetSpline(curve([[0, 0], [0, 0], [5, 5], [9, 0]], { bezier: true }), 1)).toEqual({ problem: 'degenerate' });
});

it('runs on without a jump in speed where the source does, and a straight one stays straight', () => {
  const o = offsetSpline(curve([[0, 0], [10, 0], [20, 0], [30, 0]], { bezier: true }), 2);
  if ('problem' in o) throw new Error(o.problem);
  expect(o.poles).toHaveLength(6);
  o.poles.forEach((p) => expect(p[1]).toBeCloseTo(2, 12));
  const w = offsetSpline(curve([[0, 0], [15, 12], [30, -4], [50, 9], [65, 0]]), 3);
  if ('problem' in w) throw new Error(w.problem);
  const k = flat(w.nurbs.knots, w.nurbs.mults), e = 1e-6;
  expect(Math.max(...w.nurbs.mults.slice(1, -1))).toBeLessThanOrEqual(4); // at least C1
  for (const u of w.nurbs.knots.slice(1, -1)) {
    const [a, b, c] = [u - e, u, u + e].map((x) => bspline(w.poles, k, 5, w.poles.map(() => 1), x)) as [P2, P2, P2];
    expect(dist([b[0] - a[0], b[1] - a[1]], [c[0] - b[0], c[1] - b[1]]) / dist(a, b)).toBeLessThan(1e-3);
  }
});
