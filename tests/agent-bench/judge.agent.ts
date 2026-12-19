// Judges every attempt of a run (AGENT_BENCH_DIR: out/agent-bench/<run>) and writes verdict.json beside it, plus tasks.json (the titles) for the report.
// A failed task is a score, not a failed test: this file fails only when a judge itself cannot run.
import { readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { it } from 'vitest';
import { TASKS, taskById } from './tasks';

it('judges every attempt', async () => {
  const runDir = process.env.AGENT_BENCH_DIR;
  if (!runDir) throw new Error('AGENT_BENCH_DIR names the run to judge');
  writeFileSync(join(runDir, 'tasks.json'), JSON.stringify(Object.fromEntries(TASKS.map((t) => [t.id, t.title])), null, 1));
  const attempts = readdirSync(runDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  if (attempts.length === 0) throw new Error(`no attempt in ${runDir}`);
  for (const name of attempts) {
    const verdict = await taskById(name.replace(/-\d+$/, '')).judge(join(runDir, name));
    writeFileSync(join(runDir, name, 'verdict.json'), JSON.stringify(verdict, null, 1));
    console.log(`${verdict.pass ? 'PASS' : 'FAIL'} ${name}`);
  }
});
