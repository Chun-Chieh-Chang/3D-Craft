/** `EngineTransport.tryIges` (ADR 1003): one file, one native job, ended whatever happens; anything but a clear answer is left to WASM. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngineTransport } from '../src/worker/transport';
import { FLAG_ERROR, FLAG_RESPONSE, decodeFrame, encodeFrame } from '../src/worker/frame';

const g = globalThis as unknown as { __TAURI_INTERNALS__?: unknown };
const FILE = new TextEncoder().encode('an IGES file');
const never = new Promise<never>(() => undefined);
const engine = () => new EngineTransport({ wasm: async () => undefined });

/** A shell whose jobs answer with `call`; returns the commands it was sent. */
function shell(call: (id: unknown, frame: Uint8Array) => unknown, spawn: () => unknown = () => 'job-1') {
  const sent: string[] = [];
  g.__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, body?: unknown, options?: { headers: Record<string, string> }) => {
      sent.push(cmd === 'craft_job_call' ? `${cmd} ${options?.headers['craft-job']}` : body === undefined ? cmd : `${cmd} ${JSON.stringify(body)}`);
      if (cmd === 'craft_job_spawn') return spawn();
      if (cmd !== 'craft_job_call') return true;
      const frame = decodeFrame(body as Uint8Array);
      const meta = frame.metadata as Map<string, unknown> & Record<string, unknown>;
      const get = (k: string) => (meta instanceof Map ? meta.get(k) : meta[k]);
      expect(get('method')).toBe('probeIges');
      expect(new Uint8Array(frame.blobs[0]!.bytes)).toEqual(FILE);
      return call(get('id'), body as Uint8Array);
    },
  };
  return sent;
}
const answer = (id: unknown, error: { name: string; message: string } | null = null) =>
  encodeFrame({ id, result: error ? null : { solids: 1 }, error }, [], FLAG_RESPONSE | (error ? FLAG_ERROR : 0)).slice().buffer;

const ALL = ['craft_job_spawn {"kind":"readsFiles"}', 'craft_job_call job-1', 'craft_job_cancel {"job":"job-1"}'];

afterEach(() => {
  delete g.__TAURI_INTERNALS__;
  vi.useRealTimers();
});

describe('tryIges', () => {
  it('reads: the job answered', async () => {
    const sent = shell((id) => answer(id));
    expect(await engine().tryIges(FILE, 1000)).toBe('reads');
    expect(sent).toEqual(ALL);
  });

  it.each([
    ['the file is refused', (id: unknown) => answer(id, { name: 'KernelError', message: 'open edges' })],
    ['the job ends', () => Promise.reject(new Error('KernelCrash'))],
    ['the answer is to another call', () => answer(999_999)],
    ['the answer is not a frame', () => new ArrayBuffer(3)],
  ])('unsure when %s, with native routing left on', async (_, call) => {
    const sent = shell(call);
    const transport = engine();
    expect(await transport.tryIges(FILE, 1000)).toBe('unsure');
    expect(sent).toEqual(ALL);
    expect(transport.nativeActive).toBe(true);
  });

  it('stalled when the limit passes, and the job is ended', async () => {
    const sent = shell(() => never);
    expect(await engine().tryIges(FILE, 20)).toBe('stalled');
    expect(sent).toEqual(ALL);
  });

  it('unsure when no job can be started', async () => {
    const sent = shell((id) => answer(id), () => Promise.reject(new Error('sandboxUnavailable')));
    expect(await engine().tryIges(FILE, 1000)).toBe('unsure');
    expect(sent).toEqual(ALL.slice(0, 1));
  });

  it('ends a job that starts after the wait for it is over', async () => {
    vi.useFakeTimers();
    let start!: (job: string) => void;
    const sent = shell((id) => answer(id), () => new Promise((resolve) => (start = resolve)));
    const tried = engine().tryIges(FILE, 1000);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await tried).toBe('unsure');
    start('job-1');
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([ALL[0], ALL[2]]);
  });

  it('does nothing without the desktop shell', async () => {
    const transport = engine();
    transport.prepareFileJob();
    expect(await transport.tryIges(FILE, 1000)).toBe('unsure');
  });

  it('asks for a job to be ready, and a refusal is no error', async () => {
    const sent: string[] = [];
    g.__TAURI_INTERNALS__ = { invoke: async (cmd: string) => (sent.push(cmd), Promise.reject(new Error('no'))) };
    engine().prepareFileJob();
    await Promise.resolve();
    expect(sent).toEqual(['craft_job_prepare']);
  });
});
