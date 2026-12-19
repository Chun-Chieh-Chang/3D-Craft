/**
 * A counted callout (「2×」) sizes the equal elements of its view only when there are exactly that many (ADR 0272): chamfers and angles past the draft range
 * by tilt and size, side-on diameters by radius. The words in a prefix prove nothing.
 */
import { describe, expect, it } from 'vitest';
import { applyDrawingCommand, createEmptyDrawing, DRAWING_SCHEMA_VERSION, page, parseDrawing, serializeDrawing, viewVectors, type Dimension, type DrawingDoc } from '@3db/model';
import { dimensionCoverage, dimensionText, type DimensionLike, type ViewToDimension } from '@3db/drawing';

const ref = (name: string) => ({ kind: 'face' as const, name });
const views = (features: object[]): ViewToDimension[] => [{ viewId: 'v', axes: viewVectors('front'), features } as unknown as ViewToDimension];
const dirAt = (deg: number, mirror = 1): [number, number] => [Math.cos((deg * Math.PI) / 180), mirror * Math.sin((deg * Math.PI) / 180)];
/** The i-th slant on a line of its own. */
const slant = (name: string, i: number, deg: number, area: number) => ({ type: 'slant' as const, ref: ref(name), at: [i * 37, i * i * 11 + 5] as [number, number], dir: dirAt(deg, i % 2 ? -1 : 1), area });
const axis = (name: string, y: number, radius: number, surface?: string) => ({ type: 'axis' as const, ref: ref(name), from: [0, y] as [number, number], to: [10, y] as [number, number], radius, ...(surface ? { surface } : {}) });

const chamfer = (name: string, count?: number) => ({ kind: 'chamfer', view: 'v', ref: ref(name), angle: 45, size: 1, ...(count ? { count } : {}) }) as unknown as DimensionLike;
const angle = (name: string, count?: number) => ({ kind: 'angle', view: 'v', a: ref(name), b: ref('datum'), arc: 6, ...(count ? { count } : {}) }) as unknown as DimensionLike;
const diameter = (name: string, count?: number, prefix = 'Ø') => ({ kind: 'linear', view: 'v', a: ref(name), b: ref(name), aSide: 1, bSide: -1, orientation: 'vertical', offset: 8, prefix, ...(count ? { count } : {}) }) as unknown as DimensionLike;

const determined = (features: object[], d: DimensionLike) => dimensionCoverage(views(features), [d]).slants.determined;
const rounds = (features: object[], d: DimensionLike) => dimensionCoverage(views(features), [d]).rounds.determined;

describe.each([['chamfer', chamfer], ['angle', angle]] as const)('a counted %s', (_label, dim) => {
  const two = [slant('a', 1, 30, 12), slant('b', 2, 30, 12)];
  it('sizes exactly that many equal slants, mirrored ones too', () => {
    expect(determined(two, dim('a', 2))).toBe(2);
    expect(determined(two, dim('a'))).toBe(1);
  });
  it('sizes only the referenced one when the count is too large or too small', () => {
    expect(determined(two, dim('a', 3))).toBe(1);
    expect(determined([...two, slant('c', 3, 30, 12)], dim('a', 2))).toBe(1);
  });
  it('does not count a slant of another tilt or size', () => {
    expect(determined([slant('a', 1, 30, 12), slant('b', 2, 31, 12)], dim('a', 2))).toBe(1);
    expect(determined([slant('a', 1, 30, 12), slant('b', 2, 30, 13)], dim('a', 2))).toBe(1);
    expect(determined([slant('a', 1, 30, 12), slant('b', 2, 60, 12)], dim('a', 2))).toBe(1);
  });
  it('counts the pieces of one cut plane as one', () => {
    const t = dirAt(30);
    const piece = (name: string, s: number, area: number) => ({ type: 'slant' as const, ref: ref(name), at: [s * t[0], s * t[1]] as [number, number], dir: t, area });
    const cut = [piece('a#1', 1, 5), piece('a#2', 9, 7), slant('b', 2, 30, 12)];
    expect(determined(cut, dim('a#1', 2))).toBe(3);
    expect(determined(cut, dim('a#1', 3))).toBe(2);
  });
});

it('a draft angle of 5° or less keeps its old rule', () => {
  const drafts = [slant('a', 1, 1, 12), slant('b', 2, 1, 40), slant('c', 3, 1, 3)];
  expect(determined(drafts, angle('a', 2))).toBe(3);
});

