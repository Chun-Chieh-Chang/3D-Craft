/**
 * The engine process in the real desktop shell (ADR 1008 §7), switched off and on. Off: no engine runs and WASM answers. On: the page's own `EngineTransport`
 * gets every method of `ENGINE_METHODS` from the engine and it is compared with a transport that has WASM only; then the process is replaced, and killed.
 *
 * The page must be the dev server's (`npm run dev -w @3db/web -- --port 5391 --strictPort`), so the shell is a debug build (`cargo build` in
 * apps/desktop/src-tauri), whose folder has what the bundle has. A window opens and closes twice.
 *
 *   node scripts/verify-engine-desktop.mjs [--exe <desktop.exe>] [--port 9446] [--out out/engine-desktop.json]
 */
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const arg = (name, fallback) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : fallback);
const exe = resolve(arg('exe', join(ROOT, 'apps/desktop/src-tauri/target/debug/desktop.exe')));
const PORT = Number(arg('port', '9446'));
const OUT = resolve(arg('out', join(ROOT, 'out/engine-desktop.json')));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const part = (name) => readFileSync(join(ROOT, 'tests/fixtures/old-versions', name)).toString('base64');

/** Runs in the page. */
async function installProbe(root, files) {
  const { EngineTransport, ENGINE_METHODS, engineProcessOn } = await import('/src/worker/transport.ts');
  const { store } = await import('/src/state/store.ts');
  const { readComponentFile } = await import(`/@fs/${root}/packages/io/src/index.ts`);
  const createWorker = () => new Worker(new URL('/src/worker/kernel.worker.ts', location.href), { type: 'module' });
  const off = [];
  const product = new EngineTransport({ createWorker, onNativeUnavailable: (why) => off.push(why) });
  const wasm = new EngineTransport({ createWorker, native: false });
  const asked = { wasm: [] };
  const callWasm = product.callWasm.bind(product);
  product.callWasm = (method, a) => (asked.wasm.push(method), callWasm(method, a));
  const bytes = files.map((f) => Uint8Array.from(atob(f), (c) => c.charCodeAt(0)));
  const pose = (x) => ({ position: [x, 0, 0], rotation: [0, 0, 0, 1] });
  const axes = { dir: [0, 0, -1], up: [0, 1, 0] };
  const at = (key, x) => ({ part: key, mirrored: false, pose: pose(x) });
  const close = [{ id: 'A', parts: [at('a', 0)] }, { id: 'B', parts: [at('b', 7)] }];
  const apart = [{ id: 'A', parts: [at('a', 0)] }, { id: 'B', parts: [at('b', 500)] }];
  let requests;
  const load = async () => {
    const { doc } = await readComponentFile(bytes[0].slice(), '');
    const shown = await Promise.all([product, wasm].map(async (t) => {
      await t.call('init', []);
      await Promise.all([t.call('buildPart', ['a', bytes[0].slice()]), t.call('buildPart', ['b', bytes[1].slice()])]);
      return t.call('rebuild', [{ seq: 5, doc }]);
    }));
    const refs = [...shown[1].faceNames.map((name) => ({ kind: 'face', name })), ...shown[1].edgeNames.map((name) => ({ kind: 'edge', name }))];
    requests = {
      outlineContours: [[0, -1, 0], [0, 0, -1]],
      analyzeDraft: [[0, 0, 1], 0.02],
      analyzeUndercut: [[0, 0, 1]],
      analyzeThickness: [{ min: 1, max: 20 }],
      drawingViews: [[{ parts: [at('a', 0)], axes, anchors: true }, { parts: [at('a', 0), at('b', 30)], axes }]],
      drawingPreviewMesh: [[at('a', 0), at('b', 30)]],
      drawingFeatures: [[{ part: 'a', axes }, { part: 'b', axes }]],
      drawingAssemblyEdges: [[{ parts: [{ ...at('a', 0), leaf: 'A' }], axes }]],
      drawingElements: [[{ part: 'a', refs }]],
      interference: [close],
      clearance: [apart, 1000],
      sweep: [apart, 'A', [1, 0, 0], 1000],
      collisions: [close, ['A']],
    };
    if (Object.keys(requests).sort().join() !== [...ENGINE_METHODS.keys()].sort().join()) throw new Error('not the methods the engine answers');
  };
  /** [area, volume] of each run of triangles that is one face, or of all of them. */
  const measures = ({ positions: p, indices, faceRanges }) => {
    const at = (i) => [p[3 * i], p[3 * i + 1], p[3 * i + 2]];
    const ends = faceRanges?.length ? Array.from({ length: faceRanges.length / 3 }, (_, i) => [faceRanges[3 * i], faceRanges[3 * i + 1]]) : [[0, indices.length]];
    return ends.map(([from, count]) => {
      let [area, volume] = [0, 0];
      for (let i = from; i < from + count; i += 3) {
        const [a, b, c] = [at(indices[i]), at(indices[i + 1]), at(indices[i + 2])];
        const [u, v] = [b.map((x, k) => x - a[k]), c.map((x, k) => x - a[k])];
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        area += Math.hypot(...n) / 2;
        volume += (a[0] * n[0] + a[1] * n[1] + a[2] * n[2]) / 6;
      }
      return [area, volume];
    });
  };
  let flipped = 0;
  const differences = (a, b, path = '') => {
    // the same corners joined by other diagonals: the same mesh only if every face keeps its area and the volume under it, which on a curved face it does not
    if (a?.positions && a.indices && b?.positions && b.indices) {
      const { indices: ai, ...ra } = a;
      const { indices: bi, ...rb } = b;
      flipped += ai.reduce((n, x, i) => n + (x !== bi[i]), 0);
      const [ma, mb] = [measures(a), measures(b)];
      const off = ma.flatMap((m, i) => m.map((x, k) => Math.abs(x - (mb[i]?.[k] ?? NaN)) / Math.max(1, Math.abs(x)))).filter((x) => !(x <= 1e-6));
      return [...(ai.length === bi.length && ma.length === mb.length && off.length === 0 ? [] : [`${path}: another surface, ${off.length} faces by up to ${Math.max(...off)}`]), ...differences(ra, rb, path)];
    }
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-6 ? [] : [`${path}: ${a} / ${b}`];
    if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return a === b ? [] : [`${path}: ${a} / ${b}`];
    if (a.constructor !== b.constructor) return [`${path}: ${a.constructor.name} / ${b.constructor.name}`];
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => k !== 'ms').flatMap((k) => differences(a[k], b[k], `${path}.${k}`));
  };
  /** A part of which the outline cannot be told: the answer is null, and no failure. */
  const nothing = async () => [await product.call('outlineContours', [axes.dir, axes.up]), await wasm.call('outlineContours', [axes.dir, axes.up]), product.nativeActive];
  const empty = (v) => v === null || v === undefined || JSON.stringify(v).length < 5;
  const time = async (t, method) => {
    const start = performance.now();
    const answer = await t.call(method, structuredClone(requests[method]));
    return { answer, ms: performance.now() - start };
  };
  globalThis.probe = {
    store,
    load,
    nothing,
    on: engineProcessOn(),
    state: () => ({ active: product.nativeActive, off }),
    /** Each method, asked of both; who answered the product's call, and where the answers differ. */
    compare: async () => {
      const out = {};
      for (const method of Object.keys(requests)) {
        asked.wasm.length = 0;
        const [p, w] = [await time(product, method), await time(wasm, method)];
        flipped = 0;
        const different = differences(p.answer, w.answer);
        out[method] = { by: asked.wasm.length ? 'wasm' : 'engine', ms: +p.ms.toFixed(1), wasmMs: +w.ms.toFixed(1), different: different.length, otherDiagonals: flipped, first: different.slice(0, 3), empty: empty(w.answer), errors: JSON.stringify(w.answer)?.includes('"error"') };
      }
      return out;
    },
  };
  return probe.on;
}

