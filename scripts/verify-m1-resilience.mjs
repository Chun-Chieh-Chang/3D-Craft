/**
 * The two M1 Go items that still lacked the real desktop shell (roadmap §4 M1, "Go / No-Go"): the high-water hot-swap driven by a real B-spline
 * boolean, and the resilience to a crash, a cancelled job and a killed shell. The page's own `EngineTransport` (native routing on for this
 * script) makes every call; the OS figures are read from outside.
 *
 * 1. High water: `booleanProbe` (a 4-start, 6-turn thread fused onto a cylinder, the M0 benchmark 1 shape) again and again on the resident
 *    worker until the host swaps it (`DEFAULT_HEAP_GROWTH_LIMIT`, 512 MiB over the worker's own base). Every reply is checked whole (valid, one
 *    solid, the same volume, no shape left); then the worker that took over is within 16 MiB of the base, and the old process is gone within
 *    1 s of the reply that crossed the mark.
 * 2. Crash: `crashProbe` reaches the page as `KernelCrash`, and the next call is answered by a new process.
 * 3. Cancelled job: a compute job spinning for 20 s is cancelled; the page gets `JobStopped` with `cancelled`, the resident worker answers
 *    meanwhile, and no job process is left.
 * 4. Killed shell: with the resident worker, its standby and a running job, the shell is ended with TerminateProcess; every one of those
 *    `craft-worker.exe` is gone (the Job Object closes with the host).
 *
 * Needs this project's dev server on the shell's devUrl, and a `desktop.exe` with craft-worker and the OCCT DLLs beside it. A window opens and
 * closes. Build one that loads a port of its own (5391 may be another project's), e.g.
 *   TAURI_CONFIG='{"build":{"devUrl":"http://127.0.0.1:5591"},"bundle":{"externalBin":[],"resources":[]}}' CARGO_TARGET_DIR=out/m1-go/target \
 *     cargo build --release --manifest-path apps/desktop/src-tauri/Cargo.toml
 *
 *   node scripts/verify-m1-resilience.mjs [--exe <desktop.exe>] [--port 9545] [--max 200] [--out out/m1-resilience.json]
 */
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const exe = resolve(arg('exe', join(ROOT, 'out/m1-go/target/release/desktop.exe')));
const PORT = Number(arg('port', '9545'));
const MAX = Number(arg('max', '200'));
const OUT = resolve(arg('out', join(ROOT, 'out/m1-resilience.json')));
const MIB = 1024 * 1024;
const LIMIT = 512 * MIB; // craft-host DEFAULT_HEAP_GROWTH_LIMIT
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs in the page. */
async function installProbe() {
  const { EngineTransport } = await import('/src/worker/transport.ts');
  const { decodeFrame, encodeFrame } = await import('/src/worker/frame.ts');
  const transport = new EngineTransport({ wasm: async () => undefined, native: true });
  const invoke = (...a) => window.__TAURI_INTERNALS__.invoke(...a);
  const field = (v, k) => (v instanceof Map ? v.get(k) : v?.[k]);
  const spinInJob = async (ms) => {
    const job = await invoke('craft_job_spawn', { kind: 'compute' });
    const frame = encodeFrame({ id: 7, method: 'spinProbe', args: [ms] }, [], 0);
    const reply = invoke('craft_job_call', frame, { headers: { 'craft-job': String(job) } }).then(
      (bytes) => {
        const { metadata } = decodeFrame(new Uint8Array(bytes));
        const e = field(metadata, 'error');
        return e ? { name: field(e, 'name'), code: field(e, 'code') ?? null } : { result: field(metadata, 'result') };
      },
      (e) => ({ invokeError: String(e) }),
    );
    return { job, reply };
  };
  globalThis.m1 = {
    call: (method, ...a) => transport.callNative(method, a).then((r) => r.result),
    timed: async (method, ...a) => {
      const t = performance.now();
      const r = await transport.callNative(method, a);
      return { ms: performance.now() - t, result: r.result };
    },
    fails: (method, ...a) => transport.callNative(method, a).then(() => 'succeeded', (e) => `${e.name}:${e.code ?? ''}`),
    /** A compute job spinning for `spinMs`, cancelled after `afterMs`; the resident worker is asked meanwhile. */
    cancelJob: async (spinMs, afterMs) => {
      const t0 = performance.now();
      const { job, reply } = await spinInJob(spinMs);
      await new Promise((r) => setTimeout(r, afterMs));
      const t1 = performance.now();
      await transport.callNative('memoryProbe', []);
      const residentMs = performance.now() - t1;
      const t2 = performance.now();
      await invoke('craft_job_cancel', { job });
      const answer = await reply;
      return { job, answer, cancelToAnswerMs: performance.now() - t2, totalMs: performance.now() - t0, residentMs };
    },
    /** Starts a job spinning and leaves it running. */
    startSpin: async (ms) => {
      const { job, reply } = await spinInJob(ms);
      globalThis.m1.spinning = reply;
      return job;
    },
  };
  return true;
}

