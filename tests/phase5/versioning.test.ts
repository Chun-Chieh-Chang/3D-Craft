/**
 * The version rule (docs/versioning.md): one version, written by `scripts/version.mjs bump` to every place and checked by `lint:repo`; and the label the
 * app shows, which says how far a build is from its release (`apps/web/dev/appVersion.ts`).
 */
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { gitFacts, versionLabel } from '../../apps/web/dev/appVersion.ts';
// @ts-expect-error Node maintenance scripts expose plain ESM without declaration files.
import { PLACES, bumped, readVersions, versionProblems, writeVersion } from '../../scripts/version.mjs';

const ROOT = resolve(import.meta.dirname, '../..');

describe('the label the app shows', () => {
  const at = (describe: string | null, dirty = false, commit: string | null = '9b80d3b6') => versionLabel('0.8.0', { describe, commit, dirty });
  it('a build of exactly its release tag shows the version as it is', () => {
    expect(at('v0.8.0-0-g9b80d3b6')).toBe('0.8.0');
  });
  it('any other build says how far it is from the release, and at which commit', () => {
    expect(at('v0.8.0-34-g9b80d3b6')).toBe('0.8.0+34.9b80d3b6');
    // the release tag with changes not committed is not the release (a package built from them once passed for 0.4.0)
    expect(at('v0.8.0-0-g9b80d3b6-dirty', true)).toBe('0.8.0+0.9b80d3b6.dirty');
    expect(at('v0.8.0-34-g9b80d3b6-dirty', true)).toBe('0.8.0+34.9b80d3b6.dirty');
  });
  it('a distance from another version\'s tag means nothing: only the commit', () => {
    expect(at('v0.7.1-50-g9b80d3b6')).toBe('0.8.0+9b80d3b6');
    expect(at(null)).toBe('0.8.0+9b80d3b6');
    expect(at(null, true)).toBe('0.8.0+9b80d3b6.dirty');
  });
  it('without git it says it does not know', () => {
    expect(at(null, false, null)).toBe('0.8.0+unknown');
  });
  it('this checkout: a commit of 8 hex digits, and a label that starts with the configured version', () => {
    const facts = gitFacts(ROOT);
    expect(facts.commit).toMatch(/^[0-9a-f]{8}$/);
    const version = JSON.parse(readFileSync(join(ROOT, 'apps/desktop/src-tauri/tauri.conf.json'), 'utf8')).version as string;
    expect(versionLabel(version, facts)).toMatch(new RegExp(`^${version.replaceAll('.', '\\.')}(\\+((\\d+\\.)?[0-9a-f]{8}(\\.dirty)?|unknown))?$`));
  });
});

describe('one version in every place', () => {
  let dir: string | null = null;
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = null;
  });
  /** A copy of the four files, at the same paths, to change. */
  const copy = () => {
    dir = mkdtempSync(join(tmpdir(), 'version-'));
    for (const { file } of PLACES) {
      mkdirSync(dirname(join(dir, file)), { recursive: true });
      copyFileSync(join(ROOT, file), join(dir, file));
    }
    return dir;
  };

  it('the repository agrees with itself', () => {
    expect(versionProblems(ROOT)).toEqual([]);
    const versions = readVersions(ROOT).map((v: { version: string | null }) => v.version);
    expect(new Set(versions).size).toBe(1);
    expect(versions[0]).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it('a bump writes the next version to all four places, and they agree', () => {
    const root = copy();
    writeVersion(root, '0.9.0');
    expect(readVersions(root).map((v: { version: string | null }) => v.version)).toEqual(['0.9.0', '0.9.0', '0.9.0', '0.9.0']);
    expect(versionProblems(root)).toEqual([]);
    // nothing else in the files moved
    for (const { file } of PLACES) {
      const before = readFileSync(join(ROOT, file), 'utf8').split('\n');
      const after = readFileSync(join(root, file), 'utf8').split('\n');
      expect(after.length).toBe(before.length);
      expect(before.filter((line, i) => line !== after[i]).length).toBe(1);
    }
  });

  it('a place left behind, or written twice, is named', () => {
    const root = copy();
    const mcp = join(root, 'apps/mcp/src/main.ts');
    writeFileSync(mcp, readFileSync(mcp, 'utf8').replace(/const VERSION = '[^']*';/, "const VERSION = '0.7.9';"));
    expect(versionProblems(root).join('\n')).toMatch(/apps\/mcp\/src\/main\.ts has 0\.7\.9/);
    writeFileSync(mcp, readFileSync(mcp, 'utf8') + "\nconst VERSION = '0.8.0';\n");
    expect(versionProblems(root).join('\n')).toMatch(/main\.ts holds it in 2 places/);
    expect(() => writeVersion(root, '0.9.0')).toThrow(/exactly one place/);
  });

  it('the next version: patch, minor, major; anything else is refused, not rounded', () => {
    expect(bumped('0.8.0', 'patch')).toBe('0.8.1');
    expect(bumped('0.8.3', 'minor')).toBe('0.9.0');
    expect(bumped('0.9.4', 'major')).toBe('1.0.0');
    expect(bumped('0.9.9', 'minor')).toBe('0.10.0');
    for (const bad of ['0.8', '01.2.3', '1.2.3-rc1', '1.2.3.4', ' 1.2.3', '']) expect(() => bumped(bad, 'patch')).toThrow();
    for (const kind of ['banana', '', 'Minor', undefined]) expect(() => bumped('0.8.0', kind as string)).toThrow();
    expect(() => writeVersion(copy(), '0.9')).toThrow();
  });
});
