/**
 * Acceptance of the shared-buffer path (ADR 1000) in the real desktop shell. It drives the product's own page code (`EngineTransport`
 * from apps/web/src/worker/transport.ts, with native routing switched on for the script only) and checks every reply's full contents.
 *
 * At the end the page's own store imports IGES files (ADR 1003): good ones, and broken ones that the native engine reads and WASM refuses.
 * `--iges <file>` times one more file, such as a large one.
 *
 * Needs the dev server on 127.0.0.1:5391, and a `desktop.exe` built with craft-worker and the OCCT DLLs beside it. A window opens and closes.
 *
 *   node scripts/verify-shared-buffers.mjs [--exe <desktop.exe>] [--n 200] [--port 9445] [--out out/shared-buffers.json]
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const exe = resolve(arg('exe', join(ROOT, 'apps/desktop/src-tauri/target/release/desktop.exe')));
const N = Number(arg('n', '200'));
const PORT = Number(arg('port', '9445'));
const OUT = resolve(arg('out', join(ROOT, 'out/shared-buffers.json')));
const MIB = 1024 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs in the page after every load. */
async function installProbe() {
  const { EngineTransport } = await import('/src/worker/transport.ts');
  const { store } = await import('/src/state/store.ts');
  const { decodeFrame, encodeFrame, blobRef } = await import('/src/worker/frame.ts');
  const make = () => new EngineTransport({ wasm: async () => undefined, native: true });
  const transport = new EngineTransport({ wasm: async () => undefined, native: true });
  const commands = {};
  new PerformanceObserver((list) => {
    for (const { name } of list.getEntries()) {
      const command = /craft_\w+/.exec(name)?.[0];
      if (command) commands[command] = (commands[command] ?? 0) + 1;
    }
  }).observe({ type: 'resource' });
  // the M1 mesh shape: 100,000 triangles in six arrays, 4.8 MB
  const mesh = [Float32Array, Float32Array, Uint32Array, Uint32Array, Float32Array, Uint32Array]
    .map((T, i) => new T([300_000, 300_000, 300_000, 100_000, 100_000, 100_000][i]));
  const words = (a) => new Uint32Array(a.buffer, a.byteOffset, a.byteLength >> 2);
  let seed = 0;
  const fill = (a) => {
    seed += 1;
    const w = words(a);
    for (let k = 0; k < w.length; k++) w[k] = Math.imul(k + 1, 2654435761) ^ Math.imul(seed, 40503);
  };
  const compare = (sent, got) => {
    if (got.length !== sent.length) throw new Error(`${got.length} blobs, expected ${sent.length}`);
    sent.forEach((a, i) => {
      if (got[i].byteLength !== a.byteLength) throw new Error(`blob ${i}: ${got[i].byteLength} bytes, expected ${a.byteLength}`);
      const [x, y] = [words(a), words(got[i])];
      for (let k = 0; k < x.length; k++) if (x[k] !== y[k]) throw new Error(`blob ${i} differs at word ${k}`);
    });
  };
  const echo = async (arrays) => {
    arrays.forEach(fill);
    const start = performance.now();
    const { blobs } = await transport.callNative('echoBlobs', arrays);
    const ms = performance.now() - start;
    compare(arrays, blobs);
    return ms;
  };
  globalThis.probe = {
    commands,
    large: async (n) => {
      const ms = [];
      for (let i = 0; i < n; i++) ms.push(await echo(mesh));
      return ms;
    },
    small: async (n, method) => {
      const ms = [];
      for (let i = 0; i < n; i++) {
        const start = performance.now();
        await transport.callNative(method, []);
        ms.push(performance.now() - start);
      }
      return ms;
    },
    /** Simultaneous calls of different sizes and contents. */
    parallel: async (n) => {
      const sent = Array.from({ length: n }, (_, i) => [new Uint32Array(i % 4 === 0 ? 64 : 50_000 + i * 1000)]);
      sent.flat().forEach(fill);
      const replies = await Promise.all(sent.map((a) => transport.callNative('echoBlobs', a)));
      replies.forEach((r, i) => compare(sent[i], r.blobs));
      return n;
    },
    /** One payload whose request frame is `bytes` long. */
    sized: async (bytes) => {
      const frameOf = (blob) => encodeFrame({ id: 1000, method: 'echoBlobs', args: [blobRef(0)] }, [{ dtype: 4, bytes: blob }], 0).byteLength;
      transport.nextId = Math.max(transport.nextId, 1000); // ids of one encoded length
      return echo([new Uint32Array((bytes - (frameOf(new Uint8Array(8)) - 8)) >> 2)]);
    },
    /** Call a method that is expected to fail; returns the error's name and code. */
    fails: (method, ...a) => transport.callNative(method, a).then(() => { throw new Error(`${method} succeeded`); }, (e) => `${e.name}:${e.code ?? ''}`),
    /** A sandboxed job reads a file, which the resident worker refuses. */
    job: async (text) => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      const job = await invoke('craft_job_spawn', { kind: 'readsFiles' });
      const frame = encodeFrame({ id: 5, method: 'igesReadProbe', args: [blobRef(0)] }, [{ dtype: 0, bytes: new TextEncoder().encode(text) }], 0);
      const reply = await invoke('craft_job_call', frame, { headers: { 'craft-job': String(job) } });
      await invoke('craft_job_cancel', { job });
      const { metadata } = decodeFrame(new Uint8Array(reply));
      return metadata.error ?? metadata.result;
    },
    /** Milliseconds of `n` tries of an IGES file, `gap` ms apart, by the product's own call. */
    tryIges: async (text, n, gap, limit, expected) => {
      const bytes = new TextEncoder().encode(text);
      const ms = [];
      for (let i = 0; i < n; i++) {
        await new Promise((r) => setTimeout(r, gap));
        const start = performance.now();
        const answer = await transport.tryIges(bytes, limit);
        if (answer !== expected) throw new Error(`tryIges: ${answer}, expected ${expected}`);
        ms.push(performance.now() - start);
      }
      return ms;
    },
    /** 「輸入」 of a file through the page's command, the file dialog answered with it; what the document holds after. */
    importFile: async (name, text) => {
      const until = async (done, what) => {
        for (let t = 0; !done(); t += 50) {
          if (t > 60_000) throw new Error(`timeout waiting for ${what}`);
          await new Promise((r) => setTimeout(r, 50));
        }
      };
      const state = () => store.getState();
      await until(() => state().bootMs !== null && !state().rebuilding, 'the page');
      const before = store.history.doc;
      const asked = { prepare: commands.craft_job_prepare ?? 0, call: commands.craft_job_call ?? 0 };
      window.showOpenFilePicker = async () => [{ kind: 'file', name, getFile: async () => new File([text], name) }];
      await store.importStep();
      await until(() => !state().rebuilding && store.importTrial === null, 'the import');
      await new Promise((r) => setTimeout(r, 300));
      await until(() => state().bootMs !== null && !state().rebuilding, 'the rebuild after it');
      return {
        same: store.history.doc === before,
        imports: store.history.doc.features.filter((f) => f.type === 'importedBody').length,
        ok: state().result.features.every((f) => f.status === 'ok'),
        volume: state().result.mass?.volume ?? 0,
        notice: state().notice?.text ?? '',
        commands: { prepare: (commands.craft_job_prepare ?? 0) - asked.prepare, call: (commands.craft_job_call ?? 0) - asked.call },
      };
    },
    call: (method, ...a) => transport.callNative(method, a).then((r) => r.result),
    cancelDuringSpin: async () => {
      const spin = globalThis.probe.fails('spinProbe', 20_000);
      await new Promise((r) => setTimeout(r, 300));
      await window.__TAURI_INTERNALS__.invoke('craft_worker_cancel');
      return spin;
    },
  };
  return true;
}

