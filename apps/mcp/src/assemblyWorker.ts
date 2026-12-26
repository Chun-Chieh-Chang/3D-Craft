/**
 * Isolated Node `worker_threads` worker for headless MCP assembly inspection, interference checks,
 * motion studies, and preview rendering (ADR 0308).
 * Owns its own OCCT Kernel + PlaneGCS solver and is terminated via `worker.terminate()` on hard timeout,
 * immediately reclaiming WASM heap without stalling the MCP main thread.
 */
import { parentPort } from 'node:worker_threads';
import { setLocale } from '@3db/i18n';
import { Kernel, isTrap } from '@3db/kernel';
import { PlaneGcsSolver } from '@3db/sketch';
import { heapOf, shouldRestartHeap, HEAP_GROWTH_LIMIT } from '../../web/src/worker/heap';
import { evaluatePreloadedAssembly } from './assemblyEval';
import type { AssemblyWorkerMessage, AssemblyWorkerRequest } from './assemblyRunner';
import { AgentError } from './session';

const port = parentPort;
if (!port) throw new Error('assemblyWorker must run inside a worker_threads Worker');

let solver: PlaneGcsSolver | null = null;
let kernel: Kernel | null = null;
let heapBase: number | null = null;

async function loadKernel(): Promise<void> {
  if (!solver) solver = await PlaneGcsSolver.create();
  kernel = await Kernel.load();
  heapBase = heapOf(kernel.oc);
}

async function ensureReady(heapLimit: number): Promise<void> {
  if (!kernel || !solver) {
    await loadKernel();
    return;
  }
  if (shouldRestartHeap(heapOf(kernel.oc), heapBase, heapLimit || HEAP_GROWTH_LIMIT) || kernel.trapsAbsorbed > 0) {
    await loadKernel();
  }
}

let queue: Promise<void> = Promise.resolve();

port.on('message', (req: AssemblyWorkerRequest) => {
  if (req?.type !== 'evaluate') return;
  queue = queue.then(async () => {
    try {
      setLocale(req.locale);
      await ensureReady(req.heapLimit);
      // Signal main thread that WASM is booted and actual assembly evaluation is starting now.
      port.postMessage({ type: 'started', id: req.id } satisfies AssemblyWorkerMessage);

      const result = await evaluatePreloadedAssembly(
        kernel!,
        solver!,
        req.preloaded,
        req.options,
        req.totals,
        (value) => {
          port.postMessage({ type: 'progress', id: req.id, value } satisfies AssemblyWorkerMessage);
        },
      );

      const transfer: ArrayBuffer[] = [];
      if (result.image) transfer.push(result.image.png.buffer as ArrayBuffer);
      port.postMessage({ type: 'ok', id: req.id, result } satisfies AssemblyWorkerMessage, transfer);
    } catch (e) {
      const trapped = isTrap(e);
      if (trapped) {
        try {
          await loadKernel();
        } catch {
          kernel = null;
        }
      }
      port.postMessage({
        type: 'error',
        id: req.id,
        message: e instanceof Error ? e.message : String(e),
        isAgentError: e instanceof AgentError,
        trapped,
      } satisfies AssemblyWorkerMessage);
    }
  });
});
