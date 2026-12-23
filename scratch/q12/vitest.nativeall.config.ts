import { defineConfig } from 'vitest/config';
// the whole suite on the native binding (same include as the recording run)
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
    setupFiles: ['scratch/q12/swap.ts'], environment: 'node', testTimeout: 600_000, hookTimeout: 300_000, maxWorkers: 4, pool: 'forks',
  },
});
