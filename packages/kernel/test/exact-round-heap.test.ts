import { expect, it } from 'vitest';
import { Kernel } from '../src';
import { __body, sample } from './exact-round-fuzz.kit';
import { fill } from './kept.kit';

// Forty rebuilds, not six: the first ten or so of any leak land in the heap's spare room and read +0.0 (AGENTS.md §3.5). On this seed, with
// EvalD1/EvalD2 in the hot loops, six rebuilds stayed at 128.0 MiB while forty reached 550.7 MiB.
const REBUILDS = 40;

it('bounds WASM heap growth when rebuilding the same exact rounds', async () => {
  const kernel = await Kernel.load();
  const heapBytes = () => (kernel.oc as unknown as { wasmMemory?: WebAssembly.Memory }).wasmMemory?.buffer?.byteLength ?? NaN;
  const input = sample(41);
  const { shape, edges } = __body(kernel, input);
  expect(edges.length).toBeGreaterThan(0);
  // the room the heap starts with is taken up first, so that what is kept shows after some 25 MiB rather than some 80
  fill(kernel);
  const initial = heapBytes();
  expect(initial).toBeGreaterThan(0);
  const steps: string[] = [];
  try {
    for (let i = 0; i < REBUILDS; i++) {
      const result = kernel.fillet(shape, edges, input.r, undefined, undefined, true);
      try {
        expect(kernel.exactRoundLog.map(({ outcome }) => outcome)).toEqual(['exact', 'exact']);
      } finally {
        kernel.release(result.shape);
      }
      steps.push((heapBytes() / 2 ** 20).toFixed(1));
    }
  } finally {
    kernel.release(shape);
  }
  console.log(`exact-round heap over ${REBUILDS} rebuilds: ${(initial / 2 ** 20).toFixed(1)} -> ${steps.join(' ')} MiB`);
  // Until 2026-12-26 each rebuild kept 0.93 MiB, what the round made being deleted by nobody (ADR 1008 §21), and before 2026-11-10, with EvalD1/EvalD2 in the
  // hot loops, some 10 MiB. The heap grows by a fifth at a time, so one step is more than this.
  expect(heapBytes() - initial).toBeLessThan(16 * 2 ** 20);
}, 300_000);
