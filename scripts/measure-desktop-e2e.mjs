/**
 * Real-shell end-to-end measurement (roadmap M1b item 6): WebView2 page -> Tauri v2 raw IPC ->
 * craft-host -> craft-worker -> back. Launches the built desktop shell with WebView2 remote
 * debugging, drives `craft_invoke` from the page with frames built by the page's own codec
 * (apps/web/src/worker/frame.ts), and reports median / P95 over N calls for:
 *   - `memoryProbe`: a small call (fixed IPC + host + worker overhead, no blobs)
 *   - `echoBlobs`: 100,000-triangle MeshData shape, 6 TypedArrays, ~4.8 MiB total
 *
 * This bypasses `EngineTransport` (native routing is off by default, decision Q1); it measures
 * the transport chain itself, which is what the M1 Go/No-Go `< 8 ms` target is about.
 *
 * Prerequisites: apps/web/dist built, apps/desktop/src-tauri built (debug or release), and
 * `craft-worker.exe` + OCCT DLLs staged next to desktop.exe (`node apps/desktop/scripts/stage-native.mjs --dev`).
 *
 *   node scripts/measure-desktop-e2e.mjs [--exe <desktop.exe>] [--n 200] [--warmup 10] [--port 9444] [--out out/e2e-desktop.json]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
function arg(name, fallback) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const exe = resolve(arg('exe', join(ROOT, 'apps', 'desktop', 'src-tauri', 'target', 'debug', 'desktop.exe')));
const N = Number(arg('n', '200'));
const WARMUP = Number(arg('warmup', '10'));
const PORT = Number(arg('port', '9444'));
const OUT = resolve(arg('out', join(ROOT, 'out', 'e2e-desktop.json')));

if (!existsSync(exe)) throw new Error(`desktop shell not built: ${exe}`);
if (!existsSync(join(dirname(exe), process.platform === 'win32' ? 'craft-worker.exe' : 'craft-worker'))) {
  throw new Error(`craft-worker is not staged next to ${exe}; run node apps/desktop/scripts/stage-native.mjs --dev`);
}

const frameModule = await import(pathToFileURL(join(ROOT, 'apps', 'web', 'src', 'worker', 'frame.ts')).href);
const { encodeFrame, blobRef, DType } = frameModule;

/** 100k triangles as 6 typed arrays, ~4.8 MiB total (the M1 Go/No-Go MeshData shape). */
function meshBlobs() {
  const f32 = (bytes) => new Uint8Array(new Float32Array(bytes / 4).buffer);
  const u32 = (bytes) => new Uint8Array(new Uint32Array(bytes / 4).buffer);
  return [
    { dtype: DType.F32, bytes: f32(1_200_000) }, // positions
    { dtype: DType.F32, bytes: f32(1_200_000) }, // normals
    { dtype: DType.U32, bytes: u32(1_200_000) }, // indices
    { dtype: DType.U32, bytes: u32(400_000) }, // faceRanges
    { dtype: DType.F32, bytes: f32(400_000) }, // edgePoints
    { dtype: DType.U32, bytes: u32(400_000) }, // edgeRanges
  ];
}

const smallFrame = encodeFrame({ id: 1, method: 'memoryProbe', args: [] }, [], 0);
const mesh = meshBlobs();
const largeFrame = encodeFrame(
  { id: 2, method: 'echoBlobs', args: mesh.map((_, i) => blobRef(i)) },
  mesh,
  0,
);
const meshBytes = mesh.reduce((sum, b) => sum + b.bytes.byteLength, 0);

const pageScript = `(async () => {
  const toBytes = (b64) => { const bin = atob(b64); const out = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i); return out; };
  const small = toBytes(${JSON.stringify(Buffer.from(smallFrame).toString('base64'))});
  const large = toBytes(${JSON.stringify(Buffer.from(largeFrame).toString('base64'))});
  const deadline = performance.now() + 15000;
  while (typeof window.__TAURI_INTERNALS__?.invoke !== 'function') {
    if (performance.now() > deadline) return { error: 'window.__TAURI_INTERNALS__.invoke not available' };
    await new Promise((r) => setTimeout(r, 50));
  }
  const invoke = window.__TAURI_INTERNALS__.invoke;
  const run = async (frame, n, warmup) => {
    const samples = [];
    let replyBytes = 0;
    let magic = '';
    for (let i = 0; i < n + warmup; i++) {
      const t0 = performance.now();
      const reply = await invoke('craft_invoke', frame);
      const dt = performance.now() - t0;
      const view = reply instanceof ArrayBuffer ? new Uint8Array(reply) : new Uint8Array(reply.buffer, reply.byteOffset, reply.byteLength);
      replyBytes = view.byteLength;
      magic = String.fromCharCode(view[0], view[1], view[2], view[3]);
      if (i >= warmup) samples.push(dt);
    }
    return { samples, replyBytes, magic };
  };
  try {
    const smallResult = await run(small, ${N}, ${WARMUP});
    const largeResult = await run(large, ${N}, ${WARMUP});
    return { small: smallResult, large: largeResult };
  } catch (e) {
    return { error: String(e && e.message ? e.message : e) };
  }
})()`;

