/**
 * ADR 0310: a view's automatic dimensions leave out what another view writes already. Worked on the golden locating plate as the kernel built it (120 × 15 × 80,
 * 4×Ø9 and 2×Ø8 through, 4×R10 corners), and on hand-made views where the plate has no such case.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { autoDimensions, withoutRepeats, type DimensionDraft, type ElementsResult, type ViewOfModel } from '@3db/drawing';
import { readPartFile } from '@3db/io';
import { Kernel } from '@3db/kernel';
import { dimensionRefs, viewVectors, type Dimension, type DrawingRef, type ViewFeature, type ViewName } from '@3db/model';
import { elementFacts, Regenerator, viewFeatures } from '@3db/regen';
import { PlaneGcsSolver } from '@3db/sketch';

const all = { overall: true, holes: true, callouts: true, positions: true };
let regen: Regenerator;
let body: NonNullable<ReturnType<Regenerator['rebuild']>['body']>;
beforeAll(async () => {
  regen = new Regenerator(await Kernel.load(), await PlaneGcsSolver.create());
  body = regen.rebuild((await readPartFile(new Uint8Array(readFileSync(new URL('../golden/locating-plate.3dbx', import.meta.url))))).doc).body!;
});
afterAll(() => regen.dispose());

const see = (direction: ViewName, viewId: string = direction): ViewOfModel => ({ viewId, axes: viewVectors(direction), features: viewFeatures(body.topology, body.names, viewVectors(direction)) });
const put = (drafts: readonly DimensionDraft[], view: string): Dimension[] => drafts.map((d, i) => ({ ...d, id: `${view}-${i}`, view }) as Dimension);
const linear = (list: readonly DimensionDraft[]) => list.filter((d) => d.kind === 'linear');
/** What the model says of the elements of each dimension, as the worker answers it. */
const facts = (dims: readonly Dimension[]) =>
  new Map(dims.map((d): [string, ElementsResult] => {
    const got = dimensionRefs(d).map((r) => elementFacts(body.topology, body.names, r));
    return [d.id, got.some((g) => 'error' in g) ? { error: 'no' } : ({ elements: got } as ElementsResult)];
  }));

