/**
 * ADR 0299: the unspecified tolerances of a sheet. The table is the user's (nothing is filled in or rounded); each dimension without its own tolerance takes
 * the row of the decimals it is written with — the number the sheet writes, not the decimals asked for — or ISO 2768-1 by its size; and the drawing's check
 * (C8) reports a written number no row covers.
 */
import { describe, expect, it } from 'vitest';
import { setLocale } from '@3db/i18n';
import {
  applyDrawingCommand,
  createEmptyDrawing,
  DRAWING_SCHEMA_VERSION,
  generalToleranceProblem,
  iso2768Angular,
  iso2768BrokenEdge,
  iso2768Linear,
  page,
  parseDrawing,
  serializeDrawing,
  type Dimension,
  type DrawingDoc,
  type ElementFacts,
  type GeneralTolerance,
} from '@3db/model';
import { dimensionText, effectiveTolerance, effectiveTolerances, evaluateQualityGate, sheetItems, sheetMetrics, writtenPlaces, type QualityGateInput } from '@3db/drawing';

setLocale('en');

const DECIMALS: GeneralTolerance = { rule: 'decimals', places: [null, 0.5, 0.1, 0.05, 0.01], angle: 0.25, roughness: 3.2 };
const ISO_M: GeneralTolerance = { rule: 'iso2768', isoClass: 'm' };

/** A dimension of `kind` with only what the tolerance reads; the elements it points at do not matter here. */
const dim = (kind: Dimension['kind'], extra: Record<string, unknown> = {}): Dimension => ({ id: 'd1', view: 'v1', kind, ...extra }) as unknown as Dimension;

describe('the table is refused, never corrected', () => {
  it('takes a good table of either rule', () => {
    expect(generalToleranceProblem(DECIMALS)).toBeNull();
    expect(generalToleranceProblem(ISO_M)).toBeNull();
    expect(generalToleranceProblem({ rule: 'decimals', places: [null, null, null, null, null], angle: 1 })).toBeNull();
  });

  it.each([
    ['not an object', 'x'],
    ['an unknown rule', { rule: 'ansi', places: [1, 1, 1, 1, 1] }],
    ['four rows', { rule: 'decimals', places: [1, 1, 1, 1] }],
    ['six rows', { rule: 'decimals', places: [1, 1, 1, 1, 1, 1] }],
    ['a zero row', { rule: 'decimals', places: [0, null, null, null, null] }],
    ['a negative row', { rule: 'decimals', places: [-0.1, null, null, null, null] }],
    ['a NaN row', { rule: 'decimals', places: [Number.NaN, null, null, null, null] }],
    ['an infinite row', { rule: 'decimals', places: [Infinity, null, null, null, null] }],
    ['a row past 100 mm', { rule: 'decimals', places: [101, null, null, null, null] }],
    ['a text row', { rule: 'decimals', places: ['0.1', null, null, null, null] }],
    ['no rows and no angle', { rule: 'decimals', places: [null, null, null, null, null] }],
    ['a zero angle', { rule: 'decimals', places: [1, null, null, null, null], angle: 0 }],
    ['an angle past 45°', { rule: 'decimals', places: [1, null, null, null, null], angle: 46 }],
    ['a class on the decimals rule', { rule: 'decimals', places: [1, null, null, null, null], isoClass: 'm' }],
    ['ISO 2768 without a class', { rule: 'iso2768' }],
    ['ISO 2768 with an unknown class', { rule: 'iso2768', isoClass: 'x' }],
    ['ISO 2768 with rows', { rule: 'iso2768', isoClass: 'm', places: [1, 1, 1, 1, 1] }],
    ['ISO 2768 with an angle', { rule: 'iso2768', isoClass: 'm', angle: 1 }],
    ['a roughness under 0.008', { rule: 'iso2768', isoClass: 'm', roughness: 0.001 }],
    ['a roughness over 400', { rule: 'iso2768', isoClass: 'm', roughness: 500 }],
    ['an unknown field', { rule: 'iso2768', isoClass: 'm', fits: 'H7' }],
  ])('refuses %s', (_, g) => {
    expect(generalToleranceProblem(g)).toEqual(expect.any(String));
    expect(() => applyDrawingCommand(createEmptyDrawing(), { type: 'setSheet', sheet: { generalTolerance: g as GeneralTolerance } })).toThrow();
  });

  it('keeps the values exactly as given', () => {
    const odd: GeneralTolerance = { rule: 'decimals', places: [0.333333, null, 0.0123456, null, 0.0001], angle: 0.123456789 };
    const doc = applyDrawingCommand(createEmptyDrawing(), { type: 'setSheet', sheet: { generalTolerance: odd } });
    expect(page(doc).sheet.generalTolerance).toEqual(odd);
  });
});

