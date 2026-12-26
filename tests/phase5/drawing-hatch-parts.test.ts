// The hatching of single parts in a section view (ADR 0311): what is stored, who has it, and what is drawn from real cuts.
import { beforeAll, expect, it } from 'vitest';
import { Kernel, type ShapeId } from '@3db/kernel';
import { projectDrawingView, type DrawingProjection } from '@3db/regen';
import { applyDrawingCommand, autoHatchStyle, createEmptyDrawing, DRAWING_SCHEMA_VERSION, DrawingHistory, hatchPartsOf, hatchStyleOf, leafName, page, parseDrawing, serializeDrawing, type DrawingView, type AssemblyDoc, type HatchPart, type SourceTree } from '@3db/model';
import { buildScene, resolveLines, viewItems, type PlacedView, type ViewLines } from '@3db/drawing';

const parent: DrawingView = { id: 'p', name: 'assembly', source: 'a.3dba', direction: 'top' };
const section = (id: string): DrawingView => ({ id, kind: 'section', name: id, parent: 'p', label: id.toUpperCase(), line: [[-60, 0], [60, 0]] });
const detail: DrawingView = { id: 'd', kind: 'detail', name: 'd', parent: 's', centre: [0, 0], radius: 100, label: 'D' };
const start = () => applyDrawingCommand(createEmptyDrawing(), { type: 'insertViews', views: [parent, section('s'), section('u'), detail] });
const COMPONENTS = ['c1', 'c2', 'c3/x', 'c1@m1'];

