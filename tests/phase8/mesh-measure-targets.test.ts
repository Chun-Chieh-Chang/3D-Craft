/**
 * Measuring a reference mesh (ADR 0268) through the same path as the part's own elements (`measureTargets`): the known answers are the B-rep of the
 * plate the mesh was made from. A rim of the mesh is measured as a circle (its radius, centre, axis), a flat region as a plane (its normal, its distance
 * to the other side), and both against the B-rep's own faces and edges, in the part and with a pose and a mirror (an assembly). Nothing made is kept.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { meshRegions, parseStl, type MeasureTarget, type MeshElementRef, type Pose, type StlMesh, type Vec3 } from '@3db/model';
import { writeStl } from '@3db/io';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { Regenerator, measureTargets } from '@3db/regen';
import { build, circle, extrude, front, rectangle, sketch } from '../phase1/builders';

let kernel: Kernel;
let regen: Regenerator;
let plate: ShapeId;
let mesh: StlMesh;
beforeAll(async () => {
  kernel = await Kernel.load();
  regen = new Regenerator(kernel, await PlaneGcsSolver.create());
  // a 40 x 30 plate, 10 thick (z 0 to 10), with a hole of radius 5 through it at the origin
  plate = regen.rebuild(build(sketch('s', front, rectangle('r', -20, -15, 40, 30), circle('c', 0, 0, 5)), extrude('e', 's', 'boss', { type: 'blind', depth: '10' }))).body!.shape;
  mesh = parseStl(writeStl([kernel.mesh(plate, { tolerance: 0.01 })], 'plate'));
});
afterAll(() => regen.dispose());

const regions = () => meshRegions(mesh.positions, mesh.indices);
/** The flat region whose normal is `n` and whose middle has this z. */
function planeRef(n: Vec3, z: number): MeshElementRef {
  const found = regions();
  const r = found.regions.findIndex((g) => g.normal[0] * n[0] + g.normal[1] * n[1] + g.normal[2] * n[2] > 1 - 1e-9 && Math.abs(g.point[2] - z) < 1e-6);
  expect(r).toBeGreaterThanOrEqual(0);
  return { kind: 'plane', triangle: found.regionOf.indexOf(r) };
}
/** The rim of the hole on the side at this z. */
function rimRef(z: number): MeshElementRef {
  const found = regions();
  for (let r = 0; r < found.regions.length; r++) {
    const loop = found.regions[r]!.loops.findIndex((l) => l.circle && Math.abs(l.circle.centre[2] - z) < 1e-6);
    if (loop >= 0) return { kind: 'circle', triangle: found.regionOf.indexOf(r), loop };
  }
  throw new Error(`no rim at z ${z}`);
}

const onMesh = (ref: MeshElementRef, pose: Pose | null = null, mirrored = false): MeasureTarget => ({ part: null, mirrored, pose, kind: ref.kind === 'plane' ? 'face' : 'edge', index: -1, mesh: { feature: 'm', ref } });
const onBody = (kind: MeasureTarget['kind'], index: number, pose: Pose | null = null, mirrored = false): MeasureTarget => ({ part: null, mirrored, pose, kind, index });
const measure = (...targets: MeasureTarget[]) =>
  measureTargets(kernel, () => plate, targets, false, (t) => (t.mesh?.feature === 'm' ? mesh : null));

const topFace = () => kernel.topology(plate).faces.findIndex((f) => f.geometry?.type === 'plane' && Math.abs(f.center[2] - 10) < 1e-9);
const cylinder = () => kernel.topology(plate).faces.findIndex((f) => f.geometry?.type === 'cylinder');
const topRim = () => kernel.topology(plate).edges.findIndex((e) => e.curve === 'circle' && Math.abs(e.mid[2] - 10) < 1e-9);

