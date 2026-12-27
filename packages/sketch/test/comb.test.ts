// Curvature combs (ADR 0320). The curvature they are held against is worked out here from the curve's own places (finite differences of `truth`), or by hand.
import { describe, expect, it } from 'vitest';
import { bends, combScale, combsOf, tightest, type Bent, type Comb } from '../src/comb';
import type { P2, SolvedGeometry } from '../src/types';
import { truth } from './spline-truth';

type Spline = Extract<SolvedGeometry, { type: 'spline' }>;
const spline = (points: P2[], more: Partial<Spline> = {}): Spline => ({ type: 'spline', points, pointIds: points.map((_, i) => `p${i}`), closed: false, construction: false, ...more }) as Spline;
const circle = (c: P2, r: number) => ({ type: 'circle', c, r, center: '', construction: false }) as Bent;
const arc = (c: P2, r: number, a0: number, a1: number) => ({ type: 'arc', c, r, a0, a1, center: '', start: '', end: '', construction: false }) as Bent;
const ellipse = (c: P2, a: number, b: number, angle: number) => ({ type: 'ellipse', c, majorRadius: a, minorRadius: b, angle, center: '', major: '', construction: false }) as unknown as Bent;
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const FREE = { scale: 10, limit: Infinity, teeth: 80 };
/** A tooth goes down and comes up again, so its tip stands on both sides of its foot. */
const teeth = (c: Comb) => c.lines.flatMap((l) => l.flatMap((foot, i) => (i > 0 && l[i - 1] === l[i + 1] ? [{ foot, tip: l[i - 1]! }] : [])));
const one = (g: Bent, o = FREE) => combsOf([g], o)[0]!;

/** The curvature at `t` and the normal to its left, from places on the curve: central differences, so never across a knot. */
function bendOf(g: Spline, t: number, h = 2e-4): { k: number; n: P2 } {
  const [a, b, c, d, e] = [-2, -1, 0, 1, 2].map((i) => truth(g, t + i * h)) as [P2, P2, P2, P2, P2];
  const first = [0, 1].map((x) => (a[x]! - 8 * b[x]! + 8 * d[x]! - e[x]!) / (12 * h)) as P2, second = [0, 1].map((x) => (-a[x]! + 16 * b[x]! - 30 * c[x]! + 16 * d[x]! - e[x]!) / (12 * h * h)) as P2, v = Math.hypot(...first);
  return { k: (first[0] * second[1] - first[1] * second[0]) / v ** 3, n: [-first[1] / v, first[0] / v] };
}
/** The parameter of the place nearest to `p`: from every low of a look along the whole curve, since one that crosses itself has more than one. */
function where(g: Spline, p: P2): number {
  const N = 2000, far = Array.from({ length: N + 1 }, (_, i) => dist(truth(g, i / N), p)), near = (u: number) => dist(truth(g, u), p);
  const lows = far.flatMap((d, i) => (d <= (far[i - 1] ?? Infinity) && d <= (far[i + 1] ?? Infinity) ? [{ d, u: i / N }] : [])).sort((a, b) => a.d - b.d).slice(0, 4);
  return lows.map(({ u }) => {
    for (let step = 1 / N; step > 1e-13; ) {
      const closer = [u - step, u + step].find((x) => x >= 0 && x <= 1 && near(x) < near(u));
      if (closer === undefined) step /= 2;
      else u = closer;
    }
    return u;
  }).reduce((a, b) => (near(b) < near(a) ? b : a));
}
const knots = (g: Spline): number[] => { if (g.nurbs) { const k = g.nurbs.knots, w = k.at(-1)! - k[0]!; return k.map((x) => (x - k[0]!) / w); } const n = g.bezier ? 1 : g.closed ? g.points.length : g.points.length - 1; return Array.from({ length: n + 1 }, (_, i) => i / n); };

