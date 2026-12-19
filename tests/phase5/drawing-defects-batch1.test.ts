import { describe, expect, it } from 'vitest';
import {
  applyDrawingCommand,
  createEmptyDrawing,
  drawingPageForOutput,
  parseDrawing,
  serializeDrawing,
  type CropDrawingView,
  type DetailDrawingView,
  type Dimension,
  type DrawingDoc,
  type LocalSectionDrawingView,
  type ModelDrawingView,
  type SectionDrawingView,
} from '@3db/model';
import {
  buildScene,
  clutterOf,
  layoutViews,
  overlappingDimensions,
  projectionEntities,
  resolveLines,
  sheetItems,
  textWidthMm,
  type ElementsResult,
  type SceneItem,
  type ViewLines,
} from '@3db/drawing';

const rectLines = (w = 40, h = 20): ViewLines => ({
  visible: [
    [0, 0, w, 0, w, h, 0, h, 0, 0],
    [10, 5, 30, 5, 30, 15, 10, 15, 10, 5],
  ],
  hidden: [],
  box: { min: [0, 0], max: [w, h] },
});

describe('D1: overlap & clutter detection closes visual blind spots', () => {
  it('catches 11×R0.127 (3.5 mm) crossing a dimension line at x=22 that old 0.62-width missed', () => {
    const label = '11×R0.127';
    // Old 0.62 estimate: 9 * 0.62 * 3.5 = 19.53 mm (< 22 mm -> missed). True Helvetica/fallback width > 24 mm.
    expect(label.length * 0.62 * 3.5).toBeLessThan(21);
    expect(textWidthMm(label, 3.5)).toBeGreaterThan(23);

    const items: SceneItem[] = [
      { kind: 'text', group: 'd1', at: [0, 0], text: label, height: 3.5 },
      { kind: 'polyline', group: 'd2', points: [22, -5, 22, 10], style: 'dimension' },
      { kind: 'polyline', group: 'd2', points: [22, 10, 21.5, 7, 22.5, 7], style: 'dimension', filled: true },
    ];
    const cl = clutterOf(items, 0.3, new Map([['d1', 'v1'], ['d2', 'v1']]));
    expect(cl.count).toBeGreaterThanOrEqual(1);
    expect(cl.texts).toContain(label);

    // Two texts placed past old 0.62 width (x=20) still overlap under true rendered width.
    const overlaps = overlappingDimensions(
      [
        { kind: 'text', group: 'd1', at: [0, 0], text: label, height: 3.5 },
        { kind: 'text', group: 'd2', at: [20, 0], text: '11.760', height: 3.5 },
      ],
      new Set(['d1', 'd2']),
    );
    expect(overlaps).toBe(2);
  });

  it('catches dimension text over section line or detail ring, and section letter over dimension text/line without self-false-positives', () => {
    let doc = createEmptyDrawing();
    const base: ModelDrawingView = { id: 'v1', name: '前視', source: 'part.3dbx', direction: 'front' };
    // Horizontal cutting line pointing up so its arrows/letters stay clear of the bottom view caption.
    const sec: SectionDrawingView = { id: 'sec1', name: '剖面 A-A', kind: 'section', parent: 'v1', line: [[-2, 10], [42, 10]], flip: true, label: 'A' };
    const det: DetailDrawingView = { id: 'det1', name: '詳圖 B', kind: 'detail', parent: 'v1', centre: [10, 10], radius: 5, label: 'B' };
    doc = applyDrawingCommand(doc, { type: 'insertViews', views: [base, sec, det] });

    const lines = new Map<string, ViewLines | null>([
      ['v1', rectLines()],
      ['sec1', rectLines(20, 20)],
    ]);
    const built = buildScene(doc, lines);
    const viewLayer = built.scene.items.slice(sheetItems(doc).length);

    // Unowned section cutting lines / detail circle and detail label have zero self-clutter on the view layer.
    const secLine = viewLayer.find((i): i is Extract<SceneItem, { kind: 'polyline' }> => i.kind === 'polyline' && i.style === 'center' && !i.owner)!;
    const detRing = viewLayer.find((i): i is Extract<SceneItem, { kind: 'polyline' }> => i.kind === 'polyline' && i.style === 'thin' && i.closed === true && !i.owner)!;
    const secLetter = viewLayer.find((i): i is Extract<SceneItem, { kind: 'text' }> => i.kind === 'text' && i.text === 'A' && !i.owner)!;
    expect(secLine).toBeDefined();
    expect(detRing).toBeDefined();
    expect(secLetter).toBeDefined();
    const cleanCl = clutterOf(viewLayer, -0.6);
    expect(cleanCl.count, JSON.stringify(cleanCl)).toBe(0);

    // Dimension text placed right on top of the section cutting line is detected.
    const midX = (secLine.points[0]! + secLine.points[2]!) / 2;
    const midY = (secLine.points[1]! + secLine.points[3]!) / 2;
    const clDimOverSec = clutterOf([...viewLayer, { kind: 'text', group: 'dimTest', at: [midX - 2, midY - 1], text: '25.4', height: 3.5 }]);
    expect(clDimOverSec.texts).toContain('25.4');

    // Dimension text placed right on top of the detail circle is detected.
    const clDimOverDet = clutterOf([...viewLayer, { kind: 'text', group: 'dimDet', at: [detRing.points[0]! - 1, detRing.points[1]! - 1], text: 'Ø8', height: 3.5 }]);
    expect(clDimOverDet.texts).toContain('Ø8');

    // Section letter overlapped by a dimension line is detected.
    const clLetterCrossed = clutterOf([
      ...viewLayer,
      { kind: 'polyline', group: 'dimCross', points: [secLetter.at[0] - 5, secLetter.at[1] + 2, secLetter.at[0] + 10, secLetter.at[1] + 2], style: 'dimension' },
    ]);
    expect(clLetterCrossed.texts).toContain('A');
  });

  it('catches crossing between separate leader shelf segments chained to arrowheads', () => {
    const items: SceneItem[] = [
      // Dimension a: arrow-bearing leader + separate shelf segment
      { kind: 'polyline', group: 'a', points: [0, 0, 10, 10], style: 'dimension' },
      { kind: 'polyline', group: 'a', points: [0, 0, 3, 1, 1, 3], style: 'dimension', filled: true },
      { kind: 'polyline', group: 'a', points: [10, 10, 30, 10], style: 'dimension' },
      // Dimension b: arrow-bearing leader + separate shelf segment crossing a's shelf at (20, 10)
      { kind: 'polyline', group: 'b', points: [20, 0, 20, 5], style: 'dimension' },
      { kind: 'polyline', group: 'b', points: [20, 0, 19, 3, 21, 3], style: 'dimension', filled: true },
      { kind: 'polyline', group: 'b', points: [20, 5, 20, 18], style: 'dimension' },
    ];
    const cl = clutterOf(items, 0.3, new Map([['a', 'v1'], ['b', 'v1']]));
    expect(cl.crossings).toEqual(['a|b']);
    expect(cl.count).toBeGreaterThanOrEqual(1);
  });
});

