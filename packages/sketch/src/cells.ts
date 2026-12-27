import type { Id, SketchCell, SketchFeature } from '@3db/model';
import { splineSamples } from './interact';
import { curveOf, cut, type Curve, type Pole } from './splineSplit';
import { contourChoices, findProfiles, outlineContains, pickContourSelection, regionOutline, sameContour, selectContours, TOL, type ContourChoice, type RegionOutline } from './profiles';
import type { Loop2, P2, Region2, Segment2, SolvedGeometry } from './types';

/**
 * The cells of a sketch (ADR 0316): what its curves cut the plane into where they cross, branch or run past each other. Every curve is taken as the rational
 * B-spline it is, so one way of crossing does for all of them and a cut is exact. Loose ends bound nothing and are left out.
 */
export interface Cell {
  key: SketchCell;
  area: number;
  /** Its outer edge and then those of its holes, as polygons. */
  lines: P2[][];
}
/** Why some cells make no region: the outline comes back to a point it has been through. */
export type CellProblem = 'pinch';

export type Drawn = Exclude<SolvedGeometry, { type: 'point' | 'text' }>;
export interface Source { id: Id; g: Drawn; curve: Curve; closed: boolean }
/** A stretch of one curve that turns little enough to be crossed by another such stretch in a way that can be sampled. */
export interface Span { source: number; index: number; u0: number; u1: number; h: Pole['h'][]; box: [number, number, number, number] }
interface Piece { source: number; u0: number; u1: number; from: number; to: number; line: P2[]; area: number }
interface Half { piece: number; forward: boolean; loop: number }

const TURN = 0.5;
const apart = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// ---------------------------------------------------------------- curves

function conic(c: P2, rx: number, ry: number, angle: number, a0: number, sweep: number): Curve {
  const n = Math.max(1, Math.ceil(sweep / (Math.PI / 2) - 1e-9)), step = sweep / n, w = Math.cos(step / 2), [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  const at = (a: number, r: number, weight: number): Pole => {
    const [x, y] = [rx * r * Math.cos(a), ry * r * Math.sin(a)];
    return { h: [(c[0] + x * cos - y * sin) * weight, (c[1] + x * sin + y * cos) * weight, weight] };
  };
  const poles = [at(a0, 1, 1)], knots = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    poles.push(at(a0 + step * (i + 0.5), 1 / w, w), at(a0 + step * (i + 1), 1, 1));
    knots.push(i + 1, i + 1);
  }
  return { degree: 2, poles, knots: [...knots, n] };
}

function sourceOf(id: Id, g: Drawn): Source | null {
  const TAU = 2 * Math.PI;
  switch (g.type) {
    case 'line':
      return apart(g.a, g.b) < TOL ? null : { id, g, closed: false, curve: { degree: 1, poles: [{ h: [...g.a, 1] }, { h: [...g.b, 1] }], knots: [0, 0, 1, 1] } };
    case 'arc': {
      const sweep = (((g.a1 - g.a0) % TAU) + TAU) % TAU;
      return { id, g, closed: false, curve: conic(g.c, g.r, g.r, 0, g.a0, sweep || TAU) };
    }
    case 'circle':
      return { id, g, closed: true, curve: conic(g.c, g.r, g.r, 0, 0, TAU) };
    case 'ellipse':
      return { id, g, closed: true, curve: conic(g.c, g.majorRadius, g.minorRadius, g.angle, 0, TAU) };
    case 'spline': {
      if (g.points.length < 2) return null;
      let curve = curveOf(g);
      if (g.closed && !g.nurbs) curve = cut(curve, g.points.length)[0]; // it comes with one span more than once round
      return { id, g, closed: g.closed, curve };
    }
  }
}

/** A point of a B-spline and the way it runs there, on the span that holds `u` (`below`: the one before it, at a knot). */
function evalAt(c: Curve, u: number, below = false): { p: P2; d: P2 } {
  const { degree: p, knots, poles } = c;
  let k = p;
  while (k < poles.length - 1 && (below ? knots[k + 1]! < u : knots[k + 1]! <= u)) k++;
  return deBoor(poles.slice(k - p, k + 1).map((q) => q.h), u, (i) => knots[k - p + i]!);
}

const WORK = [new Float64Array(32), new Float64Array(32), new Float64Array(32)]; // degrees stay far below
function deBoor(h: Pole['h'][], u: number, knot: (i: number) => number): { p: P2; d: P2 } {
  const n = h.length - 1, X = WORK[0]!, Y = WORK[1]!, W = WORK[2]!;
  for (let j = 0; j <= n; j++) { const q = h[j]!; X[j] = q[0]; Y[j] = q[1]; W[j] = q[2]; }
  let [dx, dy, dw] = [0, 0, 0];
  for (let r = 1; r <= n; r++) {
    if (r === n) { dx = X[1]! - X[0]!; dy = Y[1]! - Y[0]!; dw = W[1]! - W[0]!; } // the last two points of the scheme give the way
    for (let j = 0; j <= n - r; j++) {
      const lo = knot(j + r), hi = knot(j + n + 1), a = hi > lo ? (u - lo) / (hi - lo) : 0;
      X[j] = X[j]! * (1 - a) + X[j + 1]! * a;
      Y[j] = Y[j]! * (1 - a) + Y[j + 1]! * a;
      W[j] = W[j]! * (1 - a) + W[j + 1]! * a;
    }
  }
  const w = W[0]!, x = X[0]! / w, y = Y[0]! / w, s = n / (knot(n + 1) - knot(n) || 1) / w;
  return { p: [x, y], d: [(dx - x * dw) * s, (dy - y * dw) * s] };
}

const bezierAt = (h: Pole['h'][], t: number) => deBoor(h, t, (i) => (i < h.length ? 0 : 1));

