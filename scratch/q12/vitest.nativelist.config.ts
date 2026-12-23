import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
import { defineConfig } from 'vitest/config';
// the whole suite on the native binding (same include as the recording run)
export default defineConfig({
  test: {
    include: process.env.Q12_LIST ? require('node:fs').readFileSync(process.env.Q12_LIST, 'utf8').split(/\r?\n/).filter(Boolean) : ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
    setupFiles: ['scratch/q12/swap.ts'], environment: 'node', testTimeout: 600_000, hookTimeout: 300_000, maxWorkers: 4, pool: 'forks',
  },
});
