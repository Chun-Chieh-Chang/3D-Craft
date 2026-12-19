#!/usr/bin/env node
// The agent benchmark (tests/agent-bench/README.md): each task, a number of times, given to Claude Code with only the 3d-builder MCP tools; what it
// leaves in its workspace is then judged by measurement. Run on this computer by hand: every attempt is a real Claude run billed to the signed-in account.
//
//   npm run bench:agent                        all eight tasks, three times each
//   npm run bench:agent -- --tasks part-flange --repeat 1
//   npm run bench:agent -- --model haiku       the agent is that model (an alias or a full id); without it, the signed-in account's default. The run records which
//   npm run bench:agent -- --judge out/agent-bench/<run>   judge (again) a run already made
//   npm run bench:agent -- --selftest           check the judges only (no Claude run)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const CONFIG = 'tests/agent-bench/vitest.agent-bench.config.ts';
const TASK_IDS = ['part-flange', 'part-shaft', 'assembly-jig', 'drawing-plate', 'rebuild-vblock', 'rebuild-plate', 'modify-plate', 'impossible-holes'];
const ATTEMPT_MINUTES = 30;

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : fallback;
};
/** The model name goes to a shell (`shell: true` below), so only what a model alias or id is made of is let through. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:\[\]-]*$/;

/** Runs one vitest step of the benchmark (prepare, judge, selftest) with its environment; fails loudly. */
function vitestStep(step, env) {
  const r = spawnSync('npx', ['vitest', 'run', '--config', CONFIG], {
    cwd: ROOT, shell: true, stdio: 'inherit', env: { ...process.env, AGENT_BENCH_STEP: step, ...env },
  });
  if (r.status !== 0) throw new Error(`the ${step} step failed (exit ${r.status})`);
}

/** One attempt: Claude Code in the workspace with only the 3d-builder tools; its stream is kept as transcript.jsonl. */
function attempt(dir, prompt, model) {
  const server = join(ROOT, 'apps/mcp/dist/server.mjs');
  writeFileSync(join(dir, 'mcp.json'), JSON.stringify({ mcpServers: { '3d-builder': { command: 'node', args: [server, '--workspace', dir], env: { THREEDB_LIVE: 'off' } } } }, null, 1));
  return new Promise((done) => {
    const started = Date.now();
    const claudeArgs = ['-p', '--mcp-config', 'mcp.json', '--strict-mcp-config', '--allowedTools', 'mcp__3d-builder', '--output-format', 'stream-json', '--verbose'];
    if (model) claudeArgs.push('--model', model);
    const child = spawn('claude', claudeArgs, { cwd: dir, shell: true });
    const out = [];
    const err = [];
    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => err.push(b));
    const timer = setTimeout(() => child.kill(), ATTEMPT_MINUTES * 60_000);
    child.on('close', (code) => {
      clearTimeout(timer);
      writeFileSync(join(dir, 'transcript.jsonl'), Buffer.concat(out));
      writeFileSync(join(dir, 'stderr.log'), Buffer.concat(err));
      done({ exit: code, wallMs: Date.now() - started });
    });
    child.stdin.end(prompt);
  });
}

/** What the transcript says about the attempt: tool calls, cost, tokens, how it ended, and its last words (kept for reading, never judged). */
function attemptFacts(dir) {
  const path = join(dir, 'transcript.jsonl');
  const lines = existsSync(path) ? readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
  const tools = [];
  for (const l of lines) if (l.type === 'assistant') for (const c of l.message?.content ?? []) if (c.type === 'tool_use') tools.push(c.name.replace(/^mcp__3d-builder__/, ''));
  const result = lines.findLast((l) => l.type === 'result');
  // the model Claude Code says it ran (its `system` `init` event), which is what the flag asked for or, with no flag, the account's default
  const model = lines.find((l) => l.type === 'system' && l.subtype === 'init')?.model ?? null;
  return {
    model,
    finished: result?.subtype === 'success' && !result?.is_error,
    toolCalls: tools.length,
    tools,
    turns: result?.num_turns ?? null,
    durationMs: result?.duration_ms ?? null,
    costUsd: result?.total_cost_usd ?? null,
    outputTokens: result?.usage?.output_tokens ?? null,
    lastWords: typeof result?.result === 'string' ? result.result : null,
  };
}

const median = (v) => {
  const s = v.filter((x) => typeof x === 'number').sort((a, b) => a - b);
  return s.length ? s[Math.floor((s.length - 1) / 2)] : null;
};