describe('the drawing holds it', () => {
  it('setSheet sets it, keeps only its rule\'s fields, and null takes it away', () => {
    let doc = applyDrawingCommand(createEmptyDrawing(), { type: 'setSheet', sheet: { generalTolerance: DECIMALS } });
    expect(page(doc).sheet.generalTolerance).toEqual(DECIMALS);
    doc = applyDrawingCommand(doc, { type: 'setSheet', sheet: { generalTolerance: ISO_M } });
    expect(page(doc).sheet.generalTolerance).toEqual(ISO_M);
    doc = applyDrawingCommand(doc, { type: 'setSheet', sheet: { generalTolerance: null } });
    expect(page(doc).sheet.generalTolerance).toBeUndefined();
  });

  it('a new page takes the page it is made from', () => {
    let doc = applyDrawingCommand(createEmptyDrawing(), { type: 'setSheet', sheet: { generalTolerance: DECIMALS } });
    doc = applyDrawingCommand(doc, { type: 'insertPage' });
    expect(page(doc, 1).sheet.generalTolerance).toEqual(DECIMALS);
  });

  it('setPage refuses a bad one', () => {
    const doc = createEmptyDrawing();
    expect(() => applyDrawingCommand(doc, { type: 'setPage', patch: { sheet: { generalTolerance: { rule: 'iso2768' } as GeneralTolerance } } })).toThrow();
  });

  it('is written and read back, at a version an older program refuses', () => {
    const doc = applyDrawingCommand(createEmptyDrawing(), { type: 'setSheet', sheet: { generalTolerance: DECIMALS } });
    const text = serializeDrawing(doc);
    const json = JSON.parse(text);
    expect(json.schemaVersion).toBe(DRAWING_SCHEMA_VERSION);
    expect(json.schemaVersion).toBeGreaterThanOrEqual(51);
    expect(page(parseDrawing(text)).sheet.generalTolerance).toEqual(DECIMALS);
  });

  it('a file with a bad table is refused, not read as none', () => {
    const json = JSON.parse(serializeDrawing(createEmptyDrawing()));
    json.pages[0].sheet.generalTolerance = { rule: 'decimals', places: [0, 0, 0, 0, 0] };
    expect(() => parseDrawing(JSON.stringify(json))).toThrow();
  });
});

describe('ISO 2768-1, at the edges of its ranges', () => {
  it('lengths', () => {
    expect(iso2768Linear(0.4, 'm')).toEqual({ none: 'small' });
    expect(iso2768Linear(0.5, 'm')).toEqual({ plusMinus: 0.1 });
    expect(iso2768Linear(3, 'c')).toEqual({ plusMinus: 0.2 });
    expect(iso2768Linear(3.01, 'c')).toEqual({ plusMinus: 0.3 });
    expect(iso2768Linear(30, 'm')).toEqual({ plusMinus: 0.2 });
    expect(iso2768Linear(30.01, 'm')).toEqual({ plusMinus: 0.3 });
    expect(iso2768Linear(400, 'f')).toEqual({ plusMinus: 0.2 });
    expect(iso2768Linear(2, 'v')).toEqual({ none: 'small' });
    expect(iso2768Linear(5, 'v')).toEqual({ plusMinus: 0.5 });
    expect(iso2768Linear(2500, 'f')).toEqual({ none: 'large' });
    expect(iso2768Linear(4000, 'm')).toEqual({ plusMinus: 2 });
    expect(iso2768Linear(4001, 'm')).toEqual({ none: 'large' });
  });
  it('broken edges (radii and chamfers)', () => {
    expect(iso2768BrokenEdge(0.3, 'm')).toEqual({ none: 'small' });
    expect(iso2768BrokenEdge(3, 'm')).toEqual({ plusMinus: 0.2 });
    expect(iso2768BrokenEdge(3, 'c')).toEqual({ plusMinus: 0.4 });
    expect(iso2768BrokenEdge(6, 'f')).toEqual({ plusMinus: 0.5 });
    expect(iso2768BrokenEdge(50, 'v')).toEqual({ plusMinus: 2 });
  });
  it('angles by the shorter leg', () => {
    expect(iso2768Angular(10, 'm')).toBe(1);
    expect(iso2768Angular(10.1, 'm')).toBe(0.5);
    expect(iso2768Angular(10, 'c')).toBe(1.5);
    expect(iso2768Angular(100, 'm') * 60).toBeCloseTo(20, 12);
    expect(iso2768Angular(500, 'v') * 60).toBeCloseTo(20, 12);
  });
});

