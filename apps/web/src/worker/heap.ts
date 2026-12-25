/**
 * How much the geometry kernel's heap has grown, and when to hand the work to a fresh worker (A1b).
 *
 * The Emscripten heap only ever grows: nothing gives a byte of it back to the system. It used to grow by about 10 MiB for every rebuild of a thread, because a
 * boolean was deleted without being cleared; that is closed (ADR 1008 §18), and so is what a copy of a body left behind. What is left is small and slow (a distance,
 * a hidden-line view, a few builders that keep what they made; AGENTS.md §3.5), but a long session adds it up, and a big part makes the heap large by itself.
 *
 * What can be done from here is to stop using a heap that has grown: the document lives on the page, so the worker is replaceable, and `restartWorker` already
 * exists for a rebuild that has run too long. This decides when.
 */

/** The only true measure of the Emscripten heap (AGENTS.md §3.1): `wasmMemory.buffer.byteLength`, not a handle count. `null` when it cannot be read. */
export function heapOf(oc: unknown): number | null {
  const bytes = (oc as { wasmMemory?: { buffer?: { byteLength?: number } } } | null | undefined)?.wasmMemory?.buffer?.byteLength;
  return typeof bytes === 'number' && Number.isFinite(bytes) && bytes > 0 ? bytes : null;
}

/**
 * How much the heap may grow past its size at boot before the worker is replaced: 128 MiB (the heap at boot) plus this is well inside what the module is built to
 * grow to, so the kernel is never the thing that runs out. It was about forty rebuilds of a threaded part when those still grew the heap. Replacing the worker is not
 * free (it reloads 43 MB of WASM and rebuilds the part), so it is deliberately not per-rebuild.
 */
export const HEAP_GROWTH_LIMIT = 512 * 1024 * 1024;

/**
 * Whether the heap has grown past `limit` since the worker booted. A figure that cannot be read, or a baseline that is not a real size, is never acted on:
 * the heap of a worker that has not booted yet is unknown, and guessing it would replace a healthy worker.
 *
 * `limit` is a parameter so that the decision can be exercised with the real measured heap at a size a test can reach (see `apps/web/test/heap.test.ts`).
 */
export function shouldRestartHeap(current: number | null, base: number | null, limit: number = HEAP_GROWTH_LIMIT): boolean {
  if (current === null || base === null) return false;
  if (!(Number.isFinite(current) && Number.isFinite(base) && base > 0 && limit > 0)) return false;
  return current - base > limit;
}
