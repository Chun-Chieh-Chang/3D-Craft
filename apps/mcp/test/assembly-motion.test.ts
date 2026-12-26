/**
 * Motion studies over MCP (ADR 0301 S5): CRUD via assembly_apply_commands, frame-by-frame clearance/contact sweep via assembly_inspect({ motion }),
 * .3dba round-trip, Web vs MCP exact report parity on the same .3dba, red-team input corruption, and live-link undo.
 */
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { readDocumentFile, writeAssemblyFile } from '@3db/io';
import { AssemblyHistory, applyAssemblyCommand, createEmptyAssembly, createEmptyPart, DocHistory, isFilePath, joinPath, type AssemblyDoc, type Id, type Leaf, type Pose, type SourceTree } from '@3db/model';
import { motionComponentsOf } from '@3db/assembly';
import type { ShapeId } from '@3db/kernel';
import { Regenerator, solveAssembly, sourceFromTree, sweepAssemblyCollisions, type MatePart } from '@3db/regen';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { subsetProblem } from '../src/assemblySession';
import { LiveBridge } from '../src/bridge';
import { AiBridge, type AiAssemblyHost } from '../../web/src/state/aiBridge';

const data = (result: CallToolResult) => JSON.parse((result.content[0] as { text: string }).text);
const pose = (position: [number, number, number]): Pose => ({ position, rotation: [0, 0, 0, 1] });
const wait = (ok: () => boolean) => new Promise<void>((resolveOk, reject) => {
  const t0 = Date.now();
  const tick = () => (ok() ? resolveOk() : Date.now() - t0 > 5000 ? reject(new Error('timed out waiting')) : setTimeout(tick, 10));
  tick();
});

const TOP = 'extrude1:cap:end';
const HOLE = 'cut1:side:sketch2.ci6';
const SIDE = 'extrude1:side:sketch1.l4';
const SHANK = 'revolve1:side:sketch1.l3#1';
const FLANGE_UNDERSIDE = 'revolve1:side:sketch1.l4';
const FLAT = 'cut1:cap:start';
const STOP_Y = 120;
const PIN_TOP = 31;
const CONTACT_LIFT = STOP_Y - PIN_TOP; // 89 mm

let root: string;
let session: CadSession;
let plateEls: { elements: { ref: { kind: string; name: string } }[] };
let pinEls: { elements: { ref: { kind: string; name: string } }[] };

const refOf = (part: { elements: { ref: { kind: string; name: string } }[] }, name: string) => {
  const match = part.elements.find((e) => e.ref.name === name);
  expect(match, name).toBeDefined();
  return match!.ref;
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), '3db-mcp-motion-'));
  session = await CadSession.create({ root, locale: 'en' });
  for (const name of ['locating-plate.3dbx', 'diamond-pin.3dbx']) {
    await writeFile(join(root, name), await readFile(new URL(`../../../tests/golden/${name}`, import.meta.url)));
  }
  plateEls = data(await callTool(session, 'assembly_query_elements', { path: 'locating-plate.3dbx' }));
  pinEls = data(await callTool(session, 'assembly_query_elements', { path: 'diamond-pin.3dbx' }));
});

afterAll(async () => {
  session?.dispose();
  if (root) await rm(root, { recursive: true, force: true });
});

const call = (name: string, args = {}) => callTool(session, name, args);

