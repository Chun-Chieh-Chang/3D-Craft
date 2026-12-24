/**
 * One request frame to the native worker, one reply frame back (ADR 1000).
 *
 * A large frame goes through two WebView2 shared buffers that the page and `craft-worker` both map, and only its length is sent; WebView2's
 * custom protocol takes over 100 ms for 4.8 MB. Small frames, frames larger than the buffers and shells without them use `craft_invoke`.
 *
 * Exchanges run one at a time, in the order they were made: there is one pair of buffers, the worker answers one call at a time anyway, and a
 * small `addBlob` must not overtake the large `setBlobs` before it.
 */

import { encodeFrame, type BlobInput } from './frame';

/** The minimal Tauri raw binary invoke surface we depend on (present as `globalThis.__TAURI_INTERNALS__`). */
export type TauriInvoke = (cmd: string, args?: unknown, options?: { headers: Record<string, string> }) => Promise<unknown>;

/** Below this many blob bytes the custom protocol is as fast. */
export const SHARED_MIN_BYTES = 64 * 1024;
/** How long the shell may take to hand over the buffers before the page stops waiting for them. */
const OPEN_TIMEOUT_MS = 5000;

interface SharedPair {
  epoch: number;
  request: Uint8Array;
  reply: Uint8Array;
  /** Whether a call has gone through it. */
  used: boolean;
}

interface SharedBufferEvent {
  additionalData?: { craftShared?: number; role?: string };
  getBuffer(): ArrayBuffer;
}
interface WebViewBridge {
  addEventListener(type: 'sharedbufferreceived', listener: (e: SharedBufferEvent) => void): void;
  removeEventListener(type: 'sharedbufferreceived', listener: (e: SharedBufferEvent) => void): void;
  releaseBuffer(buffer: ArrayBufferLike): void;
}

function webview(): WebViewBridge | null {
  const w = (globalThis as unknown as { chrome?: { webview?: Partial<WebViewBridge> } }).chrome?.webview;
  return typeof w?.releaseBuffer === 'function' ? (w as WebViewBridge) : null;
}

/** The page's buffers: `undefined` until first needed, `null` when this shell cannot provide them. */
let pair: SharedPair | null | undefined;
let last: Promise<unknown> = Promise.resolve();
let waiting = 0;

/** Ask the shell for a pair of buffers; `null` when it has none to give. */
async function open(invoke: TauriInvoke): Promise<SharedPair | null> {
  const bridge = webview();
  if (!bridge) return null;
  const received: { epoch: number; role: string; bytes: Uint8Array }[] = [];
  let arrived = () => {};
  const listener = (e: SharedBufferEvent) => {
    const { craftShared: epoch, role } = e.additionalData ?? {};
    if (typeof epoch !== 'number' || typeof role !== 'string') return;
    received.push({ epoch, role, bytes: new Uint8Array(e.getBuffer()) });
    arrived();
  };
  bridge.addEventListener('sharedbufferreceived', listener);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let opened: SharedPair | null = null;
  try {
    const { epoch } = (await invoke('craft_shared_open')) as { epoch: number };
    const find = (role: string) => received.find((r) => r.epoch === epoch && r.role === role)?.bytes;
    // the buffers may arrive before or after the answer
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('the shared buffers did not arrive')), OPEN_TIMEOUT_MS);
      arrived = () => {
        if (find('request') && find('reply')) resolve();
      };
      arrived();
    });
    opened = { epoch, request: find('request')!, reply: find('reply')!, used: false };
  } catch (e) {
    console.warn('native shared buffers are not available; using the ordinary path:', e);
  } finally {
    clearTimeout(timer);
    bridge.removeEventListener('sharedbufferreceived', listener);
    for (const { bytes } of received) {
      if (bytes !== opened?.request && bytes !== opened?.reply) bridge.releaseBuffer(bytes.buffer);
    }
  }
  return opened;
}

/** Stop using a pair the shell refused. One that never worked is not asked for again. */
function discard(refused: SharedPair): void {
  webview()?.releaseBuffer(refused.request.buffer);
  webview()?.releaseBuffer(refused.reply.buffer);
  pair = refused.used ? undefined : null;
}

/** Runs `task` at once, beside an exchange that may never end by itself, and holds back the exchanges made from now on until both are done. */
export function interrupt(task: () => Promise<unknown>): void {
  last = Promise.allSettled([last, task()]);
}

/** Send `request` with its blobs and return the reply frame, in memory of its own. */
export function exchange(invoke: TauriInvoke, request: unknown, blobs: BlobInput[]): Promise<Uint8Array> {
  const large = blobs.reduce((sum, b) => sum + b.bytes.byteLength, 0) >= SHARED_MIN_BYTES;
  // The arguments are encoded now, as the caller may change them afterwards: into the shared buffer when it is free, else aside.
  const free = large && waiting === 0 ? pair : null;
  let frame = encodeFrame(request, blobs, 0, free?.request);
  const inPlace = free != null && frame.buffer === free.request.buffer;

  const run = async (): Promise<Uint8Array> => {
    if (large) {
      if (pair === undefined) pair = await open(invoke);
      const shared = pair;
      if (shared && frame.byteLength <= shared.request.byteLength) {
        if (!inPlace) shared.request.set(frame);
        try {
          const answer = await invoke('craft_invoke_shared', { epoch: shared.epoch, len: frame.byteLength });
          shared.used = true;
          return typeof answer === 'number' ? shared.reply.slice(0, answer) : new Uint8Array(answer as ArrayBuffer);
        } catch (e) {
          // A rejection means it was not executed, so sending it again is safe.
          console.warn('native shared call refused; using the ordinary path:', e);
          if (inPlace) frame = frame.slice();
          discard(shared);
        }
      }
    }
    const answer = (await invoke('craft_invoke', frame)) as ArrayBuffer | Uint8Array;
    return answer instanceof Uint8Array ? answer : new Uint8Array(answer);
  };

  waiting += 1;
  const result = last.then(run).finally(() => {
    waiting -= 1;
  });
  last = result.catch(() => undefined);
  return result;
}