function spansOf(s: Source, source: number): Span[] {
  const out: Span[] = [], { degree: p, knots } = s.curve, breaks = [...new Set(knots)];
  let rest = s.curve;
  const add = (h: Pole['h'][], u0: number, u1: number, depth: number) => {
    const q = h.map((x): P2 => [x[0] / x[2], x[1] / x[2]]);
    let first: P2 | null = null, turn = 0;
    for (let i = 1; i < q.length; i++) {
      const d: P2 = [q[i]![0] - q[i - 1]![0], q[i]![1] - q[i - 1]![1]];
      if (Math.hypot(...d) < 1e-12) continue;
      if (!first) first = d;
      else turn = Math.max(turn, Math.abs(Math.atan2(first[0] * d[1] - first[1] * d[0], first[0] * d[0] + first[1] * d[1])));
    }
    if (turn > TURN / 2 && depth < 14) {
      const left = [h[0]!], right = [h.at(-1)!];
      let row = h;
      while (row.length > 1) {
        row = row.slice(1).map((y, i): Pole['h'] => { const x = row[i]!; return [(x[0] + y[0]) / 2, (x[1] + y[1]) / 2, (x[2] + y[2]) / 2]; });
        left.push(row[0]!);
        right.unshift(row.at(-1)!);
      }
      const m = (u0 + u1) / 2;
      add(left, u0, m, depth + 1);
      add(right, m, u1, depth + 1);
      return;
    }
    const [xs, ys] = [q.map((a) => a[0]), q.map((a) => a[1])];
    out.push({ source, index: out.length, u0, u1, h, box: [Math.min(...xs) - TOL, Math.min(...ys) - TOL, Math.max(...xs) + TOL, Math.max(...ys) + TOL] });
  };
  for (let i = 1; i < breaks.length; i++) {
    const last = i === breaks.length - 1, [here, after] = last ? [rest, rest] : cut(rest, breaks[i]!);
    add(here.poles.slice(-p - 1).map((x) => x.h), breaks[i - 1]!, breaks[i]!, 0);
    rest = after;
  }
  return out;
}

// ---------------------------------------------------------------- where they meet

/** The place of `b` nearest to a point, its parameter let run a little past the ends. */
function onto(b: Span, p: P2): { t: number; h: number } {
  const [s, e] = [bezierAt(b.h, 0).p, bezierAt(b.h, 1).p], chord: P2 = [e[0] - s[0], e[1] - s[1]], l2 = chord[0] ** 2 + chord[1] ** 2 || 1;
  let t = Math.min(1.2, Math.max(-0.2, ((p[0] - s[0]) * chord[0] + (p[1] - s[1]) * chord[1]) / l2));
  for (let i = 0; i < 12; i++) {
    const q = bezierAt(b.h, t), dd = q.d[0] ** 2 + q.d[1] ** 2 || 1;
    const step = ((p[0] - q.p[0]) * q.d[0] + (p[1] - q.p[1]) * q.d[1]) / dd;
    t = Math.min(1.5, Math.max(-0.5, t + step));
    if (Math.abs(step) < 1e-15) break;
  }
  const q = bezierAt(b.h, t), l = Math.hypot(...q.d) || 1;
  return { t, h: (q.d[0] * (p[1] - q.p[1]) - q.d[1] * (p[0] - q.p[0])) / l };
}

/** The length of the lines from pole to pole. */
const legs = (s: Span): number => s.h.slice(1).reduce((sum, q, i) => { const p = s.h[i]!; return sum + Math.hypot(q[0] / q[2] - p[0] / p[2], q[1] / q[2] - p[1] / p[2]); }, 0);

/** Where two stretches cross or touch, as their own parameters 0 to 1; `overlap` when they run on each other. */
function meet(a: Span, b: Span): { hits: [number, number][]; overlap: boolean } {
  // walked along the shorter: seen from far off a short stretch the foot on it is nowhere, and a crossing between two such steps was missed
  if (legs(b) < legs(a)) { const r = meet(b, a); return { hits: r.hits.map(([s, t]) => [t, s]), overlap: r.overlap }; }
  if (a.h.length === 2 && b.h.length === 2) {
    const [p, q, r, s] = [a.h[0]!, a.h[1]!, b.h[0]!, b.h[1]!], d: P2 = [q[0] - p[0], q[1] - p[1]], e: P2 = [s[0] - r[0], s[1] - r[1]], den = d[0] * e[1] - d[1] * e[0];
    if (Math.abs(den) > 1e-3 * Math.hypot(...d) * Math.hypot(...e)) {
      const [x, y] = [((r[0] - p[0]) * e[1] - (r[1] - p[1]) * e[0]) / den, ((r[0] - p[0]) * d[1] - (r[1] - p[1]) * d[0]) / den], [i, j] = [TOL / Math.hypot(...d), TOL / Math.hypot(...e)];
      return { hits: x > -i && x < 1 + i && y > -j && y < 1 + j ? [[Math.min(1, Math.max(0, x)), Math.min(1, Math.max(0, y))]] : [], overlap: false };
    }
  }
  const N = 16, f = (t: number) => onto(b, bezierAt(a.h, t).p);
  const at = Array.from({ length: N + 1 }, (_, i) => ({ s: i / N, ...f(i / N) })), hits: [number, number][] = [];
  // a foot that was not found is no foot: the distance along the normal says nothing when the foot lies elsewhere
  const beside = (q: { s: number; t: number }) => q.t > -1e-9 && q.t < 1 + 1e-9 && apart(bezierAt(b.h, q.t).p, bezierAt(a.h, q.s).p) < TOL;
  let run = 0, longest = 0;
  for (const q of at) { run = beside(q) ? run + 1 : 0; longest = Math.max(longest, run); }
  if (longest > 3) return { hits, overlap: true };
  const take = (s: number) => {
    const p = bezierAt(a.h, s).p, t = Math.min(1, Math.max(0, onto(b, p).t));
    if (apart(bezierAt(b.h, t).p, p) < TOL) hits.push([s, t]);
  };
  const root = (lo: number, hi: number, below: number) => {
    let [x, y] = [lo, hi];
    for (let i = 0; i < 60 && y - x > 1e-16; i++) { const m = (x + y) / 2; if (f(m).h * below > 0) x = m; else y = m; }
    take((x + y) / 2);
  };
  for (let i = 0; i <= N; i++) {
    const q = at[i]!, next = at[i + 1];
    if (q.h === 0) { take(q.s); continue; }
    if (next && q.h * next.h < 0) root(q.s, next.s, Math.sign(q.h));
    const prev = at[i - 1];
    // nearest to the other without having crossed it: it may touch, or cross and come back, between two samples
    if ((prev && (prev.h * q.h <= 0 || Math.abs(prev.h) < Math.abs(q.h))) || (next && (next.h * q.h <= 0 || Math.abs(next.h) < Math.abs(q.h)))) continue;
    const sign = Math.sign(q.h), [lo, hi] = [prev?.s ?? q.s, next?.s ?? q.s];
    let [x, y] = [lo, hi];
    for (let k = 0; k < 80 && y - x > 1e-13; k++) { const [m1, m2] = [x + (y - x) * 0.382, x + (y - x) * 0.618]; if (f(m1).h * sign < f(m2).h * sign) y = m2; else x = m1; }
    const m = (x + y) / 2, h = f(m).h * sign;
    if (h < -TOL) { root(lo, m, sign); root(m, hi, -sign); } else if (h < TOL) take(m);
  }
  return { hits, overlap: false };
}

