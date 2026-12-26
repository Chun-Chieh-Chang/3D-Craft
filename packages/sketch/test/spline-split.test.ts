// Cutting a spline (ADR 0314): the pieces are the curve it was, point for point; what was on the points it keeps stays.
import { beforeAll, expect, it } from 'vitest';
import { applyCommand, createEmptyPart, IdAllocator, idsInUse, resolveSketch, type Command, type PartDoc, type SketchConstraint, type SketchEntity, type SketchFeature } from '@3db/model';
import { findProfiles, PlaneGcsSolver, type SolvedSketch } from '../src/index';
import { split, splineCuts, splitsTwice, type OpResult } from '../src/ops';
import { splineNearest } from '../src/interact';
import type { P2, SolvedGeometry } from '../src/types';

type Spline = Extract<SolvedGeometry, { type: 'spline' }>;
let solver: PlaneGcsSolver;
beforeAll(async () => { solver = await PlaneGcsSolver.create(); });

const start = (entities: SketchEntity[], constraints: SketchConstraint[] = []): PartDoc => {
  const doc = applyCommand(createEmptyPart(), { type: 'insertFeature', index: 0, feature: { id: 's1', type: 'sketch', name: '草圖1', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities: [], constraints: [] } } as Command);
  return applyCommand(doc, { type: 'addSketchItems', featureId: 's1', entities, constraints });
};
const sketchOf = (doc: PartDoc) => doc.features.find((f) => f.id === 's1') as SketchFeature;
const ids = (doc: PartDoc) => new IdAllocator(doc.idCounters, idsInUse(doc));
const solve = (doc: PartDoc, analyze = false): SolvedSketch => solver.solve(resolveSketch(sketchOf(doc), doc), { analyze });
const run = (doc: PartDoc, r: OpResult): PartDoc => { if ('error' in r) throw new Error(r.error); return applyCommand(doc, { type: 'editSketch', featureId: 's1', ...r.edit }); };
const spline = (s: SolvedSketch, id: string) => s.geometry.get(id) as Spline;
const points = (ps: P2[]): SketchEntity[] => ps.map((p, i) => ({ id: `p${i + 1}`, type: 'point', x: p[0], y: p[1] }));
const names = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
let seed = 314;
const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;

/** The curve worked out apart from the product: Cox–de Boor basis functions; a curve through its points by its Hermite form. */
function basis(U: number[], i: number, p: number, u: number): number {
  if (p === 0) return (U[i]! <= u && u < U[i + 1]!) || (u === U.at(-1) && U[i]! < u && U[i + 1] === u) ? 1 : 0;
  const a = U[i + p]! - U[i]!, b = U[i + p + 1]! - U[i + 1]!;
  return (a > 0 ? ((u - U[i]!) / a) * basis(U, i, p - 1, u) : 0) + (b > 0 ? ((U[i + p + 1]! - u) / b) * basis(U, i + 1, p - 1, u) : 0);
}
/** `t` from 0 to 1 over the whole curve. */
function truth(g: Spline, t: number): P2 {
  const n = g.points.length;
  if (g.bezier || g.nurbs) {
    const p = g.nurbs?.degree ?? n - 1, U = g.nurbs ? g.nurbs.knots.flatMap((k, i) => Array<number>(g.nurbs!.mults[i]!).fill(k)) : [...Array<number>(n).fill(0), ...Array<number>(n).fill(1)];
    const u = t >= 1 ? U.at(-1)! : U[0]! + t * (U.at(-1)! - U[0]!);
    let [x, y, w] = [0, 0, 0];
    g.points.forEach((q, i) => { const b = basis(U, i, p, u) * (g.nurbs?.weights?.[i] ?? 1); x += b * q[0]; y += b * q[1]; w += b; });
    return [x / w, y / w];
  }
  const spans = g.closed ? n : n - 1, s = Math.min(spans - 1, Math.floor(t * spans)), v = t * spans - s;
  const P = (i: number): P2 => (g.closed ? g.points[(i + n) % n]! : i < 0 ? [2 * g.points[0]![0] - g.points[1]![0], 2 * g.points[0]![1] - g.points[1]![1]] : i >= n ? [2 * g.points[n - 1]![0] - g.points[n - 2]![0], 2 * g.points[n - 1]![1] - g.points[n - 2]![1]] : g.points[i]!);
  const h = (c: 0 | 1) => { const [a, b, d, e] = [P(s - 1)[c], P(s)[c], P(s + 1)[c], P(s + 2)[c]]; const [m, k] = [(d - a) / 2, (e - b) / 2]; return (2 * v ** 3 - 3 * v ** 2 + 1) * b + (v ** 3 - 2 * v ** 2 + v) * m + (-2 * v ** 3 + 3 * v ** 2) * d + (v ** 3 - v ** 2) * k; };
  return [h(0), h(1)];
}