const child = spawn(exe, [], {
  env: {
    ...process.env,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`,
    WEBVIEW2_USER_DATA_FOLDER: join(ROOT, 'out', 'e2e-webview2-profile'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let log = '';
child.stdout.on('data', (d) => (log += d));
child.stderr.on('data', (d) => (log += d));

async function connect() {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`desktop shell exited with ${child.exitCode}: ${log.slice(-500)}`);
    try {
      const targets = await (await fetch(`http://127.0.0.1:${PORT}/json`)).json();
      const page = targets.find((t) => t.type === 'page' && t.url.startsWith('http'));
      if (page) {
        const ws = new WebSocket(page.webSocketDebuggerUrl);
        await new Promise((res, rej) => { ws.onopen = res; ws.onerror = () => rej(new Error('CDP connection failed')); });
        return ws;
      }
    } catch { /* not up yet */ }
    await sleep(200);
  }
  throw new Error(`no page on port ${PORT}`);
}

let ws;
let nextId = 1;
const consoleErrors = [];
function send(method, params = {}) {
  const id = nextId++;
  return new Promise((res, rej) => {
    const timer = setTimeout(() => done(() => rej(new Error(`${method} did not answer in 120 s`))), 120_000);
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
/** Wait for a loaded document that is not `previous`, then install the probe. */
async function ready(previous) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const origin = await evaluate("location.protocol.startsWith('http') && document.readyState === 'complete' ? performance.timeOrigin : 0").catch(() => 0);
    if (origin && origin !== previous) {
      try {
        await evaluate(`(${installProbe})()`);
        return origin;
      } catch (e) {
        // the dev server may reload a page it has just served (its sources changed since the last visit)
        if (!/context was destroyed/i.test(e.message)) throw e;
      }
    }
    await sleep(100);
  }
  throw new Error('the page did not finish loading');
}

/** OS figures of the shell and its workers. */
function processes() {
  const ps = `Get-CimInstance Win32_Process -Filter "ProcessId=${child.pid} or (ParentProcessId=${child.pid} and Name='craft-worker.exe')" | ForEach-Object { $p = Get-Process -Id $_.ProcessId; [pscustomobject]@{ pid = $p.Id; name = $p.ProcessName; private = $p.PrivateMemorySize64; virtual = $p.VirtualMemorySize64; handles = $p.HandleCount } } | ConvertTo-Json`;
  const list = JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }));
  if (!Array.isArray(list) || list.some((p) => !(p.private > 0 && p.virtual > 0))) throw new Error(`cannot read the process figures: ${JSON.stringify(list)}`);
  return { host: list.find((p) => p.pid === child.pid), workers: list.filter((p) => p.pid !== child.pid) };
}

