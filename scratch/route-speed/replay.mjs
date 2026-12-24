// Replays the tool calls Claude made in agent benchmark attempts, on one engine, timing each call.
//   node scratch/route-speed/replay.mjs <wasm|native> <out.json> <attempt dir>...
// Each attempt runs in a fresh copy of its starting workspace (<attempt dir>/../../_start/<task>), one server per attempt as in the benchmark.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
const [engine, out, ...dirs] = process.argv.slice(2);
const rows = [];
for (const d of dirs) {
  const dir = resolve(d), name = basename(dir), lines = readFileSync(join(dir, 'transcript.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const calls = [], results = new Map();
  for (const l of lines) for (const c of Array.isArray(l.message?.content) ? l.message.content : []) {
    if (l.type === 'assistant' && c.type === 'tool_use' && c.name.startsWith('mcp__3d-craft__')) calls.push({ id: c.id, name: c.name.slice(15), input: c.input });
    if (l.type === 'user' && c.type === 'tool_result') results.set(c.tool_use_id, !!c.is_error);
  }
  const work = resolve('out/replay', `${engine}-${process.pid}-${name}`);
  rmSync(work, { recursive: true, force: true }); mkdirSync(dirname(work), { recursive: true });
  cpSync(join(dirname(dirname(dir)), '_start', name.replace(/-\d+$/, '')), work, { recursive: true });
  // absolute paths of the attempt's workspace, however the model wrote them
  const swap = (v) => typeof v === 'string' ? v.replaceAll(dir, work).replaceAll(dir.replaceAll('\\', '/'), work.replaceAll('\\', '/')) : Array.isArray(v) ? v.map(swap) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, swap(x)])) : v;
  const t0 = performance.now();
  const client = new Client({ name: 'replay', version: '1' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['out/bench-server/server.mjs', '--workspace', work], env: { ...process.env, ENGINE: engine, THREEDB_LIVE: 'off' }, stderr: 'ignore' }));
  await client.listTools();
  const start = performance.now() - t0, done = [];
  for (const c of calls) {
    const t = performance.now(); let error, text = '';
    try { const r = await client.callTool({ name: c.name, arguments: swap(c.input) }, undefined, { timeout: 600_000 }); error = !!r.isError; text = r.content.map((x) => x.text ?? x.type).join('\n').replaceAll(work, '').replaceAll(JSON.stringify(work).slice(1, -1), ''); }
    catch (e) { error = true; text = `THROWN ${e.message}`; }
    done.push({ name: c.name, ms: performance.now() - t, error, wasError: results.get(c.id) ?? null, hash: createHash('sha1').update(text.replace(/"(ms|rebuildMs|heapBytes)": *[^,\n}]*/g, '')).digest('hex').slice(0, 10), text });
  }
  await client.close(); rmSync(work, { recursive: true, force: true });
  const end = lines.findLast((l) => l.type === 'result');
  rows.push({ name, engine, start, tools: done.reduce((a, c) => a + c.ms, 0), calls: done, recordedMs: end?.duration_ms ?? null, recordedApiMs: end?.duration_api_ms ?? null });
  const r = rows.at(-1);
  console.log(engine, name, `start ${r.start.toFixed(0)} tools ${r.tools.toFixed(0)} ms, ${done.length} calls, error flag differs from the recording: ${done.filter((c) => c.wasError !== null && c.error !== c.wasError).length}`);
}
writeFileSync(out, JSON.stringify(rows, null, 1));
