/**
 * Bolt circles, sketch arcs and swept paths on a drawing (ADR 0279). The part is the pipe of the SolidWorks "Pipe – Project Curve" tutorial: a path made by
 * projecting a front sketch (30 up, R25, to 65 × 60) onto a top sketch (20, R25, to 65 × 50), a Ø17/Ø15 tube swept along it, and a Ø30 × 3 flange at each end
 * with 12 × Ø2 holes on a Ø25 pitch circle.
 *
 * Before this change the automatic drawing of this part was reported complete with no bend radius on it, and a drawing that wrote the holes as 「12×Ø2」 and
 * 「PCD Ø25」 was reported incomplete unless all 24 holes were also given coordinates (measured 2026-12-10 with the previous autoDrawing.ts).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DRAWING_SCHEMA_VERSION, page, parseDrawing, serializeDrawing, type Command, type Dimension } from '@3db/model';
import { toSvg } from '@3db/drawing';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { drawingOf } from '../src/drawingTools';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-bolt-circle-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const text = (r: Awaited<ReturnType<typeof callTool>>) => JSON.parse((r.content.find((c) => c.type === 'text') as { text: string }).text);
const ok = (r: Awaited<ReturnType<typeof callTool>>) => {
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 2000)).toBeFalsy();
  return r;
};

const datum = (name: string) => ({ kind: 'datum', name });
/** A sketch of concentric circles, its entities named `<p><key>` (so the faces they make are `<feature>:side:<sketch>.<p><key>`). */
const circleSketch = (id: string, p: string, plane: string, x: string, y: string, d: Record<string, string>, seed: [number, number]) => ({
  id, type: 'sketch', name: id, suppressed: false, plane: datum(plane),
  entities: [{ id: `${p}p`, type: 'point', x: seed[0], y: seed[1] }, ...Object.keys(d).map((c) => ({ id: `${p}${c}`, type: 'circle', center: `${p}p`, radius: 1 }))],
  constraints: [
    x === '0' ? { id: `${p}k1`, type: 'vertical', a: `${p}p`, b: '@origin' } : { id: `${p}k1`, type: 'distanceX', a: `${p}p`, b: '@origin', value: x },
    { id: `${p}k2`, type: 'distanceY', a: `${p}p`, b: '@origin', value: y },
    ...Object.entries(d).map(([c, v], i) => ({ id: `${p}k${3 + i}`, type: 'diameter', circle: `${p}${c}`, value: v })),
  ],
});

/**
 * The pipe. `holes` holes on each flange, the first `start` degrees round from the pattern's centre line (0: on the line, as the tutorial has it). `count` is a
 * string so that the pattern's own expression is what is tested.
 */