const KINDS = ['bezier', 'nurbs', 'rational', 'fit', 'closed'] as const;
function shape(kind: (typeof KINDS)[number]): { ps: P2[]; e: SketchEntity } {
  const size = 1 + rnd() * 100, spot = (): P2 => [(rnd() - 0.5) * size, (rnd() - 0.5) * size];
  if (kind === 'bezier') { const ps = Array.from({ length: 2 + Math.floor(rnd() * 3) }, spot); return { ps, e: { id: 'sp1', type: 'spline', points: names(ps.length), bezier: true } }; }
  if (kind === 'fit' || kind === 'closed') { const ps = Array.from({ length: (kind === 'fit' ? 2 : 3) + Math.floor(rnd() * 7) }, spot); return { ps, e: { id: 'sp1', type: 'spline', points: names(ps.length), ...(kind === 'closed' ? { closed: true } : {}) } }; }
  const degree = 1 + Math.floor(rnd() * 5), knots = [rnd() * 4 - 2], mults = [degree + 1];
  for (let i = Math.floor(rnd() * 4); i >= 0; i--) { knots.push(knots.at(-1)! + 0.1 + rnd()); mults.push(i ? 1 + Math.floor(rnd() * degree) : degree + 1); }
  const ps = Array.from({ length: mults.reduce((a, b) => a + b) - degree - 1 }, spot);
  return { ps, e: { id: 'sp1', type: 'spline', points: names(ps.length), nurbs: { degree, knots, mults, ...(kind === 'rational' ? { weights: ps.map(() => 0.2 + rnd() * 3) } : {}) } } };
}

it('200 random splines of every kind: the two pieces are the curve it was, and solve without moving', () => {
  let kept = 0;
  for (let k = 0; k < 200; k++) {
    const kind = KINDS[k % KINDS.length]!, { ps, e } = shape(kind), doc = start([...points(ps), e]), before = spline(solve(doc), 'sp1');
    const N = kind === 'closed' ? ps.length : 1;
    // now and then on a point it goes through
    const on = kind === 'fit' && ps.length > 2 && k % 4 === 0 ? 1 / (ps.length - 1) : kind === 'closed' && k % 4 === 0 ? 1 / N : 0.02 + rnd() * 0.96;
    const other = (on + 0.05 + rnd() * 0.9) % 1;
    const next = run(doc, split(sketchOf(doc), new Map(solve(doc).geometry), ids(doc), 'sp1', truth(before, on), kind === 'closed' ? truth(before, other) : undefined));
    const made = sketchOf(next).entities.filter((x) => x.type === 'spline') as Extract<SketchEntity, { type: 'spline' }>[];
    expect(made).toHaveLength(2);
    const [a, b] = [made.find((x) => x.id === 'sp1')!, made.find((x) => x.id !== 'sp1')!];
    expect(a.points.at(-1)).toBe(b.points[0]);
    if (kind === 'closed') expect(b.points.at(-1)).toBe(a.points[0]);
    // nothing is left lying about, and the points it goes through are the same ones, where they were
    const used = new Set(made.flatMap((x) => x.points));
    expect(sketchOf(next).entities.filter((x) => x.type === 'point' && !used.has(x.id))).toEqual([]);
    if (kind === 'fit' || kind === 'closed') { for (const n of names(ps.length)) expect(used.has(n)).toBe(true); kept++; }
    const after = solve(next), size = Math.max(...ps.map((p) => Math.hypot(...p)));
    expect(['under', 'full']).toContain(after.status);
    const [ga, gb] = [spline(after, a.id), spline(after, b.id)];
    // the same parameter on both sides of the cut: the piece runs over its own part of the curve, evenly
    const over = kind === 'closed' ? [[ga, on, ((other - on + 1) % 1)], [gb, other, ((on - other + 1) % 1)]] as const : [[ga, 0, on], [gb, on, 1 - on]] as const;
    for (const [g, from, part] of over) for (let i = 0; i <= 40; i++) {
      const t = from + (part * i) / 40, at = kind === 'closed' ? t % 1 : Math.min(1, t);
      expect(dist(truth(g, i / 40), truth(before, at)), `${k} ${kind} ${i}`).toBeLessThan(1e-7 * Math.max(1, size));
    }
  }
  expect(kept).toBe(80);
});

