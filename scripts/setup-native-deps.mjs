/**
 * Provisions pinned native C++ dependencies (OCCT V8_0_1 commit b8f597c67781 + oneTBB + portable CMake/Ninja)
 * into `native/.deps/` with strict SHA-256 verification.
 *
 * Fast path (< 3 s): extracts SHA-256 verified prebuilt SDK archive from local cache (`%LOCALAPPDATA%/3d-craft/deps-cache`),
 * `OCCT_PREBUILT_ARCHIVE`, or `deps-lock.json` `prebuilt.url`.
 * Bootstrap path (`--build-from-source`, or automatic when prebuilt archive is not yet built): compiles headless Shared `/MD`
 * `/fp:precise` OCCT V8_0_1 from SHA-256 verified upstream source + oneTBB using `native/deps/build-occt.cmake` and packages
 * the reusable prebuilt archive into the local cache.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const LOCK_PATH = join(ROOT, 'native', 'deps', 'deps-lock.json');
const RECIPE_PATH = join(ROOT, 'native', 'deps', 'build-occt.cmake');
const DEPS_DIR = join(ROOT, 'native', '.deps');
const DOWNLOADS_DIR = join(DEPS_DIR, 'downloads');
const TOOLS_DIR = join(DEPS_DIR, 'tools');
const SDK_DIR = join(DEPS_DIR, 'occt-8.0.1');
const READY_MARKER = join(SDK_DIR, '.sdk-ready.json');

const CACHE_DIR = process.env.CRAFT_DEPS_CACHE
  || (platform() === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), '3d-craft', 'deps-cache')
    : join(homedir(), '.cache', '3d-craft', 'deps'));

const forceRebuild = process.argv.includes('--build-from-source');
const writeLockHash = process.argv.includes('--update-lock-sha256');

function sha256File(filePath) {
  const hash = createHash('sha256');
  hash.update(readFileSync(filePath));
  return hash.digest('hex');
}

function runChecked(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, shell: false, ...opts });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(`Command failed (exit ${res.status}): ${cmd} ${args.join(' ')}`);
  }
}

function runQuiet(cmd, args) {
  return spawnSync(cmd, args, { encoding: 'utf8', cwd: ROOT, shell: false });
}

function ensureArchive({ filename, url, sha256, skipMismatchedLocal = false }) {
  mkdirSync(DOWNLOADS_DIR, { recursive: true });
  let cacheReady = false;
  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    cacheReady = true;
  } catch {
    // Sandbox may restrict writes outside the workspace; fall back cleanly to native/.deps/downloads.
  }

  const candidates = [
    join(DOWNLOADS_DIR, filename),
    ...(cacheReady ? [join(CACHE_DIR, filename)] : []),
  ];

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const actual = sha256File(candidate);
      if (sha256 && actual !== sha256) {
        if (!skipMismatchedLocal) {
          throw new Error(`SHA-256 mismatch for ${candidate}: expected ${sha256}, got ${actual}`);
        }
        console.log(`[setup-native-deps] Ignoring cached ${candidate}: SHA-256 ${actual} does not match pinned ${sha256}.`);
        continue;
      }
      if (cacheReady && candidate !== join(CACHE_DIR, filename)) {
        try { copyFileSync(candidate, join(CACHE_DIR, filename)); } catch { /* ignore */ }
      }
      return candidate;
    }
  }

  if (!url) return null;
  const dest = cacheReady ? join(CACHE_DIR, filename) : join(DOWNLOADS_DIR, filename);
  console.log(`[setup-native-deps] Downloading ${filename} from ${url} ...`);
  runChecked('curl', ['-fL', '--retry', '3', '-o', dest, url]);
  const actual = sha256File(dest);
  if (sha256 && actual !== sha256) {
    rmSync(dest, { force: true });
    throw new Error(`Downloaded ${filename} failed SHA-256 verification: expected ${sha256}, got ${actual}`);
  }
  return dest;
}