it('creates, sweeps, persists, edits and deletes motion studies, matching Web sweepAssemblyCollisions on the same .3dba', async () => {
  expect((await call('assembly_new')).isError).toBeFalsy();
  const baseCommands = [
    { type: 'insertComponent', file: { id: 'f-plate', path: 'locating-plate.3dbx' },
      component: { id: 'plate', file: 'f-plate', instance: 1, fixed: true, placement: pose([0, 0, 0]) } },
    { type: 'insertComponent', file: { id: 'f-pin', path: 'diamond-pin.3dbx' },
      component: { id: 'pin', file: 'f-pin', instance: 1, fixed: false, placement: pose([-30, 40, 12]) } },
    { type: 'insertComponent',
      component: { id: 'stop', file: 'f-plate', instance: 2, fixed: true, placement: pose([20, STOP_Y, 0]) } },
    { type: 'insertMate', mate: { id: 'shank', name: 'Shank', type: 'concentric', align: 'aligned', suppressed: false,
      a: { component: 'plate', ref: refOf(plateEls, HOLE) }, b: { component: 'pin', ref: refOf(pinEls, SHANK) } } },
    { type: 'insertMate', mate: { id: 'lift', name: 'Lift', type: 'distance', align: 'antiAligned', value: '10', suppressed: false,
      a: { component: 'plate', ref: refOf(plateEls, TOP) }, b: { component: 'pin', ref: refOf(pinEls, FLANGE_UNDERSIDE) } } },
  ];
  const setup = await call('assembly_apply_commands', { commands: baseCommands });
  expect(setup.isError, JSON.stringify(setup.content[0])).toBeFalsy();

  const liftClear = { id: 'm-clear', name: 'Clear Lift', driver: { kind: 'mate', mate: 'lift' }, from: '2', to: '12', suppressed: false };
  const liftHit = { id: 'm-hit', name: 'Contact Lift', driver: { kind: 'mate', mate: 'lift' }, from: '10', to: '100', suppressed: false };
  const spin = {
    id: 'm-spin', name: 'Spin Pin',
    driver: {
      kind: 'turn',
      axis: { component: 'plate', ref: refOf(plateEls, HOLE) },
      a: { component: 'plate', ref: refOf(plateEls, SIDE) },
      b: { component: 'pin', ref: refOf(pinEls, FLAT) },
    },
    from: '0', to: '90', suppressed: false,
  };

  // dry_run + motion sweeps without committing
  const trial = await call('assembly_apply_commands', {
    commands: [{ type: 'insertMotion', motion: liftClear }],
    dry_run: true,
    motion: 'm-clear',
  });
  expect(trial.isError, JSON.stringify(trial.content[0])).toBeFalsy();
  const trialData = data(trial);
  expect(trialData.committed).toBe(false);
  expect(trialData.motion).toMatchObject({ id: 'm-clear', name: 'Clear Lift', unit: 'mm', stop: { reason: 'done' }, unknown: [] });
  expect(trialData.motion.start).toBeCloseTo(2, 6);
  expect(trialData.motion.end).toBeCloseTo(12, 6);
  expect(trialData.motion.frames).toBeGreaterThanOrEqual(200);
  expect(trialData.motion.clearance.startContacts.some((p: { a: string; b: string }) => p.a === 'plate' && p.b === 'pin')).toBe(true);
  expect(data(await call('assembly_inspect')).motions).toBeUndefined();

  // Commit all three studies and persist to .3dba
  const added = await call('assembly_apply_commands', {
    commands: [
      { type: 'insertMotion', motion: liftClear },
      { type: 'insertMotion', motion: liftHit },
      { type: 'insertMotion', motion: spin },
    ],
  });
  expect(added.isError, JSON.stringify(added.content[0])).toBeFalsy();
  expect(data(added).motions.map((m: { id: string }) => m.id)).toEqual(['m-clear', 'm-hit', 'm-spin']);

  await mkdir(join(root, 'asm'));
  const asmPath = 'asm/motion-jig.3dba';
  expect((await call('assembly_save', { path: asmPath })).isError).toBeFalsy();
  expect((await call('assembly_new')).isError).toBeFalsy();

  // Reopen the .3dba (subsetProblem must allow motion studies)
  const reopened = await call('assembly_open', { path: asmPath });
  expect(reopened.isError, JSON.stringify(reopened.content[0])).toBeFalsy();
  expect(data(reopened).motions.map((m: { id: string }) => m.id)).toEqual(['m-clear', 'm-hit', 'm-spin']);

  // Live shapes must not leak across motion sweeps
  const { kernel, solver } = await session.assemblyGeometry();
  const shapesBefore = kernel.liveShapes;
  const hitRes = await call('assembly_inspect', { motion: 'm-hit' });
  expect(hitRes.isError, JSON.stringify(hitRes.content[0])).toBeFalsy();
  const mcpHit = data(hitRes).motion;
  expect(mcpHit.unit).toBe('mm');
  expect(mcpHit.stop.reason).toBe('contact');
  expect([mcpHit.stop.a, mcpHit.stop.b].sort()).toEqual(['pin', 'stop']);
  expect(mcpHit.stop.value).toBeLessThanOrEqual(CONTACT_LIFT);
  expect(mcpHit.stop.value).toBeGreaterThanOrEqual(CONTACT_LIFT - 0.02);
  expect(mcpHit.clearance.contact.distance).toBeLessThanOrEqual(0.01);
  expect(mcpHit.unknown).toEqual([]);

  const spinRes = await call('assembly_inspect', { motion: 'm-spin' });
  expect(spinRes.isError, JSON.stringify(spinRes.content[0])).toBeFalsy();
  const mcpSpin = data(spinRes).motion;
  expect(mcpSpin.unit).toBe('deg');
  expect(mcpSpin.stop.reason).toBe('done');
  expect(mcpSpin.start).toBeCloseTo(0, 6);
  expect(mcpSpin.end).toBeCloseTo(90, 6);
  expect(kernel.liveShapes).toBe(shapesBefore);

  // Web vs MCP parity on the exact same saved .3dba (ADR 0301 §5)
  const file = await readDocumentFile(await readFile(join(root, asmPath)));
  expect(file.kind).toBe('assembly');
  if (file.kind !== 'assembly') throw new Error('expected assembly');
  const regens: Regenerator[] = [];
  try {
    const parts = new Map<Id, MatePart & { shape: ShapeId }>();
    for (const f of file.doc.files) {
      const partFile = await readDocumentFile(await readFile(resolve(dirname(join(root, asmPath)), f.path)));
      if (partFile.kind !== 'part') throw new Error('expected part');
      const r = new Regenerator(kernel, solver, partFile.blobs);
      regens.push(r);
      await solver.fresh();
      const built = r.rebuild(partFile.doc);
      expect(built.body).not.toBeNull();
      parts.set(f.id, { shape: built.body!.shape, names: built.body!.names, topology: built.body!.topology, frames: built.frames });
    }
    const trees: Record<Id, SourceTree> = {};
    for (const c of file.doc.components) {
      const f = file.doc.files.find((x) => x.id === c.file)!;
      trees[c.id] = { kind: 'part', key: f.id, path: f.path };
    }
    const partOf = (id: Id) => sourceFromTree(trees[id], (k) => parts.get(k) ?? null);
    const solved = solveAssembly(file.doc, partOf);
    const leaves: Leaf[] = file.doc.components.map((c) => ({
      id: c.id,
      top: c.id,
      path: [],
      key: c.file,
      pose: solved.poses.get(c.id)!,
      hidden: false,
      transparent: false,
      mirrored: false,
    }));
    const { components, unchecked } = motionComponentsOf(leaves, (id) => solved.poses.get(id) ?? null, (k) => k);
    expect(unchecked).toEqual([]);

    const webHit = sweepAssemblyCollisions(kernel, file.doc, partOf, 'm-hit', components, (k) => parts.get(k)?.shape ?? null);
    expect(mcpHit.stop.reason).toBe(webHit.stop.reason);
    expect(mcpHit.stop.value).toBe((webHit.stop as { value: number }).value);
    expect(mcpHit.stop.a).toBe((webHit.stop as { a: string }).a);
    expect(mcpHit.stop.b).toBe((webHit.stop as { b: string }).b);
    expect(mcpHit.frames).toBe(webHit.frames.length);
    expect(mcpHit.solves).toBe(webHit.solves);
    expect(mcpHit.clearance.least).toEqual(webHit.clearance!.least);
    expect(mcpHit.clearance.contact).toEqual(webHit.clearance!.contact);
    expect(mcpHit.clearance.startContacts).toEqual(webHit.clearance!.startContacts);
    expect(mcpHit.clearance.measured).toBe(webHit.clearance!.measured);
    expect(mcpHit.unknown).toEqual(webHit.unknown);

    const webSpin = sweepAssemblyCollisions(kernel, file.doc, partOf, 'm-spin', components, (k) => parts.get(k)?.shape ?? null);
    const radToDeg = (v: number) => (v * 180) / Math.PI;
    expect(mcpSpin.stop).toEqual(webSpin.stop);
    expect(mcpSpin.frames).toBe(webSpin.frames.length);
    expect(mcpSpin.start).toBe(radToDeg(webSpin.frames[0]!.value));
    expect(mcpSpin.end).toBe(radToDeg(webSpin.frames[webSpin.frames.length - 1]!.value));
    expect(mcpSpin.solves).toBe(webSpin.solves);
    expect(mcpSpin.clearance.least).toEqual(webSpin.clearance!.least && { ...webSpin.clearance!.least, value: radToDeg(webSpin.clearance!.least.value) });
    expect(mcpSpin.clearance.contact).toBeNull();
    expect(mcpSpin.clearance.startContacts).toEqual(webSpin.clearance!.startContacts);
    expect(mcpSpin.clearance.measured).toBe(webSpin.clearance!.measured);
  } finally {
    for (const r of regens) r.dispose();
  }

  // setMotion (suppress -> inspect refused) and deleteMotions
  const suppressed = await call('assembly_apply_commands', {
    commands: [{ type: 'setMotion', motion: { ...liftClear, suppressed: true } }],
  });
  expect(suppressed.isError, JSON.stringify(suppressed.content[0])).toBeFalsy();
  expect((await call('assembly_inspect', { motion: 'm-clear' })).isError).toBe(true);

  const deleted = await call('assembly_apply_commands', {
    commands: [{ type: 'deleteMotions', motionIds: ['m-clear'] }],
  });
  expect(deleted.isError, JSON.stringify(deleted.content[0])).toBeFalsy();
  expect(data(deleted).motions.map((m: { id: string }) => m.id)).toEqual(['m-hit', 'm-spin']);
  expect((await call('assembly_inspect', { motion: 'm-clear' })).isError).toBe(true);
}, 30000);

