/**
 * Isolated Node `worker_threads` worker for headless MCP part rebuilds (ADR 0306).
 * Owns its own OCCT Kernel + PlaneGCS solver and transfers built B-rep shapes back to the main thread
 * via `Kernel.shapeBytes` (BinTools) using zero-copy ArrayBuffer transfer.
 */
import { parentPort } from 'node:worker_threads';
import { setLocale } from '@3db/i18n';
import { Kernel, isTrap } from '@3db/kernel';
import { PlaneGcsSolver } from '@3db/sketch';
import { RebuildTimeoutError, Regenerator } from '@3db/regen';
import { heapOf, shouldRestartHeap, HEAP_GROWTH_LIMIT } from '../../web/src/worker/heap';
import { buildSourceProvider } from './derivedSources';
import type { SerializedBodyInfo, SerializedBodyView, SerializedRebuildResult, WorkerMessage, WorkerRebuildRequest } from './rebuildRunner';

const port = parentPort;
if (!port) throw new Error('rebuildWorker must run inside a worker_threads Worker');

let solver: PlaneGcsSolver | null = null;
let kernel: Kernel | null = null;
let regen: Regenerator | null = null;
let heapBase: number | null = null;
const blobs = new Map<string, Uint8Array>();

async function loadKernel(): Promise<void> {
  if (!solver) solver = await PlaneGcsSolver.create();
  kernel = await Kernel.load();
  heapBase = heapOf(kernel.oc);
  regen = new Regenerator(kernel, solver, blobs);
}

async function ensureReady(heapLimit: number): Promise<void> {
  if (!kernel || !regen || !solver) {
    await loadKernel();
    return;
  }
  if (shouldRestartHeap(heapOf(kernel.oc), heapBase, heapLimit || HEAP_GROWTH_LIMIT) || kernel.trapsAbsorbed > 0) {
    regen.dispose();
    await loadKernel();
  }
}

let queue: Promise<void> = Promise.resolve();

port.on('message', (req: WorkerRebuildRequest) => {
  if (req?.type !== 'rebuild') return;
  queue = queue.then(async () => {
    try {
      setLocale(req.locale);
      await ensureReady(req.heapLimit);
      blobs.clear();
      for (const [k, v] of req.blobs) blobs.set(k, v);
      if (req.derivedSources?.length || req.docKey) {
        regen!.dispose();
        regen = new Regenerator(kernel!, solver!, blobs, buildSourceProvider(req.derivedSources), req.docKey ? [req.docKey] : []);
      } else {
        regen!.useSources(undefined);
      }
      await solver!.fresh();

      // Signal main thread that WASM is booted and actual feature rebuild is starting now.
      port.postMessage({ type: 'started', id: req.id } satisfies WorkerMessage);

      const measure = req.measure.length > 0 ? new Set(req.measure) : undefined;
      const result = regen!.rebuild(req.doc, {
        ...(measure ? { measure } : {}),
        ...(req.timeoutMs !== undefined ? { timeoutMs: req.timeoutMs } : {}),
        onFeature: (info) => {
          port.postMessage({
            type: 'progress',
            id: req.id,
            info: { index: info.index, total: info.total, id: info.id, name: info.name, type: info.type, ms: info.ms },
          } satisfies WorkerMessage);
        },
      });

      const transfer: ArrayBuffer[] = [];
      const bodies: SerializedBodyInfo[] = result.bodies.map((b) => {
        const shapeBytes = kernel!.shapeBytes(b.shape);
        transfer.push(shapeBytes.buffer as ArrayBuffer);
        const { shape: _shape, ...rest } = b;
        return { ...rest, shapeBytes };
      });

      let body: SerializedBodyView | null = null;
      if (result.body) {
        const { shape, ...rest } = result.body;
        if (result.bodies.length === 1 && shape === result.bodies[0]!.shape) {
          body = { ...rest, sameAsBodyIndex: 0 };
        } else {
          const shapeBytes = kernel!.shapeBytes(shape);
          transfer.push(shapeBytes.buffer as ArrayBuffer);
          body = { ...rest, shapeBytes };
        }
      }

      const serialized: SerializedRebuildResult = {
        features: result.features,
        body,
        bodies,
        sketches: result.sketches,
        frames: result.frames,
        axes: result.axes,
        points: result.points,
        systems: result.systems,
        sheet: result.sheet,
        cosmeticThreads: result.cosmeticThreads,
        meshes: result.meshes,
        totalMs: result.totalMs,
      };
      port.postMessage({ type: 'ok', id: req.id, result: serialized } satisfies WorkerMessage, transfer);
    } catch (e) {
      if (e instanceof RebuildTimeoutError) {
        port.postMessage({
          type: 'timeout',
          id: req.id,
          elapsedMs: e.elapsedMs,
          timeoutMs: e.timeoutMs,
          featureId: e.featureId,
          featureName: e.featureName,
          completed: e.completed,
        } satisfies WorkerMessage);
        return;
      }
      const trapped = isTrap(e);
      if (trapped) {
        try {
          await loadKernel();
        } catch {
          kernel = null;
          regen = null;
        }
      }
      port.postMessage({
        type: 'error',
        id: req.id,
        message: e instanceof Error ? e.message : String(e),
        trapped,
      } satisfies WorkerMessage);
    }
  });
});
