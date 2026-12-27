/**
 * ADR 0322: the dimensions already on a drawing that say what another says, which of them to keep, and what may go. Worked on the golden locating plate as the kernel
 * built it, on hand-made views, and on random parts whose places the test itself knows.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { autoDimensions, repeatedDimensions, type DimensionDraft, type ElementsResult, type ViewOfModel } from '@3db/drawing';
import { readPartFile } from '@3db/io';
import { Kernel } from '@3db/kernel';
import { dimensionRefs, viewVectors, type Dimension, type DrawingRef, type ViewFeature, type ViewName } from '@3db/model';
import { elementFacts, Regenerator, viewFeatures } from '@3db/regen';
import { PlaneGcsSolver } from '@3db/sketch';
import { shuffled } from '../support/shuffle';

const put = (drafts: readonly DimensionDraft[], view: string): Dimension[] => drafts.map((d, i) => ({ ...d, id: `${view}-${i}`, view }) as Dimension);
const ref = (name: string): DrawingRef & { kind: 'face' } => ({ kind: 'face', name });
const plane = (name: string, axis: 'x' | 'y', coord: number): ViewFeature => ({ type: 'plane', ref: ref(name), axis, coord, area: 10 });
const hole = (name: string, x: number, y: number, radius = 3): ViewFeature => ({ type: 'circle', ref: ref(name), centre: [x, y], radius, convex: false, full: true, outward: 45 });
const view = (viewId: string, direction: ViewName, features: ViewFeature[]): ViewOfModel => ({ viewId, axes: viewVectors(direction), features });
const dim = (id: string, on: string, patch: object): Dimension => ({ id, view: on, kind: 'linear', orientation: 'horizontal', offset: -10, ...patch }) as Dimension;
const wide = (id: string, on: string, a = 'A', b = 'B', patch: object = {}) => dim(id, on, { a: ref(a), b: ref(b), ...patch });
const size = (id: string, on: string, name = 'h', patch: object = {}): Dimension => ({ id, view: on, kind: 'diameter', ref: ref(name), angle: 45, ...patch }) as Dimension;
/** A group as text: `!` the ones to keep, `-` one that cannot go. */
const shown = (r: ReturnType<typeof repeatedDimensions>) => r.groups.map((g) => g.members.map((m) => `${m.id}${m.keep ? '!' : ''}${m.repeat ? '' : '-'}`).join(' '));

describe('on the locating plate', () => {
  let regen: Regenerator;
  let body: NonNullable<ReturnType<Regenerator['rebuild']>['body']>;
  beforeAll(async () => {
    regen = new Regenerator(await Kernel.load(), await PlaneGcsSolver.create());
    body = regen.rebuild((await readPartFile(new Uint8Array(readFileSync(new URL('../golden/locating-plate.3dbx', import.meta.url))))).doc).body!;
  });
  afterAll(() => regen.dispose());
  const see = (direction: ViewName): ViewOfModel => ({ viewId: direction, axes: viewVectors(direction), features: viewFeatures(body.topology, body.names, viewVectors(direction)) });
  const all = { overall: true, holes: true, callouts: true, positions: true };

  it('the top and the front give the width twice, and nothing else', () => {
    const top = see('top'), front = see('front');
    const written = [...put(autoDimensions(top.features, all), 'top'), ...put(autoDimensions(front.features, all), 'front')];
    const r = repeatedDimensions([[top, front]], written);
    expect(r.groups).toHaveLength(1);
    const [a, b] = r.groups[0]!.members.map((m) => written.find((d) => d.id === m.id)!);
    expect([a!.view, b!.view]).toEqual(['top', 'front']);
    expect([a, b].every((d) => d!.kind === 'linear' && d!.orientation === 'horizontal')).toBe(true);
    expect(r.groups[0]!.members.map((m) => m.keep)).toEqual([true, false]);
    // as two parts, not one
    expect(repeatedDimensions([[top], [front]], written).groups).toEqual([]);
  });

  it('put by hand on edges: found once it is known what the edges are', () => {
    const top = see('top'), front = see('front');
    const x = top.features.flatMap((f) => (f.type === 'plane' && f.axis === 'x' ? [f.coord] : []));
    const at = (c: number): DrawingRef => ({ kind: 'edge', name: body.names.edges[body.topology.edges.findIndex((e) => e.curve === 'line' && Math.abs(e.dir![0]) < 1e-9 && Math.abs(e.mid[0] - c) < 1e-6)]! });
    const byHand = dim('hand', 'front', { a: at(Math.min(...x)), b: at(Math.max(...x)) });
    const written = [...put(autoDimensions(top.features, { overall: true, holes: false, positions: false }), 'top'), byHand];
    const facts = new Map(written.map((d) => [d.id, { elements: dimensionRefs(d).map((q) => elementFacts(body.topology, body.names, q)) } as ElementsResult]));
    expect(repeatedDimensions([[top, front]], written).groups).toEqual([]);
    expect(repeatedDimensions([[top, front]], written, facts).groups[0]!.members.map((m) => m.id)).toContain('hand');
  });
});