/** Where two curves cross: the parameter on the first (as `curveOf` counts), and the place. */
export interface Crossing { u: number; at: P2 }

// a solve makes new curves and none is changed after: under a moving cursor the same ones are asked for again and again
const CROSSINGS = new WeakMap<SolvedGeometry, WeakMap<SolvedGeometry, Crossing[]>>();
const SPANS = new WeakMap<SolvedGeometry, { s: Source; spans: Span[] } | null>();
/** A curve as the stretches it is taken in, each a rational Bézier. */
export function spanned(g: Drawn): { s: Source; spans: Span[] } | null {
  let r = SPANS.get(g);
  if (r === undefined) {
    const s = sourceOf('', g);
    SPANS.set(g, (r = s && { s, spans: spansOf(s, 0) }));
  }
  return r;
}

/** On which side of a curve a place is and how far, by the stretch of it that is nearest; null when none has it beside it. */
function sideOf(spans: Span[], p: P2): number | null {
  let best: number | null = null;
  for (const b of spans) {
    const q = onto(b, p);
    if (q.t < -1e-9 || q.t > 1 + 1e-9 || Math.abs(apart(bezierAt(b.h, q.t).p, p) - Math.abs(q.h)) > TOL) continue;
    if (best === null || Math.abs(q.h) < Math.abs(best)) best = q.h;
  }
  return best;
}

/**
 * The places where `a` passes from one side of `b` to the other, in order along `a`; an end of `b` that stands on `a` is one too. A touch is none, nor is a
 * stretch where they run on each other. Curves are taken as far as they are drawn.
 */
export function crossingsOf(a: Drawn, b: Drawn): Crossing[] {
  let of = CROSSINGS.get(a);
  if (!of) CROSSINGS.set(a, (of = new WeakMap()));
  let r = of.get(b);
  if (!r) of.set(b, (r = crossed(a, b)));
  return r;
}

function crossed(a: Drawn, b: Drawn): Crossing[] {
  const [x, y] = [spanned(a), spanned(b)];
  if (!x || !y) return [];
  const [k0, k1] = [x.s.curve.knots[0]!, x.s.curve.knots.at(-1)!], whole = k1 - k0;
  const at = (u: number, below = false) => evalAt(x.s.curve, u, below);
  const walk = (u: number, way: 1 | -1): number => {
    for (let w = 1e-6 * whole; w < 0.05 * whole; w *= 2) {
      let v = u + way * w;
      if (v < k0 || v > k1) { if (!x.s.closed) return 0; v += v < k0 ? whole : -whole; }
      const h = sideOf(y.spans, at(v).p);
      if (h === null) return 0;
      if (Math.abs(h) > 1e-8) return Math.sign(h);
    }
    return 0;
  };
  const found: Crossing[] = [];
  for (const p of x.spans) for (const q of y.spans) {
    if (p.box[0] > q.box[2] || q.box[0] > p.box[2] || p.box[1] > q.box[3] || q.box[1] > p.box[3]) continue;
    for (const [s, t] of meet(p, q).hits) {
      const u = p.u0 + s * (p.u1 - p.u0), v = q.u0 + t * (q.u1 - q.u0), db = evalAt(y.s.curve, v).d;
      const turn = (d: P2) => (d[0] * db[1] - d[1] * db[0]) / (Math.hypot(...d) * Math.hypot(...db) || Infinity);
      const [before, after] = [turn(at(u, true).d), turn(at(u).d)];
      if (Math.min(Math.abs(before), Math.abs(after)) > 1e-3 ? before * after < 0 : walk(u, 1) * walk(u, -1) >= 0) continue;
      found.push({ u, at: at(u).p });
    }
  }
  found.sort((m, n) => m.u - n.u);
  const same = (m: Crossing, n: Crossing, mid: number) => apart(m.at, n.at) < 2 * TOL && apart(at(mid > k1 ? mid - whole : mid).p, m.at) < 2 * TOL;
  const out = found.filter((c, i) => i === 0 || !same(found[i - 1]!, c, (found[i - 1]!.u + c.u) / 2));
  if (x.s.closed && out.length > 1 && same(out.at(-1)!, out[0]!, (out.at(-1)!.u + out[0]!.u + whole) / 2)) out.pop();
  return out;
}

/** Points nearer than the sketch tells apart are one place. */
class Places {
  readonly at: P2[] = [];
  private grid = new Map<string, number[]>();
  of(p: P2): number {
    const [x, y] = [Math.round(p[0] / (4 * TOL)), Math.round(p[1] / (4 * TOL))];
    for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const k of this.grid.get(`${x + i},${y + j}`) ?? []) if (apart(this.at[k]!, p) < 2 * TOL) return k;
    const n = this.at.push(p) - 1;
    this.grid.set(`${x},${y}`, [...(this.grid.get(`${x},${y}`) ?? []), n]);
    return n;
  }
}

