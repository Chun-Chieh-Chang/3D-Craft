import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { applyAssemblyCommand, createEmptyAssembly, type AssemblyDoc, type Mate, type Ref } from '@3db/model';
import { readPartFile, writeAssemblyFile } from '@3db/io';
import { Regenerator } from '@3db/regen';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';

/** Parallel and perpendicular mates through the assembly tools (ADR 0305 §7). What a mate should do is worked out here from the poses, not by the solver. */
type V = [number, number, number];
type Q = [number, number, number, number];
let root: string;
let session: CadSession;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), '3db-mcp-mates-'));
  session = await CadSession.create({ root, locale: 'en' });
  for (const name of ['locating-plate.3dbx', 'diamond-pin.3dbx']) await writeFile(join(root, name), await readFile(new URL(`../../../tests/golden/${name}`, import.meta.url)));
});
afterAll(async () => {
  session?.dispose();
  if (root) await rm(root, { recursive: true, force: true });
});
let saves = 0;
/** A session with uncommitted work refuses to start over, so each test leaves its assembly saved. */
beforeEach(async () => {
  if ((await call('assembly_new')).isError) {
    data(await call('assembly_save', { path: `left${++saves}.3dba` }));
    data(await call('assembly_new'));
  }
});

const text = (r: CallToolResult) => (r.content[0] as { text: string }).text;
const data = (r: CallToolResult) => {
  expect(r.isError, text(r)).toBeFalsy();
  return JSON.parse(text(r));
};
const call = (name: string, args = {}) => callTool(session, name, args);
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
/** `v` turned by the unit quaternion `q` = (x, y, z, w): v + 2w(u×v) + 2u×(u×v). */
const turn = (q: Q, v: V): V => {
  const u: V = [q[0], q[1], q[2]];
  const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const t = cross(u, v);
  const w = cross(u, t);
  return [0, 1, 2].map((k) => v[k]! + 2 * q[3] * t[k]! + 2 * w[k]!) as V;
};
const about = (axis: V, degrees: number): Q => {
  const half = (degrees * Math.PI) / 360;
  const l = Math.hypot(...axis);
  return [...axis.map((x) => (x / l) * Math.sin(half)), Math.cos(half)] as Q;
};
const NORMAL: Record<string, V> = { 'plane:front': [0, 0, 1], 'plane:top': [0, 1, 0], 'plane:right': [1, 0, 0] };
const datum = (component: string, name: string) => ({ component, ref: { kind: 'datum', name } });
const face = (component: string, name: string) => ({ component, ref: { kind: 'face', name } });
const put = (id: string, file: string, fixed: boolean, position: V, rotation: Q = [0, 0, 0, 1]) => ({
  type: 'insertComponent', file: { id: file, path: `${file}.3dbx` }, component: { id, file, instance: 1, fixed, placement: { position, rotation } },
});
const mate = (id: string, type: string, a: object, b: object, more = {}) => ({ type: 'insertMate', mate: { id, name: id, type, a, b, ...more } });
/** The pin in the plate's hole, turned by `degrees` about it: one turn is left. */
const HOLE = 'cut1:side:sketch2.ci6';
const SHAFT = 'revolve1:side:sketch1.l3#1';
const inHole = (degrees: number) => [
  put('plate', 'locating-plate', true, [0, 0, 0]),
  put('pin', 'diamond-pin', false, [-40, 0, 0], about([0, 1, 0], degrees)),
  mate('axis', 'concentric', face('plate', HOLE), face('pin', SHAFT), { align: 'aligned' }),
  mate('seat', 'coincident', face('plate', 'extrude1:cap:end'), face('pin', 'revolve1:side:sketch1.l4'), { align: 'antiAligned' }),
];
const pinOf = (report: { components: { id: string; dof: number; pose: { position: V; rotation: Q } }[] }) => report.components.find((c) => c.id === 'pin')!;

it('stops a pin turning in its hole: parallel each way round, and perpendicular', async () => {
  expect(pinOf(data(await call('assembly_apply_commands', { commands: inHole(35), dry_run: true }))).dof).toBe(1);
  for (const [type, more, want] of [['parallel', { align: 'aligned' }, 1], ['parallel', { align: 'antiAligned' }, -1], ['perpendicular', {}, 0]] as const) {
    const done = data(await call('assembly_apply_commands', { commands: [...inHole(35), mate('stop', type, datum('plate', 'plane:front'), datum('pin', 'plane:front'), more)], dry_run: true }));
    const pin = pinOf(done);
    expect(done.mates.map((m: { status: string }) => m.status), type).toEqual(['ok', 'ok', 'ok']);
    expect(pin.dof, type).toBe(0);
    expect(dot(turn(pin.pose.rotation, [0, 0, 1]), [0, 0, 1]), `${type} ${want}`).toBeCloseTo(want, 9);
    // it only turned: still upright, on the hole
    expect(turn(pin.pose.rotation, [0, 1, 0])[1]).toBeCloseTo(1, 9);
    expect(pin.pose.position[0]).toBeCloseTo(-40, 6);
    expect(pin.pose.position[2]).toBeCloseTo(0, 6);
  }
});

