/**
 * The engine process (ADR 1006, roadmap M3): the page's own kernel.worker.ts in Node, with OCCT from the native binding, answering CraftFrames on standard
 * input and output as craft-worker does (`[u32 LE length][frame]`, craft-host's pipe_shm.rs). One call at a time; end of input ends it.
 * Bundled and staged by build.mjs; craft-host starts it in the AppContainer (ADR 1002).
 */
import { readSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isTrap, Kernel } from '@3db/kernel';
import { decodeFrame, encodeFrame, FLAG_ERROR, FLAG_PROGRESS, FLAG_RESPONSE, MAX_FRAME_BYTES, packBlobs, unpackBlobs, type BlobInput } from '../../apps/web/src/worker/frame';
import { loadNativeOc } from '../binding/native-oc';
import { exposedApi } from './comlink';

type Native = { silenceStdout(): void; privateBytes(): number; printProbe(): void; crashProbe(): void };

// OCCT's DLLs, when they are not beside the binding: the desktop app has them once, for craft-worker too
if (process.argv[2]) process.env.PATH = `${process.argv[2]};${process.env.PATH}`;
const { oc } = loadNativeOc({ dir: dirname(fileURLToPath(import.meta.url)), ...(process.env.CRAFT_JOB_FOLDER ? { temp: process.env.CRAFT_JOB_FOLDER } : {}) });
const native = oc as unknown as Native;
// from here on only `send` writes to the host's pipe
native.silenceStdout();
for (const name of ['log', 'info', 'debug'] as const) console[name] = (...args: unknown[]) => console.error(...args);
// its constructor is private: nothing else is to make one from an instance of its own
Kernel.load = async () => new (Kernel as unknown as new (instance: unknown) => Kernel)(oc);
await import('../../apps/web/src/worker/kernel.worker');
const api = exposedApi();

/** Fills `into` from standard input; false at its end before the first byte. */
function read(into: Uint8Array): boolean {
  for (let at = 0; at < into.byteLength; ) {
    let n: number;
    try {
      n = readSync(0, into, at, into.byteLength - at, null);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EOF') throw e; // how Windows says that a pipe was closed
      n = 0;
    }
    if (n === 0) {
      if (at === 0) return false;
      throw new Error('standard input ended inside a frame');
    }
    at += n;
  }
  return true;
}
function write(bytes: Uint8Array): void {
  for (let at = 0; at < bytes.byteLength; ) at += writeSync(1, bytes, at);
}
function send(metadata: unknown, blobs: BlobInput[], flags: number): void {
  const frame = encodeFrame(metadata, blobs, flags);
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, frame.byteLength, true);
  write(length);
  write(frame);
}

/** What the host replays into a fresh engine (supervisor.rs `SessionState`), as this process has it. */
const session = { locale: null as string | null, blobs: new Set<string>(), parts: null as string[] | null };
/** What it does not: the parts built here, and the `seq` of the open part's last rebuild. A process that took over from another has none. */
const built = new Set<string>();
let rebuilt: number | null = null;
const strings = (args: unknown[]): string[] => {
  const flat = args.flat();
  if (flat.some((s) => typeof s !== 'string')) throw new TypeError('expected texts');
  return flat as string[];
};
/** Imported data outlives its request: a copy, so that it does not keep the whole frame. */
const file = (key: unknown, data: unknown): [string, Uint8Array] => {
  if (typeof key !== 'string' || !(data instanceof Uint8Array)) throw new TypeError('expected a key and its bytes');
  return [key, data.slice()];
};

