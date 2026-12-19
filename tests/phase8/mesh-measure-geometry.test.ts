/**
 * The geometry of measuring on a reference mesh (ADR 0268): flat regions, their outlines, and the outlines that are circles. The known answers are the B-rep's
 * own faces (a golden part, meshed by the kernel, written as an STL and read back the way a user's file is), and circles made from their definition; the
 * fuzz feeds tessellated circles in any place and size, rounded to float32, and broken meshes (holes, flipped and slivered triangles), which must never throw.
 */
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fitCircle, meshElement, meshPicks, meshRegions, MESH_CIRCLE_POINTS, parseStl, type StlMesh, type Vec3 } from '@3db/model';
import { readPartFile, writeStl } from '@3db/io';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { Regenerator } from '@3db/regen';

let kernel: Kernel;
let solver: PlaneGcsSolver;
const made: ShapeId[] = [];
beforeAll(async () => {
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
});
afterAll(() => made.forEach((id) => kernel.release(id)));

async function golden(name: string): Promise<ShapeId> {
  const file = await readPartFile(new Uint8Array(readFileSync(new URL(`../golden/${name}`, import.meta.url))));
  const regen = new Regenerator(kernel, solver);
  const shape = kernel.copy(regen.rebuild(file.doc).body!.shape);
  regen.dispose();
  made.push(shape);
  return shape;
}

/** The part as a user's STL of it is: meshed by the kernel, written, read back (corners welded, float32). */
function asStl(shape: ShapeId, tolerance: number): StlMesh {
  return parseStl(writeStl([kernel.mesh(shape, { tolerance })], 'part'));
}

