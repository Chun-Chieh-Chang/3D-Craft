// Bosses and cuts of the areas between crossing curves (ADR 0316), in the whole model: the solver, the rebuild, the file.
import { beforeAll, describe, expect, it } from 'vitest';
import { applyCommand, SCHEMA_VERSION, type Feature, type PartDoc, type SketchCell, type SketchFeature } from '@3db/model';
import { readPartFile, writePartFile } from '@3db/io';
import { Kernel, type Frame, type Region } from '@3db/kernel';
import { Arrangement, PlaneGcsSolver } from '@3db/sketch';
import { Regenerator, type RebuildResult } from '@3db/regen';
import { geometryOf, randomShapes, sketchOf } from '../support/randomCurves';
import { build, circle, extrude, front, line, rectangle, revolve, sketch, sketchText, statuses } from './builders';

let kernel: Kernel, solver: PlaneGcsSolver;
beforeAll(async () => { [kernel, solver] = await Promise.all([Kernel.load(), PlaneGcsSolver.create()]); });
const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const rebuild = (doc: PartDoc) => new Regenerator(kernel, solver, new Map()).rebuild(doc);
const volume = (r: RebuildResult) => r.bodies.reduce((v, b) => v + kernel.massProps(b.shape).volume, 0);
const said = (r: RebuildResult) => statuses(r).filter((s) => !s.endsWith('=ok')).join(' ');
/** The areas of a sketch of the model that hold these points. */
const cells = (doc: PartDoc, id: string, ...at: [number, number][]): SketchCell[] => {
  const s = doc.features.find((f) => f.id === id) as SketchFeature, a = new Arrangement(s, solver.solve(s).geometry);
  return at.map((p) => a.cells.find((_, i) => a.holds(i, p))!.key);
};
const choose = (doc: PartDoc, featureId: string, list: SketchCell[]) => applyCommand(doc, { type: 'setCells', featureId, cells: list });
const boss = (id = 'e', s = 's') => extrude(id, s, 'boss', { type: 'blind', depth: '10' });
const lens = 2 * 100 * Math.acos(0.5) - 5 * Math.sqrt(300);
const two = () => build(sketch('s', front, circle('a', 0, 0, 10), circle('b', 10, 0, 10)), boss());
const divided = () => build(sketch('s', front, rectangle('r', 0, 0, 40, 20), line('d', 10, -5, 10, 25)), boss());

