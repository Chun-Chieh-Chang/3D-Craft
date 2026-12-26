/**
 * ADR 1008 §18: a boolean operation is emptied before it is deleted (`Arena.dispose`). Without that every cut of a thread left 13 MiB in the heap, which was taken for a leak inside
 * OCCT; the reason was that `delete` freed nothing (§20). One test makes the same cuts freed and not, each on a heap of its own; the others hold that nothing taken from the operation goes with it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Kernel, type Frame, type OpResult, type Region, type ShapeId } from '../src';
import { Arena } from '../src/occt';
import { freesNothing } from '../../../tests/support/heapControl';

const FRAME: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
const AXIS = { origin: [0, 0, 0] as [number, number, number], dir: [0, 0, 1] as [number, number, number] };
const region = (points: [number, number][]): Region => ({ outer: points.map((a, i) => ({ kind: 'line', a, b: points[(i + 1) % points.length]!, source: `p:${i}` })), holes: [] });
const tubeOf = (k: Kernel) => k.revolve(FRAME, [region([[3.6, 0], [7, 0], [7, 12], [3.6, 12]])], AXIS, 2 * Math.PI).shape;
const toolOf = (k: Kernel) => k.thread(FRAME, [region([[3.5, -0.75], [4.3, -0.35], [4.3, 0.35], [3.5, 0.75]])], { axis: AXIS, pitch: 2.5, starts: 1, hand: 'right', from: 0, to: 8 }).shape;
const heapOf = (k: Kernel) => (k.oc as unknown as { wasmMemory: { buffer: ArrayBuffer } }).wasmMemory.buffer.byteLength;

type Clears = { BRepAlgoAPI_Cut: { prototype: { Clear(): void } } };

/** The heap that `turns` cuts of the thread add, in bytes, with all of it freed or none. */
async function growth(turns: number, freed: boolean): Promise<number> {
  const k = await Kernel.load();
  const tube = tubeOf(k);
  const tool = toolOf(k);
  if (!freed) {
    // neither emptied nor freed, as it was before §18: an own property of the class of the cut, whether or not Clear is inherited; the heap goes with it
    Object.defineProperty((k.oc as unknown as Clears).BRepAlgoAPI_Cut.prototype, 'Clear', { value: () => {}, configurable: true });
    freesNothing(k);
  }
  const before = heapOf(k);
  expect(before).toBeGreaterThan(0);
  for (let i = 0; i < turns; i++) k.release(k.boolean('cut', tube, tool).shape);
  return heapOf(k) - before;
}

it('cuts of a thread add no more to the heap than a tenth of what they did', async () => {
  const kept = await growth(20, false);
  const now = await growth(80, true);
  console.log(`heap: 20 cuts never freed +${(kept / 1048576).toFixed(1)} MiB, 80 freed +${(now / 1048576).toFixed(1)} MiB`);
  expect(kept).toBeGreaterThan(0);
  expect(now / 80).toBeLessThan(kept / 20 / 10);
}, 180_000);

describe('what is taken from an operation outlives it', () => {
  let k: Kernel;
  let tube: ShapeId;
  let tool: ShapeId;
  beforeAll(async () => {
    k = await Kernel.load();
    tube = tubeOf(k);
    tool = toolOf(k);
  });
  afterAll(() => [tube, tool].forEach((s) => k.release(s)));

  const facts = (r: OpResult) => {
    const { faces, edges, vertices } = k.topology(r.shape);
    return { valid: k.check(r.shape).valid, volume: k.massProps(r.shape).volume, counts: [faces.length, edges.length, vertices.length], origins: r.faceOrigins };
  };

  it('the bodies, their measures and the names of their faces are the same as when nothing is emptied', () => {
    const dispose = Arena.prototype.dispose;
    const make = () => {
      const made = (['cut', 'common', 'fuse'] as const).map((op) => k.boolean(op, tube, tool));
      const out = made.map(facts);
      // the operands are used by the next one, and the results by another
      const again = k.boolean('cut', tube, made[1]!.shape);
      out.push(facts(again));
      for (const r of [...made, again]) k.release(r.shape);
      return out;
    };
    const now = make();
    let before: ReturnType<typeof make>;
    Arena.prototype.dispose = function (this: Arena) {
      const self = this as unknown as { items: { delete(): void }[] };
      for (let i = self.items.length - 1; i >= 0; i--) {
        try {
          self.items[i]!.delete();
        } catch (e) {
          if (e instanceof WebAssembly.RuntimeError) throw e;
        }
      }
      self.items = [];
    };
    try {
      before = make();
    } finally {
      Arena.prototype.dispose = dispose;
    }
    expect(now.every((f) => f.valid && f.volume > 0 && f.origins.flat().length > 0)).toBe(true);
    expect(now).toEqual(before);
  });

  it('an operation deleted already, and one that has failed, are let go of without a word', () => {
    const live = k.liveShapes;
    const arena = new Arena();
    const cut = arena.own(new k.oc.BRepAlgoAPI_Cut());
    cut.delete();
    arena.own(new k.oc.BRepAlgoAPI_Cut());
    expect(() => arena.dispose()).not.toThrow();
    expect(k.liveShapes).toBe(live);
    expect(k.check(tube).valid).toBe(true);
  });
});
