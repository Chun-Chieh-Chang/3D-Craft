/**
 * Opens an installed desktop.exe and checks that the program really starts: its own page (not a dev server's), the version it shows, the 3D
 * canvas, and the geometry kernel loaded with no error. The window opens and closes. The file version of an exe says nothing about any of this.
 *
 *   node scripts/verify-installed-desktop.mjs <desktop.exe> <x.y.z> [report.json] [port]
 *
 * The page is read over WebView2's debugging port, asked for in the environment. Run as an administrator (a GitHub runner), WebView2 does not take that
 * from the environment or HKCU, only from the machine's policy; the release workflow sets the policy for `port` and removes it afterwards.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const START_MS = 90_000;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** What is wrong with a page's state (empty: it started). `version` is x.y.z; the page may add how far the build is from its release tag. */
export function startProblems(state, version) {
  const problems = [];
  if (state.origin !== 'http://tauri.localhost') problems.push(`the page is ${state.origin}, not the one in the program`);
  if (state.version !== `v${version}` && !state.version?.startsWith(`v${version}+`)) problems.push(`it shows version ${state.version}, not v${version}`);
  if (state.overlay !== null) problems.push(`still on the loading screen: ${state.overlay}`);
  if (!(state.canvas?.width > 0 && state.canvas.height > 0)) problems.push('no 3D canvas');
  if (!(state.kernelMs > 0)) problems.push('the geometry kernel is not reported as loaded');
  return problems;
}

/** Runs in the page. A release build has no `__store`, so this is what a person sees. */
function readState() {
  // only looked at: asking a canvas for its context would make one before the program does
  const canvas = document.querySelector('canvas');
  const loaded = /(?:核心|kernel)\D*(\d+)\s*ms/i.exec(document.body.innerText);
  return {
    origin: location.origin,
    version: document.querySelector('[data-app-version]')?.textContent ?? null,
    overlay: document.querySelector('.boot-overlay')?.textContent ?? null,
    canvas: canvas ? { width: canvas.width, height: canvas.height } : null,
    kernelMs: loaded ? Number(loaded[1]) : null,
  };
}

const freePort = () => new Promise((res, rej) => {
  const server = createServer().once('error', rej).listen(0, '127.0.0.1', () => {
    const { port } = server.address();
    server.close(() => res(port));
  });
});

/** Opens the program, waits until it has started, gives `use` what it needs to work in the page (CDP `send`, the events, the state), and closes it. */
export async function withInstalledDesktop(exe, version, debugPort, use) {
  const port = debugPort ?? (await freePort());
  const profile = mkdtempSync(join(tmpdir(), '3d-craft-start-'));
  const env = { ...process.env, WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`, WEBVIEW2_USER_DATA_FOLDER: profile };
  const child = spawn(exe, [], { env, cwd: dirname(exe), stdio: 'ignore' });
  let failure = null;
  child.on('error', (e) => (failure = e.message));
  const errors = [];
  const events = [];
  let state = null;
  let ws;
  let id = 0;
  const waiting = new Map();
  const send = (method, params = {}) => new Promise((res, rej) => {
    const mine = ++id;
    const timer = setTimeout(() => { waiting.delete(mine); rej(new Error(`${method}: no answer in 20 s`)); }, 20_000);
    waiting.set(mine, (m) => { clearTimeout(timer); m.error ? rej(new Error(m.error.message)) : res(m.result); });
    ws.send(JSON.stringify({ id: mine, method, params }));
  });
  try {
    const end = Date.now() + START_MS;
    while (true) {
      if (failure || child.exitCode !== null) throw new Error(`the program closed by itself (${failure ?? `exit code ${child.exitCode}`})`);
      if (Date.now() > end) throw new Error(`not started after ${START_MS / 1000} s: ${state ? startProblems(state, version).join('; ') : `no page to read on port ${port} (as an administrator the port must be set by policy)`}`);
      if (!ws) {
        const page = await fetch(`http://127.0.0.1:${port}/json`).then((r) => r.json()).then((l) => l.find((p) => p.type === 'page' && p.url.startsWith('http')), () => null);
        if (page) {
          const socket = new WebSocket(page.webSocketDebuggerUrl);
          await new Promise((res, rej) => { socket.onopen = res; socket.onerror = () => rej(new Error('the page cannot be inspected')); });
          socket.onmessage = ({ data }) => {
            const m = JSON.parse(data);
            if (m.id) { waiting.get(m.id)?.(m); waiting.delete(m.id); }
            else events.push(m);
            if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.exception?.description ?? m.params.exceptionDetails.text);
          };
          ws = socket;
          await send('Runtime.enable');
        }
      } else {
        const { result } = await send('Runtime.evaluate', { expression: `(${readState})()`, returnByValue: true });
        if (result.value) state = result.value;
        if (state && startProblems(state, version).length === 0) break;
      }
      await sleep(250);
    }
    const result = await use({ send, events, state });
    assert.deepEqual(errors, [], 'the page threw errors');
    return result;
  } finally {
    ws?.close();
    // with its WebView2 processes, or the uninstaller would find files in use
    if (child.pid && child.exitCode === null) try { execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' }); } catch { /* gone already */ }
    for (let t = 0; t < 20; t++) {
      try { rmSync(profile, { recursive: true, force: true }); break; } catch { await sleep(250); }
    }
  }
}

export const verifyInstalledDesktop = (exe, version, debugPort = null) => withInstalledDesktop(exe, version, debugPort, async ({ state }) => state);

async function main() {
  const [exe, version, reportPath, portArg] = process.argv.slice(2);
  assert.ok(exe && /^\d+\.\d+\.\d+$/.test(version ?? ''), 'Usage: node scripts/verify-installed-desktop.mjs <desktop.exe> <x.y.z> [report.json] [port]');
  const port = portArg === undefined ? null : Number(portArg);
  assert.ok(port === null || (Number.isInteger(port) && port > 1023 && port < 65536), `not a port: ${portArg}`);
  const report = { exe: resolve(exe), version, ok: false };
  try {
    report.state = await verifyInstalledDesktop(report.exe, version, port);
    report.ok = true;
  } catch (error) {
    report.error = error.message;
    process.exitCode = 1;
  }
  if (reportPath) {
    mkdirSync(dirname(resolve(reportPath)), { recursive: true });
    writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  }
  console.log(JSON.stringify(report));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
