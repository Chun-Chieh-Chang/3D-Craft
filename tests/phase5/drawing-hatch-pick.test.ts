// Choosing a part of an assembly by its hatching in a section view (ADR 0321): which part is at a point of the sheet, against real cuts of shapes whose place is known.
import { beforeAll, describe, expect, it } from 'vitest';
import { Kernel } from '@3db/kernel';
import { projectDrawingView, type DrawingProjection } from '@3db/regen';
import { hatchedPartAt, partHatchLines, resolveLines, toSheet, viewItems, type PlacedView, type ViewLines } from '@3db/drawing';
import { DrawingHistory, applyDrawingCommand, createEmptyDrawing, hatchPartsOf, hatchStyleOf, page, type DrawingDoc, type DrawingView } from '@3db/model';
import { DrawingStore, type DrawingHost } from '../../apps/web/src/state/drawing';

type P = [number, number];
type ProfileRegion = Parameters<Kernel['extrude']>[1][number];
const square = (x0: number, y0: number, x1: number, y1: number) => {
  const r: P[] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  return r.map((a, i) => ({ kind: 'line' as const, a, b: r[(i + 1) % 4]!, source: `e${x0},${i}` }));
};
/** A 40 × 40 frame with a 20 × 20 window, a 20 × 20 block that fills the window, and a block of its own; and the same frame with a block 4 mm too large, pressed in. */
const FRAME: ProfileRegion = { outer: square(-20, -20, 20, 20), holes: [square(-10, -10, 10, 10).reverse().map((e) => ({ ...e, a: e.b, b: e.a }))] };
const within = (p: P, r: number, at: P = [0, 0]) => Math.max(Math.abs(p[0] - at[0]), Math.abs(p[1] - at[1])) < r;
let cut: ViewLines, pressed: ViewLines, open: ViewLines;

beforeAll(async () => {
  const k = await Kernel.load();
  const plane = { origin: [0, 0, 0] as [number, number, number], xDir: [1, 0, 0] as [number, number, number], yDir: [0, 1, 0] as [number, number, number], normal: [0, 0, 1] as [number, number, number] };
  const made = (regions: ProfileRegion) => k.extrude(plane, [regions], [0, 0, 10]).shape;
  const frame = made(FRAME), core = made({ outer: square(-10, -10, 10, 10), holes: [] }), wide = made({ outer: square(-14, -14, 14, 14), holes: [] });
  const part = (shape: number, component: string, x = 0) => ({ shape: shape as typeof frame, component, pose: { position: [x, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] }, mirrored: false });
  const project = (parts: ReturnType<typeof part>[]): ViewLines => {
    const out: DrawingProjection = projectDrawingView(k, parts, { dir: [0, 0, -1], up: [0, 1, 0] }, { origin: [0, 0, 5], normal: [0, 0, 1] });
    expect(out.cutRegions?.map((r) => r.component)).toEqual(parts.map((p) => p.component));
    return { ...out, tangent: [], tangentHidden: [] };
  };
  try {
    cut = project([part(frame, 'frame'), part(core, 'core'), part(core, 'apart', 60)]);
    pressed = project([part(frame, 'frame'), part(wide, 'wide')]);
    open = project([part(frame, 'frame'), part(core, 'apart', 60)]);
  } finally { for (const s of [frame, core, wide]) k.release(s); }
});

const parent: DrawingView = { id: 'p', name: 'p', source: 'a.3dba', direction: 'top' };
const section: DrawingView = { id: 's', kind: 'section', name: 's', parent: 'p', label: 'A', line: [[-60, 0], [90, 0]] };
const at1: PlacedView = { id: 's', at: [100, 100], centre: [30, 0], w: 130, h: 40, scale: 1 };
const pick = (lines: ViewLines | null, placed: PlacedView, view: P, v: DrawingView = section, views: DrawingView[] = [parent, section]) =>
  hatchedPartAt(lines, placed, toSheet(placed, view[0], view[1]), hatchStyleOf(v, views), hatchPartsOf(v, views));

