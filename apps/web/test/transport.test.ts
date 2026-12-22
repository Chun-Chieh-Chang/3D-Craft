/**
 * M1b: `EngineTransport` — fail-safe, master switch, true dual-write and structured errors
 * (roadmap §1.2 / §4 M1b items 1 & 4; decisions Q1, Q3, Q4, Q5).
 *
 * The native leg is exercised against a *real* `CraftFrame` reply: a fake `__TAURI_INTERNALS__.invoke`
 * decodes the request the transport encoded (proving the arguments and blobs arrived intact) and
 * answers with an encoded `RpcResponse` frame that the transport then decodes. The WASM leg is a
 * plain responder. Nothing here touches OCCT — the native worker's own tests cover geometry.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DUAL_WRITE_METHODS, EngineTransport, NATIVE_ROUTING_ENABLED, hasNativeBridge } from '../src/worker/transport';
import { FLAG_ERROR, FLAG_RESPONSE, asBlobRef, decodeFrame, encodeFrame } from '../src/worker/frame';
import { Packr, Unpackr } from 'msgpackr';

const packer = new Packr({ useRecords: false, structuredClone: false });
const unpacker = new Unpackr({ mapsAsObjects: false, useRecords: false });

/** Read a key from a decoded metadata map (maps may be `Map`s, as `decodeFrame` returns them). */
function metaGet(meta: unknown, key: string): unknown {
  if (meta instanceof Map) return meta.get(key);
  if (meta && typeof meta === 'object') return (meta as Record<string, unknown>)[key];
  return undefined;
}

interface Seen {
  id: number;
  method: string;
  args: unknown[];
  blobs: Uint8Array[];
}

interface FakeError {
  name: string;
  message: string;
  code?: string;
  params?: unknown;
}

interface FakeReply {
  result?: unknown;
  error?: FakeError;
  blobs?: Uint8Array[];
  raw?: Uint8Array;
  /** Override the id written into the reply metadata (protocol-mismatch tests). */
  replyId?: number;
}

/** A fake Tauri raw-IPC bridge: decodes the CraftFrame request and answers with a CraftFrame reply. */
function installBridge(respond: (seen: Seen) => FakeReply): Seen[] {
  const seen: Seen[] = [];
  const invoke = async (cmd: string, body?: unknown) => {
    expect(cmd).toBe('craft_invoke');
    expect(body).toBeInstanceOf(Uint8Array);
    const frame = decodeFrame(body as Uint8Array);
    const meta = frame.metadata;
    const decoded = unpacker.unpack(packer.pack(meta)) as { id: number; method: string; args: unknown[] };
    const blobViews = frame.blobs.map((b) => new Uint8Array(b.bytes));
    const entry: Seen = {
      id: decoded.id,
      method: metaGet(meta, 'method') as string,
      args: (metaGet(meta, 'args') as unknown[]) ?? [],
      blobs: blobViews,
    };
    seen.push(entry);
    const reply = respond(entry);
    if (reply.raw) return reply.raw;
    const errorMeta = reply.error
      ? new Map<string, unknown>([
          ['name', reply.error.name],
          ['message', reply.error.message],
          ['code', reply.error.code ?? null],
          ['params', reply.error.params ?? null],
        ])
      : null;
    const metadata = new Map<string, unknown>([
      ['id', reply.replyId ?? entry.id],
      ['result', reply.error ? null : (reply.result ?? true)],
      ['error', errorMeta],
    ]);
    const flags = FLAG_RESPONSE | (reply.error ? FLAG_ERROR : 0);
    const blobs = (reply.blobs ?? []).map((bytes) => ({ dtype: 0 as const, bytes }));
    return encodeFrame(metadata, blobs, flags);
  };
  const g = globalThis as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } };
  g.__TAURI_INTERNALS__ = { invoke };
  return seen;
}

