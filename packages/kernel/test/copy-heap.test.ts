/**
 * ADR 1008 §18: a copy and a moved copy of a body (`Kernel.clone`, `Kernel.transformed`) no longer stay in the heap. With libcascade before 3.1.0 BRepBuilderAPI_Copy and _Transform held what they made for good (§20),
 * so the kernel has OCCT apply the same modification without them. One test counts the heap against those two builders, each on a heap of its own; the other holds the two ways to the
 * same bytes.
 */
import { expect, it } from 'vitest';
import { Kernel, type Frame, type Region, type ShapeId } from '../src';
import { freesNothing } from '../../../tests/support/heapControl';

const FRAME: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
const AXIS = { origin: [0, 0, 0] as [number, number, number], dir: [0, 0, 1] as [number, number, number] };
const region = (points: [number, number][]): Region => ({ outer: points.map((a, i) => ({ kind: 'line', a, b: points[(i + 1) % points.length]!, source: `p:${i}` })), holes: [] });
const heapOf = (k: Kernel) => (k.oc as unknown as { wasmMemory: { buffer: ArrayBuffer } }).wasmMemory.buffer.byteLength;
const [C, S] = [Math.cos(0.7), Math.sin(0.7)];
const TURN = [C, -S, 0, 5, S, C, 0, -3, 0, 0, 1, 2];
const MIRROR = [-1, 0, 0, 4, 0, 1, 0, 0, 0, 0, 1, 0];

/** A tube with a thread cut into it: planes, cylinders and B-splines. */
function threaded(k: Kernel): ShapeId {
  const tube = k.revolve(FRAME, [region([[3.6, 0], [7, 0], [7, 12], [3.6, 12]])], AXIS, 2 * Math.PI).shape;
  const tool = k.thread(FRAME, [region([[3.5, -0.75], [4.3, -0.35], [4.3, 0.35], [3.5, 0.75]])], { axis: AXIS, pitch: 2.5, starts: 1, hand: 'right', from: 0, to: 8 }).shape;
  const body = k.boolean('cut', tube, tool).shape;
  k.release(tube);
  k.release(tool);
  return body;
}

/** The copy, or the moved copy, as OCCT's own builder makes it. */
function byBuilder(k: Kernel, id: ShapeId, m: number[] | null): ShapeId {
  const inside = k as unknown as { get(id: ShapeId): never; put(s: unknown): ShapeId };
  if (!m) {
    const copy = new k.oc.BRepBuilderAPI_Copy(inside.get(id), true, false);
    const out = inside.put(copy.Shape());
    copy.delete();
    return out;
  }
  const trsf = new k.oc.gp_Trsf();
  (trsf as unknown as { SetValues(...a: number[]): void }).SetValues(...m);
  const move = new k.oc.BRepBuilderAPI_Transform(inside.get(id), trsf, true, false);
  const out = inside.put(move.Shape());
  move.delete();
  trsf.delete();
  return out;
}

async function growth(turns: number, make: (k: Kernel, id: ShapeId) => ShapeId, freed = true): Promise<number> {
  const k = await Kernel.load();
  const id = threaded(k);
  const before = heapOf(k);
  expect(before).toBeGreaterThan(0);
  if (!freed) freesNothing(k);
  const live = k.liveShapes;
  for (let i = 0; i < turns; i++) k.release(make(k, id));
  expect(k.liveShapes).toBe(live);
  return heapOf(k) - before;
}

it('copies and moves add no more to the heap than a tenth of what the builders do when nothing is freed', async () => {
  const mib = (n: number) => (n / 1048576).toFixed(1);
  for (const [what, m] of [['copy', null], ['move', TURN]] as const) {
    const kept = await growth(2000, (k, id) => byBuilder(k, id, m as number[] | null), false);
    const now = await growth(4000, (k, id) => (m ? k.transformed(id, m) : k.clone(id)));
    console.log(`heap, ${what}: 2000 by the builder, never freed +${mib(kept)} MiB, 4000 now +${mib(now)} MiB`);
    expect(kept).toBeGreaterThan(0);
    expect(now / 4000).toBeLessThan(kept / 2000 / 10);
  }
}, 180_000);

it('they are the same bytes as the builders make: a solid, several in one, an edge, a mirrored one', async () => {
  const k = await Kernel.load();
  const body = threaded(k);
  const two = k.join([body, k.transformed(body, TURN)]);
  const edge = k.makeCircleEdge([1, 2, 3], [0, 0, 1], 4);
  const facts = (id: ShapeId) => JSON.stringify(k.topology(id));
  for (const id of [body, two, edge, k.transformed(body, MIRROR)]) {
    for (const m of [null, TURN, MIRROR]) {
      const now = m ? k.transformed(id, m) : k.clone(id);
      const was = byBuilder(k, id, m);
      expect(facts(now)).toBe(facts(was));
      expect(k.check(now).valid).toBe(k.check(was).valid);
      if (id !== two) expect(Buffer.from(k.shapeBytes(now)).equals(Buffer.from(k.shapeBytes(was)))).toBe(true); // several in one: the table of places differs
      for (const s of [now, was]) k.release(s);
    }
  }
  // it shares nothing: what is done to the copy, and letting it go, leaves the first one
  const before = facts(body);
  const copy = k.clone(body);
  k.mesh(copy, { tolerance: 0.1 } as never);
  k.release(copy);
  expect(facts(body)).toBe(before);
  expect(k.check(body).valid).toBe(true);
}, 120_000);
