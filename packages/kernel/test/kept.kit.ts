/** ADR 1008 §19: the three calculations whose objects kept what they had worked out, and the way the kernel did them before, as the control. */
import type { Kernel, Frame, Region, ShapeId } from '../src';
import { OUTLINE } from './draft-spline.kit';

const flat = (z: number): Frame => ({ origin: [0, 0, z], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
const FRONT: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
const AXIS = { origin: [0, 0, 0] as [number, number, number], dir: [0, 0, 1] as [number, number, number] };
const region = (points: [number, number][]): Region => ({ outer: points.map((a, i) => ({ kind: 'line', a, b: points[(i + 1) % points.length]!, source: `p:${i}` })), holes: [] });

export const heapOf = (k: Kernel) => (k.oc as unknown as { wasmMemory: { buffer: ArrayBuffer } }).wasmMemory.buffer.byteLength;
export const mib = (n: number) => `+${(n / 1048576).toFixed(1)} MiB`;

/** Takes up the room the heap starts with, until it has grown once: what is kept after this shows some 25 MiB later rather than some 100. */
export function fill(k: Kernel): void {
  const oc = k.oc as unknown as { _emscripten_builtin_malloc(n: number): number };
  const from = heapOf(k);
  while (heapOf(k) === from) if (!oc._emscripten_builtin_malloc(1048576)) throw new Error('the heap is full');
}

/** An 80 × 56 × 8 plate with 24 holes. */
export function plate(k: Kernel, z = 0): ShapeId {
  const holes: Region['holes'] = [];
  for (let i = 0; i < 6; i++) for (let j = 0; j < 4; j++) holes.push([{ kind: 'circle', c: [10 + 12 * i, 10 + 12 * j], r: 3 + 0.2 * i, source: `h:${i}:${j}` }]);
  return k.extrude(flat(z), [{ ...region([[0, 0], [80, 0], [80, 56], [0, 56]]), holes }], [0, 0, 8]).shape;
}
export const box = (k: Kernel, x: number): ShapeId => k.extrude(flat(0), [region([[x, 0], [x + 40, 0], [x + 40, 30], [x, 30]])], [0, 0, 12]).shape;
export const drafted = (k: Kernel, angle = -0.035) => k.extrude(flat(0), [{ outer: OUTLINE as Region['outer'], holes: [] }], [0, 0, 10], 0, undefined, angle);

/** A tube with a thread cut into it: planes, cylinders and B-splines. */
export function threaded(k: Kernel): ShapeId {
  const tube = k.revolve(FRONT, [region([[3.6, 0], [7, 0], [7, 12], [3.6, 12]])], AXIS, 2 * Math.PI).shape;
  const tool = k.thread(FRONT, [region([[3.5, -0.75], [4.3, -0.35], [4.3, 0.35], [3.5, 0.75]])], { axis: AXIS, pitch: 2.5, starts: 1, hand: 'right', from: 0, to: 8 }).shape;
  const body = k.boolean('cut', tube, tool).shape;
  k.release(tube);
  k.release(tool);
  return body;
}

/** Has this kernel work as it did: an object for every calculation, deleted with what it holds. Counts how often each old way ran, so that a control that is no longer wired in shows. */
export function asBefore(k: Kernel): { points: number; distances: number; cells: number } {
  const oc = k.oc;
  const ran = { points: 0, distances: 0, cells: 0 };
  let last: { delete(): void } | null = null;
  Object.assign(k, {
    along(curve: never, angular: number, chord: number) {
      ran.points++;
      const s = new oc.GCPnts_TangentialDeflection(curve, angular, chord);
      const out = Array.from({ length: s.NbPoints() }, (_, i) => {
        const p = s.Value(i + 1);
        const xyz = [p.X(), p.Y(), p.Z()];
        p.delete();
        return xyz;
      });
      s.delete();
      return out;
    },
    apart(a: never, b: never) {
      ran.distances++;
      last?.delete();
      return (last = new (oc.BRepExtrema_DistShapeShape as unknown as new (a: never, b: never) => { delete(): void })(a, b));
    },
    emptyCells() {
      ran.cells++;
    },
  });
  // letGo takes a hidden-line removal's shapes out as many as it says it has
  Object.defineProperty(oc.HLRBRep_Algo.prototype, 'NbShapes', { configurable: true, value: () => 0 });
  return ran;
}
