// The offset of a spline as a curve of the sketch (ADR 0315): it follows its spline and its dimension, through the real solver.
import { beforeAll, expect, it } from 'vitest';
import { applyCommand, createEmptyPart, IdAllocator, idsInUse, parsePart, resolveSketch, SCHEMA_VERSION, serializePart, type PartDoc, type SketchConstraint, type SketchEntity, type SketchFeature } from '@3db/model';
import { findProfiles, PlaneGcsSolver, type SolvedSketch } from '../src/index';
import { offset, split, transformEntities, type OpResult } from '../src/ops';
import { layoutDimension, measure, smartDimension, splineNearest } from '../src/interact';
import type { P2, SolvedGeometry } from '../src/types';

type Spline = Extract<SolvedGeometry, { type: 'spline' }>;
let solver: PlaneGcsSolver;
beforeAll(async () => { solver = await PlaneGcsSolver.create(); });

const start = (entities: SketchEntity[], constraints: SketchConstraint[] = []): PartDoc => {
  const doc = applyCommand(createEmptyPart(), { type: 'insertFeature', index: 0, feature: { id: 's1', type: 'sketch', name: 'S', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities: [], constraints: [] } });
  return applyCommand(doc, { type: 'addSketchItems', featureId: 's1', entities, constraints });
};
const sketchOf = (doc: PartDoc) => doc.features.find((f) => f.id === 's1') as SketchFeature;
const ids = (doc: PartDoc) => new IdAllocator(doc.idCounters, idsInUse(doc));
const solve = (doc: PartDoc, analyze = false): SolvedSketch => solver.solve(resolveSketch(sketchOf(doc), doc), { analyze });
const run = (doc: PartDoc, r: OpResult): PartDoc => { if ('error' in r) throw new Error(r.error); return applyCommand(doc, { type: 'editSketch', featureId: 's1', ...r.edit }); };
const curve = (s: SolvedSketch, id: string) => s.geometry.get(id) as Spline;
const names = (n: number, from = 1) => Array.from({ length: n }, (_, i) => `p${i + from}`);
const points = (ps: P2[]): SketchEntity[] => ps.map((p, i) => ({ id: `p${i + 1}`, type: 'point', x: p[0], y: p[1] }));
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const offsetOf = (doc: PartDoc) => sketchOf(doc).entities.filter((e): e is Extract<SketchEntity, { type: 'offsetCurve' }> => e.type === 'offsetCurve');

const PS: P2[] = [[0, 0], [15, 12], [32, 6], [45, 18]];
const RING: P2[] = [[20, 0], [3, 18], [-22, 4], [-6, -19]];
const KINDS: [string, PartDoc][] = [
  ['bezier', start([...points(PS), { id: 'sp1', type: 'spline', points: names(4), bezier: true }])],
  ['through', start([...points(PS), { id: 'sp1', type: 'spline', points: names(4) }])],
  ['nurbs', start([...points([...PS, [60, 10]]), { id: 'sp1', type: 'spline', points: names(5), nurbs: { degree: 3, knots: [0, 1, 2], mults: [4, 1, 4], weights: [1, 2, 1, 0.7, 1] } }])],
  ['closed', start([...points(RING), { id: 'sp1', type: 'spline', points: names(4), closed: true }])],
];
const made = (doc: PartDoc, d: number, toward: P2, entry = {}) => run(doc, offset(sketchOf(doc), solve(doc).geometry, ids(doc), ['sp1'], d, toward, entry));
/** Every place of the offset the same distance from its spline. */
const spread = (s: SolvedSketch, id: string, d: number) => Math.max(...curve(s, id).points.length ? [0.03, 0.21, 0.5, 0.77, 0.96].map((t) => {
  const g = curve(s, id), at = g.points[0]!, q = splineNearest(g, [at[0] + t * 40, at[1] + t * 20]);
  return Math.abs(dist(splineNearest(curve(s, 'sp1'), q), q) - d);
}) : [Infinity]);

