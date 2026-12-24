// Prepares both probes on a fresh machine, from the repo root: node scratch/route-speed/setup.mjs
// Needs: npm ci, node scripts/setup-native-deps.mjs, and the VS build tools at the path in scratch/q12/addon/build.cmd.
import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rolldown } from 'rolldown';
const sh = (command, cwd = '.') => { console.log(`> ${command}`); execSync(command, { cwd, stdio: 'inherit' }); };
if (!existsSync('native/.deps/occt-8.0.1')) throw new Error('native/.deps/occt-8.0.1 is missing: run node scripts/setup-native-deps.mjs first');
if (!existsSync('scratch/q12/deps/node_modules')) sh('npm ci', 'scratch/q12/deps');
// what the test suite was recorded to call, plus what the product calls and no test does
const usage = { ...JSON.parse(readFileSync('scratch/q12/oc-usage-all.json', 'utf8')), ...JSON.parse(readFileSync('scratch/route-speed/oc-usage-extra.json', 'utf8')) };
mkdirSync('out', { recursive: true });
writeFileSync('out/oc-usage-merged.json', JSON.stringify(usage));
sh('node scratch/q12/gen.mjs out/oc-usage-merged.json');
// route-speed has its own register.inc (threads switch, BinTools) and CMakeLists.txt; the rest is q12's
for (const f of ['gen.cpp', 'gen-meta.json', 'runtime.h', 'approach_a.inc', 'build.cmd']) copyFileSync(`scratch/q12/addon/${f}`, `scratch/route-speed/addon/${f}`);
copyFileSync('scratch/q12/swap.ts', 'scratch/route-speed/swap.ts'); // same text, but it must load the native-oc.ts beside it
sh('scratch\\q12\\addon\\build.cmd gen.cpp');
sh('scratch\\route-speed\\addon\\build.cmd gen.cpp');
const bundle = await rolldown({ input: 'scratch/route-speed/pool.ts', platform: 'node', external: [/^libcascade/, /^@salusoft89/] });
await bundle.write({ file: 'scratch/route-speed/pool.mjs', format: 'esm', codeSplitting: false });
console.log('ready');
