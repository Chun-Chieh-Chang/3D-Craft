/**
 * A large assembly STEP read natively in the real desktop shell (roadmap M2 Go/No-Go "> 100 MB", ADR 1004): the page's own
 * `EngineTransport.readStepAssembly` (WebView2 -> Tauri -> craft-host -> a file job), twice to the end and twice cancelled part way, with
 * the PrivateUsage of every process under the shell read before and after each (Win32_Process.PrivatePageCount).
 *
 * The page must be the dev server's (the store is on `window.__store` only in a dev build), so this drives a debug `desktop.exe` built with
 * `TAURI_CONFIG='{"build":{"devUrl":"http://127.0.0.1:<port>"}}'`, the worker staged next to it (`node apps/desktop/scripts/stage-native.mjs --dev`),
 * and `vite --port <port>` running in apps/web. The file is served to the page from a local server of its own.
 *
 *   node scripts/measure-desktop-step-assembly.mjs --file out/big-step/big.step [--exe <desktop.exe>] [--port 9544] [--serve 5482]
 *     [--runs 2] [--cancels 2] [--cancel-after 8000] [--settle 5000] [--out out/desktop-step-assembly.json]
 */
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const exe = resolve(arg('exe', join(ROOT, 'apps', 'desktop', 'src-tauri', 'target', 'debug', 'desktop.exe')));
const file = resolve(arg('file', join(ROOT, 'out', 'big-step', 'big.step')));
const PORT = Number(arg('port', '9544'));
const SERVE = Number(arg('serve', '5482'));
const RUNS = Number(arg('runs', '2'));
const CANCELS = Number(arg('cancels', '2'));
const CANCEL_AFTER = Number(arg('cancel-after', '8000'));
const SETTLE = Number(arg('settle', '5000'));
const OUT = resolve(arg('out', join(ROOT, 'out', 'desktop-step-assembly.json')));
if (!existsSync(exe)) throw new Error(`desktop shell not built: ${exe}`);
if (!existsSync(file)) throw new Error(`no file: ${file}`);
const size = statSync(file).size;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// the file, to the page (another origin: CORS)
const server = createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.url !== '/big.step') return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': String(size) });
  createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(SERVE, '127.0.0.1', r));

/** PrivateUsage of the shell and every process under it (one level of children, then theirs). */
function memory(root) {
  const script = `$all = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,PrivatePageCount; $ids = @(${root}); $out = @(); for ($k = 0; $k -lt 4; $k++) { $more = $all | Where-Object { $ids -contains $_.ParentProcessId -and -not ($ids -contains $_.ProcessId) }; $ids += $more.ProcessId }; $all | Where-Object { $ids -contains $_.ProcessId } | ForEach-Object { '{0}|{1}|{2}|{3}' -f $_.ProcessId,$_.ParentProcessId,$_.Name,$_.PrivatePageCount }`;
  const text = execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' });
  return text
    .trim()
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [pid, parent, name, bytes] = line.split('|');
      return { pid: Number(pid), parent: Number(parent), name, privateBytes: Number(bytes) };
    });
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

async function pageTarget(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && String(t.url).startsWith('http'));
      if (page) return page;
    } catch {
      // not up yet
    }
    if (child.exitCode !== null) throw new Error(`desktop shell exited early (${child.exitCode}): ${childLog.slice(-500)}`);
    await sleep(200);
  }
  throw new Error(`no page on port ${PORT} within ${timeoutMs} ms`);
}

let nextId = 1;
/** Evaluates `expression` in the page (a promise is awaited); throws on an exception. */
function evaluate(ws, expression, timeoutMs) {
  const id = nextId++;
  return new Promise((res, rej) => {
    const timer = setTimeout(() => rej(new Error(`evaluate ${id} did not settle in ${timeoutMs} ms`)), timeoutMs);
    const onMessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.id !== id) return;
      clearTimeout(timer);
      ws.removeEventListener('message', onMessage);
      if (msg.error) return rej(new Error(`CDP error: ${JSON.stringify(msg.error)}`));
      if (msg.result?.exceptionDetails) return rej(new Error(`page exception: ${JSON.stringify(msg.result.exceptionDetails.exception?.description ?? msg.result.exceptionDetails)}`));
      res(msg.result?.result?.value);
    };
    ws.addEventListener('message', onMessage);
    ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, timeout: timeoutMs } }));
  });
}

/** Waits until `expression` is true in the page (a reload in between is fine). */
async function until(ws, expression, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      if ((await evaluate(ws, expression, 2000)) === true) return;
    } catch {
      // the context is being replaced
    }
    await sleep(200);
  }
  throw new Error(`timed out waiting for: ${expression}`);
}