it.each(KINDS)('%s: follows its dimension and its spline, and takes no freedom of its own', (kind, doc) => {
  const dof = solve(doc).dof, side: P2 = kind === 'closed' ? [100, 100] : [20, 80];
  const next = made(doc, 2, side), [oc] = offsetOf(next), s = solve(next, true);
  expect([s.status, s.dof, oc!.end === undefined]).toEqual(['under', dof, kind === 'closed']);
  expect(spread(s, oc!.id, 2)).toBeLessThan(1e-7);
  const d = sketchOf(next).constraints.at(-1)!;
  expect(d).toMatchObject({ type: 'distance', a: oc!.id });
  expect(d).not.toHaveProperty('b');
  // another distance, and the spline moved: the side is kept and the points of the spline do not move for it
  const far = applyCommand(next, { type: 'setDimension', featureId: 's1', constraintId: d.id, value: '3.5' } as never);
  const moved = applyCommand(far, { type: 'setSketchGeometry', featureId: 's1', points: [{ id: 'p2', x: 14, y: 14 }] }), m = solve(moved);
  expect(spread(m, oc!.id, 3.5)).toBeLessThan(1e-7);
  expect(m.geometry.get('p2')).toEqual({ type: 'point', p: [14, 14] });
  // without the dimension its distance is one freedom, and it stays where it is
  const free = applyCommand(moved, { type: 'removeSketchItems', featureId: 's1', ids: [d.id] }), at = { points: [...m.geometry].flatMap(([id, g]) => (g.type === 'point' ? [{ id, x: g.p[0], y: g.p[1] }] : [])) };
  const f = solver.solve(sketchOf(free), { initial: at });
  expect(f.dof).toBe(dof + 1);
  expect(spread(f, oc!.id, 3.5)).toBeLessThan(1e-7);
  // the file keeps the definition, never the curve
  const text = serializePart(moved), back = parsePart(text);
  expect(JSON.parse(text).schemaVersion).toBe(SCHEMA_VERSION);
  expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(99);
  expect(curve(solve(back), oc!.id)).toEqual(curve(m, oc!.id));
  // it goes with its spline, and its own points with it; the spline stays without it
  const gone = applyCommand(moved, { type: 'removeSketchItems', featureId: 's1', ids: ['sp1'] });
  expect([sketchOf(gone).entities, sketchOf(gone).constraints]).toEqual([[], []]);
  const alone = applyCommand(moved, { type: 'removeSketchItems', featureId: 's1', ids: [oc!.id] });
  expect(sketchOf(alone).entities.map((e) => e.id)).toEqual(sketchOf(doc).entities.map((e) => e.id));
});

it('both sides with caps is one closed strip a side, each side with its own distance as for lines', () => {
  const next = made(KINDS[0]![1], 2, [20, 80], { both: true, caps: true }), s = solve(next), [a, b] = offsetOf(next);
  expect([a!.side, b!.side]).toEqual([1, -1]);
  expect([spread(s, a!.id, 2), spread(s, b!.id, 2)].every((x) => x < 1e-7)).toBe(true);
  const dims = sketchOf(next).constraints.filter((c) => c.type === 'distance');
  const far = solve(applyCommand(next, { type: 'setDimension', featureId: 's1', constraintId: dims[0]!.id, value: '1.25' } as never));
  expect([spread(far, a!.id, 1.25), spread(far, b!.id, 2)].every((x) => x < 1e-7)).toBe(true);
  // as construction the spline leaves the outline of the two offsets and the caps
  expect(dims.length).toBe(2);
  const strip = structuredClone(next) as PartDoc;
  (sketchOf(strip).entities.find((e) => e.id === 'sp1') as { construction?: boolean }).construction = true;
  expect(findProfiles(sketchOf(strip), solve(strip)).problems.length).toBe(0);
});

it('says so instead of drawing a curve that is not there, and comes back when there is room', () => {
  const doc = start([...points([[-10, 10], [0, -10], [10, 10]]), { id: 'sp1', type: 'spline', points: names(3), bezier: true }]); // radius 5 at the bottom
  const g = solve(doc).geometry, r = (d: number, at: P2) => offset(sketchOf(doc), g, ids(doc), ['sp1'], d, at);
  expect(r(6, [0, 9])).toMatchObject({ error: expect.stringMatching(/最彎/) });
  expect(r(6, [0, -9])).toHaveProperty('edit');
  const next = made(doc, 3, [0, 9]), [oc] = offsetOf(next), d = sketchOf(next).constraints.at(-1)!;
  const set = (value: string) => solve(applyCommand(next, { type: 'setDimension', featureId: 's1', constraintId: d.id, value } as never));
  const bad = set('6');
  expect([bad.status, bad.geometry.has(oc!.id)]).toEqual(['failed', false]);
  expect(bad.message).toMatch(/最彎/);
  expect(spread(set('4.5'), oc!.id, 4.5)).toBeLessThan(1e-7);
  for (const v of ['0', '-1']) expect(() => set(v)).toThrow();
});

