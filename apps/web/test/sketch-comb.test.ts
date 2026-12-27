// Curvature combs in the sketch (ADR 0320): what turns them on and off, that their scale stays while a point is dragged, and what the overlay draws.
import { beforeAll, describe, expect, it } from 'vitest';
import { applyCommand, createEmptyPart, DocHistory, resolveSketch, type Command, type PartDoc, type SketchFeature } from '@3db/model';
import { PlaneGcsSolver, type P2, type SolvedGeometry } from '@3db/sketch';
import type { PlaneFrame } from '@3db/render';
import { SketchController, type SketchHost } from '../src/sketcher/controller';
import { buildOverlay, radiusText, SKETCH_COLORS } from '../src/sketcher/overlay';
import type { SketchSolvePayload } from '../src/worker/protocol';

let solver: PlaneGcsSolver;
beforeAll(async () => { solver = await PlaneGcsSolver.create(); });
const FRONT: PlaneFrame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };

class Host implements SketchHost {
  readonly featureId = 'sketch1';
  readonly history: DocHistory;
  last: SketchSolvePayload | null = null;
  constructor() {
    const pts: P2[] = [[0, 0], [8, 6], [16, 2], [24, 0], [0, -20], [5, -20], [30, 0], [40, 0], [50, 0], [60, 5], [70, 10], [80, 15]];
    let doc = applyCommand(createEmptyPart(), { type: 'insertFeature', index: 0, feature: { id: 'sketch1', type: 'sketch', name: '草圖1', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities: [], constraints: [] } } as Command);
    doc = applyCommand(doc, { type: 'addSketchItems', featureId: 'sketch1', entities: [...pts.map((p, i) => ({ id: `p${i + 1}`, type: 'point' as const, x: p[0], y: p[1] })), { id: 'sp1', type: 'spline', points: ['p1', 'p2', 'p3', 'p4'] }, { id: 'c1', type: 'circle', center: 'p5', radius: 4 }, { id: 'l1', type: 'line', p1: 'p7', p2: 'p8' }, { id: 'sp2', type: 'spline', points: ['p9', 'p10', 'p11'] }], constraints: [] } as Command);
    this.history = new DocHistory(doc);
    this.resolve();
  }
  sketch = () => this.history.doc.features.find((f) => f.id === 'sketch1') as SketchFeature;
  resolve = () => { this.last = { seq: 0, ...solver.solve(resolveSketch(this.sketch(), this.history.doc), { analyze: true }), ms: 0, problems: [] }; };
  doc = (): PartDoc => this.history.doc;
  solved = () => this.last;
  execute = (cmd: Command) => { this.history.execute(cmd); this.resolve(); return true; };
  dragPreview = () => {};
  trial = async () => null as never;
  notify = () => {};
  editDimension = () => {};
}
const start = (...ids: string[]) => { const h = new Host(), c = new SketchController(h); c.select(ids); return { h, c }; };
const overlay = (h: Host, c: SketchController) => buildOverlay(FRONT, h.sketch(), h.last, c.getView(), 0.05, { showRelations: false, dimensionPreview: null });
const combLines = (h: Host, c: SketchController) => overlay(h, c).curves.filter((x) => x.color === SKETCH_COLORS.opChange && x.fit === false);

describe('curvature combs', () => {
  it('turn on for what is bent of the selection, off when pressed again, and change nothing in the document', () => {
    const { h, c } = start('sp1', 'l1', 'p1'), doc = h.doc();
    expect(combLines(h, c)).toEqual([]);
    c.toggleCombs();
    expect(c.getView().comb!.ids).toEqual(['sp1']);
    expect(combLines(h, c).length).toBeGreaterThan(0);
    c.select(['sp1', 'c1']);
    c.toggleCombs(); // one of the two has none yet: both on
    expect([...c.getView().comb!.ids].sort()).toEqual(['c1', 'sp1']);
    c.toggleCombs();
    expect(c.getView().comb).toBeNull();
    expect(combLines(h, c)).toEqual([]);
    expect(h.doc()).toBe(doc);
  });

  it('with nothing bent selected: says so, or turns off what is on', () => {
    const { c } = start('l1');
    c.toggleCombs();
    expect(c.getView().comb).toBeNull();
    expect(c.getView().message).toContain('直線沒有彎曲');
    c.select(['c1']); c.toggleCombs(); c.select([]); c.toggleCombs();
    expect(c.getView().comb).toBeNull();
  });

  it('keep their scale while the curve changes, and take a new one when curves are added', () => {
    const { h, c } = start('sp1');
    c.toggleCombs();
    const before = c.getView().comb!, drawn = combLines(h, c)[0]!.points;
    h.execute({ type: 'setSketchGeometry', featureId: 'sketch1', points: [{ id: 'p2', x: 8, y: 14 }] } as Command);
    c.select(['p2']);
    expect(c.getView().comb).toBe(before);
    expect(combLines(h, c)[0]!.points).not.toEqual(drawn);
    c.setComb({ factor: 3, teeth: 120 });
    c.select(['c1']); c.toggleCombs();
    const after = c.getView().comb!;
    expect(after.scale).not.toBe(before.scale);
    expect([after.factor, after.teeth]).toEqual([3, 120]); // the user's own stay
  });

  it('refuse a scale or a number of teeth that makes no sense', () => {
    const { c } = start('sp1');
    c.toggleCombs();
    for (const bad of [{ factor: 0 }, { factor: -1 }, { factor: NaN }, { factor: 1e9 }, { teeth: 0 }, { teeth: 60.5 }, { teeth: 1e6 }]) expect(() => c.setComb(bad), JSON.stringify(bad)).toThrow(RangeError);
    expect([c.getView().comb!.factor, c.getView().comb!.teeth]).toEqual([1, 80]);
  });

  it('mark the smallest radius of a spline, not of a circle; a curve that is deleted takes its comb with it, and undo brings it back', () => {
    const { h, c } = start('sp1', 'c1');
    c.toggleCombs();
    const labels = () => overlay(h, c).labels.filter((l) => l.className === 'comb').map((l) => l.key);
    expect(labels()).toEqual(['comb:sp1']);
    expect(overlay(h, c).labels.find((l) => l.key === 'comb:sp1')!.text).toMatch(/^R \d/);
    h.execute({ type: 'removeSketchItems', featureId: 'sketch1', ids: ['sp1'] } as Command);
    expect(labels()).toEqual([]);
    expect(combLines(h, c).length).toBe(1);
    h.history.undo(); h.resolve();
    expect(labels()).toEqual(['comb:sp1']);
    expect(radiusText(0)).toBe('尖點');
    expect(radiusText(2.5)).toBe('R 2.5');
  });

  it('on a spline that is straight for now: nothing yet, and a comb as soon as it bends', () => {
    const { h, c } = start('sp2');
    c.toggleCombs();
    expect(c.getView().comb!.ids).toEqual(['sp2']);
    expect(overlay(h, c).labels.some((l) => l.className === 'comb')).toBe(false);
    h.execute({ type: 'setSketchGeometry', featureId: 'sketch1', points: [{ id: 'p10', x: 60, y: 14 }] } as Command);
    const tips = combLines(h, c).flatMap((x) => x.points), curve = h.last!.geometry.get('sp2') as Extract<SolvedGeometry, { type: 'spline' }>;
    expect(Math.max(...tips.map((p) => p[1]))).toBeGreaterThan(Math.max(...curve.points.map((p) => p[1])) + 1);
  });
});