describe('the comb of a curve', () => {
  it('of a circle and an arc: every tooth is scale / radius long and points away from the centre', () => {
    for (const [g, c, r] of [[circle([3, -2], 4), [3, -2], 4], [arc([3, -2], 4, 5.5, 1), [3, -2], 4]] as [Bent, P2, number][]) {
      const all = teeth(one(g));
      expect(all.length).toBeGreaterThan(75);
      for (const { foot, tip } of all) { expect(dist(foot, c)).toBeCloseTo(r, 9); expect(dist(tip, c)).toBeCloseTo(r + 10 / r, 9); expect(dist(foot, tip)).toBeCloseTo(10 / r, 9); }
      expect(tightest(g)!.radius).toBeCloseTo(r, 9);
    }
  });

  it('of an ellipse: the smallest radius is b²/a, at an end of the long axis', () => {
    const t = tightest(ellipse([1, 2], 10, 4, 0.6))!;
    expect(t.radius).toBeCloseTo(1.6, 8);
    expect(Math.min(...[0.6, 0.6 + Math.PI].map((a) => dist(t.p, [1 + 10 * Math.cos(a), 2 + 10 * Math.sin(a)])))).toBeLessThan(1e-4);
  });

  const KINDS: [string, () => Spline][] = [
    ['through points', () => spline([[0, 0], [8, 6], [16, 2], [24, 7], [32, 0]])],
    ['closed', () => spline([[0, 0], [12, -3], [15, 8], [4, 11]], { closed: true })],
    ['Bézier', () => spline([[0, 0], [5, 12], [15, -9], [20, 4]], { bezier: true })],
    ['weighted B-spline', () => spline([[0, 0], [4, 9], [11, 8], [14, -3], [22, 1], [26, 6]], { nurbs: { degree: 3, knots: [2, 3, 5, 6], mults: [4, 1, 1, 4], weights: [1, 2, 0.7, 1.4, 1, 1] } })],
  ];
  it.each(KINDS)('of a spline %s: each tooth stands square on the curve, as long as it is bent there', (_, make) => {
    const g = make(), all = teeth(one(g));
    let checked = 0;
    for (const { foot, tip } of all) {
      const u = where(g, foot);
      expect(dist(truth(g, u), foot)).toBeLessThan(1e-7);
      if (knots(g).some((k) => Math.abs(k - u) < 1e-3)) continue; // the differences may not cross a knot
      const { k, n } = bendOf(g, u);
      expect(dist(tip, [foot[0] - n[0] * k * 10, foot[1] - n[1] * k * 10])).toBeLessThan(1e-4 * (1 + Math.abs(k) * 10));
      checked++;
    }
    expect(checked).toBeGreaterThan(60);
    // the sharpest place, against a look along the whole curve
    let most = 0;
    for (let i = 1; i < 20000; i++) { const u = i / 20000; if (!knots(g).some((k) => Math.abs(k - u) < 9e-5)) most = Math.max(most, Math.abs(bendOf(g, u, 4e-5).k)); }
    const r = 1 / tightest(g)!.radius;
    expect(r).toBeGreaterThan(most * (1 - 1e-5));
    expect(r).toBeLessThan(most * 1.02);
  });

  it('stands its teeth equally far apart, between all the curves by their length', () => {
    const [a, b] = [arc([0, 0], 10, 0, 1), arc([50, 0], 10, 0, 3)], [x, y] = combsOf([a, b], FREE).map(teeth) as unknown as [{ foot: P2 }[], { foot: P2 }[]];
    expect(Math.abs(x.length - 21) + Math.abs(y.length - 61)).toBeLessThanOrEqual(1);
    const gaps = (l: { foot: P2 }[]) => l.slice(1).map((q, i) => dist(q.foot, l[i]!.foot)).filter((d) => d > 1e-9);
    for (const d of [...gaps(x), ...gaps(y)]) expect(d).toBeCloseTo(0.5, 2);
  });

  it('shows the jump of a curve through points: at a point, a tooth as long as each side is bent', () => {
    const P: P2[] = [[0, 0], [10, 8], [20, 0], [26, 9]], g = spline(P), feet = teeth(one(g)).filter((q) => dist(q.foot, P[1]!) < 1e-9);
    // by hand from the cubic either side is: C' = (P2 − P0)/2, C'' before = P0 … by its second differences
    const d: P2 = [(P[2]![0] - P[0]![0]) / 2, (P[2]![1] - P[0]![1]) / 2], ghost: P2 = [2 * P[0]![0] - P[1]![0], 2 * P[0]![1] - P[1]![1]];
    const second = (a: P2, b: P2, c: P2, e: P2, t: 0 | 1) => [0, 1].map((i) => 2 * a[i]! - 5 * b[i]! + 4 * c[i]! - e[i]! + (t ? 3 * (-a[i]! + 3 * b[i]! - 3 * c[i]! + e[i]!) : 0)) as P2;
    const k = (e: P2) => Math.abs(d[0] * e[1] - d[1] * e[0]) / Math.hypot(...d) ** 3;
    const want = [k(second(ghost, P[0]!, P[1]!, P[2]!, 1)), k(second(P[0]!, P[1]!, P[2]!, P[3]!, 0))].sort();
    expect(Math.abs(want[0]! - want[1]!)).toBeGreaterThan(1e-3);
    const got = [...new Set(feet.map((q) => Number((dist(q.foot, q.tip) / 10).toFixed(9))))].sort();
    expect(got).toHaveLength(2);
    got.forEach((x, i) => expect(x).toBeCloseTo(want[i]!, 8));
  });

  it('changes sides where the curve does, and is nothing on a straight one', () => {
    const s = spline([[0, 0], [7, 8], [13, -8], [20, 0]], { bezier: true }), all = teeth(one(s));
    expect(all.some((q) => q.tip[1] > q.foot[1] + 0.01) && all.some((q) => q.tip[1] < q.foot[1] - 0.01)).toBe(true);
    for (const flat of [spline([[0, 0], [3, 1], [9, 3], [12, 4]]), spline([[0, 0], [3, 1], [9, 3], [12, 4]], { bezier: true })]) {
      expect(tightest(flat)).toBeNull();
      expect(combScale([flat])).toBeNull();
      for (const { foot, tip } of teeth(one(flat))) expect(dist(foot, tip)).toBeLessThan(1e-9);
    }
    expect(bends({ type: 'line', a: [0, 0], b: [1, 0], p1: '', p2: '', construction: false })).toBe(false);
    expect(bends(undefined)).toBe(false);
  });

  it('at a cusp: a radius of nothing, no tooth past the limit, and the part cut short told apart', () => {
    const g = spline([[0, 0], [10, 10], [0, 10], [10, 0]], { bezier: true }), t = tightest(g)!; // turns back at its middle, [5, 7.5]
    expect(t.radius).toBeLessThan(1e-6);
    expect(dist(t.p, [5, 7.5])).toBeLessThan(1e-6);
    const c = one(g, { scale: 10, limit: 6, teeth: 200 }), all = teeth(c);
    expect(Math.max(...all.map((q) => dist(q.foot, q.tip)))).toBeLessThan(6 + 1e-9);
    expect(Math.max(...all.map((q) => dist(q.foot, q.tip)))).toBeGreaterThan(5);
    for (const q of c.cut.flat()) expect(Math.abs(dist(q, [5, 7.5]) - 6)).toBeLessThan(0.3);
    expect(c.cut.length).toBeGreaterThan(0);
    expect(c.cut.flat().every((q) => q.every(Number.isFinite))).toBe(true);
    // what is not cut short is as it is
    const w = combScale([g])!;
    expect(w.scale > 0 && Number.isFinite(w.scale) && w.limit > 0).toBe(true);
    expect(one(circle([0, 0], 5), { scale: 10, limit: 6, teeth: 40 }).cut).toEqual([]);
  });

  it('two poles in one place: infinitely bent there on a curve that bends, not bent on one that is straight', () => {
    const bent = tightest(spline([[0, 0], [0, 0], [5, 6], [10, 0]], { bezier: true }))!;
    expect(bent.radius).toBeLessThan(1e-6);
    expect(dist(bent.p, [0, 0])).toBeLessThan(1e-9);
    const straight = spline([[0, 0], [0, 0], [3, 1], [9, 3]], { bezier: true });
    expect(tightest(straight)).toBeNull();
    expect(one(straight).lines.flat(2).every(Number.isFinite)).toBe(true);
  });

  it('follows its scale, limit and number of teeth when they change', () => {
    const g = circle([0, 0], 5), far = (o: typeof FREE) => Math.max(...teeth(one(g, o)).map((q) => dist(q.tip, [0, 0])));
    expect(far(FREE)).toBeCloseTo(7, 9);
    expect(far({ ...FREE, scale: 20 })).toBeCloseTo(9, 9);
    expect(far({ ...FREE, limit: 1 })).toBeCloseTo(6, 9);
    expect(teeth(one(g, { ...FREE, teeth: 160 })).length).toBeGreaterThan(155);
  });

  it('takes a scale by which most of the curve has teeth up to a fifth of its size', () => {
    const g = circle([0, 0], 7), { scale } = combScale([g])!;
    expect(scale / 7).toBeCloseTo(0.2 * Math.hypot(14, 14), 5);
    const both = combScale([g, circle([0, 0], 70)])!;
    for (const c of combsOf([g, circle([0, 0], 70)], { ...both, teeth: 50 })) expect(c.cut).toEqual([]);
  });

  it('200 random curves, huge and tiny: only numbers, every foot on the curve', () => {
    let seed = 7;
    const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    let teethSeen = 0;
    for (let i = 0; i < 200; i++) {
      const size = 10 ** (rnd() * 8 - 3), n = 4 + Math.floor(rnd() * 5), P = Array.from({ length: n }, (): P2 => [rnd() * size, rnd() * size]);
      if (i % 9 === 0) P[1] = P[0]!; // two poles in one place: no direction there
      const g = i % 3 === 0 ? spline(P.slice(0, 4), { bezier: true }) : spline(P, { closed: i % 3 === 1 }), fit = combScale([g])!;
      const c = one(g, { ...fit, teeth: 60 }), all = teeth(c), t = tightest(g)!;
      teethSeen += all.length;
      expect([...c.lines, ...c.cut].flat(2).every(Number.isFinite) && t.radius >= 0 && Number.isFinite(t.radius), `${i}`).toBe(true);
      for (const { foot, tip } of all) expect(dist(foot, tip), `${i}`).toBeLessThan(fit.limit * (1 + 1e-9));
      for (const { foot } of all.slice(0, 5)) expect(dist(truth(g, where(g, foot)), foot), `${i}`).toBeLessThan(1e-6 * size);
    }
    expect(teethSeen).toBeGreaterThan(200 * 40);
  }, 60_000);
});