const child = spawn(exe, [], {
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
    WEBVIEW2_USER_DATA_FOLDER: join(ROOT, 'out', 'm1-go', 'webview2-profile'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));

let ws;
let nextId = 1;
async function connect() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`desktop shell exited with ${child.exitCode}: ${log.slice(-500)}`);
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = targets.find((t) => t.type === 'page' && t.url.startsWith('http'));
      if (page) {
        const socket = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((res, rej) => { socket.onopen = res; socket.onerror = () => rej(new Error('CDP connection failed')); });
        return { socket, url: page.url };
      }
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error(`no page on port ${PORT}`);
}
function send(method, params = {}) {
  const id = nextId++;
  return new Promise((res, rej) => {
    const timer = setTimeout(() => done(() => rej(new Error(`${method} did not answer in 180 s`))), 180_000);
    const done = (settle) => { clearTimeout(timer); ws.removeEventListener('message', onMessage); settle(); };
    const onMessage = (event) => {
      const m = JSON.parse(event.data);
      if (m.id === id) done(() => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
    };
    ws.addEventListener('message', onMessage);
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(`${expression.slice(0, 60)}: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text}`);
  return r.result.value;
}
async function ready() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const loaded = await evaluate("location.protocol.startsWith('http') && document.readyState === 'complete'").catch(() => false);
    if (loaded) {
      try {
        return await evaluate(`(${installProbe})()`);
      } catch (e) {
        if (!/context was destroyed/i.test(e.message)) throw e;
      }
    }
    await sleep(100);
  }
  throw new Error('the page did not finish loading');
}

/** The shell's `craft-worker.exe` children: pid and private bytes (a PowerShell call, ~0.5 s). */
function workers() {
  const ps = `Get-CimInstance Win32_Process -Filter "ParentProcessId=${child.pid} and Name='craft-worker.exe'" | ForEach-Object { $p = Get-Process -Id $_.ProcessId -ErrorAction SilentlyContinue; if ($p) { [pscustomobject]@{ pid = $p.Id; private = $p.PrivateMemorySize64 } } } | ConvertTo-Json`;
  const out = execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }).trim();
  if (!out) return [];
  const list = JSON.parse(out);
  return Array.isArray(list) ? list : [list];
}
/** Whether a process is there (no PowerShell: fast enough to time an exit). */
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
/** Watches pids every 5 ms; `goneAt` gets the time each disappears. */
function watch(pids) {
  const goneAt = new Map();
  const timer = setInterval(() => {
    for (const pid of pids) if (!goneAt.has(pid) && !alive(pid)) goneAt.set(pid, performance.now());
  }, 5);
  return { goneAt, stop: () => clearInterval(timer) };
}

const report = { exe, startedAt: new Date().toISOString(), checks: [] };
let failed = false;
function check(name, pass, data) {
  report.checks.push({ name, pass, ...data });
  if (!pass) failed = true;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
}

