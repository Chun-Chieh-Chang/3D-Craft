/**
 * End-to-end acceptance of an installed 3D-Builder MCP sidecar: initialize, tools/list, read-only calls, part, assembly, drawing,
 * exports and reopen. The launcher runs outside the repository with an empty PATH so a missing system Node cannot hide behind the
 * developer's own toolchain.
 *
 * Usage: node scripts/verify-mcp-acceptance.mjs <launcher> <workspace-root> [report.json]
 * Environment: MCP_ACCEPTANCE_MODE, MCP_ACCEPTANCE_NOTE, MCP_ACCEPTANCE_LIMITATIONS (JSON array), MCP_ACCEPTANCE_VERSION.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { appendFile, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const [launcherArg, rootArg, reportArg] = process.argv.slice(2);
assert.ok(launcherArg && rootArg, 'Usage: node scripts/verify-mcp-acceptance.mjs <launcher> <workspace-root> [report.json]');
const launcher = resolve(launcherArg);
const root = resolve(rootArg);
const reportPath = reportArg ? resolve(reportArg) : resolve('out/mcp-acceptance/report.json');
const windows = process.platform === 'win32';

const expectedVersion = process.env.MCP_ACCEPTANCE_VERSION ?? JSON.parse(await readFile(resolve('apps/desktop/src-tauri/tauri.conf.json'), 'utf8')).version;
const mode = process.env.MCP_ACCEPTANCE_MODE ?? 'isolated-local-approximation';
const note = process.env.MCP_ACCEPTANCE_NOTE ?? 'Launched outside the repository with an empty PATH and no system Node dependency.';
const limitations = process.env.MCP_ACCEPTANCE_LIMITATIONS
  ? JSON.parse(process.env.MCP_ACCEPTANCE_LIMITATIONS)
  : ['The launcher was staged by the release pipeline, not extracted from the signed installer.'];

await mkdir(root, { recursive: true });
const runDir = await mkdtemp(join(root, 'acceptance-'));
const evidenceDir = join(runDir, 'evidence');
await mkdir(evidenceDir, { recursive: true });
const stepsPath = join(evidenceDir, 'steps.jsonl');
const stderrPath = join(evidenceDir, 'server-stderr.log');
const stderrStream = createWriteStream(stderrPath);
const startedAt = new Date().toISOString();
const steps = [];
const artifacts = [];

const environment = {
  mode,
  launcher,
  runDir,
  cwd: runDir,
  path: windows ? '' : process.env.PATH ?? '',
  systemNodeDependency: false,
  locale: 'zh-TW',
  live: 'off',
  clientNodeVersion: process.version,
  note,
};

async function recordStep(name, fn) {
  const began = Date.now();
  try {
    const data = await fn();
    const entry = { name, status: 'passed', ms: Date.now() - began, data };
    steps.push(entry);
    await appendFile(stepsPath, JSON.stringify(entry) + '\n');
    return data;
  } catch (error) {
    const entry = { name, status: 'failed', ms: Date.now() - began, error: error instanceof Error ? error.stack ?? error.message : String(error) };
    steps.push(entry);
    await appendFile(stepsPath, JSON.stringify(entry) + '\n');
    throw error;
  }
}

async function addArtifact(relativePath) {
  const path = join(runDir, relativePath);
  const bytes = await readFile(path);
  const info = await stat(path);
  assert.ok(info.size > 0, `${relativePath} is empty`);
  const item = { path: relativePath, bytes: info.size, sha256: createHash('sha256').update(bytes).digest('hex') };
  artifacts.push(item);
  return item;
}

async function saveImages(result, prefix) {
  const images = result.content.filter((item) => item.type === 'image');
  for (let index = 0; index < images.length; index++) {
    const image = images[index];
    assert.equal(image.mimeType, 'image/png');
    const relativePath = join('evidence', `${prefix}${images.length > 1 ? `-${index + 1}` : ''}.png`);
    await writeFile(join(runDir, relativePath), Buffer.from(image.data, 'base64'));
    await addArtifact(relativePath);
  }
  return images.length;
}

const childEnv = windows
  ? { SystemRoot: process.env.SystemRoot ?? 'C:\\Windows', WINDIR: process.env.WINDIR ?? 'C:\\Windows', PATH: '', TEMP: runDir, TMP: runDir }
  : { PATH: process.env.PATH ?? '', HOME: runDir, TMPDIR: runDir };
const transport = new StdioClientTransport({
  command: launcher,
  args: ['--workspace', runDir, '--locale', 'zh-TW'],
  cwd: runDir,
  env: { ...childEnv, THREEDB_WORKSPACE: runDir, THREEDB_LOCALE: 'zh-TW', THREEDB_LIVE: 'off' },
  stderr: 'pipe',
});
transport.stderr?.pipe(stderrStream);
const client = new Client({ name: 'mcp-clean-acceptance', version: '1' });

async function call(name, args = {}) {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`${name}: ${JSON.stringify(result.content)}`);
  return result;
}

function text(result) {
  const item = result.content.find((entry) => entry.type === 'text');
  assert.ok(item, 'tool response has no text content');
  return JSON.parse(item.text);
}

function planeRef(elements, sign) {
  const hits = elements.filter((element) => element.ref.kind === 'face' && element.geometry?.kind === 'plane' && element.geometry.normal?.[1] * sign > 0.999);
  assert.equal(hits.length, 1, `expected one plane with y normal sign ${sign}`);
  return hits[0].ref;
}

let failure;
try {
  await recordStep('initialize-tools-list-read-only-calls', async () => {
    await client.connect(transport);
    assert.deepEqual(client.getServerVersion(), { name: '3d-builder', version: expectedVersion });
    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    assert.ok(names.length >= 39, `expected at least 39 tools, got ${names.length}`);
    assert.equal(new Set(names).size, names.length, 'tool names repeat');
    for (const required of ['part_new', 'part_open', 'part_save', 'cad_execute_feature', 'assembly_new', 'assembly_apply_commands', 'drawing_plan', 'drawing_create', 'drawing_export', 'drawing_open']) {
      assert.ok(names.includes(required), `missing tool ${required}`);
    }
    const live = text(await call('live_status'));
    assert.equal(live.listening, false);
    assert.equal(live.connected ?? false, false);
    const status = text(await call('session_status'));
    assert.ok(status.heapBytes > 0);
    const reference = await call('command_reference', { topic: 'example' });
    assert.ok((reference.content[0].text ?? '').length > 100);
    await writeFile(join(evidenceDir, 'tools.json'), JSON.stringify(tools, null, 2) + '\n');
    await addArtifact(join('evidence', 'tools.json'));
    return { serverVersion: client.getServerVersion(), tools: names.length, live, heapBytes: status.heapBytes };
  });

  await recordStep('part-build-save-export-reopen', async () => {
    await call('part_new');
    const built = await call('cad_execute_feature', { feature: { operation: 'create_primitive', shape: 'box', id: 'base', width: 40, depth: 30, height: 10 } });
    assert.ok(Math.abs(text(built).current.mass.volume - 12000) < 1e-6);
    await saveImages(built, 'part-built');
    const inspected = text(await call('cad_inspect_geometry'));
    assert.ok(Math.abs(inspected[0].mass.volume - 12000) < 1e-6);
    const partPath = 'part blank.3dbx';
    const saved = text(await call('part_save', { path: partPath }));
    assert.ok(saved.bytes > 0);
    for (const [path, format] of [['part blank.step', 'step'], ['part blank.stl', 'stl'], ['part blank.3mf', '3mf']]) {
      await call('export_file', { path, format });
      await addArtifact(path);
    }
    await addArtifact(partPath);
    await call('part_new');
    await call('part_open', { path: partPath });
    const reopened = text(await call('part_summary'));
    assert.ok(Math.abs(reopened.mass.volume - 12000) < 1e-6);
    return { partPath, volume: reopened.mass.volume, exports: 3 };
  });

  await recordStep('assembly-preview-mate-save-export-reopen', async () => {
    await call('part_new');
    const cap = await call('cad_execute_feature', { feature: { operation: 'create_primitive', shape: 'box', id: 'cap', width: 16, depth: 16, height: 4 } });
    assert.ok(Math.abs(text(cap).current.mass.volume - 1024) < 1e-6);
    const capPath = 'cap blank.3dbx';
    await call('part_save', { path: capPath });
    await addArtifact(capPath);
    await call('assembly_new');
    const baseElements = text(await call('assembly_query_elements', { path: 'part blank.3dbx' })).elements;
    const capElements = text(await call('assembly_query_elements', { path: capPath })).elements;
    const top = planeRef(baseElements, 1);
    const bottom = planeRef(capElements, -1);
    const commands = [
      { type: 'insertComponent', file: { id: 'base-file', path: 'part blank.3dbx' }, component: { id: 'base', file: 'base-file', instance: 1, fixed: true, placement: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } } },
      { type: 'insertComponent', file: { id: 'cap-file', path: capPath }, component: { id: 'cap', file: 'cap-file', instance: 1, fixed: false, placement: { position: [0, 10, 0], rotation: [0, 0, 0, 1] } } },
      { type: 'insertMate', mate: { id: 'seat', name: 'Seat', type: 'coincident', align: 'antiAligned', suppressed: false, a: { component: 'base', ref: top }, b: { component: 'cap', ref: bottom } } },
    ];
    const trial = await call('assembly_apply_commands', { commands, dry_run: true, interference: true, preview: { size: 128 } });
    assert.equal(text(trial).committed, false);
    assert.equal(text(trial).interference.status, 'clear');
    await saveImages(trial, 'assembly-preview');
    assert.deepEqual(text(await call('assembly_inspect')).components, []);
    const applied = text(await call('assembly_apply_commands', { commands }));
    assert.equal(applied.committed, true);
    assert.equal(applied.mates[0].status, 'ok');
    const inspected = text(await call('assembly_inspect', { interference: true, preview: { size: 128 } }));
    assert.equal(inspected.components.length, 2);
    assert.equal(inspected.mates[0].status, 'ok');
    assert.equal(inspected.interference.status, 'clear');
    await saveImages(await call('assembly_inspect', { interference: true, preview: { size: 128 } }), 'assembly-inspected');
    const assemblyPath = 'jig blank.3dba';
    await call('assembly_save', { path: assemblyPath });
    await addArtifact(assemblyPath);
    for (const [path, format] of [['jig blank.step', 'step'], ['jig blank.csv', 'bom_csv']]) {
      await call('assembly_export', { path, format });
      await addArtifact(path);
    }
    await call('assembly_new');
    const reopened = text(await call('assembly_open', { path: assemblyPath }));
    assert.equal(reopened.opened, true);
    const afterOpen = text(await call('assembly_inspect', { interference: true }));
    assert.deepEqual(afterOpen.components, inspected.components);
    assert.equal(afterOpen.mates[0].status, 'ok');
    return { assemblyPath, components: afterOpen.components.length, mates: afterOpen.mates.length, interference: afterOpen.interference.status };
  });

  await recordStep('drawing-plan-create-inspect-export-reopen', async () => {
    await call('part_open', { path: 'part blank.3dbx' });
    const plan = text(await call('drawing_plan', { thumbnails: false }));
    assert.equal(plan.main.length, 6);
    const drawingPath = 'drawing blank.3dbd';
    const created = await call('drawing_create', { path: drawingPath, title: { material: 'S45C', generalTolerance: 'ISO 2768-mK' }, picture: true });
    const createdData = text(created);
    assert.equal(createdData.drawing.checks.coverage.complete, true);
    assert.equal(createdData.drawing.checks.clutter.count, 0);
    assert.deepEqual(createdData.drawing.checks.failed, []);
    assert.equal(createdData.drawing.checks.outside, 0);
    assert.deepEqual(createdData.drawing.checks.glyphs.missing, []);
    await saveImages(created, 'drawing-created');
    await addArtifact(drawingPath);
    const inspected = text(await call('drawing_inspect'));
    assert.ok(inspected.dimensions.length > 0);
    assert.equal(inspected.report.checks.coverage.complete, true);
    for (const [path, format] of [['drawing blank.pdf', 'pdf'], ['drawing blank.svg', 'svg'], ['drawing blank.dxf', 'dxf']]) {
      await call('drawing_export', { path, format, release: true });
      await addArtifact(path);
    }
    await call('drawing_open', { path: drawingPath });
    const reopened = text(await call('drawing_inspect'));
    assert.equal(reopened.report.checks.coverage.complete, true);
    assert.deepEqual(reopened.dimensions, inspected.dimensions);
    await saveImages(await call('drawing_picture'), 'drawing-reopened');
    return { drawingPath, dimensions: reopened.dimensions.length, exports: 3 };
  });

  await recordStep('artifact-integrity', async () => {
    for (const required of ['part blank.3dbx', 'part blank.step', 'part blank.stl', 'part blank.3mf', 'cap blank.3dbx', 'jig blank.3dba', 'jig blank.step', 'jig blank.csv', 'drawing blank.3dbd', 'drawing blank.pdf', 'drawing blank.svg', 'drawing blank.dxf']) {
      assert.ok(artifacts.some((item) => item.path === required), `missing artifact ${required}`);
    }
    const signatures = {
      'part blank.step': /^ISO-10303-21;/,
      'jig blank.step': /^ISO-10303-21;/,
      'part blank.3mf': /^PK\x03\x04/,
      'drawing blank.pdf': /^%PDF-/,
      'drawing blank.svg': /<svg[\s>]/,
      'drawing blank.dxf': /SECTION/, // DXF opens with the group code line "0" before "SECTION"
    };
    for (const [path, pattern] of Object.entries(signatures)) {
      const head = (await readFile(join(runDir, path))).subarray(0, 64).toString('latin1');
      assert.match(head, pattern, `${path} does not match ${pattern}`);
    }
    const csv = await readFile(join(runDir, 'jig blank.csv'));
    assert.ok(csv[0] === 0xef && csv[1] === 0xbb && csv[2] === 0xbf, 'BOM csv has no UTF-8 byte order mark');
    return { artifacts: artifacts.length };
  });
} catch (error) {
  failure = error;
} finally {
  await client.close().catch(() => {});
  stderrStream.end();
}

const report = {
  startedAt,
  finishedAt: new Date().toISOString(),
  status: failure ? 'failed' : 'passed',
  environment,
  summary: {
    steps: steps.length,
    passed: steps.filter((step) => step.status === 'passed').length,
    failed: steps.filter((step) => step.status === 'failed').length,
    artifacts: artifacts.length,
  },
  steps,
  artifacts,
  failure: failure ? (failure instanceof Error ? failure.stack ?? failure.message : String(failure)) : null,
  limitations,
};
await mkdir(resolve(reportPath, '..'), { recursive: true });
await writeFile(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ status: report.status, runDir, reportPath, summary: report.summary }));
if (failure) process.exitCode = 1;
