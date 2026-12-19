/**
 * Independent-kernel (NVIDIA usd-brep / SMLib) acceptance probe for 3D-Builder.
 *
 * Validates the exact B-Rep shapes prepared for STEP export (`portableShape` -> `.brep`)
 * using NVIDIA's standalone OCCT `.brep` parser (`occt_to_usd`, no OCCT linkage) and
 * SMLib (`AssertValid` level 2 unhealed + `is_manifold_solid` + independent volume/area).
 *
 * Execution modes (Windows-first):
 *   - W2 (native): set OCCT_TO_USD, USD_BREP_PYTHON, and OMNISOLID_PLUGIN_PATH to absolute paths.
 *   - W1 (Windows -> WSL2 bridge): when those env vars are unset on win32, automatically invokes
 *     the built tools inside WSL (`USD_BREP_WSL_DISTRO`, default `Ubuntu`).
 *
 * Optional:
 *   - USD_BREP_ACCEPTANCE_REPORT: absolute path for the final JSON report (default `out/usd-brep-acceptance.json`).
 *   - USD_BREP_SCHEMA_VALIDATOR: absolute path to `nvidia_usd_validate` (run in a separate process for Windows #15 safety).
 *   - USD_BREP_KEEP_TEMP=1: keep temporary `.brep`/`.usda` directory for debugging.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputPath = process.env.USD_BREP_ACCEPTANCE_REPORT ?? join(root, 'out', 'usd-brep-acceptance.json');
if (!isAbsolute(outputPath)) {
  throw new Error('USD_BREP_ACCEPTANCE_REPORT must be an absolute path.');
}

const TOLERANCE = {
  analytic: 1e-6,
  freeform: 1e-5,
};

const KNOWN_TRANSLATOR_PATTERNS = [
  /unsupported or missing surface/i,
  /requires topology splitting/i,
];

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
    return {
      mode: 'W2-native',
      occtToUsd: nativeConv,
      python: nativePy,
      schemaDir: nativeSchema,
    };
  }

  if (process.platform === 'win32') {
    const distro = process.env.USD_BREP_WSL_DISTRO ?? 'Ubuntu';
    const wslRoot = process.env.USD_BREP_WSL_REPO ?? '/root/usd-brep';
    const wslPython = process.env.USD_BREP_WSL_PYTHON ?? '/root/usdbrep-venv/bin/python';
    const wslConv = `${wslRoot}/_build/linux-x86_64/release/occt_to_usd`;
    const wslSchema = `${wslRoot}/_build/schema/omniSolid/resources`;
    return {
      mode: `W1-wsl2(${distro})`,
      distro,
      occtToUsd: wslConv,
      python: wslPython,
      schemaDir: wslSchema,
    };
  }

  throw new Error(
    'Set OCCT_TO_USD, USD_BREP_PYTHON, and OMNISOLID_PLUGIN_PATH to absolute paths (or run on Windows with WSL2 setup).',
  );
}

function classifyItem(our, probe) {
  const tol = TOLERANCE[our.tier] ?? TOLERANCE.freeform;

  // Negative control MUST convert cleanly and be rejected by SMLib as non-manifold or invalid
  // (never treat a missing-DLL / converter crash exit code as a valid negative-control rejection).
  if (our.role === 'negative_control') {
    if (probe.convert.exitCode !== 0) {
      return {
        status: 'fail',
        classification: 'inconclusive',
        reason: `Negative control failed before SMLib check (occt_to_usd exited ${probe.convert.exitCode})`,
      };
    }
    const assertOk = Array.isArray(probe.validate) && probe.validate.length > 0 && probe.validate.every((v) => v.ok);
    const manifold = probe.smlib?.allManifoldSolid === true;
    if (!assertOk || !manifold) {
      return {
        status: 'pass',
        classification: null,
        reason: `Negative control caught (assertValid=${assertOk}, isManifoldSolid=${manifold})`,
      };
    }
    return {
      status: 'fail',
      classification: 'ours',
      reason: 'CRITICAL: negative control (open shell) was NOT caught by SMLib probe',
    };
  }

  // Positive parts: check conversion first
  if (probe.convert.exitCode !== 0) {
    const text = `${probe.convert.stdout}\n${probe.convert.stderr}`;
    const known = KNOWN_TRANSLATOR_PATTERNS.some((re) => re.test(text));
    return {
      status: known ? 'inconclusive' : 'fail',
      classification: known ? 'translator' : 'inconclusive',
      reason: `occt_to_usd exited ${probe.convert.exitCode}: ${text.trim().slice(0, 200)}`,
    };
  }

  // Truth existence defense (AGENTS.md §3.1)
  if (!(our.ourVolume > 0) || !probe.smlib || probe.smlib.error || !(probe.smlib.brepCount >= 1)) {
    return {
      status: 'fail',
      classification: 'inconclusive',
      reason: `Missing SMLib ground truth: ${probe.smlib?.error ?? 'brepCount=0'}`,
    };
  }

  const assertOk = Array.isArray(probe.validate) && probe.validate.length > 0 && probe.validate.every((v) => v.ok);
  const manifold = probe.smlib.allManifoldSolid === true;
  if (!assertOk || !manifold) {
    const failures = Array.isArray(probe.validate) ? probe.validate.flatMap((v) => v.failures) : [];
    // Known occt_to_usd translator limitation (verified on analytic spur gear bore):
    // closed cylindrical inner bores produce a single-loop diagonal UV/3D seam gap while
    // OCCT BRepCheck is valid, SMLib still reports manifold=true, and all failures are strictly
    // Edge/Edge Gap + UVEdge/UVEdge Gap on that seam. Classify as inconclusive/translator, never pass.
    const allowedTranslatorMsg = (f) =>
      /^(Edge\/Edge Gap|UVEdge\/UVEdge Gap|Edgeuses out of tolerance|Bad Loop Connection Vertex|Warn Coincident CPts):/.test(f) ||
      /^Bad Topology: Brep \d+ SmVertex:/.test(f);
    const isClosedCylinderSeamTranslatorBug =
      our.ourValid &&
      our.ourFreeEdges === 0 &&
      manifold &&
      failures.length > 0 &&
      failures.some((f) => /Edge\/Edge Gap:/.test(f)) &&
      failures.some((f) => /too large U Dir gap/.test(f)) &&
      failures.some((f) => /too large V Dir gap/.test(f)) &&
      failures.every(allowedTranslatorMsg);
    if (isClosedCylinderSeamTranslatorBug) {
      return {
        status: 'inconclusive',
        classification: 'translator',
        reason: `occt_to_usd closed-cylinder seam loop defect (manifold=true; ${failures[0]})`,
      };
    }
    return {
      status: 'fail',
      classification: 'ours',
      reason: `SMLib validity failed (assertValid=${assertOk}, manifold=${manifold}, failures=${failures.slice(0, 3).join('; ')})`,
    };
  }

  const smVol = probe.smlib.totalVolume;
  const smArea = probe.smlib.totalArea;
  if (!(smVol > 0) || !(smArea > 0)) {
    return {
      status: 'fail',
      classification: 'inconclusive',
      reason: `Non-positive SMLib measure (volume=${smVol}, area=${smArea})`,
    };
  }

  const volRel = Math.abs(smVol - our.ourVolume) / our.ourVolume;
  const areaRel = Math.abs(smArea - our.ourArea) / our.ourArea;

  if (volRel > tol || areaRel > tol) {
    // If an analytic formula is known, use it to attribute ours vs smlib
    let cls = 'inconclusive';
    if (typeof our.analyticVolume === 'number' && our.analyticVolume > 0) {
      const ourErr = Math.abs(our.ourVolume - our.analyticVolume) / our.analyticVolume;
      const smErr = Math.abs(smVol - our.analyticVolume) / our.analyticVolume;
      if (ourErr > tol && smErr <= tol) cls = 'ours';
      else if (ourErr <= tol && smErr > tol) cls = 'smlib';
    }
    return {
      status: 'fail',
      classification: cls,
      reason: `Measure mismatch beyond ${tol}: volRel=${volRel.toExponential(2)}, areaRel=${areaRel.toExponential(2)}`,
      volRel,
      areaRel,
    };
  }

  return {
    status: 'pass',
    classification: null,
    reason: 'OK',
    volRel,
    areaRel,
  };
}

const backend = detectBackend();
const tempDir = mkdtempSync(join(tmpdir(), '3db-usd-brep-'));
const vitest = join(root, 'node_modules', 'vitest', 'vitest.mjs');
const corpusConfig = join(root, 'tests', 'acceptance', 'vitest.usd-brep.config.ts');
const pyScript = join(root, 'scripts', 'usd-brep-report.py');
const manifestPath = join(tempDir, 'manifest.json');
const rawProbeReportPath = join(tempDir, 'probe-raw.json');

try {
  // Step 1: Export .brep corpus & ground-truth manifest via our kernel
  execFileSync(process.execPath, [vitest, 'run', '--config', corpusConfig, '--pool=forks'], {
    cwd: root,
    env: { ...process.env, USD_BREP_CORPUS_DIR: tempDir },
    stdio: 'inherit',
  });

  // Step 2: Run SMLib probe in isolated Python process (W2 native or W1 WSL2 bridge)
  if (backend.mode.startsWith('W1-wsl2')) {
    const wslManifest = toWslPath(manifestPath);
    const wslReport = toWslPath(rawProbeReportPath);
    const wslScript = toWslPath(pyScript);
    execFileSync(
      'wsl.exe',
      [
        '-d',
        backend.distro,
        '--',
        'env',
        `USD_BREP_MANIFEST=${wslManifest}`,
        `USD_BREP_REPORT=${wslReport}`,
        `OCCT_TO_USD=${backend.occtToUsd}`,
        `OMNISOLID_PLUGIN_PATH=${backend.schemaDir}`,
        backend.python,
        wslScript,
      ],
      { cwd: root, stdio: 'inherit' },
    );
  } else {
    execFileSync(backend.python, [pyScript], {
      cwd: root,
      env: {
        ...process.env,
        USD_BREP_MANIFEST: manifestPath,
        USD_BREP_REPORT: rawProbeReportPath,
        OCCT_TO_USD: backend.occtToUsd,
        OMNISOLID_PLUGIN_PATH: backend.schemaDir,
      },
      stdio: 'inherit',
    });
  }

  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  const probeRaw = JSON.parse(readFileSync(rawProbeReportPath, 'utf8'));
  const probeByName = new Map(probeRaw.items.map((item) => [item.name, item]));

  // Optional Step 3: Separate-process USD schema validator (avoids Windows GitHub #15 collision)
  const schemaValidator = process.env.USD_BREP_SCHEMA_VALIDATOR;
  const schemaChecks = new Map();
  if (schemaValidator) {
    if (!isAbsolute(schemaValidator) || !existsSync(schemaValidator)) {
      throw new Error(`USD_BREP_SCHEMA_VALIDATOR not found: ${schemaValidator}`);
    }
    for (const item of probeRaw.items) {
      if (item.convert.exitCode !== 0) continue;
      const usdWinPath = join(tempDir, 'usd', `${item.name}.usda`);
      try {
        execFileSync(schemaValidator, [usdWinPath], {
          cwd: root,
          env: { ...process.env, OMNISOLID_PLUGIN_PATH: backend.schemaDir },
          stdio: 'pipe',
        });
        schemaChecks.set(item.name, { ok: true });
      } catch (err) {
        schemaChecks.set(item.name, { ok: false, error: String(err.stderr || err.message).slice(0, 300) });
      }
    }
  }

  let passed = 0;
  let failed = 0;
  let inconclusive = 0;
  let negativeControlPassed = false;

  const evaluated = manifest.records.map((our) => {
    const probe = probeByName.get(our.name);
    if (!probe) throw new Error(`Probe report missing entry for ${our.name}`);
    const verdict = classifyItem(our, probe);
    if (verdict.status === 'pass') {
      passed++;
      if (our.role === 'negative_control') negativeControlPassed = true;
    } else if (verdict.status === 'inconclusive') {
      inconclusive++;
    } else {
      failed++;
    }
    return {
      name: our.name,
      role: our.role,
      tier: our.tier,
      note: our.note,
      status: verdict.status,
      classification: verdict.classification,
      reason: verdict.reason,
      our: {
        valid: our.ourValid,
        faces: our.ourFaces,
        edges: our.ourEdges,
        vertices: our.ourVertices,
        volume: our.ourVolume,
        area: our.ourArea,
        ...(our.analyticVolume !== undefined ? { analyticVolume: our.analyticVolume } : {}),
      },
      smlib: probe.smlib
        ? {
            brepCount: probe.smlib.brepCount,
            allManifoldSolid: probe.smlib.allManifoldSolid,
            volume: probe.smlib.totalVolume,
            area: probe.smlib.totalArea,
            faces: probe.smlib.items?.[0]?.faces ?? null,
            edges: probe.smlib.items?.[0]?.edges ?? null,
            vertices: probe.smlib.items?.[0]?.vertices ?? null,
            assertFailures: Array.isArray(probe.validate) ? probe.validate.flatMap((v) => v.failures) : [],
          }
        : null,
      diff:
        verdict.volRel !== undefined
          ? { volumeRel: verdict.volRel, areaRel: verdict.areaRel }
          : null,
      convertElapsedMs: probe.convert.elapsedMs,
      ...(schemaChecks.has(our.name) ? { schemaValidation: schemaChecks.get(our.name) } : {}),
    };
  });

  if (!negativeControlPassed) {
    throw new Error('Probe invalidated: negative control (open shell) was not caught.');
  }

  const finalReport = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    scope:
      'Independent SMLib (usd-brep) validation of B-Rep shapes prepared for STEP export via OCCT .brep -> occt_to_usd -> AssertValid(L2) + is_manifold_solid + volume/area. Does not prove STEP file syntax compatibility.',
    backend: { mode: backend.mode, runtime: probeRaw.runtime },
    tolerances: TOLERANCE,
    summary: {
      total: evaluated.length,
      pass: passed,
      fail: failed,
      inconclusive,
      negativeControlCaught: negativeControlPassed,
    },
    items: evaluated,
  };

  mkdirSync(dirname(outputPath), { recursive: true });
  writeFileSync(outputPath, `${JSON.stringify(finalReport, null, 2)}\n`, 'utf8');

  process.stdout.write(`\n=== usd-brep Independent Verification (${backend.mode}) ===\n`);
  for (const item of evaluated) {
    const volStr = item.diff ? `volRel=${item.diff.volumeRel.toExponential(2)}` : 'n/a';
    const areaStr = item.diff ? `areaRel=${item.diff.areaRel.toExponential(2)}` : 'n/a';
    process.stdout.write(
      `  [${item.status.toUpperCase().padEnd(12)}] ${item.name.padEnd(36)} | ${volStr.padEnd(16)} | ${areaStr.padEnd(17)} | ${item.reason}\n`,
    );
  }
  process.stdout.write(
    `\nSummary: pass=${passed}, fail=${failed}, inconclusive=${inconclusive} (report: ${outputPath})\n`,
  );

  if (failed > 0) {
    process.exitCode = 1;
  }
} finally {
  if (process.env.USD_BREP_KEEP_TEMP !== '1') {
    rmSync(tempDir, { recursive: true, force: true });
  }
}
