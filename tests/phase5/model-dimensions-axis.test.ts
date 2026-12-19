/**
 * ADR 0291: a line of a revolved profile that starts on the revolve axis is a radius, whose diameter the part's own dimensions say — also when its end is held on
 * the axis by a relation (point on curve, midpoint) rather than being one of the axis's own ends. 零件2's top line (「草圖1 d3 = 1.988」) is held that way; it was
 * matched as a linear length and reported only as "no view shows a plane that far".
 */
import { expect, it } from 'vitest';
import type { PartDoc } from '@3db/model';
import { modelDimensions } from '@3db/autodraw';

const profile = (hold: object | null) =>
  ({
    features: [
      {
        id: 'sk', type: 'sketch', name: 'S', suppressed: false,
        entities: [
          { id: 'p1', type: 'point', x: 0, y: 0 }, { id: 'p2', type: 'point', x: 0, y: 30 }, { id: 'p3', type: 'point', x: 0, y: 20 },
          { id: 'p4', type: 'point', x: 4, y: 20 }, { id: 'p5', type: 'point', x: 8, y: 0 },
          { id: 'axis', type: 'line', p1: 'p1', p2: 'p2', construction: true },
          { id: 'l2', type: 'line', p1: 'p1', p2: 'p3' }, { id: 'l3', type: 'line', p1: 'p3', p2: 'p4' },
          { id: 'l4', type: 'line', p1: 'p4', p2: 'p5' }, { id: 'l5', type: 'line', p1: 'p5', p2: 'p1' },
        ],
        constraints: [...(hold ? [hold] : []), { id: 'd3', type: 'distance', a: 'l3', value: '4' }],
      },
      { id: 'rev', type: 'revolve', name: 'R', suppressed: false, sketch: 'sk', axis: 'axis' },
    ],
  }) as unknown as PartDoc;
const faces = ['rev:side:sk.l3', 'rev:side:sk.l4', 'rev:side:sk.l5'];
const outcome = (doc: PartDoc) => {
  const r = modelDimensions(doc, faces);
  return { taken: r.intents.some((i) => i.what.startsWith('S d3')), reason: r.skipped.find((s) => s.what.startsWith('S d3'))?.reason };
};

it('a line held on the revolve axis by point-on-curve or midpoint is a radius', () => {
  for (const hold of [{ id: 'h', type: 'pointOnCurve', point: 'p3', curve: 'axis' }, { id: 'h', type: 'midpoint', point: 'p3', line: 'axis' }]) {
    const o = outcome(profile(hold));
    expect(o.taken, hold.type).toBe(false);
    expect(o.reason, hold.type).toMatch(/radius of a revolved profile/);
  }
});

it('not held on the axis (or held on another line): a length, as before', () => {
  expect(outcome(profile(null)).taken).toBe(true);
  expect(outcome(profile({ id: 'h', type: 'pointOnCurve', point: 'p3', curve: 'l4' })).taken).toBe(true);
});