const report = { at: new Date().toISOString(), exe };
let failed = false;
const check = (name, pass, data = {}) => {
  report[name] = { pass, ...data };
  if (!pass) failed = true;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name} ${JSON.stringify(data)}`);
};

async function withShell(engine, run) {
  const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${PORT}`, WEBVIEW2_USER_DATA_FOLDER: join(ROOT, 'out', 'e2e-webview2-profile') };
  delete env.CRAFT_ENGINE;
  if (engine) env.CRAFT_ENGINE = '1';
  const child = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (d) => (log += d));
  let ws;
  let id = 0;
  const evaluate = (expression) => new Promise((res, rej) => {
    const mine = ++id;
    const timer = setTimeout(() => rej(new Error(`no answer in 60 s: ${expression.slice(0, 60)}`)), 60_000);
    const on = (event) => {
      const m = JSON.parse(event.data);
      if (m.id !== mine) return;
      clearTimeout(timer);
      ws.removeEventListener('message', on);
      const failure = m.error ?? m.result.exceptionDetails;
      if (failure) rej(new Error(failure.exception?.description ?? failure.message ?? failure.text));
      else res(m.result.result.value);
    };
    ws.addEventListener('message', on);
    ws.send(JSON.stringify({ id: mine, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
  });
  /** The processes the shell started for geometry: [{ pid, name, path }]. */
  const children = () => {
    const ps = `ConvertTo-Json -Compress @(Get-CimInstance Win32_Process -Filter "ParentProcessId=${child.pid}" | Where-Object { $_.Name -in 'node.exe','craft-worker.exe' } | Select-Object ProcessId, Name, ExecutablePath)`;
    return JSON.parse(execFileSync('powershell', ['-NoProfile', '-Command', ps], { encoding: 'utf8' }) || '[]').map((p) => ({ pid: p.ProcessId, name: p.Name, path: p.ExecutablePath }));
  };
  try {
    for (let t = 0; !ws; t++) {
      if (t > 150 || child.exitCode !== null) throw new Error(`the shell shows no page: ${log.slice(-500)}`);
      await sleep(200);
      const page = await fetch(`http://127.0.0.1:${PORT}/json`).then((r) => r.json()).then((l) => l.find((p) => p.type === 'page' && p.url.startsWith('http')), () => null);
      if (!page) continue;
      const socket = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((res, rej) => { socket.onopen = res; socket.onerror = () => rej(new Error('CDP')); });
      ws = socket;
    }
    for (let t = 0; !(await evaluate("document.readyState === 'complete' && !!window.__store && window.__store.getState().bootMs !== null").catch(() => false)); t++) {
      if (t > 200) throw new Error(`the page did not start at ${await evaluate('location.href')}`);
      await sleep(200);
    }
    const files = ['v17-hole.3dbx', 'v15-shell.3dbx'].map(part);
    const on = await evaluate(`(${installProbe})(${JSON.stringify(ROOT.replaceAll('\\', '/'))}, ${JSON.stringify(files)})`);
    await evaluate('probe.load()');
    await run({ evaluate, children, on, pid: child.pid });
  } finally {
    ws?.close();
    child.kill();
    for (let t = 0; child.exitCode === null && child.signalCode === null && t < 50; t++) await sleep(100);
    report[engine ? 'logOn' : 'logOff'] = log.slice(-1500);
  }
}

const METHODS = 13;
const by = (r, who) => Object.values(r).filter((x) => x.by === who).length;
try {
  await withShell(false, async ({ evaluate, children, on }) => {
    const answers = await evaluate('probe.compare()');
    const processes = children();
    check('off: WASM answers, no engine process', on === false && by(answers, 'wasm') === METHODS && processes.every((p) => p.name === 'craft-worker.exe'), { on, wasm: by(answers, 'wasm'), processes: processes.map((p) => p.name) });
  });
  await withShell(true, async ({ evaluate, children, on }) => {
    const answers = await evaluate('probe.compare()');
    const processes = children();
    const shared = join(dirname(exe), 'mcp', 'node.exe').toLowerCase();
    check('on: the engine runs on the MCP server’s node.exe', on === true && processes.length > 0 && processes.every((p) => p.name === 'node.exe' && p.path?.toLowerCase() === shared), { processes });
    const nothing = await evaluate('probe.nothing()');
    check('on: an answer of null is an answer', JSON.stringify(nothing) === '[null,null,true]', { nothing });
    check('on: the engine answers all methods as WASM does', by(answers, 'engine') === METHODS && Object.values(answers).every((a) => a.different === 0 && !a.empty && !a.errors), { answers });

    await evaluate("window.__TAURI_INTERNALS__.invoke('craft_worker_cancel')");
    const during = await evaluate('probe.compare()');
    const after = await evaluate('new Promise((r) => setTimeout(r, 1500)).then(() => probe.compare())');
    const same = [during, after].every((r) => Object.values(r).every((a) => a.different === 0));
    check('a replaced process: right answers at once, and from the engine again', same && by(after, 'engine') === METHODS && (await evaluate('probe.state()')).active, { wasmMeanwhile: by(during, 'wasm'), engineAfter: by(after, 'engine') });

    const doomed = children().map((p) => p.pid);
    const running = evaluate('probe.compare()');
    await sleep(20);
    for (const pid of doomed) try { execFileSync('taskkill', ['/F', '/PID', String(pid)], { stdio: 'ignore' }); } catch { /* gone already */ }
    const killed = await running;
    const next = await evaluate('probe.compare()');
    const state = await evaluate('probe.state()');
    check('a killed process: every answer is still right', [killed, next].every((r) => Object.values(r).every((a) => a.different === 0)), { state, afterwardsBy: { engine: by(next, 'engine'), wasm: by(next, 'wasm') } });
    const app = await evaluate('probe.store.api.init().then((ms) => ({ ms, bootError: probe.store.getState().bootError, notice: probe.store.getState().notice?.text ?? null, features: probe.store.getState().result.features.map((f) => f.status) }))');
    check('the app itself still answers', app.bootError === null && app.ms.occtMs > 0, app);
  });
} catch (e) {
  failed = true;
  report.error = e.message;
  console.error(`verify-engine-desktop failed: ${e.message}`);
}
mkdirSync(dirname(OUT), { recursive: true });
writeFileSync(OUT, `${JSON.stringify(report, null, 2)}\n`);
process.exit(failed ? 1 : 0);
