/** Several commands as one step are done to the page the step is for: before, the commands inside went to page 1 whatever page was shown. */
import { describe, expect, it } from 'vitest';
import { applyDrawingCommand, createEmptyDrawing, type Annotation, type Dimension, type DrawingCommand, type DrawingDoc, type SurfaceFinish } from '@3db/model';

const dim = (id: string, view: string): Dimension => ({ id, view, kind: 'linear', a: { kind: 'face', name: 'A' }, b: { kind: 'face', name: 'B' }, orientation: 'horizontal', offset: -10 });
const run = (doc: DrawingDoc, ...commands: DrawingCommand[]) => commands.reduce(applyDrawingCommand, doc);
/** Two pages, each with a view, three dimensions, a note, a symbol and a hole table. */
const two = (): DrawingDoc =>
  [0, 1].reduce((doc, pageIndex) => {
    const n = pageIndex + 1, view = `view${n}`;
    return run(doc,
      { type: 'insertViews', pageIndex, views: [{ id: view, name: view, source: 'a.3dbx', direction: 'front' }] },
      { type: 'insertDimensions', pageIndex, dimensions: [1, 2, 3].map((i) => dim(`dim${n}${i}`, view)) },
      { type: 'insertAnnotations', pageIndex, annotations: [{ id: `ann${n}`, view, kind: 'note', text: 'N', at: [0, 0] } as Annotation] },
      { type: 'insertSurfaceFinishes', pageIndex, finishes: [{ id: `fin${n}`, view, at: [0, 0] } as SurfaceFinish] },
      { type: 'insertTables', pageIndex, tables: [{ id: `tbl${n}`, kind: 'holes', view }] });
  }, run(createEmptyDrawing(), { type: 'insertPage' }));

describe('a step for a page', () => {
  const offset = (id: string, value: number): DrawingCommand => ({ type: 'setDimension', dimensionId: id, patch: { offset: value } });
  const offsets = (doc: DrawingDoc, i: number) => doc.pages[i]!.dimensions.map((d) => (d.kind === 'linear' ? d.offset : null));

  it('changes several dimensions of the second page, and nothing of the first', () => {
    const doc = two(), commands = [offset('dim21', -20), offset('dim22', -30)];
    for (const at of [{ pageIndex: 1 }, { pageId: doc.pages[1]!.id }]) {
      const next = applyDrawingCommand(doc, { type: 'batch', ...at, commands });
      expect(offsets(next, 1)).toEqual([-20, -30, -10]);
      expect(next.pages[0]).toBe(doc.pages[0]);
    }
  });

  it('deletes one of everything there', () => {
    const doc = two();
    const next = applyDrawingCommand(doc, { type: 'batch', pageIndex: 1, commands: [{ type: 'deleteAnnotations', annotationIds: ['ann2'] }, { type: 'deleteDimensions', dimensionIds: ['dim21', 'dim23'] }, { type: 'deleteSurfaceFinishes', finishIds: ['fin2'] }, { type: 'deleteTables', tableIds: ['tbl2'] }] });
    const p = next.pages[1]!;
    expect([p.dimensions.map((d) => d.id), p.annotations, p.surfaceFinishes, p.tables]).toEqual([['dim22'], [], [], []]);
    expect(next.pages[0]).toBe(doc.pages[0]);
    expect(applyDrawingCommand(doc, { type: 'batch', pageIndex: 1, commands: [{ type: 'deleteDimensions', dimensionIds: ['dim21'] }, { type: 'deleteViews', viewIds: ['view2'] }] }).pages[1]!.views).toEqual([]);
  });

  it('puts a new view and the shift that goes with it on the same page', () => {
    const doc = two();
    const next = applyDrawingCommand(doc, { type: 'batch', pageIndex: 1, commands: [{ type: 'insertViews', views: [{ id: 'view9', name: 'side', kind: 'projected', parent: 'view2', side: 'right' }] }, { type: 'setSheet', sheet: { shift: [5, 0] } }] });
    expect([next.pages[1]!.views.length, next.pages[1]!.sheet.shift]).toEqual([2, [5, 0]]);
    expect(next.pages[0]).toBe(doc.pages[0]);
  });

  it('a command that names its own page keeps it; a step for no page is for the first, as before', () => {
    const doc = two();
    const mixed = applyDrawingCommand(doc, { type: 'batch', pageIndex: 1, commands: [{ type: 'deleteDimensions', pageIndex: 0, dimensionIds: ['dim11'] }, { type: 'deleteDimensions', pageId: doc.pages[0]!.id, dimensionIds: ['dim12'] }, { type: 'deleteDimensions', dimensionIds: ['dim21'] }] });
    expect(mixed.pages.map((p) => p.dimensions.map((d) => d.id))).toEqual([['dim13'], ['dim22', 'dim23']]);
    expect(offsets(applyDrawingCommand(doc, { type: 'batch', commands: [offset('dim11', -20)] }), 0)).toEqual([-20, -10, -10]);
  });

  it('refused as a whole when one is on another page', () => {
    const doc = two();
    expect(() => applyDrawingCommand(doc, { type: 'batch', pageIndex: 1, commands: [offset('dim21', -20), offset('dim11', -20)] })).toThrow(/dim11/);
    expect(offsets(doc, 1)).toEqual([-10, -10, -10]);
  });
});