describe('what a dimension may vary by', () => {
  it('its own tolerance, a reference dimension, a text of its own', () => {
    expect(effectiveTolerance(dim('diameter', { tolerance: { type: 'fit', fit: 'H7' } }), 10, DECIMALS)).toEqual({ status: 'own' });
    expect(effectiveTolerance(dim('linear', { reference: true }), 10, DECIMALS)).toEqual({ status: 'reference' });
    expect(effectiveTolerance(dim('linear', { text: 'about 10' }), 10, DECIMALS)).toEqual({ status: 'notApplicable', reason: 'ownText' });
    expect(effectiveTolerance(dim('linear', { text: '<DIM> typ.' }), 10.5, DECIMALS).status).toBe('general');
  });

  it('a thread takes its own class', () => {
    const facts = [{ kind: 'face', type: 'cylinder', point: [0, 0, 0], thread: { designation: 'M6' } } as unknown as ElementFacts];
    expect(effectiveTolerance(dim('diameter', { callout: true }), 5, DECIMALS, 'mm', false, facts)).toEqual({ status: 'notApplicable', reason: 'thread' });
  });

  it('the row is the decimals written: trailing zeros dropped give a looser row, and say so', () => {
    const d = dim('linear', { precision: 2 });
    expect(effectiveTolerance(d, 10.5, DECIMALS, 'mm', false)).toMatchObject({ status: 'general', plusMinus: 0.5, basis: '.X', written: '10.5', places: 1, dropped: 1 });
    expect(effectiveTolerance(d, 10.5, DECIMALS, 'mm', true)).toMatchObject({ status: 'general', plusMinus: 0.1, basis: '.XX', written: '10.50', places: 2 });
    expect(effectiveTolerance(d, 10.5, DECIMALS, 'mm', true)).not.toHaveProperty('dropped');
  });

  it('automatic decimals are no one\'s choice: nothing is said of dropped zeros', () => {
    expect(effectiveTolerance(dim('linear'), 10.5, DECIMALS)).toMatchObject({ status: 'general', written: '10.5' });
    expect(effectiveTolerance(dim('linear'), 10.5, DECIMALS)).not.toHaveProperty('dropped');
  });

  it('a whole number written as one, where the table has no row, has none', () => {
    expect(effectiveTolerance(dim('linear'), 10, DECIMALS)).toMatchObject({ status: 'missing', reason: 'noRow', written: '10', places: 0 });
  });

  it('an inch sheet counts the decimals of the inches', () => {
    // 25.4 mm is written 「1」 in inches: the integer row
    expect(effectiveTolerance(dim('linear'), 25.4, { rule: 'decimals', places: [0.5, null, null, null, null] }, 'in')).toMatchObject({ status: 'general', plusMinus: 0.5, written: '1', places: 0 });
  });

  it('an angle takes the angle tolerance, or has none', () => {
    expect(effectiveTolerance(dim('angle'), 30, DECIMALS)).toMatchObject({ status: 'general', plusMinus: 0.25, angle: true });
    expect(effectiveTolerance(dim('angle'), 30, { rule: 'decimals', places: [1, null, null, null, null] })).toMatchObject({ status: 'missing', reason: 'noAngle' });
  });

  it('no table: missing, so a caller can tell', () => {
    expect(effectiveTolerance(dim('linear'), 10, undefined)).toMatchObject({ status: 'missing', reason: 'noGeneral' });
  });

  it('ISO 2768: by size, broken edges for radii and chamfers, angles by the shorter of two straight edges', () => {
    expect(effectiveTolerance(dim('diameter'), 25, ISO_M)).toMatchObject({ status: 'general', plusMinus: 0.2, basis: 'ISO 2768-m 6–30' });
    expect(effectiveTolerance(dim('radius'), 2, ISO_M)).toMatchObject({ status: 'general', plusMinus: 0.2 });
    expect(effectiveTolerance(dim('chamfer', { size: 1 }), 1, { rule: 'iso2768', isoClass: 'c' })).toMatchObject({ status: 'general', plusMinus: 0.4 });
    expect(effectiveTolerance(dim('linear'), 0.3, ISO_M)).toMatchObject({ status: 'missing', reason: 'tooSmall' });
    const edge = (len: number) => ({ kind: 'edge', type: 'line', point: [0, 0, 0], ends: [[0, 0, 0], [len, 0, 0]] }) as ElementFacts;
    expect(effectiveTolerance(dim('angle'), 30, ISO_M, 'mm', false, [edge(8), edge(60)])).toMatchObject({ status: 'general', plusMinus: 1 });
    expect(effectiveTolerance(dim('angle'), 30, ISO_M, 'mm', false, [edge(80), edge(60)])).toMatchObject({ status: 'general', plusMinus: 20 / 60 });
    const plane = { kind: 'face', type: 'plane', point: [0, 0, 0] } as ElementFacts;
    expect(effectiveTolerance(dim('angle'), 30, ISO_M, 'mm', false, [plane, edge(60)])).toMatchObject({ status: 'missing', reason: 'needsLeg' });
  });

  it('an ordinate dimension: each distance written is a size of its own', () => {
    const list = effectiveTolerances(dim('ordinate', { precision: 1 }), { value: 10, values: [10, 12.5] }, DECIMALS);
    expect(list.map((x) => x.tolerance.status)).toEqual(['missing', 'general']);
  });

  // §3.4: random values, decimals, units and trailing zeros. The decimals counted must be the decimals the sheet writes, read off the dimension's own text
  // (an independent path: dimensionText formats the whole dimension).
  it('counts the decimals the dimension text writes, on 300 random dimensions', () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    let general = 0;
    for (let i = 0; i < 300; i++) {
      const kind = (['linear', 'diameter', 'radius', 'angle'] as const)[Math.floor(rnd() * 4)]!;
      const precision = rnd() < 0.2 ? undefined : Math.floor(rnd() * 5);
      const tz = rnd() < 0.5;
      const unit = kind !== 'angle' && rnd() < 0.3 ? 'in' : 'mm';
      const value = Math.round(rnd() * 2000) / (rnd() < 0.5 ? 1 : 8);
      const d = dim(kind, precision === undefined ? {} : { precision });
      const text = dimensionText(d, value, undefined, unit, tz);
      const number = text.replace(/^[ØR]/, '').replace(/°$/, '');
      const all = { rule: 'decimals', places: [1, 1, 1, 1, 1], angle: 1 } as GeneralTolerance;
      const tol = effectiveTolerance(d, value, all, unit, tz);
      expect(tol.status, `${kind} ${value} ${precision} ${tz} ${unit}`).toBe('general');
      if (tol.status !== 'general') continue;
      general++;
      expect(tol.written, `${kind} ${value} p${precision} tz${tz} ${unit}: ${text}`).toBe(number);
      if (kind !== 'angle') expect(tol.places).toBe(writtenPlaces(number));
    }
    expect(general).toBe(300);
  });
});

