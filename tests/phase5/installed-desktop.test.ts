// The release workflow opens the installed program and judges what its page shows (scripts/verify-installed-desktop.mjs). Every way it can fail to
// start must be told, or the step would be green for a window that shows nothing.
import { describe, expect, it } from 'vitest';
import { startProblems, verifyInstalledDesktop } from '../../scripts/verify-installed-desktop.mjs';

const started = { origin: 'http://tauri.localhost', version: 'v0.1.0+0467f586', overlay: null, canvas: { width: 1080, height: 764 }, kernelMs: 2952 };

describe('the installed desktop program starts', () => {
  it('a started page has no problem, at its release tag or after it', () => {
    expect(startProblems(started, '0.1.0')).toEqual([]);
    expect(startProblems({ ...started, version: 'v0.1.0' }, '0.1.0')).toEqual([]);
  });

  it.each([
    ['a dev server’s page', { origin: 'http://127.0.0.1:5391' }, /not the one in the program/],
    ['another version', { version: 'v0.12.0+0467f586' }, /not v0\.1\.0/],
    ['a version that only begins alike', { version: 'v0.1.01' }, /not v0\.1\.0/],
    ['no version', { version: null }, /not v0\.1\.0/],
    ['still loading, or the kernel failed', { overlay: '幾何核心載入失敗：x' }, /幾何核心載入失敗/],
    ['no canvas', { canvas: null }, /no 3D canvas/],
    ['an empty canvas', { canvas: { width: 0, height: 0 } }, /no 3D canvas/],
    ['no kernel', { kernelMs: null }, /kernel/],
  ])('%s is told', (_, wrong, why) => {
    const problems = startProblems({ ...started, ...wrong }, '0.1.0');
    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(why);
  });

  it('a program that closes at once, or is not there, fails without waiting for the deadline', async () => {
    await expect(verifyInstalledDesktop(process.execPath, '0.1.0')).rejects.toThrow(/closed by itself|not started/);
    await expect(verifyInstalledDesktop('no-such-program.exe', '0.1.0')).rejects.toThrow(/closed by itself/);
  }, 20_000);
});
