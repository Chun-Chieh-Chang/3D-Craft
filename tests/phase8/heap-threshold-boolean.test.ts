/**
 * Q2 (2026-12-27): re-measure how long it takes for the 512 MiB worker high-water threshold
 * (`apps/web/src/worker/heap.ts`) to be reached after libcascade 3.1.0, with 2000 boolean cuts
 * and one `wasmMemory.buffer.byteLength` reading after every cut (AGENTS.md §3.1, §3.5).
 * The thread cut is the operation that used to drive the worker restart (ADR 1008 §18).
 */
import { expect, it } from 'vitest';
import { Kernel } from '@3db/kernel';
import { HEAP_GROWTH_LIMIT, shouldRestartHeap } from '../../apps/web/src/worker/heap';

const TURNS = 2000;
const mib = (n: number) => (n / 1048576).toFixed(1);
const FRAME = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] } as const;
const AXIS = { origin: [0, 0, 0] as [number, number, number], dir: [0, 0, 1] as [number, number, number] };
const region = (points: [number, number][]) => ({
  outer: points.map((a, i, p) => ({ kind: 'line', a, b: p[(i + 1) % p.length]!, source: `p:${i}` })),
  holes: [],
});

const heapOf = (k: Kernel): number => {
  const bytes = (k.oc as unknown as { wasmMemory?: { buffer?: { byteLength?: number } } }).wasmMemory?.buffer?.byteLength;
  expect(bytes).toBeGreaterThan(0);
  return bytes!;
};

it('2000 thread cuts, reading the real heap after each: does the 512 MiB restart ever fire?', async () => {
  const k = await Kernel.load();
  const tube = k.revolve(FRAME as never, [region([[3.6, 0], [7, 0], [7, 12], [3.6, 12]]) as never], AXIS, 2 * Math.PI).shape;
  const tool = k.thread(FRAME as never, [region([[3.5, -0.75], [4.3, -0.35], [4.3, 0.35], [3.5, 0.75]]) as never],
    { axis: AXIS, pitch: 2.5, starts: 1, hand: 'right', from: 0, to: 8 }).shape;
  const base = heapOf(k);
  const live = k.liveShapes;
  const marks: string[] = [];
  let firstRestart = -1;
  let firstGrowth: number | null = null;
  let max = base;
  const t0 = Date.now();
  for (let i = 1; i <= TURNS; i++) {
    k.release(k.boolean('cut', tube, tool).shape);
    const current = heapOf(k);
    max = Math.max(max, current);
    if (firstGrowth === null && current > base) firstGrowth = i;
    if (firstRestart < 0 && shouldRestartHeap(current, base)) firstRestart = i;
    if (i % 200 === 0) marks.push(`${i}:${mib(current - base)}`);
  }
  expect(k.liveShapes).toBe(live);
  console.log(`2000 thread cuts: base ${mib(base)} MiB, growth ${mib(max - base)} MiB, first growth ${firstGrowth}, restart at ${firstRestart} (limit ${mib(HEAP_GROWTH_LIMIT)} MiB), ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  console.log(`growth by cut (MiB above base): ${marks.join(' ')}`);
  expect(firstRestart).toBe(-1);
}, 1_200_000);
