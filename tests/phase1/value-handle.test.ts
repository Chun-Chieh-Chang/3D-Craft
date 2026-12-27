// The handles of a fillet, a chamfer and a revolution (ADR 0312, 0323): where they rest and what they draw is held against the solids the kernel makes.
import { beforeAll, expect, it } from 'vitest';
import { Kernel, type MeshData, type ShapeId } from '@3db/kernel';
import type { ChamferFeature, Feature, FilletFeature, PartDoc, Ref } from '@3db/model';
import { Regenerator, valueCorner, variableCorners, type RebuildResult } from '@3db/regen';
import { PlaneGcsSolver } from '@3db/sketch';
import { along, chamferAngle, chamferSecond, draggedAlong, draggedChamferAngle, dragStep, filletSection, filletSetback, nearestAngle, toStep, turnCircle, turned, type V3 } from '../../apps/web/src/state/valueHandle';
import { build, circle, edge, extrude, face, fillet, front, line, rectangle, revolve, sketch, statuses } from './builders';

let kernel: Kernel;
let solver: PlaneGcsSolver;
beforeAll(async () => { kernel = await Kernel.load(); solver = await PlaneGcsSolver.create(); });
const FINE = { tolerance: 1e-3, angular: 0.05 };
const rebuilt = <T>(doc: PartDoc, use: (r: RebuildResult, mesh: MeshData) => T): T => {
  const r = new Regenerator(kernel, solver, new Map()).rebuild(doc);
  expect(statuses(r).filter((s) => !s.endsWith('=ok'))).toEqual([]);
  return use(r, kernel.mesh(r.body!.shape, FINE));
};
/** How far a point is from the nearest triangle of a mesh. */
function away(mesh: MeshData, p: V3): number {
  const at = (i: number): V3 => [mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!];
  const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]], dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const segment = (a: V3, b: V3) => { const d = sub(b, a), k = Math.max(0, Math.min(1, dot(sub(p, a), d) / (dot(d, d) || 1))); return Math.hypot(...sub(p, along(a, d, k))); };
  let least = Infinity;
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = [at(mesh.indices[i]!), at(mesh.indices[i + 1]!), at(mesh.indices[i + 2]!)];
    const u = sub(b, a), v = sub(c, a), w = sub(p, a);
    const uu = dot(u, u), uv = dot(u, v), vv = dot(v, v), wu = dot(w, u), wv = dot(w, v), det = uu * vv - uv * uv;
    const s = (vv * wu - uv * wv) / det, t = (uu * wv - uv * wu) / det;
    const q = along(along(a, u, s), v, t);
    least = Math.min(least, det > 1e-18 && s >= 0 && t >= 0 && s + t <= 1 ? Math.hypot(...sub(p, q)) : Math.min(segment(a, b), segment(b, c), segment(c, a)));
  }
  return least;
}
const names = (r: RebuildResult) => ({ edges: r.body!.names.edges, faces: r.body!.names.faces });
const cornerOf = (r: RebuildResult, f: Feature) => valueCorner(kernel, r.body, f as FilletFeature | ChamferFeature);
const base = () => [sketch('s', front, rectangle('r', 0, 0, 40, 30)), extrude('e', 's', 'boss', { type: 'blind', depth: '12' })];
const chamfer = (over: object): Feature => ({ id: 'c', type: 'chamfer', name: 'c', suppressed: false, edges: [], mode: 'distanceDistance', distance: '3', second: '1', ...over }) as Feature;
const cubic = (n: number) => { let seed = n; return () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648); };