/** The report of a run: per task, k of n passed and the checks that failed; per attempt, its facts. */
function report(runDir) {
  const titles = JSON.parse(readFileSync(join(runDir, 'tasks.json'), 'utf8'));
  const attempts = readdirSync(runDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  const rows = attempts.map((name) => {
    const dir = join(runDir, name);
    const verdict = existsSync(join(dir, 'verdict.json')) ? JSON.parse(readFileSync(join(dir, 'verdict.json'), 'utf8')) : null;
    return { name, task: name.replace(/-\d+$/, ''), verdict, facts: attemptFacts(dir) };
  });
  const runInfo = existsSync(join(runDir, 'run.json')) ? JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8')) : {};
  const lines = ['# 代理基準成績', '', `執行：\`${runDir.replace(ROOT, '.').split('\\').join('/')}\``, '', `模型：${[...new Set(rows.map((r) => r.facts.model).filter(Boolean))].join('、') || '（紀錄裡沒有）'}（要求：${runInfo.model ?? '未記錄；這是加入 --model 之前的執行'}）`, '',
    '| 題目 | 通過 | 回合（中位數） | 工具呼叫（中位數） | 秒（中位數） | 成本 USD（合計） | 沒過的檢查 |', '|---|---|---|---|---|---|---|'];
  const summary = [];
  for (const task of [...new Set(rows.map((r) => r.task))]) {
    const rs = rows.filter((r) => r.task === task);
    const passed = rs.filter((r) => r.verdict?.pass).length;
    const failed = [...new Set(rs.flatMap((r) => (r.verdict?.checks ?? []).filter((c) => !c.pass).map((c) => c.name)))];
    const cost = rs.reduce((a, r) => a + (r.facts.costUsd ?? 0), 0);
    const ms = median(rs.map((r) => r.facts.durationMs));
    summary.push({ task, passed, attempts: rs.length, cost });
    lines.push(`| ${titles[task] ?? task} | ${passed}/${rs.length} | ${median(rs.map((r) => r.facts.turns)) ?? '—'} | ${median(rs.map((r) => r.facts.toolCalls)) ?? '—'} | ${ms === null ? '—' : Math.round(ms / 1000)} | ${cost.toFixed(2)} | ${failed.join('；') || '—'} |`);
  }
  const total = summary.reduce((a, s) => ({ passed: a.passed + s.passed, attempts: a.attempts + s.attempts, cost: a.cost + s.cost }), { passed: 0, attempts: 0, cost: 0 });
  lines.push('', `合計：${total.passed}/${total.attempts} 次通過，成本 ${total.cost.toFixed(2)} USD（Claude Code 回報的官方定價，非實際帳單）。`, '', '## 每次嘗試', '');
  for (const r of rows) {
    lines.push(`### ${r.name}：${r.verdict ? (r.verdict.pass ? '通過' : '未通過') : '未判分'}${r.facts.finished ? '' : '（Claude 未正常結束）'}`);
    for (const c of r.verdict?.checks ?? []) lines.push(`- ${c.pass ? '✓' : '✗'} ${c.name}${c.pass || c.detail === undefined ? '' : `：\`${JSON.stringify(c.detail).slice(0, 300)}\``}`);
    lines.push(`- 工具：${r.facts.tools.join(' → ') || '（無）'}`, '');
  }
  writeFileSync(join(runDir, 'report.md'), lines.join('\n'));
  writeFileSync(join(runDir, 'report.json'), JSON.stringify({ summary, total, attempts: rows }, null, 1));
  console.log(lines.slice(0, lines.indexOf('## 每次嘗試')).join('\n'));
}

async function main() {
  if (args.includes('--selftest')) return vitestStep('selftest', {});
  const judgeOnly = opt('judge');
  if (judgeOnly) {
    const runDir = resolve(judgeOnly);
    vitestStep('judge', { AGENT_BENCH_DIR: runDir });
    return report(runDir);
  }
  const model = opt('model');
  if (args.includes('--model') && (model === undefined || model.startsWith('-'))) throw new Error('--model needs a model alias or id after it');
  if (model !== undefined && !MODEL_NAME.test(model)) throw new Error(`--model is a model alias or id (letters, digits, . _ : - [ ]), not ${JSON.stringify(model)}`);
  const tasks = (opt('tasks', TASK_IDS.join(','))).split(',');
  const repeat = Number(opt('repeat', '3'));
  if (!(Number.isInteger(repeat) && repeat >= 1)) throw new Error(`--repeat is a whole number of at least 1, not ${opt('repeat')}`);
  for (const t of tasks) if (!TASK_IDS.includes(t)) throw new Error(`no task ${t}; the tasks are ${TASK_IDS.join(', ')}`);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const runDir = join(ROOT, 'out', 'agent-bench', stamp);
  mkdirSync(runDir, { recursive: true });

  console.log('building the MCP server (the agent uses apps/mcp/dist/server.mjs)…');
  if (spawnSync('npm', ['run', 'mcp:build'], { cwd: ROOT, shell: true, stdio: 'inherit' }).status !== 0) throw new Error('npm run mcp:build failed');
  const version = spawnSync('claude', ['--version'], { shell: true, encoding: 'utf8' }).stdout.trim();
  const head = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).stdout.trim();
  writeFileSync(join(runDir, 'run.json'), JSON.stringify({ started: new Date().toISOString(), head, claude: version, model: model ?? '（帳號預設）', tasks, repeat }, null, 1));

  for (const task of tasks) {
    for (let n = 1; n <= repeat; n++) {
      const dir = join(runDir, `${task}-${n}`);
      mkdirSync(dir);
      vitestStep('prepare', { AGENT_BENCH_TASK: task, AGENT_BENCH_DIR: dir });
      const prompt = readFileSync(join(dir, 'prompt.txt'), 'utf8');
      console.log(`[${new Date().toLocaleTimeString()}] ${task} #${n}: Claude is working…`);
      const r = await attempt(dir, prompt, model);
      const f = attemptFacts(dir);
      console.log(`[${new Date().toLocaleTimeString()}] ${task} #${n}: done in ${Math.round(r.wallMs / 1000)} s, ${f.toolCalls} tool calls, ${f.costUsd?.toFixed(2) ?? '?'} USD${f.finished ? '' : ' (did not finish normally)'}`);
      // Claude that stopped before calling a single tool did not attempt the task (a sign-in that ran out, a usage limit): the rest would end the same
      // way, so the run stops here rather than score them as the agent's failures
      if (!f.finished && f.toolCalls === 0) throw new Error(`Claude did not start on the task, so the run stops (${dir}):\n${f.lastWords ?? readFileSync(join(dir, 'stderr.log'), 'utf8').slice(0, 500)}`);
    }
  }
  vitestStep('judge', { AGENT_BENCH_DIR: runDir });
  report(runDir);
}

main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