/** The polyline of a curve between two parameters, its ends on their places. */
function lineOf(s: Source, u0: number, u1: number): P2[] {
  const [k0, k1] = [s.curve.knots[0]!, s.curve.knots.at(-1)!], whole = k1 - k0, out: P2[] = [];
  const breaks = [...new Set(s.curve.knots)], stops = [u0, ...[...breaks, ...breaks.slice(1).map((k) => k + whole)].filter((k) => k > u0 && k < u1), u1];
  const steps = s.g.type === 'line' ? 1 : s.g.type === 'spline' ? (s.g.offsetOf === undefined ? 24 : 6) : 48;
  for (let i = 1; i < stops.length; i++) for (let j = i === 1 ? 0 : 1; j <= steps; j++) {
    const u = stops[i - 1]! + ((stops[i]! - stops[i - 1]!) * j) / steps;
    out.push(evalAt(s.curve, u > k1 ? u - whole : u).p);
  }
  return out;
}

const GAUSS = [[0.1834346424956498, 0.362683783378362], [0.525532409916329, 0.3137066458778873], [0.7966664774136267, 0.2223810344533745], [0.9602898564975363, 0.1012285362903763]] as const;
/** What a stretch of a curve adds to the area on its left: half of x dy - y dx along it. */
function swept(s: Source, u0: number, u1: number): number {
  const [k0, k1] = [s.curve.knots[0]!, s.curve.knots.at(-1)!], whole = k1 - k0, breaks = [...new Set(s.curve.knots)];
  const stops = [u0, ...[...breaks, ...breaks.slice(1).map((k) => k + whole)].filter((k) => k > u0 && k < u1), u1];
  let sum = 0;
  for (let i = 1; i < stops.length; i++) for (let j = 0; j < 2; j++) {
    const half = (stops[i]! - stops[i - 1]!) / 4, mid = stops[i - 1]! + half * (2 * j + 1);
    for (const [x, w] of GAUSS) for (const u of [mid - half * x, mid + half * x]) { const { p, d } = evalAt(s.curve, u > k1 ? u - whole : u); sum += (w * half * (p[0] * d[1] - p[1] * d[0])) / 2; }
  }
  return sum;
}

const areaOf = (ps: P2[]) => ps.reduce((a, p, i) => { const q = ps[(i + 1) % ps.length]!; return a + (p[0] * q[1] - q[0] * p[1]) / 2; }, 0);
function inside(ps: P2[], p: P2): boolean {
  let yes = false;
  for (let i = 0, j = ps.length - 1; i < ps.length; j = i++) {
    const [a, b] = [ps[i]!, ps[j]!];
    if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) yes = !yes;
  }
  return yes;
}

/** The curves of a sketch cut where they meet, and the faces between them. */
export class Arrangement {
  readonly cells: Cell[] = [];
  /** Whether some curve is cut, branches or ends loose: without it the contours of `findProfiles` say all there is. */
  readonly crossed: boolean;
  private sources: Source[] = [];
  private pieces: Piece[] = [];
  private places = new Places();
  /** The curves that bound something through each place, and the cuts along each curve in order. */
  private through = new Map<number, Set<number>>();
  private stops: { u: number; place: number }[][] = [];
  private halves: Half[] = [];
  /** Of each cell its loops, the outer one first; of each half-edge the cell on its left. */
  private loops: number[][] = [];
  private cellOf = new Map<number, number>();
  private faces: number[][] = [];

  constructor(sketch: { entities: readonly { id: Id }[] }, geometry: ReadonlyMap<Id, SolvedGeometry>) {
    for (const e of sketch.entities) {
      const g = geometry.get(e.id);
      if (!g || g.type === 'point' || g.type === 'text' || g.construction) continue;
      const s = sourceOf(e.id, g);
      if (s) this.sources.push(s);
    }
    const crossings = this.cutAll();
    const before = this.pieces.length, live = this.prune();
    this.walk(live);
    const degree = new Map<number, number>();
    for (const i of live) for (const n of [this.pieces[i]!.from, this.pieces[i]!.to]) degree.set(n, (degree.get(n) ?? 0) + 1);
    this.crossed = crossings || live.length < before || [...degree.values()].some((n) => n > 2);
  }

  private cutAll(): boolean {
    const spans = this.sources.map((s, i) => spansOf(s, i)), cuts = this.sources.map((): { u: number; place: number }[] => []);
    const ends = this.sources.map((s): [number, number] => [s.curve.knots[0]!, s.curve.knots.at(-1)!]);
    this.sources.forEach((s, i) => { if (!s.closed) for (const [k, u] of ends[i]!.entries()) cuts[i]!.push({ u, place: this.places.of(evalAt(s.curve, u, k === 1).p) }); });
    // an end that lies on another curve cuts it
    let crossed = false;
    const all = spans.flat(), over = (a: Span['box'], b: Span['box']) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
    this.sources.forEach((s, i) => {
      if (s.closed) return;
      for (const c of cuts[i]!.slice(0, 2)) {
        const p = this.places.at[c.place]!;
        for (const b of all) {
          if (b.source === i || !over([...p, ...p], b.box)) continue;
          const t = Math.min(1, Math.max(0, onto(b, p).t));
          if (apart(bezierAt(b.h, t).p, p) >= TOL) continue;
          const u = b.u0 + t * (b.u1 - b.u0);
          cuts[b.source]!.push({ u, place: c.place });
          if (apart(evalAt(this.sources[b.source]!.curve, ends[b.source]![0]).p, p) >= 2 * TOL && apart(evalAt(this.sources[b.source]!.curve, ends[b.source]![1], true).p, p) >= 2 * TOL) crossed = true;
        }
      }
    });
    const order = [...all].sort((a, b) => a.box[0] - b.box[0]);
    for (let i = 0; i < order.length; i++) for (let j = i + 1; j < order.length && order[j]!.box[0] <= order[i]!.box[2]; j++) {
      let [a, b] = [order[i]!, order[j]!];
      if (!over(a.box, b.box)) continue;
      if (a.source > b.source || (a.source === b.source && a.index > b.index)) [a, b] = [b, a];
      if (a.source === b.source) {
        const n = spans[a.source]!.length;
        if (b.index - a.index <= 1 || (this.sources[a.source]!.closed && b.index - a.index === n - 1)) continue;
      }
      const { hits } = meet(a, b);
      for (const [s, t] of hits) {
        const p = bezierAt(a.h, s).p, [u, v] = [a.u0 + s * (a.u1 - a.u0), b.u0 + t * (b.u1 - b.u0)];
        // the same contact as one that is there: nothing between them tells the two curves apart
        const known = (list: { u: number; place: number }[], x: Span, y: Span, at: number) => list.find((c) => {
          if (c.u < x.u0 - 1e-12 || c.u > x.u1 + 1e-12) return false;
          if (apart(this.places.at[c.place]!, p) < 2 * TOL) return true;
          return [0, 0.25, 0.5, 0.75].every((k) => { const q = onto(y, bezierAt(x.h, (at + (c.u - at) * k - x.u0) / (x.u1 - x.u0)).p); return Math.abs(q.h) < TOL; }) && Math.abs(onto(y, this.places.at[c.place]!).h) < TOL;
        });
        const old = known(cuts[a.source]!, a, b, u);
        if (old && cuts[b.source]!.some((c) => c.place === old.place)) continue;
        const place = this.places.of(p);
        cuts[a.source]!.push({ u, place });
        cuts[b.source]!.push({ u: v, place });
        crossed = true;
      }
    }
    this.sources.forEach((s, source) => {
      const [k0, k1] = ends[source]!, list = cuts[source]!.sort((a, b) => a.u - b.u);
      const add = (u0: number, u1: number, from: number, to: number) => {
        const line = lineOf(s, u0, u1);
        // a cut made twice leaves a stretch of no length
        if (from === to && line.every((p) => apart(p, this.places.at[from]!) < 4 * TOL)) return;
        line[0] = this.places.at[from]!;
        line[line.length - 1] = this.places.at[to]!;
        const mids = [0.25, 0.5, 0.75].map((k) => line[Math.floor((line.length - 1) * k)]!), mid = s.g.type === 'line' ? [evalAt(s.curve, (u0 + u1) / 2).p] : mids;
        // two curves that run on each other are one line: the first drawn keeps it
        if (this.pieces.some((q) => ((q.from === from && q.to === to) || (q.from === to && q.to === from)) && q.source !== source && mid.every((p) => this.distance(q.source, p, spans) < TOL))) return;
        this.pieces.push({ source, u0, u1, from, to, line, area: swept(s, u0, u1) });
      };
      if (list.length === 0) {
        const n = this.places.of(evalAt(s.curve, k0).p);
        return add(k0, k1, n, n);
      }
      for (let i = 1; i < list.length; i++) add(list[i - 1]!.u, list[i]!.u, list[i - 1]!.place, list[i]!.place);
      if (s.closed) add(list.at(-1)!.u, list[0]!.u + (k1 - k0), list.at(-1)!.place, list[0]!.place);
    });
    this.stops = cuts;
    return crossed;
  }