it('100 random prisms: the drawn round lies on the round the kernel makes, and the handle where it begins', () => {
  const rnd = cubic(312);
  let rounded = 0;
  for (let n = 0; n < 100; n++) {
    const angle = ((25 + rnd() * 125) * Math.PI) / 180, turn = rnd() * 6, radius = 0.2 + rnd() * 1.5;
    const at = (d: number, a: number): [number, number] => [5 + d * Math.cos(turn + a), -3 + d * Math.sin(turn + a)];
    const pts = [[5, -3] as [number, number], at(30, 0), at(30, angle)];
    const s = kernel.extrude({ origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, [{ outer: pts.map((a, i) => ({ kind: 'line' as const, a, b: pts[(i + 1) % 3]!, source: `l${i}` })), holes: [] }], [0, 0, 10]).shape;
    const made: ShapeId[] = [s];
    try {
      const at0 = [...Array(9).keys()].map((edge) => ({ edge, c: kernel.edgeCorner(s, edge)! })).find(({ c }) => Math.hypot(c.at[0] - 5, c.at[1] + 3) < 1e-9)!;
      const dot = at0.c.into[0].reduce((x, v, i) => x + v * at0.c.into[1][i]!, 0);
      const corner = { ...at0.c, edge: at0.edge, angle: Math.acos(dot) };
      expect(corner.angle).toBeCloseTo(angle, 9);
      const r = kernel.fillet(s, [corner.edge], radius); made.push(r.shape);
      const after = kernel.mesh(r.shape, FINE);
      const section = filletSection(corner, radius);
      for (const p of section) expect(away(after, p), `${n}`).toBeLessThan(3e-3);
      const d = radius * filletSetback(corner.angle);
      expect(Math.hypot(...section[0]!.map((x, i) => x - along(corner.at, corner.into[0], d)[i]!))).toBeLessThan(1e-9);
      expect(Math.hypot(...section.at(-1)!.map((x, i) => x - along(corner.at, corner.into[1], d)[i]!))).toBeLessThan(1e-9);
      // the round begins there: a little nearer the edge the material is gone, a little farther it is not
      expect(away(after, along(corner.at, corner.into[0], d * 0.5))).toBeGreaterThan(1e-3);
      expect(away(after, along(corner.at, corner.into[0], d * 1.1))).toBeLessThan(1e-3);
      const deg = 10 + rnd() * 60, second = chamferSecond(corner.angle, radius, (deg * Math.PI) / 180);
      if (second !== null && second < 20) {
        const c = kernel.chamfer(s, [{ edge: corner.edge, face: corner.faces[0] }], 'angleDistance', radius, (deg * Math.PI) / 180); made.push(c.shape);
        const cut = kernel.mesh(c.shape, FINE);
        const [a, b] = [along(corner.at, corner.into[0], radius), along(corner.at, corner.into[1], second)];
        for (const k of [0, 0.3, 0.5, 1]) expect(away(cut, along(a, b.map((x, i) => x - a[i]!), k)), `chamfer ${n}`).toBeLessThan(1e-3);
        rounded++;
      }
    } finally { for (const id of made) kernel.release(id); }
  }
  expect(rounded).toBeGreaterThan(40);
}, 120_000);

it('an inside corner and the rim of a hole are drawn where the kernel rounds them', () => {
  const step = [sketch('s', front, rectangle('r', 0, 0, 40, 30)), extrude('e', 's', 'boss', { type: 'blind', depth: '12' }), sketch('h', face('e:cap:end'), circle('k', 20, 15, 6)), extrude('x', 'h', 'cut', { type: 'blind', depth: '5' })];
  const [rim, floor] = rebuilt(build(...step), (r) => ['{e:cap:end|x:side:h.k}', '{x:cap:end|x:side:h.k}'].map((name) => ({ name, corner: cornerOf(r, fillet('f', [edge(name)]))! })));
  for (const { name, corner } of [rim!, floor!]) {
    expect(corner.angle).toBeCloseTo(Math.PI / 2, 9);
    rebuilt(build(...step, fillet('f', [edge(name)], '1.5')), (_, after) => { for (const p of filletSection(corner, 1.5)) expect(away(after, p), name).toBeLessThan(5e-3); });
  }
});

it('a chamfer measures its first distance on the side the rebuild does, picked by an edge or by a face, turned round or not', () => {
  const e = '{e:cap:end|e:side:s.rl0}';
  for (const flip of [false, true]) for (const pick of [{ edges: [edge(e)] }, { edges: [], faces: [face('e:cap:end')] }, { edges: [], faces: [face('e:side:s.rl0'), face('e:cap:end')] }] as { edges: Ref[]; faces?: Ref[] }[]) {
    const ghost = rebuilt(build(...base()), (r) => {
      const c = cornerOf(r, chamfer(pick))!;
      expect(c).not.toBeNull();
      const [one, two] = flip ? [c.into[1], c.into[0]] : c.into;
      return [along(c.at, one, 3), along(c.at, two, 1)] as const;
    });
    rebuilt(build(...base(), chamfer({ ...pick, ...(flip ? { flip: true } : {}) })), (_, after) => {
      for (const k of [0, 0.5, 1]) expect(away(after, along(ghost[0], ghost[1].map((x, i) => x - ghost[0][i]!), k)), JSON.stringify([flip, pick])).toBeLessThan(1e-3);
    });
  }
});

it('takes the edges a feature has: lost names, seams, smooth edges and faces that do not meet have no handle', () => {
  const e = edge('{e:cap:end|e:side:s.rl0}'), cap = face('e:cap:end');
  const pick = (over: object) => rebuilt(build(...base()), (r) => cornerOf(r, { ...fillet('f', []), ...over } as Feature));
  expect(pick({})).toBeNull();
  expect(pick({ edges: [edge('gone')] })).toBeNull();
  expect(pick({ edges: [edge('gone'), e] })).not.toBeNull();
  expect(pick({ faces: [face('gone')] })).toBeNull();
  expect(pick({ faces: [cap] })).not.toBeNull();
  // of several picked faces the one whose name sorts first is measured on, in whatever order they were picked: the top here, so level and at its height
  for (const faces of [[cap, face('e:side:s.rl0')], [face('e:side:s.rl0'), cap]]) { const c = pick({ faces })!; expect(c.at[2]).toBeCloseTo(12, 9); expect(c.into[0][2]).toBeCloseTo(0, 9); }
  const between = pick({ kind: 'face', faces: [cap], faces2: [face('e:side:s.rl1')] })!;
  expect(between.at[0]).toBeCloseTo(40, 9); expect(between.at[2]).toBeCloseTo(12, 9);
  expect(pick({ kind: 'face', faces: [cap], faces2: [face('e:cap:start')] })).toBeNull();
  expect(pick({ kind: 'face', edges: [e], faces: [cap], faces2: [] })).toBeNull();
  expect(pick({ kind: 'full', edges: [e], faces: [cap] })).toBeNull();
  // an edge with radii of its own along it is passed over
  const variable = [{ edge: e.name, t: 0, radius: '1' }, { edge: e.name, t: 1, radius: '2' }];
  expect(pick({ edges: [e], variable })).toBeNull();
  expect(pick({ edges: [e, edge('{e:cap:end|e:side:s.rl1}')], variable })!.at[0]).toBeCloseTo(40, 9);
  expect(valueCorner(kernel, null, fillet('f', [e]) as FilletFeature)).toBeNull();
  // a cylinder's seam, and the edges a round leaves
  rebuilt(build(sketch('s', front, circle('k', 0, 0, 5)), extrude('e', 's', 'boss', { type: 'blind', depth: '8' })), (r) => {
    expect(names(r).edges.filter((_, i) => kernel.edgeCorner(r.body!.shape, i))).toHaveLength(2);
  });
  rebuilt(build(...base(), fillet('f', [edge('{e:side:s.rl0|e:side:s.rl1}')], '3')), (r) => {
    const smooth = r.body!.topology.edges.map((x, i) => [x.faces.map((k) => names(r).faces[k]!), i] as const).filter(([f]) => f.some((n) => n.startsWith('f:')) && !f.some((n) => n.includes('cap')));
    expect(smooth).toHaveLength(2);
    for (const [, i] of smooth) expect(kernel.edgeCorner(r.body!.shape, i)).toBeNull();
    const live = kernel.liveShapes;
    for (let i = 0; i < 50; i++) kernel.edgeCorner(r.body!.shape, i % r.body!.topology.edges.length);
    expect(kernel.liveShapes).toBe(live);
  });
});

it('the angle handle rests on the end of the turn, either way, and split', () => {
  const parts = [sketch('s', front, line('ax', 0, 0, 0, 20, true), rectangle('r', 5, 0, 10, 8))];
  for (const [reverse, both, deg] of [[false, false, 70], [true, false, 70], [false, true, 100], [false, false, 250]] as const) {
    const f = { ...revolve('v', 's', 'ax', 'boss', String(deg)), dir1: both ? { type: 'midPlane', angle: String(deg) } : { type: 'blind', angle: String(deg), ...(reverse ? { reverse: true } : {}) } } as Feature;
    rebuilt(build(...parts, f), (r, mesh) => {
      const s = r.sketches.get('s')!;
      const c = turnCircle([[5, 0], [15, 0], [15, 8], [5, 8]], s.solved.geometry.get('ax') as never, s.frame)!;
      const end = (both ? deg / 2 : reverse ? -deg : deg);
      expect(away(mesh, turned(c.point, c.origin, c.dir, end))).toBeLessThan(5e-3);
      expect(away(mesh, turned(c.point, c.origin, c.dir, end + 5 * Math.sign(end)))).toBeGreaterThan(0.5);
      if (both) expect(away(mesh, turned(c.point, c.origin, c.dir, -end))).toBeLessThan(5e-3);
    });
  }
  // a cut turns the same way as a boss: just inside its end the material is gone, and its end face is there
  const ring = [sketch('b', front, line('bx', 0, 0, 0, 20, true), rectangle('q', 1, -5, 30, 20)), revolve('w', 'b', 'bx', 'boss', '360')];
  for (const reverse of [false, true]) rebuilt(build(...ring, ...parts, { ...revolve('v', 's', 'ax', 'cut', '70'), dir1: { type: 'blind', angle: '70', ...(reverse ? { reverse: true } : {}) } } as Feature), (r, mesh) => {
    const s = r.sketches.get('s')!, c = turnCircle([[5, 0], [15, 0], [15, 8], [5, 8]], s.solved.geometry.get('ax') as never, s.frame)!, end = reverse ? -70 : 70;
    // the middle of the end face, and the same place on the side that is not cut
    const mid = (deg: number) => turned(along(along(s.frame.origin, s.frame.xDir, 10), s.frame.yDir, 4), c.origin, c.dir, deg);
    expect(away(mesh, mid(end))).toBeLessThan(5e-3);
    expect(away(mesh, mid(-end))).toBeGreaterThan(1);
  });
  expect(turnCircle([[0, 3], [0, 9]], { a: [0, 0], b: [0, 1] }, { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0] })).toBeNull();
  expect(turnCircle([[4, 3]], { a: [1, 1], b: [1, 1] }, { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0] })).toBeNull();
});