it('refuses invalid motion inputs, missing faces and sub-assembly turn refs without mutating state', async () => {
  const before = data(await call('assembly_inspect'));
  const badStudies = [
    // duplicate id
    { id: 'm-hit', name: 'Dup', driver: { kind: 'mate', mate: 'lift' }, from: '0', to: '10', suppressed: false },
    // blank name
    { id: 'm-bad-1', name: '   ', driver: { kind: 'mate', mate: 'lift' }, from: '0', to: '10', suppressed: false },
    // from === to
    { id: 'm-bad-2', name: 'Same', driver: { kind: 'mate', mate: 'lift' }, from: '5', to: '5', suppressed: false },
    // non-numeric expression
    { id: 'm-bad-3', name: 'NaN', driver: { kind: 'mate', mate: 'lift' }, from: '0', to: 'not_a_number', suppressed: false },
    // non-distance mate (concentric)
    { id: 'm-bad-4', name: 'WrongType', driver: { kind: 'mate', mate: 'shank' }, from: '0', to: '10', suppressed: false },
    // missing mate
    { id: 'm-bad-5', name: 'NoMate', driver: { kind: 'mate', mate: 'missing-mate' }, from: '0', to: '10', suppressed: false },
    // > 100 turns
    {
      id: 'm-bad-6', name: 'TooManyTurns',
      driver: {
        kind: 'turn',
        axis: { component: 'plate', ref: refOf(plateEls, HOLE) },
        a: { component: 'plate', ref: refOf(plateEls, SIDE) },
        b: { component: 'pin', ref: refOf(pinEls, FLAT) },
      },
      from: '0', to: '36001', suppressed: false,
    },
    // turn axis and a on different components
    {
      id: 'm-bad-7', name: 'BadSides',
      driver: {
        kind: 'turn',
        axis: { component: 'plate', ref: refOf(plateEls, HOLE) },
        a: { component: 'pin', ref: refOf(pinEls, FLAT) },
        b: { component: 'pin', ref: refOf(pinEls, FLAT) },
      },
      from: '0', to: '90', suppressed: false,
    },
  ];
  for (const motion of badStudies) {
    const res = await call('assembly_apply_commands', { commands: [{ type: 'insertMotion', motion }] });
    expect(res.isError, motion.id).toBe(true);
  }
  // Bad face ref in turn + immediate sweep must roll back atomically
  const badFace = await call('assembly_apply_commands', {
    commands: [{
      type: 'insertMotion',
      motion: {
        id: 'm-bad-face', name: 'BadFace',
        driver: {
          kind: 'turn',
          axis: { component: 'plate', ref: { kind: 'face', name: 'no:such:face' } },
          a: { component: 'plate', ref: refOf(plateEls, SIDE) },
          b: { component: 'pin', ref: refOf(pinEls, FLAT) },
        },
        from: '0', to: '90', suppressed: false,
      },
    }],
    motion: 'm-bad-face',
  });
  expect(badFace.isError).toBe(true);
  expect((await call('assembly_inspect', { motion: 'no-such-study' })).isError).toBe(true);
  expect((await call('assembly_inspect', { motion: '' })).isError).toBe(true);
  expect(data(await call('assembly_inspect'))).toEqual(before);

  // subsetProblem still refuses a turn driver reaching into a sub-assembly
  const withSubPath: AssemblyDoc = {
    ...createEmptyAssembly(),
    motions: [{
      id: 'm-sub', name: 'Sub',
      driver: {
        kind: 'turn',
        axis: { component: 'sub1', path: ['inner'], ref: { kind: 'face', name: HOLE } },
        a: { component: 'sub1', ref: { kind: 'face', name: SIDE } },
        b: { component: 'pin', ref: { kind: 'face', name: FLAT } },
      },
      from: '0', to: '90', suppressed: false,
    }],
  };
  expect(subsetProblem(withSubPath)).toMatch(/sub-assemblies/);
});

