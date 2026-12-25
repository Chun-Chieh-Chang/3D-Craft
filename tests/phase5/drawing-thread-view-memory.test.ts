/**
 * ADR 1008 §17: a view along a thread makes tens of thousands of short edges. With this build of OCCT `delete` alone leaves what a shape, or the maker of the lines, holds in the
 * heap: 3 to 47 MiB a view on real parts. This holds that they are let go of, against the same lines made and only deleted. A file of its own, for a heap of its own; it does not
 * say that nothing at all stays (AGENTS.md §3.5).
 */
import { expect, it } from 'vitest';
import { Kernel, type Frame, type Region, type ShapeId } from '@3db/kernel';

const VIEWS = 60;

/** The heap the views add, in bytes; `letGo` false leaves out what `Nullify` does. */
async function growth(letGo: boolean): Promise<number> {
  const kernel = await Kernel.load();
  const heap = () => (kernel.oc as unknown as { wasmMemory: { buffer: ArrayBuffer } }).wasmMemory.buffer.byteLength;
  const frame: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
  const axis = { origin: [0, 0, 0] as [number, number, number], dir: [0, 0, 1] as [number, number, number] };
  const region = (points: [number, number][]): Region => ({ outer: points.map((a, i) => ({ kind: 'line', a, b: points[(i + 1) % points.length]!, source: `p:${i}` })), holes: [] });
  const tube = kernel.revolve(frame, [region([[3.6, 0], [7, 0], [7, 24], [3.6, 24]])], axis, 2 * Math.PI).shape;
  const tool = kernel.thread(frame, [region([[3.5, -0.75], [4.3, -0.35], [4.3, 0.35], [3.5, 0.75]])], { axis, pitch: 2.5, starts: 1, hand: 'right', from: 0, to: 20 }).shape;
  const part: ShapeId = kernel.boolean('cut', tube, tool).shape;
  const view = () => kernel.projectView(part, { dir: [0, 0, -1], up: [0, 1, 0] }, { tolerance: 0.005 });
  expect(view().hidden.length).toBeGreaterThan(0);
  const proto = (kernel.oc as unknown as { TopoDS_Shape: { prototype: { Nullify(): void } } }).TopoDS_Shape.prototype;
  const nullify = proto.Nullify;
  if (!letGo) proto.Nullify = () => {};
  try {
    const before = heap();
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < VIEWS; i++) view();
    return heap() - before;
  } finally {
    proto.Nullify = nullify;
  }
}

it('lets go of the lines of a view along a thread', async () => {
  const held = await growth(false);
  const let_ = await growth(true);
  console.log(`${VIEWS} views: heap +${(let_ / 1048576).toFixed(1)} MiB, with the lines only deleted +${(held / 1048576).toFixed(1)} MiB`);
  expect(held).toBeGreaterThan(0);
  expect(let_).toBeLessThan(held / 4);
}, 120_000);
