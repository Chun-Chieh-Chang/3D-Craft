import { describe, expect, it } from 'vitest';
import {
  applyDrawingCommand,
  createEmptyDrawing,
  DIM_STYLE_DEFAULT,
  DRAWING_SCHEMA_VERSION,
  page,
  parseDrawing,
  serializeDrawing,
  viewVectors,
  type Dimension,
  type DrawingDoc,
  type ElementFacts,
} from '@3db/model';
import {
  buildScene,
  evaluateDimension,
  formatNumber,
  STACK_MIN_HEIGHT,
  toDxf,
  type PlacedView,
  type SceneText,
  type ViewLines,
} from '@3db/drawing';

const axes = viewVectors('front');
const placed: PlacedView = { id: 'v1', at: [150, 150], scale: 1, w: 40, h: 20, centre: [5.88, 10] };
const plane = (x: number): ElementFacts => ({ kind: 'face', type: 'plane', point: [x, 10, 0], dir: [1, 0, 0] });
const planeY = (y: number): ElementFacts => ({ kind: 'face', type: 'plane', point: [5, y, 0], dir: [0, 1, 0] });

function makeBaseDoc(dim: Dimension): { doc: DrawingDoc; lines: Map<string, ViewLines> } {
  let doc = applyDrawingCommand(createEmptyDrawing('ISO'), {
    type: 'insertViews',
    views: [{ id: 'v1', name: 'F', source: 'p.3dbx', direction: 'front', at: [150, 150] }],
  });
  doc = applyDrawingCommand(doc, { type: 'insertDimensions', dimensions: [dim] });
  const lines = new Map<string, ViewLines>([
    ['v1', { visible: [[0, 0, 11.76, 0, 11.76, 20, 0, 20, 0, 0]], hidden: [], box: { min: [0, 0], max: [11.76, 20] } }],
  ]);
  return { doc, lines };
}

describe('D5: stacked tolerance text height floor (>= 1.8 mm) and clear vertical separation', () => {
  const stackedDim: Dimension = {
    id: 'd1',
    view: 'v1',
    kind: 'linear',
    a: { kind: 'face', name: 'a' },
    b: { kind: 'face', name: 'b' },
    orientation: 'horizontal',
    offset: 10,
    tolerance: { type: 'bilateral', upper: 0.05, lower: -0.02 },
  };

  it('floors stacked tolerance height at 1.8 mm for text <= 3.4 mm without overlapping upper/lower deviations', () => {
    for (const textH of [2.5, 3.0]) {
      const out = evaluateDimension(stackedDim, { elements: [plane(0), plane(11.76)] }, axes, placed, 'mm', { ...DIM_STYLE_DEFAULT, text: textH });
      if ('error' in out) throw new Error(out.error);
      const texts = out.items.filter((i): i is SceneText => i.kind === 'text');
      const stacked = texts.filter((t) => t.stackedTolerance);
      expect(stacked).toHaveLength(2);
      for (const s of stacked) expect(s.height).toBeCloseTo(STACK_MIN_HEIGHT, 6);
      const [upper, lower] = stacked[0]!.at[1] > stacked[1]!.at[1] ? [stacked[0]!, stacked[1]!] : [stacked[1]!, stacked[0]!];
      // Upper deviation baseline must sit clear above lower deviation top (lower.y + small + gap).
      expect(upper.at[1]).toBeGreaterThanOrEqual(lower.at[1] + STACK_MIN_HEIGHT + 0.25 - 1e-6);
    }

    // Standard 3.5 mm and larger 5.0 mm keep proportional 0.52 * text height (> 1.8 mm).
    for (const [textH, expected] of [[3.5, 1.82], [5.0, 2.6]] as const) {
      const out = evaluateDimension(stackedDim, { elements: [plane(0), plane(11.76)] }, axes, placed, 'mm', { ...DIM_STYLE_DEFAULT, text: textH });
      if ('error' in out) throw new Error(out.error);
      const stacked = out.items.filter((i): i is SceneText => i.kind === 'text' && i.stackedTolerance === true);
      expect(stacked).toHaveLength(2);
      for (const s of stacked) expect(s.height).toBeCloseTo(expected, 6);
    }
  });

  it('writes DXF DIMTFAC >= 1.8 / dimText for sheets with smaller dimension text', () => {
    let { doc, lines } = makeBaseDoc(stackedDim);
    doc = applyDrawingCommand(doc, { type: 'setSheet', sheet: { dimStyle: { text: 3.0 } } });
    const built = buildScene(doc, lines, new Map([['d1', { elements: [plane(0), plane(11.76)] }]]));
    const dxf = toDxf(built.scene).split(/\r?\n/).map((s) => s.trim());
    const after = (code: string, from: number) => dxf[dxf.indexOf(code, from) + 1];
    const style = dxf.indexOf('DIMSTYLE', dxf.indexOf('DIMSTYLE') + 1);
    expect(Number(after('140', style))).toBeCloseTo(3.0, 6);
    expect(Number(after('146', style))).toBeCloseTo(0.6, 6);
  });
});