function pipe(holes = 12, start = 0): Command[] {
  const a = (start * Math.PI) / 180;
  const features = [
    {
      id: 'skF', type: 'sketch', name: 'Path front', suppressed: false, plane: datum('plane:front'),
      entities: [
        { id: 'f0', type: 'point', x: 65, y: 0 }, { id: 'f1', type: 'point', x: 65, y: 30 }, { id: 'fc', type: 'point', x: 40, y: 30 }, { id: 'fT', type: 'point', x: 42.99, y: 54.82 }, { id: 'f3', type: 'point', x: 0, y: 60 },
        { id: 'fL1', type: 'line', p1: 'f0', p2: 'f1' }, { id: 'fA', type: 'arc', center: 'fc', start: 'f1', end: 'fT' }, { id: 'fL2', type: 'line', p1: 'fT', p2: 'f3' },
      ],
      constraints: [
        { id: 'fk1', type: 'horizontal', a: 'f0', b: '@origin' }, { id: 'fk2', type: 'distanceX', a: 'f0', b: '@origin', value: '65' }, { id: 'fk3', type: 'vertical', a: 'fL1' },
        { id: 'fk4', type: 'distance', a: 'fL1', value: '30' }, { id: 'fk5', type: 'tangent', a: 'fL1', b: 'fA' }, { id: 'fk6', type: 'radius', circle: 'fA', value: '25' },
        { id: 'fk7', type: 'tangent', a: 'fA', b: 'fL2' }, { id: 'fk8', type: 'vertical', a: 'f3', b: '@origin' }, { id: 'fk9', type: 'distanceY', a: 'f3', b: '@origin', value: '60' },
      ],
    },
    {
      id: 'skT', type: 'sketch', name: 'Path top', suppressed: false, plane: datum('plane:top'),
      entities: [
        { id: 't0', type: 'point', x: 0, y: 0 }, { id: 't1', type: 'point', x: 0, y: -20 }, { id: 'tc', type: 'point', x: 25, y: -20 }, { id: 'tT', type: 'point', x: 22.01, y: -44.82 }, { id: 't3', type: 'point', x: 65, y: -50 },
        { id: 'tL1', type: 'line', p1: 't0', p2: 't1' }, { id: 'tA', type: 'arc', center: 'tc', start: 't1', end: 'tT' }, { id: 'tL2', type: 'line', p1: 'tT', p2: 't3' },
      ],
      constraints: [
        { id: 'tk1', type: 'coincident', a: 't0', b: '@origin' }, { id: 'tk3', type: 'vertical', a: 'tL1' }, { id: 'tk4', type: 'distance', a: 'tL1', value: '20' },
        { id: 'tk5', type: 'tangent', a: 'tL1', b: 'tA' }, { id: 'tk6', type: 'radius', circle: 'tA', value: '25' }, { id: 'tk7', type: 'tangent', a: 'tA', b: 'tL2' },
        { id: 'tk8', type: 'distanceX', a: 't3', b: '@origin', value: '65' }, { id: 'tk9', type: 'distanceY', a: 't3', b: '@origin', value: '50' },
      ],
    },
    { id: 'pc', type: 'projectedCurve', name: 'Pipe path', suppressed: false, mode: 'sketchOnSketch', sketch: 'skF', secondSketch: 'skT' },
    circleSketch('skP', 'p', 'plane:top', '65', '50', { o: '17', i: '15' }, [65, -50]),
    { id: 'sw', type: 'sweep', name: 'Pipe', suppressed: false, op: 'boss', sketch: 'skP', path: 'pc' },
    circleSketch('skA', 'a', 'plane:top', '65', '50', { o: '30', i: '15' }, [65, -50]),
    { id: 'exA', type: 'extrude', name: 'Flange A', suppressed: false, op: 'boss', sketch: 'skA', dir1: { type: 'blind', depth: '3' } },
    circleSketch('skB', 'b', 'plane:front', '0', '60', { o: '30', i: '15' }, [0, 60]),
    { id: 'exB', type: 'extrude', name: 'Flange B', suppressed: false, op: 'boss', sketch: 'skB', dir1: { type: 'blind', depth: '3' } },
    circleSketch('skHA', 'ha', 'plane:top', `65 + 12.5 * cos(${start})`, `50 - 12.5 * sin(${start})`, { c: '2' }, [65 + 12.5 * Math.cos(a), -50 + 12.5 * Math.sin(a)]),
    { id: 'cutA', type: 'extrude', name: 'Hole A', suppressed: false, op: 'cut', sketch: 'skHA', dir1: { type: 'blind', depth: '3', reverse: true } },
    { id: 'rpX', type: 'refPlane', name: 'Plane x65', suppressed: false, def: { mode: 'offset', plane: datum('plane:right'), distance: '65' } },
    { id: 'rpZ', type: 'refPlane', name: 'Plane z50', suppressed: false, def: { mode: 'offset', plane: datum('plane:front'), distance: '50' } },
    { id: 'axA', type: 'refAxis', name: 'Axis A', suppressed: false, def: { mode: 'planes', plane: datum('rpX'), plane2: datum('rpZ') } },
    { id: 'patA', type: 'pattern', name: 'Holes A', suppressed: false, seeds: ['cutA'], def: { mode: 'circular', axis: datum('axA'), count: String(holes), angle: '360', equal: true } },
    circleSketch('skHB', 'hb', 'plane:front', `12.5 * cos(${start})`, `60 + 12.5 * sin(${start})`, { c: '2' }, [12.5 * Math.cos(a), 60 + 12.5 * Math.sin(a)]),
    { id: 'cutB', type: 'extrude', name: 'Hole B', suppressed: false, op: 'cut', sketch: 'skHB', dir1: { type: 'blind', depth: '3', reverse: true } },
    { id: 'rpY', type: 'refPlane', name: 'Plane y60', suppressed: false, def: { mode: 'offset', plane: datum('plane:top'), distance: '60' } },
    { id: 'axB', type: 'refAxis', name: 'Axis B', suppressed: false, def: { mode: 'planes', plane: datum('plane:right'), plane2: datum('rpY') } },
    { id: 'patB', type: 'pattern', name: 'Holes B', suppressed: false, seeds: ['cutB'], def: { mode: 'circular', axis: datum('axB'), count: String(holes), angle: '360', equal: true } },
  ];
  return features.map((feature, index) => ({ type: 'insertFeature', index, feature })) as unknown as Command[];
}

