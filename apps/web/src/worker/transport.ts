/**
 * `EngineTransport`: the method-level dual-engine router between the page and the geometry kernel
 * (roadmap §1.1 / M1, revised by the 2026-12-20 review §1.2).
 *
 * Two engines can answer a call:
 *
 *  - **WASM** — the Comlink worker (`kernel.worker.ts`), always available (web build and the
 *    fallback on desktop). It is the authoritative engine until the native path has passed
 *    acceptance: the four session methods are **dual-written** to both engines and the page always
 *    receives the WASM answer.
 *  - **Native** — the Tauri v2 `craft-host` supervisor + `craft-worker.exe`, reached through the
 *    raw binary `craft_invoke` command (a `CraftFrame` in, a `CraftFrame` out), or for large frames
 *    through shared memory (`nativeExchange.ts`, ADR 1000).
 *
 * Fail-safe (review §4 rule 4, decision Q3): any native failure switches native routing off for
 * the rest of the run, reports it once through `onNativeUnavailable`, and every call falls back
 * to WASM. The native path must never be able to keep the page from working.
 *
 * With the engine process (ADR 1008) in the place of `craft-worker`, which the shell turns on and the page is told of
 * (`engineProcessOn`), the methods of `ENGINE_METHODS` are answered by it. What they work on, the parts and the open part's
 * rebuild, is made in both engines, so that WASM can answer any of them instead.
 *
 * The master switch `NATIVE_ROUTING_ENABLED` is on since 2026-12-22 (decision 6 of the 12-22 list,
 * after the real-shell `< 8 ms` acceptance, ADR 1000). It only takes effect where the desktop
 * bridge is present; the browser build never routes natively. Tests pass `native` explicitly.
 */

import * as Comlink from 'comlink';
import { getLocale, LEGACY_ENCODING, t } from '@3db/i18n';
import type { StepAssemblyPlan } from '@3db/io';
import type { KernelApi } from './protocol';
import { FLAG_ERROR, FLAG_RESPONSE, asBlobRef as asBlobIndex, blobOf, blobRef, decodeFrame, encodeFrame, DType, packBlobs, unpackBlobs, type BlobInput, type DecodedFrame } from './frame';
import { exchange, interrupt, type TauriInvoke } from './nativeExchange';

/** Master switch for native routing (roadmap §4 M1b; on since 2026-12-22, see the header). */
export const NATIVE_ROUTING_ENABLED = true;

function tauriInvoke(): TauriInvoke | null {
  const t = (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke?: TauriInvoke } }).__TAURI_INTERNALS__;
  return typeof t?.invoke === 'function' ? t.invoke : null;
}

/** Whether the desktop shell's native bridge is present on this page. */
export function hasNativeBridge(): boolean {
  return tauriInvoke() !== null;
}

/** Whether the shell runs the engine process: it says so before any script of the page (`CRAFT_ENGINE=1`, off by default; ADR 1008 §7). */
export function engineProcessOn(): boolean {
  return (globalThis as unknown as { __CRAFT_ENGINE__?: unknown }).__CRAFT_ENGINE__ === true;
}

/** The session methods written to BOTH engines in M1 (decision Q4: the WASM answer is returned). */
export const DUAL_WRITE_METHODS: ReadonlySet<string> = new Set<string>(['init', 'setLocale', 'setBlobs', 'addBlob']);

/** Every method the native worker can answer in M1 (dual-write methods plus the echo diagnostic). */
const NATIVE_METHODS = new Set<string>([...DUAL_WRITE_METHODS, 'echoBlobs']);

/** What the engine process answers (roadmap M3, item 6), and whether it is asked about the open part instead of parts named in the arguments. */
export const ENGINE_METHODS: ReadonlyMap<string, 'openPart' | 'parts'> = new Map([
  ...['outlineContours', 'analyzeDraft', 'analyzeUndercut', 'analyzeThickness'].map((m) => [m, 'openPart'] as const),
  ...['drawingViews', 'drawingPreviewMesh', 'drawingFeatures', 'drawingAssemblyEdges', 'drawingElements', 'interference', 'clearance', 'sweep', 'collisions'].map((m) => [m, 'parts'] as const),
]);
/** What leaves something in the engine that `ENGINE_METHODS` work on. */
const ENGINE_STATE: ReadonlySet<string> = new Set(['rebuild', 'buildPart', 'retainParts']);

