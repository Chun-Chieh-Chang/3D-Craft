import { defineConfig } from 'vitest/config';
export default defineConfig({
  test: { include: (process.env.Q12_FILE ?? 'tests/phase3/thread.test.ts').split(','), setupFiles: ['scratch/q12/swap.ts'], environment: 'node', testTimeout: 600_000, hookTimeout: 120_000, maxWorkers: 1, pool: 'forks' },
});
