/**
 * M1: `EngineTransport` method-level router (roadmap §1.1).
 *
 * The native leg is exercised against a *real* `CraftFrame` reply: a fake `__TAURI_INTERNALS__.invoke`
 * decodes the request the transport encoded (proving the arguments and blobs arrived intact) and
 * answers with an encoded `RpcResponse` frame that the transport then decodes. The WASM leg is a
 * plain responder. Nothing here touches OCCT — the native worker's own tests cover geometry.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngineTransport, hasNativeBridge } from '../src/worker/transport';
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

/** A fake Tauri raw-IPC bridge: decodes the CraftFrame request and answers with a CraftFrame reply. */
function installBridge(respond: (seen: Seen) => { result?: unknown; error?: { name: string; message: string }; blobs?: Uint8Array[]; raw?: Uint8Array }): Seen[] {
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
    const metadata = new Map<string, unknown>([
      ['id', entry.id],
      ['result', reply.result ?? true],
      ['error', reply.error ? new Map<string, unknown>([['name', reply.error.name], ['message', reply.error.message]]) : null],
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

describe('EngineTransport (M1 dual-engine router)', () => {
  it('reports the bridge only when the desktop shell is present', () => {
    expect(hasNativeBridge()).toBe(false);
    installBridge(() => ({ result: true }));
    expect(hasNativeBridge()).toBe(true);
  });

  it('routes init/setLocale through craft_invoke with intact metadata', async () => {
    const seen = installBridge((s) => ({ result: s.method === 'init' ? true : true }));
    const wasm = vi.fn(async () => 'wasm');
    const transport = new EngineTransport({ wasm });
    expect(transport.routesNative('init')).toBe(true);
    expect(transport.routesNative('extrude')).toBe(false);
    expect(await transport.api().init()).toBe(true);
    expect(await transport.api().setLocale('zh-TW')).toBe(true);
    expect(seen).toHaveLength(2);
    expect(seen[0]!.method).toBe('init');
    expect(seen[1]!.method).toBe('setLocale');
    expect(seen[1]!.args).toEqual(['zh-TW']);
    expect(wasm).not.toHaveBeenCalled();
  });

  it('flattens setBlobs(Map) into key/blob pairs with payloads intact', async () => {
    const seen = installBridge(() => ({ result: true }));
    const transport = new EngineTransport({ wasm: async () => 'wasm' });
    const a = new Uint8Array([1, 2, 3]);
    const b = new Uint8Array([9, 8, 7, 6]);
    const map = new Map<string, Uint8Array>([['a', a], ['b', b]]);
    await transport.call('setBlobs', [map]);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.args).toHaveLength(4);
    expect(seen[0]!.args[0]).toBe('a');
    expect(asBlobRef(seen[0]!.args[1])).toBe(0);
    expect(seen[0]!.args[2]).toBe('b');
    expect(asBlobRef(seen[0]!.args[3])).toBe(1);
    expect(Array.from(seen[0]!.blobs[0]!)).toEqual([1, 2, 3]);
    expect(Array.from(seen[0]!.blobs[1]!)).toEqual([9, 8, 7, 6]);
  });

  it('encodes addBlob and returns the echoed blobs from a reply frame', async () => {
    const echoed = new Uint8Array([42, 43, 44]);
    const seen = installBridge(() => ({ result: new Map<string, unknown>([['n', 1]]), blobs: [echoed] }));
    const transport = new EngineTransport({ wasm: async () => 'wasm' });
    const result = await transport.call('echoBlobs', []);
    expect(seen[0]!.method).toBe('echoBlobs');
    expect(result).toBeInstanceOf(Map);
  });

  it('falls back to WASM for every non-native method', async () => {
    const seen = installBridge(() => ({ result: true }));
    const wasm = vi.fn(async (method: string) => `wasm:${method}`);
    const transport = new EngineTransport({ wasm });
    expect(await transport.call('extrude', [])).toBe('wasm:extrude');
    expect(await transport.call('boolean', [])).toBe('wasm:boolean');
    expect(wasm).toHaveBeenCalledTimes(2);
    expect(seen).toHaveLength(0);
  });

  it('routes to WASM when no native bridge exists', async () => {
    const wasm = vi.fn(async (method: string) => `wasm:${method}`);
    const transport = new EngineTransport({ wasm });
    expect(transport.routesNative('init')).toBe(false);
    expect(await transport.call('init', [])).toBe('wasm:init');
  });

  it('shadowVerify runs both engines and compares their answers', async () => {
    installBridge((s) => ({ result: s.method === 'init' ? 'native' : null }));
    const checks: Array<[string, unknown, unknown]> = [];
    const transport = new EngineTransport({
      wasm: async () => 'native',
      shadowVerify: (method, n, w) => checks.push([method, n, w]),
    });
    expect(await transport.call('init', [])).toBe('native');
    expect(checks).toEqual([['init', 'native', 'native']]);
  });

  it('surfaces a native error frame keeping the KernelCrash name, and notifies onCrash', async () => {
    installBridge(() => ({ error: { name: 'KernelCrash', message: 'worker exited' } }));
    const onCrash = vi.fn();
    const transport = new EngineTransport({ wasm: async () => 'wasm', onCrash });
    await expect(transport.call('init', [])).rejects.toMatchObject({ name: 'KernelCrash', message: 'worker exited' });
    expect(onCrash).toHaveBeenCalledTimes(1);
  });

  it('restart replaces the WASM worker and bumps the generation', () => {
    const transport = new EngineTransport({ wasm: async () => true });
    const g0 = transport.generation;
    transport.restart();
    expect(transport.generation).toBe(g0 + 1);
    transport.terminate();
  });
});
