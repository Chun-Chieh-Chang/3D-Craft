/** ADR 1008 §21: what these calculations make, they delete; a place that forgets is named by its line. The heap itself is measured in `kept-heap.test.ts`. */
import { expect, it } from 'vitest';
import { Kernel } from '../src';
import { watchUndeleted } from '../../../tests/support/undeleted';
import { __body, sample } from './exact-round-fuzz.kit';
import { threaded } from './kept.kit';

it('a cut thread built, meshed and weighed, and an exact round, leave no object undeleted', async () => {
  const k = await Kernel.load();
  const s = sample(41);
  const round = __body(k, s);
  const thread = () => { const a = threaded(k); k.mesh(a); k.massProps(a); k.release(a); };
  const fillet = () => { k.release(k.fillet(round.shape, round.edges, s.r, undefined, undefined, true).shape); expect(k.exactRoundLog.some((x) => x.outcome === 'exact')).toBe(true); };
  // the first turn makes what the kernel keeps for good
  thread();
  fillet();
  const watch = watchUndeleted(k);
  for (const turn of [thread, fillet]) {
    watch.forget();
    turn();
    expect(watch.made()).toBeGreaterThan(1000);
    expect(watch.left()).toEqual([]);
  }
  // the control: one that is forgotten is seen
  watch.forget();
  new k.oc.gp_Pnt(1, 2, 3);
  expect(watch.left()).toHaveLength(1);
}, 120_000);
