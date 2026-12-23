import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The desktop shell's permissions (ADR 1007). With an app manifest declared in build.rs, Tauri checks every custom command against the
 * capabilities, so a command missing from the manifest or the capability is refused at run time, in the shell only (no other test runs it).
 * These checks read the three sources and demand that they name the same commands, and that the content security policy keeps the
 * properties the ADR relies on.
 */

const root = join(import.meta.dirname, '..', '..', 'apps', 'desktop', 'src-tauri');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

/** The commands `generate_handler!` registers in main.rs, with their module paths and cfg attributes taken off. */
function registered(): string[] {
  const main = read('src/main.rs');
  const m = /generate_handler!\[([\s\S]*?)\]\)/.exec(main);
  if (!m) throw new Error('generate_handler! not found in main.rs');
  return m[1]!
    .replace(/#\[[^\]]*\]/g, '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => s.split('::').pop()!);
}

/** The COMMANDS list of build.rs. */
function manifest(): string[] {
  const m = /const COMMANDS: &\[&str\] = &\[([\s\S]*?)\];/.exec(read('build.rs'));
  if (!m) throw new Error('COMMANDS not found in build.rs');
  return [...m[1]!.matchAll(/"([a-z_]+)"/g)].map((x) => x[1]!);
}

const capability = () => JSON.parse(read('capabilities/default.json')) as { windows: string[]; permissions: string[]; remote?: unknown };
const sorted = (xs: string[]) => [...xs].sort();

describe('desktop capability (ADR 1007)', () => {
  it('build.rs declares exactly the commands main.rs registers', () => {
    const reg = registered();
    expect(reg.length).toBeGreaterThan(0);
    expect(new Set(reg).size).toBe(reg.length);
    expect(sorted(manifest())).toEqual(sorted(reg));
  });

  it('the main window is allowed each command by name, and nothing else of the app', () => {
    const cap = capability();
    expect(cap.windows).toEqual(['main']);
    expect(cap.remote).toBeUndefined();
    const allowed = cap.permissions.filter((p) => p.startsWith('allow-'));
    expect(sorted(allowed)).toEqual(sorted(manifest().map((c) => `allow-${c.replace(/_/g, '-')}`)));
    expect(cap.permissions.filter((p) => !p.startsWith('allow-'))).toEqual(['core:default']);
  });

  it('the content security policy is set and keeps its limits', () => {
    const conf = JSON.parse(read('tauri.conf.json'));
    for (const key of ['csp', 'devCsp'] as const) {
      const csp = conf.app.security[key] as Record<string, string>;
      expect(csp, key).toBeTypeOf('object');
      expect(csp['default-src']).toBe("'self'");
      // WebAssembly may compile, script text may not run
      expect(csp['script-src']).toBe("'self' 'wasm-unsafe-eval'");
      expect(csp['object-src']).toBe("'none'");
      expect(csp['base-uri']).toBe("'none'");
      expect(csp['frame-src']).toBe("'none'");
      // the only host off the machine: the CJK fonts of drawings (fontManager.ts)
      const hosts = (csp['connect-src'] ?? '').split(/\s+/).filter((s) => s.startsWith('https:'));
      expect(hosts).toEqual(['https://cdn.jsdelivr.net']);
      // no eval, no wildcard host (a port wildcard on 127.0.0.1 in devCsp is the dev server), no bare scheme
      for (const v of Object.values(csp)) expect(v).not.toMatch(/'unsafe-eval'|(^|\s)(https?:\/\/)?\*|(^|\s)https?:(\s|$)/);
    }
    expect(conf.app.security.csp['connect-src']).not.toMatch(/127\.0\.0\.1|ws:/);
  });

  it('only the workers that load OCCT may evaluate text (ADR 1007 §5)', () => {
    const rust = read('src/worker_csp.rs');
    const listed = [...(/const EVAL_WORKERS: &\[&str\] = &\[([^\]]*)\]/.exec(rust)?.[1] ?? '').matchAll(/"([^"]+)"/g)].map((x) => x[1]!);
    const dir = join(root, '..', '..', 'web', 'src', 'worker');
    const workers = readdirSync(dir).filter((f) => f.endsWith('.worker.ts'));
    // embind, the binding code of OCCT, builds its callers with `new Function`
    const occt = workers.filter((f) => /libcascade|opencascade/.test(readFileSync(join(dir, f), 'utf8'))).map((f) => f.replace(/\.ts$/, ''));
    expect(occt.length).toBeGreaterThan(0);
    expect(occt.length).toBeLessThan(workers.length);
    expect(sorted(listed)).toEqual(sorted(occt));
    expect(/const STRICT: &str = "([^"]*)"/.exec(rust)?.[1]).toBe("default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'");
    expect(/const WITH_EVAL: &str = "([^"]*)"/.exec(rust)?.[1]).toBe("default-src 'none'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-eval'; connect-src 'self'");
  });

  it('the window is built through the hook that adds the workers\' policy', () => {
    // a window Tauri creates from the configuration itself would not have the hook
    const windows = JSON.parse(read('tauri.conf.json')).app.windows as { label: string; create?: boolean }[];
    expect(windows.map((w) => [w.label, w.create])).toEqual([['main', false]]);
    expect(read('src/main.rs')).toMatch(/\.on_web_resource_request\(worker_csp::add\)/);
  });
});