describe('the part under a point of a section', () => {
  it('is the one whose cut face is there, between its lines too; none in a hole, between parts or beyond them', () => {
    expect(pick(cut, at1, [15, 0])).toBe('frame'); expect(pick(cut, at1, [0, 0])).toBe('core'); expect(pick(cut, at1, [60, 5])).toBe('apart');
    expect(pick(cut, at1, [30, 0])).toBeNull(); expect(pick(cut, at1, [0, 25])).toBeNull();
    expect(pick(open, at1, [0, 0])).toBeNull(); expect(pick(open, at1, [-15, 3])).toBe('frame');
  });

  it('agrees with where the parts are, for 300 places, scales and hatchings', () => {
    let seed = 7; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const seen: Record<string, number> = {};
    for (let i = 0; i < 300; i++) {
      const placed: PlacedView = { ...at1, at: [rnd() * 400, rnd() * 300], scale: [0.02, 0.2, 0.5, 1, 5, 50][i % 6]! };
      const v = { ...section, hatch: { spacing: 0.5 + rnd() * 19.5, angle: rnd() * 360 - 180 } };
      const p: P = [rnd() * 110 - 30, rnd() * 50 - 25];
      const truth = within(p, 10) ? 'core' : within(p, 20) ? 'frame' : within(p, 10, [60, 0]) ? 'apart' : null;
      expect(pick(cut, placed, p, v, [parent, v]), `${i}: ${p}`).toBe(truth);
      seen[String(truth)] = (seen[String(truth)] ?? 0) + 1;
    }
    for (const k of ['frame', 'core', 'apart', 'null']) expect(seen[k]).toBeGreaterThan(10);
  });

  it('is the one with the nearest line where parts are modelled into each other, whichever comes first', () => {
    // both have a face between 10 and 14 from the middle; there the frame has a line along y = 2 and the block one along x = 12
    const v = { ...section, hatchParts: [{ component: 'frame', angle: 0, spacing: 4 }, { component: 'wide', angle: 90, spacing: 8 }] };
    const views = [parent, v];
    const flat = (id: string) => partHatchLines(pressed, { ...at1, at: [0, 0], centre: [0, 0] }, id, hatchStyleOf(v), hatchPartsOf(v));
    expect(flat('frame').some((l) => Math.abs(l[1]! - 2) < 1e-9 && Math.abs(l[3]! - 2) < 1e-9)).toBe(true);
    expect(flat('wide').some((l) => Math.abs(l[0]! - 12) < 1e-9 && Math.abs(l[2]! - 12) < 1e-9)).toBe(true);
    expect(pick(pressed, at1, [12, 3.5], v, views)).toBe('wide'); expect(pick(pressed, at1, [10.5, 2], v, views)).toBe('frame');
    expect(pick(pressed, at1, [0, 0], v, views)).toBe('wide'); expect(pick(pressed, at1, [18, 0], v, views)).toBe('frame');
    const other = { ...pressed, cutRegions: [...pressed.cutRegions!].reverse() };
    expect(pick(other, at1, [12, 3.5], v, views)).toBe('wide'); expect(pick(other, at1, [10.5, 2], v, views)).toBe('frame');
  });

  it('is only what a detail or a crop shows of it', () => {
    const detail: DrawingView = { id: 'd', kind: 'detail', name: 'd', parent: 's', centre: [10, 0], radius: 5, label: 'B' };
    const crop: DrawingView = { id: 'c', kind: 'crop', name: 'c', parent: 's', outline: { kind: 'polygon', points: [[-20, -20], [20, -20], [-20, 20]] } };
    const views = [parent, section, detail, crop];
    const doc: DrawingDoc = createEmptyDrawing(); doc.pages[0]!.views.push(...views);
    const lines = resolveLines(doc, new Map([['p', null], ['s', cut]]));
    const big: PlacedView = { id: 'd', at: [50, 50], centre: [10, 0], w: 50, h: 50, scale: 5 };
    expect(pick(lines.get('d')!, big, [6, 0], detail, views)).toBe('core'); expect(pick(lines.get('d')!, big, [14, 0], detail, views)).toBe('frame');
    expect(pick(lines.get('d')!, big, [14, 4], detail, views)).toBeNull(); // in the box, outside the circle
    const cropped: PlacedView = { ...at1, id: 'c', centre: [0, 0] };
    expect(pick(lines.get('c')!, cropped, [-15, 0], crop, views)).toBe('frame'); expect(pick(lines.get('c')!, cropped, [15, 15], crop, views)).toBeNull();
  });

  it('is found on both sides of the band a broken view leaves out, and not in its gap', () => {
    for (const [from, to, gap] of [[-5, 15, 6], [4, 6, 10]] as const) {
      const placed: PlacedView = { ...at1, break: { axis: 0, from, to, gap } };
      const at = (dx: number): string | null => hatchedPartAt(cut, placed, [placed.at[0] + (dx - placed.centre[0]), placed.at[1]], hatchStyleOf(section), new Map());
      expect(at(from - 0.5)).toBe('core'); expect(at(from + gap + 0.5)).toBe(to === 15 ? 'frame' : 'core');
      for (const f of [0.1, 0.5, 0.9]) expect(at(from + gap * f), `${from}..${to} gap ${gap} at ${f}`).toBeNull();
    }
  });

  it('is none for a part drawing, a view without a cut, lines not known, or a point that is not a number', () => {
    const { cutRegions: _, ...own } = cut; const { cut: __, ...flat } = own;
    expect(pick(own, at1, [15, 0])).toBeNull(); expect(pick(flat, at1, [15, 0])).toBeNull(); expect(pick(null, at1, [15, 0])).toBeNull();
    for (const p of [[NaN, 0], [0, Infinity]] as P[]) expect(hatchedPartAt(cut, at1, p, hatchStyleOf(section), new Map())).toBeNull();
    expect(hatchedPartAt(cut, { ...at1, scale: 0 }, at1.at, hatchStyleOf(section), new Map())).toBeNull();
  });
});

