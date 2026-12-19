// Runs every browser script of tests/e2e in a headless Chrome (or Edge) and reports which pass: the part of the manual checklist
// (docs/manual-verification.html) that a machine can do. No dependency: Chrome is driven over the DevTools protocol with Node's own WebSocket.
//
//   npm run verify:ui                       all scripts
//   npm run verify:ui -- --only "mirror|hole"   the scripts whose file name matches
//   npm run verify:ui -- --shots out/shots  also a screenshot of the page after each script (png)
//   npm run verify:ui -- --json out/ui.json the result as JSON as well
//   npm run verify:ui -- --checkpoint out/ui.jsonl  save per-file progress and skip already-passed files on resume
//
// VERIFY_UI_ORIGIN (dev server), VERIFY_UI_DEBUG_PORT (Chrome DevTools, default 9333) and VERIFY_UI_SAMPLES_PORT
// (the read-only STEP folder, default 5393) are overridable, so two sessions can run verify:ui at once; the harness
// tells the scripts the samples URL as window.__samplesOrigin. VERIFY_UI_RECYCLE_EVERY sets how many jobs share a
// Chrome process (default 40, 0 disables recycling); replacement happens only between files.
//
// Each script gets a fresh page and an empty browser storage (no recovery copy, no remembered project folder). The dev server is started
// when nothing answers on its port, and stopped again at the end. Exit code 1 when a script fails or the page logs an error.
//
// Every call to the browser has a deadline (CALL_TIMEOUT_MS below): a renderer that is stuck answers nothing at all — not even the timeout
// of `Runtime.evaluate` — and with no deadline of our own the whole batch waits for ever. A panel the page puts up (an `alert`, or the
// `beforeunload` of an unsaved part) is dismissed so the run goes on, and reported on the row it happened in.
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertPortsFree,
  closeSocket,
  devServerArgs,
  killChild,
  recycleEvery,
  removeDirectoryWithRetry,
  shouldRecycle,
  teardownBrowser,
  waitForBrowserReady,
  waitForChildExit,
  waitForPortFree,
} from './verify-ui-args.mjs';
import { uiJobs } from './ui-jobs.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const ORIGIN = process.env.VERIFY_UI_ORIGIN ?? 'http://127.0.0.1:5391';
// Both ports are overridable so two sessions can run verify:ui at once (the defaults stay as they were).
const DEBUG_PORT = Number(process.env.VERIFY_UI_DEBUG_PORT) || 9333;
const SAMPLES_PORT = Number(process.env.VERIFY_UI_SAMPLES_PORT) || 5393;
/** Errors the page logs that mean nothing (the browser asks for a favicon the dev server has none of). */
const IGNORED_ERRORS = [/favicon/i];
/** How long any one call may go unanswered before the run is called off. This is the backstop for a renderer that cannot answer at all.
 *  `VERIFY_UI_CALL_TIMEOUT` (milliseconds) overrides it — a very small one is how the deadline itself is checked. */
const CALL_TIMEOUT_MS = (() => {
  const set = Number(process.env.VERIFY_UI_CALL_TIMEOUT);
  return Number.isFinite(set) && set > 0 ? set : 120_000;
})();
/** What `Runtime.evaluate` is given as its own deadline — so also the longest a script may legitimately take. The call is set a margin past it. */
const EVAL_TIMEOUT_MS = 600_000;
/** The browser is replaced by a fresh one every this many jobs (0: never); see verify-ui-args.mjs. */
const RECYCLE_EVERY = recycleEvery(process.env.VERIFY_UI_RECYCLE_EVERY);

const args = process.argv.slice(2);
const option = (name) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : undefined;
};
const only = option('only') ? new RegExp(option('only')) : null;
const shotsDir = option('shots');
const jsonFile = option('json');
const checkpointFile = option('checkpoint');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  const candidates = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  ];
  const found = candidates.find((p) => p && existsSync(p));
  if (!found) throw new Error('no Chrome or Edge found: set CHROME_PATH');
  return found;
}