/** The engine did the call and refused it; the process is well. */
class EngineRefusal extends Error {
  constructor(readonly reason: Error & { code?: string }) {
    super(reason.message);
  }
}

/** The texts in `value`, however deep, that are among `keys`. */
function keysIn(value: unknown, keys: ReadonlyMap<string, unknown>, found: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string') {
    if (keys.has(value)) found.add(value);
  } else if (value !== null && typeof value === 'object' && !ArrayBuffer.isView(value)) {
    for (const v of value instanceof Map ? value.values() : Object.values(value)) keysIn(v, keys, found);
  }
  return found;
}

/** The errors that came in a reply, and not from the way it took. */
const answered = new WeakSet<Error>();

/** A structured kernel error rehydrated from an `RpcResponse.error` (keeps `KernelCrash` name for `isWorkerCrash`). */
function rpcError(name: string, message: string, code?: string, params?: unknown): Error {
  const e = new Error(message) as Error & { code?: string; params?: unknown; reason?: string };
  e.name = name;
  if (code !== undefined) {
    e.code = code;
    // `JobStopped` carries its reason as `code` on the wire; the page's job contract reads `.reason`.
    if (name === 'JobStopped') e.reason = code;
  }
  if (params !== undefined) e.params = params;
  return e;
}

export interface RpcReply {
  result: unknown;
  blobs: Uint8Array[];
}

/** Read a key from a decoded MessagePack metadata map (Maps are preserved by the frame codec). */
function metaGet(meta: unknown, key: string): unknown {
  if (meta instanceof Map) return meta.get(key);
  if (meta && typeof meta === 'object') return (meta as Record<string, unknown>)[key];
  return undefined;
}

/** Send one request as a `CraftFrame` to the native worker and decode the reply frame. */
async function nativeCall(invoke: TauriInvoke, id: number, method: string, args: unknown[], blobs: BlobInput[]): Promise<RpcReply> {
  return readReply(await exchange(invoke, { id, method, args }, blobs), id);
}

/** The answer in a reply frame to request `id`; the error in it is thrown. */
function readReply(frame: Uint8Array, id: number): RpcReply {
  const { result, decoded } = readAnswer(frame, id);
  return { result, blobs: decoded.blobs.map((b) => b.bytes) };
}

function readAnswer(frame: Uint8Array, id: number): { result: unknown; decoded: DecodedFrame } {
  const decoded = decodeFrame(frame);
  if ((decoded.flags & FLAG_RESPONSE) === 0) throw rpcError('ProtocolError', 'reply frame is not marked as a response');
  const meta = decoded.metadata;
  const replyId = metaGet(meta, 'id');
  if (replyId !== undefined && replyId !== id) {
    throw rpcError('ProtocolError', `reply id ${String(replyId)} does not match request id ${id}`);
  }
  const rawError = metaGet(meta, 'error');
  if (rawError) {
    // `error` is a MessagePack map `{name, message, code, params}` (see craft-protocol `RpcError`).
    const name = (metaGet(rawError, 'name') as string | undefined) ?? (decoded.flags & FLAG_ERROR ? 'KernelCrash' : 'Error');
    const message = (metaGet(rawError, 'message') as string | undefined) ?? 'native worker error';
    const code = metaGet(rawError, 'code');
    const params = metaGet(rawError, 'params');
    const error = rpcError(name, message, typeof code === 'string' ? code : undefined, params ?? undefined);
    answered.add(error);
    throw error;
  }
  return { result: metaGet(meta, 'result'), decoded };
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

/** How long a file job may take to start before WASM does the work instead. */
const JOB_START_MS = 10_000;

class TimeoutError extends Error {}

/** The answer, or a `TimeoutError` after `ms`. */
function within<T>(answer: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new TimeoutError()), ms)));
  return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

/**
 * A native `readStepAssembly` answer as the plan the WASM worker gives (`StepAssemblyPlan`): each part's `step` is the index of its blob. Anything else
 * throws, so that WASM reads the file instead.
 */
