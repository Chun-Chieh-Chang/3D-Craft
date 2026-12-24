/**
 * Builds the engine process (ADR 1008) and stages it into src-tauri/resources/engine/, bundled as engine/ next to the installed exe: the TypeScript engine, the
 * OCCT binding and the sketch solver. It has no node.exe and no OCCT DLLs of its own: it runs on mcp/node.exe (stage-mcp.mjs) and loads the DLLs of craft-worker
 * (stage-native.mjs). The shell starts it only with CRAFT_ENGINE=1.
 */
import { execFileSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(desktopDir, '..', '..');
const node = (...args) => execFileSync(process.execPath, args, { cwd: repoRoot, stdio: 'inherit' });

node('native/binding/build.mjs');
node('native/engine/build.mjs', '--out', resolve(desktopDir, 'src-tauri/resources/engine'));
