/**
 * ADR 1008 §19: distances, hidden lines and the cells of a drafted spline no longer stay in the heap. Each is counted against the same calculation done as before, on a heap of its own:
 * the control has to grow, or the count shows nothing. "+0" is what these many turns show, not a proof that nothing is ever kept.
 */
import { expect, it } from 'vitest';
import { Kernel } from '../src';
import { asBefore, box, drafted, fill, heapOf, mib, plate } from './kept.kit';

const VIEW = { dir: [-1, -1, -1], up: [0, 0, 1] } as Parameters<Kernel['projectView']>[1];

async function growth(turns: number, before: boolean, setup: (k: Kernel) => () => void) {
  const k = await Kernel.load();
  const ran = before ? asBefore(k) : null;
  const turn = setup(k);
  turn();
  const start = heapOf(k);
  expect(start).toBeGreaterThan(0);
  const live = k.liveShapes;
  for (let i = 0; i < turns; i++) turn();
  expect(k.liveShapes).toBe(live);
  return { grew: heapOf(k) - start, ran };
}

const CASES = [
  { what: 'views of a plate with 24 holes', ran: 'points', turns: 400, setup: (k: Kernel) => { const a = plate(k); return () => void k.projectView(a, VIEW); } },
  { what: 'drafted spline outlines', ran: 'cells', turns: 40, setup: (k: Kernel) => () => k.release(drafted(k).shape) },
  { what: 'distances of two boxes', ran: 'distances', turns: 5000, setup: (k: Kernel) => { const [a, b] = [box(k, 0), box(k, 60)]; fill(k); return () => void k.distance(a, b); } },
] as const;

for (const c of CASES) {
  it(`${c.what}: no more than a tenth of what they left before`, async () => {
    const before = await growth(c.turns, true, c.setup);
    const now = await growth(c.turns, false, c.setup);
    console.log(`${c.what} × ${c.turns}: before ${mib(before.grew)}, now ${mib(now.grew)}`);
    expect(before.ran![c.ran]).toBeGreaterThanOrEqual(c.turns);
    expect(before.grew).toBeGreaterThan(20 * 1048576);
    expect(now.grew).toBeLessThan(before.grew / 10);
  }, 300_000);
}