describe('on the sheet', () => {
  const withTol = (g: GeneralTolerance, sheet: Record<string, unknown> = {}): DrawingDoc =>
    applyDrawingCommand(createEmptyDrawing(), { type: 'setSheet', sheet: { ...sheet, generalTolerance: g } });

  it('beside the title block where there is room: the views keep all their area', () => {
    const bare = sheetMetrics(page(createEmptyDrawing()).sheet);
    const m = sheetMetrics(page(withTol(DECIMALS)).sheet);
    expect(m.generalToleranceBox).toBeDefined();
    const b = m.generalToleranceBox!;
    expect(b.x + b.w).toBeCloseTo(m.titleBlock.x, 9);
    expect(b.x).toBeGreaterThanOrEqual(m.frame.x);
    expect(m.area).toEqual(bare.area);
  });

  it('on top of the title block where there is not: the views start above it', () => {
    const narrow = { size: 'A4', orientation: 'portrait' } as const;
    const bare = sheetMetrics({ ...page(createEmptyDrawing()).sheet, ...narrow });
    const m = sheetMetrics(page(withTol(DECIMALS, narrow)).sheet);
    const b = m.generalToleranceBox!;
    expect(b.y).toBeGreaterThanOrEqual(m.titleBlock.y + m.titleBlock.h);
    expect(m.area.y).toBeGreaterThanOrEqual(b.y + b.h);
    expect(m.area.y).toBeGreaterThan(bare.area.y);
    expect(m.area.y + m.area.h).toBeCloseTo(bare.area.y + bare.area.h, 9);
  });

  it('clear of the industrial revision table', () => {
    for (const size of ['A4', 'A3', 'A2'] as const) {
      for (const orientation of ['landscape', 'portrait'] as const) {
        const doc = withTol(ISO_M, { template: 'industrial', size, orientation });
        const m = sheetMetrics(page(doc).sheet);
        const b = m.generalToleranceBox!;
        const rev = m.frame.w >= 180 + 76 + 4 ? { x: m.frame.x, y: m.frame.y, w: 76 } : null;
        if (rev && b.y < m.frame.y + 31) expect(b.x, `${size} ${orientation}`).toBeGreaterThanOrEqual(rev.x + rev.w);
        expect(b.x + b.w).toBeLessThanOrEqual(m.frame.x + m.frame.w + 1e-9);
      }
    }
  });

  const texts = (doc: DrawingDoc) => sheetItems(doc).flatMap((i) => (i.kind === 'text' ? [i.text] : []));

  it('writes the rows the table has and only those, the angle and the roughness', () => {
    const t = texts(withTol(DECIMALS));
    expect(t).toContain('UNSPECIFIED TOLERANCES');
    for (const row of ['.X', '.XX', '.XXX', '.XXXX']) expect(t).toContain(row);
    expect(t).not.toContain('X');
    expect(t).toContain('= ±0.5');
    expect(t).toContain('= ±0.01');
    expect(t).toContain('±0.25°');
    expect(t).toContain('Ra 3.2');
  });

  it('names the rule in the title block cell, unless the user wrote their own text', () => {
    expect(texts(withTol(ISO_M))).toContain('ISO 2768-m');
    const own = applyDrawingCommand(withTol(ISO_M), { type: 'setTitle', field: 'generalTolerance', value: 'ISO 2768-mK' });
    expect(texts(own)).toContain('ISO 2768-mK');
  });

  it('the industrial template\'s own tolerance cells stay empty: the table is the one place', () => {
    let doc = applyDrawingCommand(createEmptyDrawing(), { type: 'setSheet', sheet: { template: 'industrial' } });
    doc = applyDrawingCommand(doc, { type: 'setTitle', field: 'tolDec1', value: '±0.7' });
    expect(texts(doc)).toContain('±0.7');
    doc = applyDrawingCommand(doc, { type: 'setSheet', sheet: { generalTolerance: DECIMALS } });
    expect(texts(doc)).not.toContain('±0.7');
  });
});