it('reports a study the mates cannot follow as unsolvable, with where it stopped and why', async () => {
  const own = await CadSession.create({ root, locale: 'en' });
  const call = (name: string, args = {}) => callTool(own, name, args);
  const held = (id: string, name: string) => ({ type: 'insertMate', mate: { id, name, type: 'distance', align: 'antiAligned', value: '10', suppressed: false,
    a: { component: 'plate', ref: refOf(plateEls, TOP) }, b: { component: 'pin', ref: refOf(pinEls, FLANGE_UNDERSIDE) } } });
  const setup = await call('assembly_apply_commands', { commands: [
    { type: 'insertComponent', file: { id: 'f-plate', path: 'locating-plate.3dbx' },
      component: { id: 'plate', file: 'f-plate', instance: 1, fixed: true, placement: pose([0, 0, 0]) } },
    { type: 'insertComponent', file: { id: 'f-pin', path: 'diamond-pin.3dbx' },
      component: { id: 'pin', file: 'f-pin', instance: 1, fixed: false, placement: pose([-30, 40, 12]) } },
    { type: 'insertMate', mate: { id: 'shank', name: 'Shank', type: 'concentric', align: 'aligned', suppressed: false,
      a: { component: 'plate', ref: refOf(plateEls, HOLE) }, b: { component: 'pin', ref: refOf(pinEls, SHANK) } } },
    held('lift', 'Lift'),
    held('hold', 'Hold'),
    { type: 'insertMotion', motion: { id: 'm-held', name: 'Held', driver: { kind: 'mate', mate: 'lift' }, from: '10', to: '20', suppressed: false } },
  ] });
  expect(setup.isError, JSON.stringify(setup.content[0])).toBeFalsy();

  const swept = await call('assembly_inspect', { motion: 'm-held' });
  expect(swept.isError, JSON.stringify(swept.content[0])).toBeFalsy();
  const motion = data(swept).motion;
  expect(motion.stop.reason).toBe('unsolvable');
  expect(motion.stop.message.length).toBeGreaterThan(0);
  expect(motion.stop.value).toBeGreaterThanOrEqual(10);
  expect(motion.stop.value).toBeLessThan(10.1);
  expect(motion.end).toBe(motion.stop.value);
  own.dispose();
});

