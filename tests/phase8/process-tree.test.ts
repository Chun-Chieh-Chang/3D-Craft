/**
 * tests/support/processTree.ts: no process is left of a child, however it or the test that started it ends. The processes here loop without ever
 * returning to their event loop, as a WASM loop does, so only being killed ends them. On Windows the tree is stopped by taskkill, and only that is tested.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { killTree, spawnNodeTree } from '../support/processTree';

const HELPER = pathToFileURL(resolve(import.meta.dirname, '../support/processTree.ts')).href;
let dir: string;
let pidFile: string;

/** Writes its pid down, then loops for ever. */
const LOOP = `require('fs').writeFileSync(process.argv[1], String(process.pid)); for (;;);`;
/** Starts LOOP as vitest starts its worker, and then waits or ends. */
const parent = (then: 'wait' | 'end') =>
  ['-e', `const c = require('child_process').spawn(process.execPath, ['-e', ${JSON.stringify(LOOP)}, '--', process.argv[1]], { stdio: 'ignore' });
   ${then === 'end' ? `setInterval(() => require('fs').existsSync(process.argv[1]) && process.exit(0), 20);` : ''}`, '--', pidFile];

const running = (pid: number) => {
  try {
    process.kill(pid, 0);
  } catch {
    return false;
  }
  // killed but not yet collected by init: ended all the same
  return !(existsSync(`/proc/${pid}/stat`) && / Z /.test(readFileSync(`/proc/${pid}/stat`, 'utf8')));
};
async function until(what: string, ok: () => boolean): Promise<void> {
  for (const end = Date.now() + 20_000; !ok(); await new Promise((r) => setTimeout(r, 20))) if (Date.now() > end) throw new Error(`waited 20 s: ${what}`);
}
const looping = async () => {
  await until('the looping process starts', () => existsSync(pidFile) && readFileSync(pidFile, 'utf8') !== '');
  return Number(readFileSync(pidFile, 'utf8'));
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), '3dc-tree-'));
  pidFile = join(dir, 'pid');
});
afterEach(() => {
  // a failed test must not leave what it is about
  const pid = existsSync(pidFile) ? Number(readFileSync(pidFile, 'utf8')) : 0;
  if (pid && running(pid)) process.kill(pid, 'SIGKILL');
  rmSync(dir, { recursive: true, force: true });
});

it('killTree ends what the child started, and may be called again', async () => {
  const child = spawnNodeTree(parent('wait'));
  const exited = new Promise((r) => child.on('exit', r));
  const pid = await looping();
  expect(running(pid)).toBe(true);
  killTree(child);
  await exited;
  await until('the looping process ends', () => !running(pid));
  killTree(child);
});

it.runIf(process.platform !== 'win32')('a child that ends by itself leaves nothing running', async () => {
  const child = spawnNodeTree(parent('end'));
  const exited = new Promise((r) => child.on('exit', r));
  const pid = await looping();
  await exited;
  await until('the looping process ends', () => !running(pid));
});

it.runIf(process.platform !== 'win32').each(['SIGKILL', 'SIGTERM', 'SIGINT'] as const)('the tree ends when the process that started it is ended by %s', async (signal) => {
  const script = join(dir, 'owner.mjs');
  writeFileSync(script, `import { spawnNodeTree } from ${JSON.stringify(HELPER)}; spawnNodeTree(${JSON.stringify(parent('wait'))});`);
  const owner = spawn(process.execPath, [script], { stdio: 'ignore' });
  const pid = await looping();
  expect(running(pid)).toBe(true);
  owner.kill(signal);
  await until('the looping process ends', () => !running(pid));
});