describe('the drawing check', () => {
  const input = (doc: DrawingDoc, tolerances?: QualityGateInput['tolerances']): QualityGateInput => ({
    doc,
    overlaps: 0,
    textOutOfRange: [],
    clutterCount: 0,
    outside: 0,
    failedDims: [],
    coverage: { complete: true, ways: [], rounds: { missing: [] }, slants: { missing: [] } } as unknown as QualityGateInput['coverage'],
    layout: { pages: [], multiPage: { pass: true, sameSheet: true, uniqueLetters: true, referenceMarked: true }, mainView: { pass: true, revolved: false, axis: null, direction: 'front', sideOn: true }, pass: true } as unknown as QualityGateInput['layout'],
    ...(tolerances ? { tolerances } : {}),
  });
  const rule = (r: ReturnType<typeof evaluateQualityGate>, code: string) => r.rules.find((x) => x.rule === code);
  const doc = applyDrawingCommand(createEmptyDrawing(), { type: 'setSheet', sheet: { generalTolerance: DECIMALS } });

  it('C5: the table counts as the general tolerance', () => {
    expect(rule(evaluateQualityGate(input(createEmptyDrawing())), 'C5')!.pass).toBe(false);
    expect(rule(evaluateQualityGate(input(doc)), 'C5')!.pass).toBe(true);
  });

  it('C8: a written number no row covers fails it, and is named', () => {
    const r = evaluateQualityGate(input(doc, [
      { page: 0, dimension: 'd1', written: '10.5', status: 'general' },
      { page: 0, dimension: 'd2', written: '10', status: 'missing', reason: 'noRow' },
    ]));
    expect(rule(r, 'C8')!.pass).toBe(false);
    expect(rule(r, 'C8')!.detail).toContain('d2 "10" (noRow)');
  });

  it('C8 passes when every number is covered, and is not checked where the page has no table', () => {
    expect(rule(evaluateQualityGate(input(doc, [{ page: 0, dimension: 'd1', status: 'general' }])), 'C8')!.pass).toBe(true);
    expect(rule(evaluateQualityGate(input(createEmptyDrawing(), [{ page: 0, dimension: 'd1', status: 'missing', reason: 'noGeneral' }])), 'C8')!.pass).toBe(true);
    expect(rule(evaluateQualityGate(input(doc)), 'C8')).toBeUndefined();
  });
});
