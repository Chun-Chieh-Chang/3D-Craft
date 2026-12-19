/**
 * The installed sidecar is the delivery form of the staged payload: the installer may not carry a file the
 * staging produced, and it may not carry a different one. The comparison is by content, not by name only.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
// @ts-expect-error a plain .mjs script, no declarations
import { compareTrees, verifyInstalledPayload } from '../../scripts/verify-installed-mcp-payload.mjs';

let root = '';
let installed = '';
let staged = '';

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'payload-'));
  installed = join(root, '3D-Builder', 'mcp');
  staged = join(root, 'staged');
  await mkdir(join(installed, 'dist'), { recursive: true });
  await mkdir(join(staged, 'dist'), { recursive: true });
  await writeFile(join(installed, 'dist', 'server.mjs'), 'same');
  await writeFile(join(staged, 'dist', 'server.mjs'), 'same');
  await writeFile(join(installed, 'node.exe'), 'runtime');
  await writeFile(join(staged, 'node.exe'), 'runtime');
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

describe('comparing the installed MCP payload with the staged one', () => {
  it('identical trees differ in nothing', async () => {
    const result = await compareTrees(installed, staged);
    expect(result).toMatchObject({ missing: [], extra: [], differing: [], files: 2 });
  });

  it('a file the installation lacks is reported as missing', async () => {
    await writeFile(join(staged, 'dist', 'dwg.mjs'), 'converter');
    const result = await compareTrees(installed, staged);
    expect(result.missing).toEqual(['dist/dwg.mjs']);
    expect(result.differing).toEqual([]);
    await rm(join(staged, 'dist', 'dwg.mjs'));
  });

  it('a file of different bytes is reported as differing', async () => {
    await writeFile(join(staged, 'dist', 'server.mjs'), 'other');
    const result = await compareTrees(installed, staged);
    expect(result.differing).toEqual(['dist/server.mjs']);
    await writeFile(join(staged, 'dist', 'server.mjs'), 'same');
  });

  it('a file the staging does not have is reported as extra', async () => {
    await writeFile(join(installed, 'stray.txt'), 'stray');
    const result = await compareTrees(installed, staged);
    expect(result.extra).toEqual(['stray.txt']);
    await rm(join(installed, 'stray.txt'));
  });

  it('the verification reads the mcp folder of the installation and writes a report', async () => {
    const reportPath = join(root, 'report.json');
    const { report, problems } = await verifyInstalledPayload(join(root, '3D-Builder'), staged, reportPath);
    expect(problems).toEqual([]);
    expect(report.ok).toBe(true);
    expect(report.files).toBe(2);
  });
});