afterEach(() => {
  delete (globalThis as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
});

describe('EngineTransport (M1b fail-safe router)', () => {
  it('routes natively by default when the desktop bridge is present (dual-write returns the WASM answer)', async () => {
    expect(NATIVE_ROUTING_ENABLED).toBe(true);
    const seen = installBridge(() => ({ result: true }));
    const wasm = vi.fn(async (method: string) => `wasm:${method}`);
    const transport = new EngineTransport({ wasm });
    expect(hasNativeBridge()).toBe(true);
    expect(transport.nativeActive).toBe(true);
    expect(transport.routesNative('init')).toBe(true);
    expect(transport.routesNative('rebuild')).toBe(false);
    expect(await transport.call('init', [])).toBe('wasm:init');
    expect(seen).toHaveLength(1);
    expect(wasm).toHaveBeenCalledTimes(1);
  });

  it('never routes natively without the desktop bridge (browser build), whatever the switch says', async () => {
    const wasm = vi.fn(async (method: string) => `wasm:${method}`);
    const transport = new EngineTransport({ wasm });
    expect(hasNativeBridge()).toBe(false);
    expect(transport.nativeActive).toBe(false);
    expect(await transport.call('init', [])).toBe('wasm:init');
  });

  it('dual-writes init and setLocale to both engines and returns the WASM answer', async () => {
    const seen = installBridge((s) => ({ result: s.method === 'init' ? 'native' : true }));
    const wasm = vi.fn(async (method: string) => (method === 'init' ? 'wasm-boot' : undefined));
    const transport = new EngineTransport({ wasm, native: true });
    expect([...DUAL_WRITE_METHODS].sort()).toEqual(['addBlob', 'init', 'setBlobs', 'setLocale']);
    expect(await transport.api().init()).toBe('wasm-boot');
    await transport.api().setLocale('zh-TW');
    expect(wasm).toHaveBeenCalledTimes(2);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.method).toBe('init');
    expect(seen[1]!.method).toBe('setLocale');
    expect(seen[1]!.args).toEqual(['zh-TW']);
  });

  it('flattens setBlobs(Map) into key/blob pairs with payloads intact', async () => {
    const seen = installBridge(() => ({ result: true }));
    const wasm = vi.fn(async () => undefined);
    const transport = new EngineTransport({ wasm, native: true });
    const a = new Uint8Array([1, 2, 3]);
    const b = new Uint8Array([9, 8, 7, 6]);
    const map = new Map<string, Uint8Array>([['a', a], ['b', b]]);
    await transport.call('setBlobs', [map]);
    expect(wasm).toHaveBeenCalledWith('setBlobs', [map]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.args).toHaveLength(4);
    expect(seen[0]!.args[0]).toBe('a');
    expect(asBlobRef(seen[0]!.args[1])).toBe(0);
    expect(seen[0]!.args[2]).toBe('b');
    expect(asBlobRef(seen[0]!.args[3])).toBe(1);
    expect(Array.from(seen[0]!.blobs[0]!)).toEqual([1, 2, 3]);
    expect(Array.from(seen[0]!.blobs[1]!)).toEqual([9, 8, 7, 6]);
  });

  it('encodes addBlob with the sha key and blob marker', async () => {
    const seen = installBridge(() => ({ result: true }));
    const wasm = vi.fn(async () => undefined);
    const transport = new EngineTransport({ wasm, native: true });
    await transport.call('addBlob', ['abc', new Uint8Array([5, 6])]);
    expect(seen[0]!.args[0]).toBe('abc');
    expect(asBlobRef(seen[0]!.args[1])).toBe(0);
    expect(Array.from(seen[0]!.blobs[0]!)).toEqual([5, 6]);
  });

  it('routes native-only echoBlobs to craft_invoke and returns its blobs', async () => {
    const echoed = new Uint8Array([42, 43, 44]);
    const seen = installBridge(() => ({ result: new Map<string, unknown>([['n', 1]]), blobs: [echoed] }));
    const transport = new EngineTransport({ wasm: async () => 'wasm', native: true });
    const result = await transport.call('echoBlobs', []);
    expect(seen[0]!.method).toBe('echoBlobs');
    expect(result).toBeInstanceOf(Map);
  });

  it('falls back to WASM for every non-native method', async () => {
    const seen = installBridge(() => ({ result: true }));
    const wasm = vi.fn(async (method: string) => `wasm:${method}`);
    const transport = new EngineTransport({ wasm, native: true });
    expect(await transport.call('extrude', [])).toBe('wasm:extrude');
    expect(await transport.call('boolean', [])).toBe('wasm:boolean');
    expect(wasm).toHaveBeenCalledTimes(2);
    expect(seen).toHaveLength(0);
  });

  it('shadowVerify compares both engines on a dual-written call', async () => {
    installBridge((s) => ({ result: s.method === 'init' ? 'wasm-boot' : null }));
    const checks: Array<[string, unknown, unknown]> = [];
    const transport = new EngineTransport({
      wasm: async () => 'wasm-boot',
      native: true,
      shadowVerify: (method, n, w) => checks.push([method, n, w]),
    });
    expect(await transport.call('init', [])).toBe('wasm-boot');
    expect(checks).toEqual([['init', 'wasm-boot', 'wasm-boot']]);
  });

  it('a native crash on a dual-written call still returns the WASM answer, switches native off once, and reports it', async () => {
    const seen = installBridge(() => ({ error: { name: 'KernelCrash', message: 'worker exited' } }));
    const wasm = vi.fn(async () => 'wasm-boot');
    const onNativeUnavailable = vi.fn();
    const onCrash = vi.fn();
    const transport = new EngineTransport({ wasm, native: true, onNativeUnavailable, onCrash });

    expect(await transport.call('init', [])).toBe('wasm-boot');
    expect(onNativeUnavailable).toHaveBeenCalledTimes(1);
    expect(onNativeUnavailable).toHaveBeenCalledWith('worker exited');
    expect(onCrash).toHaveBeenCalledTimes(1);
    expect(transport.nativeActive).toBe(false);
    expect(transport.nativeDisabledReason).toBe('worker exited');
    expect(seen).toHaveLength(1);

    // for the rest of the run native is not tried again, and the notice is not repeated
    expect(await transport.call('setLocale', ['zh-TW'])).toBe('wasm-boot');
    expect(seen).toHaveLength(1);
    expect(onNativeUnavailable).toHaveBeenCalledTimes(1);
  });

  it('a native failure on echoBlobs rejects and disables native routing', async () => {
    installBridge(() => ({ error: { name: 'KernelCrash', message: 'gone' } }));
    const onNativeUnavailable = vi.fn();
    const transport = new EngineTransport({ wasm: async () => 'wasm', native: true, onNativeUnavailable });
    await expect(transport.call('echoBlobs', [])).rejects.toMatchObject({ name: 'KernelCrash', message: 'gone' });
    expect(transport.nativeActive).toBe(false);
    expect(onNativeUnavailable).toHaveBeenCalledTimes(1);
  });

  it('rehydrates a structured error (code, params, JobStopped reason) from the reply frame', async () => {
    installBridge(() => ({
      error: { name: 'JobStopped', message: 'cancelled by user', code: 'cancelled', params: { job: 7 } },
    }));
    const transport = new EngineTransport({ wasm: async () => 'wasm', native: true });
    await expect(transport.call('echoBlobs', [])).rejects.toMatchObject({
      name: 'JobStopped',
      message: 'cancelled by user',
      code: 'cancelled',
      reason: 'cancelled',
      params: { job: 7 },
    });
  });

  it('treats a reply id mismatch as a protocol failure and falls back to WASM', async () => {
    installBridge((s) => ({ result: 'native', replyId: s.id + 100 }));
    const onNativeUnavailable = vi.fn();
    const transport = new EngineTransport({ wasm: async () => 'wasm', native: true, onNativeUnavailable });
    expect(await transport.call('init', [])).toBe('wasm');
    expect(transport.nativeDisabledReason).toMatch(/does not match request id/);
    expect(onNativeUnavailable).toHaveBeenCalledTimes(1);
  });

  it('restart replaces the WASM worker and bumps the generation without re-enabling native', async () => {
    installBridge(() => ({ error: { name: 'KernelCrash', message: 'boom' } }));
    const transport = new EngineTransport({ wasm: async () => 'wasm', native: true });
    await transport.call('init', []);
    const g0 = transport.generation;
    transport.restart();
    expect(transport.generation).toBe(g0 + 1);
    expect(transport.nativeActive).toBe(false);
    transport.terminate();
  });
});