/** The calls whose arguments are not those of KernelApi, and the diagnostics of craft-host's tests (`rpc.rs`, `method`). */
const own: Record<string, (args: unknown[]) => unknown> = {
  async setLocale([locale]) {
    if (locale !== 'zh-TW' && locale !== 'en') throw new TypeError("locale must be 'zh-TW' or 'en'");
    await api.setLocale!(locale);
    session.locale = locale;
    return true;
  },
  // [key, bytes, key, bytes, ...]
  async setBlobs(args) {
    if (args.length % 2) throw new TypeError('setBlobs: a key without its bytes');
    const files = new Map<string, Uint8Array>();
    for (let i = 0; i < args.length; i += 2) files.set(...file(args[i], args[i + 1]));
    await api.setBlobs!(files);
    session.blobs = new Set(files.keys());
    return files.size;
  },
  async addBlob([key, data]) {
    const [sha, bytes] = file(key, data);
    await api.addBlob!(sha, bytes);
    session.blobs.add(sha);
    return true;
  },
  async retainParts(args) {
    const keys = strings(args);
    await api.retainParts!(keys);
    session.parts = keys;
    for (const key of built) if (!keys.includes(key)) built.delete(key);
    return true;
  },
  async buildPart(args) {
    const answer = await api.buildPart!(...args);
    built.add(String(args[0]));
    return answer;
  },
  async rebuild([request]) {
    rebuilt = null;
    const answer = await api.rebuild!(request);
    rebuilt = (request as { seq: number }).seq;
    return answer;
  },
  // a call made for what it leaves here; the page has the answer from WASM
  async forState([name, ...args]) {
    await find(String(name))!(args);
    return true;
  },
  // [parts, seq | null, method, ...args]: only when this process still has those parts and that rebuild. Without the check, drawingViews would answer
  // that the part has no body.
  onState([parts, seq, name, ...args]) {
    if (!strings(parts as unknown[]).every((key) => built.has(key)) || (seq !== null && seq !== rebuilt)) {
      throw Object.assign(new Error('the engine does not have this part any more'), { code: 'stateLost' });
    }
    return find(String(name))!(args);
  },
  echoBlobs: (args) => args,
  memoryProbe: () => ({ privateBytes: native.privateBytes() }),
  sessionProbe: () => ({ locale: session.locale, blobs: [...session.blobs].sort(), retainedParts: session.parts }),
  stdoutProbe() {
    native.printProbe();
    console.log('printed by JavaScript');
    return true;
  },
  spinProbe([ms]) {
    const until = performance.now() + Number(ms);
    while (performance.now() < until);
    return true;
  },
  crashProbe: () => native.crashProbe(),
  // a module whose start function is `unreachable`: a WASM trap, as when the sketch solver breaks
  trapProbe: () => new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 8, 1, 0, 10, 5, 1, 3, 0, 0, 11]))),
};

function find(method: string): ((args: unknown[]) => unknown) | null {
  return Object.hasOwn(own, method) ? own[method]! : Object.hasOwn(api, method) ? (args) => api[method]!(...args) : null;
}

async function answer(id: number, method: string, args: unknown[]): Promise<void> {
  const blobs: BlobInput[] = [];
  let reply: { result: unknown } | { error: unknown };
  try {
    const call = find(method);
    if (!call) throw Object.assign(new Error(`the engine has no method ${method}`), { code: 'unknownMethod' });
    // a function cannot cross: the stages of a part being built go out as progress
    if (method === 'buildPart') args[2] = (label: string) => send({ id, value: 0, label }, [], FLAG_PROGRESS);
    const result = await call(args);
    reply = { result: packBlobs(result === undefined ? null : result, blobs) };
  } catch (e) {
    const error = e instanceof Error ? e : new Error(String(e));
    const code = (error as { code?: unknown }).code;
    blobs.length = 0;
    reply = { error: { name: isTrap(e) ? 'KernelCrash' : error.name, message: error.message, code: typeof code === 'string' ? code : null, params: null } };
  }
  const bad = 'error' in reply;
  const flags = FLAG_RESPONSE | (bad ? FLAG_ERROR : 0);
  send({ id, result: bad ? null : (reply as { result: unknown }).result, error: bad ? (reply as { error: unknown }).error : null, private_bytes: native.privateBytes() }, blobs, flags);
}

const length = new Uint8Array(4);
while (read(length)) {
  const size = new DataView(length.buffer).getUint32(0, true);
  if (size === 0) break;
  if (size > MAX_FRAME_BYTES) throw new Error(`bad frame length ${size}`);
  const bytes = new Uint8Array(size);
  if (!read(bytes)) throw new Error('standard input ended inside a frame');
  const frame = decodeFrame(bytes);
  const request = frame.metadata as { id: number; method: string; args: unknown[] };
  await answer(request.id, request.method, unpackBlobs(request.args, frame.blobs) as unknown[]);
}
process.exit(0);
