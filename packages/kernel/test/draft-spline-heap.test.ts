/**
 * The Emscripten heap over drafted extrusions of a spline outline (ADR 0251), in a file of its own for a fresh heap (AGENTS §3.5). This program's own
 * duty is that every shape it makes is released: `liveShapes` is back where it was after 40 drafts. The heap stays where it was too: the walls are split
 * into cells (`BOPAlgo_MakerVolume`), whose intersections stayed, 4 MiB per call, until ADR 1008 §19 found how to drop them (measured 2026-11-14, before:
 * 400 calls, 128 → 458.9 MiB). `kept-heap.test.ts` counts it against the way it was done before, which does grow.
 */
import { expect, it } from 'vitest';
import { Kernel } from '../src';
import { OUTLINE } from './draft-spline.kit';

const XY = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const DRAFTS = 40;

it('releases every shape it makes over 40 drafted extrusions, and leaves the heap where it was', async () => {
  const run = async (draft: number | undefined) => {
    const kernel = await Kernel.load();
    const heap = () => (kernel.oc as unknown as { wasmMemory?: WebAssembly.Memory }).wasmMemory?.buffer?.byteLength ?? NaN;
    const initial = heap();
    expect(initial).toBeGreaterThan(0);
    const live = kernel.liveShapes;
    for (let i = 0; i < DRAFTS; i++) kernel.release(kernel.extrude(XY as never, [{ outer: OUTLINE, holes: [] }] as never, [0, 0, 10], 0, undefined, draft).shape);
    expect(kernel.liveShapes).toBe(live);
    return (heap() - initial) / 2 ** 20;
  };
  const drafted = await run(-0.035);
  const straight = await run(undefined);
  console.log(`drafted spline extrusion heap over ${DRAFTS}: +${drafted.toFixed(1)} MiB; straight control: +${straight.toFixed(1)} MiB`);
  expect(straight).toBe(0);
  expect(drafted).toBe(0);
}, 600_000);
