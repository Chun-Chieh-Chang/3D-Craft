/** ADR 1008 §19: working with objects that are used again gives the same bytes as an object for every calculation. The old way runs in a kernel of its own, on the same parts in the same order. */
import { expect, it } from 'vitest';
import { Kernel, type ShapeId } from '../src';
import { asBefore, box, drafted, plate, threaded } from './kept.kit';

const VIEWS = ([[[-1, -1, -1], [0, 0, 1]], [[0, 0, -1], [0, 1, 0]], [[0, -1, 0], [0, 0, 1]], [[-0.3, -0.8, -0.2], [0, 0, 1]]] as const).map(([dir, up]) => ({ dir, up }) as unknown as Parameters<Kernel['projectView']>[1]);
const text = (v: unknown) => JSON.stringify(v, (_, x) => (ArrayBuffer.isView(x) ? Array.from(x as Float32Array) : x));

function answers(k: Kernel): Record<string, string> {
  const out: Record<string, string> = {};
  const parts: Record<string, ShapeId> = { plate: plate(k), 'plate above': plate(k, 20), box: box(k, 0), 'box apart': box(k, 60), thread: threaded(k) };
  for (const angle of [-0.035, 0.035]) {
    const made = drafted(k, angle);
    parts[`draft ${angle}`] = made.shape;
    out[`draft ${angle}`] = text([made, k.massProps(made.shape), k.topology(made.shape), k.check(made.shape)]);
  }
  for (const [name, id] of Object.entries(parts)) {
    VIEWS.forEach((v, i) => (out[`${name}, view ${i}`] = text(k.projectView(id, v))));
    out[`${name}, mesh`] = text(k.mesh(id));
  }
  // apart, touching and one inside the other, one after another: nothing of a pair may show in the next
  const all = Object.entries(parts);
  for (const [a, x] of all) for (const [b, y] of all) out[`${a} to ${b}`] = text(k.distance(x, y));
  return out;
}

it('gives the same views, meshes, distances and drafted bodies as an object for every calculation', async () => {
  const old = await Kernel.load();
  const ran = asBefore(old);
  const before = answers(old);
  const now = answers(await Kernel.load());
  expect(Object.values(ran).every((n) => n > 0)).toBe(true);
  expect(Object.keys(now).length).toBe(2 + 7 * 5 + 49);
  expect(Object.keys(now).filter((key) => now[key] !== before[key])).toEqual([]);
}, 300_000);