it('reports a mechanism that jumps to another solution branch as branch, with where it stopped and no leaked shapes', async () => {
  const own = await CadSession.create({ root, locale: 'en' });
  try {
    const call = (name: string, args = {}) => callTool(own, name, args);
    // Isosceles slider-crank (R = L = 80 mm) built purely from MCP-legal mates (concentric cylinder+cylinder, coincident/distance plane+plane):
    // Two Ø8 holes on locating-plate sit at (-40, *, 0) and (+40, *, 0), 80 mm apart along x.
    // `wheel` pivots on base.holeLeft (-40, 0), driven by `turn` from -1° to -5° (moving wheel.holeRight along (-40 + 80 cos|θ|, 80 sin|θ|)).
    // `rod` (length 80) connects wheel.holeRight to slider.holeLeft (-40, z), where `track` keeps slider on x = 0.
    // Since (80 cos θ)^2 + (z - 80 sin|θ|)^2 = 80^2, every θ has two exact branches: z = 160 sin|θ| (moving) and z = 0 (folded).
    // `limit` caps slider's z <= 4 mm: starting on the moving branch at |θ| = 1° (z ≈ 2.792 mm), past |θ*| = arcsin(4/160) ≈ 1.4325° only the
    // folded branch z = 0 (4 mm away) holds, so the solver jumps to z = 0 and the sweep stops with reason 'branch' (converted to degrees).
    type MateRef = AssemblyDoc['mates'][number]['a']['ref'];
    const holes = (plateEls.elements as { ref: MateRef; geometry?: { kind?: string; radius?: number }; center?: number[] }[])
      .filter((e) => e.geometry?.kind === 'cylinder' && Math.abs((e.geometry.radius ?? 0) - 4) < 0.1);
    const holeLeft = holes.find((e) => (e.center?.[0] ?? 0) < -35);
    const holeRight = holes.find((e) => (e.center?.[0] ?? 0) > 35);
    expect(holeLeft).toBeDefined();
    expect(holeRight).toBeDefined();

    const th0 = (1 * Math.PI) / 180;
    const z0 = 160 * Math.sin(th0); // ≈ 2.7924 mm
    const rotY = (theta: number): [number, number, number, number] => [0, -Math.sin(theta / 2), 0, Math.cos(theta / 2)];
    const placeBar = (px: number, py: number, pz: number, th: number): Pose => ({
      position: [px + 40 * Math.cos(th), py, pz + 40 * Math.sin(th)],
      rotation: rotY(th),
    });

    const planeTop: MateRef = { kind: 'datum', name: 'plane:top' };
    const planeFront: MateRef = { kind: 'datum', name: 'plane:front' };
    const planeRight: MateRef = { kind: 'datum', name: 'plane:right' };

    let doc = createEmptyAssembly();
    const addPart = (id: string, instance: number, fixed: boolean, placement: Pose) => {
      doc = applyAssemblyCommand(doc, {
        type: 'insertComponent',
        ...(instance === 1 ? { file: { id: 'f-plate', path: 'locating-plate.3dbx' } } : {}),
        component: { id, file: 'f-plate', instance, fixed, placement },
      });
    };
    addPart('base', 1, true, pose([0, 0, 0]));
    addPart('wheel', 2, false, placeBar(-40, 30, 0, th0));
    addPart('rod', 3, false, placeBar(-40 + 80 * Math.cos(th0), 60, 80 * Math.sin(th0), Math.PI - th0));
    addPart('slider', 4, false, pose([0, 90, z0]));

    const addMate = (mate: AssemblyDoc['mates'][number]) => {
      doc = applyAssemblyCommand(doc, { type: 'insertMate', mate });
    };
    // Stack the 4 plates 30 mm apart in Y so none ever touch
    for (const [id, y] of [['wheel', '30'], ['rod', '60'], ['slider', '90']] as const) {
      addMate({
        id: `y-${id}`, name: `Y ${id}`, type: 'distance', align: 'aligned', value: y, suppressed: false,
        a: { component: 'base', ref: planeTop }, b: { component: id, ref: planeTop },
      });
    }
    addMate({
      id: 'track', name: 'Track', type: 'coincident', align: 'aligned', suppressed: false,
      a: { component: 'base', ref: planeRight }, b: { component: 'slider', ref: planeRight },
    });
    addMate({
      id: 'p-wheel', name: 'Pivot Wheel', type: 'concentric', align: 'aligned', suppressed: false,
      a: { component: 'base', ref: holeLeft!.ref }, b: { component: 'wheel', ref: holeLeft!.ref },
    });
    addMate({
      id: 'p-elbow', name: 'Pivot Elbow', type: 'concentric', align: 'aligned', suppressed: false,
      a: { component: 'wheel', ref: holeRight!.ref }, b: { component: 'rod', ref: holeLeft!.ref },
    });
    addMate({
      id: 'p-slider', name: 'Pivot Slider', type: 'concentric', align: 'aligned', suppressed: false,
      a: { component: 'slider', ref: holeLeft!.ref }, b: { component: 'rod', ref: holeRight!.ref },
    });
    addMate({
      id: 'limit', name: 'Limit', type: 'distance', align: 'aligned', value: z0.toFixed(4), max: '4', suppressed: false,
      a: { component: 'base', ref: planeFront }, b: { component: 'slider', ref: planeFront },
    });

    const branchAsm = 'branch-jump.3dba';
    await writeFile(join(root, branchAsm), await writeAssemblyFile(doc));
    const opened = await call('assembly_open', { path: branchAsm });
    expect(opened.isError, JSON.stringify(opened.content[0])).toBeFalsy();
    expect(data(opened).valid).toBe(true);

    const added = await call('assembly_apply_commands', {
      commands: [{
        type: 'insertMotion',
        motion: {
          id: 'm-branch',
          name: 'Branch Jump',
          driver: {
            kind: 'turn',
            axis: { component: 'base', ref: holeLeft!.ref },
            a: { component: 'base', ref: planeFront },
            b: { component: 'wheel', ref: planeFront },
          },
          from: '-1',
          to: '-5',
          suppressed: false,
        },
      }],
    });
    expect(added.isError, JSON.stringify(added.content[0])).toBeFalsy();

    const { kernel } = await own.assemblyGeometry();
    const shapesBefore = kernel.liveShapes;
    const swept = await call('assembly_inspect', { motion: 'm-branch' });
    expect(swept.isError, JSON.stringify(swept.content[0])).toBeFalsy();
    expect(kernel.liveShapes).toBe(shapesBefore);

    const motion = data(swept).motion;
    const exactBranchDeg = -(Math.asin(4 / 160) * 180) / Math.PI; // -1.4325437...°
    expect(motion.unit).toBe('deg');
    expect(motion.stop.reason).toBe('branch');
    expect(motion.stop.message.length).toBeGreaterThan(0);
    expect(motion.stop.value).toBeLessThanOrEqual(exactBranchDeg + 0.01);
    expect(motion.stop.value).toBeGreaterThanOrEqual(exactBranchDeg - 0.02);
    expect(motion.start).toBeCloseTo(-1, 5);
    expect(motion.end).toBe(motion.stop.value);
    expect(motion.frames).toBeGreaterThan(20);
  } finally {
    own.dispose();
  }
});