  private distance(source: number, p: P2, spans: Span[][]): number {
    return Math.min(...spans[source]!.map((b) => { const q = onto(b, p), t = Math.min(1, Math.max(0, q.t)); return apart(bezierAt(b.h, t).p, p); }));
  }

  /** The pieces that bound something: without loose ends, and without what only joins two outlines. */
  private prune(): number[] {
    let live = this.pieces.map((_, i) => i);
    for (;;) {
      this.link(live);
      const kept = live.filter((i) => this.halves[2 * i]!.loop !== this.halves[2 * i + 1]!.loop); // the same face on both sides
      if (kept.length === live.length) return live;
      live = kept;
    }
  }

  /** The outgoing half-edges round each place, turning left, and from them the loops with their face on the left. */
  private link(live: number[]): void {
    this.halves = this.pieces.flatMap((_, piece) => [{ piece, forward: true, loop: -1 }, { piece, forward: false, loop: -1 }]);
    const out = new Map<number, number[]>();
    for (const i of live) for (const h of [2 * i, 2 * i + 1]) { const n = this.start(h); out.set(n, [...(out.get(n) ?? []), h]); }
    const turn = new Map<number, number>(); // from a half-edge to the next one clockwise round its start
    for (const [n, list] of out) {
      const sorted = this.around(n, list);
      sorted.forEach((h, i) => turn.set(h, sorted[(i + sorted.length - 1) % sorted.length]!));
    }
    this.loops = [];
    for (const i of live) for (const first of [2 * i, 2 * i + 1]) {
      if (this.halves[first]!.loop >= 0) continue;
      const loop: number[] = [];
      for (let h = first; this.halves[h]!.loop < 0; h = turn.get(h ^ 1)!) { this.halves[h]!.loop = this.loops.length; loop.push(h); }
      this.loops.push(loop);
    }
  }

  private start = (h: number) => (h & 1 ? this.pieces[h >> 1]!.to : this.pieces[h >> 1]!.from);

  private around(n: number, list: number[]): number[] {
    const at = this.places.at[n]!;
    const way = (h: number): number => {
      const q = this.pieces[h >> 1]!, s = this.sources[q.source]!, [k0, k1] = [s.curve.knots[0]!, s.curve.knots.at(-1)!], u = h & 1 ? q.u1 : q.u0, v = u > k1 ? u - (k1 - k0) : u;
      const back = (h & 1) === 1, e = back && v <= k0 ? k1 : !back && v >= k1 ? k0 : v, d = evalAt(s.curve, e, back).d;
      return back ? Math.atan2(-d[1], -d[0]) : Math.atan2(d[1], d[0]);
    };
    const angle = new Map(list.map((h) => [h, way(h)]));
    // curves that leave the same way are told apart a little further on, where they are as they will be until the next place
    const reach = Math.min(...list.map((h) => Math.max(...this.pieces[h >> 1]!.line.map((p) => apart(p, at))))) * 0.05;
    const further = (h: number): number => {
      const q = this.pieces[h >> 1]!, s = this.sources[q.source]!, [k0, k1] = [s.curve.knots[0]!, s.curve.knots.at(-1)!], g = (k: number) => { const u = h & 1 ? q.u1 + (q.u0 - q.u1) * k : q.u0 + (q.u1 - q.u0) * k; return evalAt(s.curve, u > k1 ? u - (k1 - k0) : u).p; };
      let [lo, hi] = [0, 0];
      while (hi < 1 && apart(g(hi), at) < reach) { lo = hi; hi += 1 / 256; }
      for (let i = 0; i < 40; i++) { const m = (lo + hi) / 2; if (apart(g(m), at) < reach) lo = m; else hi = m; }
      const p = g(hi);
      return Math.atan2(p[1] - at[1], p[0] - at[0]);
    };
    const near = (a: number, b: number) => { const d = Math.abs(a - b) % (2 * Math.PI); return Math.min(d, 2 * Math.PI - d) < 0.01; };
    const close = list.filter((h) => list.some((x) => x !== h && near(angle.get(h)!, angle.get(x)!)));
    if (close.length === 0) return [...list].sort((a, b) => angle.get(a)! - angle.get(b)!);
    const far = new Map(list.map((h) => [h, further(h)]));
    return [...list].sort((a, b) => far.get(a)! - far.get(b)!);
  }

