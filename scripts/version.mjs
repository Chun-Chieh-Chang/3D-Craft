/**
 * The app's version, kept in one place and written to the others (docs/versioning.md).
 *
 *   node scripts/version.mjs check            the four places agree (lint:repo runs this too)
 *   node scripts/version.mjs bump <patch|minor|major> [--dry-run]
 *                                             a clean tree only: writes the next version everywhere, commits it and tags it v<version>; pushes nothing
 *
 * The source is `apps/desktop/src-tauri/tauri.conf.json` (the build and the page read it); `Cargo.toml`, `Cargo.lock` and the MCP server's `VERSION` are
 * written by `bump` and checked by `check`. A version is three whole numbers; anything else is refused, not rounded or guessed.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;

/** Where the version is written: the file, and the one place in it (a pattern with the version as its second group). */
export const PLACES = [
  { file: 'apps/desktop/src-tauri/tauri.conf.json', pattern: /^(\s*"version":\s*")([^"]*)(",?)/m },
  { file: 'apps/desktop/src-tauri/Cargo.toml', pattern: /^(\[package\][^[]*?^version = ")([^"]*)(")/ms },
  { file: 'apps/desktop/src-tauri/Cargo.lock', pattern: /^(\[\[package\]\]\r?\nname = "desktop"\r?\nversion = ")([^"]*)(")/m },
  { file: 'apps/mcp/src/main.ts', pattern: /^(const VERSION = ')([^']*)(';)/m },
];

const everywhere = (pattern) => new RegExp(pattern.source, pattern.flags + 'g');

/** The version each place holds (null: not found there, or found more than once, which would leave it unclear which one counts). */
export function readVersions(root = ROOT) {
  return PLACES.map(({ file, pattern }) => {
    const all = [...readFileSync(join(root, file), 'utf8').matchAll(everywhere(pattern))];
    return { file, version: all.length === 1 ? all[0][2] : null, found: all.length };
  });
}

/** What is wrong: a place not found, a version that is not x.y.z, or places that disagree with the source (the first). */
export function versionProblems(root = ROOT) {
  const found = readVersions(root);
  const problems = [];
  for (const { file, version, found: n } of found) {
    if (version === null) problems.push(n === 0 ? `version: not found in ${file}` : `version: ${file} holds it in ${n} places, not one`);
    else if (!SEMVER.test(version)) problems.push(`version: ${file} has "${version}", not x.y.z`);
  }
  const source = found[0].version;
  for (const { file, version } of found.slice(1)) if (version !== null && version !== source) problems.push(`version: ${file} has ${version}, ${found[0].file} has ${source}; run node scripts/version.mjs bump, or set them alike`);
  return problems;
}

/** The version after `kind` of `version`. */
export function bumped(version, kind) {
  const m = SEMVER.exec(version);
  if (!m) throw new Error(`version: "${version}" is not x.y.z`);
  const [major, minor, patch] = m.slice(1).map(Number);
  if (kind === 'major') return `${major + 1}.0.0`;
  if (kind === 'minor') return `${major}.${minor + 1}.0`;
  if (kind === 'patch') return `${major}.${minor}.${patch + 1}`;
  throw new Error(`version: the bump is patch, minor or major, not "${kind}"`);
}

/** Writes `next` to every place (each must be found exactly once). */
export function writeVersion(root, next) {
  if (!SEMVER.test(next)) throw new Error(`version: "${next}" is not x.y.z`);
  for (const { file, pattern } of PLACES) {
    const path = join(root, file);
    const text = readFileSync(path, 'utf8');
    if ((text.match(everywhere(pattern)) ?? []).length !== 1) throw new Error(`version: ${file} must hold the version in exactly one place`);
    writeFileSync(path, text.replace(pattern, (_, a, _v, c) => `${a}${next}${c}`));
  }
}

const git = (...args) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();

function bump(kind, dryRun) {
  const problems = versionProblems();
  if (problems.length) throw new Error(problems.join('\n'));
  const now = readVersions()[0].version;
  const next = bumped(now, kind);
  if (dryRun) return console.log(`${now} → ${next} (dry run: nothing written)`);
  if (git('status', '--porcelain')) throw new Error('version: commit or set aside your changes first; a release is made from a clean tree');
  if (git('tag', '--list', `v${next}`)) throw new Error(`version: the tag v${next} is there already`);
  writeVersion(ROOT, next);
  const after = versionProblems();
  if (after.length) throw new Error(after.join('\n'));
  git('add', ...PLACES.map((p) => p.file));
  git('commit', '-m', `chore(desktop): bump the desktop app to ${next}`);
  git('tag', '-a', `v${next}`, '-m', `3D-Builder ${next}`);
  console.log(`${now} → ${next}: committed and tagged v${next}. Push both when the release is ready:\n  git push origin HEAD v${next}`);
}

function main() {
  const [command, arg] = process.argv.slice(2);
  if (command === 'check') {
    const problems = versionProblems();
    if (problems.length) throw new Error(problems.join('\n'));
    return console.log(`Version OK: ${readVersions()[0].version} in ${PLACES.length} places`);
  }
  if (command === 'bump') return bump(arg, process.argv.includes('--dry-run'));
  throw new Error('usage: node scripts/version.mjs check | bump <patch|minor|major> [--dry-run]');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
