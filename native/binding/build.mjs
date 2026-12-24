/**
 * Builds the Node-API binding of OCCT (ADR 1006) into native/target/binding: generates gen.cpp from tests/native-parity/occt-members.json, then
 * compiles it. Run: npm run native:binding. Needs `npm ci`, `node scripts/setup-native-deps.mjs` and the Visual Studio C++ x64 build tools.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const OUT = join(ROOT, 'native/target/binding');
const DEPS = join(ROOT, 'native/.deps');
const SDK = join(DEPS, 'occt-8.0.1');
const HEADERS = join(ROOT, 'node_modules/node-api-headers');
const slash = (p) => p.replace(/\\/g, '/');

function run(cmd, args, options = {}) {
  const r = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', ...options });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`exit ${r.status}: ${cmd} ${args.join(' ')}`);
}
const quiet = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8' });

/** As in scripts/setup-native-deps.mjs, which runs when imported; changing it would also discard CI's cached OCCT build (its hash is the cache key). */
function vcvars() {
  const x86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const bat = (dir) => join(dir, 'VC/Auxiliary/Build/vcvars64.bat');
  const where = quiet(join(x86, 'Microsoft Visual Studio/Installer/vswhere.exe'), ['-latest', '-prerelease', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath']);
  const found = where.status === 0 ? where.stdout.trim() : '';
  if (found && existsSync(bat(found))) return bat(found);
  for (const root of [x86, process.env.ProgramFiles ?? 'C:\\Program Files'].map((r) => join(r, 'Microsoft Visual Studio')).filter(existsSync))
    for (const version of readdirSync(root).sort().reverse())
      for (const edition of ['BuildTools', 'Community', 'Professional', 'Enterprise']) if (existsSync(bat(join(root, version, edition)))) return bat(join(root, version, edition));
  throw new Error('Visual Studio C++ x64 build tools not found (vcvars64.bat)');
}
/** The folder of the CMake and Ninja that setup-native-deps.mjs unpacked, or '' where both are on PATH (it unpacks none then). */
function toolsDir() {
  const { version } = JSON.parse(readFileSync(join(ROOT, 'native/deps/deps-lock.json'), 'utf8')).platforms['x86_64-pc-windows-msvc'].tools.cmake;
  const dir = join(DEPS, `tools/cmake-${version}-windows-x86_64/bin`);
  if (existsSync(join(dir, 'cmake.exe')) && existsSync(join(dir, 'ninja.exe'))) return dir;
  if (quiet('cmake', ['--version']).status === 0 && quiet('ninja', ['--version']).status === 0) return '';
  throw new Error('CMake and Ninja not found: run node scripts/setup-native-deps.mjs');
}

if (process.platform !== 'win32') throw new Error('the binding is built on Windows only so far (roadmap M5: Linux)');
if (!existsSync(join(SDK, 'include/opencascade/Standard_Version.hxx'))) throw new Error('native/.deps/occt-8.0.1 is missing: run node scripts/setup-native-deps.mjs');
if (!existsSync(HEADERS)) throw new Error('node_modules/node-api-headers is missing: run npm ci');

mkdirSync(OUT, { recursive: true });
run(process.execPath, [join(HERE, 'generate.mjs'), join(ROOT, 'tests/native-parity/occt-members.json'), OUT]);
const tools = toolsDir();
const cmd = join(OUT, 'build.cmd');
writeFileSync(cmd, [
  '@echo off',
  `call "${vcvars()}" >nul || exit /b 1`,
  ...(tools ? [`set "PATH=${tools};%PATH%"`] : []),
  `cmake -S "${slash(HERE)}" -B "${slash(join(OUT, 'cmake'))}" -G Ninja -DCMAKE_BUILD_TYPE=Release -DOUT="${slash(OUT)}" -DOCCT_SDK="${slash(SDK)}" -DNODE_API_HEADERS="${slash(HEADERS)}" || exit /b 1`,
  `cmake --build "${slash(join(OUT, 'cmake'))}" || exit /b 1`,
  '',
].join('\r\n'));
run('cmd.exe', ['/d', '/c', cmd]);
console.log(`built ${join(OUT, 'occt_napi.node')}`);
