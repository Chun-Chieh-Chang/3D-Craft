/**
 * The server as Claude Code uses it (ADR 0237): the built `dist/server.mjs` started as a child process, spoken to over stdio by the official MCP client,
 * and the built `dist/cli.mjs` run as a user runs it. Nothing of either is imported: what passes is what a real client sees. Both are in this one file
 * so that `vite build` (which empties `dist`) runs once: two files building at once would delete each other's output while it is in use.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, existsSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { LoggingMessageNotificationSchema, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { PLATE_WITH_HOLE, PLATE_WITH_HOLE_VOLUME } from '../src/examples';

const here = resolve(__dirname, '..');
let root: string;
let client: Client;
const logs: unknown[] = [];

beforeAll(async () => {
  execFileSync(process.execPath, [resolve(here, '../../node_modules/vite/bin/vite.js'), 'build'], { cwd: here, stdio: 'ignore' });
  root = mkdtempSync(join(tmpdir(), '3db-e2e-'));
  client = new Client({ name: 'e2e', version: '1' });
  client.setNotificationHandler(LoggingMessageNotificationSchema, (n) => {
    logs.push(n.params.data);
  });
  await client.connect(new StdioClientTransport({ command: 'node', args: [join(here, 'dist', 'server.mjs')], env: { ...process.env, THREEDB_WORKSPACE: root } as Record<string, string>, stderr: 'ignore' }));
}, 120_000);
afterAll(async () => {
  await client?.close();
  rmSync(root, { recursive: true, force: true });
});

const call = async (name: string, args: Record<string, unknown> = {}) => (await client.callTool({ name, arguments: args })) as CallToolResult;
const json = (r: CallToolResult) => JSON.parse((r.content[0] as { text: string }).text);

it('tells the client how to work, and lists its tools', async () => {
  expect(client.getInstructions()).toMatch(/apply_commands/);
  const { tools } = await client.listTools();
  expect(tools.map((t) => t.name).sort()).toEqual(['apply_commands', 'assembly_apply_commands', 'assembly_export', 'assembly_inspect', 'assembly_new', 'assembly_open', 'assembly_query_elements', 'assembly_save', 'cad_execute_feature', 'cad_export_manufacturing', 'cad_get_viewport_screenshot', 'cad_inspect_geometry', 'command_reference', 'drawing_annotate', 'drawing_apply', 'drawing_complete', 'drawing_create', 'drawing_export', 'drawing_inspect', 'drawing_open', 'drawing_picture', 'drawing_plan', 'drawing_save', 'drawing_text_size', 'drawing_tolerance', 'drawing_undo', 'export_file', 'live_status', 'part_new', 'part_open', 'part_outline_reference', 'part_save', 'part_summary', 'part_verify_against_2d', 'part_verify_outline', 'query_elements', 'rebuild_events', 'recognize_features', 'render_view', 'session_status', 'undo']);
});

it('releases the live listener when the MCP client closes its input pipe', async () => {
  const child = spawn(process.execPath, [join(here, 'dist', 'server.mjs')], {
    env: { ...process.env, THREEDB_WORKSPACE: root, THREEDB_LIVE: 'on', THREEDB_LIVE_PORT: '0' },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  let socket: WebSocket | undefined;
  try {
    const [ready] = await once(child.stderr, 'data', { signal: AbortSignal.timeout(5000) });
    const port = /live link code (\d+)-/.exec(String(ready))?.[1];
    expect(port).toBeDefined();
    socket = new WebSocket(`ws://127.0.0.1:${port}`);
    await once(socket, 'open', { signal: AbortSignal.timeout(5000) });
    const exited = once(child, 'exit', { signal: AbortSignal.timeout(1500) });
    child.stdin.end();
    expect(await exited).toEqual([0, null]);
  } finally {
    socket?.close();
    child.kill();
  }
});

it('serves the four standard CAD tools over the real stdio transport', async () => {
  await call('part_new');
  const built = await call('cad_execute_feature', { feature: { operation: 'create_primitive', shape: 'box', id: 'standard', width: 10, depth: 20, height: 30 } });
  expect(built.isError, JSON.stringify(built.content[0])).toBeFalsy();
  expect(json(built).current.mass.volume).toBeCloseTo(6000, 6);
  expect(built.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
  const inspection = await call('cad_inspect_geometry');
  expect(json(inspection)[0].mass.volume).toBeCloseTo(6000, 6);
  expect((await call('cad_get_viewport_screenshot', { camera: 'right', size: 128 })).content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
  expect((await call('cad_export_manufacturing', { path: 'standard.stl', format: 'stl', meshTolerance: 0.01 })).isError).toBeFalsy();
  expect(existsSync(join(root, 'standard.stl'))).toBe(true);
  await call('part_new');
});

it('builds a separate assembly over stdio and leaves the part session intact', async () => {
  const file = 'assembly-source.3dbx';
  writeFileSync(join(root, file), readFileSync(resolve(here, '../../tests/golden/locating-plate.3dbx')));
  expect((await call('assembly_new')).isError).toBeFalsy();
  const source = await call('assembly_query_elements', { path: file });
  expect(source.isError, JSON.stringify(source.content[0])).toBeFalsy();
  expect(json(source).elements).toContainEqual(expect.objectContaining({ ref: expect.objectContaining({ name: 'extrude1:cap:end' }) }));
  const commands = [{ type: 'insertComponent', file: { id: 'file', path: file }, component: {
    id: 'plate', file: 'file', instance: 1, fixed: true, placement: { position: [0, 0, 0], rotation: [0, 0, 0, 1] },
  } }];
  const trial = await call('assembly_apply_commands', { commands, dry_run: true, preview: { size: 128 } });
  expect(trial.isError, JSON.stringify(trial.content[0])).toBeFalsy();
  expect(trial.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
  expect(json(await call('assembly_inspect')).components).toEqual([]);
  const applied = await call('assembly_apply_commands', { commands });
  expect(json(applied)).toMatchObject({ committed: true, components: [{ id: 'plate', dof: 0 }] });
  expect((await call('assembly_save', { path: 'jig.3dba' })).isError).toBeFalsy();
  expect(existsSync(join(root, 'jig.3dba'))).toBe(true);
  // the delivery files, through the built server
  expect(json(await call('assembly_export', { path: 'jig.step', format: 'step' }))).toMatchObject({ format: 'step', parts: 1, instances: 1 });
  expect(readFileSync(join(root, 'jig.step'), 'latin1')).toMatch(/^ISO-10303-21;/);
  expect(json(await call('assembly_export', { path: 'jig.csv', format: 'bom_csv' })).rows).toEqual([
    { item: '1', name: 'assembly-source', qty: 1, vendor: '', partNo: '', file: 'assembly-source.3dbx' },
  ]);
  expect((await call('assembly_new')).isError).toBeFalsy();
  expect(json(await call('assembly_open', { path: 'jig.3dba' }))).toMatchObject({ opened: true, components: [{ id: 'plate', dof: 0 }] });
  expect(json(await call('part_summary')).features).toEqual([]);
});

it('runs the new headless, render and export commands as real processes', () => {
  const input = join(root, 'input.json');
  writeFileSync(input, JSON.stringify({ commands: PLATE_WITH_HOLE }));
  const cli = resolve(here, '../../packages/cli/bin/3d-builder.mjs');
  for (const [verb, extra, file] of [
    ['headless', ['--inspect'], 'metrics.json'],
    ['render', ['--camera', 'isometric'], 'preview.png'],
    ['export', ['--format', 'step'], 'model.step'],
  ] as const) {
    const result = spawnSync(process.execPath, [cli, verb, '--input', input, ...extra, '--output', join(root, file)], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(join(root, file)).length).toBeGreaterThan(0);
  }
  expect(JSON.parse(readFileSync(join(root, 'metrics.json'), 'utf8')).summary.mass.volume).toBeCloseTo(PLATE_WITH_HOLE_VOLUME, 3);
  expect(readFileSync(join(root, 'preview.png')).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
});

it('reassembles two newly feature-modeled source files and reopens the editable result', async () => {
  const requireSuccess = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await call(name, args);
    expect(result.isError, `${name}: ${JSON.stringify(result.content[0])}`).toBeFalsy();
    return result;
  };
  await requireSuccess('part_new');
  const plateTrial = await requireSuccess('apply_commands', { commands: PLATE_WITH_HOLE, dry_run: true, preview: { size: 128 } });
  expect(json(plateTrial)).toMatchObject({ committed: false });
  expect(plateTrial.content[1]).toMatchObject({ mimeType: 'image/png' });
  expect(json(await requireSuccess('apply_commands', { commands: PLATE_WITH_HOLE })).after.mass.volume).toBeCloseTo(PLATE_WITH_HOLE_VOLUME, 3);
  await requireSuccess('part_save', { path: 'reassembly-plate.3dbx' });
  await requireSuccess('part_new');
  const cap = await requireSuccess('cad_execute_feature', { feature: { operation: 'create_primitive', shape: 'box', id: 'cap', width: 16, depth: 16, height: 4 } });
  expect(json(cap).current.mass.volume).toBeCloseTo(1024, 6);
  await requireSuccess('part_save', { path: 'reassembly-cap.3dbx' });
  await requireSuccess('part_new');
  await requireSuccess('assembly_new');
  const face = async (part: string, y: number) => {
    const { elements } = json(await requireSuccess('assembly_query_elements', { path: `reassembly-${part}.3dbx` }));
    const hits = elements.filter((element: { ref: { kind: string }; geometry?: { kind: string; normal?: number[] } }) =>
      element.ref.kind === 'face' && element.geometry?.kind === 'plane' && element.geometry.normal![1]! * y > 0.999);
    expect(hits).toHaveLength(1);
    return hits[0];
  };
  const top = await face('plate', 1);
  const bottom = await face('cap', -1);
  const commands = [
    ...['plate', 'cap'].map((id, index) => ({ type: 'insertComponent', file: { id: `file-${id}`, path: `reassembly-${id}.3dbx` },
      component: { id, file: `file-${id}`, instance: 1, fixed: index === 0, placement: { position: [0, 20 * index, 0], rotation: [0, 0, 0, 1] } } })),
    { type: 'insertMate', mate: { id: 'seat', name: 'Seat', type: 'coincident', align: 'antiAligned',
      a: { component: 'plate', ref: top.ref }, b: { component: 'cap', ref: bottom.ref } } },
  ];
  const trial = await requireSuccess('assembly_apply_commands', { commands, dry_run: true, interference: true, preview: { size: 128 } });
  expect(trial.content[1]).toMatchObject({ mimeType: 'image/png' });
  expect(json(trial)).toMatchObject({ committed: false, mates: [{ status: 'ok' }], interference: { status: 'clear' } });
  expect(json(await requireSuccess('assembly_inspect')).components).toEqual([]);
  const solved = json(await requireSuccess('assembly_apply_commands', { commands }));
  expect(solved).toMatchObject({ committed: true, components: [{ id: 'plate', dof: 0 }, { id: 'cap', dof: 3 }] });
  expect(solved.components[1].pose.position[1]).toBeCloseTo(top.center[1] - bottom.center[1], 6);
  const path = 'reassembly.3dba';
  await requireSuccess('assembly_save', { path });
  await requireSuccess('assembly_new');
  const reopened = json(await requireSuccess('assembly_open', { path }));
  expect(reopened).toMatchObject({ opened: true, mates: [{ id: 'seat', status: 'ok' }] });
  expect(reopened.components).toEqual(solved.components);
}, 30_000);

it('builds, previews, checks, looks at and writes a part', async () => {
  const previousEvents = new Set<number>(json(await call('rebuild_events', { limit: 50 })).map((event: { seq: number }) => event.seq));
  // preview first: nothing kept, a picture to show the user
  const dry = await call('apply_commands', { commands: PLATE_WITH_HOLE, dry_run: true, preview: { view: 'isometric', size: 300 } });
  expect(json(dry)).toMatchObject({ committed: false, dryRun: true });
  expect(dry.content[1]).toMatchObject({ type: 'image', mimeType: 'image/png' });
  expect(json(await call('part_summary')).features).toEqual([]);

  const r = json(await call('apply_commands', { commands: PLATE_WITH_HOLE }));
  expect(r.committed).toBe(true);
  expect(r.after.mass.volume).toBeCloseTo(PLATE_WITH_HOLE_VOLUME, 3);

  const top = json(await call('query_elements', { kind: 'face', direction: [0, 1, 0] }));
  expect(top).toHaveLength(1);
  const picture = await call('render_view', { view: 'top', size: 200 });
  expect(picture.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });

  expect(json(await call('part_save', { path: 'plate.3dbx' })).bytes).toBeGreaterThan(0);
  json(await call('export_file', { path: 'plate.3mf', format: '3mf' }));
  expect(existsSync(join(root, 'plate.3dbx')) && existsSync(join(root, 'plate.3mf'))).toBe(true);

  const refused = await call('apply_commands', { commands: [{ type: 'explode' }] });
  expect(refused.isError).toBe(true);

  const events = json(await call('rebuild_events', { limit: 5 })).filter((event: { seq: number }) => !previousEvents.has(event.seq));
  expect(events.map((e: { cause: string; committed: boolean; dryRun?: boolean }) => [e.cause, e.committed, !!e.dryRun])).toEqual([['apply', false, true], ['apply', true, false]]);
  // the same events came as notifications, as they happened
  await new Promise((r) => setTimeout(r, 50));
  expect(logs.length).toBeGreaterThanOrEqual(2);
  expect(json(await call('session_status')).heapBytes).toBeGreaterThan(0);

  // GLB and OBJ (ADR 0281): a plain part is one file; with a face colored the OBJ has an .mtl beside it, and someone else's .mtl is not written over
  json(await call('export_file', { path: 'plate.glb', format: 'glb' }));
  json(await call('export_file', { path: 'plain.obj', format: 'obj' }));
  expect(existsSync(join(root, 'plate.glb')) && existsSync(join(root, 'plain.obj')) && !existsSync(join(root, 'plain.mtl'))).toBe(true);
  json(await call('apply_commands', { commands: [{ type: 'setAppearance', target: { kind: 'face', ref: top[0].ref }, color: '#ff0000' }] }));
  writeFileSync(join(root, 'taken.mtl'), 'newmtl theirs');
  expect((await call('export_file', { path: 'taken.obj', format: 'obj' })).isError).toBe(true);
  expect(readFileSync(join(root, 'taken.mtl'), 'utf8')).toBe('newmtl theirs');
  expect(existsSync(join(root, 'taken.obj'))).toBe(false);
  for (let again = 0; again < 2; again++) json(await call('export_file', { path: 'plate.obj', format: 'obj' }));
  expect(readFileSync(join(root, 'plate.mtl'), 'utf8')).toContain('newmtl color_ff0000');
  expect(readFileSync(join(root, 'plate.obj'), 'utf8')).toContain('mtllib plate.mtl');
  json(await call('undo'));
}, 120_000);

/** As in script.test.ts: a disc with a hole and an equal-distance chamfer on its top rim (Pappus for the chamfer). */
const discVolume = (r: number, t: number, h: number, c: number) => Math.PI * r * r * t - Math.PI * h * h * t - Math.PI * (r - c / 3) * c * c;