it('works over the live link: insertMotion, sweep via assembly_inspect, and undo takes it back', async () => {
  const project = await mkdtemp(join(tmpdir(), '3db-live-motion-'));
  const liveWorkspace = await mkdtemp(join(tmpdir(), '3db-live-motion-ws-'));
  let liveSession: CadSession | null = null;
  let server: LiveBridge | null = null;
  let app: AiBridge | null = null;
  try {
    await mkdir(join(project, 'parts'));
    await mkdir(join(project, 'asm'));
    for (const name of ['locating-plate.3dbx', 'diamond-pin.3dbx']) {
      await writeFile(join(project, 'parts', name), await readFile(new URL(`../../../tests/golden/${name}`, import.meta.url)));
    }
    let doc = createEmptyAssembly();
    doc = applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: 'f-plate', path: '../parts/locating-plate.3dbx' },
      component: { id: 'plate', file: 'f-plate', instance: 1, fixed: true, placement: pose([0, 0, 0]) } });
    doc = applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: 'f-pin', path: '../parts/diamond-pin.3dbx' },
      component: { id: 'pin', file: 'f-pin', instance: 1, fixed: false, placement: pose([-30, 40, 12]) } });
    doc = applyAssemblyCommand(doc, { type: 'insertMate', mate: { id: 'shank', name: 'Shank', type: 'concentric', align: 'aligned', suppressed: false,
      a: { component: 'plate', ref: refOf(plateEls, HOLE) as never }, b: { component: 'pin', ref: refOf(pinEls, SHANK) as never } } });
    doc = applyAssemblyCommand(doc, { type: 'insertMate', mate: { id: 'lift', name: 'Lift', type: 'distance', align: 'antiAligned', value: '10', suppressed: false,
      a: { component: 'plate', ref: refOf(plateEls, TOP) as never }, b: { component: 'pin', ref: refOf(pinEls, FLANGE_UNDERSIDE) as never } } });

    const history = new AssemblyHistory(doc);
    const host: AiAssemblyHost = {
      history,
      busy: () => false,
      sources: async (d) => {
        const out = new Map<Id, Uint8Array>();
        for (const f of d.files) out.set(f.id, new Uint8Array(await readFile(join(project, joinPath('asm', f.path)))));
        return out;
      },
      read: async (path) => {
        if (!isFilePath(path)) throw new Error(`bad path ${path}`);
        return new Uint8Array(await readFile(join(project, joinPath('asm', path))));
      },
    };
    server = new LiveBridge({});
    await server.start();
    app = new AiBridge({
      history: new DocHistory(createEmptyPart()),
      blobs: () => new Map(),
      isPart: () => false,
      assembly: () => host,
      onStatus: () => undefined,
    });
    app.connect(server.code);
    await wait(() => server!.connected && server!.open.kind === 'assembly');

    liveSession = await CadSession.create({ root: liveWorkspace, locale: 'en' });
    const liveCall = (name: string, args = {}) => callTool(liveSession!, name, args, server!);

    const inserted = await liveCall('assembly_apply_commands', {
      commands: [{ type: 'insertMotion', motion: { id: 'm-live', name: 'Live Lift', driver: { kind: 'mate', mate: 'lift' }, from: '2', to: '12', suppressed: false } }],
    });
    expect(inserted.isError, JSON.stringify(inserted.content[0])).toBeFalsy();
    expect(history.doc.motions?.map((m) => m.id)).toEqual(['m-live']);

    const swept = await liveCall('assembly_inspect', { motion: 'm-live' });
    expect(swept.isError, JSON.stringify(swept.content[0])).toBeFalsy();
    expect(data(swept).motion).toMatchObject({ id: 'm-live', unit: 'mm', stop: { reason: 'done' } });
    expect(data(swept).motion.start).toBeCloseTo(2, 6);
    expect(data(swept).motion.end).toBeCloseTo(12, 6);

    const undone = await liveCall('undo');
    expect(undone.isError, JSON.stringify(undone.content[0])).toBeFalsy();
    expect(history.doc.motions).toBeUndefined();
  } finally {
    app?.disconnect();
    await server?.stop();
    liveSession?.dispose();
    await rm(project, { recursive: true, force: true });
    await rm(liveWorkspace, { recursive: true, force: true });
  }
}, 30000);
