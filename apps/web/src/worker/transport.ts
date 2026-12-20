/**
 * `EngineTransport`: the method-level dual-engine router between the page and the geometry kernel
 * (roadmap §1.1 / M1).
 *
 * Two engines can answer a call:
 *
 *  - **WASM** — the Comlink worker (`kernel.worker.ts`), always available (web build and the
 *    fallback on desktop).
 *  - **Native** — the Tauri v2 `craft-host` supervisor + `craft-worker.exe`, reached through the
 *    raw binary `craft_invoke` command (a `CraftFrame` in, a `CraftFrame` out).
 *
 * In M1 only the first end-to-end stateless methods (`init`, `setLocale`, `setBlobs`, `addBlob`,
 * `echoBlobs`) are eligible for native routing ("dual-write": the WASM worker still receives them
 * so the editor state stays consistent and a later method can be cut over one at a time). Every
 * other method goes to WASM unchanged.
 *
 * The transport also owns the `shadowVerify` hook: when set, a native-routed call is answered by
 * native and the WASM answer is computed alongside and compared, surfacing any mismatch instead
 * of silently trusting one engine.
 */

import * as Comlink from 'comlink';
import type { KernelApi } from './protocol';
import { FLAG_ERROR, FLAG_RESPONSE, blobOf, blobRef, decodeFrame, encodeFrame, DType, type BlobInput } from './frame';

/** The minimal Tauri raw binary invoke surface we depend on (present as `globalThis.__TAURI_INTERNALS__`). */
type TauriInvoke = (cmd: string, args?: unknown, options?: { headers: Record<string, string> }) => Promise<unknown>;

function tauriInvoke(): TauriInvoke | null {
  const t = (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke?: TauriInvoke } }).__TAURI_INTERNALS__;
  return typeof t?.invoke === 'function' ? t.invoke : null;
}

/** Whether the desktop shell's native bridge is present on this page. */
export function hasNativeBridge(): boolean {
  return tauriInvoke() !== null;
}

/** The methods routed to the native worker in M1 (roadmap §3: `init`, `setLocale`, `setBlobs`/`addBlob`). */
const NATIVE_METHODS = new Set<string>(['init', 'setLocale', 'setBlobs', 'addBlob', 'echoBlobs']);

/** A structured kernel error rehydrated from an `RpcResponse.error` (keeps `KernelCrash` name for `isWorkerCrash`). */
function rpcError(name: string, message: string): Error {
  const e = new Error(message);
  e.name = name;
  return e;
}

interface RpcReply {
  result: unknown;
  blobs: Uint8Array[];
}

/** Read a key from a decoded MessagePack metadata map (Maps are preserved by the frame codec). */
function metaGet(meta: unknown, key: string): unknown {
  if (meta instanceof Map) return meta.get(key);
  if (meta && typeof meta === 'object') return (meta as Record<string, unknown>)[key];
  return undefined;
}

/** Encode one request as a `CraftFrame`, invoke it through Tauri, and decode the reply frame. */
async function nativeCall(invoke: TauriInvoke, id: number, method: string, args: unknown[], blobs: BlobInput[]): Promise<RpcReply> {
  const request = { id, method, args };
  const frame = encodeFrame(request, blobs, 0);
  // Pass the frame as the raw request body; Tauri returns the reply frame as an ArrayBuffer.
  const answer = (await invoke('craft_invoke', frame)) as ArrayBuffer | Uint8Array;
  const decoded = decodeFrame(answer);
  if ((decoded.flags & FLAG_RESPONSE) === 0) throw rpcError('KernelCrash', 'reply frame is not marked as a response');
  const meta = decoded.metadata;
  const rawError = metaGet(meta, 'error');
  if (rawError) {
    // `error` is a MessagePack map `{name, message}` (see craft-protocol `RpcError`).
    const name = (metaGet(rawError, 'name') as string | undefined) ?? (decoded.flags & FLAG_ERROR ? 'KernelCrash' : 'Error');
    const message = (metaGet(rawError, 'message') as string | undefined) ?? 'native worker error';
    throw rpcError(name, message);
  }
  return { result: metaGet(meta, 'result'), blobs: decoded.blobs.map((b) => b.bytes) };
}

/** Encode one method's arguments for the native worker, turning typed-array payloads into blobs. */
function encodeNativeArgs(method: string, args: unknown[]): { args: unknown[]; blobs: BlobInput[] } {
  const blobs: BlobInput[] = [];
  const pushBlob = (bytes: ArrayBufferView): unknown => {
    const index = blobs.length;
    blobs.push(blobOf(bytes));
    return blobRef(index);
  };
  if (method === 'setBlobs') {
    // setBlobs(map): flattened to [key0, $blob(0), key1, $blob(1), ...] (see craft-worker setBlobs).
    const map = args[0] as Map<string, Uint8Array>;
    const out: unknown[] = [];
    for (const [key, bytes] of map) {
      out.push(key, pushBlob(bytes));
    }
    return { args: out, blobs };
  }
  if (method === 'addBlob') {
    // addBlob(sha256, data): [sha256, $blob(0)].
    return { args: [args[0], pushBlob(args[1] as Uint8Array)], blobs };
  }
  // Generic: a typed-array argument becomes a `$blob` marker; everything else passes through.
  const out = args.map((a) => (ArrayBuffer.isView(a) ? pushBlob(a as ArrayBufferView) : a));
  return { args: out, blobs };
}