/** The STEP samples of tests/fixtures/step, served read-only on the port some scripts read them from (127.0.0.1:5393). */
function serveSamples() {
  const dir = join(ROOT, 'tests', 'fixtures', 'step');
  const samples = createServer((req, res) => {
    const name = decodeURIComponent((req.url ?? '/').slice(1).split('?')[0]);
    const file = join(dir, name);
    // the header on misses too: a script may probe for an optional fixture, and a bare 404 logs a CORS console error the runner would fail
    if (!name || name.includes('..') || !existsSync(file)) {
      res.writeHead(404, { 'access-control-allow-origin': '*' }).end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }).end(readFileSync(file));
  });
  samples.listen(SAMPLES_PORT, '127.0.0.1');
  return samples;
}

let server = null;
async function ensureServer() {
  const up = async () => {
    try {
      return (await fetch(ORIGIN)).ok;
    } catch {
      return false;
    }
  };
  if (await up()) return;
  server = spawn(process.platform === 'win32' ? 'npm.cmd' : 'npm', devServerArgs(ORIGIN), { cwd: ROOT, stdio: 'ignore', shell: process.platform === 'win32' });
  for (let i = 0; i < 150 && !(await up()); i++) await sleep(200);
  if (!(await up())) throw new Error('the dev server did not start');
}