describe('on the locating plate', () => {
  it('the front view after the top: the width is written, the height is not; what is left takes the line nearest the view', () => {
    const top = see('top'), front = see('front');
    const written = put(autoDimensions(top.features, all), 'top');
    const drafts = autoDimensions(front.features, all);
    expect(linear(drafts)).toHaveLength(2);
    const r = withoutRepeats(drafts, front, [top, front], written);
    expect(r.repeats).toBe(1);
    expect(r.drafts).toHaveLength(1);
    expect(r.drafts[0]).toMatchObject({ kind: 'linear', orientation: 'vertical', offset: 10 });
  });

  it('seen from behind (x the other way) everything the front has is a repeat, and from below everything the top has', () => {
    for (const [a, b] of [['front', 'back'], ['top', 'bottom']] as const) {
      const first = see(a), second = see(b);
      const drafts = autoDimensions(second.features, { ...all, positions: false });
      expect(drafts.length).toBeGreaterThan(1);
      const r = withoutRepeats(drafts, second, [first], put(autoDimensions(first.features, all), a));
      expect(r).toEqual({ drafts: [], repeats: drafts.length });
    }
  });

  it('from below the holes are measured from the other end: a different distance is not a repeat', () => {
    const top = see('top'), bottom = see('bottom');
    const drafts = autoDimensions(bottom.features, { overall: false, holes: false, positions: true });
    const written = autoDimensions(top.features, { overall: false, holes: false, positions: true });
    const r = withoutRepeats(drafts, bottom, [top], put(written, 'top'));
    // the bottom view starts from the datum planes at its own left and lower side; only those the top view starts from too can be repeats
    const topStarts = new Set(linear(written).map((d) => (d.kind === 'linear' ? d.a.name : '')));
    const shared = linear(drafts).filter((d) => d.kind === 'linear' && topStarts.has(d.a.name));
    expect(r.repeats).toBe(shared.length);
    expect(r.repeats).toBeLessThan(drafts.length);
    expect(r.drafts).toHaveLength(drafts.length - shared.length);
  });

  it('a reference dimension, one in the user\'s own words and one of the same view do not count as written', () => {
    const top = see('top'), front = see('front');
    const drafts = autoDimensions(front.features, all);
    const written = put(autoDimensions(top.features, all), 'top');
    for (const patch of [{ reference: true }, { text: 'SEE TABLE' }, { view: 'front' }]) expect(withoutRepeats(drafts, front, [top, front], written.map((d) => ({ ...d, ...patch }) as Dimension))).toEqual({ drafts, repeats: 0 });
    expect(withoutRepeats(drafts, front, [], written).repeats).toBe(0);
  });

  it('a hole whose other dimension does not say what the callout says is dimensioned again', () => {
    const top = see('top'), again = see('top', 'detail');
    const plain = put(autoDimensions(top.features, { ...all, callouts: false }), 'top');
    const holes = { overall: false, holes: true, positions: false };
    expect(withoutRepeats(autoDimensions(again.features, holes), again, [top], plain).drafts).toEqual([]);
    const left = withoutRepeats(autoDimensions(again.features, { ...holes, callouts: true }), again, [top], plain).drafts;
    expect(left.map((d) => d.kind)).toEqual(['diameter', 'diameter']);
  });

  it('a pitch circle and one hole of four do not size the four', () => {
    const top = see('top'), again = see('top', 'detail');
    const drafts = autoDimensions(again.features, { overall: false, holes: true, positions: false }).filter((d) => d.kind === 'diameter' && d.count === 4);
    expect(drafts).toHaveLength(1);
    const { count: _count, ...one } = drafts[0] as Extract<DimensionDraft, { kind: 'diameter' }>;
    expect(withoutRepeats(drafts, again, [top], put([one], 'top')).repeats).toBe(0);
    expect(withoutRepeats(drafts, again, [top], put([{ ...one, pitch: true }], 'top')).repeats).toBe(0);
    expect(withoutRepeats(drafts, again, [top], put(drafts, 'top')).repeats).toBe(1);
    // one each on all four does
    const four = again.features.filter((f) => f.type === 'circle' && f.full && Math.abs(f.radius - 4.5) < 1e-6);
    expect(four).toHaveLength(4);
    expect(withoutRepeats(drafts, again, [top], put(four.map((f) => ({ ...one, ref: f.ref })), 'top')).repeats).toBe(1);
    expect(withoutRepeats(drafts, again, [top], put(four.slice(1).map((f) => ({ ...one, ref: f.ref })), 'top')).repeats).toBe(0);
  });

  it('ordinates: written places leave the list, and one with none left goes; an ordinate stands for the linear dimensions it writes', () => {
    const top = see('top'), front = see('front');
    const ordinate = { overall: true, holes: false, positions: true, ordinate: true };
    const written = put(autoDimensions(top.features, ordinate), 'top');
    const r = withoutRepeats(autoDimensions(front.features, { ...all, holes: false }), front, [top], written);
    expect(r.repeats).toBe(1);
    const again = see('top', 'detail');
    expect(withoutRepeats(autoDimensions(again.features, ordinate), again, [top], written).drafts).toEqual([]);
    // only the overall width is written: the ordinate along x keeps the holes
    const width = linear(autoDimensions(top.features, { overall: true, holes: false, positions: false })).filter((d) => d.kind === 'linear' && d.orientation === 'horizontal');
    const full = autoDimensions(again.features, ordinate);
    const part = withoutRepeats(full, again, [top], put(width, 'top'));
    expect(part.repeats).toBe(1);
    const refs = (list: readonly DimensionDraft[], axis: string) => list.flatMap((d) => (d.kind === 'ordinate' && d.axis === axis ? d.refs : [])).length;
    expect([refs(part.drafts, 'x'), refs(part.drafts, 'y')]).toEqual([refs(full, 'x') - 1, refs(full, 'y')]);
  });

  it('dimensions put by hand on edges and corners count, by what the model says of them', () => {
    const top = see('top'), front = see('front');
    const drafts = autoDimensions(front.features, all);
    // the edges of the two ends of the plate, and the holes' rims
    const edges = body.topology.edges.map((e, i) => ({ e, ref: { kind: 'edge', name: body.names.edges[i]! } as DrawingRef }));
    const x = top.features.filter((f) => f.type === 'plane' && f.axis === 'x').map((f) => (f.type === 'plane' ? f.coord : 0));
    const at = (c: number) => edges.find(({ e }) => e.curve === 'line' && Math.abs(e.dir![0]) < 1e-9 && Math.abs(e.mid[0] - c) < 1e-6)!.ref;
    const a = at(Math.min(...x)), b = at(Math.max(...x));
    const width: DimensionDraft = { kind: 'linear', a, b, orientation: 'horizontal', offset: -10 };
    const written = put([width], 'top');
    expect(withoutRepeats(drafts, front, [top], written, facts(written)).repeats).toBe(1);
    // what the elements are is not known yet: kept
    expect(withoutRepeats(drafts, front, [top], written).repeats).toBe(0);
    // measured from the middle of an edge: a point the facts of the edge do not give
    const middle = put([{ ...width, a: { ...a, point: 'midpoint' } as DrawingRef }], 'top');
    expect(withoutRepeats(drafts, front, [top], middle, facts(middle)).repeats).toBe(0);
    const again = see('top', 'detail');
    const nine = autoDimensions(again.features, { overall: false, holes: true, positions: false }).filter((d) => d.kind === 'diameter' && d.count === 4);
    const rims = edges.filter(({ e }) => e.geometry?.type === 'circle' && Math.abs(e.geometry.radius - 4.5) < 1e-6);
    const round = put(rims.map(({ ref }): DimensionDraft => ({ kind: 'diameter', ref, angle: 45 })), 'top');
    expect(rims.length).toBeGreaterThanOrEqual(4);
    expect(withoutRepeats(nine, again, [top], round, facts(round)).repeats).toBe(1);
  });
});

