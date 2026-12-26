/**
 * Main-thread manager for the isolated headless rebuild worker (ADR 0306).
 * Runs `Regenerator.rebuild()` inside a dedicated Node `worker_threads.Worker` so a single-feature
 * OCCT WASM hang can be interrupted by a real timer via `worker.terminate()` without stalling the
 * MCP server or corrupting the main thread's document state.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { Locale } from '@3db/i18n';
import type { Id, PartDoc } from '@3db/model';
import { RebuildTimeoutError, type RebuildResult } from '@3db/regen';
import type { SerializedDerivedSource } from './derivedSources';

export type SerializedBodyInfo = Omit<RebuildResult['bodies'][number], 'shape'> & {
  shapeBytes: Uint8Array;
};

export type SerializedBodyView = Omit<NonNullable<RebuildResult['body']>, 'shape'> &
  ({ sameAsBodyIndex: number } | { shapeBytes: Uint8Array });

export type SerializedRebuildResult = Omit<RebuildResult, 'body' | 'bodies'> & {
  body: SerializedBodyView | null;
  bodies: SerializedBodyInfo[];
};

export interface WorkerRebuildRequest {
  type: 'rebuild';
  id: number;
  doc: PartDoc;
  blobs: [string, Uint8Array][];
  measure: Id[];
  timeoutMs?: number;
  locale: Locale;
  heapLimit: number;
  derivedSources?: SerializedDerivedSource[];
  docKey?: string;
}

export type WorkerMessage =
  | { type: 'started'; id: number }
  | { type: 'progress'; id: number; info: { index: number; total: number; id: Id; name: string; type: string; ms: number } }
  | { type: 'ok'; id: number; result: SerializedRebuildResult }
  | {
      type: 'timeout';
      id: number;
      elapsedMs: number;
      timeoutMs: number;
      featureId: Id;
      featureName: string;
      completed: { id: Id; name: string; type: string; ms: number }[];
    }
  | { type: 'error'; id: number; message: string; trapped: boolean };

/**
 * Finds the built `rebuildWorker.mjs` bundle next to `server.mjs`, in the parent `dist/` when this
 * module was split into `dist/assets/`, or in `../dist/` when running TypeScript sources directly.
 */
export function resolveRebuildWorkerUrl(): URL | null {
  const candidates = [
    new URL('./rebuildWorker.mjs', import.meta.url),
    new URL('../rebuildWorker.mjs', import.meta.url),
    new URL('../dist/rebuildWorker.mjs', import.meta.url),
  ];
  for (const url of candidates) {
    try {
      if (existsSync(fileURLToPath(url))) return url;
    } catch {
      // ignore non-file URLs
    }
  }
  return null;
}

export class RebuildRunner {
  private worker: Worker | null = null;
  private nextId = 1;
  /** Number of times the worker was terminated (hard timeout or unexpected exit) and replaced. */
  restarts = 0;

  constructor(
    private readonly workerUrl: URL,
    private readonly heapLimit: number,
  ) {}

  private ensureWorker(): Worker {
    if (!this.worker) {
      this.worker = new Worker(this.workerUrl);
    }
    return this.worker;
  }

  private async terminateWorker(): Promise<void> {
    const w = this.worker;
    if (!w) return;
    this.worker = null;
    this.restarts++;
    await w.terminate();
  }