export function stepAssemblyPlanOf(reply: RpcReply): StepAssemblyPlan {
  const bad = (what: string): never => {
    throw new Error(`readStepAssembly answer: ${what}`);
  };
  const get = (v: unknown, k: string) => metaGet(v, k);
  const name = (v: unknown) => (v === null || v === undefined ? null : typeof v === 'string' ? v : bad('a name is not text'));
  const numbers = (v: unknown, n: number) => (Array.isArray(v) && v.length === n && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? (v as number[]) : bad('a motion is not numbers'));
  const color = (v: unknown) => (typeof v === 'string' && /^#[0-9a-f]{6}$/.test(v) ? v : bad('a color is not #rrggbb'));
  const list = get(reply.result, 'prototypes');
  if (!Array.isArray(list)) bad('no products');
  const count = (list as unknown[]).length;
  const prototypes: StepAssemblyPlan['prototypes'] = (list as unknown[]).map((p) => {
    const children = get(p, 'children');
    const part = get(p, 'part');
    if ((children === undefined) === (part === undefined)) bad('a product is not a part or an assembly');
    if (children !== undefined) {
      if (!Array.isArray(children)) bad('the components are not a list');
      return {
        name: name(get(p, 'name')),
        children: (children as unknown[]).map((c) => {
          const prototype = get(c, 'prototype');
          if (typeof prototype !== 'number' || !Number.isInteger(prototype) || prototype < 0 || prototype >= count) bad('a component points at no product');
          const tr = numbers(get(c, 'translation'), 3);
          return { name: name(get(c, 'name')), prototype: prototype as number, rotation: numbers(get(c, 'rotation'), 9), translation: [tr[0]!, tr[1]!, tr[2]!] as [number, number, number] };
        }),
      };
    }
    const step = asBlobIndex(get(part, 'step'));
    const faceCount = get(part, 'faceCount');
    if (step === null || step >= reply.blobs.length) bad('a part has no file');
    if (typeof faceCount !== 'number' || !Number.isInteger(faceCount) || faceCount < 0) bad('a part has no face count');
    const faceColors = get(part, 'faceColors');
    const whole = get(part, 'color');
    return {
      name: name(get(p, 'name')),
      part: {
        step: reply.blobs[step!]!,
        faceCount: faceCount as number,
        ...(faceColors !== undefined ? { faceColors: Array.isArray(faceColors) && faceColors.length === faceCount ? faceColors.map((c) => (c === null ? null : color(c))) : bad('the face colors are not one a face') } : {}),
        ...(whole !== undefined ? { color: color(whole) } : {}),
      },
    };
  });
  const root = get(reply.result, 'root');
  if (typeof root !== 'number' || !Number.isInteger(root) || root < 0 || root >= count) bad('the top is no product');
  const encoding = get(reply.result, 'nameEncoding');
  if (encoding !== undefined && typeof encoding !== 'string') bad('the code page is not text');
  return { prototypes, root: root as number, ...(encoding !== undefined ? { nameEncoding: encoding as string } : {}) };
}

export interface TransportOptions {
  /** Build a fresh WASM worker (Comlink target). Called on construction and on `restart()`. */
  createWorker?: () => Worker;
  /**
   * A direct WASM responder `(method, args) => Promise<result>`, used instead of a Comlink worker
   * when provided (tests, or an embedding that drives the kernel module directly).
   */
  wasm?: (method: string, args: unknown[]) => Promise<unknown>;
  /**
   * Consider native routing at all. Defaults to `NATIVE_ROUTING_ENABLED && hasNativeBridge()`;
   * tests that exercise the native leg pass `true` explicitly.
   */
  native?: boolean;
  /** Whether the engine process is the native engine. Defaults to `engineProcessOn()`. */
  engine?: boolean;
  /** Called once, the first time native routing is switched off at runtime (fail-safe). */
  onNativeUnavailable?: (reason: string) => void;
  /** Called when a native call fails with a crash, mirroring the store's crash handling. */
  onCrash?: (e: Error) => void;
  /**
   * Cross-check native answers against WASM: when both engines answer a dual-written call, and
   * the native reply is not an error, `shadowVerify(method, nativeResult, wasmResult)` is asked to
   * validate parity (development diagnostics).
   */
  shadowVerify?: (method: string, nativeResult: unknown, wasmResult: unknown) => void;
}

export class EngineTransport {
  private worker: Worker | null = null;
  private remote: Comlink.Remote<KernelApi> | null = null;
  private readonly createWorker?: () => Worker;
  private readonly wasm?: (method: string, args: unknown[]) => Promise<unknown>;
  private readonly native: boolean;
  private nativeOff: string | null = null;
  private readonly engine: boolean;
  /** What the engine was given: the arguments of each part, or null for one it refused, and those of the last rebuild. Kept to give them again to a new process. */
  private engineParts = new Map<string, unknown[] | null>();
  private engineRebuild: unknown[] | null = null;
  private restoring = false;
  private readonly onNativeUnavailable?: (reason: string) => void;
  private onCrash?: (e: Error) => void;
  private shadowVerify?: (method: string, nativeResult: unknown, wasmResult: unknown) => void;
  private nextId = 1;
  /** Increments on every worker replacement so late answers from an earlier worker are ignored. */
  generation = 0;

  constructor(options: TransportOptions) {
    this.createWorker = options.createWorker;
    this.wasm = options.wasm;
    if (!this.createWorker && !this.wasm) throw new TypeError('EngineTransport needs a createWorker or a wasm responder');
    this.native = options.native ?? (NATIVE_ROUTING_ENABLED && hasNativeBridge());
    this.engine = this.native && (options.engine ?? engineProcessOn());
    this.onNativeUnavailable = options.onNativeUnavailable;
    this.onCrash = options.onCrash;
    this.shadowVerify = options.shadowVerify;
    if (this.createWorker) this.spawn();
  }

  private spawn(): void {
    this.worker = this.createWorker!();
    this.remote = Comlink.wrap<KernelApi>(this.worker);
  }

  /**
   * Replace the WASM worker (used by the store's `restartWorker`). The engine process is replaced with it, as it may be at the same computation; the store
   * gives both everything again. `craft-worker` is left alone.
   */
  restart(): void {
    this.worker?.terminate();
    this.generation += 1;
    this.engineParts.clear();
    this.engineRebuild = null;
    this.restoring = false;
    if (this.engine && this.nativeActive) interrupt(() => tauriInvoke()!('craft_worker_cancel'));
    if (this.createWorker) this.spawn();
  }

  terminate(): void {
    this.worker?.terminate();
  }

  /** Whether native routing is switched on and still healthy (bridge present, not switched off). */
  get nativeActive(): boolean {
    return this.native && this.nativeOff === null && tauriInvoke() !== null;
  }

  /** Why native routing was switched off at runtime, or `null` while it is still usable. */
  get nativeDisabledReason(): string | null {
    return this.nativeOff;
  }

  /** The WASM engine's answer for one call (direct responder if given, else the Comlink worker). */
  private callWasm(method: string, args: unknown[]): Promise<unknown> {
    if (this.wasm) return this.wasm(method, args);
    const wasm = this.remote as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
    return wasm[method]!(...args);
  }

  /** Whether `method` is routed to the native worker when the switch is on and the bridge is present. */
  routesNative(method: string): boolean {
    return this.nativeActive && (NATIVE_METHODS.has(method) || (this.engine && ENGINE_METHODS.has(method)));
  }

  /** Switch native routing off for the rest of the run; reported exactly once. */
  private switchOffNative(reason: string): void {
    if (this.nativeOff !== null) return;
    this.nativeOff = reason;
    this.onNativeUnavailable?.(reason);
  }

  private noteNativeFailure(e: unknown): void {
    const err = e instanceof Error ? e : new Error(String(e));
    this.switchOffNative(err.message || err.name);
    if (err.name === 'KernelCrash') this.onCrash?.(err);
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

  /** The native engine's answer for one call, with the raw blobs it returned. No routing and no fallback. */
  async callNative(method: string, args: unknown[]): Promise<RpcReply> {
    const invoke = tauriInvoke();
    if (!invoke) throw new Error('the native bridge is not present');
    const { args: metaArgs, blobs } = encodeNativeArgs(method, args);
    return nativeCall(invoke, this.nextId++, method, metaArgs, blobs);
  }

  /** The engine process's answer for one call of `KernelApi`. An `EngineRefusal` when it says no; any other error means that it cannot be relied on. */
  private async callEngine(method: string, args: unknown[]): Promise<unknown> {
    const blobs: BlobInput[] = [];
    const id = this.nextId++;
    // a callback cannot cross, and WASM's call of the same method reports the progress
    const frame = exchange(tauriInvoke()!, { id, method, args: packBlobs(args.map((a) => (typeof a === 'function' ? null : a)), blobs) }, blobs);
    const answer = await frame;
    try {
      const { result, decoded } = readAnswer(answer, id);
      // arrays of their own, as from the WASM worker, and not views that share the frame
      return unpackBlobs(result, decoded.blobs.map((b) => ({ ...b, view: b.view.slice() })));
    } catch (e) {
      const error = e as Error & { code?: string };
      throw answered.has(error) && error.name !== 'KernelCrash' && error.code !== 'unknownMethod' ? new EngineRefusal(error) : error;
    }
  }

  /** Has the engine do what WASM is asked too, for what it leaves there. */
  private async leaveInEngine(method: string, args: unknown[]): Promise<void> {
    const generation = this.generation;
    const key = String(args[0]);
    if (method === 'retainParts') {
      const keep = new Set(args[0] as string[]);
      for (const k of this.engineParts.keys()) if (!keep.has(k)) this.engineParts.delete(k);
    } else if (method === 'buildPart') this.engineParts.set(key, args);
    else this.engineRebuild = args;
    try {
      // the host has to see `retainParts` itself, to repeat it to a process that takes over
      await (method === 'retainParts' ? this.callEngine(method, args) : this.callEngine('forState', [method, ...args]));
    } catch (e) {
      if (generation !== this.generation) return;
      if (!(e instanceof EngineRefusal)) return this.noteNativeFailure(e);
      console.warn(`the native engine refused ${method}; WASM answers for it: ${e.message}`);
      if (method === 'buildPart' && this.engineParts.get(key) === args) this.engineParts.set(key, null);
      if (method === 'rebuild' && this.engineRebuild === args) this.engineRebuild = null;
    }
  }

  /** Gives a process that took over (memory past the high-water mark) what the last one had. */
  private async restoreEngine(): Promise<void> {
    if (this.restoring) return;
    this.restoring = true;
    const generation = this.generation;
    const again = [...this.engineParts.values()].flatMap((args) => (args ? [this.leaveInEngine('buildPart', args)] : []));
    if (this.engineRebuild) again.push(this.leaveInEngine('rebuild', this.engineRebuild));
    await Promise.all(again);
    if (generation === this.generation) this.restoring = false;
  }

  /** One of `ENGINE_METHODS`: the engine's answer, or WASM's when the engine does not have the part, refuses or fails. */
  private async callEngineFirst(method: string, args: unknown[]): Promise<unknown> {
    const generation = this.generation;
    const ofOpenPart = ENGINE_METHODS.get(method) === 'openPart';
    const parts = ofOpenPart ? [] : [...keysIn(args, this.engineParts)];
    const missing = ofOpenPart ? this.engineRebuild === null : parts.length === 0 || parts.some((k) => this.engineParts.get(k) === null);
    if (missing) return this.callWasm(method, args);
    try {
      const seq = ofOpenPart ? (this.engineRebuild![0] as { seq: number }).seq : null;
      const answer = await this.callEngine('onState', [parts, seq, method, ...args]);
      // as a call to a WASM worker that was replaced: it is never answered
      return generation === this.generation ? answer : new Promise(() => {});
    } catch (e) {
      if (generation !== this.generation) return new Promise(() => {});
      if (!(e instanceof EngineRefusal)) this.noteNativeFailure(e);
      else if (e.reason.code === 'stateLost') void this.restoreEngine();
      return this.callWasm(method, args);
    }
  }

  /** Has a file job ready by the time a file is chosen: starting one can take over 100 ms (ADR 1002). */
  prepareFileJob(): void {
    if (this.nativeActive) void tauriInvoke()!('craft_job_prepare').catch(() => undefined);
  }

  /**
   * Tries an IGES file in a native job of its own, which is ended after, whatever happened (F2.2, ADR 1003). `reads`: the native engine reads it;
   * WASM nearly always does too, but not always. `stalled`: it took longer than `limitMs`. `unsure`: refused, or not tried; WASM has the last word.
   * A file that ends the job says nothing about native routing, which stays on.
   */
  async tryIges(data: Uint8Array, limitMs: number): Promise<'reads' | 'stalled' | 'unsure'> {
    if (!this.nativeActive) return 'unsure';
    try {
      await this.inFileJob('probeIges', [blobRef(0)], data, limitMs);
      return 'reads';
    } catch (e) {
      return e instanceof TimeoutError ? 'stalled' : 'unsure';
    }
  }

  /**
   * The structure of an assembly STEP file read in a native job of its own (F2.8, M2), each part's shape written out as STEP: what `readStepAssembly`
   * of the WASM worker gives, without loading the file into WASM memory. `null` when the native engine cannot say (refused, crashed, not started, an
   * answer that is not a plan): WASM then reads the file and words any refusal. There is no time limit, as there is none for WASM.
   */
  async readStepAssembly(data: Uint8Array): Promise<StepAssemblyPlan | null> {
    if (!this.nativeActive) return null;
    try {
      const reply = await this.inFileJob('readStepAssembly', [blobRef(0), LEGACY_ENCODING[getLocale()], t('stepasm.unnamed', { n: '{n}' })], data, null);
      return stepAssemblyPlanOf(reply);
    } catch {
      return null;
    }
  }

  /**
   * One call in a native file job of its own (ADR 1002), which is ended after, whatever happened; a `TimeoutError` after `limitMs`. A file that ends the
   * job says nothing about native routing, which stays on.
   */
  private async inFileJob(method: string, args: unknown[], data: Uint8Array, limitMs: number | null): Promise<RpcReply> {
    const invoke = tauriInvoke()!;
    const end = (job: unknown) => void invoke('craft_job_cancel', { job }).catch(() => undefined);
    const starting = invoke('craft_job_spawn', { kind: 'readsFiles' });
    let job: unknown;
    try {
      job = await within(starting, JOB_START_MS);
    } catch (e) {
      starting.then(end, () => undefined); // one that starts after all
      throw e instanceof TimeoutError ? new Error('the file job did not start') : e;
    }
    try {
      const id = this.nextId++;
      const frame = encodeFrame({ id, method, args }, [blobOf(data)], 0);
      const answer = invoke('craft_job_call', frame, { headers: { 'craft-job': String(job) } }) as Promise<ArrayBuffer | Uint8Array>;
      const reply = await (limitMs === null ? answer : within(answer, limitMs));
      return readReply(reply instanceof Uint8Array ? reply : new Uint8Array(reply), id);
    } finally {
      end(job);
    }
  }

  /**
   * Route one method call: dual-written session methods go to both engines (WASM answer returned),
   * other native methods go to native, everything else to WASM. Any native failure switches native
   * routing off and falls back to WASM.
   */
  async call(method: string, args: unknown[]): Promise<unknown> {
    if (this.engine && this.nativeActive) {
      if (ENGINE_METHODS.has(method)) return this.callEngineFirst(method, args);
      // first, as WASM's call may take the arguments' memory with it
      if (ENGINE_STATE.has(method)) void this.leaveInEngine(method, args);
    }
    if (!this.routesNative(method)) return this.callWasm(method, args);
    const nativePromise = this.callNative(method, args).then((r) => r.result);

    if (DUAL_WRITE_METHODS.has(method)) {
      const wasmPromise = this.callWasm(method, args);
      const [wasmOutcome, nativeOutcome] = await Promise.allSettled([wasmPromise, nativePromise]);
      if (nativeOutcome.status === 'rejected') this.noteNativeFailure(nativeOutcome.reason);
      if (wasmOutcome.status === 'rejected') throw wasmOutcome.reason;
      if (this.shadowVerify && nativeOutcome.status === 'fulfilled') {
        this.shadowVerify(method, nativeOutcome.value, wasmOutcome.value);
      }
      return wasmOutcome.value;
    }

    // Native-only diagnostics (echoBlobs): there is nothing on WASM to fall back to, so report the failure.
    try {
      return await nativePromise;
    } catch (e) {
      this.noteNativeFailure(e);
      throw e;
    }
  }
}

/** Re-export the frame blob type so callers building a `MeshData` round-trip need one import. */
export type { BlobInput };
export { DType };