  private outline = (loop: number[]): P2[] => loop.flatMap((h) => { const l = this.pieces[h >> 1]!.line; return h & 1 ? [...l].reverse().slice(0, -1) : l.slice(0, -1); });

  private walk(live: number[]): void {
    this.link(live);
    for (const q of live.map((i) => this.pieces[i]!)) for (const n of [q.from, q.to]) { this.through.set(n, (this.through.get(n) ?? new Set()).add(q.source)); }
    const lines = this.loops.map(this.outline), areas = this.loops.map((l) => l.reduce((a, h) => a + (h & 1 ? -1 : 1) * this.pieces[h >> 1]!.area, 0)), faces = areas.map((a, i) => (a > 0 ? i : -1)).filter((i) => i >= 0);
    // each connected part has one loop round its outside: it is a hole of the smallest cell of another part that it lies in
    const part = new Map<number, number>(), root = (n: number): number => { let r = n; while (part.has(r) && part.get(r) !== r) r = part.get(r)!; return r; };
    for (const i of live) { const [a, b] = [root(this.pieces[i]!.from), root(this.pieces[i]!.to)]; if (a !== b) part.set(a, b); }
    const partOf = (loop: number) => root(this.start(this.loops[loop]![0]!)), holes = new Map<number, number[]>();
    areas.forEach((a, i) => {
      if (a > 0) return;
      const probes = lines[i]!.filter((_, k, l) => k % Math.max(1, Math.floor(l.length / 9)) === 0);
      const host = faces.filter((f) => partOf(f) !== partOf(i) && probes.filter((p) => inside(lines[f]!, p)).length * 2 > probes.length).sort((x, y) => areas[x]! - areas[y]!)[0];
      if (host !== undefined) holes.set(host, [...(holes.get(host) ?? []), i]);
    });
    this.faces = faces.map((f) => [f, ...(holes.get(f) ?? [])]);
    this.faces.forEach((loops, cell) => loops.forEach((l) => this.loops[l]!.forEach((h) => this.cellOf.set(h, cell))));
    this.faces.forEach((loops, i) => this.cells.push({ key: this.keyOf(i, lines), area: loops.reduce((a, l) => a + areas[l]!, 0), lines: loops.map((l) => lines[l]!) }));
  }

  /** Which way the other curves cross a source, in order along it: how a piece of it is named without numbers that move. */
  private ends(q: Pick<Piece, 'source' | 'u0' | 'u1' | 'from' | 'to'>): { from?: [Id, number]; to?: [Id, number] } {
    const mark = (place: number, u: number): [Id, number] | undefined => {
      const other = Math.min(...[...(this.through.get(place) ?? [])].filter((x) => x !== q.source));
      if (other === Infinity) return undefined;
      const before = this.stops[q.source]!.filter((x) => x.u < u - 1e-12 && this.through.get(x.place)?.has(other));
      return [this.sources[other]!.id, new Set(before.map((x) => x.u)).size];
    };
    const [from, to] = [mark(q.from, q.u0), mark(q.to, q.u1)];
    return { ...(from ? { from } : {}), ...(to ? { to } : {}) };
  }