/** Whether the drawing in the session is already this part's front and top sheet. */
let sheet = false;

async function built(name: string, holes = 12, start = 0): Promise<void> {
  sheet = false;
  await s.newPart();
  const r = await s.apply(pipe(holes, start));
  expect(r.committed, JSON.stringify(r.error ?? r).slice(0, 2000)).toBe(true);
  await s.save(`${name}.3dbx`);
}

type Coverage = { complete: boolean; ways: { way: string; missing: { at: number; refs: string[] }[] }[]; rounds: { missing: { name: string }[] }; paths?: { total: number; determined: number; missing: string[] } };

/**
 * A drawing of the front and top views with no dimension on it. The sheet is made once for each part: making it runs the whole automatic dimensioning (about
 * 15 s for this part), and a test only needs its views, so later calls take the dimensions off the same sheet.
 */
async function bare(): Promise<void> {
  if (!sheet) {
    ok(await callTool(s, 'drawing_create', { main: 'front', projection: 'third', sheet: 'A3', orientation: 'landscape', scale: '1:1', section: false, views: ['up'], path: 'pipe.3dbd', picture: false }));
    sheet = true;
  }
  const all = page(drawingOf(s).doc!).dimensions.map((d) => d.id);
  if (all.length) ok(await callTool(s, 'drawing_apply', { commands: [{ type: 'deleteDimensions', dimensionIds: all }], picture: false }));
}

const face = (name: string) => ({ kind: 'face', name });
const sketch = (name: string) => ({ kind: 'sketch', name });
const HB = 'cutB:side:skHB.hbc', HA = 'cutA:side:skHA.hac';

/**
 * The screenshot's dimensions: the path (30, R25, 60 / 20, R25, 65, 50), each flange's 3, Ø30, 12×Ø2 and PCD Ø25 in the view that sees it face-on, and the
 * tube's Ø17 and Ø15 once (one profile all along the sweep).
 */