it('takes a cylinder by its axis, and leaves the place of the part alone', async () => {
  const start = about([1, 0.4, 0.2], 40);
  const loose = [put('plate', 'locating-plate', true, [0, 0, 0]), put('pin', 'diamond-pin', false, [10, 60, 5], start)];
  for (const [type, a, wantTop, dof] of [
    ['perpendicular', datum('plate', 'plane:top'), 1, 4],
    ['parallel', datum('plate', 'plane:top'), 0, 5],
    ['parallel', face('plate', HOLE), 1, 4],
    ['perpendicular', face('plate', HOLE), 0, 5],
  ] as const) {
    const pin = pinOf(data(await call('assembly_apply_commands', { commands: [...loose, mate('m', type, a, face('pin', SHAFT))], dry_run: true })));
    // the pin's axis is its own y, the hole's axis and the top plane's normal are the plate's
    expect(Math.abs(turn(pin.pose.rotation, [0, 1, 0])[1]), `${type} ${a.ref.name}`).toBeCloseTo(wantTop, 9);
    expect(pin.dof, `${type} ${a.ref.name}`).toBe(dof);
  }
});

it('keeps them when saved and opened again, and holds the part to them through a motion study', async () => {
  const rise = [
    put('plate', 'locating-plate', true, [0, 0, 0]), put('pin', 'diamond-pin', false, [-40, 0, 0], about([0, 1, 0], 25)),
    mate('axis', 'concentric', face('plate', HOLE), face('pin', SHAFT), { align: 'aligned' }),
    mate('stop', 'parallel', datum('plate', 'plane:front'), datum('pin', 'plane:front'), { align: 'aligned' }),
    mate('rise', 'distance', datum('plate', 'plane:top'), datum('pin', 'plane:top'), { value: '40', align: 'aligned' }),
    { type: 'insertMotion', motion: { id: 'up', name: 'Up', driver: { kind: 'mate', mate: 'rise' }, from: '40', to: '60' } },
    { type: 'insertMotion', motion: { id: 'spin', name: 'Spin', driver: { kind: 'turn', axis: face('plate', HOLE), a: datum('plate', 'plane:front'), b: datum('pin', 'plane:front') }, from: '0', to: '90' } },
  ];
  const made = data(await call('assembly_apply_commands', { commands: rise }));
  expect(pinOf(made).dof).toBe(0);
  const up = data(await call('assembly_inspect', { motion: 'up' })).motion;
  expect(up.stop).toEqual({ reason: 'done' });
  expect(up.end).toBeCloseTo(60, 6);
  // the parallel mate forbids the turn, so the study cannot get to its end
  const spin = data(await call('assembly_inspect', { motion: 'spin' })).motion;
  expect(spin.stop.reason).not.toBe('done');
  expect(spin.end ?? 0).toBeLessThan(1);
  data(await call('assembly_save', { path: 'square.3dba' }));
  data(await call('assembly_new'));
  const again = data(await call('assembly_open', { path: 'square.3dba' }));
  expect(again.mates).toEqual(made.mates);
  expect(pinOf(again).pose).toEqual(pinOf(made).pose);
});

it('refuses what the mates cannot do and keeps the assembly as it was', async () => {
  data(await call('assembly_apply_commands', { commands: inHole(20) }));
  const before = data(await call('assembly_inspect'));
  for (const [bad, why] of [
    // the pin's axis stands on the top plane, so it cannot also lie along it
    [mate('x', 'parallel', datum('plate', 'plane:top'), face('pin', SHAFT)), /"valid":false/],
    [mate('x', 'perpendicular', datum('plate', 'origin'), datum('pin', 'plane:front')), /perpendicular requires two plane or cylinder/],
    [mate('x', 'parallel', datum('plate', 'plane:front'), face('pin', 'nothing')), /missing face nothing/],
    [mate('x', 'perpendicular', datum('plate', 'plane:front'), datum('pin', 'plane:front'), { align: 'aligned' }), /align/],
    [mate('x', 'tangent', datum('plate', 'plane:front'), face('pin', SHAFT)), /type/],
  ] as const) {
    const refused = await call('assembly_apply_commands', { commands: [bad] });
    expect(refused.isError, text(refused)).toBe(true);
    expect(text(refused)).toMatch(why);
    expect(data(await call('assembly_inspect'))).toEqual(before);
  }
});

