import { applyCommand, createEmptyPart, parsePart, SCHEMA_VERSION, serializePart, type SketchConstraint, type SketchEntity, type SketchFeature, type SplineNurbs } from '@3db/model';
import { PlaneGcsSolver, type SolvedGeometry, type SolvedSketch } from '@3db/sketch';
import { applicableRelations, sameRelation } from '@3db/sketch/interact';
import { brokenJoin } from '../src/curvatureJoin';
import { beforeAll, describe, expect, it } from 'vitest';
import { endShape } from '../../../tests/support/curvature';

let solver: PlaneGcsSolver;
beforeAll(async () => { solver = await PlaneGcsSolver.create(); });

type End = 'start' | 'end';
const P = (id: string, x: number, y: number): SketchEntity => ({ id, type: 'point', x, y });
const sk = (entities: SketchEntity[], constraints: SketchConstraint[]): SketchFeature => ({ id: 'sk', type: 'sketch', name: 's', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities, constraints });
const fix = (...ids: string[]): SketchConstraint[] => ids.map((p) => ({ id: `f${p}`, type: 'fix', point: p }));
const g2 = (id: string, a: string, aEnd: End, b: string, bEnd: End): SketchConstraint => ({ id, type: 'endpointCurvature', a, b, aEnd, bEnd });
const g1 = (id: string, a: string, aEnd: End, b: string, bEnd: End): SketchConstraint => ({ id, type: 'endpointTangent', a, b, aEnd, bEnd, opposed: false });
const rng = (n: number) => { let s = n * 7919; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; };
const xy = (r: SolvedSketch, id: string) => { const g = r.geometry.get(id); if (g?.type !== 'point') throw new Error(id); return g.p; };

/** Joined, running on (not back) and of one curvature, measured from points of the two curves; `size` is that of the figure. */
function smooth(r: SolvedSketch, a: string, aEnd: End, b: string, bEnd: End, size = 10, tol = 1e-6) {
  expect(['under', 'fully']).toContain(r.status);
  expect(r.redundant).toEqual([]);
  const [x, y] = [endShape(r.geometry.get(a)!, aEnd), endShape(r.geometry.get(b)!, bEnd)];
  expect(Math.hypot(x.p[0] - y.p[0], x.p[1] - y.p[1])).toBeLessThan(1e-8 * size);
  expect(Math.hypot(x.dir[0] + y.dir[0], x.dir[1] + y.dir[1])).toBeLessThan(1e-7);
  // the curvatures alike; or, at a handle so short that the solver's own accuracy shows in them, the pole that decides it within 1e-7 mm of its place
  const off = Math.hypot(x.k[0] - y.k[0], x.k[1] - y.k[1]), handles = [a, b].flatMap((id, i) => { const g = r.geometry.get(id)!, [p, q] = g.type === 'spline' ? (i === 0 ? aEnd : bEnd) === 'start' ? g.points : [g.points.at(-1)!, g.points.at(-2)!] : []; return p && q ? [Math.hypot(p[0] - q[0], p[1] - q[1])] : []; });
  if (!(off * Math.min(...handles) ** 2 < 1e-7 && Math.min(...handles) < 0.01 * size)) expect(off / Math.max(1 / size, Math.hypot(...x.k))).toBeLessThan(tol);
}

const arcAndCurve = (R: number, h: number): SketchFeature => sk(
  [P('c', 0, 10), P('s', -8, 4), P('o', 0, 0), P('p1', 4, 0), P('p2', 8, h), P('p3', 14, 3), { id: 'a', type: 'arc', center: 'c', start: 's', end: 'o' }, { id: 'b', type: 'spline', points: ['o', 'p1', 'p2', 'p3'], bezier: true }],
  [...fix('o', 'p2', 'p3'), { id: 'v', type: 'vertical', a: 'o', b: 'c' }, { id: 'r', type: 'radius', circle: 'a', value: String(R) }, g2('g', 'a', 'end', 'b', 'start')]);

