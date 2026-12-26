/**
 * Sub-assembly support over headless MCP (ADR 0307):
 *  - 1-level and 2-level nested `.3dba` sub-assemblies across folders
 *  - Internal sub-assembly mate solving (`solved.inner`) + top-level mates reaching into sub-assemblies (`mate.*.path`)
 *  - Totals (volume & box vs analytic truth), interference, BOM flat quantity multiplication, hierarchical STEP export, save/reopen, motion study
 *  - Red-team guards: sub-assembly cycles (2-way & self), unsupported features inside sub-assemblies, workspace escape, missing inner face/component,
 *    `assembly_query_elements` on `.3dba`, and expanded leaf count exceeding `MAX_ASSEMBLY_PLACED` (256).
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { applyAssemblyCommand, applyCommand, createEmptyAssembly, createEmptyPart, type AssemblyDoc, type PartDoc, type Pose, type Ref } from '@3db/model';
import { writeAssemblyFile, writePartFile } from '@3db/io';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { subsetProblems } from '../src/assemblySession';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distWorker = join(here, 'dist', 'rebuildWorker.mjs');
const data = (r: CallToolResult) => JSON.parse((r.content[0] as { text: string }).text);
const pose = (position: [number, number, number]): Pose => ({ position, rotation: [0, 0, 0, 1] });
const planeTop = { kind: 'datum' as const, name: 'plane:top' };
const planeFront = { kind: 'datum' as const, name: 'plane:front' };
const planeRight = { kind: 'datum' as const, name: 'plane:right' };

function makeBoxPart(w: number, d: number, h: number): PartDoc {
  let doc = createEmptyPart();
  doc = applyCommand(doc, {
    type: 'insertFeature',
    index: 0,
    feature: {
      id: 'sk-box',
      type: 'sketch',
      name: 'BoxSketch',
      plane: planeTop,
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
    feature: { id: 'ex-box', type: 'extrude', name: 'Box', sketch: 'sk-box', op: 'boss', dir1: { type: 'blind', depth: String(h) }, suppressed: false },
  });
  return doc;
}

function makePinPart(r: number, h: number): PartDoc {
  let doc = createEmptyPart();
  doc = applyCommand(doc, {
    type: 'insertFeature',
    index: 0,
    feature: {
      id: 'sk-pin',
      type: 'sketch',
      name: 'PinSketch',
      plane: planeTop,
      suppressed: false,
      entities: [
        { id: 'pc', type: 'point', x: 0, y: 0 },
        { id: 'cc', type: 'circle', center: 'pc', radius: r },
      ],
      constraints: [
        { id: 'co', type: 'coincident', a: 'pc', b: '@origin' },
        { id: 'cd', type: 'diameter', circle: 'cc', value: String(2 * r) },
      ],
    },
  });
  doc = applyCommand(doc, {
    type: 'insertFeature',
    index: 1,
    feature: { id: 'ex-pin', type: 'extrude', name: 'Pin', sketch: 'sk-pin', op: 'boss', dir1: { type: 'blind', depth: String(h) }, suppressed: false },
  });
  return doc;
}

const V_PLATE = 40 * 30 * 10; // 12,000 mm³
const V_PIN = Math.PI * 5 * 5 * 20; // ≈ 1570.7963 mm³

let root: string;
let session: CadSession;
let pinTopFaceRef: Ref;

beforeAll(async () => {
  if (!existsSync(distWorker)) {
    execFileSync(process.execPath, [resolve(here, '../../node_modules/vite/bin/vite.js'), 'build'], { cwd: here, stdio: 'ignore' });
  }
  root = await mkdtemp(join(tmpdir(), '3db-mcp-subasm-'));
  await mkdir(join(root, 'parts'), { recursive: true });
  await mkdir(join(root, 'sub'), { recursive: true });
  await mkdir(join(root, 'nested'), { recursive: true });

  await writeFile(join(root, 'parts', 'plate.3dbx'), await writePartFile(makeBoxPart(40, 30, 10), new Map()));
  await writeFile(join(root, 'parts', 'pin.3dbx'), await writePartFile(makePinPart(5, 20), new Map()));

  // Sub-assembly sub/clamp.3dba: plate fixed at origin, pin initially placed WAY off at y = 100
  // but mated internally to sit cleanly on top of plate at y = 10 (proving `solved.inner` is applied!).
  let clamp = createEmptyAssembly();
  clamp = applyAssemblyCommand(clamp, {
    type: 'insertComponent',
    file: { id: 'f-plate', path: '../parts/plate.3dbx' },
    component: { id: 'plate', file: 'f-plate', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
  });
  clamp = applyAssemblyCommand(clamp, {
    type: 'insertComponent',
    file: { id: 'f-pin', path: '../parts/pin.3dbx' },
    component: { id: 'pin', file: 'f-pin', instance: 1, fixed: false, placement: pose([0, 100, 0]) },
  });
  clamp = applyAssemblyCommand(clamp, {
    type: 'insertMate',
    mate: { id: 'in-y', name: 'PinY', type: 'distance', align: 'aligned', value: '10', suppressed: false, a: { component: 'plate', ref: planeTop }, b: { component: 'pin', ref: planeTop } },
  });
  clamp = applyAssemblyCommand(clamp, {
    type: 'insertMate',
    mate: { id: 'in-f', name: 'PinF', type: 'distance', align: 'aligned', value: '15', suppressed: false, a: { component: 'plate', ref: planeFront }, b: { component: 'pin', ref: planeFront } },
  });
  clamp = applyAssemblyCommand(clamp, {
    type: 'insertMate',
    mate: { id: 'in-r', name: 'PinR', type: 'distance', align: 'aligned', value: '20', suppressed: false, a: { component: 'plate', ref: planeRight }, b: { component: 'pin', ref: planeRight } },
  });
  await writeFile(join(root, 'sub', 'clamp.3dba'), await writeAssemblyFile(clamp));

  session = await CadSession.create({ root, isolateRebuild: true });

  // Discover pin's top planar face ref (normal +Y, center y = 20)
  const pinEls = data(await callTool(session, 'assembly_query_elements', { path: 'parts/pin.3dbx' }));
  const topFace = (pinEls.elements as { ref: { kind: string; name: string }; geometry?: { kind: string; normal?: number[] }; center?: number[] }[])
    .find((e) => e.ref.kind === 'face' && e.geometry?.kind === 'plane' && (e.center?.[1] ?? 0) > 15);
  expect(topFace).toBeDefined();
  pinTopFaceRef = topFace!.ref as { kind: 'face'; name: string };
}, 120_000);

afterAll(async () => {
  session?.dispose();
  if (root) await rm(root, { recursive: true, force: true });
});

describe('MCP sub-assembly support (ADR 0307)', () => {
  it('opens, solves inner poses & path mates, checks interference, exports BOM & STEP, saves, and runs motion on an assembly with sub-assemblies', async () => {
    // Top-level fixture.3dba:
    // - base (plate.3dbx) fixed at origin (y: 0..10)
    // - clamp1 (sub/clamp.3dba): mated via path ['pin'] on pin's top planar face (y = 20 in pin, y = 30 in clamp)
    //   at distance 50 from base.plane:top => clamp1 sits at y = 20 (clamp1/plate y: 20..30, clamp1/pin y: 30..50).
    // - clamp2 (second instance of sub/clamp.3dba) offset along X by 100, y = 20.
    let fixture = createEmptyAssembly();
    fixture = applyAssemblyCommand(fixture, {
      type: 'insertComponent',
      file: { id: 'f-base', path: 'parts/plate.3dbx' },
      component: { id: 'base', file: 'f-base', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    fixture = applyAssemblyCommand(fixture, {
      type: 'insertComponent',
      file: { id: 'f-clamp', path: 'sub/clamp.3dba' },
      component: { id: 'clamp1', file: 'f-clamp', instance: 1, fixed: false, placement: pose([0, 20, 0]) },
    });
    fixture = applyAssemblyCommand(fixture, {
      type: 'insertComponent',
      component: { id: 'clamp2', file: 'f-clamp', instance: 2, fixed: false, placement: pose([100, 20, 0]) },
    });
    // Mate reaching INSIDE clamp1 to clamp1/pin's top planar face!
    fixture = applyAssemblyCommand(fixture, {
      type: 'insertMate',
      mate: {
        id: 'm-top1', name: 'Clamp1PinTop', type: 'distance', align: 'aligned', value: '50', suppressed: false,
        a: { component: 'base', ref: planeTop },
        b: { component: 'clamp1', path: ['pin'], ref: pinTopFaceRef },
      },
    });
    fixture = applyAssemblyCommand(fixture, {
      type: 'insertMate',
      mate: { id: 'm-f1', name: 'Clamp1F', type: 'coincident', align: 'aligned', suppressed: false, a: { component: 'base', ref: planeFront }, b: { component: 'clamp1', ref: planeFront } },
    });
    fixture = applyAssemblyCommand(fixture, {
      type: 'insertMate',
      mate: { id: 'm-r1', name: 'Clamp1R', type: 'coincident', align: 'aligned', suppressed: false, a: { component: 'base', ref: planeRight }, b: { component: 'clamp1', ref: planeRight } },
    });
    fixture = applyAssemblyCommand(fixture, {
      type: 'insertMate',
      mate: { id: 'm-y2', name: 'Clamp2Y', type: 'distance', align: 'aligned', value: '20', suppressed: false, a: { component: 'base', ref: planeTop }, b: { component: 'clamp2', ref: planeTop } },
    });
    fixture = applyAssemblyCommand(fixture, {
      type: 'insertMate',
      mate: { id: 'm-f2', name: 'Clamp2F', type: 'coincident', align: 'aligned', suppressed: false, a: { component: 'base', ref: planeFront }, b: { component: 'clamp2', ref: planeFront } },
    });
    fixture = applyAssemblyCommand(fixture, {
      type: 'insertMate',
      mate: { id: 'm-r2', name: 'Clamp2R', type: 'distance', align: 'aligned', value: '100', suppressed: false, a: { component: 'base', ref: planeRight }, b: { component: 'clamp2', ref: planeRight } },
    });
    fixture = applyAssemblyCommand(fixture, {
      type: 'insertMotion',
      motion: { id: 'mot-lift', name: 'LiftClamp1', driver: { kind: 'mate', mate: 'm-top1' }, from: '50', to: '70', suppressed: false },
    });

    expect(subsetProblems(fixture)).toEqual([]);
    await writeFile(join(root, 'fixture.3dba'), await writeAssemblyFile(fixture));

    const shapesBefore = session.liveShapes();
    const opened = await callTool(session, 'assembly_open', { path: 'fixture.3dba' });
    expect(opened.isError, JSON.stringify(opened.content[0])).toBeFalsy();
    const openData = data(opened);
    expect(openData.valid).toBe(true);
    expect(openData.mates.every((m: { status: string }) => m.status === 'ok')).toBe(true);
    // clamp1 solved y must be 20 (since pin's top face is at local y = 30 inside solved clamp)
    const c1Pose = openData.components.find((c: { id: string }) => c.id === 'clamp1').pose;
    expect(c1Pose.position[1]).toBeCloseTo(20, 4);

    // Inspect: totals, box, interference, and motion study
    const inspected = await callTool(session, 'assembly_inspect', { interference: true, motion: 'mot-lift' });
    expect(inspected.isError, JSON.stringify(inspected.content[0])).toBeFalsy();
    const insp = data(inspected);
    expect(insp.totals.parts).toBe(5); // base + 2*(plate + pin)
    expect(insp.totals.volume).toBeCloseTo(3 * V_PLATE + 2 * V_PIN, 0);
    // Box Y max must be 50 (clamp y=20 + pin y=10 + pin height=20), NOT 140 (which happens if solved.inner is ignored!)
    expect(insp.totals.box.max[1]).toBeCloseTo(50, 1);
    expect(insp.totals.box.min[1]).toBeCloseTo(0, 1);
    expect(insp.interference.status).toBe('clear');
    expect(insp.motion.stop.reason).toBe('done');
    expect(insp.motion.frames).toBeGreaterThan(5);

    // Flat BOM must multiply through sub-assemblies: 3 plates, 2 pins
    const bomRes = await callTool(session, 'assembly_export', { path: 'fixture-bom.csv', format: 'bom_csv' });
    expect(bomRes.isError, JSON.stringify(bomRes.content[0])).toBeFalsy();
    const bomRows = data(bomRes).rows as { file: string; qty: number }[];
    const qtyOf = (suffix: string) => bomRows.find((r) => r.file.endsWith(suffix))?.qty;
    expect(qtyOf('plate.3dbx')).toBe(3);
    expect(qtyOf('pin.3dbx')).toBe(2);

    // Hierarchical STEP export
    const stepRes = await callTool(session, 'assembly_export', { path: 'fixture.step', format: 'step' });
    expect(stepRes.isError, JSON.stringify(stepRes.content[0])).toBeFalsy();
    expect(data(stepRes).bytes).toBeGreaterThan(1000);

    // Save & reopen round-trip
    const saved = await callTool(session, 'assembly_save', { path: 'fixture-copy.3dba' });
    expect(saved.isError, JSON.stringify(saved.content[0])).toBeFalsy();
    const reopened = await callTool(session, 'assembly_open', { path: 'fixture-copy.3dba' });
    expect(reopened.isError, JSON.stringify(reopened.content[0])).toBeFalsy();
    expect(data(reopened).valid).toBe(true);

    // query_elements on a .3dba sub-assembly gives clear error
    const qSub = await callTool(session, 'assembly_query_elements', { component: 'clamp1' });
    expect(qSub.isError).toBe(true);
    expect((qSub.content[0] as { text: string }).text).toMatch(/sub-assembly/i);

    expect(session.liveShapes()).toBe(shapesBefore);
  });

  it('opens and solves 2-level nested sub-assemblies across folders', async () => {
    // nested/mid.3dba contains ../sub/clamp.3dba
    let mid = createEmptyAssembly();
    mid = applyAssemblyCommand(mid, {
      type: 'insertComponent',
      file: { id: 'f-cl', path: '../sub/clamp.3dba' },
      component: { id: 'cl', file: 'f-cl', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    await writeFile(join(root, 'nested', 'mid.3dba'), await writeAssemblyFile(mid));

    // outer.3dba contains nested/mid.3dba
    let outer = createEmptyAssembly();
    outer = applyAssemblyCommand(outer, {
      type: 'insertComponent',
      file: { id: 'f-mid', path: 'nested/mid.3dba' },
      component: { id: 'm1', file: 'f-mid', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    await writeFile(join(root, 'outer.3dba'), await writeAssemblyFile(outer));

    const opened = await callTool(session, 'assembly_open', { path: 'outer.3dba' });
    expect(opened.isError, JSON.stringify(opened.content[0])).toBeFalsy();
    const insp = data(await callTool(session, 'assembly_inspect', {}));
    expect(insp.totals.parts).toBe(2);
    expect(insp.totals.volume).toBeCloseTo(V_PLATE + V_PIN, 0);
    expect(insp.totals.box.max[1]).toBeCloseTo(30, 1);
  });

  it('red-team: rejects cycles, unsupported features inside sub-assemblies, workspace escape, bad path refs, and >256 expanded leaves', async () => {
    // 1. Two-way cycle: sub/cyc-a.3dba <-> sub/cyc-b.3dba
    let cycA = createEmptyAssembly();
    cycA = applyAssemblyCommand(cycA, {
      type: 'insertComponent',
      file: { id: 'fb', path: 'cyc-b.3dba' },
      component: { id: 'b', file: 'fb', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    let cycB = createEmptyAssembly();
    cycB = applyAssemblyCommand(cycB, {
      type: 'insertComponent',
      file: { id: 'fa', path: 'cyc-a.3dba' },
      component: { id: 'a', file: 'fa', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    await writeFile(join(root, 'sub', 'cyc-a.3dba'), await writeAssemblyFile(cycA));
    await writeFile(join(root, 'sub', 'cyc-b.3dba'), await writeAssemblyFile(cycB));
    const cycRes = await callTool(session, 'assembly_open', { path: 'sub/cyc-a.3dba' });
    expect(cycRes.isError).toBe(true);
    expect((cycRes.content[0] as { text: string }).text).toMatch(/cycle/i);

    // 2. Sub-assembly with hidden component must be rejected
    let hiddenSub = createEmptyAssembly();
    hiddenSub = applyAssemblyCommand(hiddenSub, {
      type: 'insertComponent',
      file: { id: 'fp', path: '../parts/plate.3dbx' },
      component: { id: 'p', file: 'fp', instance: 1, fixed: true, hidden: true, placement: pose([0, 0, 0]) },
    });
    await writeFile(join(root, 'sub', 'hidden-sub.3dba'), await writeAssemblyFile(hiddenSub));
    let parentOfHidden = createEmptyAssembly();
    parentOfHidden = applyAssemblyCommand(parentOfHidden, {
      type: 'insertComponent',
      file: { id: 'fh', path: 'sub/hidden-sub.3dba' },
      component: { id: 'h', file: 'fh', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    await writeFile(join(root, 'parent-hidden.3dba'), await writeAssemblyFile(parentOfHidden));
    const hidRes = await callTool(session, 'assembly_open', { path: 'parent-hidden.3dba' });
    expect(hidRes.isError).toBe(true);
    expect((hidRes.content[0] as { text: string }).text).toMatch(/suppressed or hidden/i);

    // 3. Sub-assembly referencing outside workspace
    let escSub = createEmptyAssembly();
    escSub = applyAssemblyCommand(escSub, {
      type: 'insertComponent',
      file: { id: 'fe', path: '../../../outside.3dbx' },
      component: { id: 'e', file: 'fe', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    await writeFile(join(root, 'sub', 'esc-sub.3dba'), await writeAssemblyFile(escSub));
    let parentEsc = createEmptyAssembly();
    parentEsc = applyAssemblyCommand(parentEsc, {
      type: 'insertComponent',
      file: { id: 'fe', path: 'sub/esc-sub.3dba' },
      component: { id: 'e', file: 'fe', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    await writeFile(join(root, 'parent-esc.3dba'), await writeAssemblyFile(parentEsc));
    const escRes = await callTool(session, 'assembly_open', { path: 'parent-esc.3dba' });
    expect(escRes.isError).toBe(true);
    expect((escRes.content[0] as { text: string }).text).toMatch(/outside the workspace/i);

    // 4. Mate path pointing to missing face inside sub-assembly
    let badMate: AssemblyDoc = createEmptyAssembly();
    badMate = applyAssemblyCommand(badMate, {
      type: 'insertComponent',
      file: { id: 'f-base', path: 'parts/plate.3dbx' },
      component: { id: 'base', file: 'f-base', instance: 1, fixed: true, placement: pose([0, 0, 0]) },
    });
    badMate = applyAssemblyCommand(badMate, {
      type: 'insertComponent',
      file: { id: 'f-clamp', path: 'sub/clamp.3dba' },
      component: { id: 'clamp1', file: 'f-clamp', instance: 1, fixed: false, placement: pose([0, 20, 0]) },
    });
    badMate = applyAssemblyCommand(badMate, {
      type: 'insertMate',
      mate: {
        id: 'm-bad', name: 'BadFace', type: 'coincident', align: 'aligned', suppressed: false,
        a: { component: 'base', ref: planeTop },
        b: { component: 'clamp1', path: ['pin'], ref: { kind: 'face', name: 'face-does-not-exist' } },
      },
    });
    await writeFile(join(root, 'bad-mate.3dba'), await writeAssemblyFile(badMate));
    const badMateRes = await callTool(session, 'assembly_open', { path: 'bad-mate.3dba' });
    expect(badMateRes.isError).toBe(true);
    expect((badMateRes.content[0] as { text: string }).text).toMatch(/missing face/i);

    // 5. Expanded leaves exceeding MAX_ASSEMBLY_PLACED (256): 17 parts in sub × 16 instances = 272 > 256
    let bigSub = createEmptyAssembly();
    for (let i = 0; i < 17; i++) {
      bigSub = applyAssemblyCommand(bigSub, {
        type: 'insertComponent',
        ...(i === 0 ? { file: { id: 'fp', path: '../parts/pin.3dbx' } } : {}),
        component: { id: `p${i}`, file: 'fp', instance: i + 1, fixed: true, placement: pose([i * 20, 0, 0]) },
      });
    }
    await writeFile(join(root, 'sub', 'big17.3dba'), await writeAssemblyFile(bigSub));
    let tooMany = createEmptyAssembly();
    for (let i = 0; i < 16; i++) {
      tooMany = applyAssemblyCommand(tooMany, {
        type: 'insertComponent',
        ...(i === 0 ? { file: { id: 'fs', path: 'sub/big17.3dba' } } : {}),
        component: { id: `s${i}`, file: 'fs', instance: i + 1, fixed: true, placement: pose([0, i * 30, 0]) },
      });
    }
    await writeFile(join(root, 'too-many-leaves.3dba'), await writeAssemblyFile(tooMany));
    const limRes = await callTool(session, 'assembly_open', { path: 'too-many-leaves.3dba' });
    expect(limRes.isError).toBe(true);
    expect((limRes.content[0] as { text: string }).text).toMatch(/256/);
  });
});
