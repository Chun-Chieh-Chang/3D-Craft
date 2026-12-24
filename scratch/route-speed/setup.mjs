// Prepares the probes on a fresh machine, from the repo root: node scratch/route-speed/setup.mjs
// Needs: npm ci and node scripts/setup-native-deps.mjs.
import { execSync } from 'node:child_process';
import { rolldown } from 'rolldown';
execSync('node native/binding/build.mjs', { stdio: 'inherit' });
const bundle = await rolldown({ input: 'scratch/route-speed/pool.ts', platform: 'node', external: [/^libcascade/, /^@salusoft89/] });
await bundle.write({ file: 'scratch/route-speed/pool.mjs', format: 'esm', codeSplitting: false });
console.log('ready');