function minimal(): Dimension[] {
  return [
    // front: flange B face-on, flange A edge-on
    { id: 'f3', view: 'view1', kind: 'linear', a: face('sw:cap:start'), b: face('exA:cap:end'), orientation: 'vertical', offset: 8 },
    { id: 'f30', view: 'view1', kind: 'linear', a: face('sw:cap:start'), b: { kind: 'edge', name: '{sw:side:skP.po@pc:curve:3|sw:side:skP.po@pc:curve:4}' }, orientation: 'vertical', offset: 16 },
    { id: 'f60', view: 'view1', kind: 'linear', a: face('sw:cap:start'), b: face('exB:side:skB.bo'), orientation: 'vertical', offset: 24 },
    { id: 'fR', view: 'view1', kind: 'radius', ref: sketch('skF:fA'), angle: 60 },
    { id: 'fD30', view: 'view1', kind: 'diameter', ref: face('exB:side:skB.bo'), angle: 135 },
    { id: 'fD15', view: 'view1', kind: 'diameter', ref: face('sw:side:skP.pi@pc:curve:0'), angle: 200 },
    { id: 'fH', view: 'view1', kind: 'diameter', ref: face(HB), angle: 30, count: 12 },
    { id: 'fPCD', view: 'view1', kind: 'diameter', ref: face(HB), angle: 240, pitch: true },
    // top: flange A face-on, flange B edge-on
    { id: 't65', view: 'view2', kind: 'linear', a: face('exB:side:skB.bo'), b: face('exA:side:skA.ao'), orientation: 'horizontal', offset: 10 },
    { id: 't50', view: 'view2', kind: 'linear', a: face('sw:cap:end'), b: face('exA:side:skA.ao'), orientation: 'vertical', offset: 10 },
    { id: 't20', view: 'view2', kind: 'linear', a: face('sw:cap:end'), b: { kind: 'edge', name: '{sw:side:skP.po@pc:curve:0|sw:side:skP.po@pc:curve:1}' }, orientation: 'vertical', offset: 26 },
    { id: 't3', view: 'view2', kind: 'linear', a: face('sw:cap:end'), b: face('exB:cap:end'), orientation: 'vertical', offset: 18 },
    { id: 'tR', view: 'view2', kind: 'radius', ref: sketch('skT:tA'), angle: 225 },
    { id: 'tD30', view: 'view2', kind: 'diameter', ref: face('exA:side:skA.ao'), angle: 45 },
    { id: 'tD17', view: 'view2', kind: 'diameter', ref: face('sw:side:skP.po@pc:curve:4'), angle: 160 },
    { id: 'tH', view: 'view2', kind: 'diameter', ref: face(HA), angle: 20, count: 12 },
    { id: 'tPCD', view: 'view2', kind: 'diameter', ref: face(HA), angle: 250, pitch: true },
  ] as Dimension[];
}

async function insert(dims: Dimension[]): Promise<{ coverage: Coverage; failed: { id: string; error: string }[] }> {
  const r = text(ok(await callTool(s, 'drawing_apply', { commands: [{ type: 'insertDimensions', dimensions: dims }], picture: false })));
  return { coverage: r.drawing.checks.coverage, failed: r.drawing.checks.failed };
}

const build = () => drawingOf(s).build(drawingOf(s).doc!);
const valueOf = (id: string) => {
  const out = build().outcomes.get(id);
  if (!out || 'error' in out) throw new Error(`no value for ${id}: ${JSON.stringify(out)}`);
  return out.value;
};