it('200 drags round a circle seen from anywhere go on from where they were, past a full turn', () => {
  const rnd = cubic(7);
  for (let n = 0; n < 200; n++) {
    const tilt = rnd() * 1.4, spin = rnd() * 6, size = 20 + rnd() * 300;
    const project = (d: number): [number, number] => { const a = (d * Math.PI) / 180, x = size * Math.cos(a), y = size * Math.sin(a) * Math.cos(tilt); return [x * Math.cos(spin) - y * Math.sin(spin), x * Math.sin(spin) + y * Math.cos(spin)]; };
    let at = rnd() * 720 - 360;
    for (let i = 0; i < 10; i++) { const to = at + (rnd() * 80 - 40); at = nearestAngle(project, project(to), at); expect(Math.abs(at - to), `${n}`).toBeLessThan(0.05); }
  }
  // seen exactly from the side it still answers, and stays in the window
  const side = (d: number): [number, number] => [100 * Math.cos((d * Math.PI) / 180), 0];
  expect(Math.abs(nearestAngle(side, side(60), 45) - 60)).toBeLessThan(0.05);
});

it('a drag ends on a number a person would type, and bad input is refused', () => {
  expect(draggedAlong(2, [10, 0], [8, 0])).toBe(3.3);
  expect(draggedAlong(2, [10, 5], [8, 0])).toBe(3.3);
  expect(draggedAlong(2, [-40, 0], [8, 0])).toBe(-3);
  expect(draggedAlong(2, [7, 0], [1234, 0])).toBe(2.0057);
  expect(draggedAlong(20, [3, 0], [0.05, 0])).toBe(80);
  expect([dragStep(0.125), dragStep(1), dragStep(20), dragStep(0.1)]).toEqual([0.1, 1, 10, 0.1]);
  expect(toStep(0.30000000000000004, 0.1)).toBe(0.3);
  for (const bad of [[NaN, 0], [Infinity, 0]] as [number, number][]) expect(() => draggedAlong(2, bad, [8, 0])).toThrow();
  expect(() => draggedAlong(2, [1, 1], [0, 0])).toThrow();
  expect(() => dragStep(0)).toThrow(); expect(() => dragStep(Infinity)).toThrow();
  expect(() => nearestAngle(() => [0, 0], [NaN, 0], 0)).toThrow();
  expect(chamferSecond(Math.PI / 2, 3, Math.PI / 4)).toBeCloseTo(3, 12);
  expect(chamferSecond(Math.PI / 2, 3, Math.PI / 2)).toBeNull(); expect(chamferSecond(2.5, 3, 1)).toBeNull(); expect(chamferSecond(1, 3, 0)).toBeNull();
});

