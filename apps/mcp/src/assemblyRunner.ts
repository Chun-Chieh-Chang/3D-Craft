/**
 * Main-thread manager for the isolated headless assembly worker (ADR 0308).
 * Runs `evaluatePreloadedAssembly()` inside a dedicated Node `worker_threads.Worker` so a slow or
 * hung assembly solve / interference check / motion study can be interrupted by a real timer via
 * `worker.terminate()`, immediately reclaiming its WASM heap without corrupting the main thread.
 */
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { Locale } from '@3db/i18n';
import type { AssemblyEvalOptions, AssemblyEvalResult, PreloadedAssembly } from './assemblyEval';
import { AgentError } from './session';

export class AssemblyTimeoutError extends Error {
  override name = 'AssemblyTimeoutError';
  constructor(
    readonly elapsedMs: number,
    readonly timeoutMs: number,
    readonly operation: string,
  ) {
    super(`assembly ${operation} timed out after ${Math.round(elapsedMs)} ms (limit ${timeoutMs} ms); isolated worker terminated`);
  }
}

export interface AssemblyWorkerRequest {
  type: 'evaluate';
  id: number;
  preloaded: PreloadedAssembly;
  options: AssemblyEvalOptions;
  totals: boolean;
  locale: Locale;
  heapLimit: number;
}

export type AssemblyWorkerMessage =
  | { type: 'started'; id: number }
  | { type: 'progress'; id: number; value: number }
  | { type: 'ok'; id: number; result: AssemblyEvalResult }
  | { type: 'error'; id: number; message: string; isAgentError: boolean; trapped: boolean };

/**
 * Finds the built `assemblyWorker.mjs` bundle next to `server.mjs`, in the parent `dist/` when this
 * module was split into `dist/assets/`, or in `../dist/` when running TypeScript sources directly.
 */
export function resolveAssemblyWorkerUrl(): URL | null {
  const candidates = [
    new URL('./assemblyWorker.mjs', import.meta.url),
    new URL('../assemblyWorker.mjs', import.meta.url),
    new URL('../dist/assemblyWorker.mjs', import.meta.url),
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

export class AssemblyRunner {
  private worker: Worker | null = null;
  private nextId = 1;
  /** Number of times the assembly worker was terminated (hard timeout or crash) and replaced. */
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

  async evaluate(
    params: {
      preloaded: PreloadedAssembly;
      options: AssemblyEvalOptions;
      totals: boolean;
      timeoutMs?: number;
      locale: Locale;
    },
    onProgress?: (value: number) => void,
  ): Promise<AssemblyEvalResult> {
    const id = this.nextId++;
    const worker = this.ensureWorker();
    worker.ref();

    const operation = params.options.motion !== undefined
      ? `motion study "${params.options.motion}"`
      : params.options.interference
        ? 'interference check'
        : params.options.preview
          ? 'preview render'
          : 'evaluation';

    return new Promise<AssemblyEvalResult>((resolve, reject) => {
      let settled = false;
      let evalStarted = performance.now();
      let hardTimer: ReturnType<typeof setTimeout> | null = null;
      let bootTimer: ReturnType<typeof setTimeout> | null = null;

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
        const elapsedMs = performance.now() - evalStarted;
        const limit = params.timeoutMs ?? 0;
        void this.terminateWorker().finally(() => {
          reject(new AssemblyTimeoutError(elapsedMs, limit, operation));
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

      const onMessage = (msg: AssemblyWorkerMessage) => {
        if (msg.id !== id) return;
        if (msg.type === 'started') {
          if (bootTimer) {
            clearTimeout(bootTimer);
            bootTimer = null;
          }
          evalStarted = performance.now();
          armHardTimer();
          return;
        }
        if (msg.type === 'progress') {
          onProgress?.(msg.value);
          return;
        }
        if (msg.type === 'ok') {
          finish(() => resolve(msg.result));
          return;
        }
        if (msg.type === 'error') {
          finish(() => reject(msg.isAgentError ? new AgentError(msg.message) : new Error(msg.message)));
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
        finish(() => reject(new Error(`assembly worker exited unexpectedly with code ${code}`)));
      };

      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.on('exit', onExit);

      const req: AssemblyWorkerRequest = {
        type: 'evaluate',
        id,
        preloaded: params.preloaded,
        options: params.options,
        totals: params.totals,
        locale: params.locale,
        heapLimit: this.heapLimit,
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
