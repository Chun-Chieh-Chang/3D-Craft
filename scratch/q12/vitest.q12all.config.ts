import { defineConfig } from 'vitest/config';
// the whole suite with the usage recorder (main config's include, plain sequencer)
export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tests/**/*.test.ts'],
    setupFiles: ['scratch/q12/instrument.ts'], environment: 'node', testTimeout: 600_000, hookTimeout: 300_000, maxWorkers: 4,
  },
});