export interface TransportOptions {
  /** Build a fresh WASM worker (Comlink target). Called on construction and on `restart()`. */
  createWorker?: () => Worker;
  /**
   * A direct WASM responder `(method, args) => Promise<result>`, used instead of a Comlink worker
   * when provided (tests, or an embedding that drives the kernel module directly).
   */
  wasm?: (method: string, args: unknown[]) => Promise<unknown>;
  /** Whether to consider native routing at all (defaults to `hasNativeBridge()`). */
  native?: boolean;
  /** Called when a native call fails with a crash, mirroring the store's crash handling. */
  onCrash?: (e: Error) => void;
  /**
   * Cross-check native answers against WASM. When provided, a native-routed call still runs on
   * WASM too and `shadowVerify(method, nativeResult, wasmResult)` is asked to validate parity.
   */
  shadowVerify?: (method: string, nativeResult: unknown, wasmResult: unknown) => void;
}

export class EngineTransport {
  private worker: Worker | null = null;
  private remote: Comlink.Remote<KernelApi> | null = null;
  private readonly createWorker?: () => Worker;
  private readonly wasm?: (method: string, args: unknown[]) => Promise<unknown>;
  private readonly native: boolean;
  private onCrash?: (e: Error) => void;
  private shadowVerify?: (method: string, nativeResult: unknown, wasmResult: unknown) => void;
  private nextId = 1;
  /** Increments on every worker replacement so late answers from an earlier worker are ignored. */
  generation = 0;

  constructor(options: TransportOptions) {
    this.createWorker = options.createWorker;
    this.wasm = options.wasm;
    if (!this.createWorker && !this.wasm) throw new TypeError('EngineTransport needs a createWorker or a wasm responder');
    this.native = options.native ?? hasNativeBridge();
    this.onCrash = options.onCrash;
    this.shadowVerify = options.shadowVerify;
    if (this.createWorker) this.spawn();
  }

  private spawn(): void {
    this.worker = this.createWorker!();
    this.remote = Comlink.wrap<KernelApi>(this.worker);
  }

  /** Replace the WASM worker (used by the store's `restartWorker`); native routing is unaffected. */
  restart(): void {
    this.worker?.terminate();
    this.generation += 1;
    if (this.createWorker) this.spawn();
  }

  terminate(): void {
    this.worker?.terminate();
  }

  /** The WASM engine's answer for one call (direct responder if given, else the Comlink worker). */
  private callWasm(method: string, args: unknown[]): Promise<unknown> {
    if (this.wasm) return this.wasm(method, args);
    const wasm = this.remote as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    return wasm[method]!(...args);
  }

  /** Whether `method` is routed to the native worker when the bridge is present. */
  routesNative(method: string): boolean {
    return this.native && NATIVE_METHODS.has(method) && tauriInvoke() !== null;
  }

  /** A `KernelApi`-shaped proxy that routes eligible methods to native and the rest to WASM. */
  api(): KernelApi {
    return new Proxy({} as KernelApi, {
      get: (_target, prop) => {
        if (typeof prop === 'symbol' || prop === 'then') return undefined;
        const method = String(prop);
        return (...args: unknown[]) => this.call(method, args);
      },
    });
  }

  /** Route one method call to native (if eligible and the bridge is present) or to WASM. */
  async call(method: string, args: unknown[]): Promise<unknown> {
    const invoke = tauriInvoke();
    if (invoke && this.routesNative(method)) {
      const id = this.nextId++;
      const { args: metaArgs, blobs } = encodeNativeArgs(method, args);
      const nativePromise = nativeCall(invoke, id, method, metaArgs, blobs).then((r) => r.result);
      if (this.shadowVerify) {
        const wasmPromise = this.callWasm(method, args);
        const [nativeResult, wasmResult] = await Promise.all([nativePromise, wasmPromise]);
        this.shadowVerify(method, nativeResult, wasmResult);
        return nativeResult;
      }
      try {
        return await nativePromise;
      } catch (e) {
        if (e instanceof Error && e.name === 'KernelCrash') this.onCrash?.(e);
        throw e;
      }
    }
    return this.callWasm(method, args);
  }
}

/** Re-export the frame blob type so callers building a `MeshData` round-trip need one import. */
export type { BlobInput };
export { DType };