it('keeps what holds the points it still has, moves the tangency of its far end, and drops only what was on a pole that is gone', () => {
  const doc = start([...points([[0, 0], [5, 10], [15, 10], [20, 0], [30, -10]]), { id: 'sp1', type: 'spline', points: names(4), bezier: true }, { id: 'l1', type: 'line', p1: 'p4', p2: 'p5' }],
    [{ id: 'c1', type: 'endpointTangent', a: 'sp1', b: 'l1', aEnd: 'end', bEnd: 'start', opposed: false }, { id: 'd1', type: 'distance', a: 'p1', b: 'p4', value: '20' }, { id: 'd2', type: 'distance', a: 'p1', b: 'p2', value: '11.1803' }]);
  const solved = solve(doc), before = spline(solved, 'sp1'), r = split(sketchOf(doc), solved.geometry, ids(doc), 'sp1', truth(before, 0.4));
  expect(r).toHaveProperty('message');
  const next = run(doc, r), s = sketchOf(next), copy = s.entities.find((e) => e.type === 'spline' && e.id !== 'sp1')!.id;
  expect(s.constraints.find((c) => c.id === 'c1')).toMatchObject({ a: copy, aEnd: 'end', b: 'l1' });
  expect(s.constraints.map((c) => c.id)).toContain('d1');
  expect(s.constraints.map((c) => c.id)).not.toContain('d2');
  expect(s.constraints.find((c) => c.type === 'endpointTangent' && c.id !== 'c1')).toMatchObject({ a: 'sp1', aEnd: 'end', b: copy, bEnd: 'start' });
  const after = solve(next, true);
  expect([after.conflicting, after.redundant]).toEqual([[], []]);
  // still smooth at the cut after the far end is moved by its dimension
  const wider = solve(applyCommand(next, { type: 'setDimension', featureId: 's1', constraintId: 'd1', value: '26' }), true), [a, b] = [spline(wider, 'sp1').points, spline(wider, copy).points];
  expect(dist(a[0]!, b.at(-1)!)).toBeCloseTo(26, 7);
  const [u, v] = [[a.at(-1)![0] - a.at(-2)![0], a.at(-1)![1] - a.at(-2)![1]], [b[1]![0] - b[0]![0], b[1]![1] - b[0]![1]]] as [P2, P2];
  expect(Math.abs(u[0] * v[1] - u[1] * v[0]) / (Math.hypot(...u) * Math.hypot(...v))).toBeLessThan(1e-7);
});

it('a tangency at the near end stays on the first piece; one a piece cannot carry goes, and says so', () => {
  const near = start([...points([[0, 0], [5, 10], [15, 10], [20, 0], [-5, -10]]), { id: 'sp1', type: 'spline', points: names(4), bezier: true }, { id: 'l1', type: 'line', p1: 'p5', p2: 'p1' }], [{ id: 'c1', type: 'endpointTangent', a: 'l1', b: 'sp1', aEnd: 'end', bEnd: 'start', opposed: false }]);
  const cut = split(sketchOf(near), solve(near).geometry, ids(near), 'sp1', truth(spline(solve(near), 'sp1'), 0.5));
  expect(cut).not.toHaveProperty('message');
  expect(sketchOf(run(near, cut)).constraints.find((c) => c.id === 'c1')).toMatchObject({ b: 'sp1', bEnd: 'start' });
});