  private keyOf(cell: number, lines: P2[][]): SketchCell {
    // a curve that runs on is one edge: a line that ends on it from the other side, or a loose one, is no matter of this cell
    type Run = Pick<Piece, 'source' | 'u0' | 'u1' | 'from' | 'to'> & { back: boolean };
    const runs: Run[] = [], join = (a: Run, b: Run): Run | null => (a.source !== b.source || a.back !== b.back ? null : a.back ? { ...a, u0: b.u0, from: b.from } : { ...a, u1: b.u1, to: b.to });
    for (const h of this.loops[this.faces[cell]![0]!]!) {
      const { source, u0, u1, from, to } = this.pieces[h >> 1]!, run = { source, u0, u1, from, to, back: (h & 1) === 1 }, j = runs.length ? join(runs.at(-1)!, run) : null;
      if (j) runs[runs.length - 1] = j;
      else runs.push(run);
    }
    if (runs.length > 1) { const j = join(runs.at(-1)!, runs[0]!); if (j) { runs[0] = j; runs.pop(); } }
    const edges = runs.map((q) => ({ id: this.sources[q.source]!.id, side: (q.back ? -1 : 1) as 1 | -1, ...(this.sources[q.source]!.closed ? {} : this.ends(q)) }));
    return { edges: edges.sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1)), at: this.within(this.faces[cell]!.map((l) => lines[l]!)) };
  }

  /** A place well inside: of the middles of the stretches a few lines across it have in the cell, the one farthest from its edges. */
  private within(loops: P2[][]): P2 {
    const ys = loops[0]!.map((p) => p[1]), [lo, hi] = [Math.min(...ys), Math.max(...ys)];
    const room = (p: P2) => Math.min(...loops.flatMap((l) => l.map((a, i) => {
      const b = l[(i + 1) % l.length]!, d: P2 = [b[0] - a[0], b[1] - a[1]], t = Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1]) / (d[0] ** 2 + d[1] ** 2 || 1)));
      return Math.hypot(p[0] - a[0] - d[0] * t, p[1] - a[1] - d[1] * t);
    })));
    let best: { room: number; p: P2 } = { room: -1, p: loops[0]![0]! };
    for (const k of [0.5, 0.31, 0.69, 0.17, 0.83, 0.07, 0.93]) {
      const y = lo + (hi - lo) * k, xs = loops.flatMap((l) => l.flatMap((a, i) => { const b = l[(i + 1) % l.length]!; return a[1] > y !== b[1] > y ? [a[0] + ((b[0] - a[0]) * (y - a[1])) / (b[1] - a[1])] : []; })).sort((a, b) => a - b);
      for (let i = 0; i + 1 < xs.length; i += 2) { const p: P2 = [(xs[i]! + xs[i + 1]!) / 2, y], r = room(p); if (r > best.room * 1.001) best = { room: r, p }; }
    }
    return best.p;
  }

  /** Whether a point lies in a cell. */
  holds(cell: number, p: P2): boolean {
    const [outer, ...holes] = this.cells[cell]!.lines;
    return inside(outer!, p) && !holes.some((h) => inside(h, p));
  }

  /** Some cells as regions to sweep: cells side by side are one region, the curve between them gone. */
  regionsOf(cells: readonly number[]): { regions: Region2[] } | { problem: CellProblem } {
    const chosen = new Set(cells), edge = this.halves.flatMap((h, i) => (h.loop >= 0 && chosen.has(this.cellOf.get(i) ?? -1) && !chosen.has(this.cellOf.get(i ^ 1) ?? -1) ? [i] : []));
    const from = new Map<number, number>();
    for (const h of edge) {
      if (from.has(this.start(h))) return { problem: 'pinch' }; // the outline comes back to a point it has been through: no solid has an edge of no width
      from.set(this.start(h), h);
    }
    const left = new Set(edge), loops: { segments: Loop2; line: P2[] }[] = [];
    for (const first of edge) {
      if (!left.has(first)) continue;
      const loop: number[] = [];
      for (let h: number | undefined = first; h !== undefined && left.has(h); h = from.get(this.start(h ^ 1))) { left.delete(h); loop.push(h); }
      loops.push({ segments: this.segments(loop), line: this.outline(loop) });
    }
    const outer = loops.filter((l) => areaOf(l.line) > 0).map((l) => ({ ...l, holes: [] as Loop2[] }));
    for (const l of loops.filter((x) => areaOf(x.line) <= 0)) {
      const probes = l.line.filter((_, k, a) => k % Math.max(1, Math.floor(a.length / 9)) === 0);
      const host = outer.filter((o) => probes.filter((p) => inside(o.line, p)).length * 2 > probes.length).sort((a, b) => areaOf(a.line) - areaOf(b.line))[0];
      if (!host) return { problem: 'pinch' };
      host.holes.push(l.segments);
    }
    return { regions: outer.map((o) => ({ outer: o.segments, holes: o.holes })) };
  }

  /** A loop as segments: pieces of a curve that run on into each other are one again. */
  private segments(loop: number[]): Loop2 {
    interface Run { source: number; back: boolean; u0: number; u1: number; from: number; to: number }
    const runs: Run[] = [], joins = (a: Run, b: Run): Run | null => {
      if (a.source !== b.source || a.back !== b.back) return null;
      const s = this.sources[a.source]!, whole = s.curve.knots.at(-1)! - s.curve.knots[0]!, [x, y] = a.back ? [b, a] : [a, b]; // x runs on into y along the curve
      const gap = y.u0 - x.u1, turns = s.closed ? Math.round(gap / whole) : 0;
      return Math.abs(gap - turns * whole) > 1e-12 ? null : { ...a, u0: x.u0, u1: y.u1 - turns * whole, from: a.from, to: b.to };
    };
    for (const h of loop) {
      const q = this.pieces[h >> 1]!, r: Run = { source: q.source, back: (h & 1) === 1, u0: q.u0, u1: q.u1, from: this.start(h), to: this.start(h ^ 1) };
      const j = runs.length ? joins(runs.at(-1)!, r) : null;
      if (j) runs[runs.length - 1] = j;
      else runs.push(r);
    }
    if (runs.length > 1) { const j = joins(runs.at(-1)!, runs[0]!); if (j) { runs[0] = j; runs.pop(); } }
    return runs.map((r) => this.segment(r.source, r.back, r.u0, r.u1, this.places.at[r.from]!, this.places.at[r.to]!));
  }

  private segment(source: number, back: boolean, u0: number, u1: number, from: P2, to: P2): Segment2 {
    const s = this.sources[source]!, g = s.g, id = s.id, [k0, k1] = [s.curve.knots[0]!, s.curve.knots.at(-1)!], whole = k1 - k0, all = u1 - u0 >= whole - 1e-12;
    if (g.type === 'line') return { kind: 'line', a: from, b: to, source: id };
    if (g.type === 'circle' && all) return { kind: 'circle', c: g.c, r: g.r, source: id };
    if (g.type === 'arc' || g.type === 'circle') return { kind: 'arc', c: g.c, r: g.r, from, to, ccw: !back, source: id };
    if (g.type === 'ellipse' && all) return { kind: 'ellipse', c: g.c, rx: g.majorRadius, ry: g.minorRadius, angle: g.angle, source: id };
    if (g.type === 'spline' && all && !g.nurbs) {
      const points = back ? [...g.points].reverse() : g.points;
      if (g.closed) return { kind: 'spline', points, closed: true, source: id };
      return { kind: 'spline', points: g.bezier ? splineSamples(g, back) : points, closed: false, source: id, ...(g.bezier ? { bezierPoles: points } : {}) };
    }
    let c = s.curve;
    if (all && s.closed) [u0, u1] = [k0, k1];
    if (u0 >= k1) [u0, u1] = [u0 - whole, u1 - whole];
    if (u1 > k1 + 1e-12) {
      const [a, b] = [cut(c, u0)[1], u1 - whole > k0 ? cut(c, u1 - whole)[0] : c]; // on through the point where a closed curve starts
      c = { degree: c.degree, poles: [...a.poles, ...b.poles.slice(1)], knots: [...a.knots.slice(0, -1), ...b.knots.slice(c.degree + 1).map((k) => k + whole)] };
    } else {
      if (u1 < k1 - 1e-12) c = cut(c, u1)[0];
      if (u0 > k0 + 1e-12) c = cut(c, u0)[1];
    }
    if (back) c = { degree: c.degree, poles: [...c.poles].reverse(), knots: c.knots.map((k) => c.knots[0]! + c.knots.at(-1)! - k).reverse() };
    const poles = c.poles.map((q): P2 => [q.h[0] / q.h[2], q.h[1] / q.h[2]]), weights = c.poles.map((q) => q.h[2]), knots = [...new Set(c.knots)];
    poles[0] = from;
    poles[poles.length - 1] = to;
    const nurbs = { degree: c.degree, knots, mults: knots.map((k) => c.knots.filter((x) => x === k).length), ...(weights.every((w) => Math.abs(w - weights[0]!) <= 1e-12 * weights[0]!) ? {} : { weights }), poles };
    const steps = 16 * (knots.length - 1);
    return { kind: 'spline', points: Array.from({ length: steps + 1 }, (_, i) => evalAt(c, c.knots[0]! + ((c.knots.at(-1)! - c.knots[0]!) * i) / steps, i === steps).p), closed: false, source: id, nurbs };
  }

  /**
   * The cell remembered as `key`, or null when it cannot be told for sure. The same curves on the same sides name it; of several such cells the order of the
   * crossings along the lines and arcs tells, and between closed curves alone the place it was. A curve that now also bounds it is taken for a rounded
   * corner only when nothing lies on its other side: one that divides the cell leaves two, and which was meant is not for the program to say.
   */
  find(key: SketchCell): number | null {
    const sides = (k: SketchCell) => new Set(k.edges.map((e) => `${e.side > 0 ? '+' : '-'}${e.id}`)), want = sides(key), have = this.cells.map((c) => sides(c.key));
    const same = have.flatMap((h, i) => (h.size === want.size && [...want].every((x) => h.has(x)) ? [i] : []));
    const order = (k: SketchCell) => JSON.stringify(k.edges);
    // the only one, and still the same way round or in the same place: when neither holds the curves have been put together anew
    if (same.length === 1) return order(this.cells[same[0]!]!.key) === order(key) || this.holds(same[0]!, key.at) ? same[0]! : null;
    if (same.length > 1) {
      const exact = same.filter((i) => order(this.cells[i]!.key) === order(key));
      if (exact.length === 1) return exact[0]!;
      if (exact.length === 0) return null;
      const by = exact.map((i) => ({ i, d: apart(this.cells[i]!.key.at, key.at) })).sort((a, b) => a.d - b.d);
      return by[0]!.d < by[1]!.d / 2 ? by[0]!.i : null;
    }
    const wider = have.flatMap((h, i) => ([...want].every((x) => h.has(x)) ? [i] : [])).filter((i) => this.loops[this.faces[i]![0]!]!.every((h) => {
      const name = `${h & 1 ? '-' : '+'}${this.sources[this.pieces[h >> 1]!.source]!.id}`;
      return want.has(name) || !this.cellOf.has(h ^ 1);
    }));
    return wider.length === 1 ? wider[0]! : null;
  }
}