it('lights exactly the lines the view draws for that part, each of which is a place to choose it', () => {
  const v = { ...section, hatchParts: [{ component: 'core', angle: 20, spacing: 1.5 }] };
  const only = { ...cut, visible: [], hidden: [] };
  const placed = { ...at1, scale: 2 };
  const drawn = viewItems(v, only, placed, hatchStyleOf(v), hatchPartsOf(v)).map((i) => i.points);
  const lit = ['frame', 'core', 'apart'].map((id) => partHatchLines(only, placed, id, hatchStyleOf(v), hatchPartsOf(v)));
  const edges = cut.cutRegions!.map((r) => r.cut.length);
  // the edges of the cut first, then the hatch
  expect(lit.flatMap((l, i) => l.slice(edges[i]!))).toEqual(drawn);
  lit.forEach((l, i) => {
    expect(l.length).toBeGreaterThan(edges[i]! + 3);
    for (const s of l.slice(edges[i]!)) expect(hatchedPartAt(only, placed, [(s[0]! + s[2]!) / 2, (s[1]! + s[3]!) / 2], hatchStyleOf(v), hatchPartsOf(v))).toBe(['frame', 'core', 'apart'][i]);
  });
  expect(partHatchLines(only, placed, 'gone', hatchStyleOf(v), new Map())).toEqual([]);
  expect(partHatchLines(null, placed, 'core', hatchStyleOf(v), new Map())).toEqual([]);
});

describe('what is chosen', () => {
  const host = { changed: () => {}, notify: () => {}, projectFolder: async () => null, api: {} } as unknown as DrawingHost;
  const store = (parts = ['a', 'b']) => {
    const doc = applyDrawingCommand(createEmptyDrawing(), { type: 'insertViews', views: [parent, section, { ...section, id: 'u', label: 'B' }] });
    const d = new DrawingStore(host, { doc, handle: null, fileName: null, folder: '', untitled: 'x', project: null });
    d.cutParts = (view) => (view === 'p' ? [] : parts.map((id, order) => ({ id, name: id, order })));
    return d;
  };
  const s = (d: DrawingStore) => [d.getState().selected, d.getState().hatchPart?.component ?? null];

  it('is the view and the part, until something else is chosen', () => {
    const d = store();
    expect(d.selectHatchPart('s', 'b')).toBe(true); expect(s(d)).toEqual(['s', 'b']); expect(d.getState().selection).toEqual([{ kind: 'view', id: 's' }]);
    d.execute({ type: 'setView', viewId: 's', patch: { hatchParts: [{ component: 'b', angle: 10 }] } }); expect(s(d)).toEqual(['s', 'b']);
    d.undo(); expect(s(d)).toEqual(['s', 'b']);
    d.select('s'); expect(s(d)).toEqual(['s', null]);
    for (const leave of [() => d.select('u'), () => d.clearSelection(), () => d.select(null), () => d.pick([{ kind: 'view', id: 'u' }], 'toggle')]) {
      d.selectHatchPart('s', 'a'); expect(s(d)[1]).toBe('a'); leave(); expect(s(d)[1]).toBeNull();
    }
  });

  it('is nothing new where there is no choice between parts, and gone with its view', () => {
    const one = store(['a']); one.select('u'); expect(one.selectHatchPart('s', 'a')).toBe(false); expect(s(one)).toEqual(['u', null]);
    const d = store(); d.select('u');
    expect(d.selectHatchPart('s', 'gone')).toBe(false); expect(d.selectHatchPart('p', 'a')).toBe(false); expect(s(d)).toEqual(['u', null]);
    d.selectHatchPart('s', 'a'); d.execute({ type: 'deleteViews', viewIds: ['s'] }); expect(d.getState().hatchPart).toBeNull();
    d.undo(); expect(page(d.getState().doc).views.some((v) => v.id === 's')).toBe(true); expect(s(d)).toEqual([null, null]);
  });

  it('may be a part of a locked view: its hatching can be set, only its place is fixed', () => {
    const h = new DrawingHistory(applyDrawingCommand(createEmptyDrawing(), { type: 'insertViews', views: [parent, { ...section, locked: true }] }));
    h.execute({ type: 'setView', viewId: 's', patch: { hatchParts: [{ component: 'b', spacing: 2 }] } });
    expect(page(h.doc).views[1]!.hatchParts).toEqual([{ component: 'b', spacing: 2 }]);
  });
});