async function main() {
  await assertPortsFree({ 'Chrome debug port (VERIFY_UI_DEBUG_PORT)': DEBUG_PORT, 'samples port (VERIFY_UI_SAMPLES_PORT)': SAMPLES_PORT });
  await ensureServer();
  const samples = serveSamples();
  let profile = null;
  let chrome = null;
  let ws = null;
  const profiles = new Set();
  const countedProfiles = new Set();
  let downloadsCaught = 0;
  let downloadsReported = false;
  let samplesClosed = false;
  let cleaned = false;
  const pending = new Map();
  let nextId = 0;
  let errors = [];
  let dialogs = [];
  /** The main-frame navigations since the job began: none is expected (no script reloads the page), so one means something outside the script left the page — a hot update of the dev server, most likely. */
  let navigations = [];
  let jobShots = null;

  const startChrome = () => {
    profile = mkdtempSync(join(tmpdir(), '3db-verify-'));
    profiles.add(profile);
    chrome = spawn(
      findBrowser(),
      [`--remote-debugging-port=${DEBUG_PORT}`, `--user-data-dir=${profile}`, '--headless=new', '--no-first-run', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--window-size=1280,720', 'about:blank'],
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    // kept for a dropped connection to say why (the pipe must be read, or a talkative browser blocks on it)
    const child = chrome;
    child.stderrTail = '';
    child.stderr.on('data', (data) => (child.stderrTail = (child.stderrTail + data).slice(-4000)));
    child.once('exit', (code, signal) => (child.ended = `code=${code} signal=${signal} at ${new Date().toISOString()}`));
  };
  /** Said once for a connection that drops by itself: what the socket reported and what became of the browser. */
  let closing = false;
  const reportDrop = (event, child) => {
    if (closing) return;
    const at = new Date().toISOString();
    setTimeout(() => {
      console.log(`DISCONNECT at ${at}: code=${event.code} reason=${JSON.stringify(event.reason)} clean=${event.wasClean}`);
      console.log(`DISCONNECT browser pid=${child.pid} ${child.ended ? `ended ${child.ended}` : 'still running'}`);
      console.log(`DISCONNECT browser stderr tail:\n${child.stderrTail}`);
    }, 1000);
  };
  const countDownloads = (folder) => {
    if (!folder || countedProfiles.has(folder)) return;
    countedProfiles.add(folder);
    try {
      const downloads = join(folder, 'downloads');
      if (existsSync(downloads)) downloadsCaught += readdirSync(downloads).length;
    } catch {
      // a profile that could not be read is reported by the removal path
    }
  };
  const reportDownloads = () => {
    if (downloadsReported) return;
    downloadsReported = true;
    if (downloadsCaught > 0) console.log(`${downloadsCaught} download(s) of the scripts kept in the run's own folder and removed with it`);
  };
  const closeSamples = () => {
    if (samplesClosed) return;
    samplesClosed = true;
    samples.close();
  };
  const stopServer = () => {
    if (!server) return;
    if (killChild(server, process.platform)) server = null;
  };
  const failPending = () => {
    for (const p of pending.values()) p.fail(new Error('the browser was replaced'));
    pending.clear();
  };
  const syncCleanup = () => {
    if (cleaned) return;
    failPending();
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try { ws.close(); } catch { /* already closed */ }
    }
    if (chrome) killChild(chrome, process.platform);
    closeSamples();
    stopServer();
    for (const folder of profiles) {
      countDownloads(folder);
      try { rmSync(folder, { recursive: true, force: true }); } catch { /* process exit cannot await a locked profile */ }
    }
    reportDownloads();
  };
  const cleanup = async () => {
    if (cleaned) return;
    failPending();
    if (chrome) {
      // the diagnosis of a drop gets its second before the browser is killed
      await sleep(1500);
      closing = true;
      await teardownBrowser({
        socket: ws,
        child: chrome,
        profile,
        port: DEBUG_PORT,
        close: closeSocket,
        kill: (child) => killChild(child, process.platform),
        waitExit: waitForChildExit,
        waitPort: waitForPortFree,
        remove: async (folder) => {
          countDownloads(folder);
          await removeDirectoryWithRetry(folder);
          profiles.delete(folder);
        },
      });
      ws = null;
      chrome = null;
      profile = null;
    }
    closeSamples();
    stopServer();
    for (const folder of profiles) {
      countDownloads(folder);
      await removeDirectoryWithRetry(folder);
      profiles.delete(folder);
    }
    cleaned = true;
    reportDownloads();
  };
  const onExit = () => syncCleanup();
  process.once('exit', onExit);

  try {
    startChrome();
    let jobsSinceLaunch = 0;
    /** Waits for the browser, opens a page and listens to it; run again for each fresh browser (`recycle`). */
    const connect = async () => {
      await waitForBrowserReady(chrome, DEBUG_PORT);
      const response = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/new?about:blank`, { method: 'PUT', signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error(`could not create the browser page: HTTP ${response.status}`);
      const target = await response.json();
      if (!target.webSocketDebuggerUrl) throw new Error('the browser page did not provide a WebSocket URL');
      const socket = new WebSocket(target.webSocketDebuggerUrl);
      ws = socket;
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('the browser WebSocket timed out while opening')), 5000);
        socket.onopen = () => { clearTimeout(timer); resolve(); };
        socket.onerror = () => { clearTimeout(timer); reject(new Error('the browser WebSocket failed to open')); };
        socket.onclose = () => { clearTimeout(timer); reject(new Error('the browser WebSocket closed before it opened')); };
      });
      socket.onmessage = (m) => {
        if (socket !== ws) return;
        const d = JSON.parse(m.data);
        if (d.id && pending.has(d.id)) {
          pending.get(d.id).done(d);
          pending.delete(d.id);
        } else if (d.method === 'Page.javascriptDialogOpening') {
          // a panel the page put up (an `alert`, or the `beforeunload` of an unsaved part) stops it dead, and calls into a stopped page never come back
          dialogs.push(d.params.message);
          send('Page.handleJavaScriptDialog', { accept: true }, 5000, socket).catch(() => {});
        } else if (d.method === 'Page.frameRequestedNavigation') {
          // only a reload: the frames a script puts in the page (about:blank, srcdoc, a sample) are first loads, and a script that follows a link is its own business
          if (d.params.reason === 'reload') navigations.push(`${d.params.reason} ${d.params.url}`);
        }
        else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
        else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description ?? d.params.exceptionDetails.text);
        else if (d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(`${d.params.entry.text} ${d.params.entry.url ?? ''}`);
        else if (d.method === 'Runtime.bindingCalled' && d.params.name === '__capture') takeShot(JSON.parse(d.params.payload), socket).catch((e) => errors.push(`screenshot: ${e.message}`));
      };
      // a socket that drops takes every unanswered call with it: say so at once instead of waiting out each deadline
      const child = chrome;
      socket.onclose = (event) => {
        if (socket !== ws) return;
        reportDrop(event, child);
        for (const p of pending.values()) p.fail(new Error('the browser connection closed before it answered'));
        pending.clear();
      };
    };
    /** The folder the screenshots of the script that runs go to (`--shots`), and what a script asked for with `await window.__shot('label')`. */
    const takeShot = async ({ n, label, dpr }, socket = ws) => {
      if (dpr) {
        await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: dpr, mobile: false }, CALL_TIMEOUT_MS, socket);
      } else if (jobShots) {
        const shot = await send('Page.captureScreenshot', { format: 'png' }, CALL_TIMEOUT_MS, socket);
        mkdirSync(jobShots, { recursive: true });
        if (shot.result?.data) writeFileSync(join(jobShots, `${String(n).padStart(2, '0')}-${String(label).replace(/[^\w.-]+/g, '_').slice(0, 80)}.png`), Buffer.from(shot.result.data, 'base64'));
      }
      await send('Runtime.evaluate', { expression: `window.__shotDone = ${n}` }, CALL_TIMEOUT_MS, socket);
    };
    const send = (method, params = {}, timeoutMs = CALL_TIMEOUT_MS, socket = ws) =>
      new Promise((res, rej) => {
        if (!socket || socket.readyState !== 1) {
          rej(new Error(`the browser connection is not open for ${method}`));
          return;
        }
        const id = ++nextId;
        const timer = setTimeout(() => {
          pending.delete(id);
          rej(new Error(`no answer to ${method} in ${Math.round(timeoutMs / 1000)}s — the browser or the page is stuck`));
        }, timeoutMs);
        pending.set(id, {
          done: (d) => {
            clearTimeout(timer);
            res(d);
          },
          fail: (e) => {
            clearTimeout(timer);
            rej(e);
          },
        });
        try {
          socket.send(JSON.stringify({ id, method, params }));
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          rej(error);
        }
      });
    const setup = async () => {
      await send('Page.enable');
      // What a script exports (a BOM's CSV, a flat pattern's DXF, a drawing's SVG …) is clicked through to a real download: the scripts read the file from
      // the blob they catch, but the browser saves it too, and left to itself a fresh profile saves into the user's own Downloads folder — a copy for every
      // run. It goes into the throw-away profile instead, which is removed with it.
      // A refused call comes back with an `error` (it is not thrown): the page-level form is the fallback, and with neither the run stops rather than litter.
      const downloads = { behavior: 'allow', downloadPath: join(profile, 'downloads') };
      if ((await send('Browser.setDownloadBehavior', downloads)).error && (await send('Page.setDownloadBehavior', downloads)).error) {
        throw new Error('the browser would not say where downloads go: stopped so as not to save into the Downloads folder');
      }
      await send('Runtime.enable');
      await send('Log.enable');
      // `window.__shot(label)` for the scripts: the page asks, this process takes the screenshot (the page cannot), and the page goes on when it is saved
      await send('Runtime.addBinding', { name: '__capture' });
      await send('Page.addScriptToEvaluateOnNewDocument', {
        source: `window.__shotN = 0; window.__shotDone = 0;
window.__samplesOrigin = 'http://127.0.0.1:${SAMPLES_PORT}/';
window.__samplesFiles = ${JSON.stringify(readdirSync(join(ROOT, 'tests', 'fixtures', 'step')))};
window.__shot = async (label) => { const n = ++window.__shotN; window.__capture(JSON.stringify({ n, label })); for (let i = 0; i < 600 && window.__shotDone < n; i++) await new Promise((r) => setTimeout(r, 25)); };
window.__setDpr = async (dpr) => { const n = ++window.__shotN; window.__capture(JSON.stringify({ n, dpr })); for (let i = 0; i < 600 && window.__shotDone < n; i++) await new Promise((r) => setTimeout(r, 25)); };`,
      });
      await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
      await send('Emulation.setFocusEmulationEnabled', { enabled: true }); // a headless page is not the focused window: without this a field never gets or loses focus (blur, autofocus)
    };
    const launch = async () => {
      errors = [];
      dialogs = [];
      jobShots = null;
      await connect();
      await setup();
      jobsSinceLaunch = 0;
    };
    /** A fresh browser and profile: the old one is closed and killed first, its port and folder are free before the next starts. */
    const recycle = async () => {
      failPending();
      closing = true;
      await teardownBrowser({
        socket: ws,
        child: chrome,
        profile,
        port: DEBUG_PORT,
        close: closeSocket,
        kill: (child) => killChild(child, process.platform),
        waitExit: waitForChildExit,
        waitPort: waitForPortFree,
        remove: async (folder) => {
          countDownloads(folder);
          await removeDirectoryWithRetry(folder);
          profiles.delete(folder);
        },
      });
      ws = null;
      chrome = null;
      profile = null;
      startChrome();
      await launch();
      closing = false;
    };
    await launch();
    const evaluate = async (expression) => {
      // the browser itself ends a script that runs past EVAL_TIMEOUT_MS and says so; our call is given a margin past that, so only a renderer
      // that cannot answer at all ever reaches the deadline
      const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, timeout: EVAL_TIMEOUT_MS }, EVAL_TIMEOUT_MS + 60_000);
      return r.result?.exceptionDetails ? { error: r.result.exceptionDetails.exception?.description ?? r.result.exceptionDetails.text } : { value: r.result?.result?.value };
    };
    /** A fresh load of the page; the browser storage is emptied only when `clear` (a script that runs in two loads, like the recovery one, needs what the first left). */
    const navigateWithRetry = async (url, tries = 2) => {
      for (let i = 0; i < tries; i++) {
        try { await send('Page.navigate', { url }); return; }
        catch (e) { if (i === tries - 1) throw e; await sleep(2000); }
      }
    };
    const freshPage = async (clear = true) => {
      await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 720, deviceScaleFactor: 1, mobile: false });
      await navigateWithRetry('about:blank');
      await sleep(300);
      if (clear) await send('Storage.clearDataForOrigin', { origin: ORIGIN, storageTypes: 'all' });
      await navigateWithRetry(`${ORIGIN}/`);
      await sleep(1500);
      for (let i = 0; i < 100 && !((await evaluate('document.querySelectorAll("canvas").length')).value >= 1); i++) await sleep(200);
      await sleep(2500);
    };
    /** Where a script's result says it failed: a `pass: false`, a non-empty `failed`; a part it left out (`skipped`) is no pass either. */
    const failures = (value, known = []) => {
      const bad = [];
      const walk = (x, path) => {
        if (x === null || typeof x !== 'object') return;
        const before = bad.length;
        if (typeof x.knownIssue === 'string') known.push(x.knownIssue); // a defect that is written down: listed at every run, not a failure
        for (const [k, v] of Object.entries(x)) walk(v, `${path}.${k}`);
        // the innermost object that says `pass: false` is the one to show: what it holds is the reason
        if (x.pass === false && bad.length === before) bad.push(`${path || '(result)'} ${JSON.stringify(x).slice(0, 400)}`);
        if (x.skipped) bad.push(`${path}.skipped = ${String(x.skipped).slice(0, 100)}`);
        if (Array.isArray(x.failed) && x.failed.length > 0) bad.push(`${path}.failed = ${JSON.stringify(x.failed).slice(0, 120)}`);
      };
      walk(value, '');
      return bad;
    };

    const cachedByFile = new Map();
    if (checkpointFile && existsSync(checkpointFile)) {
      for (const line of readFileSync(checkpointFile, 'utf8').split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const row = JSON.parse(line);
          if (!cachedByFile.has(row.file)) cachedByFile.set(row.file, new Map());
          cachedByFile.get(row.file).set(row.call, row);
        } catch {
          // ignore a truncated trailing line if a previous run was interrupted mid-write
        }
      }
    }

    const results = [];
    for (const { file, calls } of uiJobs(join(ROOT, 'tests', 'e2e'), only)) {
      if (calls.length === 0) {
        results.push({ file, call: '-', status: 'NO ENTRY', detail: 'no `await __x.run();` line in the header' });
        continue;
      }
      if (checkpointFile) {
        const prev = cachedByFile.get(file);
        if (prev && calls.every((c) => { const r = prev.get(c); return r && (r.status === 'PASS' || r.status === 'KNOWN'); })) {
          for (const c of calls) {
            const r = prev.get(c);
            results.push(r);
            console.log(`RESUME   ${file} ${c}  ${r.seconds}s (cached ${r.status})`);
          }
          continue;
        }
      }
      if (shouldRecycle(jobsSinceLaunch, RECYCLE_EVERY)) {
        // between files, never inside a script that runs in several loads and needs what the first left in the browser storage
        console.log(`RECYCLE  fresh browser after ${jobsSinceLaunch} job(s)`);
        await recycle();
      }
      const fileRows = [];
      for (const [k, call] of calls.entries()) {
        // read before the fresh page: a panel dismissed while loading this one belongs to the row being started, not to the one before it
        const dialogsBefore = dialogs.length;
        await freshPage(k === 0);
        errors = [];
        navigations = [];
        jobShots = shotsDir ? join(shotsDir, file.replace(/\.js$/, ''), call.replace(/\W+/g, '_')) : null;
        if (jobShots) rmSync(jobShots, { recursive: true, force: true }); // what an earlier run left
        const started = Date.now();
        const row = { file, call, status: 'PASS', detail: '' };
        const imported = await evaluate(`import('/@fs/${ROOT.replaceAll('\\', '/')}/tests/e2e/${file}?' + Date.now()).then(() => new Promise((r) => setTimeout(r, 1500))).then(() => 'ok')`);
        if (imported.error) Object.assign(row, { status: 'ERROR', detail: `import: ${imported.error.split('\n')[0]}` });
        else {
          const ran = await evaluate(`(async () => JSON.stringify(await ${call}(), (k, x) => (typeof x === 'string' && x.length > 2000 ? x.slice(0, 2000) : x)))()`);
          if (ran.error) Object.assign(row, { status: 'ERROR', detail: ran.error.split('\n')[0] });
          else {
            let value = ran.value;
            try {
              value = JSON.parse(ran.value);
            } catch {
              // not JSON: a plain return value
            }
            const known = [];
            const bad = failures(value, known);
            if (value && typeof value === 'object' && value.metrics) row.metrics = value.metrics;
            if (bad.length > 0) Object.assign(row, { status: 'FAIL', detail: bad.slice(0, 3).join('; ') });
            else if (known.length > 0) Object.assign(row, { status: 'KNOWN', detail: `known: ${known.join(' | ')}`, known });
          }
        }
        const logged = errors.filter((e) => !IGNORED_ERRORS.some((re) => re.test(e)));
        if (navigations.length > 0) {
          // the page was left while the script ran (no script reloads it): what the script saw is not one page's run, so the row cannot stand as a pass
          Object.assign(row, { status: 'FAIL', detail: `the page was reloaded ${navigations.length} time(s) while the script ran (${navigations[0].slice(0, 80)}): a hot update of the dev server, most likely; the result is void, run it again${row.detail ? '; ' + row.detail : ''}` });
        }
        if (logged.length > 0) {
          row.consoleErrors = logged.slice(0, 3);
          if (row.status === 'PASS') Object.assign(row, { status: 'CONSOLE', detail: `${logged.length} console error(s): ${logged[0].slice(0, 120)}` });
        }
        row.seconds = Math.round((Date.now() - started) / 100) / 10;
        const jobDialogs = dialogs.slice(dialogsBefore);
        if (jobDialogs.length > 0) {
          // the page put a panel up and it was dismissed: the run went on, but say so — it means something left the app mid-something
          row.dialogs = jobDialogs.slice(0, 3);
          row.detail = `${row.detail}${row.detail ? ' ' : ''}(${jobDialogs.length} dialog(s) dismissed: ${jobDialogs[0].slice(0, 80)})`;
        }
        if (jobShots) {
          const shot = await send('Page.captureScreenshot', { format: 'png' });
          mkdirSync(jobShots, { recursive: true });
          if (shot.result?.data) writeFileSync(join(jobShots, '99-end.png'), Buffer.from(shot.result.data, 'base64'));
        }
        results.push(row);
        fileRows.push(row);
        jobsSinceLaunch += 1;
        console.log(`${row.status.padEnd(8)} ${file} ${call}  ${row.seconds}s${row.detail ? `  ${row.detail}` : ''}`);
      }
      if (checkpointFile && fileRows.length > 0) {
        mkdirSync(dirname(resolve(checkpointFile)), { recursive: true });
        appendFileSync(checkpointFile, fileRows.map((r) => JSON.stringify(r)).join('\n') + '\n');
      }
    }
    await closeSocket(ws);
    ws = null;

    const count = (s) => results.filter((r) => r.status === s).length;
    console.log(`\n${count('PASS')} of ${results.length} pass; ${count('KNOWN')} pass with a known defect written down; ${results.length - count('PASS') - count('KNOWN')} do not.`);
    if (jsonFile) {
      mkdirSync(dirname(resolve(jsonFile)), { recursive: true });
      writeFileSync(jsonFile, JSON.stringify(results, null, 1));
    }
    process.exitCode = results.every((r) => r.status === 'PASS' || r.status === 'KNOWN') ? 0 : 1;
  } finally {
    try {
      await cleanup();
      process.off('exit', onExit);
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
  }
}

main()
  .then(() => process.exit(process.exitCode ?? 0))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