describe('the CLI', () => {
  it('runs the disc script without a window and exits 0', () => {
    const out = mkdtempSync(join(tmpdir(), '3db-cli-'));
    try {
      const r = spawnSync('node', [join(here, 'dist', 'cli.mjs'), 'run', join(here, 'examples', 'disc.json'), '--set', 'T=12', '--out', out], { encoding: 'utf8' });
      expect(r.status, r.stderr).toBe(0);
      const report = JSON.parse(r.stdout);
      expect(report.committed).toBe(true);
      expect(report.summary.mass.volume).toBeCloseTo(discVolume(30, 12, 5, 1), 3);
      expect(existsSync(join(out, 'disc.3mf'))).toBe(true);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);

  it('exits 1 for a script it refuses and 2 for a wrong command line', () => {
    const out = mkdtempSync(join(tmpdir(), '3db-cli-'));
    try {
      const refused = spawnSync('node', [join(here, 'dist', 'cli.mjs'), 'run', join(here, 'examples', 'disc.json'), '--set', 'NOPE=1', '--out', out], { encoding: 'utf8' });
      expect(refused.status).toBe(1);
      expect(refused.stderr).toMatch(/no variable NOPE/);
      const wrong = spawnSync('node', [join(here, 'dist', 'cli.mjs'), 'build'], { encoding: 'utf8' });
      expect(wrong.status).toBe(2);
      expect(wrong.stderr).toMatch(/usage/);
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  }, 60_000);
});
