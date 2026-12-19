import { defineConfig } from 'vitest/config';

/**
 * The agent benchmark's own runs (scripts/agent-bench.mjs): not part of `npm test`, which only takes `*.test.ts`. AGENT_BENCH_STEP names the file to run:
 * `prepare` lays out a task's workspace, `judge` measures what the agent left there.
 */
export default defineConfig({
  test: {
    include: [`tests/agent-bench/${process.env.AGENT_BENCH_STEP ?? 'judge'}.agent.ts`],
    environment: 'node',
    testTimeout: 300_000,
    hookTimeout: 120_000,
    maxWorkers: 1,
  },
});