it('a point of the spline that another curve ends on stays, with that curve', () => {
  const doc = start([...points([[0, 0], [5, 10], [15, 10], [20, 0], [30, 20]]), { id: 'sp1', type: 'spline', points: names(4), bezier: true }, { id: 'l1', type: 'line', p1: 'p2', p2: 'p5' }]);
  const s = sketchOf(run(doc, split(sketchOf(doc), solve(doc).geometry, ids(doc), 'sp1', truth(spline(solve(doc), 'sp1'), 0.5))));
  expect(s.entities.map((e) => e.id)).toEqual(expect.arrayContaining(['l1', 'p2']));
  expect(s.entities.map((e) => e.id)).not.toContain('p3');
});

it('a closed spline cut in two still bounds the same area', () => {
  const ps: P2[] = [[0, 0], [20, -3], [25, 15], [8, 22], [-6, 12]], doc = start([...points(ps), { id: 'sp1', type: 'spline', points: names(5), closed: true, construction: false }]), g = spline(solve(doc), 'sp1');
  expect(splitsTwice(g)).toBe(true);
  expect(split(sketchOf(doc), solve(doc).geometry, ids(doc), 'sp1', truth(g, 0.3))).toHaveProperty('error');
  expect(split(sketchOf(doc), solve(doc).geometry, ids(doc), 'sp1', truth(g, 0.3), truth(g, 0.3))).toHaveProperty('error');
  const next = run(doc, split(sketchOf(doc), solve(doc).geometry, ids(doc), 'sp1', truth(g, 0.93), truth(g, 0.31))), region = (d: PartDoc) => findProfiles(sketchOf(d), solve(d)).regions[0]!;
  expect(region(next).outer).toHaveLength(2);
  const area = (at: (t: number) => P2, n = 4000) => { let s = 0; for (let i = 0; i < n; i++) { const [p, q] = [at(i / n), at((i + 1) / n)]; s += p[0] * q[1] - p[1] * q[0]; } return s / 2; };
  const [a, b] = [spline(solve(next), 'sp1'), [...solve(next).geometry].find(([id, x]) => x.type === 'spline' && id !== 'sp1')![1] as Spline];
  expect(area((t) => (t < 0.5 ? truth(a, 2 * t) : truth(b, Math.min(1, 2 * t - 1))))).toBeCloseTo(area((t) => truth(g, t)), 3);
});

it('refuses the ends, a place off the curve, a blocked one and one of a linked pattern', () => {
  const e: SketchEntity = { id: 'sp1', type: 'spline', points: names(4) }, doc = start([...points([[0, 0], [5, 10], [15, 10], [20, 0]]), e]), geometry = solve(doc).geometry, g = spline(solve(doc), 'sp1');
  const no = (p: P2, sketch: Parameters<typeof split>[0] = sketchOf(doc)) => expect(split(sketch, geometry, ids(doc), 'sp1', p)).toHaveProperty('error');
  no([0, 0]); no([20, 0]); no([10, 0]); no([NaN, 1]); no([truth(g, 0.5)[0], truth(g, 0.5)[1] + 1e-6]);
  no(truth(g, 0.5), { ...sketchOf(doc), constraints: [{ id: 'c1', type: 'block', entity: 'sp1' }] });
  no(truth(g, 0.5), { ...sketchOf(doc), patterns: [{ id: 'g1', seeds: ['sp1'], spec: {} as never, instances: [] }] });
  no(truth(g, 0.5), { ...sketchOf(doc), patterns: [{ id: 'g1', seeds: [], spec: {} as never, instances: [{ slot: {} as never, entities: ['sp1'], constraints: [] }] }] });
  const ok = split(sketchOf(doc), geometry, ids(doc), 'sp1', truth(g, 0.5));
  expect(ok).not.toHaveProperty('error');
  expect('message' in ok && ok.message).toMatch(/形狀不變/);
});

