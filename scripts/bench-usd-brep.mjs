/**
 * Runs Phase 2 cross-kernel capability & memory benchmarks (Benefit 6: OCCT vs SMLib).
 * Uses the same W1 (WSL2 bridge) / W2 (native) backend selection as `verify-usd-brep.mjs`.
 *
 * Output: `out/usd-brep-benchmark.json` (or `USD_BREP_BENCH_REPORT` absolute path).
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = process.env.USD_BREP_BENCH_REPORT ?? join(root, 'out', 'usd-brep-benchmark.json');
if (!isAbsolute(outputPath)) {
  throw new Error('USD_BREP_BENCH_REPORT must be an absolute path.');
}

function toWslPath(winPath) {
  const normalized = resolve(winPath).replace(/\\/g, '/');
  const match = /^([A-Za-z]):\/(.*)$/.exec(normalized);
  if (!match) throw new Error(`Cannot translate path to WSL mount: ${winPath}`);
  return `/mnt/${match[1].toLowerCase()}/${match[2]}`;
}

function detectBackend() {
  const nativeConv = process.env.OCCT_TO_USD;
  const nativePy = process.env.USD_BREP_PYTHON;
  const nativeSchema = process.env.OMNISOLID_PLUGIN_PATH;

  if (nativeConv || nativePy || nativeSchema) {
    for (const [k, v] of [
      ['OCCT_TO_USD', nativeConv],
      ['USD_BREP_PYTHON', nativePy],
      ['OMNISOLID_PLUGIN_PATH', nativeSchema],
    ]) {
      if (!v || !isAbsolute(v) || !existsSync(v)) {
        throw new Error(`Native mode (W2) requires ${k} to be an existing absolute path.`);
      }
    }
    return { mode: 'W2-native', occtToUsd: nativeConv, python: nativePy, schemaDir: nativeSchema };
  }

  if (process.platform === 'win32') {
    const distro = process.env.USD_BREP_WSL_DISTRO ?? 'Ubuntu';
    const wslRoot = process.env.USD_BREP_WSL_REPO ?? '/root/usd-brep';
    const wslPython = process.env.USD_BREP_WSL_PYTHON ?? '/root/usdbrep-venv/bin/python';
    return {
      mode: `W1-wsl2(${distro})`,
      distro,
      occtToUsd: `${wslRoot}/_build/linux-x86_64/release/occt_to_usd`,
      python: wslPython,
      schemaDir: `${wslRoot}/_build/schema/omniSolid/resources`,
    };
  }

  throw new Error('Set OCCT_TO_USD, USD_BREP_PYTHON, and OMNISOLID_PLUGIN_PATH to absolute paths.');
}

const backend = detectBackend();
const tempDir = mkdtempSync(join(tmpdir(), '3db-usd-brep-bench-'));
const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs');
const corpusConfig = join(root, 'tests', 'acceptance', 'vitest.usd-brep.config.ts');
const benchPy = join(root, 'scripts', 'bench-usd-brep-capabilities.py');
const brepPath = join(tempDir, 'breps', '11_feature_internal_thread.brep');
const usdPath = join(tempDir, '11_feature_internal_thread.usda');

try {
  mkdirSync(dirname(outputPath), { recursive: true });

  // Export corpus to get the exact B-spline internal thread .brep
  execFileSync(process.execPath, [vitest, 'run', '--config', corpusConfig, '--pool=forks'], {
    cwd: root,
    env: { ...process.env, USD_BREP_CORPUS_DIR: tempDir },
    stdio: 'inherit',
  });

  if (backend.mode.startsWith('W1-wsl2')) {
    const wslBrep = toWslPath(brepPath);
    const wslUsd = toWslPath(usdPath);
    const wslReport = toWslPath(outputPath);
    const wslScript = toWslPath(benchPy);
    execFileSync(
      'wsl.exe',
      [
        '-d',
        backend.distro,
        '--',
        'env',
        `OMNISOLID_PLUGIN_PATH=${backend.schemaDir}`,
        backend.occtToUsd,
        wslBrep,
        wslUsd,
      ],
      { cwd: root, stdio: 'inherit' },
    );
    execFileSync(
      'wsl.exe',
      [
        '-d',
        backend.distro,
        '--',
        'env',
        `USD_BREP_THREADED_USD=${wslUsd}`,
        `USD_BREP_BENCH_REPORT=${wslReport}`,
        `USD_BREP_BENCH_ITERS=${process.env.USD_BREP_BENCH_ITERS ?? '100'}`,
        backend.python,
        wslScript,
      ],
      { cwd: root, stdio: 'inherit' },
    );
  } else {
    execFileSync(backend.occtToUsd, [brepPath, usdPath], {
      cwd: root,
      env: { ...process.env, OMNISOLID_PLUGIN_PATH: backend.schemaDir },
      stdio: 'inherit',
    });
    execFileSync(backend.python, [benchPy], {
      cwd: root,
      env: {
        ...process.env,
        USD_BREP_THREADED_USD: usdPath,
        USD_BREP_BENCH_REPORT: outputPath,
        USD_BREP_BENCH_ITERS: process.env.USD_BREP_BENCH_ITERS ?? '100',
      },
      stdio: 'inherit',
    });
  }

  const report = JSON.parse(readFileSync(outputPath, 'utf8'));
  const m = report.booleanMemory;
  process.stdout.write(`\n=== usd-brep Capability Benchmark (${backend.mode}) ===\n`);
  process.stdout.write(
    `  B-spline boolean memory (${m.iterations} iters, ${m.elapsedSec}s): ` +
      `${m.rssStartMiB} -> ${m.rssEndMiB} MiB (delta ${m.rssDeltaMiB >= 0 ? '+' : ''}${m.rssDeltaMiB} MiB, ` +
      `${m.avgDeltaPerIterMiB} MiB/iter vs OCCT WASM ~${m.occtWasmReferenceMiBPerIter} MiB/iter)\n`,
  );
  for (const c of report.capabilities) {
    process.stdout.write(
      `  ${c.name}: smlibOk=${c.smlibOk}` +
        (c.smlibError ? ` (${c.smlibError})` : ` (manifold=${c.smlibManifold}, vol=${c.smlibVolume?.toFixed(2)})`) +
        '\n',
    );
  }
  process.stdout.write(`Benchmark report: ${outputPath}\n`);
} finally {
  rmSync(tempDir, { recursive: true, force: true });
}