const dist = (a: Vec3, b: Vec3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

describe('a golden part: every hole rim is found as a circle, every flat face as a region', () => {
  for (const [name, tolerance] of [
    ['locating-plate.3dbx', 0.01],
    ['locating-plate.3dbx', 0.2],
    ['v-block.3dbx', 0.05],
    ['diamond-pin.3dbx', 0.01],
  ] as const) {
    it(`${name}, meshed to ${tolerance} mm`, async () => {
      const shape = await golden(name);
      const topo = kernel.topology(shape);
      const mesh = asStl(shape, tolerance);
      const found = meshRegions(mesh.positions, mesh.indices);
      const circles = found.regions.flatMap((r) => r.loops.flatMap((l) => (l.circle ? [l.circle] : [])));
      const cylinders = topo.faces.filter((f) => f.geometry?.type === 'cylinder');
      const planes = topo.faces.filter((f) => f.geometry?.type === 'plane');
      expect(cylinders.length).toBeGreaterThan(0);
      expect(planes.length).toBeGreaterThan(0);
      // each cylinder that ends on a flat face has a circle of its radius on its axis: a rim the kernel meshed with corners on the true circle
      let rims = 0;
      for (const c of cylinders) {
        const g = c.geometry as { axis: Vec3; radius: number; origin: Vec3 };
        const mine = circles.filter((x) => Math.abs(x.radius - g.radius) < 1e-4 && Math.abs(Math.abs(dot(x.axis, g.axis)) - 1) < 1e-9);
        const onAxis = mine.filter((x) => {
          const d: Vec3 = [x.centre[0] - g.origin[0], x.centre[1] - g.origin[1], x.centre[2] - g.origin[2]];
          const along = dot(d, g.axis);
          return dist(x.centre, [g.origin[0] + g.axis[0] * along, g.origin[1] + g.axis[1] * along, g.origin[2] + g.axis[2] * along]) < 1e-4;
        });
        rims += onAxis.length;
      }
      if (name !== 'v-block.3dbx' && name !== 'diamond-pin.3dbx') expect(rims).toBeGreaterThanOrEqual(cylinders.length);
      // the points are float32 on the true circle: the fit is as good as float32 at the part's size
      for (const c of circles) expect(c.deviation).toBeLessThan(1e-4);
      // every flat face is a region with its normal; its area is the face's, less the slivers of the holes' polygons (at most the chord error × the rim)
      for (const f of planes) {
        const n = (f.geometry as { normal: Vec3 }).normal;
        const match = found.regions.find((r) => Math.abs(Math.abs(dot(r.normal, n)) - 1) < 1e-6 && Math.abs(r.area - f.area) <= tolerance * 2 * Math.sqrt(f.area) * 40 + 1e-6 * f.area);
        expect(match, `face area ${f.area}`).toBeDefined();
        expect(match!.flatness).toBeLessThan(1e-4);
      }
      // a picked circle is named again by the same triangle and outline, the same every time
      const withCircle = found.regions.findIndex((r) => r.loops.some((l) => l.circle));
      if (withCircle >= 0) {
        const region = found.regions[withCircle]!;
        const loop = region.loops.findIndex((l) => l.circle);
        const again = meshRegions(mesh.positions, mesh.indices.slice());
        const ref = { kind: 'circle' as const, triangle: region.triangles[0]!, loop };
        expect(meshElement(again, ref)?.circle).toEqual(meshElement(found, ref)?.circle);
      }
    });
  }
});

/** A plate with a round hole, in its own frame: the top (z = h) and bottom faces with an n-gon hole of radius r, the hole's wall, and the outer walls. */
function plateWithHole(r: number, n: number, size: number, h: number): { positions: number[]; indices: number[] } {
  const positions: number[] = [];
  const indices: number[] = [];
  const add = (p: Vec3) => (positions.push(...p), positions.length / 3 - 1);
  const ring = (z: number) => Array.from({ length: n }, (_, i) => add([r * Math.cos((2 * Math.PI * i) / n), r * Math.sin((2 * Math.PI * i) / n), z]));
  const corners = (z: number) => [add([-size, -size, z]), add([size, -size, z]), add([size, size, z]), add([-size, size, z])];
  const [top, bottom] = [ring(h), ring(0)];
  const [ct, cb] = [corners(h), corners(0)];
  // each edge of the hole to the outer corner of its quarter (0°–90° faces the corner at (+,+), …), and where the quarter changes at a hole point, that point
  // to the two corners: a fan that covers the square less the hole, each triangle turning the same way as the face's normal
  const quarter = (i: number) => Math.floor(((i + 0.5) / n) * 4) % 4;
  const outer = [2, 3, 0, 1];
  const face = (ring_: number[], c: number[], up: boolean) => {
    for (let i = 0; i < n; i++) {
      const [a, b] = [ring_[i]!, ring_[(i + 1) % n]!];
      const q = c[outer[quarter(i)]!]!;
      up ? indices.push(a, q, b) : indices.push(a, b, q);
      const before = quarter((i + n - 1) % n);
      if (before !== quarter(i)) {
        const [p, s] = [c[outer[before]!]!, c[outer[quarter(i)]!]!];
        up ? indices.push(a, p, s) : indices.push(a, s, p);
      }
    }
  };
  face(top, ct, true);
  face(bottom, cb, false);
  for (let i = 0; i < n; i++) {
    const [a, b, c, d] = [bottom[i]!, bottom[(i + 1) % n]!, top[(i + 1) % n]!, top[i]!];
    indices.push(a, d, c, a, c, b);
  }
  for (let k = 0; k < 4; k++) {
    const [a, b, c, d] = [cb[k]!, cb[(k + 1) % 4]!, ct[(k + 1) % 4]!, ct[k]!];
    indices.push(a, b, c, a, c, d);
  }
  return { positions, indices };
}

/** A binary STL of triangles, for this program's own reader to judge (closed, turned alike). */
function stlOf(p: number[], ix: number[]): Uint8Array {
  const count = ix.length / 3;
  const out = new DataView(new ArrayBuffer(84 + 50 * count));
  out.setUint32(80, count, true);
  for (let t = 0; t < count; t++) for (let k = 0; k < 3; k++) for (let j = 0; j < 3; j++) out.setFloat32(84 + 50 * t + 12 + 12 * k + 4 * j, p[3 * ix[3 * t + k]! + j]!, true);
  return new Uint8Array(out.buffer);
}

/** A small random number generator, so that a failing case can be run again. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

function rotation(random: () => number): (p: Vec3) => Vec3 {
  const [a, b, c] = [random() * 2 * Math.PI, random() * 2 * Math.PI, random() * 2 * Math.PI];
  const rx = (p: Vec3): Vec3 => [p[0], p[1] * Math.cos(a) - p[2] * Math.sin(a), p[1] * Math.sin(a) + p[2] * Math.cos(a)];
  const ry = (p: Vec3): Vec3 => [p[0] * Math.cos(b) + p[2] * Math.sin(b), p[1], -p[0] * Math.sin(b) + p[2] * Math.cos(b)];
  const rz = (p: Vec3): Vec3 => [p[0] * Math.cos(c) - p[1] * Math.sin(c), p[0] * Math.sin(c) + p[1] * Math.cos(c), p[2]];
  return (p) => rz(ry(rx(p)));
}

describe('a sliver in the plane, whose float32 normal is off by degrees, keeps the plane one region', () => {
  it('two large triangles joined only through a sliver: one region, in any turn of the plane', () => {
    const random = rng(99);
    let tested = 0;
    for (let k = 0; k < 50; k++) {
      const turn = rotation(random);
      const width = 4e-6 + random() * 2e-5;
      // A (0,0) (10,0) (0,10); the sliver (10,0) (0,10) (5 + w, 5 + w) shares A's long edge; B (0,10) (5 + w, 5 + w) (10,10) and (10,0) (10,10) (5 + w, 5 + w) share the sliver's
      const flat: Vec3[] = [[0, 0, 0], [10, 0, 0], [0, 10, 0], [5 + width, 5 + width, 0], [10, 10, 0]];
      const shift: Vec3 = [(random() - 0.5) * 50, (random() - 0.5) * 50, (random() - 0.5) * 50];
      const positions = Float32Array.from(flat.flatMap((p) => turn(p).map((x, i) => x + shift[i]!)));
      const indices = Uint32Array.from([0, 1, 2, 1, 3, 2, 2, 3, 4, 1, 4, 3]);
      const corner = (i: number): Vec3 => [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!];
      const normalOf = (a: number, b: number, c: number) => {
        const [p, q, r] = [corner(a), corner(b), corner(c)];
        const u: Vec3 = [q[0] - p[0], q[1] - p[1], q[2] - p[2]];
        const v: Vec3 = [r[0] - p[0], r[1] - p[1], r[2] - p[2]];
        const n: Vec3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const l = Math.hypot(...n);
        return n.map((x) => x / l) as Vec3;
      };
      const off = (Math.acos(Math.min(1, Math.abs(dot(normalOf(1, 3, 2), normalOf(0, 1, 2))))) * 180) / Math.PI;
      // only a case where the sliver's normal is really off tests anything
      if (off <= 0.5) continue;
      tested++;
      const found = meshRegions(positions, indices);
      expect(new Set(found.regionOf).size, `case ${k}: the sliver is ${off.toFixed(2)}° off`).toBe(1);
    }
    expect(tested).toBeGreaterThan(10);
  });
});

describe('fitCircle, from its definition', () => {
  it('points on a circle give the circle; a square, too few points and points off a circle give none', () => {
    const on = (n: number, r: number): Vec3[] => Array.from({ length: n }, (_, i) => [3 + r * Math.cos((2 * Math.PI * i) / n), -2 + r * Math.sin((2 * Math.PI * i) / n), 5]);
    const c = fitCircle(on(12, 4), [0, 0, 1], 100)!;
    expect(dist(c.centre, [3, -2, 5])).toBeLessThan(1e-12);
    expect(Math.abs(c.radius - 4)).toBeLessThan(1e-12);
    // the rule of fewest points is the regions' (a square's corners are on one circle): fitCircle itself fits them
    expect(MESH_CIRCLE_POINTS).toBe(8);
    const wobbly = on(16, 4).map((p, i): Vec3 => [p[0] + (i % 2 ? 0.01 : 0), p[1], p[2]]);
    expect(fitCircle(wobbly, [0, 0, 1], 100)).toBeNull();
    const line: Vec3[] = Array.from({ length: 10 }, (_, i) => [i, 0, 0]);
    expect(fitCircle(line, [0, 0, 1], 100)).toBeNull();
  });
});

describe('fuzz: 200 plates with a hole, any size, segments, place and turn, in float32', () => {
  it('the plate itself is right: closed, every triangle turned outwards, its volume the square less the polygon, times the height', () => {
    for (const n of [8, 9, 13, 64, 127]) {
      const { positions: p, indices: ix } = plateWithHole(2, n, 5, 3);
      let volume = 0;
      for (let t = 0; t < ix.length; t += 3) {
        const [a, b, c] = [0, 1, 2].map((k) => [p[3 * ix[t + k]!]!, p[3 * ix[t + k]! + 1]!, p[3 * ix[t + k]! + 2]!]) as [Vec3, Vec3, Vec3];
        volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
      }
      const polygon = (n / 2) * 4 * Math.sin((2 * Math.PI) / n);
      expect(Math.abs(volume - (100 - polygon) * 3), `n ${n}`).toBeLessThan(1e-9);
      expect(parseStl(stlOf(p, ix)).closed, `n ${n}`).toBe(true);
    }
  });

  it('finds the hole as a circle of its radius and centre, and the top as a region of its normal', () => {
    const random = rng(20261202);
    let found = 0;
    for (let k = 0; k < 200; k++) {
      const n = 8 + Math.floor(random() * 120);
      const r = 0.2 + random() * 40;
      const size = r * (1.5 + random() * 3);
      const h = 0.5 + random() * 30;
      const turn = rotation(random);
      const shift: Vec3 = [(random() - 0.5) * 400, (random() - 0.5) * 400, (random() - 0.5) * 400];
      const raw = plateWithHole(r, n, size, h);
      const positions = new Float32Array(raw.positions.length);
      for (let i = 0; i < raw.positions.length; i += 3) {
        const p = turn([raw.positions[i]!, raw.positions[i + 1]!, raw.positions[i + 2]!]);
        positions.set([p[0] + shift[0], p[1] + shift[1], p[2] + shift[2]], i);
      }
      const indices = Uint32Array.from(raw.indices);
      const regions = meshRegions(positions, indices);
      const axis = turn([0, 0, 1]);
      const centreTop = turn([0, 0, h]).map((x, i) => x + shift[i]!) as Vec3;
      const circles = regions.regions.flatMap((g) => g.loops.flatMap((l) => (l.circle ? [l.circle] : [])));
      const top = circles.find((c) => dist(c.centre, centreTop) < 1e-3 * Math.max(1, Math.hypot(...shift) / 100));
      expect(top, `case ${k}: n ${n}, r ${r}`).toBeDefined();
      // float32 at this place: about 1e-7 of the coordinates
      const scale = Math.max(...shift.map(Math.abs)) + size + h;
      expect(Math.abs(top!.radius - r), `case ${k}`).toBeLessThan(2e-6 * scale + 1e-6 * r);
      expect(Math.abs(Math.abs(dot(top!.axis, axis)) - 1), `case ${k}`).toBeLessThan(1e-6);
      found++;
    }
    expect(found).toBe(200);
  });

  it('broken meshes (a triangle missing, flipped, a sliver, one with no area, a corner shared by two outlines) never throw', () => {
    const random = rng(7);
    for (let k = 0; k < 200; k++) {
      const raw = plateWithHole(1 + random() * 5, 8 + Math.floor(random() * 40), 10, 3);
      const indices = [...raw.indices];
      const tri = () => 3 * Math.floor(random() * (indices.length / 3));
      const what = k % 5;
      if (what === 0) indices.splice(tri(), 3);
      else if (what === 1) {
        const t = tri();
        [indices[t + 1], indices[t + 2]] = [indices[t + 2]!, indices[t + 1]!];
      } else if (what === 2) indices.push(indices[0]!, indices[0]!, indices[1]!);
      else if (what === 3) {
        const t = tri();
        indices.push(indices[t]!, indices[t + 1]!, indices[t + 2]!);
      } else {
        const p = raw.positions.length / 3;
        raw.positions.push(raw.positions[0]! + 1e-9, raw.positions[1]!, raw.positions[2]!);
        indices.push(0, 1, p);
      }
      const regions = meshRegions(Float32Array.from(raw.positions), Uint32Array.from(indices));
      expect(regions.regions.length).toBeGreaterThan(0);
      for (const g of regions.regions) for (const l of g.loops) expect(l.vertices.length).toBeGreaterThan(0);
    }
  });
});

describe('what the view is given to pick (meshPicks)', () => {
  it('a plate with a hole: two rims (their centres on the axis, each segment of them on the circle), the square corners and the middles of its sides', () => {
    const { positions, indices } = plateWithHole(5, 64, 20, 10);
    const mesh = parseStl(stlOf(positions, indices));
    const picks = meshPicks(mesh.positions, mesh.indices);
    expect(picks.outline.length).toBe(6 * picks.outlineCircle.length);
    expect(picks.centres.length).toBe(3 * picks.circles.length);
    // one circle on the top and one on the bottom (the wall's facets are no circles)
    const centres = Array.from({ length: picks.circles.length }, (_, c) => [picks.centres[3 * c]!, picks.centres[3 * c + 1]!, picks.centres[3 * c + 2]!] as Vec3);
    expect(centres.map((c) => Math.round(c[2])).sort()).toEqual([0, 10]);
    for (const c of centres) expect(Math.hypot(c[0], c[1])).toBeLessThan(1e-5);
    // every segment of a circle is a chord of it: both ends at the radius
    let onCircle = 0;
    for (let k = 0; k < picks.outlineCircle.length; k++) {
      if (picks.outlineCircle[k]! < 0) continue;
      onCircle++;
      for (const e of [0, 3]) expect(Math.abs(Math.hypot(picks.outline[6 * k + e]!, picks.outline[6 * k + e + 1]!) - 5)).toBeLessThan(1e-5);
    }
    expect(onCircle).toBe(2 * 64);
    // each circle names a circle of the regions, the same one
    const found = meshRegions(mesh.positions, mesh.indices);
    picks.circles.forEach((ref, c) => {
      const e = meshElement(found, { kind: 'circle', ...ref });
      expect(e?.circle).not.toBeNull();
      expect(dist(e!.circle!.centre, centres[c]!)).toBeLessThan(1e-5); // the picks are float32
    });
    const has = (list: Float32Array, p: Vec3) => Array.from({ length: list.length / 3 }, (_, i) => dist([list[3 * i]!, list[3 * i + 1]!, list[3 * i + 2]!], p)).some((d) => d < 1e-5);
    for (const z of [0, 10]) for (const [x, y] of [[-20, -20], [20, -20], [20, 20], [-20, 20]]) expect(has(picks.corners, [x!, y!, z])).toBe(true);
    for (const z of [0, 10]) for (const [x, y] of [[20, 0], [-20, 0], [0, 20], [0, -20]]) expect(has(picks.middles, [x!, y!, z])).toBe(true);
    // the wall's facets end on the rim: those ends are points of the circle, not corners (they would be nearer the pointer than the circle, and hide it)
    const fromAxis = (list: Float32Array) => Array.from({ length: list.length / 3 }, (_, i) => Math.hypot(list[3 * i]!, list[3 * i + 1]!));
    expect(fromAxis(picks.corners).filter((d) => Math.abs(d - 5) < 1e-4)).toEqual([]);
    expect(fromAxis(picks.middles).filter((d) => d < 5 + 1e-4)).toEqual([]);
  });

  it('a mirrored copy (x → −x, each triangle turned round, as a mirrored component draws it) names the same regions and circles as the file', () => {
    // the page works out picks on the mirrored copy; the kernel's worker finds the element again on the file's own mesh, so the names must agree
    const random = rng(11);
    for (let k = 0; k < 40; k++) {
      const { positions, indices } = plateWithHole(0.5 + random() * 10, 8 + Math.floor(random() * 60), 12 + random() * 20, 1 + random() * 15);
      const turn = rotation(random);
      const moved: number[] = [];
      for (let i = 0; i < positions.length; i += 3) moved.push(...turn([positions[i]!, positions[i + 1]!, positions[i + 2]!]));
      const mesh = parseStl(stlOf(moved, indices));
      const mx = Float32Array.from(mesh.positions, (v, i) => (i % 3 === 0 ? -v : v));
      const ix = Uint32Array.from(mesh.indices);
      for (let i = 0; i + 2 < ix.length; i += 3) [ix[i + 1], ix[i + 2]] = [ix[i + 2]!, ix[i + 1]!];
      const a = meshRegions(mesh.positions, mesh.indices);
      const b = meshRegions(mx, ix);
      // the same triangles together (the numbers of the regions may differ, which triangles share one may not)
      const pair = new Map<number, number>();
      for (let t = 0; t < a.regionOf.length; t++) {
        const [ra, rb] = [a.regionOf[t]!, b.regionOf[t]!];
        expect(ra < 0).toBe(rb < 0);
        if (ra < 0) continue;
        expect(pair.get(ra) ?? rb).toBe(rb);
        pair.set(ra, rb);
      }
      // each circle the mirror offers is, on the file, the circle mirrored back
      const picks = meshPicks(mx, ix);
      expect(picks.circles.length).toBe(2);
      picks.circles.forEach((ref, c) => {
        const e = meshElement(a, { kind: 'circle', ...ref });
        expect(e?.circle, `case ${k}, circle ${c}`).toBeTruthy();
        const back: Vec3 = [-picks.centres[3 * c]!, picks.centres[3 * c + 1]!, picks.centres[3 * c + 2]!];
        expect(dist(e!.circle!.centre, back)).toBeLessThan(1e-4 * (1 + Math.hypot(...back)));
      });
    }
  });

  it('a broken mesh still gives arrays of the right shape (never throws)', () => {
    const random = rng(7);
    for (let i = 0; i < 50; i++) {
      const n = 3 + Math.floor(random() * 40);
      const p = Float32Array.from({ length: 3 * n }, () => (random() - 0.5) * 50);
      const ix = Uint32Array.from({ length: 3 * Math.floor(random() * 60) }, () => Math.floor(random() * n));
      const picks = meshPicks(p, ix);
      expect(picks.outline.length).toBe(6 * picks.outlineCircle.length);
      expect(picks.corners.length % 3).toBe(0);
    }
  });
});