it('as good as on a point is on that point; two cuts as good as one are none', () => {
  const ps: P2[] = [[0, 0], [20, -3], [25, 15], [8, 22], [-6, 12]], doc = start([...points(ps), { id: 'sp1', type: 'spline', points: names(5), closed: true }]), s = solve(doc), g = spline(s, 'sp1');
  const r = split(sketchOf(doc), s.geometry, ids(doc), 'sp1', truth(g, 0.2 + 5e-10), truth(g, 0.7));
  expect('edit' in r && r.edit.reshapeSpline!.points[0]).toBe('p2');
  expect(dist(truth(g, 0.5), truth(g, 0.5 + 4e-10))).toBeGreaterThan(1e-8);
  expect(split(sketchOf(doc), s.geometry, ids(doc), 'sp1', truth(g, 0.5), truth(g, 0.5 + 4e-10))).toHaveProperty('error');
});

it('equal curvature at the far end goes with the second piece', () => {
  const doc = start([...points([[0, 0], [5, 10], [15, 10], [20, 0], [30, -20]]), { id: 'sp1', type: 'spline', points: names(4), bezier: true }, { id: 'l1', type: 'line', p1: 'p4', p2: 'p5' }],
    [{ id: 'c1', type: 'endpointCurvature', a: 'sp1', b: 'l1', aEnd: 'end', bEnd: 'start' }]);
  const s = solve(doc), g = spline(s, 'sp1'), next = sketchOf(run(doc, split(sketchOf(doc), s.geometry, ids(doc), 'sp1', truth(g, 0.4))));
  const copy = next.entities.find((e) => e.type === 'spline' && e.id !== 'sp1')!.id;
  expect(next.constraints.find((c) => c.id === 'c1')).toEqual({ id: 'c1', type: 'endpointCurvature', a: copy, b: 'l1', aEnd: 'end', bEnd: 'start' });
});

it('a construction spline stays one, and a tangency its piece is too short for goes', () => {
  const doc = start([...points([[0, 0], [10, 0], [15, 10], [20, 0], [-9, 0]]), { id: 'sp1', type: 'spline', points: names(4), bezier: true, construction: true }, { id: 'l2', type: 'line', p1: 'p5', p2: 'p1' }],
    [{ id: 'c1', type: 'endpointTangent', a: 'l2', b: 'sp1', aEnd: 'end', bEnd: 'start', opposed: false }]);
  const s = solve(doc), g = spline(s, 'sp1');
  expect(split(sketchOf(doc), s.geometry, ids(doc), 'sp1', truth(g, 1e-9))).toHaveProperty('error'); // 3e-8 mm from its end
  const next = run(doc, split(sketchOf(doc), s.geometry, ids(doc), 'sp1', truth(g, 0.5)));
  expect(sketchOf(next).entities.filter((e) => e.type === 'spline' && e.construction)).toHaveLength(2);
  const tiny = split(sketchOf(doc), s.geometry, ids(doc), 'sp1', truth(g, 5e-9));
  expect(tiny).toMatchObject({ message: expect.stringMatching(/已移除/), edit: { reshapeSpline: { nurbs: { degree: 3 } }, remove: expect.arrayContaining(['c1']) } });
  expect(() => run(doc, tiny)).not.toThrow();
});

it('only a spline of the sketch itself can be redrawn', () => {
  const doc = start([...points([[0, 0], [5, 10], [15, 10], [20, 0]]), { id: 'sp1', type: 'spline', points: names(4), bezier: true }, { id: 'l1', type: 'line', p1: 'p1', p2: 'p4' }]);
  const followed = structuredClone(doc) as PartDoc;
  (sketchOf(followed).entities.find((e) => e.id === 'sp1') as Extract<SketchEntity, { type: 'spline' }>).ref = { kind: 'edge', name: 'x' };
  expect(() => run(followed, { edit: { reshapeSpline: { id: 'sp1', points: names(4), bezier: true } } })).toThrow(/reshapeSpline/);
  for (const id of ['l1', 'p1', 'none']) expect(() => run(doc, { edit: { reshapeSpline: { id, points: names(4), bezier: true } } })).toThrow();
  expect(() => run(doc, { edit: { reshapeSpline: { id: 'sp1', points: names(3), nurbs: { degree: 3, knots: [0, 1], mults: [4, 4] } } } })).toThrow();
});

