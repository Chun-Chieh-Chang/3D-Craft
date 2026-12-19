/**
 * Motion studies on real parts (ADR 0301 S1, S2): the diamond pin in the locating plate (tests/golden), its mates bound by persistent names, driven
 * by a distance (the pin lifted out of its hole), by an angle (the pin turned about it) and by a turn (the pin turned round twice). The truth is the plate's geometry: the hole's axis at
 * x = −40, its top at y = 15, its side's normal along +x.
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { applyAssemblyCommand, axisAngle, createEmptyAssembly, transformPoint, type AssemblyDoc, type Mate, type MateType, type MotionStudy, type PartDoc, type Pose, type Vec3 } from '@3db/model';
import { readPartFile } from '@3db/io';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel } from '@3db/kernel';
import { MotionError } from '@3db/assembly';
import { mateGeometry, motionDriverValue, Regenerator, sweepAssemblyMotion, type MatePart } from '@3db/regen';

let kernel: Kernel;
let solver: PlaneGcsSolver;
let parts: Record<string, MatePart>;
const kept: Regenerator[] = [];

beforeAll(async () => {
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
  const read = async (name: string): Promise<PartDoc> => (await readPartFile(new Uint8Array(readFileSync(new URL(`../golden/${name}`, import.meta.url))))).doc;
  const part = (doc: PartDoc): MatePart => {
    const regen = new Regenerator(kernel, solver); // one each: a regenerator releases its last body when it rebuilds
    kept.push(regen);
    const r = regen.rebuild(doc);
    return { topology: r.body!.topology, names: r.body!.names, frames: r.frames };
  };
  parts = { plate: part(await read('locating-plate.3dbx')), pin: part(await read('diamond-pin.3dbx')) };
});

// persistent names in the golden parts (as tests/phase2/mates.test.ts)
const HOLE = 'cut1:side:sketch2.ci6';
const TOP = 'extrude1:cap:end';
const SIDE = 'extrude1:side:sketch1.l4';
const SHANK = 'revolve1:side:sketch1.l3#1';
const FLANGE_UNDERSIDE = 'revolve1:side:sketch1.l4';
const FLAT = 'cut1:cap:start';

const at = (position: Vec3, rotation: Pose['rotation'] = [0, 0, 0, 1]): Pose => ({ position, rotation });
const mate = (id: string, type: MateType, a: string, b: string, extra: Partial<Mate> = {}): Mate => ({
  id,
  name: id,
  type,
  a: { component: 'plate', ref: { kind: 'face', name: a } },
  b: { component: 'pin', ref: { kind: 'face', name: b } },
  suppressed: false,
  ...extra,
});

function jig(mates: Mate[], motion: MotionStudy): AssemblyDoc {
  let doc = applyAssemblyCommand(createEmptyAssembly(), {
    type: 'insertComponent',
    file: { id: 'file1', path: 'plate.3dbx' },
    component: { id: 'plate', file: 'file1', instance: 1, fixed: true, placement: at([0, 0, 0]) },
  });
  doc = applyAssemblyCommand(doc, {
    type: 'insertComponent',
    file: { id: 'file2', path: 'pin.3dbx' },
    component: { id: 'pin', file: 'file2', instance: 1, fixed: false, placement: at([-30, 40, 12], axisAngle([0.6, 0, 0.8], 0.4)) },
  });
  for (const m of mates) doc = applyAssemblyCommand(doc, { type: 'insertMate', mate: m });
  return applyAssemblyCommand(doc, { type: 'insertMotion', motion });
}

const sweep = (doc: AssemblyDoc, id = 'motion1') => sweepAssemblyMotion(doc, (c) => parts[c] ?? null, id);
const shank = mate('shank', 'concentric', HOLE, SHANK, { align: 'aligned' });
const lift = mate('lift', 'distance', TOP, FLANGE_UNDERSIDE, { value: '0', align: 'antiAligned' });
const seat = mate('seat', 'coincident', TOP, FLANGE_UNDERSIDE, { align: 'antiAligned' });
const turn = mate('turn', 'angle', SIDE, FLAT, { value: '30' });
const study = (driver: string, from: string, to: string, extra: Partial<MotionStudy> = {}): MotionStudy => ({ id: 'motion1', name: '運動1', driver: { kind: 'mate', mate: driver }, from, to, suppressed: false, ...extra });

describe('a motion study on the golden pin and plate (ADR 0301 S1)', () => {
  it('lifting: the flange rises from 2 to 12 mm above the plate top; every frame has the pin on the hole axis at that height', () => {
    const r = sweep(jig([shank, lift], study('lift', '2', '12')));
    expect(r.stop).toEqual({ reason: 'done' });
    expect(r.frames.at(-1)!.value).toBe(12);
    for (const f of r.frames) {
      const flange = transformPoint(f.poses.get('pin')!, [0, 15, 0]);
      expect(flange[0]).toBeCloseTo(-40, 7);
      expect(flange[1]).toBeCloseTo(15 + f.value, 7);
      expect(flange[2]).toBeCloseTo(0, 7);
      expect(f.poses.get('plate')).toEqual(at([0, 0, 0])); // fixed
    }
  });

  it('turning: the flat turns from 20° to 160° to the plate side, about the hole axis', () => {
    const r = sweep(jig([shank, seat, turn], study('turn', '20', '160')));
    expect(r.stop).toEqual({ reason: 'done' });
    for (const f of r.frames) {
      const pose = f.poses.get('pin')!;
      const o = transformPoint(pose, [0, 0, 0]);
      const x = transformPoint(pose, [1, 0, 0]);
      const dir: Vec3 = [x[0] - o[0], x[1] - o[1], x[2] - o[2]];
      expect(o[0]).toBeCloseTo(-40, 7);
      expect(o[2]).toBeCloseTo(0, 7);
      expect(dir[1]).toBeCloseTo(0, 7); // turned only about the vertical hole axis
      // |cos φ − cos θ| ≤ 1e-6 where a mate holds (ADR 0012): the flat's normal is the pin's +x
      expect(Math.abs(dir[0] - Math.cos(f.value))).toBeLessThan(1e-6);
    }
  });

  it('turning round: a turn about the hole axis takes the flat from 0° to 720° (S2); every frame on the axis, the flat at its value about the axis', () => {
    // the hole's axis as the plate's topology has it (its direction says which way is positive), and the side's normal along +x
    const hole = mateGeometry({ kind: 'face', name: HOLE }, parts.plate!);
    if (typeof hole === 'string' || hole.kind !== 'cylinder') throw new Error(`the hole is not a cylinder: ${JSON.stringify(hole)}`);
    const s = Math.sign(hole.axis[1]);
    expect(Math.abs(hole.axis[1])).toBeCloseTo(1, 12);
    const driver: MotionStudy['driver'] = {
      kind: 'turn',
      axis: { component: 'plate', ref: { kind: 'face', name: HOLE } },
      a: { component: 'plate', ref: { kind: 'face', name: SIDE } },
      b: { component: 'pin', ref: { kind: 'face', name: FLAT } },
    };
    const r = sweep(jig([shank, seat], { id: 'motion1', name: '運動1', driver, from: '0', to: '720', suppressed: false }));
    expect(r.stop).toEqual({ reason: 'done' });
    expect(r.frames.at(-1)!.value).toBeCloseTo((720 * Math.PI) / 180, 12);
    for (const f of r.frames) {
      const pose = f.poses.get('pin')!;
      const o = transformPoint(pose, [0, 0, 0]);
      const x = transformPoint(pose, [1, 0, 0]);
      const dir: Vec3 = [x[0] - o[0], x[1] - o[1], x[2] - o[2]];
      expect(o[0]).toBeCloseTo(-40, 7);
      expect(o[2]).toBeCloseTo(0, 7);
      // +x turned by θ about (0, s, 0), right-handed: (cos θ, 0, −s·sin θ). A turn holds at L·|sin Δ| ≤ 1e-6·max(1, L) (ADR 0012).
      const want: Vec3 = [Math.cos(f.value), 0, -s * Math.sin(f.value)];
      expect(Math.hypot(dir[0] - want[0], dir[1] - want[1], dir[2] - want[2])).toBeLessThan(1e-6);
    }
    // a turn's face gone from the part is said, never bound to another face
    const lost = { ...driver, b: { component: 'pin', ref: { kind: 'face' as const, name: 'cut1:cap:nowhere' } } };
    expect(() => sweep(jig([shank, seat], { id: 'motion1', name: '運動1', driver: lost, from: '0', to: '90', suppressed: false }))).toThrow(/cut1:cap:nowhere/);
  });

  it('reads the driver where the components are (S4: 「設為起點」「設為終點」): each frame of a sweep gives back its own value', () => {
    const doc = jig([shank, lift], study('lift', '2', '12'));
    const r = sweep(doc);
    const partOf = (c: string) => parts[c] ?? null;
    // a distance mate holds at L·|residual| ≤ 1e-10·max(1, L) (ADR 0012); 1e-7 mm is far above that and far below anything a user types
    for (const f of r.frames) expect(Math.abs(motionDriverValue(doc, partOf, { kind: 'mate', mate: 'lift' }, f.poses) - f.value)).toBeLessThan(1e-7);
    // a turn reads the angle the components show, in (−π, π]: two turns round read as their angle within one
    const driver: MotionStudy['driver'] = {
      kind: 'turn',
      axis: { component: 'plate', ref: { kind: 'face', name: HOLE } },
      a: { component: 'plate', ref: { kind: 'face', name: SIDE } },
      b: { component: 'pin', ref: { kind: 'face', name: FLAT } },
    };
    const turned = jig([shank, seat], { id: 'motion1', name: '運動1', driver, from: '0', to: '720', suppressed: false });
    const round = sweep(turned);
    const wrap = (x: number) => x - 2 * Math.PI * Math.ceil((x - Math.PI) / (2 * Math.PI));
    let crossed = 0;
    for (const f of round.frames) {
      const v = motionDriverValue(turned, partOf, driver, f.poses);
      expect(v).toBeGreaterThan(-Math.PI);
      expect(v).toBeLessThanOrEqual(Math.PI);
      expect(Math.abs(wrap(v - f.value))).toBeLessThan(1e-6);
      if (f.value > Math.PI) crossed++;
    }
    expect(crossed).toBeGreaterThan(0); // frames past half a turn were read, so the wrap was asked
    // what cannot be read is said: a mate that is not there, a mate of another type, a face gone, a direction along the axis
    const at0 = r.frames[0]!.poses;
    expect(() => motionDriverValue(doc, partOf, { kind: 'mate', mate: 'nowhere' }, at0)).toThrow(/nowhere/);
    expect(() => motionDriverValue(doc, partOf, { kind: 'mate', mate: 'shank' }, at0)).toThrow(MotionError);
    const lost = jig([shank, mate('lift', 'distance', 'extrude1:cap:nowhere', FLANGE_UNDERSIDE, { value: '0', align: 'antiAligned' })], study('lift', '2', '12'));
    expect(() => motionDriverValue(lost, partOf, { kind: 'mate', mate: 'lift' }, at0)).toThrow(/extrude1:cap:nowhere/);
    expect(() => motionDriverValue(turned, partOf, { ...driver, b: { component: 'pin', ref: { kind: 'face', name: SHANK } } }, at0)).toThrow(MotionError);
  });

  it('refuses a study that cannot run, saying why', () => {
    const refused = (doc: AssemblyDoc, id = 'motion1') => {
      try {
        sweep(doc, id);
      } catch (e) {
        expect(e).toBeInstanceOf(MotionError);
        return (e as Error).message;
      }
      throw new Error('not refused');
    };
    const doc = jig([shank, lift], study('lift', '2', '12'));
    expect(refused(doc, 'motion9')).toMatch(/motion9/);
    expect(refused(jig([shank, lift], study('lift', '2', '12', { suppressed: true })))).toMatch(/運動1/);
    // the driving mate deleted after the study was made
    expect(refused(applyAssemblyCommand(doc, { type: 'deleteMates', mateIds: ['lift'] }))).toMatch(/lift/);
    // the driving mate's face is gone from the part: said, never bound to another face
    const lost = mate('lift', 'distance', 'extrude1:cap:nowhere', FLANGE_UNDERSIDE, { value: '0', align: 'antiAligned' });
    expect(refused(jig([shank, lost], study('lift', '2', '12')))).toMatch(/extrude1:cap:nowhere/);
  });
});
