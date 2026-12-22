/**
 * The page's half of the shared-buffer exchange (ADR 1000), against a stand-in for the shell that keeps its contract: it posts two buffers,
 * reads the request out of one and writes the reply into the other. The real shell is covered by `scripts/verify-shared-buffers.mjs`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blobRef, decodeFrame, encodeFrame, FLAG_RESPONSE } from '../src/worker/frame';

type Exchange = typeof import('../src/worker/nativeExchange');
type Listener = (e: { additionalData: unknown; getBuffer(): ArrayBuffer }) => void;

const g = globalThis as unknown as { chrome?: unknown };
let mod: Exchange;

beforeEach(async () => {
  vi.resetModules(); // the pair of buffers is page state
  mod = await import('../src/worker/nativeExchange');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  delete g.chrome;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

interface ShellOptions {
  capacity?: number;
  /** Post the buffers only after `craft_shared_open` has answered. */
  late?: boolean;
  post?: boolean;
  refuse?: (call: number) => boolean;
  inline?: boolean;
}

/** An echo shell; `calls` lists the commands that executed a request, in order, with the request ids. */
function shell(options: ShellOptions = {}) {
  const capacity = options.capacity ?? 1 << 20;
  const listeners = new Set<Listener>();
  const calls: { cmd: string; id: number }[] = [];
  const released: ArrayBufferLike[] = [];
  let epoch = 0;
  let sharedCalls = 0;
  let current: { request: Uint8Array; reply: Uint8Array } | null = null;
  g.chrome = {
    webview: {
      addEventListener: (_: string, l: Listener) => listeners.add(l),
      removeEventListener: (_: string, l: Listener) => listeners.delete(l),
      releaseBuffer: (b: ArrayBufferLike) => released.push(b),
    },
  };
  const echo = (cmd: string, frame: Uint8Array, target?: Uint8Array): Uint8Array => {
    const decoded = decodeFrame(frame);
    const { id } = decoded.metadata as { id: number };
    calls.push({ cmd, id });
    return encodeFrame({ id, result: true, error: null }, decoded.blobs, FLAG_RESPONSE, target);
  };
  const invoke = vi.fn(async (cmd: string, args?: unknown): Promise<unknown> => {
    if (cmd === 'craft_shared_open') {
      epoch += 1;
      const buffers = { request: new Uint8Array(capacity).fill(0xff), reply: new Uint8Array(capacity).fill(0xff) };
      current = buffers;
      const post = () => {
        for (const role of ['request', 'reply'] as const) {
          for (const l of listeners) l({ additionalData: { craftShared: epoch, role }, getBuffer: () => buffers[role].buffer });
        }
      };
      if (options.post !== false) {
        if (options.late) setTimeout(post, 5);
        else post();
      }
      return { epoch, capacity };
    }
    if (cmd === 'craft_invoke_shared') {
      const { epoch: asked, len } = args as { epoch: number; len: number };
      await new Promise((r) => setTimeout(r, 1));
      sharedCalls += 1;
      if (asked !== epoch || options.refuse?.(sharedCalls)) throw 'refused';
      const request = current!.request.slice(0, len);
      if (options.inline) return echo(cmd, request).slice().buffer;
      return echo(cmd, request, current!.reply).byteLength;
    }
    return echo(cmd, (args as Uint8Array).slice()).slice().buffer;
  });
  return { invoke, calls, released, listeners };
}

const bytes = (n: number, seed: number) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed * 7) & 0xff);
async function echo(invoke: ReturnType<typeof shell>['invoke'], id: number, data: Uint8Array): Promise<void> {
  const sent = data.slice();
  const reply = decodeFrame(await mod.exchange(invoke, { id, method: 'echoBlobs', args: [blobRef(0)] }, [{ dtype: 0, bytes: data }]));
  expect((reply.metadata as { id: number }).id).toBe(id);
  expect(Buffer.compare(reply.blobs[0]!.bytes, sent)).toBe(0);
}