describe('D2: cross-page parent-child views render, serialize cleanly, and cascade on deletePage', () => {
  it('draws section/detail markers on parent page 1, resolves child views on page 2, strips contextViews, and cascades deletePage', () => {
    let doc: DrawingDoc = createEmptyDrawing();
    const base: ModelDrawingView = { id: 'v1', name: '前視', source: 'part.3dbx', direction: 'front' };
    const sec: SectionDrawingView = { id: 'sec1', name: '剖面 A-A', kind: 'section', parent: 'v1', line: [[20, -2], [20, 22]], label: 'A' };
    const loc: LocalSectionDrawingView = {
      id: 'loc1',
      name: '局部剖 D',
      kind: 'sectionLocal',
      parent: 'v1',
      outline: { kind: 'rectangle', p0: [2, 1], p1: [38, 19] },
      depth: 5,
      label: 'D',
    };
    const crop: CropDrawingView = {
      id: 'crop1',
      name: '局部裁剪',
      kind: 'crop',
      parent: 'loc1',
      outline: { kind: 'rectangle', p0: [5, 2], p1: [35, 18] },
    };
    const detOnCrop: DetailDrawingView = { id: 'det1', name: '詳圖 B', kind: 'detail', parent: 'crop1', centre: [20, 10], radius: 6, label: 'B' };

    doc = applyDrawingCommand(doc, { type: 'insertViews', views: [base, sec, loc, crop, detOnCrop] });
    doc = applyDrawingCommand(doc, { type: 'insertPage', page: { name: '第2頁' } });
    // Move sec1 and multi-hop det1 (v1 -> loc1 -> crop1 on page 1 -> det1 on page 2) to page 2.
    doc = applyDrawingCommand(doc, { type: 'moveViewToPage', viewId: 'sec1', targetPageIndex: 1 });
    doc = applyDrawingCommand(doc, { type: 'moveViewToPage', viewId: 'det1', targetPageIndex: 1 });

    // Inserting a new cross-page derived view directly onto page 2 must succeed, and setView on page 2 must succeed.
    doc = applyDrawingCommand(doc, {
      type: 'insertViews',
      pageIndex: 1,
      views: [{ id: 'proj1', name: '右視投影', kind: 'projected', parent: 'v1', side: 'right' }],
    });
    doc = applyDrawingCommand(doc, { type: 'setView', viewId: 'det1', patch: { label: 'C' } });

    const rawLines = new Map<string, ViewLines | null>([
      ['v1', rectLines()],
      ['sec1', rectLines(20, 20)],
      ['loc1', rectLines()],
      ['proj1', rectLines(15, 20)],
    ]);

    // Page 1 must still draw section A-A cutting line/letter and detail C circle onto v1 / crop1.
    const single0 = drawingPageForOutput(doc, 0);
    const built0 = buildScene(single0, rawLines);
    const page0ViewLayer = built0.scene.items.slice(sheetItems(single0).length);
    expect(page0ViewLayer.some((i) => i.kind === 'text' && i.text === 'A')).toBe(true);
    expect(page0ViewLayer.some((i) => i.owner === 'detailLabel:det1')).toBe(true);

    // Page 2 must resolve non-empty lines for sec1, multi-hop det1 (v1 -> loc1 -> crop1 -> det1), and proj1, and lay them out without piling at one point.
    const single1 = drawingPageForOutput(doc, 1);
    const resolved1 = resolveLines(single1, rawLines);
    expect(resolved1.get('sec1')?.visible.length).toBeGreaterThan(0);
    expect(resolved1.get('det1')?.visible.length).toBeGreaterThan(0);
    expect(resolved1.get('proj1')?.visible.length).toBeGreaterThan(0);
    const detStraight = projectionEntities(resolved1.get('det1')).find((e) => e.straight);
    expect(detStraight).toBeDefined();
    const dimOnDet: Dimension = {
      id: 'dim1',
      view: 'det1',
      kind: 'linear',
      orientation: 'horizontal',
      a: { ...detStraight!.ref, at: 0 },
      b: { ...detStraight!.ref, at: 1 },
      offset: 8,
    };
    doc = applyDrawingCommand(doc, { type: 'insertDimensions', pageIndex: 1, dimensions: [dimOnDet] });
    const placed1 = layoutViews(drawingPageForOutput(doc, 1), rawLines);
    const centers1 = [...placed1.values()].map((p) => `${Math.round(p.at[0])},${Math.round(p.at[1])}`);
    expect(new Set(centers1).size).toBe(3);

    const elements1 = new Map<string, ElementsResult>([['dim1', { elements: [null, null] }]]);
    const built1 = buildScene(drawingPageForOutput(doc, 1), rawLines, elements1);
    const dimOutcome = built1.dimensions.get('dim1');
    expect(dimOutcome && 'value' in dimOutcome ? dimOutcome.value : 0).toBeGreaterThan(5);

    // Serialization strips runtime-only contextViews & outputPage cleanly.
    const json = serializeDrawing(single0);
    expect(json).not.toContain('contextViews');
    expect(json).not.toContain('outputPage');
    const roundTripped = parseDrawing(serializeDrawing(doc));
    expect(roundTripped.pages).toHaveLength(2);

    // Deleting page 0 (which owns v1, loc1 and crop1) must cascade-delete sec1, det1, proj1 and dim1 on page 1.
    const afterDelete = applyDrawingCommand(doc, { type: 'deletePage', pageIndex: 0 });
    expect(afterDelete.pages).toHaveLength(1);
    expect(afterDelete.pages[0]!.views).toEqual([]);
    expect(afterDelete.pages[0]!.dimensions).toEqual([]);
  });
});