it('finds the branch the place is on where another, drawn in short steps, passes close by', () => {
  // a long span whose steps are some 3 mm apart, and a cluster of points a few tenths from it
  const g: Spline = { type: 'spline', closed: false, construction: false, pointIds: [], points: [[-100, 0], [0, 0], [100, 0], [80, 40], [51, 0.9], [50.9, 0.8], [50.8, 0.7], [50.7, 0.6], [50.6, 0.5], [50.5, 0.4], [50.4, 0.3], [40, 60]] };
  for (let i = 0; i < 40; i++) { const p = truth(g, (1.45 + i / 400) / 11); expect(dist(splineNearest(g, p), p), String(i)).toBeLessThan(1e-7); }
});

it('100 random splines crossed by a line and a circle: every crossing is found, on both curves', () => {
  let found = 0;
  for (let k = 0; k < 100; k++) {
    const { ps, e } = shape(KINDS[k % KINDS.length]!), doc = start([...points(ps), e]), g = spline(solve(doc), 'sp1'), [p, q] = [truth(g, 0.2 + rnd() * 0.3), truth(g, 0.6 + rnd() * 0.3)], r = dist(p, q);
    if (r < 0.1) continue;
    const out = (a: P2, b: P2): P2 => [b[0] + (b[0] - a[0]) * 0.1, b[1] + (b[1] - a[1]) * 0.1];
    const others: [string, SolvedGeometry][] = [['l1', { type: 'line', a: out(q, p), b: out(p, q), p1: 'x', p2: 'y', construction: false }], ['ci1', { type: 'circle', c: p, r, center: 'x', construction: false } as SolvedGeometry]];
    for (const [id, h] of others) {
      if (id === 'l1' && (g.nurbs?.degree ?? (g.bezier || ps.length === 2 ? ps.length - 1 : 3)) === 1) continue; // a straight stretch along the line does not cross it
      const cuts = splineCuts(new Map([['sp1', g], [id, h]]), 'sp1', g).slice(g.bezier || g.nurbs ? 0 : ps.length);
      // a line that stops short of the curve does not cross it
      if (h.type === 'line' && cuts.length > 0) { const line = (a: P2, b: P2): SolvedGeometry => ({ ...h, a, b }), far = (q: P2): P2 => [q[0] + 1e4, q[1]]; expect(splineCuts(new Map([['sp1', g], [id, line(far(h.a), far(h.b))]]), 'sp1', g).length).toBe(g.bezier || g.nurbs ? 0 : ps.length); expect(splineCuts(new Map([['sp1', g], [id, line([h.a[0] - (h.b[0] - h.a[0]) * 1e3, h.a[1] - (h.b[1] - h.a[1]) * 1e3], [h.a[0] - (h.b[0] - h.a[0]) * 1e2, h.a[1] - (h.b[1] - h.a[1]) * 1e2])]]), 'sp1', g).length).toBe(g.bezier || g.nurbs ? 0 : ps.length); }
      for (const place of id === 'l1' ? [p, q] : [q]) expect(Math.min(...cuts.map((c) => dist(c, place))), `${k} ${id}`).toBeLessThan(1e-7);
      for (const c of cuts) { expect(h.type === 'line' ? Math.abs(((h.b[0] - h.a[0]) * (c[1] - h.a[1]) - (h.b[1] - h.a[1]) * (c[0] - h.a[0])) / dist(h.a, h.b)) : Math.abs(dist(c, p) - r)).toBeLessThan(1e-7); found++; }
    }
  }
  expect(found).toBeGreaterThan(200);
});
