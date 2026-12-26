/**
 * Transparent components and derived-body master source loading in headless MCP (ADR 0305 §8).
 * Verifies:
 *  1. Assemblies with `transparent: true` components open, solve, inspect, and export STEP cleanly while `hidden`/`suppressed` remain rejected.
 *  2. Standalone parts and assemblies referencing `derivedBody` master `.3dbx` files (including cross-folder relative paths and 2-level chains)
 *     rebuild to analytic volume ground truth in both in-process and isolated worker rebuilds.
 *  3. Red-team guards: workspace sandbox escape (`../../outside.3dbx`), non-`.3dbx` source, missing master, and cyclic derived chains.
 */
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyAssemblyCommand, applyCommand, createEmptyAssembly, createEmptyPart, type PartDoc, type Pose } from '@3db/model';
import { writeAssemblyFile, writePartFile } from '@3db/io';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { subsetProblems } from '../src/assemblySession';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distWorker = join(here, 'dist', 'rebuildWorker.mjs');
const data = (r: CallToolResult) => JSON.parse((r.content[0] as { text: string }).text);
const pose = (position: [number, number, number]): Pose => ({ position, rotation: [0, 0, 0, 1] });

function makeBoxPart(w: number, d: number, h: number): PartDoc {
  let doc = createEmptyPart();
  doc = applyCommand(doc, {
    type: 'insertFeature',
    index: 0,
    feature: {
      id: 'sk-box',
      type: 'sketch',
      name: 'BoxSketch',
      plane: { kind: 'datum', name: 'plane:top' },
      suppressed: false,
      entities: [
        { id: 'p0', type: 'point', x: 0, y: 0 },
        { id: 'p1', type: 'point', x: w, y: 0 },
        { id: 'p2', type: 'point', x: w, y: d },
        { id: 'p3', type: 'point', x: 0, y: d },
        { id: 'l0', type: 'line', p1: 'p0', p2: 'p1' },
        { id: 'l1', type: 'line', p1: 'p1', p2: 'p2' },
        { id: 'l2', type: 'line', p1: 'p2', p2: 'p3' },
        { id: 'l3', type: 'line', p1: 'p3', p2: 'p0' },
      ],
      constraints: [
        { id: 'c0', type: 'coincident', a: 'p0', b: '@origin' },
        { id: 'c1', type: 'horizontal', a: 'l0' },
        { id: 'c2', type: 'vertical', a: 'l1' },
        { id: 'c3', type: 'horizontal', a: 'l2' },
        { id: 'c4', type: 'vertical', a: 'l3' },
        { id: 'c5', type: 'distance', a: 'p0', b: 'p1', value: String(w) },
        { id: 'c6', type: 'distance', a: 'p1', b: 'p2', value: String(d) },
      ],
    },
  });
  doc = applyCommand(doc, {
    type: 'insertFeature',
    index: 1,
    feature: {
      id: 'ex-master',
      type: 'extrude',
      name: 'MasterBox',
      sketch: 'sk-box',
      op: 'boss',
      dir1: { type: 'blind', depth: String(h) },
      suppressed: false,
    },
  });
  return doc;
}

function makeDerivedWithHole(source: string, bodyId: string, holeDia: number): PartDoc {
  let doc = createEmptyPart();
  doc = applyCommand(doc, {
    type: 'insertFeature',
    index: 0,
    feature: {
      id: 'drv-1',
      type: 'derivedBody',
      name: 'DerivedMaster',
      source,
      body: bodyId,
      suppressed: false,
    },
  });
  doc = applyCommand(doc, {
    type: 'insertFeature',
    index: 1,
    feature: {
      id: 'sk-hole',
      type: 'sketch',
      name: 'HoleSketch',
      plane: { kind: 'datum', name: 'plane:top' },
      suppressed: false,
      entities: [
        { id: 'pc', type: 'point', x: 20, y: 15 },
        { id: 'cc', type: 'circle', center: 'pc', radius: holeDia / 2 },
      ],
      constraints: [
        { id: 'cx', type: 'distanceX', a: '@origin', b: 'pc', value: '20' },
        { id: 'cy', type: 'distanceY', a: '@origin', b: 'pc', value: '15' },
        { id: 'cd', type: 'diameter', circle: 'cc', value: String(holeDia) },
      ],
    },
  });
  doc = applyCommand(doc, {
    type: 'insertFeature',
    index: 2,
    feature: {
      id: 'cut-hole',
      type: 'extrude',
      name: 'ThroughHole',
      sketch: 'sk-hole',
      op: 'cut',
      dir1: { type: 'throughAll', reverse: true },
      suppressed: false,
    },
  });
  return doc;
}