describe('D6: trailingZeros option on sheet style and individual dimensions (Schema v48)', () => {
  it('formatNumber respects trailingZeros and avoids -0.000', () => {
    expect(formatNumber(11.76, 3, true)).toBe('11.760');
    expect(formatNumber(20, 3, true)).toBe('20.000');
    expect(formatNumber(-0.0001, 3, true)).toBe('0.000');
    expect(formatNumber(11.76, 3, false)).toBe('11.76');
    expect(formatNumber(20, 0, true)).toBe('20');
  });

  it('supports sheet-level default, per-dimension override, null inheritance, tolerances, chamfer, and angle', () => {
    const dim: Dimension = {
      id: 'd1',
      view: 'v1',
      kind: 'linear',
      a: { kind: 'face', name: 'a' },
      b: { kind: 'face', name: 'b' },
      orientation: 'horizontal',
      offset: 10,
      precision: 3,
      tolerance: { type: 'bilateral', upper: 0.05, lower: -0.05 },
    };
    let { doc, lines } = makeBaseDoc(dim);
    const els = new Map([['d1', { elements: [plane(0), plane(11.76)] }]]);

    // Default: trailingZeros is false.
    expect(buildScene(doc, lines, els).dimensions.get('d1')).toMatchObject({ text: '11.76 ±0.05' });

    // Enable at sheet level: nominal and symmetric tolerance both keep 3 decimals.
    doc = applyDrawingCommand(doc, { type: 'setSheet', sheet: { dimStyle: { trailingZeros: true } } });
    expect(buildScene(doc, lines, els).dimensions.get('d1')).toMatchObject({ text: '11.760 ±0.050' });
    const dxfOn = toDxf(buildScene(doc, lines, els).scene).split(/\r?\n/).map((s) => s.trim());
    const styleOn = dxfOn.indexOf('DIMSTYLE', dxfOn.indexOf('DIMSTYLE') + 1);
    expect(Number(dxfOn[dxfOn.indexOf('78', styleOn) + 1])).toBe(0);

    // Finer 4-decimal tolerance is not truncated by 3-decimal dimension precision; zero stays +0 / -0.
    doc = applyDrawingCommand(doc, { type: 'setDimension', dimensionId: 'd1', patch: { tolerance: { type: 'bilateral', upper: 0.0025, lower: 0 } } });
    expect(buildScene(doc, lines, els).dimensions.get('d1')).toMatchObject({ text: '11.760 +0.0025/-0' });

    // Per-dimension trailingZeros: false overrides sheet default.
    doc = applyDrawingCommand(doc, { type: 'setDimension', dimensionId: 'd1', patch: { trailingZeros: false, tolerance: { type: 'bilateral', upper: 0.05, lower: -0.05 } } });
    expect(buildScene(doc, lines, els).dimensions.get('d1')).toMatchObject({ text: '11.76 ±0.05' });

    // Null clears per-dimension override so it inherits sheet default again.
    doc = applyDrawingCommand(doc, { type: 'setDimension', dimensionId: 'd1', patch: { trailingZeros: null } });
    expect(page(doc, 0).dimensions[0]).not.toHaveProperty('trailingZeros');
    expect(buildScene(doc, lines, els).dimensions.get('d1')).toMatchObject({ text: '11.760 ±0.050' });

    // Chamfer & angle with trailingZeros: true.
    const chamferOut = evaluateDimension(
      { id: 'c1', view: 'v1', kind: 'chamfer', ref: { kind: 'edge', name: 'e1' }, angle: 45, size: 1.5, chamferFormat: 'distanceAngle', precision: 2, trailingZeros: true },
      { elements: [{ kind: 'edge', type: 'line', point: [0, 0, 0], dir: [1, 0, 0] }] },
      axes,
      placed,
      'mm',
      DIM_STYLE_DEFAULT,
    );
    expect('text' in chamferOut ? chamferOut.text : '').toBe('1.50 × 45.00°');

    const slantedPlane: ElementFacts = { kind: 'face', type: 'plane', point: [5, 5, 0], dir: [Math.SQRT1_2, Math.SQRT1_2, 0] };
    const angleOut = evaluateDimension(
      { id: 'a1', view: 'v1', kind: 'angle', a: { kind: 'face', name: 'p1' }, b: { kind: 'face', name: 'p2' }, arc: 12, precision: 2, trailingZeros: true },
      { elements: [planeY(0), slantedPlane] },
      axes,
      placed,
      'mm',
      DIM_STYLE_DEFAULT,
    );
    expect('text' in angleOut ? angleOut.text : '').toBe('45.00°');
  });

  it('round-trips schema v48, upgrades v47 cleanly, and rejects non-boolean trailingZeros', () => {
    expect(DRAWING_SCHEMA_VERSION).toBeGreaterThanOrEqual(48);
    let { doc } = makeBaseDoc({
      id: 'd1',
      view: 'v1',
      kind: 'linear',
      a: { kind: 'face', name: 'a' },
      b: { kind: 'face', name: 'b' },
      orientation: 'horizontal',
      offset: 10,
      trailingZeros: true,
    });
    doc = applyDrawingCommand(doc, { type: 'setSheet', sheet: { dimStyle: { trailingZeros: true } } });
    const round = parseDrawing(serializeDrawing(doc));
    expect(round.schemaVersion).toBe(DRAWING_SCHEMA_VERSION);
    expect(page(round, 0).sheet.dimStyle?.trailingZeros).toBe(true);
    expect(page(round, 0).dimensions[0]?.trailingZeros).toBe(true);

    // v47 backward compatibility: upgrades cleanly to current version with absent trailingZeros.
    const rawV47 = JSON.parse(serializeDrawing(doc));
    rawV47.schemaVersion = 47;
    delete rawV47.pages[0].sheet.dimStyle;
    delete rawV47.pages[0].dimensions[0].trailingZeros;
    const upgraded = parseDrawing(JSON.stringify(rawV47));
    expect(upgraded.schemaVersion).toBe(DRAWING_SCHEMA_VERSION);
    expect(page(upgraded, 0).dimensions[0]?.trailingZeros).toBeUndefined();

    // Red-team: invalid non-boolean trailingZeros must throw at command & parse boundaries.
    expect(() => applyDrawingCommand(doc, { type: 'setSheet', sheet: { dimStyle: { trailingZeros: 'yes' as unknown as boolean } } })).toThrow();
    expect(() => applyDrawingCommand(doc, { type: 'setDimension', dimensionId: 'd1', patch: { trailingZeros: 1 as unknown as boolean } })).toThrow();
    const badRaw = JSON.parse(serializeDrawing(doc));
    badRaw.pages[0].dimensions[0].trailingZeros = 'yes';
    expect(() => parseDrawing(JSON.stringify(badRaw))).toThrow();
    const badSheetRaw = JSON.parse(serializeDrawing(doc));
    badSheetRaw.pages[0].sheet.dimStyle.trailingZeros = 1;
    expect(() => parseDrawing(JSON.stringify(badSheetRaw))).toThrow();
  });
});
