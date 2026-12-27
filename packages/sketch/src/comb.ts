import { spanned, type Drawn, type Span } from './cells';
import { goldenMin } from './interact';
import type { P2, SolvedGeometry } from './types';

/**
 * Curvature combs (ADR 0320): a tooth square off the curve, as long as the curve is bent there, away from the centre it bends round. Worked out from the curve
 * itself (each stretch as the rational Bézier it is), never from the line it is drawn with; a join of two stretches has the curvature of either side, so a jump
 * shows as one.
 */
export type Bent = Exclude<Drawn, { type: 'line' }>;
/** What can have a comb: anything but a line, which is bent nowhere. */
export const bends = (g: SolvedGeometry | undefined): g is Bent => g !== undefined && (g.type === 'arc' || g.type === 'circle' || g.type === 'ellipse' || (g.type === 'spline' && g.points.length > 1));

/** A place on a curve: the way to its left, and how much it is bent (1/mm, positive when it turns left); null where it has no direction. */
export interface Bend { p: P2; n: P2; k: number | null }
export interface Comb {
  /** The teeth and the line over their tips, as few lines as there are unbroken stretches. */
  lines: P2[][];
  /** The parts of the line over the tips that are drawn shorter than they are. */
  cut: P2[][];
}
export interface CombOptions {
  /** The length of a tooth for a curvature of 1/mm (mm²): the same for every curve, or they could not be compared. */
  scale: number;
  /** No tooth is drawn longer than this (mm). */
  limit: number;
  /** How many teeth all the curves have between them. */
  teeth: number;
}

function polynomial(h: readonly number[][], t: number): number[] {
  const X = h.map((q) => [...q]);
  for (let n = X.length - 1; n > 0; n--) for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) X[i]![c] = X[i]![c]! * (1 - t) + X[i + 1]![c]! * t;
  return X[0] ?? [0, 0, 0];
}
const slope = (h: readonly number[][]): number[][] => h.slice(1).map((q, i) => q.map((x, c) => (x - h[i]![c]!) * (h.length - 1)));
const SLOPES = new WeakMap<Span, [number[][], number[][], number]>();

/** A stretch at `t` from 0 to 1, by its first two derivatives. */
function bendAt(s: Span, t: number): Bend {
  let of = SLOPES.get(s);
  if (!of) {
    const d = slope(s.h);
    SLOPES.set(s, (of = [d, slope(d), Math.max(s.box[2] - s.box[0], s.box[3] - s.box[1])]));
  }
  const [[x, y, w], [x1, y1, w1], [x2, y2, w2]] = [polynomial(s.h, t), polynomial(of[0], t), polynomial(of[1], t)] as [number[], number[], number[]] as [[number, number, number], [number, number, number], [number, number, number]];
  const p: P2 = [x / w, y / w], d: P2 = [(x1 - w1 * p[0]) / w, (y1 - w1 * p[1]) / w], v = Math.hypot(...d);
  if (!(v > 1e-9 * of[2])) return { p, n: [0, 0], k: null };
  const e: P2 = [(x2 - 2 * w1 * d[0] - w2 * p[0]) / w, (y2 - 2 * w1 * d[1] - w2 * p[1]) / w];
  return { p, n: [-d[1] / v, d[0] / v], k: (d[0] * e[1] - d[1] * e[0]) / v ** 3 };
}

const STEPS = 16;
interface Walk { spans: Span[]; /** the length up to each step of each stretch */ run: number[][]; length: number; size: number }
const WALKS = new WeakMap<Bent, Walk>();
/** The curve's stretches with how far along it each of their steps is. A solve makes new curves and none is changed after. */
function walk(g: Bent): Walk {
  let w = WALKS.get(g);
  if (w) return w;
  const spans = spanned(g)?.spans ?? [];
  let length = 0;
  const run = spans.map((s) => {
    let before = bendAt(s, 0).p;
    return [length, ...Array.from({ length: STEPS }, (_, i) => { const p = bendAt(s, (i + 1) / STEPS).p; length += Math.hypot(p[0] - before[0], p[1] - before[1]); before = p; return length; })];
  });
  const box = spans.reduce((b, s) => [Math.min(b[0]!, s.box[0]), Math.min(b[1]!, s.box[1]), Math.max(b[2]!, s.box[2]), Math.max(b[3]!, s.box[3])], [Infinity, Infinity, -Infinity, -Infinity]);
  WALKS.set(g, (w = { spans, run, length, size: spans.length ? Math.hypot(box[2]! - box[0]!, box[3]! - box[1]!) : 0 }));
  return w;
}