it('is refused where it would have to be cut, twice over, or left behind', () => {
  const doc = start([...points([...PS, [45, 40]]), { id: 'sp1', type: 'spline', points: names(4), bezier: true }, { id: 'l1', type: 'line', p1: 'p4', p2: 'p5' }]);
  const g = solve(doc).geometry;
  expect(offset(sketchOf(doc), g, ids(doc), ['sp1', 'l1'], 1, [0, 9])).toMatchObject({ error: expect.stringMatching(/分開/) });
  const next = made(doc, 2, [20, 80]), [oc] = offsetOf(next), s = solve(next).geometry;
  expect(offset(sketchOf(next), s, ids(next), [oc!.id], 1, [0, 9])).toMatchObject({ error: expect.stringMatching(/總距離/) });
  expect(split(sketchOf(next), s, ids(next), 'sp1', splineNearest(s.get('sp1') as Spline, [20, 8]))).toMatchObject({ error: expect.stringMatching(/先刪除/) });
  const add = (e: Partial<Extract<SketchEntity, { type: 'offsetCurve' }>>) => () => applyCommand(doc, { type: 'addSketchItems', featureId: 's1', entities: [{ id: 'q1', type: 'point', x: 0, y: 1 }, { id: 'q2', type: 'point', x: 0, y: 2 }, { id: 'oc9', type: 'offsetCurve', source: 'sp1', start: 'q1', end: 'q2', side: 1, ...e } as SketchEntity], constraints: [] });
  expect(add({})).not.toThrow();
  for (const e of [{ source: 'l1' }, { source: 'nope' }, { side: 0 as 1 }, { end: undefined }, { start: 'p1' }, { source: 'oc9' }]) expect(add(e), JSON.stringify(e)).toThrow();
  expect(() => applyCommand(next, { type: 'addSketchItems', featureId: 's1', entities: [], constraints: [{ id: 'd9', type: 'distance', a: oc!.id, b: 'p5', value: '3' }] })).toThrow();
});

it('is copied and moved with its spline, and not without it', () => {
  const next = made(KINDS[1]![1], 2, [20, 80]), [oc] = offsetOf(next), g = solve(next).geometry, m = { kind: 'translate', d: [100, 0] as P2 } as const;
  expect(transformEntities(sketchOf(next), g, ids(next), [oc!.id], m, { copy: true, keepRelations: true })).toMatchObject({ error: expect.stringMatching(/一起選取/) });
  const r = transformEntities(sketchOf(next), g, ids(next), [oc!.id, 'sp1'], m, { copy: true, keepRelations: true });
  const twice = run(next, r as OpResult), copy = offsetOf(twice)[1]!, s = solve(twice);
  expect(copy.source).not.toBe('sp1');
  const [a, b] = [curve(s, oc!.id), curve(s, copy.id)];
  expect(b.offsetOf).toBe(copy.source);
  b.points.forEach((p, i) => expect(dist(p, [a.points[i]![0] + 100, a.points[i]![1]])).toBeLessThan(1e-7));
  const big = transformEntities(sketchOf(next), g, ids(next), ['sp1', oc!.id], { kind: 'scale', c: [0, 0], k: 2 }, { copy: false, keepRelations: true });
  expect(spread(solve(run(next, big as OpResult)), oc!.id, 4)).toBeLessThan(1e-7);
});

it('is measured and dimensioned as one distance, drawn between the two curves', () => {
  const next = made(KINDS[0]![1], 2, [20, 80]), [oc] = offsetOf(next), s = solve(next), d = sketchOf(next).constraints.at(-1) as Extract<SketchConstraint, { type: 'distance' }>;
  expect(measure(d, s.geometry)).toBeCloseTo(2, 8);
  expect(smartDimension(s.geometry, [oc!.id], [0, 0])).toMatchObject({ body: { type: 'distance', a: oc!.id }, unit: 'mm' });
  expect(layoutDimension(d, s.geometry, 0.1, [20, 10], 0)?.segments.length).toBeGreaterThan(2);
});

it('its end dragged, without a dimension, is its distance; dragged over the spline it is refused, not drawn on the other side', () => {
  const next = made(KINDS[0]![1], 2, [20, 80]), [oc] = offsetOf(next), d = sketchOf(next).constraints.at(-1)!;
  const free = applyCommand(next, { type: 'removeSketchItems', featureId: 's1', ids: [d.id] }), fixed = applyCommand(free, { type: 'addSketchItems', featureId: 's1', entities: [], constraints: ['p1', 'p2', 'p3', 'p4'].map((p, i) => ({ id: `f${i}`, type: 'fix', point: p })) as never });
  const l = Math.hypot(15, 12), way: P2 = [-12 / l, 15 / l]; // square off the first leg of the spline, from (0, 0)
  const to = (r: number) => solver.solve(sketchOf(fixed), { drag: { points: [{ id: oc!.start, x: way[0] * r, y: way[1] * r }] } });
  const near = to(4);
  expect(near.status).not.toBe('failed');
  expect(spread(near, oc!.id, 4)).toBeLessThan(1e-6);
  const over = to(-3);
  expect([over.status, over.geometry.has(oc!.id)]).toEqual(['failed', false]);
});
