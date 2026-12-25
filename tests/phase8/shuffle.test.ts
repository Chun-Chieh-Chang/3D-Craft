/** A random part is the same on every computer (ADR 1009): the order comes from the seed alone, not from how the engine sorts. */
import { expect, it } from 'vitest';
import { shuffled } from '../support/shuffle';
import { sample } from './recognize-multi-window.kit';

it('the order follows from the numbers drawn, and nothing is lost', () => {
  const draws = [0.1, 0.9, 0.2, 0.8];
  let i = 0;
  const from = [0, 90, 180, 270];
  // 90 before 0; 180 after 0; 270 before 0 and after 90
  expect(shuffled(from, () => draws[i++]!)).toEqual([90, 270, 0, 180]);
  expect(i).toBe(4);
  expect(from).toEqual([0, 90, 180, 270]);
  expect(shuffled([], () => 0)).toEqual([]);
});

it('the parts of the seeds are the ones CI has had: windows and where they are', () => {
  expect([18, 78, 57].map((s) => sample(s).windows.map((w) => w.at))).toEqual([[180, 0], [0, 270, 180, 90], [0, 270, 90, 180]]);
});