describe('curves that meet with equal curvature (ADR 0317)', () => {
  it.each(['bezier', 'nurbs', 'arc', 'line'] as const)('joins 100 random curves to a %s, and takes one freedom more than tangency', (other) => {
    for (let n = 1; n <= 100; n++) {
      const r = rng(n + other.length * 1000), turn = r() * 6.28, size = 10 ** (r() * 2), ents: SketchEntity[] = [];
      let k = 0;
      const pt = (x: number, y: number) => { const id = `p${++k}`; ents.push(P(id, size * (x * Math.cos(turn) - y * Math.sin(turn)) + 3, size * (x * Math.sin(turn) + y * Math.cos(turn)) - 2)); return id; };
      const o = pt(0, 0), poles = (side: number, count: number) => [o, ...Array.from({ length: count - 1 }, (_, i) => pt(side * (i + 0.6 + 0.8 * r()), (r() - 0.5) * 2 * (i + 0.4)))];
      ents.push({ id: 'b', type: 'spline', points: poles(1, 3 + Math.floor(r() * 2)), bezier: true });
      const flip = r() < 0.5;
      let aEnd: End = flip ? 'start' : 'end';
      const held: string[] = [];
      if (other === 'line') { const q = pt(-2 - r(), r() - 0.5); ents.push({ id: 'a', type: 'line', p1: flip ? o : q, p2: flip ? q : o }); held.push(q); }
      else if (other === 'arc') { const R = 0.7 + r() * 3, up = flip ? -1 : 1, c = pt(0.2 * r(), up * R), q = pt(-R * 0.8, up * R * 0.4); ents.push({ id: 'a', type: 'arc', center: c, ...(up > 0 ? { start: q, end: o } : { start: o, end: q }) }); held.push(c); }
      else {
        const c = other === 'nurbs' ? 5 + Math.floor(r() * 3) : 3 + Math.floor(r() * 2), left = poles(-1, c);
        const nurbs: SplineNurbs = { degree: 3, knots: [0, ...Array.from({ length: c - 4 }, (_, i) => i + 0.6 + r() * 0.8), c - 3], mults: [4, ...Array<number>(Math.max(0, c - 4)).fill(1), 4], weights: Array.from({ length: c }, () => 0.6 + r()) };
        ents.push({ id: 'a', type: 'spline', points: flip ? left : [...left].reverse(), ...(other === 'nurbs' ? { nurbs } : { bezier: true }) });
        held.push(...left.slice(1));
      }
      for (const more of [[], fix(...held)]) {
        const base = solver.solve(sk(ents, [...fix(o), ...more, g1('g', 'a', aEnd, 'b', 'start')])), got = solver.solve(sk(ents, [...fix(o), ...more, g2('g', 'a', aEnd, 'b', 'start')]));
        smooth(got, 'a', aEnd, 'b', 'start', size);
        expect(got.dof).toBe(base.dof - 1);
      }
    }
  });

  it('follows the radius of the arc: with the third pole held at height h the handle is √(2/3 · h · R)', () => {
    for (const h of [0.5, 2, 5]) for (const R of [10, 25, 4, 60]) {
      const r = solver.solve(arcAndCurve(R, h));
      smooth(r, 'a', 'end', 'b', 'start');
      expect(Math.abs(xy(r, 'p1')[0])).toBeCloseTo(Math.sqrt((2 / 3) * h * R), 7);
      expect(xy(r, 'p2')).toEqual([8, h]);
    }
  });

  it('is kept while a pole is dragged, which stays under the cursor', () => {
    for (let n = 1; n <= 20; n++) {
      const r = rng(n), arc = n % 2 === 0, who = ['p1', 'p2', arc ? 's' : 'q2'][n % 3]!;
      const f = sk([P('c', 0, 10), P('s', -8, 4), P('o', 0, 0), P('p1', 4, 0), P('p2', 8, 1 + r() * 3), P('p3', 14, 3), P('q1', -3, 0), P('q2', -7, 2), P('q3', -9, 5),
        arc ? { id: 'a', type: 'arc', center: 'c', start: 's', end: 'o' } : { id: 'a', type: 'spline', points: ['q3', 'q2', 'q1', 'o'], bezier: true }, { id: 'b', type: 'spline', points: ['o', 'p1', 'p2', 'p3'], bezier: true }], [...fix('o'), g2('g', 'a', 'end', 'b', 'start')]);
      let last = solver.solve(f);
      const from = xy(last, who), by = [(r() - 0.5) * 16, (r() - 0.5) * 16];
      for (let k = 1; k <= 25; k++) {
        const x = from[0] + (by[0]! * k) / 25, y = from[1] + (by[1]! * k) / 25;
        last = solver.solve(f, { initial: { points: [...last.geometry].flatMap(([id, g]) => (g.type === 'point' ? [{ id, x: g.p[0], y: g.p[1] }] : [])) }, drag: { points: [{ id: who, x, y }] } });
        smooth(last, 'a', 'end', 'b', 'start');
        expect(Math.hypot(xy(last, who)[0] - x, xy(last, who)[1] - y)).toBeLessThan(1e-6);
      }
    }
  });

  it('a pole dragged through where its curve is straight takes the other curve along, whose handle stays as long as it was', () => {
    const f = sk([P('o', 0, 0), P('p1', 4, 0), P('p2', 8, 3), P('p3', 14, 3), P('q1', -3, 0), P('q2', -7, 2), P('q3', -9, 5), { id: 'a', type: 'spline', points: ['q3', 'q2', 'q1', 'o'], bezier: true }, { id: 'b', type: 'spline', points: ['o', 'p1', 'p2', 'p3'], bezier: true }], [...fix('o'), g2('g', 'a', 'end', 'b', 'start')]);
    for (const [who, at, handle] of [['p2', [8, 3], 'q1'], ['q2', [-7, 2], 'p1']] as const) {
      let last = solver.solve(f);
      const long = Math.hypot(...xy(last, handle));
      for (let y = 3; y >= -3; y -= 0.25) {
        last = solver.solve(f, { initial: { points: [...last.geometry].flatMap(([id, g]) => (g.type === 'point' ? [{ id, x: g.p[0], y: g.p[1] }] : [])) }, drag: { points: [{ id: who, x: at[0], y }] } });
        smooth(last, 'a', 'end', 'b', 'start');
        expect(xy(last, who)[1]).toBeCloseTo(y, 6);
        expect(Math.hypot(...xy(last, handle)) / long).toBeGreaterThan(0.9);
        expect(Math.hypot(...xy(last, handle)) / long).toBeLessThan(1.1);
      }
    }
  });

  it('one cubic between two curves, joined so at both ends: found nearly always, and never a wrong or folded answer', () => {
    let solved = 0;
    for (let n = 1; n <= 400; n++) {
      const r = rng(n), r1 = 4 + r() * 10, r2 = 4 + r() * 10, d = 12 + r() * 10, s = r() < 0.5 ? 1 : -1, line = r() < 0.3, zEnd: End = line || s > 0 ? 'start' : 'end';
      const got = solver.solve(sk([P('c', 0, r1), P('s', -r1, r1), P('o', 0, 0), P('p1', 4, 0), P('p2', 8, 1), P('e', d, 4), P('m', d + 1, 4 + s * r2), P('z', d + r2, 4 + s * r2 * 0.9), { id: 'a', type: 'arc', center: 'c', start: 's', end: 'o' },
        line ? { id: 'z1', type: 'line', p1: 'e', p2: 'z' } : { id: 'z1', type: 'arc', center: 'm', ...(s > 0 ? { start: 'e', end: 'z' } : { start: 'z', end: 'e' }) }, { id: 'b', type: 'spline', points: ['o', 'p1', 'p2', 'e'], bezier: true }],
      [...fix('o', 'c'), g2('g', 'a', 'end', 'b', 'start'), g2('h', 'z1', zEnd, 'b', 'end')]));
      if (got.status === 'failed') { expect(got.message).toBeTruthy(); continue; }
      solved++;
      expect(got.geometry.get('z1')).toSatisfy((g: SolvedGeometry) => g.type === 'line' || (g.type === 'arc' && g.r > 0.1));
      smooth(got, 'a', 'end', 'b', 'start');
      smooth(got, 'z1', zEnd, 'b', 'end');
    }
    expect(solved).toBeGreaterThanOrEqual(390);
  });

  it('says so when the curves would turn back on each other', () => {
    // every pole held, both handles on the same side of the join, equal curvature: tangent and yet a point
    const f = sk([P('o', 0, 0), P('p1', 4, 0), P('p2', 8, 2), P('p3', 12, 5), P('q1', 4, 0), P('q2', 8, 2), P('q3', 12, -5), { id: 'a', type: 'spline', points: ['o', 'q1', 'q2', 'q3'], bezier: true }, { id: 'b', type: 'spline', points: ['o', 'p1', 'p2', 'p3'], bezier: true }],
      [...fix('o', 'p1', 'p2', 'p3', 'q1', 'q3'), { id: 'x', type: 'vertical', a: 'q2', b: 'p2' }, g2('g', 'a', 'start', 'b', 'start')]);
    const r = solver.solve({ ...f, constraints: f.constraints.filter((c) => c.id !== 'fq1') });
    if (r.status !== 'failed') smooth(r, 'a', 'start', 'b', 'start');
    const none = solver.solve({ ...f, constraints: [...fix('o', 'p1', 'p2', 'p3', 'q3'), { id: 'x', type: 'distanceX', a: 'o', b: 'q1', value: '4' }, g2('g', 'a', 'start', 'b', 'start')] });
    expect(none.status).toBe('failed');
    expect(none.message).toMatch(/折返/);
  });

  it('an arc or a handle shrunk to a point is no join, though every relation then holds', () => {
    const arc = (r: number): SolvedGeometry => ({ type: 'arc', c: [0, r], r, a0: Math.PI, a1: -Math.PI / 2, center: 'c', start: 's', end: 'o', construction: false });
    const curve = (l: number): SolvedGeometry => ({ type: 'spline', bezier: true, points: [[0, 0], [l, 0], [8, 2], [12, 5]], closed: false, pointIds: ['o', 'p1', 'p2', 'p3'], construction: false });
    const why = (a: SolvedGeometry, b: SolvedGeometry) => brokenJoin([g2('g', 'a', 'end', 'b', 'start')], new Map([['a', a], ['b', b]]));
    expect([why(arc(6), curve(4)), why(arc(0), curve(4)), why(arc(-1e-9), curve(4)), why(arc(6), curve(1e-6)), why(arc(6), curve(-4))]).toEqual([null, 'gone', 'gone', 'gone', 'folded']);
    // that the solver asks it: the random joins at both ends above, where an arc of a free radius went to nought and the sketch was called solved
  });

  it('stands beside a tangency or a coincidence said on its own without repeating it', () => {
    const f = arcAndCurve(10, 2), one = solver.solve(f);
    for (const more of [g1('t', 'a', 'end', 'b', 'start'), g1('t', 'b', 'start', 'a', 'end')]) {
      const two = solver.solve({ ...f, constraints: [...f.constraints, more] });
      smooth(two, 'a', 'end', 'b', 'start');
      expect(two.dof).toBe(one.dof);
    }
    const apart = sk([...f.entities, P('o2', 1, 1)].map((e) => (e.id === 'b' && e.type === 'spline' ? { ...e, points: ['o2', 'p1', 'p2', 'p3'] } : e)), f.constraints);
    for (const c of [apart.constraints, [...apart.constraints, { id: 'co', type: 'coincident', a: 'o', b: 'o2' } as SketchConstraint]]) {
      const r = solver.solve({ ...apart, constraints: c });
      smooth(r, 'a', 'end', 'b', 'start');
      expect(r.dof).toBe(one.dof);
    }
  });

  it('a straight end may face a straight end', () => {
    const r = solver.solve(sk([P('o', 0, 0), P('p1', 4, 0), P('p2', 8, 2), P('p3', 12, 5), P('q1', -3, 0), P('q2', -7, 0), P('q3', -9, 5), { id: 'a', type: 'spline', points: ['o', 'q1', 'q2', 'q3'], bezier: true }, { id: 'b', type: 'spline', points: ['o', 'p1', 'p2', 'p3'], bezier: true }],
      [...fix('o', 'q1', 'q2', 'q3', 'p3'), g2('g', 'a', 'start', 'b', 'start')]));
    smooth(r, 'a', 'start', 'b', 'start');
    expect(xy(r, 'p2')[1]).toBeCloseTo(0, 8);
  });

  it('is offered for a curve of poles beside a line, an arc or another, not for a spline through points; the file keeps it', () => {
    const f = arcAndCurve(10, 2), free = { ...f, constraints: f.constraints.slice(0, -1) }, offer = (s: SketchFeature) => applicableRelations(solver.solve(s).geometry, ['a', 'b'], s).filter((r) => r.type.startsWith('endpoint'));
    expect(offer(free).map((r) => r.type)).toEqual(['endpointTangent', 'endpointCurvature']);
    expect(offer(free)[1]).toEqual({ type: 'endpointCurvature', a: 'a', b: 'b', aEnd: 'end', bEnd: 'start' });
    const as = (form: object): SketchFeature => ({ ...free, entities: free.entities.map((e) => (e.id === 'b' ? ({ id: 'b', type: 'spline', points: ['o', 'p1', 'p2', 'p3'], ...form } as SketchEntity) : e)) });
    const nurbs = (degree: number, inner: number[]) => ({ nurbs: { degree, knots: [0, ...inner, 9], mults: [degree + 1, ...inner.map(() => 1), degree + 1] } });
    expect(offer(as({}))).toEqual([]);
    expect(offer(as(nurbs(1, [2, 5]))).map((r) => r.type)).toEqual(['endpointTangent']);
    expect(offer(as(nurbs(2, [3]))).map((r) => r.type)).toEqual(['endpointTangent', 'endpointCurvature']);
    const put = (s: SketchFeature) => applyCommand(createEmptyPart(), { type: 'insertFeature', index: 0, feature: s });
    // what is offered is taken: a spline of poles with knots was offered the tangency and then refused it
    for (const c of [g1('g', 'a', 'end', 'b', 'start'), g2('g', 'a', 'end', 'b', 'start')]) { const s = { ...as(nurbs(2, [3])), constraints: [...free.constraints, c] }; put(s); expect(['under', 'fully']).toContain(solver.solve(s).status); }
    const doc = put(f);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(101);
    expect(parsePart(serializePart(doc)).features[0]).toEqual(doc.features[0]);
    // the two ends of one curve are two relations; a file made elsewhere is refused by the solver as well
    expect(sameRelation(g2('g', 'a', 'end', 'b', 'start'), g2('h', 'a', 'end', 'b', 'start'))).toBe(true);
    expect(sameRelation(g2('g', 'a', 'end', 'b', 'start'), g2('h', 'a', 'start', 'b', 'end'))).toBe(false);
    expect(solver.solve({ ...as(nurbs(1, [2, 5])), constraints: f.constraints })).toMatchObject({ status: 'failed', message: expect.stringMatching(/控制點/) });
    for (const bad of [as({}), as(nurbs(1, [2, 5]))]) expect(() => put({ ...bad, constraints: f.constraints })).toThrow();
    expect(() => put({ ...f, constraints: [...free.constraints, { ...g2('g', 'a', 'end', 'b', 'start'), bEnd: 'middle' } as never] })).toThrow();
    expect(() => put({ ...f, entities: [...f.entities, { id: 'l', type: 'line', p1: 'o', p2: 'p3' }], constraints: [...free.constraints, g2('g', 'a', 'end', 'l', 'start')] })).toThrow(/控制點/);
  });
});
