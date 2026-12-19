/**
 * ADR 0291: where a chain of dimensions decides how far apart the part's two end planes are, the planner writes that overall length once more in brackets, as a
 * reference dimension (ISO 129-1's auxiliary dimension), outermost in its row. Not when one dimension already spans the two ends, not when a round reaches past
 * the end planes (the envelope is then the round's), and not twice when the drawing has it already.
 */
import { expect, it } from 'vitest';
import { viewVectors, type ViewFeature } from '@3db/model';
import { planDrawingDimensions, type DimensionLike, type IntentDimension, type ViewToDimension } from '@3db/drawing';

const plane = (name: string, axis: 'x' | 'y', coord: number, area = 100): ViewFeature => ({ type: 'plane', ref: { kind: 'face', name }, axis, coord, area });
// a stepped bar along x: the ends at 0 and 100, a step at 40; top and bottom at 0 and 20
const bar = (extra: ViewFeature[] = []): ViewToDimension[] => [
  { viewId: 'v1', axes: viewVectors('front'), features: [plane('left', 'x', 0, 400), plane('step', 'x', 40, 50), plane('right', 'x', 100, 300), plane('bottom', 'y', 0, 900), plane('top', 'y', 20, 800), ...extra] },
];
const chain: IntentDimension[] = [
  { a: ['left'], b: ['step'], value: 40 },
  { a: ['step'], b: ['right'], value: 60 },
];
type Linear = { kind: string; a: { name: string }; b: { name: string }; reference?: boolean; offset: number; orientation: string };
const linears = (views: ViewToDimension[], intent: IntentDimension[], existing: DimensionLike[] = []) =>
  planDrawingDimensions(views, existing, { intent }).map((p) => p.draft as unknown as Linear).filter((d) => d.kind === 'linear');
const spans = (d: Linear, a: string, b: string) => (d.a.name === a && d.b.name === b) || (d.a.name === b && d.b.name === a);

it('a chain decides the overall length: it is written in brackets, outermost', () => {
  const dims = linears(bar(), chain);
  const refs = dims.filter((d) => d.reference);
  expect(refs.length).toBe(1);
  expect(spans(refs[0]!, 'left', 'right')).toBe(true);
  const row = dims.filter((d) => d.orientation === refs[0]!.orientation && Math.sign(d.offset) === Math.sign(refs[0]!.offset));
  expect(Math.max(...row.map((d) => Math.abs(d.offset)))).toBe(Math.abs(refs[0]!.offset));
  // the chain itself is written as the designer gave it, and the height (one dimension from the bottom to the top) gets no reference
  expect(dims.filter((d) => !d.reference && (spans(d, 'left', 'step') || spans(d, 'step', 'right'))).length).toBe(2);
  expect(dims.some((d) => d.reference && spans(d, 'bottom', 'top'))).toBe(false);
});

it('no reference where one dimension spans the two ends, or the drawing has it already', () => {
  expect(linears(bar(), [{ a: ['left'], b: ['right'], value: 100 }, chain[0]!]).some((d) => d.reference)).toBe(false);
  const had = { kind: 'linear', view: 'v1', a: { kind: 'face', name: 'left' }, b: { kind: 'face', name: 'right' }, orientation: 'horizontal', offset: 30, reference: true } as unknown as DimensionLike;
  expect(linears(bar(), chain, [had]).some((d) => d.reference)).toBe(false);
});

it('no reference where a round reaches past the end planes', () => {
  // a flange seen side-on at x = 50, Ø120: it reaches -10 .. 110, past both ends
  const flange: ViewFeature = { type: 'axis', ref: { kind: 'face', name: 'flange' }, from: [50, -40], to: [50, 60], radius: 60 };
  expect(linears(bar([flange]), chain).some((d) => d.reference && spans(d, 'left', 'right'))).toBe(false);
});