function ensureBuildTools(winSpec) {
  const sysCmake = runQuiet('cmake', ['--version']);
  const sysNinja = runQuiet('ninja', ['--version']);
  if (sysCmake.status === 0 && sysNinja.status === 0) {
    return { cmake: 'cmake', ninja: 'ninja', binDir: null };
  }
  if (platform() !== 'win32') {
    throw new Error('Please install `cmake` and `ninja` on PATH for non-Windows builds.');
  }

  const cmakeDir = join(TOOLS_DIR, `cmake-${winSpec.tools.cmake.version}-windows-x86_64`);
  const binDir = join(cmakeDir, 'bin');
  const cmakeExe = join(binDir, 'cmake.exe');
  const ninjaExe = join(binDir, 'ninja.exe');

  if (!existsSync(cmakeExe)) {
    mkdirSync(TOOLS_DIR, { recursive: true });
    const archive = ensureArchive(winSpec.tools.cmake);
    if (!archive) throw new Error('Missing CMake archive');
    runChecked('tar.exe', ['-xf', archive, '-C', TOOLS_DIR]);
  }
  if (!existsSync(ninjaExe)) {
    mkdirSync(binDir, { recursive: true });
    const archive = ensureArchive(winSpec.tools.ninja);
    if (!archive) throw new Error('Missing Ninja archive');
    runChecked('tar.exe', ['-xf', archive, '-C', binDir]);
  }

  return { cmake: cmakeExe, ninja: ninjaExe, binDir };
}

