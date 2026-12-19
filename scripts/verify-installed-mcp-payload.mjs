/**
 * Compares the MCP payload of an installed desktop build with the payload the release pipeline staged, file by file and byte by
 * byte. The installer is the delivery form; the staging directory is the source of truth for what it must contain.
 *
 * Usage: node scripts/verify-installed-mcp-payload.mjs <installed-dir> [staged-dir] [report.json]
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, readdir, stat, writeFile, mkdir } from 'node:fs/promises';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export async function listFiles(root) {
  const files = [];
  const walk = async (dir) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path);
      else if (entry.isFile()) files.push(path);
    }
  };
  await walk(root);
  return files;
}

const digest = async (path) => createHash('sha256').update(await readFile(path)).digest('hex');

/** Files the installed copy lacks, files it adds, and files whose bytes differ. */
export async function compareTrees(installedDir, stagedDir) {
  const [installedFiles, stagedFiles] = await Promise.all([listFiles(installedDir), listFiles(stagedDir)]);
  const relativeOf = (root, path) => relative(root, path).split(sep).join('/');
  const installed = new Map(installedFiles.map((path) => [relativeOf(installedDir, path), path]));
  const staged = new Map(stagedFiles.map((path) => [relativeOf(stagedDir, path), path]));
  const missing = [];
  const extra = [];
  const differing = [];
  for (const [name, path] of staged) {
    const counterpart = installed.get(name);
    if (!counterpart) { missing.push(name); continue; }
    if (await digest(path) !== await digest(counterpart)) differing.push(name);
  }
  for (const name of installed.keys()) if (!staged.has(name)) extra.push(name);
  return { missing: missing.sort(), extra: extra.sort(), differing: differing.sort(), files: staged.size };
}

const [installedArg, stagedArg, reportArg] = process.argv.slice(2);

export async function verifyInstalledPayload(installedDir, stagedDir, reportPath = null) {
  const info = await stat(installedDir);
  assert.ok(info.isDirectory(), `${installedDir} is not a directory`);
  const result = await compareTrees(join(installedDir, 'mcp'), stagedDir);
  const problems = [
    ...result.missing.map((name) => `missing in the installation: ${name}`),
    ...result.extra.map((name) => `not in the staged payload: ${name}`),
    ...result.differing.map((name) => `different bytes: ${name}`),
  ];
  const report = { installedDir, stagedDir, files: result.files, missing: result.missing, extra: result.extra, differing: result.differing, ok: problems.length === 0 };
  if (reportPath) {
    await mkdir(resolve(reportPath, '..'), { recursive: true });
    await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
  }
  return { report, problems };
}

async function main() {
  assert.ok(installedArg, 'Usage: node scripts/verify-installed-mcp-payload.mjs <installed-dir> [staged-dir] [report.json]');
  const { report, problems } = await verifyInstalledPayload(resolve(installedArg), resolve(stagedArg ?? 'apps/desktop/src-tauri/resources/mcp'), reportArg ? resolve(reportArg) : null);
  console.log(JSON.stringify({ ok: report.ok, files: report.files, missing: report.missing.length, extra: report.extra.length, differing: report.differing.length }));
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