describe('the pipe (12 holes on each flange, one on the centre line)', () => {
  beforeAll(async () => {
    await built('pipe');
  }, 120_000);

  it('the automatic drawing is no longer called complete without the bend radii', async () => {
    const made = text(ok(await callTool(s, 'drawing_create', { path: 'auto.3dbd', picture: false })));
    sheet = false; // the session now holds the automatic drawing, not the bare sheet
    const c = made.drawing.checks.coverage as Coverage;
    expect(c.paths).toEqual({ total: 2, determined: 0, missing: ['skF:fA', 'skT:tA'] });
    expect(c.complete).toBe(false);
  }, 120_000);

  it('the screenshot\'s dimensions determine it: every way, every size, both bends', async () => {
    await bare();
    const { coverage, failed } = await insert(minimal());
    expect(failed).toEqual([]);
    expect(coverage.ways.flatMap((w) => w.missing)).toEqual([]);
    expect(coverage.rounds.missing).toEqual([]);
    expect(coverage.paths).toEqual({ total: 2, determined: 2, missing: [] });
    expect(coverage.complete).toBe(true);
    // the values are the model's: the sketch's R25, the pattern's Ø25, the path's 30 and 20, the flange centres
    const want: Record<string, number> = { fR: 25, tR: 25, fPCD: 25, tPCD: 25, f30: 30, t20: 20, f60: 60, t65: 65, t50: 50, f3: 3, t3: 3, fH: 2, tH: 2, fD30: 30, tD30: 30, tD17: 17, fD15: 15 };
    for (const [id, v] of Object.entries(want)) expect(valueOf(id), id).toBeCloseTo(v, 6);
    // the R25 draws the path's centre line, which the model has no edge for, and its text is R25
    const items = build().scene.items.filter((i) => (i as { group?: string }).group === 'fR');
    expect(items.some((i) => i.kind === 'polyline' && (i as { style?: string }).style === 'center')).toBe(true);
  }, 240_000);

  it('is minimal: without any one of them the drawing is not complete', async () => {
    const all = minimal();
    const loose: string[] = [];
    for (const d of all) {
      await bare();
      const { coverage } = await insert(all.filter((x) => x.id !== d.id));
      if (coverage.complete) loose.push(d.id);
    }
    expect(loose).toEqual([]);
  }, 900_000);

  it('a PCD does not size the holes: without 12×Ø2 they are missing although their places are given', async () => {
    await bare();
    const { coverage } = await insert(minimal().filter((d) => d.id !== 'fH'));
    expect(coverage.ways.flatMap((w) => w.missing)).toEqual([]);
    expect(coverage.rounds.missing.map((r) => r.name).filter((n) => n.includes('cutB'))).toHaveLength(12);
  }, 240_000);

  it('a reference PCD ties nothing', async () => {
    await bare();
    const { coverage } = await insert(minimal().map((d) => (d.id === 'fPCD' ? { ...d, reference: true } : d)));
    expect(coverage.complete).toBe(false);
    expect(coverage.ways.find((w) => w.way === 'X')!.missing.length).toBeGreaterThan(0);
  }, 240_000);

  it('refuses what does not fit: a leader off the arc, a counted PCD, a PCD on a hole of no bolt circle', async () => {
    await bare();
    const off = await insert([{ id: 'x1', view: 'view2', kind: 'radius', ref: sketch('skT:tA'), angle: 300 } as Dimension]);
    expect(off.failed).toEqual([{ id: 'x1', error: 'The leader must point at the arc: choose an angle between its ends.' }]);
    const counted = await callTool(s, 'drawing_apply', { commands: [{ type: 'insertDimensions', dimensions: [{ id: 'x2', view: 'view1', kind: 'diameter', ref: face(HB), angle: 0, count: 12, pitch: true }] }], picture: false });
    expect(counted.isError).toBe(true);
    const lone = await insert([{ id: 'x3', view: 'view1', kind: 'diameter', ref: face('exB:side:skB.bo'), angle: 0, pitch: true } as Dimension]);
    expect(lone.failed.filter((f) => f.id === 'x3')).toEqual([{ id: 'x3', error: 'These holes are not equal holes equally spaced round one circle in this view.' }]);
  }, 240_000);

  it('keeps the PCD and the arc through a save and an older program refuses the file', async () => {
    await bare();
    await insert(minimal());
    const doc = drawingOf(s).doc!;
    const back = parseDrawing(serializeDrawing(doc));
    expect(page(back).dimensions.find((d) => d.id === 'fPCD')).toMatchObject({ kind: 'diameter', pitch: true });
    expect(page(back).dimensions.find((d) => d.id === 'fR')).toMatchObject({ kind: 'radius', ref: { kind: 'sketch', name: 'skF:fA' } });
    expect(back.schemaVersion).toBe(DRAWING_SCHEMA_VERSION);
    expect(DRAWING_SCHEMA_VERSION).toBeGreaterThanOrEqual(49);
    expect(toSvg(build().scene)).toContain('Ø25');
  }, 240_000);
});

describe('a bolt circle with no hole on a centre line', () => {
  it('needs more than a PCD: the holes\' places stay missing', async () => {
    await built('pipe-15', 12, 15);
    await bare();
    const { coverage, failed } = await insert(minimal());
    expect(failed).toEqual([]);
    expect(valueOf('fPCD')).toBeCloseTo(25, 6);
    expect(coverage.complete).toBe(false);
    const missing = coverage.ways.flatMap((w) => w.missing.flatMap((m) => m.refs));
    expect(missing.some((n) => n.includes('cutB'))).toBe(true);
    expect(missing.some((n) => n.includes('cutA'))).toBe(true);
  }, 240_000);
});

describe.each([3, 6, 8])('%i holes on each flange', (n) => {
  it('one PCD and one counted Ø still determine them', async () => {
    await built(`pipe-${n}`, n, 0);
    await bare();
    const { coverage, failed } = await insert(minimal().map((d) => (d.kind === 'diameter' && d.count ? { ...d, count: n } : d)));
    expect(failed).toEqual([]);
    expect(coverage.complete).toBe(true);
    expect(valueOf('tPCD')).toBeCloseTo(25, 6);
  }, 240_000);
});
