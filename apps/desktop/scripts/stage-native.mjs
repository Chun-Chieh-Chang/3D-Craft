/**
 * Builds the native geometry worker (`craft-worker`) and stages it with its OCCT runtime DLLs.
 *
 *   node scripts/stage-native.mjs --dev       debug worker -> src-tauri/target/debug/ (for `tauri dev`)
 *   node scripts/stage-native.mjs [--release] release worker + DLLs -> src-tauri/resources/native/
 *                                             (bundled next to the installed exe via tauri.conf.json
 *                                             bundle.resources: "resources/native/": "")
 *
 * The worker locates `craft-worker.exe` next to the Tauri executable (`Supervisor::default_worker_path`),
 * so the release resources land at the bundle root. `craft-occt-sys/build.rs` already deploys the
 * pinned OCCT `TK*.dll` / `tbb12.dll` into `native/target/<profile>/`; they are copied from there.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const desktopDir = resolve(__dirname, '..');
const repoRoot = resolve(desktopDir, '..', '..');
const tauriDir = join(desktopDir, 'src-tauri');
const nativeManifest = join(repoRoot, 'native', 'Cargo.toml');

const dev = process.argv.includes('--dev');
const profile = dev ? 'debug' : 'release';
const exeName = process.platform === 'win32' ? 'craft-worker.exe' : 'craft-worker';
const targetDir = join(repoRoot, 'native', 'target', profile);
const destDir = dev ? join(tauriDir, 'target', 'debug') : join(tauriDir, 'resources', 'native');

function run(cmd, args, cwd = repoRoot) {
  execFileSync(cmd, args, { cwd, stdio: 'inherit' });
}

// 1. Build the worker in the native workspace.
run('cargo', ['build', '--manifest-path', nativeManifest, '-p', 'craft-worker', ...(dev ? [] : ['--release'])]);

const builtWorker = join(targetDir, exeName);
if (!existsSync(builtWorker)) {
  throw new Error(`craft-worker binary missing after build: ${builtWorker}`);
}

// 2. Reset the staging directory and copy the worker.
if (!dev) rmSync(destDir, { recursive: true, force: true });
mkdirSync(destDir, { recursive: true });
copyFileSync(builtWorker, join(destDir, exeName));

// 3. Copy the runtime DLLs next to the worker (Windows). A missing OCCT DLL would make the
//    installed worker fail to start, so an empty set is an error, not a silent pass.
let dlls = [];
if (process.platform === 'win32') {
  dlls = readdirSync(targetDir).filter((name) => name.toLowerCase().endsWith('.dll'));
  const hasOcct = dlls.some((name) => /^tk.*\.dll$/i.test(name));
  const hasTbb = dlls.some((name) => name.toLowerCase() === 'tbb12.dll');
  if (!hasOcct || !hasTbb) {
    throw new Error(`OCCT runtime DLLs missing in ${targetDir} (TK*.dll: ${hasOcct}, tbb12.dll: ${hasTbb}); run node scripts/setup-native-deps.mjs first`);
  }
  for (const name of dlls) copyFileSync(join(targetDir, name), join(destDir, name));
}

const workerMb = (statSync(join(destDir, exeName)).size / (1024 * 1024)).toFixed(1);
console.log(
  `Staged native worker (${profile}): ${exeName} ${workerMb} MiB + ${dlls.length} DLLs -> ${destDir}`,
);