describe('a mesh of the plate, measured as the plate is', () => {
  it('a rim is a circle: radius 5 within what the fit says, on the z axis', () => {
    const r = measure(onMesh(rimRef(10)));
    const e = r.elements[0]!;
    expect(e.kind).toBe('edge');
    expect(e.type).toBe('circle');
    expect(e.fit!.points).toBeGreaterThanOrEqual(8);
    expect(Math.abs(e.radius! - 5)).toBeLessThanOrEqual(1e-4);
    expect(e.round!.centre[0]).toBeCloseTo(0, 5);
    expect(e.round!.centre[1]).toBeCloseTo(0, 5);
    expect(e.round!.centre[2]).toBeCloseTo(10, 5);
    expect(Math.abs(e.direction![2])).toBeCloseTo(1, 9);
  });

  it('the two rims: 10 apart, on one axis (the centres 10 apart)', () => {
    const r = measure(onMesh(rimRef(0)), onMesh(rimRef(10)));
    expect(r.distance!.value).toBeCloseTo(10, 4);
    expect(r.round!.centre.value).toBeCloseTo(10, 4);
    expect(r.angle).toBeCloseTo(0, 6);
  });

  it('the top and the bottom: parallel, 10 apart; a side is square to them', () => {
    const r = measure(onMesh(planeRef([0, 0, 1], 10)), onMesh(planeRef([0, 0, -1], 0)));
    expect(r.distance!.value).toBeCloseTo(10, 5);
    expect(r.angle).toBeCloseTo(0, 6);
    expect(r.relation).toBe('parallel');
    const side = measure(onMesh(planeRef([0, 0, 1], 10)), onMesh(planeRef([1, 0, 0], 5)));
    expect(side.angle).toBeCloseTo(90, 6);
    expect(side.distance!.value).toBeCloseTo(0, 5);
  });

  it('a plane of the mesh has the area of the B-rep face', () => {
    const e = measure(onMesh(planeRef([0, 0, 1], 10))).elements[0]!;
    const face = kernel.topology(plate).faces[topFace()]!;
    // the mesh's outline of the hole is a polygon inside the circle: the area is a little more, by less than the polygon's gap
    expect(e.area!).toBeGreaterThan(face.area);
    expect(e.area! - face.area).toBeLessThan(2 * Math.PI * 5 * 0.01);
  });

  it('the mesh against the B-rep: the top plane lies on the top face, the rim on the cylinder, the rim circle on the B-rep rim', () => {
    expect(measure(onMesh(planeRef([0, 0, 1], 10)), onBody('face', topFace())).distance!.value).toBeCloseTo(0, 6);
    expect(measure(onMesh(planeRef([0, 0, 1], 10)), onBody('face', topFace())).angle).toBeCloseTo(0, 9);
    const rim = measure(onMesh(rimRef(10)), onBody('edge', topRim()));
    expect(rim.round!.centre.value).toBeLessThan(1e-4);
    expect(rim.distance!.value).toBeLessThan(1e-4);
    expect(measure(onMesh(rimRef(10)), onBody('face', cylinder())).distance!.value).toBeLessThan(1e-4);
  });
});

describe('in an assembly: the mesh goes with the part', () => {
  const half = Math.SQRT1_2;
  // turned 90 degrees about x (z → −y... y → z), then moved
  const pose: Pose = { position: [100, -20, 7], rotation: [half, 0, 0, half] };

  it('a posed rim has the posed B-rep rim centre and axis; a posed plane lies on the posed face', () => {
    for (const mirrored of [false, true]) {
      const rim = measure(onMesh(rimRef(10), pose, mirrored), onBody('edge', topRim(), pose, mirrored));
      expect(rim.round!.centre.value).toBeLessThan(1e-4);
      expect(rim.angle).toBeCloseTo(0, 6);
      const e = rim.elements[0]!;
      const b = rim.elements[1]!;
      for (let k = 0; k < 3; k++) expect(e.round!.centre[k]).toBeCloseTo(b.round!.centre[k]!, 4);
      expect(Math.abs(e.direction![1])).toBeCloseTo(1, 9); // the hole's axis was z, it is y now
      const plane = measure(onMesh(planeRef([0, 0, 1], 10), pose, mirrored), onBody('face', topFace(), pose, mirrored));
      expect(plane.distance!.value).toBeCloseTo(0, 6);
      expect(plane.angle).toBeCloseTo(0, 9);
    }
  });

  it('the same rim, posed and not: the distance between them is how far the pose moved its centre', () => {
    const r = measure(onMesh(rimRef(10)), onMesh(rimRef(10), pose));
    // (0, 0, 10) turned about x by 90 is (0, -10, 0), then moved by (100, -20, 7)
    expect(r.round!.centre.value).toBeCloseTo(Math.hypot(100, -30, -3), 4);
    expect(r.angle).toBeCloseTo(90, 6);
  });
});

describe('what is not there', () => {
  it('a mesh the part does not have, a triangle that is not, a loop that is not a circle: no element, not a crash', () => {
    expect(() => measureTargets(kernel, () => plate, [onMesh(rimRef(10))], false, () => null)).toThrow();
    expect(() => measure(onMesh({ kind: 'plane', triangle: 1e9 }))).toThrow();
    expect(() => measure(onMesh({ kind: 'plane', triangle: -1 }))).toThrow();
    expect(() => measure(onMesh({ kind: 'plane', triangle: 0.5 }))).toThrow();
    // the outer outline of the top is a rectangle: not a circle
    const top = planeRef([0, 0, 1], 10) as { triangle: number };
    const loops = regions().regions[regions().regionOf[top.triangle]!]!.loops;
    const square = loops.findIndex((l) => !l.circle);
    expect(square).toBeGreaterThanOrEqual(0);
    expect(() => measure(onMesh({ kind: 'circle', triangle: top.triangle, loop: square }))).toThrow();
  });

  it('measuring again and again keeps nothing (the shapes made for the distance are let go)', () => {
    const before = kernel.liveShapes;
    for (let i = 0; i < 20; i++) {
      measure(onMesh(rimRef(10), { position: [i, 0, 0], rotation: [0, 0, 0, 1] }, i % 2 === 1), onMesh(planeRef([0, 0, -1], 0)));
      measure(onMesh(planeRef([0, 0, 1], 10)), onBody('face', topFace()));
    }
    expect(kernel.liveShapes).toBe(before);
  });
});