/** Where a curve is bent most, and its radius there; null when it is bent nowhere (a spline whose points stand in a line). A radius of 0 is a point where it turns back. */
export interface Tightest { p: P2; n: P2; radius: number; left: boolean }
const TIGHTEST = new WeakMap<Bent, Tightest | null>();
export function tightest(g: Bent): Tightest | null {
  let r = TIGHTEST.get(g);
  if (r !== undefined) return r;
  const w = walk(g), at = (s: Span, t: number) => Math.abs(bendAt(s, t).k ?? Infinity);
  // a place without a direction is where the curve turns back, or two poles in one place; on a stretch that is bent nowhere else it is not bent there either
  const steps = w.spans.flatMap((s) => {
    const ks = Array.from({ length: STEPS + 1 }, (_, i) => at(s, i / STEPS)), bent = ks.some((k) => k !== Infinity && k * w.size > 1e-7);
    return bent ? ks.map((k, i) => ({ s, i, k })) : [];
  }).sort((a, b) => b.k - a.k);
  let best: { b: Bend; k: number } | null = null;
  for (const { s, i, k } of steps.slice(0, 8)) {
    const t = k === Infinity ? i / STEPS : goldenMin((x) => -at(s, x), Math.max(0, i - 1) / STEPS, Math.min(STEPS, i + 1) / STEPS, 1e-10);
    for (const x of [t, i / STEPS]) { const b = bendAt(s, x), v = Math.abs(b.k ?? Infinity); if (!best || v > best.k) best = { b, k: v }; }
  }
  r = best && best.k * w.size > 1e-7 ? { p: best.b.p, n: best.b.n, radius: 1 / best.k, left: (best.b.k ?? 0) > 0 } : null;
  TIGHTEST.set(g, r);
  return r;
}

/** A scale at which the combs of these curves are easy to read: all but the sharpest twentieth of their length has teeth up to a fifth of their size. */
export function combScale(curves: readonly Bent[]): Pick<CombOptions, 'scale' | 'limit'> | null {
  const walks = curves.map(walk), size = Math.max(0, ...walks.map((w) => w.size));
  const parts = walks.flatMap((w) => w.spans.flatMap((s, j) => Array.from({ length: STEPS }, (_, i) => ({ k: Math.abs(bendAt(s, (i + 0.5) / STEPS).k ?? Infinity), l: w.run[j]![i + 1]! - w.run[j]![i]! })))).sort((a, b) => a.k - b.k);
  const most = 0.95 * parts.reduce((sum, q) => sum + q.l, 0);
  let [sum, k] = [0, 0];
  for (const q of parts) { if (q.k !== Infinity) k = q.k; sum += q.l; if (sum >= most) break; }
  return k * size > 1e-7 ? { scale: (0.2 * size) / k, limit: 2 * size } : null;
}

const COMBS = new WeakMap<Bent, { key: string; comb: Comb }>();
/** The combs of some curves, all to one scale and with their teeth equally far apart. */
export function combsOf(curves: readonly Bent[], o: CombOptions): Comb[] {
  const total = curves.reduce((sum, g) => sum + walk(g).length, 0);
  return curves.map((g) => {
    const w = walk(g), teeth = Math.max(8, Math.round((o.teeth * w.length) / total) || 0), key = `${o.scale}|${o.limit}|${teeth}`;
    const kept = COMBS.get(g);
    if (kept?.key === key) return kept.comb;
    const comb = draw(w, o, teeth);
    COMBS.set(g, { key, comb });
    return comb;
  });
}

/** Points of the line over the tips between two teeth. */
const BETWEEN = 4;
function draw(w: Walk, o: CombOptions, teeth: number): Comb {
  const out: Comb = { lines: [], cut: [] }, step = w.length / (teeth * BETWEEN);
  let line: P2[] = [], cut: P2[] = [], next = 0, last: number | null = null;
  const end = () => { if (line.length > 1) out.lines.push(line); if (cut.length > 1) out.cut.push(cut); line = []; cut = []; last = null; };
  const put = (b: Bend, tooth: boolean) => {
    if (b.k === null || !Number.isFinite(b.k)) return end();
    const full = -b.k * o.scale, h = Math.max(-o.limit, Math.min(o.limit, full)), tip: P2 = [b.p[0] + b.n[0] * h, b.p[1] + b.n[1] * h];
    if (h !== full) cut.push(tip);
    else { if (cut.length > 1) out.cut.push(cut); cut = []; }
    line.push(tip);
    if (tooth) line.push(b.p, tip); // down the tooth and up again: the whole comb is one line
    last = h;
  };
  w.spans.forEach((s, j) => {
    const run = w.run[j]!, first = bendAt(s, 0), h = first.k === null ? null : Math.max(-o.limit, Math.min(o.limit, -first.k * o.scale));
    // where the curvature jumps, a tooth on either side
    const jump: boolean = last === null || h === null || Math.abs(h - last) > 0.01 * Math.max(Math.abs(h), Math.abs(last));
    if (jump && last !== null && line.length) { const tip = line[line.length - 1]!, foot = first.p; line.push(foot, tip); }
    put(first, jump);
    for (let i = 0; i < STEPS; i++) {
      for (; next * step < run[i + 1]! && next < teeth * BETWEEN; next++) {
        if (next === 0) continue; // the start has its tooth
        const at = next * step;
        put(bendAt(s, (i + (at - run[i]!) / (run[i + 1]! - run[i]!)) / STEPS), next % BETWEEN === 0);
      }
    }
    put(bendAt(s, 1), j === w.spans.length - 1);
  });
  end();
  return out;
}
