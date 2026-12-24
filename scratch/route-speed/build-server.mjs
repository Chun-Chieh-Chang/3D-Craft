// Bundles server-entry.ts into out/bench-server: node scratch/route-speed/build-server.mjs (from the repo root)
import { build } from 'vite';
import { resolve } from 'node:path';
await build({ configFile: false, root: 'apps/mcp', logLevel: 'warn', build: { ssr: true, outDir: resolve('out/bench-server'), emptyOutDir: true, target: 'node22', rollupOptions: { input: { server: resolve('scratch/route-speed/server-entry.ts') }, output: { entryFileNames: '[name].mjs' } } }, ssr: { noExternal: [/^@3db\//] } });
console.log('ready');