function findVcVars64() {
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const vswhere = join(pf86, 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (existsSync(vswhere)) {
    const out = runQuiet(vswhere, [
      '-latest', '-prerelease', '-products', '*',
      '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
      '-property', 'installationPath',
    ]);
    if (out.status === 0 && out.stdout.trim()) {
      const candidate = join(out.stdout.trim(), 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
      if (existsSync(candidate)) return candidate;
    }
  }
  const roots = [pf86, process.env.ProgramFiles || 'C:\\Program Files'];
  for (const r of roots) {
    const vsRoot = join(r, 'Microsoft Visual Studio');
    if (!existsSync(vsRoot)) continue;
    for (const ver of readdirSync(vsRoot).sort().reverse()) {
      for (const edition of ['BuildTools', 'Community', 'Professional', 'Enterprise']) {
        const candidate = join(vsRoot, ver, edition, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  throw new Error('Could not locate Visual Studio vcvars64.bat (C++ x64 build tools required).');
}

function sdkLooksComplete(lock) {
  if (!existsSync(READY_MARKER)) return false;
  try {
    const meta = JSON.parse(readFileSync(READY_MARKER, 'utf8'));
    if (meta.commit !== lock.occt.commit) return false;
    const winPrebuiltSha = lock.platforms?.['x86_64-pc-windows-msvc']?.prebuilt?.sha256;
    // A source-built SDK is reproducible from the pinned commit; its freshly packaged zip is not
    // byte-identical to the canonical prebuilt archive, so its digest must not be compared to the
    // lockfile's prebuilt SHA (CI has no OCCT_PREBUILT_URL by default and builds from source).
    // Markers without `provision` are legacy prebuilt extractions and keep the strict check.
    const fromPrebuilt = meta.provision !== 'source';
    if (fromPrebuilt && platform() === 'win32' && winPrebuiltSha && meta.prebuiltSha256 && meta.prebuiltSha256 !== winPrebuiltSha) {
      return false;
    }
  } catch {
    return false;
  }
  const header = join(SDK_DIR, 'include', 'opencascade', 'Standard_Version.hxx');
  if (!existsSync(header)) return false;
  if (platform() === 'win32') {
    return existsSync(join(SDK_DIR, 'bin', 'TKernel.dll'))
      && existsSync(join(SDK_DIR, 'bin', 'tbb12.dll'))
      && existsSync(join(SDK_DIR, 'lib', 'TKernel.lib'));
  }
  return true;
}

function tryExtractPrebuilt(lock, prebuiltSpec) {
  const overridePath = process.env.OCCT_PREBUILT_ARCHIVE;
  let archivePath = null;
  if (overridePath && existsSync(overridePath)) {
    if (prebuiltSpec.sha256) {
      const actual = sha256File(overridePath);
      if (actual !== prebuiltSpec.sha256) {
        throw new Error(`SHA-256 mismatch for OCCT_PREBUILT_ARCHIVE (${overridePath}): expected ${prebuiltSpec.sha256}, got ${actual}`);
      }
    }
    archivePath = overridePath;
  } else {
    archivePath = ensureArchive({
      filename: prebuiltSpec.filename,
      url: process.env.OCCT_PREBUILT_URL || prebuiltSpec.url,
      sha256: prebuiltSpec.sha256,
      skipMismatchedLocal: true,
    });
  }
  if (!archivePath) return false;

  console.log(`[setup-native-deps] Extracting verified prebuilt OCCT ${lock.occt.version} SDK from ${archivePath} ...`);
  rmSync(SDK_DIR, { recursive: true, force: true });
  mkdirSync(SDK_DIR, { recursive: true });
  runChecked(platform() === 'win32' ? 'tar.exe' : 'tar', ['-xf', archivePath, '-C', SDK_DIR]);

  const digest = sha256File(archivePath);
  writeFileSync(READY_MARKER, JSON.stringify({
    version: lock.occt.version,
    commit: lock.occt.commit,
    prebuiltSha256: digest,
    installedAt: new Date().toISOString(),
  }, null, 2) + '\n');
  return true;
}

function buildFromSourceWindows(lock, winSpec, tools) {
  const occtZip = ensureArchive(lock.occt.source);
  const tbbZip = ensureArchive(winSpec.onetbb);
  if (!occtZip || !tbbZip) {
    throw new Error('Missing pinned OCCT or oneTBB source archive.');
  }

  const srcExtractRoot = join(DEPS_DIR, 'build-src');
  const occtSrc = join(srcExtractRoot, `OCCT-${lock.occt.commit}`);
  const tbbRoot = join(srcExtractRoot, `oneapi-tbb-${winSpec.onetbb.version}`);
  const buildDir = join(DEPS_DIR, 'build-occt');

  mkdirSync(srcExtractRoot, { recursive: true });
  if (!existsSync(join(occtSrc, 'CMakeLists.txt'))) {
    console.log(`[setup-native-deps] Extracting OCCT ${lock.occt.commit.slice(0, 12)} source ...`);
    runChecked('tar.exe', ['-xf', occtZip, '-C', srcExtractRoot]);
  }
  if (!existsSync(join(tbbRoot, 'lib', 'cmake', 'tbb', 'TBBConfig.cmake'))) {
    console.log(`[setup-native-deps] Extracting oneTBB ${winSpec.onetbb.version} ...`);
    runChecked('tar.exe', ['-xf', tbbZip, '-C', srcExtractRoot]);
  }

  rmSync(SDK_DIR, { recursive: true, force: true });
  rmSync(buildDir, { recursive: true, force: true });
  mkdirSync(SDK_DIR, { recursive: true });
  mkdirSync(buildDir, { recursive: true });

  const vcvars = findVcVars64();
  const slashPath = (p) => p.replace(/\\/g, '/');
  const tbbCmakeDir = slashPath(join(tbbRoot, 'lib', 'cmake', 'tbb'));

  const cmakeCfgCmd = [
    `"${tools.cmake}"`,
    `-C "${RECIPE_PATH}"`,
    '-G Ninja',
    '-DCMAKE_BUILD_TYPE=Release',
    '-DCMAKE_POLICY_DEFAULT_CMP0141=NEW',
    '-DCMAKE_MSVC_DEBUG_INFORMATION_FORMAT=Embedded',
    `-DCMAKE_MAKE_PROGRAM="${slashPath(tools.ninja)}"`,
    `-DINSTALL_DIR="${slashPath(SDK_DIR)}"`,
    `-DCMAKE_INSTALL_PREFIX="${slashPath(SDK_DIR)}"`,
    `-D3RDPARTY_TBB_DIR="${tbbCmakeDir}"`,
    `-DTBB_DIR="${tbbCmakeDir}"`,
    '-DCMAKE_CXX_FLAGS="/MD /fp:precise /EHsc /DOCCT_NO_DUMP"',
    '-DCMAKE_C_FLAGS="/MD /fp:precise"',
    `-S "${slashPath(occtSrc)}"`,
    `-B "${slashPath(buildDir)}"`,
  ].join(' ');

  const cmakeBuildCmd = `"${tools.cmake}" --build "${slashPath(buildDir)}" --target install`;
  const batchScript = join(DEPS_DIR, 'run-occt-build.cmd');
  const extraPath = tools.binDir ? `set "PATH=${tools.binDir};%PATH%"\r\n` : '';
  writeFileSync(
    batchScript,
    `@echo off\r\ncall "${vcvars}" >nul || exit /b 1\r\n${extraPath}${cmakeCfgCmd} || exit /b 1\r\n${cmakeBuildCmd} || exit /b 1\r\n`,
  );

  console.log(`[setup-native-deps] Compiling minimal headless OCCT ${lock.occt.version} (${lock.occt.commit.slice(0, 12)}) with MSVC /MD + oneTBB ...`);
  runChecked('cmd.exe', ['/d', '/c', batchScript]);

  // Bundle oneTBB runtime DLLs, import libs, and headers into the SDK so it is 100% self-contained
  const tbbBinSrc = join(tbbRoot, 'redist', 'intel64', 'vc14');
  const tbbLibSrc = join(tbbRoot, 'lib', 'intel64', 'vc14');
  mkdirSync(join(SDK_DIR, 'bin'), { recursive: true });
  mkdirSync(join(SDK_DIR, 'lib'), { recursive: true });
  mkdirSync(join(SDK_DIR, 'include'), { recursive: true });

  for (const dll of ['tbb12.dll', 'tbbmalloc.dll']) {
    copyFileSync(join(tbbBinSrc, dll), join(SDK_DIR, 'bin', dll));
  }
  for (const lib of ['tbb12.lib', 'tbbmalloc.lib']) {
    copyFileSync(join(tbbLibSrc, lib), join(SDK_DIR, 'lib', lib));
  }
  cpSync(join(tbbRoot, 'include', 'tbb'), join(SDK_DIR, 'include', 'tbb'), { recursive: true });
  cpSync(join(tbbRoot, 'include', 'oneapi'), join(SDK_DIR, 'include', 'oneapi'), { recursive: true });
  copyFileSync(join(occtSrc, 'LICENSE_LGPL_21.txt'), join(SDK_DIR, 'LICENSE_LGPL_21.txt'));
  copyFileSync(join(occtSrc, 'OCCT_LGPL_EXCEPTION.txt'), join(SDK_DIR, 'OCCT_LGPL_EXCEPTION.txt'));
  copyFileSync(join(tbbRoot, 'LICENSE.txt'), join(SDK_DIR, 'LICENSE_ONETBB.txt'));

  // Package prebuilt SDK zip for instant (< 3 s) clean-checkout extraction
  const localZip = join(DOWNLOADS_DIR, winSpec.prebuilt.filename);
  rmSync(localZip, { force: true });
  console.log(`[setup-native-deps] Packaging prebuilt SDK archive ${winSpec.prebuilt.filename} ...`);
  runChecked('tar.exe', ['-a', '-cf', localZip, '-C', SDK_DIR, '.']);
  const prebuiltSha256 = sha256File(localZip);

  try {
    mkdirSync(CACHE_DIR, { recursive: true });
    copyFileSync(localZip, join(CACHE_DIR, winSpec.prebuilt.filename));
  } catch {
    // Workspace-local archive in native/.deps/downloads remains available inside sandboxed runs.
  }

  // Clean temporary build object tree to reclaim disk space
  rmSync(buildDir, { recursive: true, force: true });
  rmSync(srcExtractRoot, { recursive: true, force: true });
  rmSync(batchScript, { force: true });

  if (writeLockHash) {
    lock.platforms['x86_64-pc-windows-msvc'].prebuilt.sha256 = prebuiltSha256;
    writeFileSync(LOCK_PATH, JSON.stringify(lock, null, 2) + '\n');
    console.log(`[setup-native-deps] Recorded prebuilt SHA-256 in deps-lock.json: ${prebuiltSha256}`);
  }

  writeFileSync(READY_MARKER, JSON.stringify({
    version: lock.occt.version,
    commit: lock.occt.commit,
    provision: 'source',
    prebuiltSha256,
    installedAt: new Date().toISOString(),
  }, null, 2) + '\n');

  console.log(`[setup-native-deps] Built & packaged ${winSpec.prebuilt.filename} (sha256: ${prebuiltSha256})`);
}

function main() {
  if (process.env.OCCT_ROOT && existsSync(process.env.OCCT_ROOT)) {
    console.log(`[setup-native-deps] Using external OCCT_ROOT=${process.env.OCCT_ROOT}`);
    return;
  }

  const lock = JSON.parse(readFileSync(LOCK_PATH, 'utf8'));
  if (platform() !== 'win32') {
    console.log('[setup-native-deps] Non-Windows host detected; set OCCT_ROOT to your system/prebuilt OCCT 8.0.1 prefix.');
    return;
  }

  const winSpec = lock.platforms['x86_64-pc-windows-msvc'];
  const tools = ensureBuildTools(winSpec);

  if (!forceRebuild && sdkLooksComplete(lock)) {
    console.log(`[setup-native-deps] OK — OCCT ${lock.occt.version} (${lock.occt.commit.slice(0, 12)}) SDK is ready at ${SDK_DIR}`);
    return;
  }

  if (!forceRebuild && tryExtractPrebuilt(lock, winSpec.prebuilt)) {
    if (!sdkLooksComplete(lock)) {
      throw new Error(`Extracted prebuilt SDK at ${SDK_DIR} is incomplete.`);
    }
    console.log(`[setup-native-deps] OK — OCCT ${lock.occt.version} SDK provisioned from prebuilt archive.`);
    return;
  }

  buildFromSourceWindows(lock, winSpec, tools);
  if (!sdkLooksComplete(lock)) {
    throw new Error(`Built OCCT SDK at ${SDK_DIR} failed completeness check.`);
  }
}

main();
