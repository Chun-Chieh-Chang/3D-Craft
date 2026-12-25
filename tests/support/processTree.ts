/**
 * A child process that is stopped together with everything it started. `child.kill()` ends one process only: of a child `vitest run` it leaves the
 * worker (forks.js), and one looping in WASM then keeps a CPU core for ever.
 *
 * Windows: started directly, stopped with `taskkill /T`. Elsewhere: in a process group of its own, stopped as a group. Such a group no longer gets the
 * terminal's Ctrl-C, and a killed test worker runs no cleanup, so the group is led by a small process that holds a pipe from us: the system closes the
 * pipe however we end, and the leader then kills the group. It does so too when the child ends by itself, so nothing the child started is left.
 */
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';

const LEADER = `
const end = () => process.kill(0, 'SIGKILL');
process.stdin.on('end', end).on('error', end).resume();
require('node:child_process').spawn(process.execPath, process.argv.slice(1), { stdio: 'ignore' }).on('exit', end).on('error', end);
`;

/** Runs `node <args>` with its output ignored. Its exit code means nothing outside Windows: the leader ends by killing its own group. */
export function spawnNodeTree(args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv } = {}): ChildProcess {
  if (process.platform === 'win32') return spawn(process.execPath, args, { ...options, stdio: 'ignore' });
  return spawn(process.execPath, ['-e', LEADER, '--', ...args], { ...options, stdio: ['pipe', 'ignore', 'ignore'], detached: true });
}

/** Stops a child of `spawnNodeTree` and everything it started; nothing happens if it has ended. */
export function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ESRCH') throw e; // ended just now
  }
}