describe('a counted side-on diameter', () => {
  const two = [axis('p', 0, 4), axis('q', 20, 4)];
  it('sizes exactly that many equal cylinders; the prefix alone does not', () => {
    expect(rounds(two, diameter('p', 2))).toBe(2);
    expect(rounds(two, diameter('p'))).toBe(1);
    expect(rounds(two, diameter('p', undefined, '2×Ø'))).toBe(1);
    expect(rounds(two, diameter('p', 3))).toBe(1);
    expect(rounds([axis('p', 0, 4), axis('q', 20, 4.01)], diameter('p', 2))).toBe(1);
  });
  it('counts the faces of one split surface as one', () => {
    const split = [axis('p#1', 0, 4, 's'), axis('p#2', 0, 4, 's'), axis('q', 20, 4)];
    expect(rounds(split, diameter('p#1', 2))).toBe(3);
    expect(rounds(split, diameter('p#1', 3))).toBe(2);
  });
});

it('fuzz: 200 random sets, a count covers the group only when it is the true number', () => {
  let seed = 7;
  const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1));
  let exact = 0;
  for (let k = 0; k < 200; k++) {
    const equal = int(2, 5);
    const others = int(0, 4);
    const deg = 10 + random() * 70;
    const area = 1 + random() * 50;
    const features = [
      ...Array.from({ length: equal }, (_, i) => slant(`e${i}`, i + 1, deg, area)),
      ...Array.from({ length: others }, (_, i) => slant(`o${i}`, equal + i + 1, deg, area * (1.5 + i))),
    ];
    const count = int(2, 7);
    const expected = count === equal ? equal : 1;
    if (count === equal) exact++;
    expect(determined(features, chamfer('e0', count)), `chamfer ${k}`).toBe(expected);
    expect(determined(features, angle('e0', count)), `angle ${k}`).toBe(expected);
    const r = 1 + random() * 20;
    const axes = [...Array.from({ length: equal }, (_, i) => axis(`e${i}`, i * 50, r)), ...Array.from({ length: others }, (_, i) => axis(`o${i}`, (equal + i) * 50, r + 1 + i))];
    expect(rounds(axes, diameter('e0', count)), `diameter ${k}`).toBe(expected);
  }
  expect(exact).toBeGreaterThan(20);
});

describe('the count in the document', () => {
  const linear = { id: 'dim1', view: 'view1', kind: 'linear', a: ref('s'), b: ref('s'), aSide: 1, bSide: -1, orientation: 'vertical', offset: 8, prefix: 'Ø' } as Dimension;
  const distance = { id: 'dim2', view: 'view1', kind: 'linear', a: ref('s'), b: ref('t'), orientation: 'vertical', offset: 8 } as Dimension;
  const ang = { id: 'dim3', view: 'view1', kind: 'angle', a: ref('s'), b: ref('t'), arc: 6 } as Dimension;
  const doc = (): DrawingDoc => {
    let d = createEmptyDrawing();
    d = applyDrawingCommand(d, { type: 'insertViews', views: [{ id: 'view1', name: 'v', source: 'p.3dbx', direction: 'front', display: 'hiddenRemoved' }] } as never);
    return applyDrawingCommand(d, { type: 'insertDimensions', dimensions: [linear, distance, ang] });
  };
  const set = (d: DrawingDoc, dimensionId: string, count: number | null) => applyDrawingCommand(d, { type: 'setDimension', dimensionId, patch: { count } });

  it('is taken by a side-on diameter and an angle, refused for a distance and for a number that is not 2 or more', () => {
    const d = set(set(doc(), 'dim1', 2), 'dim3', 3);
    expect(page(d).dimensions.map((x) => (x as { count?: number }).count)).toEqual([2, undefined, 3]);
    expect('count' in page(set(d, 'dim1', null)).dimensions[0]!).toBe(false);
    expect(() => set(d, 'dim2', 2)).toThrow(/不屬於/);
    for (const bad of [1, 1.5, 0, -2, NaN]) {
      expect(() => set(d, 'dim1', bad), String(bad)).toThrow(/個數/);
      expect(() => set(d, 'dim3', bad), String(bad)).toThrow(/個數/);
    }
  });
  it('is written before the Ø, in a text of the user’s own too, and survives a save', () => {
    const one = page(doc()).dimensions[0]!;
    const two = page(set(doc(), 'dim1', 2)).dimensions[0]!;
    expect(dimensionText(one, 6)).toBe('Ø6');
    expect(dimensionText(two, 6)).toBe('2×Ø6');
    expect(dimensionText({ ...two, text: '<DIM> TYP' }, 6)).toBe('2×6 TYP');
    const d = set(doc(), 'dim1', 2);
    const back = parseDrawing(serializeDrawing(d));
    expect(page(back).dimensions[0]).toMatchObject({ count: 2 });
    expect(back.schemaVersion).toBe(DRAWING_SCHEMA_VERSION);
    expect(DRAWING_SCHEMA_VERSION).toBeGreaterThanOrEqual(47);
  });
});