  async rebuild(
    params: {
      doc: PartDoc;
      blobs: [string, Uint8Array][];
      measure: Id[];
      timeoutMs?: number;
      locale: Locale;
      derivedSources?: SerializedDerivedSource[];
      docKey?: string;
    },
    onProgress?: (p: { progress: number; total: number; message: string }) => void,
  ): Promise<SerializedRebuildResult> {
    const id = this.nextId++;
    const worker = this.ensureWorker();
    worker.ref();

    return new Promise<SerializedRebuildResult>((resolve, reject) => {
      let settled = false;
      let rebuildStarted = performance.now();
      let hardTimer: ReturnType<typeof setTimeout> | null = null;
      let bootTimer: ReturnType<typeof setTimeout> | null = null;
      const completed: { id: Id; name: string; type: string; ms: number }[] = [];

      const cleanup = () => {
        if (hardTimer) clearTimeout(hardTimer);
        if (bootTimer) clearTimeout(bootTimer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.off('exit', onExit);
        if (this.worker === worker) worker.unref();
      };

      const finish = (fn: () => void) => {
        if (settled) return;
        settled = true;
        cleanup();
        fn();
      };

      const triggerHardTimeout = () => {
        if (settled) return;
        settled = true;
        cleanup();
        const elapsedMs = performance.now() - rebuildStarted;
        const limit = params.timeoutMs ?? 0;
        const nextIdx = completed.length;
        const stuck = params.doc.features[nextIdx];
        const featureId = stuck?.id ?? completed.at(-1)?.id ?? '?';
        const featureName = stuck?.name ?? completed.at(-1)?.name ?? '?';
        void this.terminateWorker().finally(() => {
          reject(new RebuildTimeoutError(elapsedMs, limit, featureId, featureName, completed));
        });
      };

      const armHardTimer = () => {
        if (params.timeoutMs !== undefined && Number.isFinite(params.timeoutMs) && params.timeoutMs > 0) {
          hardTimer = setTimeout(triggerHardTimeout, Math.max(1, Math.ceil(params.timeoutMs)));
        }
      };

      // Generous watchdog while a cold worker loads OCCT/PlaneGCS WASM; replaced by exact hardTimer once `started` arrives.
      const bootLimitMs = Math.max(params.timeoutMs ?? 0, 30_000);
      bootTimer = setTimeout(triggerHardTimeout, bootLimitMs);

      const onMessage = (msg: WorkerMessage) => {
        if (msg.id !== id) return;
        if (msg.type === 'started') {
          if (bootTimer) {
            clearTimeout(bootTimer);
            bootTimer = null;
          }
          rebuildStarted = performance.now();
          armHardTimer();
          return;
        }
        if (msg.type === 'progress') {
          completed.push({ id: msg.info.id, name: msg.info.name, type: msg.info.type, ms: Math.round(msg.info.ms * 10) / 10 });
          onProgress?.({
            progress: msg.info.index,
            total: msg.info.total,
            message: `${msg.info.name} (${msg.info.type}): ${Math.round(msg.info.ms)} ms`,
          });
          return;
        }
        if (msg.type === 'ok') {
          finish(() => resolve(msg.result));
          return;
        }
        if (msg.type === 'timeout') {
          finish(() => reject(new RebuildTimeoutError(msg.elapsedMs, msg.timeoutMs, msg.featureId, msg.featureName, msg.completed)));
          return;
        }
        if (msg.type === 'error') {
          finish(() => reject(new Error(msg.message)));
        }
      };

      const onError = (err: Error) => {
        if (this.worker === worker) {
          this.worker = null;
          this.restarts++;
        }
        finish(() => reject(err));
      };

      const onExit = (code: number) => {
        if (this.worker === worker) {
          this.worker = null;
          this.restarts++;
        }
        finish(() => reject(new Error(`rebuild worker exited unexpectedly with code ${code}`)));
      };

      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);

      const req: WorkerRebuildRequest = {
        type: 'rebuild',
        id,
        doc: params.doc,
        blobs: params.blobs,
        measure: params.measure,
        ...(params.timeoutMs !== undefined ? { timeoutMs: params.timeoutMs } : {}),
        locale: params.locale,
        heapLimit: this.heapLimit,
        ...(params.derivedSources?.length ? { derivedSources: params.derivedSources } : {}),
        ...(params.docKey ? { docKey: params.docKey } : {}),
      };
      worker.postMessage(req);
    });
  }

  async dispose(): Promise<void> {
    const w = this.worker;
    if (!w) return;
    this.worker = null;
    await w.terminate();
  }
}