it('holds for random starts, planes and ways round', async () => {
  let seed = 20261224;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
  const planes = Object.keys(NORMAL);
  const pick = <T,>(of: readonly T[]) => of[Math.floor(random() * of.length)]!;
  const tried = new Set<string>();
  for (let i = 0; i < 120; i++) {
    const type = pick(['parallel', 'perpendicular']);
    const align = type === 'parallel' ? pick(['aligned', 'antiAligned']) : undefined;
    const [p, q] = [pick(planes), pick(planes)];
    const [fixed, start] = [0, 1].map(() => about([random() - 0.5, random() - 0.5, random() - 0.5], random() * 340)) as [Q, Q];
    const at: V = [random() * 200 - 100, random() * 200 - 100, random() * 200 - 100];
    const done = await call('assembly_apply_commands', {
      commands: [put('plate', 'locating-plate', true, [5, -7, 3], fixed), put('pin', 'diamond-pin', false, at, start), mate('m', type, datum('plate', p), datum('pin', q), align ? { align } : {})], dry_run: true,
    });
    const note = `#${i} ${type} ${align} ${p} ${q}`;
    expect(done.isError, `${note}: ${text(done)}`).toBeFalsy();
    const pin = pinOf(JSON.parse(text(done)));
    const c = dot(turn(fixed, NORMAL[p]!), turn(pin.pose.rotation, NORMAL[q]!));
    expect(c, note).toBeCloseTo(type === 'perpendicular' ? 0 : align === 'aligned' ? 1 : -1, 9);
    expect(pin.dof, note).toBe(type === 'perpendicular' ? 5 : 4);
    tried.add(`${type} ${align}`);
  }
  expect(tried.size).toBe(3);
}, 120_000);

it('opens mates the app made between vertices and straight edges, by their exact names only', async () => {
  const { kernel, solver } = await session.assemblyGeometry();
  const file = await readPartFile(await readFile(join(root, 'locating-plate.3dbx')));
  const regen = new Regenerator(kernel, solver, file.blobs);
  let corner: { name: string; point: V };
  let line: string;
  let circle: string;
  try {
    const { names, topology } = regen.rebuild(file.doc).body!;
    corner = { name: names.vertices[0]!, point: [...topology.vertices[0]!.point] as V };
    line = names.edges[topology.edges.findIndex((e) => e.curve === 'line')]!;
    circle = names.edges[topology.edges.findIndex((e) => e.curve === 'circle')]!;
  } finally {
    regen.dispose();
  }
  const plates = (...mates: [Mate['type'], Ref, Ref][]): AssemblyDoc => {
    let doc = createEmptyAssembly();
    for (const [i, id] of ['one', 'two'].entries()) {
      doc = applyAssemblyCommand(doc, {
        type: 'insertComponent', ...(i ? {} : { file: { id: 'plate', path: 'locating-plate.3dbx' } }),
        component: { id, file: 'plate', instance: i + 1, fixed: i === 0, placement: { position: [i * 30, i * 50, 0], rotation: about([1, 2, 3], i * 25) } },
      });
    }
    for (const [i, [type, a, b]] of mates.entries()) {
      doc = applyAssemblyCommand(doc, { type: 'insertMate', mate: { id: `m${i}`, name: `M${i}`, type, suppressed: false, a: { component: 'one', ref: a }, b: { component: 'two', ref: b } } });
    }
    return doc;
  };
  let n = 0;
  const open = async (doc: AssemblyDoc) => {
    const path = `edges${++n}.3dba`;
    await writeFile(join(root, path), await writeAssemblyFile(doc));
    return call('assembly_open', { path });
  };
  const vertex: Ref = { kind: 'vertex', name: corner.name };
  const edge: Ref = { kind: 'edge', name: line };
  const two = data(await open(plates(['coincident', vertex, vertex], ['parallel', edge, edge]))).components[1];
  const moved = turn(two.pose.rotation, corner.point).map((v, k) => v + two.pose.position[k]);
  for (const k of [0, 1, 2]) expect(moved[k]).toBeCloseTo(corner.point[k]!, 6);
  expect(two.dof).toBe(1);

  const gone = await open(plates(['parallel', edge, { kind: 'edge', name: 'nothing' }]));
  expect(gone.isError).toBe(true);
  expect(text(gone)).toMatch(/missing edge nothing/);
  // no equations for a circle: the mate says so instead of being taken as held
  const round = await open(plates(['parallel', edge, { kind: 'edge', name: circle }]));
  expect(round.isError).toBe(true);
  const [m] = JSON.parse(text(round)).mates;
  expect(m.status).not.toBe('ok');
  expect(m.message).toBeTruthy();
});
