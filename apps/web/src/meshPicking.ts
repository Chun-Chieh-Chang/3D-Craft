/**
 * Picking on a reference mesh while measuring (ADR 0268), on the page: what the view is given to pick on, and what a click on it names. The mesh's flat
 * regions and circles are the model's (`meshRegions`, `meshPicks`), worked out in a worker of their own the first time a mesh is asked for (a large mesh
 * takes seconds); until the answer comes the mesh offers nothing to pick. The kernel's worker finds the same regions again from the same triangles.
 */
import type { MeshElementRef, MeshPicks } from '@3db/model';

/** The picks of a mesh, and the flat region of each of its triangles (−1: none). */
export interface MeshPickData extends MeshPicks {
  regionOf: Int32Array;
}

const ready = new WeakMap<Float32Array, MeshPickData>();
const asked = new WeakSet<Float32Array>();
const waiting = new Map<number, Float32Array>();
let worker: Worker | null = null;
let seq = 0;

function ask(positions: Float32Array, indices: Uint32Array): void {
  if (!worker) {
    worker = new Worker(new URL('./worker/meshPicks.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (e: MessageEvent<{ id: number; data?: MeshPickData; error?: string }>) => {
      const positions = waiting.get(e.data.id);
      waiting.delete(e.data.id);
      if (positions && e.data.data) ready.set(positions, e.data.data);
      // a mesh that cannot be worked out stays asked: it is not asked again, and offers nothing to pick
      else if (e.data.error) console.warn(`mesh picks: ${e.data.error}`);
    };
    worker.onerror = (e) => console.warn(`mesh picks worker: ${e.message}`);
  }
  const id = ++seq;
  waiting.set(id, positions);
  worker.postMessage({ id, positions, indices }); // copied: the page keeps its own
}

/** What can be picked on this mesh, or null while it is being worked out (the first call starts that). */
export function referenceMeshPicks(positions: Float32Array, indices: Uint32Array): MeshPickData | null {
  const got = ready.get(positions);
  if (got) return got;
  if (!asked.has(positions)) {
    asked.add(positions);
    ask(positions, indices);
  }
  return null;
}

/** What a click on the mesh names: a circle of an outline (by its number in the picks), else the flat region of the triangle hit; null: neither is there. */
export function meshRefOfHit(positions: Float32Array, hit: { triangle: number; circle: number }): MeshElementRef | null {
  const data = ready.get(positions);
  if (!data) return null;
  if (hit.circle >= 0) {
    const c = data.circles[hit.circle];
    return c ? { kind: 'circle', triangle: c.triangle, loop: c.loop } : null;
  }
  return Number.isInteger(hit.triangle) && (data.regionOf[hit.triangle] ?? -1) >= 0 ? { kind: 'plane', triangle: hit.triangle } : null;
}

/** How what a reference names is shown: the triangles of its flat region, or its circle (by its number in the picks). */
export function meshMarkOf(positions: Float32Array, ref: MeshElementRef): { triangles?: number[]; circle?: number } | null {
  const data = ready.get(positions);
  if (!data) return null;
  if (ref.kind === 'circle') {
    const circle = data.circles.findIndex((c) => c.triangle === ref.triangle && c.loop === ref.loop);
    return circle >= 0 ? { circle } : null;
  }
  const region = data.regionOf[ref.triangle] ?? -1;
  if (region < 0) return null;
  const triangles: number[] = [];
  for (let t = 0; t < data.regionOf.length; t++) if (data.regionOf[t] === region) triangles.push(t);
  return { triangles };
}
