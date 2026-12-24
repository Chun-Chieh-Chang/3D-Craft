/** Stands in for `comlink` in the engine process: kernel.worker.ts is bundled unchanged (it follows upstream), and what it exposes is answered over the pipe. */
let exposed: Record<string, (...args: unknown[]) => unknown> | null = null;

export function expose(api: unknown): void {
  exposed = api as typeof exposed;
}

/** Nothing is moved between threads here. */
export const transfer = <T>(value: T, _buffers: unknown[]): T => value;

export function exposedApi(): Record<string, (...args: unknown[]) => unknown> {
  if (!exposed) throw new Error('kernel.worker.ts exposed nothing');
  return exposed;
}