// ---------------------------------------------------------------- what a boss or cut can be made from

/** What a feature remembers of the areas of its sketch: none is all of its contours. */
export interface AreasOf { contours?: Id[][]; cells?: SketchCell[] }

/** The areas of a sketch to choose from, as its list and the graphics area show them. */
export interface AreaPick {
  choices: ContourChoice[];
  outlines: RegionOutline[];
  /** The areas are the cells its curves cut out, not its contours. */
  cells: Arrangement | null;
  /** Which of them a feature uses. */
  on(f: AreasOf): boolean[];
}

/**
 * The areas of a sketch to choose from: its contours, or where its curves cross, branch or end loose the cells between them. A sketch with text keeps to its
 * contours: the outlines of letters are no curves of the sketch.
 */
export function areasOf(sketch: SketchFeature, geometry: ReadonlyMap<Id, SolvedGeometry>, f: AreasOf): AreaPick {
  const { regions } = findProfiles(sketch, { geometry: geometry as Map<Id, SolvedGeometry> }), outlines = regions.map(regionOutline);
  const all = f.cells || !sketch.entities.some((e) => e.type === 'text') ? new Arrangement(sketch, geometry) : null;
  if (!all || (!all.crossed && !f.cells)) {
    const choices = contourChoices(regions);
    return { choices, outlines, cells: null, on: (g) => choices.map((c) => !g.contours || g.contours.some((w) => sameContour(w, c.ids))) };
  }
  return {
    choices: all.cells.map((c) => ({ ids: [...new Set(c.key.edges.map((e) => e.id))].sort(), area: c.area, center: c.key.at, holes: c.lines.length - 1 })),
    outlines: all.cells.map((c) => ({ outer: c.lines[0]!, holes: c.lines.slice(1) })),
    cells: all,
    on: (g) => {
      if (g.cells) { const found = new Set(g.cells.map((k) => all.find(k))); return all.cells.map((_, i) => found.has(i)); }
      const used = (g.contours ? selectContours(regions, g.contours).regions : regions).map(regionOutline);
      return all.cells.map((c) => used.some((o) => outlineContains(o, c.key.at)));
    },
  };
}

/**
 * What a feature uses after one area is clicked: it alone, or (`additive`) added to the others or taken from them; at least one stays. What the sketch gives
 * without a choice is no choice.
 */
export function pickArea(pick: AreaPick, f: AreasOf, clicked: number, additive: boolean): AreasOf {
  if (!pick.cells) { const contours = pickContourSelection(pick.choices, f.contours ?? null, clicked, additive); return contours ? { contours } : {}; }
  const on = pick.on(f), next = on.map((x, i) => (additive ? (i === clicked ? !x : x) : i === clicked));
  if (!next.includes(true)) next[clicked] = true;
  const plain = pick.on({});
  if (plain.includes(true) && next.every((x, i) => x === plain[i])) return {};
  const chosen = next.flatMap((x, i) => (x ? [i] : []));
  return { cells: chosen.map((i) => pick.cells!.cells[i]!.key) };
}

/** The regions of the cells a feature remembers: how many cannot be told any more, or why they make none. */
export function selectCells(sketch: { entities: readonly { id: Id }[] }, geometry: ReadonlyMap<Id, SolvedGeometry>, wanted: readonly SketchCell[]): { regions: Region2[] } | { missing: number } | { problem: CellProblem } {
  const all = new Arrangement(sketch, geometry), found = wanted.map((k) => all.find(k)), missing = found.filter((i) => i === null).length;
  return missing > 0 ? { missing } : all.regionsOf(found as number[]);
}
