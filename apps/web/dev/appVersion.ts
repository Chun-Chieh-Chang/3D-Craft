/**
 * The version the app shows (docs/versioning.md). The version itself is the desktop build's (`tauri.conf.json`); a build of exactly its release tag shows
 * it as it is, `0.8.0`, and any other build says how far it is from that release, so a page or a package can never pass for the release it is not:
 * `0.8.0+34.9b80d3b6` (34 commits after `v0.8.0`, at 9b80d3b6), `.dirty` when files were changed and not committed, and only the commit when the
 * release tag is not there (a copy without tags, or a version not yet tagged). Without git at all it says so: `0.8.0+unknown`.
 */
import { execFileSync } from 'node:child_process';

/** What `git describe --tags --long --dirty --abbrev=8 --match v[0-9]*` printed (null: nothing), and the commit (null: no git). */
export interface GitFacts {
  describe: string | null;
  commit: string | null;
  dirty: boolean;
}

/** The label for `version` built from these facts. */
export function versionLabel(version: string, git: GitFacts): string {
  if (!git.commit) return `${version}+unknown`;
  const dirty = git.dirty ? '.dirty' : '';
  const m = git.describe ? /^v(.+)-(\d+)-g([0-9a-f]+)(-dirty)?$/.exec(git.describe) : null;
  // the distance only means something from this version's own tag
  if (m && m[1] === version) return Number(m[2]) === 0 && !git.dirty ? version : `${version}+${m[2]}.${git.commit}${dirty}`;
  return `${version}+${git.commit}${dirty}`;
}

function run(cwd: string, args: string[]): string | null {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

/** The facts of the working tree at `cwd`, as the build sees them. */
export function gitFacts(cwd: string): GitFacts {
  const commit = run(cwd, ['rev-parse', '--short=8', 'HEAD']);
  const describe = run(cwd, ['describe', '--tags', '--long', '--dirty', '--abbrev=8', '--match', 'v[0-9]*']);
  const status = run(cwd, ['status', '--porcelain', '--untracked-files=no']);
  return { describe, commit, dirty: status !== null };
}