const report = { at: new Date().toISOString(), shell: exe, file, bytes: size, samples: [], runs: [], cancels: [] };
let exitCode = 0;
try {
  const ws = new WebSocket((await pageTarget(60000)).webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', () => rej(new Error('CDP websocket failed')), { once: true });
  });
  await until(ws, "document.readyState === 'complete' && !!window.__store && !!window.__store.transport", 120000);
  await until(ws, 'window.__store.transport.nativeActive === true', 60000);
  // the file, kept in the page for every run
  const got = await evaluate(ws, `fetch('http://127.0.0.1:${SERVE}/big.step').then((r) => r.arrayBuffer()).then((b) => { window.__big = new Uint8Array(b); return window.__big.byteLength; })`, 300000);
  if (got !== size) throw new Error(`the page got ${got} bytes, not ${size}`);
  const sample = (label) => {
    const processes = memory(child.pid);
    report.samples.push({ label, at: Date.now(), processes });
    return processes;
  };
  await sleep(SETTLE);
  sample('baseline');

  for (let i = 0; i < RUNS; i++) {
    const r = await evaluate(
      ws,
      `(async () => { const t0 = performance.now(); const plan = await window.__store.transport.readStepAssembly(window.__big); const ms = performance.now() - t0;
        if (!plan) return { ms, plan: null, nativeActive: window.__store.transport.nativeActive };
        const parts = plan.prototypes.filter((p) => p.part).length;
        const stepBytes = plan.prototypes.reduce((s, p) => s + (p.part ? p.part.step.byteLength : 0), 0);
        return { ms, prototypes: plan.prototypes.length, parts, stepBytes, nativeActive: window.__store.transport.nativeActive }; })()`,
      1_800_000,
    );
    report.runs.push(r);
    console.log(`run ${i + 1}: ${JSON.stringify(r)}`);
    await sleep(SETTLE);
    sample(`after run ${i + 1}`);
  }

  for (let i = 0; i < CANCELS; i++) {
    const r = await evaluate(
      ws,
      `(async () => {
        // the job's id is not reachable from the page (Tauri's internals cannot be wrapped); the host numbers jobs from 1 and refuses an id
        // that is not live, so the one running is the one whose cancel is accepted
        const real = window.__TAURI_INTERNALS__.invoke; let job = null;
        const t0 = performance.now();
        const reading = window.__store.transport.readStepAssembly(window.__big);
        await new Promise((r) => setTimeout(r, ${CANCEL_AFTER}));
        let cancelled = null;
        for (let id = 1; id <= 64 && job === null; id++) {
          try { await real('craft_job_cancel', { job: id }); job = id; cancelled = performance.now() - t0; } catch { /* not live */ }
        }
        const plan = await reading;
        return { job, cancelledAtMs: cancelled, endedMs: performance.now() - t0, plan: plan ? 'answered' : null, nativeActive: window.__store.transport.nativeActive };
      })()`,
      1_800_000,
    );
    report.cancels.push(r);
    console.log(`cancel ${i + 1}: ${JSON.stringify(r)}`);
    await sleep(SETTLE);
    sample(`after cancel ${i + 1}`);
  }
  ws.close();

  // the shell and the processes alive from the baseline to the end: growth of each
  const first = report.samples[0].processes;
  const last = report.samples[report.samples.length - 1].processes;
  report.growth = first
    .filter((p) => last.some((q) => q.pid === p.pid))
    .map((p) => {
      const series = report.samples.map((s) => s.processes.find((q) => q.pid === p.pid)?.privateBytes ?? null);
      return { pid: p.pid, name: p.name, parent: p.parent, series, netMiB: +((last.find((q) => q.pid === p.pid).privateBytes - p.privateBytes) / 1048576).toFixed(3) };
    });
  report.workersAtEnd = last.filter((p) => p.name === 'craft-worker.exe').map((p) => p.pid);
  report.workersAtStart = first.filter((p) => p.name === 'craft-worker.exe').map((p) => p.pid);
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ runs: report.runs, cancels: report.cancels, growth: report.growth.map(({ series: _s, ...g }) => g), workersAtStart: report.workersAtStart, workersAtEnd: report.workersAtEnd }, null, 2));
} catch (e) {
  exitCode = 1;
  console.error(`measure-desktop-step-assembly failed: ${e.message}`);
} finally {
  try {
    child.kill();
  } catch {
    // already gone
  }
  server.close();
}
process.exit(exitCode);