let root: string;
let session: CadSession;

beforeAll(async () => {
  if (!existsSync(distWorker)) {
    execFileSync(process.execPath, [resolve(here, '../../node_modules/vite/bin/vite.js'), 'build'], { cwd: here, stdio: 'ignore' });
  }
  root = await mkdtemp(join(tmpdir(), '3db-mcp-trans-drv-'));
  await mkdir(join(root, 'masters'), { recursive: true });
  await mkdir(join(root, 'parts'), { recursive: true });

  const masterDoc = makeBoxPart(40, 30, 10); // V = 12,000 mm³
  await writeFile(join(root, 'masters', 'master.3dbx'), await writePartFile(masterDoc, new Map()));

  const derivedDoc = makeDerivedWithHole('../masters/master.3dbx', 'ex-master', 10); // V = 12,000 - π*25*10
  await writeFile(join(root, 'parts', 'derived.3dbx'), await writePartFile(derivedDoc, new Map()));

  // 2-level derived chain: grandchild.3dbx -> derived.3dbx -> ../masters/master.3dbx
  let grandchildDoc = createEmptyPart();
  grandchildDoc = applyCommand(grandchildDoc, {
    type: 'insertFeature',
    index: 0,
    feature: { id: 'drv-gc', type: 'derivedBody', name: 'DerivedChild', source: 'derived.3dbx', body: 'drv-1', suppressed: false },
  });
  await writeFile(join(root, 'parts', 'grandchild.3dbx'), await writePartFile(grandchildDoc, new Map()));

  session = await CadSession.create({ root, isolateRebuild: true });
}, 120_000);

afterAll(async () => {
  session?.dispose();
  if (root) await rm(root, { recursive: true, force: true });
});