/**
 * Windows' power-saving mode (EcoQoS) in the program's processes. The shell and its workers opt out of it (craft-host's power.rs); WebView2
 * does not, and Windows may move it there depending on what else is on the screen. `webview` forces that on ('eco') or gives the decision
 * back ('auto'). Returns, for every process, the policies it decides itself and the ones switched on; bit 0 is EcoQoS.
 */
function scheduling(webview) {
  const force = webview ? `if ($p.Name -eq 'msedgewebview2.exe') { $t = New-Object Q+T; $t.V = 1; $t.C = $t.S = ${webview === 'eco' ? 1 : 0}; [void][Q]::SetProcessInformation($h, 4, [ref]$t, 12) }` : '';
  const ps = `
Add-Type 'using System; using System.Runtime.InteropServices; public class Q { [StructLayout(LayoutKind.Sequential)] public struct T { public uint V, C, S; }
[DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint a, bool i, int p);
[DllImport("kernel32.dll")] public static extern bool SetProcessInformation(IntPtr h, int c, ref T t, uint n);
[DllImport("kernel32.dll")] public static extern bool GetProcessInformation(IntPtr h, int c, ref T t, uint n);
[DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h); }'
$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name
$tree = @($all | Where-Object ProcessId -eq ${child.pid})
do { $n = $tree.Count; $ids = $tree.ProcessId; $tree += @($all | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId }) } while ($tree.Count -ne $n)
foreach ($p in $tree) { $h = [Q]::OpenProcess(0x1200, $false, $p.ProcessId); ${force}
  $t = New-Object Q+T; $t.V = 1; $ok = [Q]::GetProcessInformation($h, 4, [ref]$t, 12); [void][Q]::CloseHandle($h); "$($p.Name) $ok $($t.C) $($t.S)" }`;
  const out = execFileSync('powershell', ['-NoProfile', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  const list = out.trim().split(/\r?\n/).map((l) => l.split(' ')).map(([name, ok, decided, on]) => ({ name, ok: ok === 'True', decided: decided & 1, on: on & 1 }));
  const pages = list.filter((p) => p.name === 'msedgewebview2.exe');
  if (!list.every((p) => p.ok) || pages.length < 3) throw new Error(`cannot read the scheduling mode: ${out}`);
  if (webview && !pages.every((p) => p.on === (webview === 'eco' ? 1 : 0))) throw new Error(`could not set the scheduling mode: ${out}`);
  return list;
}

/** Share of the machine's CPU in use over one second: other programs slow every call. */
async function cpuLoad() {
  const read = () => cpus().map((c) => c.times).reduce((s, t) => ({ idle: s.idle + t.idle, all: s.all + t.user + t.nice + t.sys + t.irq + t.idle }), { idle: 0, all: 0 });
  const a = read();
  await sleep(1000);
  const b = read();
  return Math.round(100 * (1 - (b.idle - a.idle) / (b.all - a.all)));
}

const stats = (ms) => {
  const s = [...ms].sort((a, b) => a - b);
  const at = (p) => +s[Math.round(p * (s.length - 1))].toFixed(2);
  return { n: s.length, median: at(0.5), p95: at(0.95), max: at(1) };
};
const report = { at: new Date().toISOString(), exe, checks: {} };
let failed = false;
function check(name, pass, data) {
  report.checks[name] = { pass, ...data };
  if (!pass) failed = true;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
}

try {
  ws = await connect();
  ws.addEventListener('message', (event) => {
    const m = JSON.parse(event.data);
    if (m.method === 'Runtime.exceptionThrown') consoleErrors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
    if (m.method === 'Runtime.consoleAPICalled' && ['error', 'warning'].includes(m.params.type)) consoleErrors.push(m.params.args.map((a) => a.value ?? a.description).join(' '));
  });
  let origin = await ready(0);
  await send('Runtime.enable');
  await evaluate("probe.small(5, 'memoryProbe')"); // starts the workers
  const unmapped = processes();
  await evaluate('probe.large(10)');
  // The control for the reload check below: one pair of buffers is visible in these figures.
  const opened = processes();
  const pairMiB = {
    host: (opened.host.virtual - unmapped.host.virtual) / MIB,
    worker: Math.max(...unmapped.workers.map((w) => ((opened.workers.find((x) => x.pid === w.pid)?.virtual ?? 0) - w.virtual) / MIB)),
  };
  report.cpuLoadPercent = await cpuLoad();
  console.log(`CPU load before the timing: ${report.cpuLoadPercent}%`);

  const own = scheduling().filter((p) => ['desktop.exe', 'craft-worker.exe'].includes(p.name));
  check('the shell and its workers stay out of power saving', own.length >= 2 && own.every((p) => p.decided === 1 && p.on === 0), { own });

  const before = processes();
  const measure = async (rounds, n) => {
    const [large, small] = [[], []];
    for (let round = 0; round < rounds; round++) {
      large.push(stats(await evaluate(`probe.large(${n})`)));
      small.push(stats(await evaluate(`probe.small(${n}, 'memoryProbe')`)));
    }
    return { large, small };
  };
  const speed = (when, { large, small }) => {
    check(`speed 4.8 MB, median < 8 ms (${when})`, large.every((r) => r.median < 8), { rounds: large });
    check(`small call, median <= 2.5 ms (${when})`, small.every((r) => r.median <= 2.5), { rounds: small });
  };
  speed('as Windows schedules it', await measure(3, N));
  scheduling('eco');
  speed('WebView2 in power saving', await measure(3, 100));
  scheduling('auto');
  await evaluate(`probe.large(${Math.max(0, 700 - 3 * N)})`);
  const after = processes();
  const grown = (a, b) => +((b.private - a.private) / MIB).toFixed(1);
  const workers = before.workers.map((w) => ({ pid: w.pid, grownMiB: grown(w, after.workers.find((x) => x.pid === w.pid) ?? { private: Infinity }) }));
  const hostGrown = grown(before.host, after.host);
  check('memory over 1000 calls, each < 16 MiB', hostGrown < 16 && workers.length > 0 && workers.every((w) => w.grownMiB < 16), { hostGrownMiB: hostGrown, workers });

  check('20 simultaneous calls', (await evaluate('probe.parallel(20)')) === 20, {});
  const used = await evaluate('({ ...probe.commands })');
  check('large calls used the shared buffers', used.craft_invoke_shared >= 1010 && used.craft_shared_open === 1, used);

  const capacity = 32 * MIB;
  const sizes = [];
  for (const bytes of [capacity, capacity + 8]) sizes.push({ frameBytes: bytes, ms: +(await evaluate(`probe.sized(${bytes})`)).toFixed(1) });
  check('exactly at and just above capacity', true, { sizes });

  const activeAfter = async (what) => {
    await evaluate('probe.large(3)');
    return what;
  };
  await evaluate(`probe.call('stdoutProbe', ${MIB})`);
  await activeAfter('output');
  check('output of the worker does not reach its replies', true, {});
  const faces = await evaluate(`probe.job(${JSON.stringify(readFileSync(join(ROOT, 'native/crates/craft-host/tests/fixtures/damaged-box.igs'), 'utf8'))})`);
  const refused = await evaluate("probe.fails('igesReadProbe')");
  check('a sandboxed job reads a file, the resident worker refuses', faces?.faces === 5 && refused === 'SandboxError:sandboxRequired', { faces, refused });
  check('crash', (await evaluate("probe.fails('crashProbe')")) === 'KernelCrash:', {});
  await activeAfter('crash');
  check('cancel', (await evaluate('probe.cancelDuringSpin()')) === 'KernelCrash:cancelled', {});
  await activeAfter('cancel');
  await sleep(1500); // let the standby warm up
  const swapFrom = processes().workers.map((w) => w.pid);
  await evaluate(`probe.call('retainProbe', ${600 * MIB})`);
  let swapTo = swapFrom;
  for (let i = 0; i < 20 && swapFrom.every((p) => swapTo.includes(p)); i++) {
    await sleep(300);
    swapTo = processes().workers.map((w) => w.pid);
  }
  await activeAfter('swap');
  check('hot-swap', !swapFrom.every((p) => swapTo.includes(p)), { swapFrom, swapTo });

  await sleep(1500);
  const loaded = processes();
  const bootCalls = [];
  for (let i = 0; i < 10; i++) {
    await send('Page.reload');
    origin = await ready(origin);
    // The page's own small calls at startup use craft_invoke (native routing is on), so count what these two add.
    const count = 'new Promise((r) => setTimeout(() => r({ ...probe.commands }), 100))'; // the observer reports a little later
    const before = await evaluate(count);
    await evaluate('probe.large(2)');
    const after = await evaluate(count);
    const added = (name) => (after[name] ?? 0) - (before[name] ?? 0);
    const refused = consoleErrors.filter((t) => /using the ordinary path/.test(t));
    if (added('craft_invoke_shared') !== 2 || refused.length) throw new Error(`reload ${i + 1} did not use the shared buffers: ${JSON.stringify({ before, after, refused })}`);
    bootCalls.push([after.craft_invoke ?? 0, added('craft_invoke')]);
  }
  const reloaded = processes();
  // A leaked buffer would keep 32 MiB of address space mapped, a pair 64; a thread that ends meanwhile gives back about 2.
  const mapped = (a, b) => +((b.virtual - a.virtual) / MIB).toFixed(1);
  const kept = [mapped(loaded.host, reloaded.host), ...loaded.workers.map((w) => mapped(w, reloaded.workers.find((x) => x.pid === w.pid) ?? { virtual: Infinity }))];
  check('10 reloads recover and release the old buffers', pairMiB.host > 48 && pairMiB.worker > 48 && kept.every((m) => m < 24), { onePairMiB: pairMiB, addressSpaceGrownMiB: kept, handles: [loaded.host.handles, reloaded.host.handles], craftInvokeTotalAndAdded: bootCalls });
  const iges = (name) => readFileSync(join(ROOT, 'tests/fixtures/iges', `${name}.igs`), 'utf8');
  const tried = async (text, n, gap, limit = 60_000, expected = 'reads') => stats(await evaluate(`probe.tryIges(${JSON.stringify(text)}, ${n}, ${gap}, ${limit}, '${expected}')`));
  await tried(iges('plate'), 1, 0);
  const ahead = await tried(iges('plate'), 100, 400);
  const inARow = await tried(iges('plate'), 20, 0);
  const larger = arg('iges') ? { bytes: readFileSync(arg('iges')).length, ...(await tried(readFileSync(arg('iges'), 'utf8'), 10, 400)) } : null;
  check('trying a small IGES file with a job ready, median < 40 ms', ahead.median < 40, { ahead, inARow, larger });

  const folders = () => { try { return readdirSync(join(tmpdir(), '3d-craft-file-jobs')).filter((d) => d.startsWith(`${child.pid}-`)); } catch { return []; } };
  const settled = async () => { await sleep(1500); const p = processes(); return { workers: p.workers.length, folders: folders().length }; };
  const resting = await settled();
  await tried(iges('plate'), 5, 400, 1, 'stalled'); // it takes about 10 ms, so its job is killed at work
  const stopped = await settled();
  await tried(iges('crashes-natively'), 1, 0, 60_000, 'unsure');
  const crashed = await settled();
  const same = (a) => JSON.stringify(a) === JSON.stringify(resting);
  check('a file past its time and one that crashes its job leave no process or folder', resting.folders === 1 && same(stopped) && same(crashed), { resting, stopped, crashed });

  const plate = await evaluate(`probe.importFile('plate.igs', ${JSON.stringify(iges('plate'))})`);
  check('the page imports an IGES file', plate.imports === 1 && plate.ok && Math.abs(plate.volume / 12_000 - 1) < 1e-6 && plate.commands.prepare === 1 && plate.commands.call === 1, { plate });
  const takenBack = [];
  for (const name of ['broken-047-v-block-brep', 'broken-080-v-block-brep', 'broken-129-torus-faces', 'broken-404-torus-faces']) {
    takenBack.push(await evaluate(`probe.importFile('${name}.igs', ${JSON.stringify(iges(name))})`));
  }
  check('files WASM refuses after the native engine read them are taken back', takenBack.every((r) => r.same && r.ok && /無法輸入|Cannot import|Could not import/.test(r.notice)), { takenBack });
  const again = await evaluate(`probe.importFile('plate.igs', ${JSON.stringify(iges('plate'))})`);
  const leftover = await settled();
  check('the next import works, and nothing is left over', again.imports === 2 && again.ok && same(leftover), { again, leftover });

  const warnings = consoleErrors.filter((t) => /craft|shared|native/i.test(t));
  check('no console errors from the exchange', warnings.length === 0, { warnings, otherConsoleMessages: consoleErrors.length - warnings.length });
} catch (e) {
  failed = true;
  report.error = e.message;
  console.error(`verify-shared-buffers failed: ${e.message}`);
} finally {
  report.shellLog = log.slice(-2000);
  ws?.close();
  child.kill();
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, JSON.stringify(report, null, 2) + '\n');
if (report.shellLog) console.log(`shell log:\n${report.shellLog}`);
process.exit(failed ? 1 : 0);
