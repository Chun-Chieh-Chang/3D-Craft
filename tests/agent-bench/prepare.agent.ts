// Lays out one attempt's workspace (AGENT_BENCH_DIR) for one task (AGENT_BENCH_TASK): its files and prompt.txt. Run by scripts/agent-bench.mjs.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'vitest';
import { taskById } from './tasks';

it('prepares the workspace', async () => {
  const dir = process.env.AGENT_BENCH_DIR;
  const id = process.env.AGENT_BENCH_TASK;
  if (!dir || !id) throw new Error('AGENT_BENCH_DIR and AGENT_BENCH_TASK name the workspace and the task');
  const task = taskById(id);
  await task.prepare(dir);
  writeFileSync(join(dir, 'prompt.txt'), task.prompt);
});