describe('areas between crossing curves in a part', () => {
  // 60 of them, 844 solids, were run once for ADR 0316: all valid, the worst area off by 2.1e-6
  it('16 random sketches: every area and some together are valid solids of their area', () => {
    const live = kernel.liveShapes;
    let [n, worst] = [0, 0];
    for (let seed = 201; seed <= 216; seed++) {
      const g = geometryOf(randomShapes(seed, 3 + (seed % 5))), a = new Arrangement(sketchOf(g), g), pairs = a.cells.flatMap((_, i) => (i ? [[i - 1, i]] : []));
      for (const list of [...a.cells.map((_, i) => [i]), ...pairs]) {
        const got = a.regionsOf(list), want = list.reduce((x, i) => x + a.cells[i]!.area, 0);
        if ('problem' in got || want < 0.01) continue;
        const { shape } = kernel.extrude(XY, got.regions as Region[], [0, 0, 10]), valid = kernel.check(shape).valid, v = kernel.massPropsExact(shape).volume;
        kernel.release(shape);
        expect(valid, `seed ${seed} areas ${list}`).toBe(true);
        worst = Math.max(worst, Math.abs(v / 10 - want) / Math.max(1, want));
        n++;
      }
    }
    console.log(`${n} solids, worst ${worst.toExponential(1)}`);
    expect(n).toBeGreaterThan(150);
    expect(worst).toBeLessThan(2e-5);
    expect(kernel.liveShapes).toBe(live);
  }, 300_000);

  it('the lens of two circles, a moon, both; and all of the sketch again', () => {
    const doc = two();
    const of = (...at: [number, number][]) => { const r = rebuild(choose(doc, 'e', cells(doc, 's', ...at))); expect(said(r)).toBe(''); return volume(r); };
    expect(of([5, 0])).toBeCloseTo(10 * lens, 6);
    expect(of([-5, 0])).toBeCloseTo(10 * (100 * Math.PI - lens), 6);
    expect(of([5, 0], [-5, 0])).toBeCloseTo(1000 * Math.PI, 6);
    const chosen = choose(doc, 'e', cells(doc, 's', [5, 0]));
    expect(applyCommand(chosen, { type: 'setCells', featureId: 'e', cells: null })).toEqual(doc);
    expect(applyCommand(chosen, { type: 'setContours', featureId: 'e', contours: null })).toEqual(doc);
  });

  it('a sketch that could not be used says how many areas there are; choosing one makes it work', () => {
    const doc = build(sketch('s', front, rectangle('r', 0, 0, 40, 20), line('d', 0, 0, 40, 20), line('x', 60, 0, 70, 5)), boss());
    expect(said(rebuild(doc))).toMatch(/2 個區域/);
    const r = rebuild(choose(doc, 'e', cells(doc, 's', [30, 5])));
    expect([said(r), Math.round(volume(r) * 1e6) / 1e6]).toEqual(['', 4000]);
    // no areas, no advice
    expect(said(rebuild(build(sketch('s', front, line('x', 0, 0, 10, 5)), boss())))).not.toMatch(/區域/);
    expect(said(rebuild(build(sketch('s', front, line('x', 0, 0, 10, 5), sketchText('t', 0, 20, 'A')), boss())))).not.toMatch(/區域/);
  });

  it('follows the sketch, and stops when it cannot tell', () => {
    const doc = choose(divided(), 'e', cells(divided(), 's', [5, 10]));
    expect(volume(rebuild(doc))).toBeCloseTo(2000, 6);
    // the divider moved: the coordinates of its ends and of what pins them
    const move = (x: number) => JSON.parse(JSON.stringify(doc).replace(/"x":10\b/g, `"x":${x}`).replace(/"value":"10"/g, `"value":"${x}"`)) as PartDoc;
    expect(volume(rebuild(move(25)))).toBeCloseTo(5000, 6);
    expect(volume(rebuild(move(3)))).toBeCloseTo(600, 6);
    // a second line through the area: which half is meant is not known
    const halved: PartDoc = { ...doc, features: doc.features.map((f) => (f.type === 'sketch' ? { ...f, entities: [...f.entities, ...line('h', -5, 10, 45, 10).entities], constraints: [...f.constraints, ...line('h', -5, 10, 45, 10).constraints] } : f)) };
    expect(said(rebuild(halved))).toMatch(/1 個找不到/);
    const gone: PartDoc = { ...doc, features: doc.features.map((f) => (f.type === 'sketch' ? (sketch('s', front, rectangle('r', 0, 0, 40, 20)) as SketchFeature) : f)) };
    expect(said(rebuild(gone))).toMatch(/1 個找不到/);
  });

  it('a cut, a revolve and areas that only touch', () => {
    const plate = [sketch('p', front, rectangle('q', -50, -50, 100, 100)), boss('b', 'p')];
    const doc = build(...plate, sketch('s', front, circle('k', 0, 0, 10), circle('m', 10, 0, 10)), extrude('c', 's', 'cut', { type: 'throughAll', reverse: true }));
    const cut = rebuild(choose(doc, 'c', cells(doc, 's', [5, 0])));
    expect([said(cut), Math.abs(volume(cut) - (100000 - 10 * lens)) < 1e-5]).toEqual(['', true]);
    const turned = build(sketch('s', front, rectangle('r', 5, 0, 20, 10), line('d', 15, -5, 15, 15), line('ax', 0, -10, 0, 10, true)), revolve('v', 's', 'ax'));
    const r = rebuild(choose(turned, 'v', cells(turned, 's', [10, 5])));
    expect([said(r), Math.abs(volume(r) - Math.PI * (225 - 25) * 10) < 1e-6]).toEqual(['', true]);
    const grid = build(sketch('s', front, rectangle('r', 0, 0, 20, 20), line('d', 10, -5, 10, 25), line('h', -5, 10, 25, 10)), boss());
    expect(said(rebuild(choose(grid, 'e', cells(grid, 's', [5, 5], [15, 15]))))).toMatch(/只在一點相碰/);
    expect(volume(rebuild(choose(grid, 'e', cells(grid, 's', [5, 5], [15, 15], [15, 5]))))).toBeCloseTo(3000, 6);
  });

  it('face names come from the curves, the same through a change', () => {
    const doc = choose(divided(), 'e', cells(divided(), 's', [5, 10])), names = (d: PartDoc) => [...rebuild(d).body!.names.faces].sort();
    const r = rebuild(doc);
    expect(new Set(r.body!.names.faces).size).toBe(6);
    expect(r.body!.names.edges.length).toBe(kernel.topology(r.body!.shape).edges.length);
    expect(names(JSON.parse(JSON.stringify(doc).replace(/"x":10\b/g, '"x":12').replace(/"value":"10"/g, '"value":"12"')) as PartDoc)).toEqual(names(doc));
  });

  it('is kept in the file, which an older version does not open; what is no area is refused', async () => {
    const doc = choose(two(), 'e', cells(two(), 's', [5, 0])), back = await readPartFile(await writePartFile(doc));
    expect((back.doc.features[1] as { cells?: SketchCell[] }).cells).toEqual((doc.features[1] as { cells?: SketchCell[] }).cells);
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(100);
    expect(back.doc.schemaVersion).toBe(SCHEMA_VERSION);
    const good = cells(two(), 's', [5, 0])[0]!, bad = (cell: unknown) => () => applyCommand(doc, { type: 'setCells', featureId: 'e', cells: [cell as SketchCell] });
    for (const c of [{ ...good, edges: [] }, { ...good, at: [NaN, 0] }, { ...good, at: [1] }, { ...good, edges: [{ id: '', side: 1 }] }, { ...good, edges: [{ id: 'a', side: 0 }] }, { ...good, edges: [{ id: 'a', side: 1, from: ['b', 1.5] }] }, { ...good, edges: [{ id: 'a', side: 1, to: ['b', -1] }] }]) expect(bad(c)).toThrow(/區域/);
    expect(() => applyCommand(doc, { type: 'setCells', featureId: 'e', cells: [] })).toThrow(/區域/);
    expect(() => applyCommand(doc, { type: 'setCells', featureId: 's', cells: [good] })).toThrow();
    const mixed = applyCommand(doc, { type: 'setContours', featureId: 'e', contours: [['a']] }).features[1] as { cells?: unknown; contours?: unknown };
    expect([mixed.cells, mixed.contours]).toEqual([undefined, [['a']]]);
    const thin = { ...doc, features: doc.features.map((f) => (f.id === 'e' ? { ...f, thin: { mode: 'one', thickness: '1' } } as Feature : f)) };
    expect(said(rebuild(thin))).toMatch(/薄件/);
  });
});