it('60 random variable fillets: the round drawn at each control point lies on the round the kernel makes there', () => {
  const rnd = cubic(323);
  let slanted = 0;
  for (let n = 0; n < 60; n++) {
    const angle = ((40 + rnd() * 100) * Math.PI) / 180, turn = rnd() * 6;
    const at = (d: number, a: number): [number, number] => [5 + d * Math.cos(turn + a), -3 + d * Math.sin(turn + a)];
    const pts = [[5, -3] as [number, number], at(30, 0), at(30, angle)];
    // the prism leans along no axis, so that which end of the edge is counted from is not the end its own parameter starts at
    const down = rnd() < 0.5;
    const s = kernel.extrude({ origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, [{ outer: pts.map((a, i) => ({ kind: 'line' as const, a, b: pts[(i + 1) % 3]!, source: `l${i}` })), holes: [] }], [0, 0, down ? -10 : 10]).shape;
    const made: ShapeId[] = [s];
    try {
      const edge = [...Array(9).keys()].find((e) => { const c = kernel.edgeCorner(s, e)!; return Math.hypot(c.at[0] - 5, c.at[1] + 3) < 1e-9; })!;
      const law = [{ t: 0, r: 0.3 + rnd() * 1.5 }, { t: 0.2 + rnd() * 0.6, r: 0.3 + rnd() * 1.5 }, { t: 1, r: 0.3 + rnd() * 1.5 }];
      const corners = kernel.edgeCorners(s, edge, law.map((p) => p.t));
      const r = kernel.fillet(s, [edge], 1, new Map([[edge, law]])); made.push(r.shape);
      const after = kernel.mesh(r.shape, FINE);
      if (Math.abs(law[0]!.r - law[2]!.r) > 0.3) slanted++;
      corners.forEach((c, k) => {
        expect(c!.at[2]).toBeCloseTo((down ? -10 : 0) + 10 * law[k]!.t, 9);
        const corner = { at: c!.at, into: c!.into, angle: Math.acos(c!.into[0].reduce((x, v, i) => x + v * c!.into[1][i]!, 0)) };
        expect(corner.angle).toBeCloseTo(angle, 9);
        for (const p of filletSection(corner, law[k]!.r, 4)) expect(away(after, p), `${n} point ${k}`).toBeLessThan(6e-3);
        // of a smaller radius the middle would hang where the material is gone (a larger one lies on the end face of the prism)
        expect(away(after, filletSection(corner, law[k]!.r * 0.7, 2)[1]!)).toBeGreaterThan(0.15 * law[k]!.r * (1 / Math.sin(angle / 2) - 1));
      });
    } finally { for (const id of made) kernel.release(id); }
  }
  expect(slanted).toBeGreaterThan(20);
}, 120_000);

it('control points on a bent edge and round a hole are where the rebuild takes them', () => {
  const law = [{ t: 0, radius: '1' }, { t: 0.3, radius: '2.5' }, { t: 1, radius: '1' }];
  const step = [...base(), sketch('h', face('e:cap:end'), circle('k', 20, 15, 6)), extrude('x', 'h', 'cut', { type: 'blind', depth: '5' })];
  const rim = '{e:cap:end|x:side:h.k}';
  const f = fillet('f', [edge(rim)], '2', law.map((p) => ({ edge: rim, ...p })));
  const corners = rebuilt(build(...step), (r) => variableCorners(kernel, r.body, f as FilletFeature));
  // a full circle: both ends are one place, and 0.3 is a place of its own
  expect(Math.hypot(...along(corners[0]!.at, corners[2]!.at, -1))).toBeLessThan(1e-6);
  expect(Math.hypot(...along(corners[0]!.at, corners[1]!.at, -1))).toBeCloseTo(12 * Math.sin(0.3 * Math.PI), 6);
  rebuilt(build(...step, f), (_, after) => corners.forEach((c, i) => { for (const p of filletSection(c!, Number(law[i]!.radius))) expect(away(after, p), `rim ${i}`).toBeLessThan(0.02); }));
  // a half round: its two ends are at the same x, so the lower one is counted from, whichever way the arc runs
  const half = { entities: [{ id: 'c', type: 'point', x: 0, y: 0 }, { id: 'p', type: 'point', x: 0, y: -8 }, { id: 'q', type: 'point', x: 0, y: 8 }, { id: 'a', type: 'arc', center: 'c', start: 'p', end: 'q' }, { id: 'l', type: 'line', p1: 'q', p2: 'p' }], constraints: [] } as unknown as Parameters<typeof sketch>[2];
  const arc = '{e:cap:end|e:side:s.a}', g = fillet('f', [edge(arc)], '2', [{ edge: arc, t: 0, radius: '1' }, { edge: arc, t: 0.25, radius: '3' }, { edge: arc, t: 1, radius: '2' }]);
  const parts = [sketch('s', front, half), extrude('e', 's', 'boss', { type: 'blind', depth: '12' })];
  const on = rebuilt(build(...parts), (r) => variableCorners(kernel, r.body, g as FilletFeature));
  expect(on[0]!.at[1]).toBeCloseTo(-8, 6); expect(on[2]!.at[1]).toBeCloseTo(8, 6);
  expect(on[1]!.at[0]).toBeCloseTo(8 * Math.SQRT1_2, 6); expect(on[1]!.at[1]).toBeCloseTo(-8 * Math.SQRT1_2, 6);
  rebuilt(build(...parts, g), (_, after) => [1, 3, 2].forEach((r, i) => { for (const p of filletSection(on[i]!, r)) expect(away(after, p), `arc ${i}`).toBeLessThan(0.02); }));
});

it('gives each control point its own place in the order they are kept, and none to what is lost, elsewhere or flat', () => {
  const a = '{e:cap:end|e:side:s.rl0}', b = '{e:cap:end|e:side:s.rl1}';
  const variable = [{ edge: b, t: 1, radius: '1' }, { edge: a, t: 0.25, radius: '2' }, { edge: 'gone', t: 0, radius: '1' }, { edge: a, t: 0, radius: '3' }, { edge: a, t: 2, radius: '1' }, { edge: a, t: NaN, radius: '1' }];
  const of = (over: object = {}) => rebuilt(build(...base()), (r) => variableCorners(kernel, r.body, { ...fillet('f', [edge(a), edge('gone'), edge(b)], '2', variable), ...over } as FilletFeature));
  const got = of();
  expect(got.map((c) => c?.at.map((x) => Math.round(x * 1e6) / 1e6) ?? null)).toEqual([[40, 30, 12], [10, 0, 12], null, [0, 0, 12], null, null]);
  // all of them on the top, the face whose name sorts first
  for (const c of got) if (c) expect(c.into[0][2]).toBeCloseTo(0, 9);
  expect(of({ edges: [edge(b)] }).map((c) => c !== null)).toEqual([true, false, false, false, false, false]);
  expect(of({ kind: 'face' }).every((c) => c === null)).toBe(true);
  expect(of({ variable: undefined })).toEqual([]);
  expect(variableCorners(kernel, null, fillet('f', [edge(a)], '2', variable) as FilletFeature)).toEqual(variable.map(() => null));
  // two equal round bars that cross: along the edge between them the faces go from square to flat, and where they are flat there is nothing to pull on
  const bar = (id: string, plane: string) => [sketch(`s${id}`, { kind: 'datum', name: plane }, circle(`k${id}`, 0, 0, 5)), extrude(`e${id}`, `s${id}`, 'boss', { type: 'midPlane', depth: '40' } as never)];
  rebuilt(build(...bar('1', 'plane:front'), ...bar('2', 'plane:right')), (r) => {
    const names = r.body!.names.edges.filter((_, i) => r.body!.topology.edges[i]!.curve !== 'line' && r.body!.topology.edges[i]!.curve !== 'circle');
    expect(names.length).toBeGreaterThan(0);
    const spots = names.flatMap((name) => variableCorners(kernel, r.body, fillet('f', [edge(name)], '1', [0, 0.25, 0.5, 0.75, 1].map((t) => ({ edge: name, t, radius: '1' }))) as FilletFeature));
    const live = spots.filter((c) => c !== null);
    expect(live.length).toBeGreaterThan(0); expect(live.length).toBeLessThan(spots.length);
    for (const c of live) expect(filletSetback(c.angle)).toBeGreaterThan(0.008);
  });
});

it('200 drags of a chamfer angle end where the pointer is, with the distance kept', () => {
  const rnd = cubic(45);
  for (let n = 0; n < 200; n++) {
    const corner = ((30 + rnd() * 120) * Math.PI) / 180, distance = 0.5 + rnd() * 8, most = Math.min(85, 175 - (corner * 180) / Math.PI);
    const from = 3 + rnd() * (most - 3), to = 3 + rnd() * (most - 3), rad = Math.PI / 180;
    const [a, b] = [chamferSecond(corner, distance, from * rad)!, chamferSecond(corner, distance, to * rad)!];
    expect(chamferAngle(corner, distance, a) / rad).toBeCloseTo(from, 9);
    const turn = rnd() * 6, scale = 2 + rnd() * 30, axis: [number, number] = [scale * Math.cos(turn), scale * Math.sin(turn)], side = rnd() * 60 - 30;
    const got = draggedChamferAngle(corner, distance, a, [(b - a) * axis[0] - side * Math.sin(turn), (b - a) * axis[1] + side * Math.cos(turn)], axis);
    // no farther from the pointer than a pixel, on the face it runs along
    expect(Math.abs(chamferSecond(corner, distance, got * rad)! - b) * scale, `${n}`).toBeLessThan(0.75);
    expect(got).toBe(Number(got.toFixed(6)));
  }
  // to the edge and past it there is no angle; past the square of an acute corner there is one, too large to be made
  expect(draggedChamferAngle(Math.PI / 2, 3, 3, [-30, 0], [10, 0])).toBe(0);
  expect(draggedChamferAngle(Math.PI / 2, 3, 3, [-60, 0], [10, 0])).toBe(-45);
  expect(draggedChamferAngle(Math.PI / 3, 3, 3, [60, 0], [10, 0])).toBeGreaterThan(90);
  for (const bad of [[NaN, 0], [Infinity, 0]] as [number, number][]) expect(() => draggedChamferAngle(1, 3, 3, bad, [8, 0])).toThrow();
  expect(() => draggedChamferAngle(1, 3, 3, [1, 1], [0, 0])).toThrow(); expect(() => draggedChamferAngle(NaN, 3, 3, [1, 1], [8, 0])).toThrow();
});
