// Trimming and extending splines, and splines as what others are trimmed by and extended to (ADR 0319).
import { beforeAll, describe, expect, it } from 'vitest';
import { applyCommand, createEmptyPart, IdAllocator, idsInUse, resolveSketch, SKETCH_ORIGIN, type Command, type PartDoc, type SketchConstraint, type SketchEntity, type SketchFeature } from '@3db/model';
import { findProfiles, PlaneGcsSolver, type SolvedSketch } from '../src/index';
import { crossingsOf } from '../src/cells';
import { extend, hitsOf, splineCuts, trim, type OpResult } from '../src/ops';
import { endpointTangentOffer } from '../src/interact';
import type { P2, SolvedGeometry } from '../src/types';
import { truth } from './spline-truth';

type Spline = Extract<SolvedGeometry, { type: 'spline' }>;
type Line = Extract<SolvedGeometry, { type: 'line' }>;
let solver: PlaneGcsSolver;
beforeAll(async () => { solver = await PlaneGcsSolver.create(); });

const start = (entities: SketchEntity[], constraints: SketchConstraint[] = []): PartDoc => {
  const doc = applyCommand(createEmptyPart(), { type: 'insertFeature', index: 0, feature: { id: 's1', type: 'sketch', name: '草圖1', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities: [], constraints: [] } } as Command);
  return applyCommand(doc, { type: 'addSketchItems', featureId: 's1', entities, constraints });
};
const sketchOf = (doc: PartDoc) => doc.features.find((f) => f.id === 's1') as SketchFeature;
const ids = (doc: PartDoc) => new IdAllocator(doc.idCounters, idsInUse(doc));
const solve = (doc: PartDoc): SolvedSketch => solver.solve(resolveSketch(sketchOf(doc), doc), { analyze: true });
const run = (doc: PartDoc, r: OpResult): PartDoc => { if ('error' in r) throw new Error(r.error); return applyCommand(doc, { type: 'editSketch', featureId: 's1', ...r.edit }); };
const cutAt = (doc: PartDoc, id: string, p: P2) => trim(sketchOf(doc), solve(doc).geometry, ids(doc), id, p);
const grow = (doc: PartDoc, id: string, p: P2, to?: string) => extend(sketchOf(doc), solve(doc).geometry, ids(doc), id, p, to);
const spline = (s: SolvedSketch, id: string) => s.geometry.get(id) as Spline;
const point = (id: string, x: number, y: number): SketchEntity => ({ id, type: 'point', x, y });
const points = (ps: P2[]) => ps.map((p, i) => point(`p${i + 1}`, ...p));
const names = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);
const line = (id: string, a: P2, b: P2): SketchEntity[] => [point(`${id}a`, ...a), point(`${id}b`, ...b), { id, type: 'line', p1: `${id}a`, p2: `${id}b` }];
const dist = (a: P2, b: P2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const splines = (doc: PartDoc) => sketchOf(doc).entities.filter((e) => e.type === 'spline') as Extract<SketchEntity, { type: 'spline' }>[];
const sound = (doc: PartDoc) => { const s = solve(doc); expect(['under', 'fully']).toContain(s.status); expect([s.conflicting, s.redundant]).toEqual([[], []]); return s; };
/** Every place of `piece` is on `whole` from `from` to `to`, at the same share of the way: the truth is worked out apart from the product. */
const follows = (piece: Spline, whole: Spline, from: number, to: number, tol = 1e-7) => { for (let i = 0; i <= 40; i++) expect(dist(truth(piece, i / 40), truth(whole, from + ((to - from) * i) / 40)), `${i}`).toBeLessThan(tol); };
/** Where the truth crosses x = c, by bisection between two parameters. */
const crossX = (g: Spline, c: number, lo: number, hi: number) => { const s = Math.sign(truth(g, lo)[0] - c); for (let i = 0; i < 80; i++) { const m = (lo + hi) / 2; if ((truth(g, m)[0] - c) * s > 0) lo = m; else hi = m; } return (lo + hi) / 2; };

const ARCH: P2[] = [[0, 0], [5, 12], [15, 12], [20, 0]];
const FIT: P2[] = [[0, 0], [8, 6], [16, 2], [24, 7], [32, 0]];
const arch = (): SketchEntity[] => [...points(ARCH), { id: 'sp1', type: 'spline', points: names(4), bezier: true }];
const fit = (): SketchEntity[] => [...points(FIT), { id: 'sp1', type: 'spline', points: names(5) }];

describe('trim a spline', () => {
  it('cuts one end off a Bézier at a line: the rest is the curve it was, and its new end follows the line', () => {
    const doc = start([...arch(), ...line('l1', [12, -5], [12, 20])], [{ id: 'v', type: 'vertical', a: 'l1' }]), before = spline(solve(doc), 'sp1');
    const next = run(doc, cutAt(doc, 'sp1', truth(before, 0.95))), s = sound(next), g = spline(s, 'sp1'), u = crossX(before, 12, 0, 1);
    expect(splines(next)).toHaveLength(1);
    follows(g, before, 0, u);
    expect(g.pointIds[0]).toBe('p1');
    expect(sketchOf(next).entities.some((e) => ['p2', 'p3', 'p4'].includes(e.id))).toBe(false);
    const end = g.pointIds.at(-1)!;
    expect(sketchOf(next).constraints).toContainEqual(expect.objectContaining({ type: 'pointOnCurve', point: end, curve: 'l1' }));
    // the line moves, and the end with it
    const moved = applyCommand(next, { type: 'addSketchItems', featureId: 's1', entities: [], constraints: [{ id: 'd9', type: 'distanceX', a: SKETCH_ORIGIN, b: 'l1a', value: '9' }] } as Command), m = solve(moved);
    expect((m.geometry.get('l1') as Line).a[0]).toBeCloseTo(9, 7);
    expect(spline(m, 'sp1').points.at(-1)![0]).toBeCloseTo(9, 7);
  });

  it('cuts the start off, and the middle out of a spline through points: the points left are the same ones, and both pieces the curve it was', () => {
    const doc = start([...fit(), ...line('l1', [12, -9], [12, 20]), ...line('l2', [20, -9], [20, 20])], [{ id: 'd1', type: 'distance', a: 'p1', b: 'p2', value: '10' }]), before = spline(solve(doc), 'sp1');
    const [u, v] = [crossX(before, 12, 0.2, 0.6), crossX(before, 20, 0.5, 0.8)];
    const r = cutAt(doc, 'sp1', truth(before, 0.5));
    expect('message' in r && r.message).toMatch(/控制點.*形狀不變/);
    const next = run(doc, r), s = sound(next), [a, b] = [splines(next).find((e) => e.id === 'sp1')!, splines(next).find((e) => e.id !== 'sp1')!];
    follows(spline(s, a.id), before, 0, u);
    follows(spline(s, b.id), before, v, 1);
    expect(a.points).toEqual(expect.arrayContaining(['p1', 'p2']));
    expect(b.points).toEqual(expect.arrayContaining(['p4', 'p5']));
    expect(sketchOf(next).entities.some((e) => e.id === 'p3')).toBe(false);
    expect(sketchOf(next).constraints.some((c) => c.id === 'd1')).toBe(true);
    expect(sketchOf(next).constraints.filter((c) => c.type === 'pointOnCurve').map((c) => (c as { curve: string }).curve).sort()).toEqual(['l1', 'l2']);
    const head = run(doc, cutAt(doc, 'sp1', truth(before, 0.1)));
    follows(spline(sound(head), 'sp1'), before, u, 1);
    expect(sketchOf(head).constraints.some((c) => c.id === 'd1')).toBe(false);
  });

  it('a closed spline becomes an open one, from cut to cut the other way round; with fewer than two crossings it goes', () => {
    const ps: P2[] = [[0, 0], [20, -3], [25, 15], [8, 22], [-6, 12]], e: SketchEntity = { id: 'sp1', type: 'spline', points: names(5), closed: true };
    const doc = start([...points(ps), e, ...line('l1', [10, -20], [10, 40])]), before = spline(solve(doc), 'sp1'), [u, v] = [crossX(before, 10, 0, 0.2), crossX(before, 10, 0.5, 0.7)];
    for (const [click, from, to] of [[0.3, v, u + 1], [0.9, u, v]] as const) {
      const next = run(doc, cutAt(doc, 'sp1', truth(before, click))), g = spline(sound(next), 'sp1');
      expect(g.closed).toBe(false);
      for (let i = 0; i <= 40; i++) expect(dist(truth(g, i / 40), truth(before, (from + ((to - from) * i) / 40) % 1))).toBeLessThan(1e-7);
    }
    const alone = start([...points(ps), e, ...line('l1', [10, -20], [10, 5])]);
    expect(splines(run(alone, cutAt(alone, 'sp1', truth(before, 0.3))))).toEqual([]);
  });

  it('with nothing across it the whole spline goes, a tangent touch being no crossing', () => {
    const doc = start([...arch(), ...line('l1', [-5, 9], [25, 9])]); // the top of the arch is at y = 9
    // beside the touch, not on it: there it would lie on neither side
    const next = run(doc, cutAt(doc, 'sp1', [4, 6]));
    expect(sketchOf(next).entities.map((e) => e.id)).toEqual(['l1a', 'l1b', 'l1']);
    // the corner of a chain of lines that only stands on one
    const roof = start([...points([[0, 0], [10, 5], [20, 0]]), { id: 'sp1', type: 'spline', points: names(3), nurbs: { degree: 1, knots: [0, 1, 2], mults: [2, 1, 2] } }, ...line('l1', [-5, 5], [25, 5])]);
    expect(splines(run(roof, cutAt(roof, 'sp1', [4, 2])))).toEqual([]);
    // a little lower it crosses twice
    const low = start([...arch(), ...line('l1', [-5, 8.99], [25, 8.99])]);
    expect(splines(run(low, cutAt(low, 'sp1', [10, 9])))).toHaveLength(2);
  });

  it('where it goes through a line along that line, level at the crossing, it is cut there', () => {
    const doc = start([...points([[0, -6], [10, 6], [20, -6], [30, 6]]), { id: 'sp1', type: 'spline', points: names(4), bezier: true }, ...line('l1', [-5, 0], [35, 0])]); // y = 48 (t - 1/2)³
    const next = run(doc, cutAt(doc, 'sp1', [27, 3])), end = spline(sound(next), 'sp1').points.at(-1)!;
    expect(dist(end, [15, 0])).toBeLessThan(1e-3); // so flat there that a millionth of a millimetre of height is that far along
  });

  it('a crossing is one, also where two stretches of the curve join and where a closed one comes round', () => {
    const cross = (e: SketchEntity[], a: P2, b: P2) => { const s = solve(start([...e, ...line('l1', a, b)])).geometry; return crossingsOf(s.get('sp1') as Spline, s.get('l1') as Line).length; };
    expect(cross(arch(), [10, -5], [10, 20])).toBe(1);
    expect(cross(fit(), [16, -20], [16, 20])).toBe(1);
    expect(cross([...points([[0, 0], [20, -3], [25, 15], [8, 22], [-6, 12]]), { id: 'sp1', type: 'spline', points: names(5), closed: true }], [-20, -20], [20, 20])).toBe(2);
  });

  it('what is said about the end that goes, goes; the other end keeps its tangency, and a point another line uses stays with its dimensions', () => {
    const doc = start([...points([...ARCH, [30, -24], [-5, -12]]), { id: 'sp1', type: 'spline', points: names(4), bezier: true }, { id: 'l1', type: 'line', p1: 'p4', p2: 'p5' }, { id: 'l2', type: 'line', p1: 'p1', p2: 'p6' }, ...line('l3', [12, -5], [12, 20])],
      [{ id: 'c1', type: 'endpointTangent', a: 'sp1', b: 'l1', aEnd: 'end', bEnd: 'start', opposed: false }, { id: 'c2', type: 'endpointTangent', a: 'l2', b: 'sp1', aEnd: 'start', bEnd: 'start', opposed: true }, { id: 'd1', type: 'distance', a: 'p1', b: 'p4', value: '20' }]);
    const r = cutAt(doc, 'sp1', truth(spline(solve(doc), 'sp1'), 0.9)), next = run(doc, r);
    expect('message' in r && r.message).toMatch(/已移除/);
    expect(sketchOf(next).constraints.map((c) => c.id)).toEqual(expect.arrayContaining(['c2', 'd1']));
    expect(sketchOf(next).constraints.map((c) => c.id)).not.toContain('c1');
    expect(sketchOf(next).entities.map((e) => e.id)).toEqual(expect.arrayContaining(['p4', 'l1']));
    sound(next);
    // the middle out: the tangency of the far end is the second piece's
    const two = start([...sketchOf(doc).entities, ...line('l4', [6, -5], [6, 20])], sketchOf(doc).constraints), out = run(two, cutAt(two, 'sp1', truth(spline(solve(two), 'sp1'), 0.45))), far = splines(out).find((e) => e.id !== 'sp1')!.id;
    expect(sketchOf(out).constraints).toContainEqual(expect.objectContaining({ id: 'c1', a: far, aEnd: 'end' }));
    expect(sketchOf(out).constraints).toContainEqual(expect.objectContaining({ id: 'c2', b: 'sp1', bEnd: 'start' }));
    sound(out);
  });

  it('a cut at the end of a line is that point; one at a point the spline goes through is that one', () => {
    const doc = start([...arch(), ...line('l1', [10, 9], [10, 20]), ...fit().map((e) => ({ ...e, id: `f${e.id}`, ...(e.type === 'spline' ? { points: names(5).map((n) => `f${n}`) } : { x: (e as { x: number }).x + 100 }) }) as SketchEntity), ...line('l2', [116, -20], [116, 20])]);
    const g = solve(doc).geometry, one = run(doc, trim(sketchOf(doc), g, ids(doc), 'sp1', truth(g.get('sp1') as Spline, 0.8)));
    expect(splines(one).find((e) => e.id === 'sp1')!.points.at(-1)).toBe('l1a');
    sound(one);
    const two = run(doc, trim(sketchOf(doc), g, ids(doc), 'fsp1', truth(g.get('fsp1') as Spline, 0.8)));
    expect(splines(two).find((e) => e.id === 'fsp1')!.points.at(-1)).toBe('fp3');
    sound(two);
    // as good as at that point is at that point
    const by = start([...fit(), ...line('l1', [16 + 3e-8, -20], [16 + 3e-8, 20])]);
    expect(splines(run(by, cutAt(by, 'sp1', truth(spline(solve(by), 'sp1'), 0.8))))[0]!.points.at(-1)).toBe('p3');
  });

  it('two splines cut each other; the new end says that it does not follow, and at the end of the other it is that end', () => {
    const doc = start([...arch(), ...points([[10, -5], [12, 4], [8, 12], [11, 20]]).map((e, i) => ({ ...e, id: `q${i}` })), { id: 'sp2', type: 'spline', points: ['q0', 'q1', 'q2', 'q3'] }]), s = solve(doc), [f, g] = [spline(s, 'sp1'), spline(s, 'sp2')];
    const r = trim(sketchOf(doc), s.geometry, ids(doc), 'sp1', truth(f, 0.9)), next = run(doc, r), end = spline(sound(next), 'sp1').points.at(-1)!;
    expect('message' in r && r.message).toMatch(/不會跟著/);
    let best = Infinity; for (let i = 0; i <= 20000; i++) best = Math.min(best, dist(truth(g, i / 20000), end));
    expect(best).toBeLessThan(1e-3);
    const at = start([...arch(), ...points([truth(f, 0.6), [14, 14], [20, 20]]).map((e, i) => ({ ...e, id: `q${i}` })), { id: 'sp2', type: 'spline', points: ['q0', 'q1', 'q2'] }]), t = cutAt(at, 'sp1', truth(f, 0.9));
    expect(t).not.toHaveProperty('message');
    expect(splines(run(at, t)).find((e) => e.id === 'sp1')!.points.at(-1)).toBe('q0');
  });

  it('refuses one that an offset or a linked pattern follows, one on the model, an offset itself, and a place that is no number', () => {
    const doc = start([...arch(), ...line('l1', [12, -5], [12, 20])]), g = solve(doc).geometry, s = sketchOf(doc), p = truth(g.get('sp1') as Spline, 0.9);
    const no = (sketch: Parameters<typeof trim>[0], id = 'sp1', at: P2 = p, geometry = g) => expect(trim(sketch, geometry, ids(doc), id, at)).toHaveProperty('error');
    expect(trim(s, g, ids(doc), 'sp1', p)).not.toHaveProperty('error');
    no(s, 'sp1', [NaN, 0]);
    no({ ...s, entities: [...s.entities, { id: 'oc1', type: 'offsetCurve', source: 'sp1', start: 'l1a', end: 'l1b', side: 1 }] });
    no({ ...s, patterns: [{ id: 'g1', seeds: ['sp1'], spec: {} as never, instances: [] }] });
    no({ ...s, entities: s.entities.map((e) => (e.id === 'sp1' ? { ...e, ref: { kind: 'edge', name: 'x' } } as SketchEntity : e)) });
    no({ ...s, entities: [...s.entities, { id: 'oc1', type: 'offsetCurve', source: 'sp1', start: 'l1a', end: 'l1b', side: 1 }] }, 'oc1', p, new Map([...g, ['oc1', { ...(g.get('sp1') as Spline), offsetOf: 'sp1' }]]));
  });

  it('150 random splines of every kind cut by random lines and circles: what is left is the curve it was, solves, and ends on what cut it', () => {
    let seed = 319, cut = 0, twice = 0;
    const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
    for (let k = 0; k < 150; k++) {
      const size = 1 + rnd() * 100, spot = (): P2 => [(rnd() - 0.5) * size, (rnd() - 0.5) * size], kind = k % 4, n = kind === 0 ? 3 + Math.floor(rnd() * 2) : kind === 2 ? 5 : 3 + Math.floor(rnd() * 5), ps = Array.from({ length: n }, spot);
      const e = { id: 'sp1', type: 'spline', points: names(n), ...(kind === 0 ? { bezier: true } : kind === 1 ? { closed: true } : kind === 2 ? { nurbs: { degree: 3, knots: [0, 0.4 + rnd(), 2], mults: [4, 1, 4], ...(k % 8 === 2 ? { weights: ps.map(() => 0.3 + rnd() * 2) } : {}) } } : {}) } as SketchEntity;
      const c = spot(), doc = start([...points(ps), e, ...line('l1', spot(), spot()), point('c', ...c), { id: 'ci1', type: 'circle', center: 'c', radius: size * (0.1 + rnd() * 0.3) }]);
      const s = solve(doc), whole = spline(s, 'sp1'), click = 0.02 + rnd() * 0.96, r = trim(sketchOf(doc), s.geometry, ids(doc), 'sp1', truth(whole, click)), next = run(doc, r), after = solve(next), left = splines(next).map((x) => spline(after, x.id));
      if (left.length === 0) continue;
      cut++;
      if (left.length === 2) twice++;
      expect(['under', 'fully'], `${k}`).toContain(after.status);
      const N = 4000, dense = Array.from({ length: N + 1 }, (_, i) => truth(whole, i / N)), gap = Math.max(...dense.slice(1).map((p, i) => dist(p, dense[i]!)));
      for (const g of left) for (let i = 0; i <= 20; i++) { const p = truth(g, i / 20); expect(Math.min(...dense.map((q) => dist(p, q))), `${k} ${i}`).toBeLessThan(gap); }
      // the place that was picked is gone
      const picked = truth(whole, click);
      let near = Infinity; for (const g of left) for (let i = 0; i <= N; i++) near = Math.min(near, dist(truth(g, i / N), picked));
      const nearestCut = Math.min(...splineCuts(s.geometry, 'sp1', whole).slice(kind === 1 || kind === 3 ? n : 0).map((p) => dist(p, picked)));
      if (nearestCut > 4 * gap && kind === 0) expect(near, `${k}`).toBeGreaterThan(gap);
      const l = s.geometry.get('l1') as Line, r0 = (s.geometry.get('ci1') as Extract<SolvedGeometry, { type: 'circle' }>).r;
      const on = (p: P2) => Math.min(Math.abs(((l.b[0] - l.a[0]) * (p[1] - l.a[1]) - (l.b[1] - l.a[1]) * (p[0] - l.a[0])) / dist(l.a, l.b)), Math.abs(dist(p, c) - r0));
      for (const g of left) for (const end of [0, -1]) { const id = g.pointIds.at(end)!; if (!names(n).includes(id)) expect(on(g.points.at(end)!), `${k}`).toBeLessThan(1e-7); }
    }
    expect(cut).toBeGreaterThan(80);
    expect(twice).toBeGreaterThan(20);
  });
});

describe('lines, arcs and circles meet splines', () => {
  it('a line is cut by a spline; where the spline ends on it the two share that end, without over-defining', () => {
    const doc = start([...arch(), ...line('l1', [-5, 5], [25, 5])]), s = solve(doc), r = cutAt(doc, 'l1', [10, 5]), next = run(doc, r), after = sound(next);
    expect('message' in r && r.message).toMatch(/不會跟著/);
    expect(sketchOf(next).entities.filter((e) => e.type === 'line')).toHaveLength(2);
    const x = (after.geometry.get('l1') as Line).b; let best = Infinity; for (let i = 0; i <= 20000; i++) best = Math.min(best, dist(truth(spline(s, 'sp1'), i / 20000), x));
    expect(best).toBeLessThan(1e-3);

    const joined = start([...arch(), ...line('l1', [-5, 0], [25, 0])], [{ id: 'c1', type: 'pointOnCurve', point: 'p1', curve: 'l1' }, { id: 'c2', type: 'pointOnCurve', point: 'p4', curve: 'l1' }]);
    const one = run(joined, cutAt(joined, 'l1', [-3, 0])), two = run(one, cutAt(one, 'l1', [23, 0]));
    expect(sketchOf(two).entities.find((e) => e.id === 'l1')).toMatchObject({ p1: 'p1', p2: 'p4' });
    const closed = sound(two);
    expect(findProfiles(sketchOf(two), closed).regions).toHaveLength(1);
    expect(sketchOf(two).constraints).toEqual([]);
    sound(run(joined, cutAt(joined, 'l1', [10, 0]))); // the middle: the second piece keeps in line with the first by the relation of p4
  });

  it('an arc and a circle too', () => {
    const doc = start([...arch(), point('c', 10, 0), { id: 'ci1', type: 'circle', center: 'c', radius: 10 }], [{ id: 'c1', type: 'pointOnCurve', point: 'p1', curve: 'ci1' }, { id: 'c2', type: 'pointOnCurve', point: 'p4', curve: 'ci1' }]);
    const next = run(doc, cutAt(doc, 'ci1', [10, -10])), arc = sketchOf(next).entities.find((e) => e.type === 'arc')!;
    expect(arc).toMatchObject({ start: 'p4', end: 'p1' });
    sound(next);
    const across = start([...arch(), point('c', 0, 0), point('s', 15, 0), point('t', 0, 15), { id: 'A', type: 'arc', center: 'c', start: 's', end: 't' }]), cut = run(across, cutAt(across, 'A', [0.5, 14.99]));
    const e = (sound(cut).geometry.get('A') as Extract<SolvedGeometry, { type: 'arc' }>).a1;
    expect(e).toBeGreaterThan(0.1); expect(e).toBeLessThan(Math.PI / 2 - 0.1);
  });

  it('a line is extended to a spline, not to where a spline would have gone on', () => {
    const doc = start([...arch(), ...line('l1', [-9, 5], [-4, 5]), ...line('l2', [-9, -1], [-4, -1])]), r = grow(doc, 'l1', [-4, 5]), next = run(doc, r);
    expect('message' in r && r.message).toMatch(/延伸.*不會跟著/);
    const x = (sound(next).geometry.get('l1') as Line).b, g = spline(solve(doc), 'sp1'); let best = Infinity; for (let i = 0; i <= 20000; i++) best = Math.min(best, dist(truth(g, i / 20000), x));
    expect(best).toBeLessThan(1e-3); expect(x[0]).toBeLessThan(5); expect(x[1]).toBeCloseTo(5, 9);
    expect(grow(doc, 'l2', [-4, -1])).toHaveProperty('error');
  });

  it('a line and a spline in one place: the line stands for both, since an end can be held on it', () => {
    const doc = start([...arch(), ...line('l1', [-5, 5], [25, 5])]), g = solve(doc).geometry, at = hitsOf(g, 'l1', g.get('l1') as Line, false)[0]!.at;
    const both = new Map<string, SolvedGeometry>([...g, ['l9', { type: 'line', a: [at[0], -9], b: [at[0], 19], p1: 'x', p2: 'y', construction: false }]]), hits = hitsOf(both, 'l1', g.get('l1') as Line, false);
    expect(hits.map((h) => h.other)).toEqual(['l9', 'sp1']);
  });
});

describe('extend a spline', () => {
  /** How far the new line leans from the tangent of the truth at that end. */
  const lean = (g: Spline, l: Line, atEnd: boolean) => { const h = 1e-6, [p, q] = atEnd ? [truth(g, 1 - h), truth(g, 1)] : [truth(g, h), truth(g, 0)], [a, b] = [[q[0] - p[0], q[1] - p[1]], [l.b[0] - l.a[0], l.b[1] - l.a[1]]] as [P2, P2]; return Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1])); };
  const added = (doc: PartDoc, next: PartDoc) => sketchOf(next).entities.find((e) => e.type === 'line' && !sketchOf(doc).entities.some((x) => x.id === e.id))!.id;

  it('either end of either kind goes on straight along its tangent, and nothing of the spline changes', () => {
    for (const [make, wall] of [[arch, [-6, 26]], [fit, [-6, 38]]] as const) for (const atEnd of [false, true]) {
      const x = wall[atEnd ? 1 : 0]!, doc = start([...make(), ...line('l1', [x, -60], [x, 60])]), before = spline(solve(doc), 'sp1'), r = grow(doc, 'sp1', truth(before, atEnd ? 0.98 : 0.02)), next = run(doc, r), s = sound(next), l = s.geometry.get(added(doc, next)) as Line;
      expect(splines(next)).toEqual(splines(doc));
      for (const id of before.pointIds) expect(s.geometry.get(id)).toEqual(solve(doc).geometry.get(id));
      expect(l.a).toEqual(truth(before, atEnd ? 1 : 0));
      expect(l.b[0]).toBeCloseTo(x, 8);
      expect(lean(before, l, atEnd)).toBeLessThan(1e-5);
      // the relation is the one the panel would add to the two
      const held = sketchOf(next).constraints.find((c) => c.type === 'endpointTangent');
      expect(held === undefined).toBe(make === fit);
      if (held) expect(held).toMatchObject(endpointTangentOffer(s.geometry, 'sp1', added(doc, next))!);
      // it stays tangent, and on the wall, when the end of the spline is moved
      const id = atEnd ? before.pointIds.at(-1)! : before.pointIds[0]!, moved = solver.solve(resolveSketch(sketchOf(next), next), { drag: { points: [{ id, x: before.points.at(atEnd ? -1 : 0)![0] + 1, y: 3 }] } }), m = moved.geometry.get(added(doc, next)) as Line;
      expect(dist(m.a, l.a)).toBeGreaterThan(1);
      expect(lean(spline(moved, 'sp1'), m, atEnd)).toBeLessThan(1e-5);
      expect(Math.abs(m.b[0] - (moved.geometry.get('l1') as Line).a[0])).toBeLessThan(60);
    }
  });

  it('goes to the nearest curve in the way or to the chosen one; says why it cannot', () => {
    const doc = start([...arch(), ...line('l1', [22, -60], [22, 60]), ...line('l2', [26, -60], [26, 60]), ...line('l3', [-9, -60], [-9, 60])]);
    const to = (b?: string) => { const n = run(doc, grow(doc, 'sp1', [19.9, 0.2], b)); return (sound(n).geometry.get(added(doc, n)) as Line).b[0]; };
    expect(to()).toBeCloseTo(22, 8);
    expect(to('l2')).toBeCloseTo(26, 8);
    expect(grow(doc, 'sp1', [19.9, 0.2], 'l3')).toMatchObject({ error: expect.stringContaining('不在這個方向') });
    const once = run(doc, grow(doc, 'sp1', [19.9, 0.2]));
    expect(grow(once, 'sp1', [19.9, 0.2])).toMatchObject({ error: expect.stringContaining('重疊') });
    const alone = start(arch());
    expect(grow(alone, 'sp1', [20, 0])).toMatchObject({ error: expect.stringContaining('沒有可以延伸') });
    expect(grow(alone, 'sp1', [NaN, 0])).toHaveProperty('error');
    const ring = start([...points(FIT), { id: 'sp1', type: 'spline', points: names(5), closed: true }]);
    expect(grow(ring, 'sp1', [0, 0])).toMatchObject({ error: expect.stringContaining('封閉') });
    const bare = start([...points([[0, 0], [5, 5], [9, 0], [9, 0]]), { id: 'sp1', type: 'spline', points: names(4) }, ...line('l1', [22, -60], [22, 60])]);
    expect(grow(bare, 'sp1', [9, 0])).toMatchObject({ error: expect.stringContaining('切線方向') });
  });

  it('to another spline; and what was extended can be trimmed back at the line it met', () => {
    const doc = start([...arch(), ...points([[24, -40], [27, 0], [24, 30]]).map((e, i) => ({ ...e, id: `q${i}` })), { id: 'sp2', type: 'spline', points: ['q0', 'q1', 'q2'] }]), r = grow(doc, 'sp1', [20, 0]);
    expect('message' in r && r.message).toMatch(/切線.*不會跟著/);
    sound(run(doc, r));
    const wall = start([...arch(), ...line('l1', [26, -60], [26, 60]), ...line('l2', [23, -60], [23, 60])]), long = run(wall, grow(wall, 'sp1', [20, 0], 'l1')), id = added(wall, long);
    const back = run(long, cutAt(long, id, [25.9, (solve(long).geometry.get(id) as Line).b[1]])), l = sound(back).geometry.get(id) as Line;
    expect(l.a).toEqual([20, 0]); expect(l.b[0]).toBeCloseTo(23, 8);
    // and the spline can be trimmed where the line that goes on from it does not count as crossing it
    expect(splines(run(long, cutAt(long, 'sp1', [10, 9])))).toEqual([]);
  });
});

it('80 random pairs of splines through one place: that crossing is found from both sides', () => {
  let seed = 77; const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const g = (ps: P2[], k: number): Spline => ({ type: 'spline', points: ps, closed: k % 3 === 1, ...(k % 3 === 2 && ps.length < 5 ? { bezier: true } : {}), pointIds: [], construction: false });
  for (let k = 0; k < 80; k++) {
    const some = () => Array.from({ length: 4 + Math.floor(rnd() * 4) }, (): P2 => [rnd() * 50, rnd() * 50]), a = g(some(), k), b0 = g(some(), k + 1), [p, q] = [truth(a, 0.1 + rnd() * 0.8), truth(b0, 0.1 + rnd() * 0.8)];
    const b = { ...b0, points: b0.points.map(([x, y]): P2 => [x + p[0] - q[0], y + p[1] - q[1]]) };
    for (const [m, n] of [[a, b], [b, a]] as const) {
      const at = crossingsOf(m, n);
      expect(Math.min(...at.map((c) => dist(c.at, p))), `${k}`).toBeLessThan(1e-7);
      expect(at.length).toBe(crossingsOf(n, m).length);
    }
  }
});