let cut: DrawingProjection;
beforeAll(async () => {
  const k = await Kernel.load();
  const ring = [[0, 0], [20, 0], [20, 20], [0, 20]] as [number, number][];
  const shape: ShapeId = k.extrude({ origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, [{ outer: ring.map((a, i) => ({ kind: 'line' as const, a, b: ring[(i + 1) % 4]!, source: `e${i}` })), holes: [] }], [0, 0, 10]).shape;
  try {
    // touching boxes along x: part i is between 20 i - 40 and 20 i - 20
    cut = projectDrawingView(k, COMPONENTS.map((component, i) => ({ shape, component, pose: { position: [20 * i - 40, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] }, mirrored: false })), { dir: [0, 0, -1], up: [0, 1, 0] }, { origin: [0, 0, 5], normal: [0, 0, 1] });
  } finally { k.release(shape); }
  expect(cut.cutRegions?.map((r) => r.component)).toEqual(COMPONENTS);
});

const placed: PlacedView = { id: 's', at: [0, 0], centre: [0, 0], w: 80, h: 20, scale: 1 };
/** The hatch drawn over each part: its angle (0 to 180) and the distance between neighbouring lines, measured on the lines. */
function drawn(view: DrawingView, views: readonly DrawingView[], lines: ViewLines = cut, at = placed) {
  const items = viewItems(view, { ...lines, visible: [], hidden: [], tangent: [], tangentHidden: [] }, at, hatchStyleOf(view, views), hatchPartsOf(view, views));
  return COMPONENTS.map((_, i) => {
    const mine = items.map((x) => x.points.map((c) => c / at.scale)).filter((p) => Math.min(p[0]!, p[2]!) >= 20 * i - 40 - 1e-6 && Math.max(p[0]!, p[2]!) <= 20 * i - 20 + 1e-6);
    expect(mine.length).toBeGreaterThan(1);
    const [x0, y0, x1, y1] = mine.reduce((a, b) => (Math.hypot(b[2]! - b[0]!, b[3]! - b[1]!) > Math.hypot(a[2]! - a[0]!, a[3]! - a[1]!) ? b : a)) as [number, number, number, number];
    const a = Math.atan2(y1 - y0, x1 - x0);
    const rows = [...new Set(mine.map((p) => Math.round((-p[0]! * Math.sin(a) + p[1]! * Math.cos(a)) * at.scale * 1e6) / 1e6))].sort((m, n) => m - n);
    return { angle: Math.round((((a * 180) / Math.PI + 360) % 180) * 1e6) / 1e6 % 180, spacing: Math.min(...rows.slice(1).map((r, j) => r - rows[j]!)) };
  });
}
const same = (a: { angle: number; spacing: number }, angle: number, spacing: number) => {
  expect(Math.abs(Math.sin(((a.angle - angle) * Math.PI) / 180))).toBeLessThan(1e-6);
  expect(a.spacing).toBeCloseTo(spacing, 4);
};
const set = (h: DrawingHistory, viewId: string, hatchParts: HatchPart[] | null) => h.execute({ type: 'setView', viewId, patch: { hatchParts } });

it('draws the chosen part as set and leaves its neighbours automatic', () => {
  const h = new DrawingHistory(start());
  const views = () => page(h.doc).views;
  const at = (id: string) => views().find((v) => v.id === id)!;
  const auto = drawn(at('s'), views());
  same(auto[0]!, 45, 3); same(auto[1]!, 135, 3); same(auto[2]!, 45, 3.75); same(auto[3]!, 135, 3.75);
  set(h, 's', [{ component: 'c2', spacing: 1.5, angle: 20 }, { component: 'c1@m1', spacing: 2, angle: -60 }]);
  const own = drawn(at('s'), views());
  same(own[0]!, 45, 3); same(own[1]!, 20, 1.5); same(own[2]!, 45, 3.75); same(own[3]!, 120, 2);
  // the rest still follow the view's own hatching; the chosen ones do not
  h.execute({ type: 'setView', viewId: 's', patch: { hatch: { spacing: 1, angle: 0 } } });
  const based = drawn(at('s'), views());
  same(based[0]!, 0, 1); same(based[1]!, 20, 1.5); same(based[2]!, 0, 1.25); same(based[3]!, 120, 2);
  // one number set: the other goes on following the view
  set(h, 's', [{ component: 'c3/x', angle: 80 }, { component: 'c2', spacing: 2 }]);
  h.execute({ type: 'setView', viewId: 's', patch: { hatch: { spacing: 2, angle: 30 } } });
  const half = drawn(at('s'), views());
  same(half[1]!, 120, 2); same(half[2]!, 80, 2.5);
  // the other section of the same assembly is as it was
  expect(drawn(at('u'), views())).toEqual(auto);
});

it('a detail follows its section, part by part, and may say otherwise', () => {
  const h = new DrawingHistory(start());
  const views = () => page(h.doc).views;
  const of = (id: string) => hatchPartsOf(views().find((v) => v.id === id)!, views());
  set(h, 's', [{ component: 'c1', spacing: 2, angle: 10 }, { component: 'c2', spacing: 4, angle: 30 }]);
  expect([...of('d')]).toEqual([['c1', { spacing: 2, angle: 10 }], ['c2', { spacing: 4, angle: 30 }]]);
  set(h, 'd', [{ component: 'c2', spacing: 1, angle: 70 }]);
  expect(of('d').get('c2')).toEqual({ spacing: 1, angle: 70 });
  expect(of('d').get('c1')).toEqual({ spacing: 2, angle: 10 });
  expect(of('s').get('c2')).toEqual({ spacing: 4, angle: 30 });
  set(h, 'd', null);
  expect(of('d').get('c2')).toEqual({ spacing: 4, angle: 30 });
  expect(of('u').size).toBe(0);
  // one number of a detail's own leaves the other the section's
  set(h, 'd', [{ component: 'c2', angle: 70 }]);
  expect(of('d').get('c2')).toEqual({ spacing: 4, angle: 70 });
  set(h, 'd', null);
  const lines = resolveLines(h.doc, new Map([['s', cut]])).get('d')!;
  const own = drawn(views().find((v) => v.id === 'd')!, views(), lines);
  same(own[0]!, 10, 2); same(own[1]!, 30, 4);
});

it('the sheet itself is drawn with it, in the section and in its detail', () => {
  const h = new DrawingHistory(start());
  const lines = new Map<string, ViewLines | null>([['p', cut], ['s', cut], ['u', cut]]);
  const slopes = () => {
    const { scene } = buildScene(h.doc, lines);
    return (id: string) => new Set(scene.items.filter((i) => i.kind === 'polyline' && i.style === 'thin' && i.points.length === 4 && i.owner === `view:${id}`).map((i) => { const p = (i as { points: number[] }).points; return Math.round(((Math.atan2(p[3]! - p[1]!, p[2]! - p[0]!) * 180) / Math.PI + 360) % 180); }));
  };
  const before = slopes();
  for (const id of ['s', 'u', 'd']) { expect(before(id).has(45), id).toBe(true); expect(before(id).has(20)).toBe(false); }
  set(h, 's', [{ component: 'c1', spacing: 2, angle: 20 }]);
  const after = slopes();
  expect(after('s').has(20)).toBe(true); expect(after('d').has(20)).toBe(true); expect(after('u').has(20)).toBe(false);
});

it('refuses what cannot be drawn and changes nothing', () => {
  const h = new DrawingHistory(start());
  const before = serializeDrawing(h.doc);
  const ok = { component: 'c1', spacing: 3, angle: 45 };
  const bad: unknown[] = [
    ...[0, -1, 0.499, 20.001, NaN, Infinity, '3', undefined].map((spacing) => [{ ...ok, spacing }]),
    ...[-180.001, 180.001, NaN, Infinity, null].map((angle) => [{ ...ok, angle }]),
    [{ ...ok, component: '' }], [{ ...ok, component: ' ' }], [{ spacing: 3, angle: 45 }], [{ ...ok, component: 4 }], [null], [{ component: 'c1' }], [ok, { ...ok, angle: 1 }], 'c1', { c1: ok },
  ];
  for (const parts of bad) expect(() => set(h, 's', parts as HatchPart[]), JSON.stringify(parts)).toThrow();
  expect(() => set(h, 'p', [ok])).toThrow();
  expect(serializeDrawing(h.doc)).toBe(before);
  for (const [spacing, angle] of [[0.5, -180], [20, 180]] as const) expect(() => set(h, 's', [{ ...ok, spacing, angle }])).not.toThrow();
  // a file written by hand is held to the same
  const file = JSON.parse(serializeDrawing(h.doc));
  file.pages[0].views.find((v: DrawingView) => v.id === 's').hatchParts = [{ ...ok, spacing: 0 }];
  expect(() => parseDrawing(JSON.stringify(file))).toThrow();
});

it('is undone, put back, written and read; an older file has none', () => {
  const h = new DrawingHistory(start());
  const own = () => page(h.doc).views.find((v) => v.id === 's')!.hatchParts;
  set(h, 's', [{ component: 'c1', spacing: 2, angle: 10 }]);
  h.undo(); expect(own()).toBeUndefined();
  h.redo(); expect(own()).toEqual([{ component: 'c1', spacing: 2, angle: 10 }]);
  expect(parseDrawing(serializeDrawing(h.doc))).toEqual(h.doc);
  expect(DRAWING_SCHEMA_VERSION).toBeGreaterThanOrEqual(53);
  expect(JSON.parse(serializeDrawing(h.doc)).schemaVersion).toBe(DRAWING_SCHEMA_VERSION);
  set(h, 's', []); expect('hatchParts' in page(h.doc).views[1]!).toBe(false);
  const old = JSON.parse(serializeDrawing(h.doc)); old.schemaVersion = 52;
  expect(parseDrawing(JSON.stringify(old))).toEqual(h.doc);
});

it('a part far down the list, spaced wider than may be typed, still takes an angle of its own', () => {
  const auto = autoHatchStyle({ spacing: 3, angle: 45 }, 46);
  expect(auto.spacing).toBeGreaterThan(20);
  const h = new DrawingHistory(start());
  expect(() => set(h, 's', [{ component: 'c1', angle: 10 }])).not.toThrow();
  for (const angle of [-180, 0, 91, 180]) for (const order of [0, 1]) {
    const got = autoHatchStyle({ spacing: 3, angle }, order).angle;
    expect(Math.abs(got)).toBeLessThanOrEqual(180);
    expect(Math.abs(Math.sin(((got - angle - 90 * order) * Math.PI) / 180))).toBeLessThan(1e-9);
  }
});

it('200 random settings are drawn as set, at three scales', () => {
  let seed = 311;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  for (let n = 0; n < 200; n++) {
    const parts = COMPONENTS.filter(() => rnd() < 0.5).map((component) => ({ component, spacing: 0.5 + Math.round(rnd() * 25) / 10, angle: Math.round(rnd() * 360 - 180) }));
    const base = { spacing: 0.5 + Math.round(rnd() * 20) / 10, angle: Math.round(rnd() * 360 - 180) };
    const view = { ...section('s'), hatch: base, ...(parts.length ? { hatchParts: parts } : {}) } as DrawingView;
    const scale = [0.5, 1, 2][n % 3]!;
    drawn(view, [parent, view], cut, { ...placed, scale }).forEach((d, i) => {
      const want = parts.find((p) => p.component === COMPONENTS[i]) ?? autoHatchStyle(base, i);
      same(d, want.angle, want.spacing);
    });
  }
});

it('the parts are named as in the assembly tree, through sub-assemblies and patterns', () => {
  const component = (id: string, file: string, instance: number) => ({ id, file, instance, fixed: true, placement: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } });
  const inner = { files: [{ id: 'f', path: 'parts/pin.3dbx' }], components: [component('x', 'f', 1), component('y', 'f', 2)] } as unknown as AssemblyDoc;
  const doc = { files: [{ id: 'f', path: '../base.v2.3dbx' }, { id: 'g', path: 'sub.3dba' }], components: [component('c1', 'f', 1), component('c2', 'g', 3)], patterns: [{ id: 'm1', name: '鏡射1' }] } as unknown as AssemblyDoc;
  const trees: Record<string, SourceTree> = { c1: { kind: 'part', key: 'k' }, c2: { kind: 'assembly', doc: inner, children: { x: { kind: 'part', key: 'p' }, y: { kind: 'part', key: 'p' } } } };
  const name = (id: string) => leafName(doc, trees, id);
  expect(['c1', 'c2/y', 'c1@m1', 'c2/x@m1#2,1', 'c1@gone', 'nope', 'c2/nope'].map(name)).toEqual(['base.v2<1>', 'sub<3>/pin<2>', 'base.v2<1> (鏡射1)', 'sub<3>/pin<1> (鏡射1 2,1)', 'base.v2<1> (gone)', 'nope', 'sub<3>/nope']);
});