try {
  const page = await connect();
  ws = page.socket;
  report.pageUrl = page.url;
  await ready();
  const title = await evaluate('document.title');
  if (!/3D-Craft/.test(title)) throw new Error(`the shell loaded another page: ${title} (${page.url})`);
  await evaluate("m1.call('memoryProbe')"); // starts the workers
  await sleep(2000); // the standby warms up

  // ---- 1. high water, driven by a real B-spline boolean
  {
    const start = await evaluate("m1.call('memoryProbe')");
    const base = start.baseBytes;
    if (!(base > 0 && start.privateBytes > 0)) throw new Error(`no memory figure: ${JSON.stringify(start)}`);
    const before = workers();
    const w = watch(before.map((p) => p.pid));
    const calls = [];
    let volume = null;
    let whole = true;
    let lastPrivate = start.privateBytes;
    for (let i = 0; i < MAX && w.goneAt.size === 0; i++) {
      const r = await evaluate("m1.timed('booleanProbe')");
      const at = performance.now();
      const ok = r.result.valid === true && r.result.solids === 1 && r.result.volume > 0 && r.result.liveShapesAfterDrop === 0 && (volume === null || r.result.volume === volume);
      volume ??= r.result.volume;
      whole &&= ok;
      const mem = i % 5 === 4 ? await evaluate("m1.call('memoryProbe')") : null;
      if (mem) lastPrivate = mem.privateBytes;
      calls.push({ i, at, ms: +r.ms.toFixed(1), ok, grownMiB: mem ? +((mem.privateBytes - mem.baseBytes) / MIB).toFixed(1) : undefined });
      if (i % 10 === 9) console.log(`booleanProbe ${i + 1}: ${calls.at(-1).ms} ms, worker +${((lastPrivate - base) / MIB).toFixed(0)} MiB`);
    }
    await sleep(1500); // an exit after the last call still counts against it below
    w.stop();
    const gone = [...w.goneAt.entries()];
    const old = gone[0];
    const trigger = old ? calls.filter((c) => c.at <= old[1]).at(-1) : null;
    const exitMs = old && trigger ? +(old[1] - trigger.at).toFixed(1) : null;
    const after = await evaluate("m1.call('memoryProbe')");
    await sleep(2000);
    const restored = workers();
    const data = {
      calls: calls.length, msMedian: calls.map((c) => c.ms).sort((a, b) => a - b)[calls.length >> 1], everyReplyWhole: whole, volume,
      baseMiB: +(base / MIB).toFixed(1), lastGrownMiB: +((lastPrivate - base) / MIB).toFixed(1), limitMiB: LIMIT / MIB,
      workersBefore: before.map((p) => p.pid), gone: gone.map(([pid]) => pid), triggerCall: trigger?.i ?? null, oldExitAfterReplyMs: exitMs,
      successorPrivateMiB: +(after.privateBytes / MIB).toFixed(1), successorOverBaseMiB: +((after.privateBytes - base) / MIB).toFixed(1),
      workersAfter: restored.map((p) => p.pid),
    };
    report.highWater = { ...data, trace: calls };
    check('high water: a swap happened under real booleans', gone.length === 1, data);
    check('high water: every reply came back whole', whole, { calls: calls.length, volume });
    check('high water: the successor is within 16 MiB of the base', after.privateBytes < base + 16 * MIB, { successorOverBaseMiB: data.successorOverBaseMiB });
    check('high water: the old process ended within 1 s of the reply', exitMs !== null && exitMs < 1000, { oldExitAfterReplyMs: exitMs, triggerCall: data.triggerCall });
    check('high water: a new standby is there again', restored.length === before.length, { before: before.length, after: restored.length });
  }

  // ---- 1b. the same swap, driven past the mark by `retainProbe` (pages kept committed in the worker): the booleans above may level off
  // under the 512 MiB mark, so this measures the swap itself in the shell whatever they did.
  {
    await sleep(1500);
    const start = await evaluate("m1.call('memoryProbe')");
    const base = start.baseBytes;
    const before = workers();
    const w = watch(before.map((p) => p.pid));
    const bytes = Math.ceil((LIMIT - (start.privateBytes - base)) / MIB + 64) * MIB;
    const r = await evaluate(`m1.timed('retainProbe', ${bytes})`);
    const at = performance.now();
    for (let t = 0; t < 3000 && w.goneAt.size === 0; t += 20) await sleep(20);
    w.stop();
    const gone = [...w.goneAt.entries()];
    const exitMs = gone.length ? +(gone[0][1] - at).toFixed(1) : null;
    const after = await evaluate("m1.call('memoryProbe')");
    await sleep(2000);
    const restored = workers();
    const data = {
      retainedMiB: bytes / MIB, replyMs: +r.ms.toFixed(1), reply: r.result, baseMiB: +(base / MIB).toFixed(1), workersBefore: before.map((p) => p.pid),
      gone: gone.map(([pid]) => pid), oldExitAfterReplyMs: exitMs, successorOverBaseMiB: +((after.privateBytes - base) / MIB).toFixed(1),
      workersAfter: restored.map((p) => p.pid),
    };
    report.highWaterRetain = data;
    check('high water (retainProbe): the reply came back and a swap happened', r.result != null && gone.length === 1, data);
    check('high water (retainProbe): the successor is within 16 MiB of the base', after.privateBytes < base + 16 * MIB, { successorOverBaseMiB: data.successorOverBaseMiB });
    check('high water (retainProbe): the old process ended within 1 s of the reply', exitMs !== null && exitMs < 1000, { oldExitAfterReplyMs: exitMs });
    check('high water (retainProbe): a new standby is there again', restored.length === before.length, { before: before.length, after: restored.length });
  }

  // ---- 2. crash
  {
    await sleep(1500);
    const before = workers().map((p) => p.pid);
    const crashed = await evaluate("m1.fails('crashProbe')");
    const next = await evaluate("m1.timed('memoryProbe')").catch((e) => ({ error: e.message }));
    await sleep(1500);
    const after = workers().map((p) => p.pid);
    const data = { crashed, nextCall: next.error ?? `${next.ms.toFixed(1)} ms`, before, after };
    check('crash: the page gets KernelCrash', crashed === 'KernelCrash:', data);
    check('crash: the next call is answered by a new process', !next.error && before.some((p) => !after.includes(p)) && after.length === before.length, data);
  }

  // ---- 3. cancelled job
  {
    await sleep(1000);
    const before = workers().map((p) => p.pid).sort();
    const r = await evaluate('m1.cancelJob(20000, 1000)');
    await sleep(1500);
    const after = workers().map((p) => p.pid).sort();
    const data = { ...r, before, after };
    check('cancelled job: the page gets JobStopped with cancelled', r.answer?.name === 'JobStopped' && r.answer?.code === 'cancelled', data);
    check('cancelled job: the resident worker answered meanwhile (< 1 s)', r.residentMs < 1000, { residentMs: r.residentMs });
    check('cancelled job: it stopped well before its 20 s and left no process', r.totalMs < 5000 && JSON.stringify(after) === JSON.stringify(before), { totalMs: r.totalMs, before, after });
  }

  // ---- 4. killed shell
  {
    await evaluate('m1.startSpin(60000)');
    await sleep(1000);
    const pids = workers().map((p) => p.pid);
    const w = watch(pids);
    const t0 = performance.now();
    process.kill(child.pid, 'SIGKILL'); // TerminateProcess on Windows
    for (let t = 0; t < 5000 && w.goneAt.size < pids.length; t += 20) await sleep(20);
    w.stop();
    const left = pids.filter((p) => alive(p));
    const data = { workers: pids, left, lastGoneMs: w.goneAt.size ? +(Math.max(...w.goneAt.values()) - t0).toFixed(1) : null };
    check('killed shell: no craft-worker.exe is left', pids.length >= 3 && left.length === 0, data);
  }
} catch (e) {
  failed = true;
  report.error = e.message;
  console.error(`verify-m1-resilience failed: ${e.message}`);
} finally {
  report.shellLog = log.slice(-3000);
  ws?.close();
  if (child.exitCode === null && alive(child.pid)) child.kill();
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
process.exit(failed ? 1 : 0);