describe('on hand-made views', () => {
  const ref = (name: string): DrawingRef & { kind: 'face' } => ({ kind: 'face', name });
  const plane = (name: string, axis: 'x' | 'y', coord: number): ViewFeature => ({ type: 'plane', ref: ref(name), axis, coord, area: 10 });
  const hole = (name: string, x: number, y: number, radius = 3): ViewFeature => ({ type: 'circle', ref: ref(name), centre: [x, y], radius, convex: false, full: true, outward: 45 });
  const view = (viewId: string, direction: ViewName, features: ViewFeature[]): ViewOfModel => ({ viewId, axes: viewVectors(direction), features });
  const from = (a: string, b: string): DimensionDraft => ({ kind: 'linear', a: ref(a), b: ref(b), orientation: 'horizontal', offset: -10 });

  it('two holes that only happen to be as far along are not one place', () => {
    const top = view('top', 'top', [plane('L', 'x', 0), hole('h1', 20, 5)]);
    const front = view('front', 'front', [plane('L', 'x', 0), hole('h2', 20, 5)]);
    expect(withoutRepeats([from('L', 'h2')], front, [top], put([from('L', 'h1')], 'top')).repeats).toBe(0);
    const side: ViewFeature = { type: 'axis', ref: ref('h1'), from: [20, 0], to: [20, 9], radius: 3 };
    expect(withoutRepeats([from('L', 'h1')], view('front', 'front', [plane('L', 'x', 0), side]), [top], put([from('L', 'h1')], 'top')).repeats).toBe(1);
  });

  it('the same distance somewhere else, or along another way, is not a repeat', () => {
    const top = view('top', 'top', [plane('A', 'x', 0), plane('B', 'x', 20), plane('C', 'x', 40)]);
    const front = view('front', 'front', top.features as ViewFeature[]);
    const right = view('right', 'right', top.features as ViewFeature[]);
    const written = put([from('A', 'B')], 'top');
    expect(withoutRepeats([from('B', 'C')], front, [top], written).repeats).toBe(0);
    expect(withoutRepeats([from('B', 'A')], front, [top], written).repeats).toBe(1);
    expect(withoutRepeats([from('A', 'B')], right, [top], written).repeats).toBe(0);
  });

  it('the same part twice in an assembly has two of everything round', () => {
    const inOf = (f: ViewFeature, part: string) => ({ ...f, ref: { ...f.ref, in: part } as DrawingRef }) as ViewFeature;
    const top = view('top', 'top', [inOf(hole('h', 0, 0), 'c1')]);
    const again = view('detail', 'top', [inOf(hole('h', 30, 0), 'c2'), inOf(hole('h', 0, 0), 'c1')]);
    const size = (part: string): DimensionDraft => ({ kind: 'diameter', ref: { ...ref('h'), in: part } as DrawingRef, angle: 45 });
    expect(withoutRepeats([size('c2')], again, [top], put([size('c1')], 'top')).repeats).toBe(0);
    expect(withoutRepeats([size('c1')], again, [top], put([size('c1')], 'top')).repeats).toBe(1);
  });

  it('a view turned 45 degrees measures another way, though the numbers agree', () => {
    const top = view('top', 'top', [plane('A', 'x', 0), plane('B', 'x', 20)]);
    const s = Math.SQRT1_2;
    const turned: ViewOfModel = { viewId: 'aux', axes: { dir: [-s, 0, -s], up: [0, 1, 0] }, features: top.features };
    expect(withoutRepeats([from('A', 'B')], turned, [view('front', 'front', top.features as ViewFeature[])], put([from('A', 'B')], 'front')).repeats).toBe(0);
  });

  it('a size: a pitch circle, a reference and the user\'s own words do not write it; the bore under a counterbore is another size on the same axis', () => {
    const top = view('top', 'top', [hole('h', 20, 5, 3), hole('cb', 20, 5, 5)]);
    const again: ViewOfModel = { ...top, viewId: 'detail' };
    const size = (name: string, patch: object = {}) => ({ kind: 'diameter', ref: ref(name), angle: 45, ...patch }) as DimensionDraft;
    const repeats = (written: DimensionDraft) => withoutRepeats([size('h')], again, [top], put([written], 'top')).repeats;
    expect(repeats(size('h'))).toBe(1);
    expect(repeats({ kind: 'radius', ref: ref('h'), angle: 45 })).toBe(1);
    expect(repeats(size('h', { pitch: true }))).toBe(0);
    expect(repeats(size('h', { reference: true }))).toBe(0);
    expect(repeats(size('h', { text: 'SEE TABLE' }))).toBe(0);
    expect(repeats(size('cb'))).toBe(0);
  });

  it('a count that fits no set of equal holes is kept: which ones it stands for is not known', () => {
    const top = view('top', 'top', [hole('a', 0, 0), hole('b', 9, 0), hole('c', 18, 0)]);
    const two = { kind: 'diameter', ref: ref('a'), angle: 45, count: 2 } as DimensionDraft;
    expect(withoutRepeats([two], { ...top, viewId: 'detail' }, [top], put([two], 'top')).repeats).toBe(0);
  });

  it('what is left moves up into the lines of what was taken out, in order', () => {
    const features = [plane('A', 'x', 0), plane('B', 'x', 20), plane('C', 'x', 40), plane('D', 'x', 60)];
    const top = view('top', 'top', features), front = view('front', 'front', features);
    const line = (b: string, offset: number) => ({ ...from('A', b), offset }) as DimensionDraft;
    const r = withoutRepeats([line('B', -10), line('C', -17), line('D', -24)], front, [top], put([from('A', 'B')], 'top'));
    expect(r.drafts).toEqual([line('C', -10), line('D', -17)]);
  });

  it('200 random parts: what is left out is written elsewhere, what is kept is not, and doing it again leaves nothing out of nothing', () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    let left = 0, kept = 0;
    for (let n = 0; n < 200; n++) {
      const w = 10 + Math.floor(rnd() * 5) * 10, d = 10 + Math.floor(rnd() * 5) * 10, h = 10 + Math.floor(rnd() * 5) * 10;
      const holes = Array.from({ length: Math.floor(rnd() * 5) }, (_, i) => ({ name: `h${i}`, x: 1 + Math.floor(rnd() * (w - 2)), y: 1 + Math.floor(rnd() * (d - 2)), r: 1 + Math.floor(rnd() * 3) }));
      const ends = (axis: 'x' | 'y', lo: string, hi: string, size: number) => [plane(lo, axis, 0), plane(hi, axis, size)];
      const top = view('top', 'top', [...ends('x', 'L', 'R', w), ...ends('y', 'F', 'K', d), ...holes.map((q) => hole(q.name, q.x, q.y, q.r))]);
      const front = view('front', 'front', [...ends('x', 'L', 'R', w), ...ends('y', 'B', 'T', h), ...holes.map((q): ViewFeature => ({ type: 'axis', ref: ref(q.name), from: [q.x, 0], to: [q.x, h], radius: q.r }))]);
      const option = { overall: rnd() < 0.7, holes: rnd() < 0.7, positions: rnd() < 0.7, ordinate: rnd() < 0.3 };
      const written = put(autoDimensions(top.features, option), 'top');
      const drafts = autoDimensions(front.features, { overall: true, holes: true, positions: true });
      const r = withoutRepeats(drafts, front, [top], written);
      // the width is the only size the two share, and the top view writes it with the overall size or with its ordinates
      const width = option.overall || (option.positions && option.ordinate);
      expect(r.repeats, `#${n}`).toBe(width ? 1 : 0);
      expect(r.drafts.length + r.repeats, `#${n}`).toBe(drafts.length);
      expect(withoutRepeats(autoDimensions(top.features, option), { ...top, viewId: 'detail' }, [top], written).drafts, `#${n}`).toEqual([]);
      left += r.repeats;
      kept += r.drafts.length;
    }
    expect(left).toBeGreaterThan(50);
    expect(kept).toBeGreaterThan(50);
  });
});
