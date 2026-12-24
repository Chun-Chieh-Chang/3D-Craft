/**
 * Bundles the engine process and stages everything it opens into native/target/engine: engine.mjs, the binding, OCCT's DLLs and node.exe. craft-host lets
 * the AppContainer read the files of that folder and nothing else. Run: npm run native:engine (after npm run native:binding).
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../..');
const OUT = join(ROOT, 'native/target/engine');
const BINDING = join(ROOT, 'native/target/binding');
const SDK = join(ROOT, 'native/.deps/occt-8.0.1/bin');

if (process.platform !== 'win32') throw new Error('the engine process is built on Windows only so far (roadmap M5: Linux)');
if (!existsSync(join(BINDING, 'occt_napi.node'))) throw new Error('native/target/binding/occt_napi.node is missing: run npm run native:binding');

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
await build({
  configFile: false,
  root: ROOT,
  logLevel: 'warn',
  plugins: [
    {
      name: 'engine-swaps',
      enforce: 'pre',
      resolveId(id) {
        if (id === 'comlink') return join(HERE, 'comlink.ts').replaceAll('\\', '/');
        // the WASM of libcascade (43 MB) and its loader are not used: main.ts gives the kernel the binding
        if (id.startsWith('libcascade/')) return '\0no-libcascade';
        return null;
      },
      load: (id) => (id === '\0no-libcascade' ? 'export default ""; export const createInstance = () => { throw new Error("the engine process has no WASM kernel"); };' : null),
    },
  ],
  // planegcs.wasm goes into the bundle as a data: URL
  build: { ssr: true, outDir: OUT, emptyOutDir: false, target: 'node22', assetsInlineLimit: 16 << 20, rollupOptions: { input: { engine: join(HERE, 'main.ts') }, output: { entryFileNames: '[name].mjs', codeSplitting: false } } },
  ssr: { noExternal: true },
});
for (const name of ['occt_napi.node', 'gen-meta.json']) copyFileSync(join(BINDING, name), join(OUT, name));
const dlls = readdirSync(SDK).filter((n) => n.toLowerCase().endsWith('.dll'));
if (!dlls.some((n) => /^tk/i.test(n)) || !dlls.includes('tbb12.dll')) throw new Error(`OCCT's DLLs are missing in ${SDK}`);
for (const name of dlls) copyFileSync(join(SDK, name), join(OUT, name));
copyFileSync(process.execPath, join(OUT, 'node.exe'));
// Node looks for the nearest package.json in the folders above; one that the sandbox may not read ends Node 26 (Node 22 goes on)
writeFileSync(join(OUT, 'package.json'), '{ "private": true, "type": "module" }\n');
const files = readdirSync(OUT);
console.log(`staged ${files.length} files, ${(files.reduce((n, f) => n + statSync(join(OUT, f)).size, 0) / 2 ** 20).toFixed(0)} MiB, Node ${process.version} -> ${OUT}`);