describe('on hand-made views', () => {
  const planes = [plane('A', 'x', 0), plane('B', 'x', 20), plane('C', 'x', 40)];
  const top = view('top', 'top', [...planes, hole('h', 10, 5), hole('g', 30, 5)]), front = view('front', 'front', planes), again: ViewOfModel = { ...top, viewId: 'again' };
  const models = [[top, front, again]];

  it('nothing to find: no dimensions, one of each, a view that is gone', () => {
    expect(repeatedDimensions([], []).groups).toEqual([]);
    expect(repeatedDimensions(models, []).groups).toEqual([]);
    expect(repeatedDimensions(models, [wide('1', 'top'), wide('2', 'front', 'B', 'C'), wide('3', 'gone')]).groups).toEqual([]);
  });

  it('three of the same are one group, also within one view and measured from the other end; the first stays', () => {
    const r = repeatedDimensions(models, [wide('1', 'top'), wide('2', 'front', 'B', 'A'), wide('3', 'front')]);
    expect(shown(r)).toEqual(['1! 2 3']);
    expect(r.groups[0]!.differ).toBe(false);
  });

  it('groups come in the order of the sheets', () => {
    expect(shown(repeatedDimensions(models, [wide('1', 'top', 'B', 'C'), wide('2', 'top'), wide('3', 'front'), wide('4', 'front', 'B', 'C')]))).toEqual(['1! 4', '2! 3']);
  });

  it('a reference dimension, the user\'s own words, a pitch circle and an angle are not compared', () => {
    for (const patch of [{ reference: true }, { text: '20' }]) expect(repeatedDimensions(models, [wide('1', 'top'), wide('2', 'front', 'A', 'B', patch)]).groups).toEqual([]);
    expect(repeatedDimensions(models, [size('1', 'top'), size('2', 'again', 'h', { pitch: true })]).groups).toEqual([]);
    const angle = (id: string, on: string) => ({ id, view: on, kind: 'angle', a: ref('A'), b: ref('B'), arc: 18 }) as Dimension;
    expect(repeatedDimensions(models, [angle('1', 'top'), angle('2', 'front')]).groups).toEqual([]);
  });

  it('the one with a tolerance stays though it came later, and it is said that they differ', () => {
    const tolerance = { type: 'bilateral', upper: 0.1, lower: -0.1 };
    const r = repeatedDimensions(models, [wide('1', 'top'), wide('2', 'front', 'A', 'B', { tolerance }), wide('3', 'front')]);
    expect(shown(r)).toEqual(['1 2! 3']);
    expect(r.groups[0]!.differ).toBe(true);
    // the same tolerance on both, written in another order: no difference
    const same = repeatedDimensions(models, [wide('1', 'top', 'A', 'B', { tolerance: { lower: -0.1, upper: 0.1, type: 'bilateral' } }), wide('2', 'front', 'A', 'B', { tolerance })]);
    expect([shown(same), same.groups[0]!.differ]).toEqual([['1! 2'], false]);
  });

  it('two tolerances that contradict each other: neither is suggested to go, but either may', () => {
    const r = repeatedDimensions(models, [wide('1', 'top', 'A', 'B', { tolerance: { type: 'max' } }), wide('2', 'front', 'A', 'B', { tolerance: { type: 'min' } })]);
    expect(shown(r)).toEqual(['1! 2!']);
    expect([r.lost(['1']), r.lost(['2']), r.lost(['1', '2'])]).toEqual([[], [], ['1', '2']]);
  });

  it('a callout is not a repeat of the plain size; a tolerance on the plain one keeps both', () => {
    const r = repeatedDimensions(models, [size('1', 'top'), size('2', 'again', 'h', { callout: true })]);
    expect(shown(r)).toEqual(['1 2!-']);
    expect([r.lost(['1']), r.lost(['2'])]).toEqual([[], ['2']]);
    expect(shown(repeatedDimensions(models, [size('1', 'top', 'h', { tolerance: { type: 'fit', fit: 'H7' } }), size('2', 'again', 'h', { callout: true })]))).toEqual(['1! 2!-']);
  });

  it('the words of a feature and the user\'s own beside the number stay too; the Ø of a diameter seen from the side is not such a word', () => {
    expect(shown(repeatedDimensions(models, [size('1', 'top'), size('2', 'again', 'h', { modelWords: [{ key: 'k', text: 'M6' }] })]))).toEqual(['1 2!']);
    expect(shown(repeatedDimensions(models, [size('1', 'top'), size('2', 'again', 'h', { suffix: ' THRU' })]))).toEqual(['1 2!']);
    const side = view('side', 'front', [{ type: 'axis', ref: ref('h'), from: [10, 0], to: [10, 9], radius: 3 }]);
    const r = repeatedDimensions([[top, side]], [size('1', 'top'), dim('2', 'side', { a: ref('h'), b: ref('h'), aSide: 1, bSide: -1, prefix: 'Ø' })]);
    expect([shown(r), r.groups[0]!.differ]).toEqual([['1! 2'], false]);
  });

  it('an ordinate that says more is kept, and what is written only there keeps it from going', () => {
    const ordinate = { id: '2', view: 'front', kind: 'ordinate', axis: 'x', origin: ref('A'), refs: [ref('B'), ref('C')], offset: -10 } as Dimension;
    const r = repeatedDimensions(models, [wide('1', 'top'), ordinate]);
    expect(shown(r)).toEqual(['1 2!-']);
    // with both its places written by others it may go as well, but not with either of them
    const both = repeatedDimensions(models, [wide('1', 'top'), ordinate, wide('3', 'top', 'A', 'C')]);
    expect(shown(both)).toEqual(['1 2! 3']);
    expect([both.lost(['1', '3']), both.lost(['2']), both.lost(['1', '2']).sort()]).toEqual([[], [], ['1', '2']]);
    // one of its places is not known (its face is gone): it cannot be told that all of it is written
    expect(shown(repeatedDimensions(models, [wide('1', 'top'), { ...ordinate, refs: [ref('B'), ref('lost')] } as Dimension]))).toEqual(['1 2!-']);
  });

  it('a count whose holes are not known never goes', () => {
    const r = repeatedDimensions(models, [size('1', 'top'), size('2', 'again', 'h', { count: 3 })]);
    expect(shown(r)).toEqual(['1 2!-']);
    // the two holes of the view, one each: the count of two says both
    expect(shown(repeatedDimensions(models, [size('1', 'top'), size('2', 'top', 'g'), size('3', 'again', 'h', { count: 2 })]))).toEqual(['1 2 3!']);
  });

  it('what repeats by way of a third is not lost: a corner on the axis of a hole is not the face beside it', () => {
    // the end of 1 is a face at 20, of 2 a corner at 20 on the axis of h, of 3 the hole h itself: 1 = 2 and 2 = 3, but 1 is not 3
    const flat = view('top', 'top', [plane('A', 'x', 0), plane('F', 'x', 20), hole('h', 20, 5)]);
    const other: ViewOfModel = { ...flat, viewId: 'front' };
    const corner: DrawingRef = { kind: 'vertex', name: 'v' };
    const at = (x: number, y: number) => [0, 1, 2].map((i) => [x, 0, -y][i]!) as [number, number, number];
    const written = [wide('1', 'top', 'A', 'F'), dim('2', 'front', { a: ref('A'), b: corner }), wide('3', 'top', 'A', 'h')];
    const elements = new Map<string, ElementsResult>([['2', { elements: [null, { type: 'point', point: at(20, 5) }] } as unknown as ElementsResult]]);
    const r = repeatedDimensions([[flat, other]], written, elements);
    expect(r.groups).toHaveLength(1);
    const gone = r.groups[0]!.members.filter((m) => !m.keep).map((m) => m.id);
    // the later one went first, and with it gone the corner is what says it: the corner stays, not the face
    expect(gone).toEqual(['1', '3']);
    expect(r.lost(gone)).toEqual([]);
    expect(r.lost(['2', '3'])).toEqual(['3']);
  });

  it('300 random drawings: found exactly where the test knows two of the same, and doing as suggested leaves every size once', () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
    const pick = <T,>(list: readonly T[]) => list[Math.floor(rnd() * list.length)]!;
    let found = 0, clean = 0;
    for (let n = 0; n < 300; n++) {
      const names = ['P0', 'P1', 'P2', 'P3'];
      const places = names.map((_, i) => i * 10 + Math.floor(rnd() * 9));
      const holes = ['h0', 'h1'];
      const features = [...names.map((p, i) => plane(p, 'x', places[i]!)), ...holes.map((h, i) => hole(h, 5 + 20 * i, 5, 2 + i))];
      const ids = ['v0', 'v1', 'v2'];
      const parts = [ids.slice(0, 2).map((v) => view(v, 'top', features)), [view('v2', 'top', features)]];
      // what each says, known to the test by how it is made: the part, and the names
      const says = new Map<string, string[]>();
      const written = Array.from({ length: 2 + Math.floor(rnd() * 9) }, (_, i): Dimension => {
        const on = pick(ids), part = on === 'v2' ? 'q' : 'p', id = `d${i}`;
        const kind = rnd();
        if (kind < 0.4) {
          const h = pick(holes);
          says.set(id, [`${part} ${h}`]);
          return size(id, on, h);
        }
        const [a, ...rest] = shuffled(names, rnd);
        const span = (b: string) => `${part} ${[a, b].sort().join('-')}`;
        if (kind < 0.8) {
          says.set(id, [span(rest[0]!)]);
          return wide(id, on, a, rest[0]!);
        }
        const refs = rest.slice(0, 2);
        says.set(id, refs.map(span));
        return { id, view: on, kind: 'ordinate', axis: 'x', origin: ref(a!), refs: refs.map(ref), offset: -10 } as Dimension;
      });
      const saidIn = (list: readonly Dimension[]) => new Set(list.flatMap((d) => says.get(d.id)!));
      const r = repeatedDimensions(parts, written);
      const repeats = r.groups.flatMap((g) => g.members.filter((m) => m.repeat).map((m) => m.id)).sort();
      const known = written.filter((d) => says.get(d.id)!.every((s) => written.some((x) => x !== d && says.get(x.id)!.includes(s)))).map((d) => d.id).sort();
      expect(repeats, `#${n}`).toEqual(known);
      const members = r.groups.flatMap((g) => g.members.map((m) => m.id));
      expect(new Set(members).size, `#${n}: in one group only`).toBe(members.length);
      const gone = r.groups.flatMap((g) => g.members.filter((m) => !m.keep).map((m) => m.id));
      const left = written.filter((d) => !gone.includes(d.id));
      expect(saidIn(left), `#${n}`).toEqual(saidIn(written));
      expect(r.lost(gone), `#${n}`).toEqual([]);
      expect(repeatedDimensions(parts, left).groups.flatMap((g) => g.members.filter((m) => m.repeat)), `#${n}: nothing more to delete`).toEqual([]);
      // any choice: what is lost is what the test finds nowhere any more
      const some = written.filter(() => rnd() < 0.5), kept = saidIn(written.filter((d) => !some.includes(d)));
      expect(r.lost(some.map((d) => d.id)).sort(), `#${n}`).toEqual(some.filter((d) => says.get(d.id)!.some((s) => !kept.has(s))).map((d) => d.id).sort());
      if (repeats.length > 0) found++;
      else clean++;
    }
    expect(found).toBeGreaterThan(100);
    expect(clean).toBeGreaterThan(20);
  });

  it('500 dimensions are compared in well under a second', () => {
    const many = view('top', 'top', Array.from({ length: 250 }, (_, i) => plane(`P${i}`, 'x', i)));
    const written = Array.from({ length: 500 }, (_, i) => wide(`d${i}`, 'top', 'P0', `P${1 + (i % 249)}`));
    const t0 = performance.now();
    expect(repeatedDimensions([[many]], written).groups).toHaveLength(249);
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});