function percentile(sorted, p) {
  const rank = Math.round((p / 100) * (sorted.length - 1));
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))];
}
function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    n: sorted.length,
    min: +sorted[0].toFixed(2),
    median: +percentile(sorted, 50).toFixed(2),
    p95: +percentile(sorted, 95).toFixed(2),
    max: +sorted[sorted.length - 1].toFixed(2),
  };
}

const env = {
  ...process.env,
  WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
  WEBVIEW2_USER_DATA_FOLDER: join(ROOT, 'out', 'e2e-webview2-profile'),
};
const child = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
let childLog = '';
child.stdout.on('data', (d) => (childLog += d));
child.stderr.on('data', (d) => (childLog += d));

async function sleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}
async function findPageTarget(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  let last = 'no target';
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json`);
      const targets = await res.json();
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && !String(t.url).startsWith('devtools://'));
      if (page && String(page.url).startsWith('http')) return page;
      if (page) last = `page target present but url is "${page.url}" (WebView2 never navigated: the webview has no renderer process)`;
    } catch {
      // WebView2 not up yet
    }
    if (child.exitCode !== null) throw new Error(`desktop shell exited early with code ${child.exitCode}: ${childLog.slice(-500)}`);
    await sleep(200);
  }
  throw new Error(
    `no loaded WebView2 page on port ${PORT} within ${timeoutMs} ms (${last}). ` +
      'If the target stays blank the desktop shell hangs inside WebView2/wry before Tauri setup runs; see DEV_LOG.md M1b note.',
  );
}

/** Resolves once the document is the http page and has finished loading; polls with its own CDP ids (from 1000). */
async function waitForLoadedPage(ws, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (let id = 1000; Date.now() < deadline; id++) {
    const loaded = await new Promise((res) => {
      const done = (value) => {
        clearTimeout(timer);
        ws.removeEventListener('message', onMessage);
        res(value);
      };
      const onMessage = (event) => {
        const msg = JSON.parse(event.data);
        if (msg.id === id) done(msg.result?.result?.value === true); // an error reply (context replaced) counts as not loaded yet
      };
      const timer = setTimeout(() => done(false), 2000);
      ws.addEventListener('message', onMessage);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: "location.protocol.startsWith('http') && document.readyState === 'complete'", returnByValue: true } }));
    });
    if (loaded) return;
    await sleep(100);
  }
  throw new Error(`the page did not finish loading within ${timeoutMs} ms`);
}

let exitCode = 0;
try {
  const target = await findPageTarget(30000);
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket failed')), { once: true });
  });
  // The target reports the page URL while the webview still holds its initial blank document. A script started there dies with
  // "Execution context was destroyed" (or invokes with a null Origin), so wait until the page itself has loaded.
  await waitForLoadedPage(ws, 30000);
  const result = await new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error('CDP Runtime.evaluate did not settle within 180 s')), 180_000);
    ws.addEventListener('message', (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id !== 1) return;
      clearTimeout(timer);
      if (msg.error) return rej(new Error(`CDP error: ${JSON.stringify(msg.error)}`));
      const r = msg.result?.result;
      if (msg.result?.exceptionDetails) return rej(new Error(`page exception: ${JSON.stringify(msg.result.exceptionDetails.exception ?? msg.result.exceptionDetails)}`));
      if (r?.subtype === 'error' || r?.value?.error) return rej(new Error(String(r?.value?.error ?? r?.description)));
      res(r.value);
    });
    ws.send(JSON.stringify({
      id: 1,
      method: 'Runtime.evaluate',
      params: { expression: pageScript, awaitPromise: true, returnByValue: true, timeout: 120000 },
    }));
  });
  ws.close();

  if (result.error) throw new Error(result.error);
  if (result.small.magic !== '3DCF' || result.large.magic !== '3DCF') {
    throw new Error(`reply frames are not CraftFrame (magic small=${result.small.magic} large=${result.large.magic})`);
  }
  const report = {
    at: new Date().toISOString(),
    shell: exe,
    webview2: target.url,
    smallCall: { method: 'memoryProbe', ...summarize(result.small.samples), replyBytes: result.small.replyBytes },
    largeCall: {
      method: 'echoBlobs',
      payloadBytes: meshBytes,
      payloadMiB: +(meshBytes / 1048576).toFixed(2),
      ...summarize(result.large.samples),
      replyBytes: result.large.replyBytes,
    },
    note: 'ms per craft_invoke round trip measured in the page with performance.now(); native routing is off by default (Q1), this drives craft_invoke directly.',
  };
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} catch (e) {
  exitCode = 1;
  console.error(`measure-desktop-e2e failed: ${e.message}`);
} finally {
  try {
    child.kill();
  } catch {
    // already gone
  }
}
process.exit(exitCode);