describe('MCP transparent components and derived-part sources (ADR 0305 §8)', () => {
  it('accepts transparent components in assemblies while still rejecting hidden and suppressed components', async () => {
    const planeTop = { kind: 'datum' as const, name: 'plane:top' };
    const planeFront = { kind: 'datum' as const, name: 'plane:front' };
    const planeRight = { kind: 'datum' as const, name: 'plane:right' };

    let asm = createEmptyAssembly();
    asm = applyAssemblyCommand(asm, {
      type: 'insertComponent',
      file: { id: 'f-master', path: 'masters/master.3dbx' },
      component: { id: 'base', file: 'f-master', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    asm = applyAssemblyCommand(asm, {
      type: 'insertComponent',
      component: { id: 'cover', file: 'f-master', instance: 2, fixed: false, transparent: true, placement: pose([0, 20, 0]) },
    });
    asm = applyAssemblyCommand(asm, {
      type: 'insertMate',
      mate: { id: 'm1', name: 'GapY', type: 'distance', align: 'aligned', value: '20', suppressed: false, a: { component: 'base', ref: planeTop }, b: { component: 'cover', ref: planeTop } },
    });
    asm = applyAssemblyCommand(asm, {
      type: 'insertMate',
      mate: { id: 'm2', name: 'AlignF', type: 'coincident', align: 'aligned', suppressed: false, a: { component: 'base', ref: planeFront }, b: { component: 'cover', ref: planeFront } },
    });
    asm = applyAssemblyCommand(asm, {
      type: 'insertMate',
      mate: { id: 'm3', name: 'AlignR', type: 'coincident', align: 'aligned', suppressed: false, a: { component: 'base', ref: planeRight }, b: { component: 'cover', ref: planeRight } },
    });

    expect(subsetProblems(asm)).toEqual([]);

    // Hidden and suppressed must still be rejected
    const withHidden = { ...asm, components: asm.components.map((c) => (c.id === 'cover' ? { ...c, hidden: true } : c)) };
    expect(subsetProblems(withHidden)).toEqual(['some components are suppressed or hidden']);
    const withSuppressed = { ...asm, components: asm.components.map((c) => (c.id === 'cover' ? { ...c, suppressed: true } : c)) };
    expect(subsetProblems(withSuppressed)).toEqual(['some components are suppressed or hidden']);

    await writeFile(join(root, 'transparent-cover.3dba'), await writeAssemblyFile(asm));
    const opened = await callTool(session, 'assembly_open', { path: 'transparent-cover.3dba' });
    expect(opened.isError, JSON.stringify(opened.content[0])).toBeFalsy();
    const openData = data(opened);
    expect(openData.valid).toBe(true);
    expect(openData.components).toHaveLength(2);
    expect(openData.mates.every((m: { status: string }) => m.status === 'ok')).toBe(true);

    const exported = await callTool(session, 'assembly_export', { path: 'transparent-cover.step', format: 'step' });
    expect(exported.isError, JSON.stringify(exported.content[0])).toBeFalsy();
    expect(data(exported).bytes).toBeGreaterThan(1000);
  });

  it('opens and rebuilds derived parts (1-level, 2-level, worker apply_commands, and inside assemblies) to analytic volume', async () => {
    const vMaster = 40 * 30 * 10;
    const vDerived = vMaster - Math.PI * 5 * 5 * 10;

    // 1. Standalone part_open on cross-folder derived part
    const opened = await callTool(session, 'part_open', { path: 'parts/derived.3dbx' });
    expect(opened.isError, JSON.stringify(opened.content[0])).toBeFalsy();
    const openData = data(opened);
    expect(openData.features.every((f: { status: string }) => f.status === 'ok')).toBe(true);
    expect(openData.mass.volume).toBeCloseTo(vDerived, 1);

    // 2. apply_commands via isolated RebuildWorker preserves derived sources and rebuilds cleanly
    const applied = await callTool(session, 'apply_commands', {
      commands: [{ type: 'addVariable', variable: { name: 'CHECK', expr: '1' } }],
      timeout_ms: 30_000,
    });
    expect(applied.isError, JSON.stringify(applied.content[0])).toBeFalsy();
    expect(data(applied).committed).toBe(true);
    expect(data(applied).after.mass.volume).toBeCloseTo(vDerived, 1);

    // 3. 2-level derived chain (grandchild -> derived -> master)
    const gcOpened = await callTool(session, 'part_open', { path: 'parts/grandchild.3dbx' });
    expect(gcOpened.isError, JSON.stringify(gcOpened.content[0])).toBeFalsy();
    expect(data(gcOpened).features.every((f: { status: string }) => f.status === 'ok')).toBe(true);
    expect(data(gcOpened).mass.volume).toBeCloseTo(vDerived, 1);

    // 4. Assembly combining master + derived (with transparent: true) + STEP export
    const planeTop = { kind: 'datum' as const, name: 'plane:top' };
    const planeFront = { kind: 'datum' as const, name: 'plane:front' };
    const planeRight = { kind: 'datum' as const, name: 'plane:right' };
    let asm = createEmptyAssembly();
    asm = applyAssemblyCommand(asm, {
      type: 'insertComponent',
      file: { id: 'f-master', path: 'masters/master.3dbx' },
      component: { id: 'master', file: 'f-master', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    asm = applyAssemblyCommand(asm, {
      type: 'insertComponent',
      file: { id: 'f-derived', path: 'parts/derived.3dbx' },
      component: { id: 'derived', file: 'f-derived', instance: 1, fixed: false, transparent: true, placement: pose([0, 25, 0]) },
    });
    asm = applyAssemblyCommand(asm, {
      type: 'insertMate',
      mate: { id: 'm1', name: 'Stack', type: 'distance', align: 'aligned', value: '25', suppressed: false, a: { component: 'master', ref: planeTop }, b: { component: 'derived', ref: planeTop } },
    });
    asm = applyAssemblyCommand(asm, {
      type: 'insertMate',
      mate: { id: 'm2', name: 'Front', type: 'coincident', align: 'aligned', suppressed: false, a: { component: 'master', ref: planeFront }, b: { component: 'derived', ref: planeFront } },
    });
    asm = applyAssemblyCommand(asm, {
      type: 'insertMate',
      mate: { id: 'm3', name: 'Right', type: 'coincident', align: 'aligned', suppressed: false, a: { component: 'master', ref: planeRight }, b: { component: 'derived', ref: planeRight } },
    });

    await writeFile(join(root, 'derived-fixture.3dba'), await writeAssemblyFile(asm));
    const shapesBefore = session.liveShapes();
    const asmOpen = await callTool(session, 'assembly_open', { path: 'derived-fixture.3dba' });
    expect(asmOpen.isError, JSON.stringify(asmOpen.content[0])).toBeFalsy();
    expect(data(asmOpen).valid).toBe(true);
    expect(data(asmOpen).mates.every((m: { status: string }) => m.status === 'ok')).toBe(true);

    const step = await callTool(session, 'assembly_export', { path: 'derived-fixture.step', format: 'step' });
    expect(step.isError, JSON.stringify(step.content[0])).toBeFalsy();
    expect(data(step).bytes).toBeGreaterThan(1000);
    expect(session.liveShapes()).toBe(shapesBefore);
  });

  it('red-team: rejects workspace escape, non-.3dbx source, missing master, and cyclic derived chains', async () => {
    // 1. Escape outside workspace
    let escapeDoc = createEmptyPart();
    escapeDoc = applyCommand(escapeDoc, {
      type: 'insertFeature',
      index: 0,
      feature: { id: 'drv-esc', type: 'derivedBody', name: 'Escape', source: '../../../outside.3dbx', body: 'ex-1', suppressed: false },
    });
    await writeFile(join(root, 'parts', 'escape.3dbx'), await writePartFile(escapeDoc, new Map()));
    const escRes = await callTool(session, 'part_open', { path: 'parts/escape.3dbx' });
    expect(escRes.isError).toBe(true);
    expect((escRes.content[0] as { text: string }).text).toMatch(/outside the workspace/i);

    // 2. Non-.3dbx source
    let badExtDoc = createEmptyPart();
    badExtDoc = applyCommand(badExtDoc, {
      type: 'insertFeature',
      index: 0,
      feature: { id: 'drv-txt', type: 'derivedBody', name: 'BadExt', source: '../masters/notes.txt', body: 'ex-1', suppressed: false },
    });
    await writeFile(join(root, 'parts', 'bad-ext.3dbx'), await writePartFile(badExtDoc, new Map()));
    const txtRes = await callTool(session, 'part_open', { path: 'parts/bad-ext.3dbx' });
    expect(txtRes.isError).toBe(true);
    expect((txtRes.content[0] as { text: string }).text).toMatch(/\.3dbx/i);

    // 3. Missing master: standalone part marks feature error; assembly rejects with clear reason
    let missingDoc = createEmptyPart();
    missingDoc = applyCommand(missingDoc, {
      type: 'insertFeature',
      index: 0,
      feature: { id: 'drv-miss', type: 'derivedBody', name: 'Missing', source: 'does-not-exist.3dbx', body: 'ex-1', suppressed: false },
    });
    await writeFile(join(root, 'parts', 'missing.3dbx'), await writePartFile(missingDoc, new Map()));
    const missPart = await callTool(session, 'part_open', { path: 'parts/missing.3dbx' });
    expect(missPart.isError).toBeFalsy();
    expect(data(missPart).features[0].status).toBe('error');

    let missAsm = createEmptyAssembly();
    missAsm = applyAssemblyCommand(missAsm, {
      type: 'insertComponent',
      file: { id: 'f-miss', path: 'parts/missing.3dbx' },
      component: { id: 'm', file: 'f-miss', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    await writeFile(join(root, 'missing-asm.3dba'), await writeAssemblyFile(missAsm));
    const missAsmRes = await callTool(session, 'assembly_open', { path: 'missing-asm.3dba' });
    expect(missAsmRes.isError).toBe(true);
    expect((missAsmRes.content[0] as { text: string }).text).toMatch(/could not rebuild assembly source/);

    // 4. Cyclic derived chain (cycle-a <-> cycle-b): terminates cleanly with feature error, no stack overflow
    let cycA = createEmptyPart();
    cycA = applyCommand(cycA, {
      type: 'insertFeature',
      index: 0,
      feature: { id: 'da', type: 'derivedBody', name: 'FromB', source: 'cycle-b.3dbx', body: 'db', suppressed: false },
    });
    let cycB = createEmptyPart();
    cycB = applyCommand(cycB, {
      type: 'insertFeature',
      index: 0,
      feature: { id: 'db', type: 'derivedBody', name: 'FromA', source: 'cycle-a.3dbx', body: 'da', suppressed: false },
    });
    await writeFile(join(root, 'parts', 'cycle-a.3dbx'), await writePartFile(cycA, new Map()));
    await writeFile(join(root, 'parts', 'cycle-b.3dbx'), await writePartFile(cycB, new Map()));
    const cycRes = await callTool(session, 'part_open', { path: 'parts/cycle-a.3dbx' });
    expect(cycRes.isError).toBeFalsy();
    expect(data(cycRes).features[0].status).toBe('error');
  });
});