describe('exchange (shared buffers)', () => {
  it('sends large frames through the buffers and small ones through craft_invoke', async () => {
    const s = shell();
    await echo(s.invoke, 1, bytes(mod.SHARED_MIN_BYTES, 1));
    await echo(s.invoke, 2, bytes(mod.SHARED_MIN_BYTES - 1, 2));
    await echo(s.invoke, 3, bytes(200_001, 3));
    expect(s.calls.map((c) => c.cmd)).toEqual(['craft_invoke_shared', 'craft_invoke', 'craft_invoke_shared']);
    expect(s.invoke.mock.calls.filter(([cmd]) => cmd === 'craft_shared_open')).toHaveLength(1);
    expect(s.listeners.size).toBe(0);
  });

  it('waits for buffers that arrive after the answer', async () => {
    const s = shell({ late: true });
    await echo(s.invoke, 1, bytes(100_000, 1));
    expect(s.calls[0]!.cmd).toBe('craft_invoke_shared');
  });

  it('keeps 20 simultaneous calls apart and in order, whatever their size', async () => {
    const s = shell();
    const ids = Array.from({ length: 20 }, (_, i) => i + 1);
    await Promise.all(ids.map((id) => echo(s.invoke, id, bytes(id % 3 === 0 ? 100 : 70_000 + id * 13, id))));
    expect(s.calls.map((c) => c.id)).toEqual(ids);
  });

  it('sends what the arguments were when the call was made', async () => {
    const s = shell();
    await echo(s.invoke, 1, bytes(100_000, 1));
    for (const busy of [false, true]) {
      const first = busy ? echo(s.invoke, 2, bytes(100_000, 2)) : null;
      const data = bytes(100_000, 3);
      const call = echo(s.invoke, 3, data);
      data.fill(0);
      await Promise.all([first, call]);
    }
  });

  it('uses the buffer at exactly its capacity and craft_invoke one step above', async () => {
    const overhead = encodeFrame({ id: 1, method: 'echoBlobs', args: [blobRef(0)] }, [{ dtype: 0, bytes: new Uint8Array(8) }]).byteLength - 8;
    const capacity = overhead + 80_000;
    const s = shell({ capacity, inline: true });
    await echo(s.invoke, 1, bytes(80_000, 1));
    await echo(s.invoke, 2, bytes(80_001, 2));
    await echo(s.invoke, 3, bytes(80_000, 3));
    expect(s.calls.map((c) => c.cmd)).toEqual(['craft_invoke_shared', 'craft_invoke', 'craft_invoke_shared']);
  });

  it('accepts a reply that did not fit the buffer', async () => {
    const s = shell({ inline: true });
    await echo(s.invoke, 1, bytes(100_000, 1));
    expect(s.calls).toHaveLength(1);
  });

  it('sends a refused call once more by craft_invoke, then asks for new buffers', async () => {
    const s = shell({ refuse: (call) => call === 2 });
    await echo(s.invoke, 1, bytes(100_000, 1));
    await echo(s.invoke, 2, bytes(100_000, 2)); // written in place, then refused
    await echo(s.invoke, 3, bytes(100_000, 3));
    expect(s.calls).toEqual([
      { cmd: 'craft_invoke_shared', id: 1 },
      { cmd: 'craft_invoke', id: 2 },
      { cmd: 'craft_invoke_shared', id: 3 },
    ]);
    expect(s.released).toHaveLength(2);
  });

  it('gives up on buffers that never worked', async () => {
    const s = shell({ refuse: () => true });
    for (const id of [1, 2, 3]) await echo(s.invoke, id, bytes(100_000, id));
    expect(s.calls.map((c) => c.cmd)).toEqual(['craft_invoke', 'craft_invoke', 'craft_invoke']);
    expect(s.invoke.mock.calls.filter(([cmd]) => cmd === 'craft_shared_open')).toHaveLength(1);
  });

  it('uses craft_invoke when the shell has no buffers, or they do not arrive', async () => {
    const plain = shell();
    delete g.chrome;
    await echo(plain.invoke, 1, bytes(100_000, 1));
    expect(plain.invoke.mock.calls.map(([cmd]) => cmd)).toEqual(['craft_invoke']);

    vi.resetModules();
    mod = await import('../src/worker/nativeExchange');
    vi.useFakeTimers();
    const silent = shell({ post: false });
    const call = echo(silent.invoke, 2, bytes(100_000, 2));
    await vi.advanceTimersByTimeAsync(6000);
    await call;
    expect(silent.calls.map((c) => c.cmd)).toEqual(['craft_invoke']);
    expect(silent.listeners.size).toBe(0);
  });

  it('a failed call does not stop the ones behind it', async () => {
    const s = shell();
    s.invoke.mockRejectedValueOnce(new Error('gone'));
    const failed = mod.exchange(s.invoke, { id: 1 }, []);
    const next = echo(s.invoke, 2, bytes(10, 2));
    await expect(failed).rejects.toThrow('gone');
    await next;
  });
});

describe('encodeFrame into existing memory', () => {
  it('writes the same bytes over old data, and allocates when the frame does not fit', () => {
    const blobs = [bytes(3, 1), bytes(13, 2), new Uint8Array(0)].map((b) => ({ dtype: 0 as const, bytes: b }));
    const expected = encodeFrame({ a: 'x' }, blobs, FLAG_RESPONSE);
    const memory = new Uint8Array(expected.byteLength + 8).fill(0xff);
    const written = encodeFrame({ a: 'x' }, blobs, FLAG_RESPONSE, memory);
    expect(written.buffer).toBe(memory.buffer);
    expect(written).toEqual(expected);
    expect([...memory.subarray(expected.byteLength)]).toEqual(Array(8).fill(0xff));
    const small = new Uint8Array(expected.byteLength - 1).fill(0xff);
    expect(encodeFrame({ a: 'x' }, blobs, FLAG_RESPONSE, small)).toEqual(expected);
    expect(small.every((b) => b === 0xff)).toBe(true);
  });
});
