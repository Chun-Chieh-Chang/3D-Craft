/**
 * Random motion studies with patterns and mirrors (ADR 0301 §12, AGENTS §3.4), against distances worked out here without the product's code: every
 * part is a union of boxes, so a distance is one between boxes (their corners, faces and edges); where a copy is, is a matrix written out from the
 * pattern's definition; and the driven component's place is known at any driver value, not only at the frames.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { ASSEMBLY_AXES, leavesOf, patternLeavesOf, type AssemblyDoc, type ComponentPattern, type MirrorPlane, type PartDoc, type PatternAxis, type PatternLine, type Pose, type SourceTree, type Vec3 } from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { CONTACT_DISTANCE, motionComponentsOf, sweepMotion, type MateGeometry, type MateSpec, type MotionDrive, type SolverBody } from '@3db/assembly';
import { motionClearance, Regenerator } from '@3db/regen';
import { build, extrude, front, rectangle, sketch } from '../phase1/builders';

// ---- matrices (row-major 3×4), by hand
type M = number[];
const apply = (m: M, p: readonly number[], w = 1): Vec3 => [0, 1, 2].map((r) => m[4 * r]! * p[0]! + m[4 * r + 1]! * p[1]! + m[4 * r + 2]! * p[2]! + w * m[4 * r + 3]!) as Vec3;
const mul = (a: M, b: M): M => {
  const out: M = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 4; c++) out.push(a[4 * r]! * b[c]! + a[4 * r + 1]! * b[4 + c]! + a[4 * r + 2]! * b[8 + c]! + (c === 3 ? a[4 * r + 3]! : 0));
  return out;
};
const shift = (v: readonly number[]): M => [1, 0, 0, v[0]!, 0, 1, 0, v[1]!, 0, 0, 1, v[2]!];
/** A turn by `t` about the line through `o` along the unit `d` (Rodrigues). */
const turnAbout = (o: readonly number[], d: readonly number[], t: number): M => {
  const [c, s] = [Math.cos(t), Math.sin(t)];
  const [x, y, z] = d as Vec3;
  const k = 1 - c;
  const r: M = [c + x * x * k, x * y * k - z * s, x * z * k + y * s, 0, y * x * k + z * s, c + y * y * k, y * z * k - x * s, 0, z * x * k - y * s, z * y * k + x * s, c + z * z * k, 0];
  const q = apply(r, o);
  return mul(shift([o[0]! - q[0], o[1]! - q[1], o[2]! - q[2]]), r);
};
/** The inverse of a rigid matrix, applied to a point (w 1) or a direction (w 0). */
const back = (m: M, p: readonly number[], w = 1): Vec3 => {
  const q = [0, 1, 2].map((r) => p[r]! - w * m[4 * r + 3]!);
  return [0, 1, 2].map((c) => m[c]! * q[0]! + m[4 + c]! * q[1]! + m[8 + c]! * q[2]!) as Vec3;
};
const matrixOf = (p: Pose): M => {
  const [x, y, z, w] = p.rotation;
  const [px, py, pz] = p.position;
  return [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w), px, 2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w), py, 2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y), pz];
};
/** The quaternion of a turn about z by `t` after the rotation `q`. */
const zTurned = (q: Pose['rotation'], t: number): Pose['rotation'] => {
  const [s, c] = [Math.sin(t / 2), Math.cos(t / 2)];
  const [x, y, z, w] = q;
  return [c * x - s * y, c * y + s * x, c * z + s * w, c * w - s * z];
};

// ---- distances between boxes, by hand
interface Box {
  lo: Vec3;
  hi: Vec3;
}
interface Solid {
  corners: Vec3[];
  centre: Vec3;
  radius: number;
  axes: Vec3[];
  half: Vec3;
}
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const minus = (a: readonly number[], b: readonly number[]): Vec3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const cross = (a: readonly number[], b: readonly number[]): Vec3 => [a[1]! * b[2]! - a[2]! * b[1]!, a[2]! * b[0]! - a[0]! * b[2]!, a[0]! * b[1]! - a[1]! * b[0]!];
/** A box moved by a matrix (rigid, or a reflection). */
const solid = (m: M, b: Box): Solid => {
  const mid = [0, 1, 2].map((k) => (b.lo[k]! + b.hi[k]!) / 2);
  const half = [0, 1, 2].map((k) => (b.hi[k]! - b.lo[k]!) / 2) as Vec3;
  const corners = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => apply(m, [i & 1 ? b.hi[0] : b.lo[0], i & 2 ? b.hi[1] : b.lo[1], i & 4 ? b.hi[2] : b.lo[2]]));
  return { corners, centre: apply(m, mid), radius: Math.hypot(...half), axes: [0, 1, 2].map((c) => [m[c]!, m[4 + c]!, m[8 + c]!] as Vec3), half };
};
/** Whether no plane separates the two (the fifteen axes of two boxes). */
const overlap = (a: Solid, b: Solid): boolean => {
  const d = minus(b.centre, a.centre);
  for (const n of [...a.axes, ...b.axes, ...a.axes.flatMap((u) => b.axes.map((v) => cross(u, v)))]) {
    const l = Math.hypot(...n);
    if (l < 1e-9) continue;
    const reach = (s: Solid) => s.axes.reduce((r, u, k) => r + s.half[k]! * Math.abs(dot(u, n)), 0);
    if (Math.abs(dot(d, n)) - reach(a) - reach(b) > 0) return false;
  }
  return true;
};
const toBox = (p: Vec3, b: Solid): number => {
  const d = minus(p, b.centre);
  return Math.hypot(...b.axes.map((u, k) => Math.max(0, Math.abs(dot(d, u)) - b.half[k]!)));
};
const EDGES: [number, number][] = [];
for (let i = 0; i < 8; i++) for (const k of [1, 2, 4]) if (!(i & k)) EDGES.push([i, i | k]);
/** Two segments: where both ends are free inside, the lines' distance; every other case is an end against a segment, which the corners cover. */
const between = (p: Vec3, q: Vec3, r: Vec3, s: Vec3): number => {
  const [u, v, w] = [minus(q, p), minus(s, r), minus(p, r)];
  const [a, b, c, d, e] = [dot(u, u), dot(u, v), dot(v, v), dot(u, w), dot(v, w)];
  const det = a * c - b * b;
  if (det < 1e-12 * a * c) return Infinity;
  const [x, y] = [(b * e - c * d) / det, (a * e - b * d) / det];
  if (x < 0 || x > 1 || y < 0 || y > 1) return Infinity;
  return Math.hypot(...([0, 1, 2].map((k) => w[k]! + x * u[k]! - y * v[k]!) as Vec3));
};
const boxDistance = (a: Solid, b: Solid): number => {
  if (overlap(a, b)) return 0;
  let best = Infinity;
  for (const p of a.corners) best = Math.min(best, toBox(p, b));
  for (const p of b.corners) best = Math.min(best, toBox(p, a));
  for (const [i, j] of EDGES) for (const [k, l] of EDGES) best = Math.min(best, between(a.corners[i]!, a.corners[j]!, b.corners[k]!, b.corners[l]!));
  return best;
};
/** The distance of two unions of boxes; no more is worked out than needed to know it is over `limit`. */
const apart = (a: Solid[], b: Solid[], limit = Infinity): number => {
  let best = Infinity;
  for (const p of a) for (const q of b) if (Math.hypot(...minus(p.centre, q.centre)) - p.radius - q.radius < Math.min(best, limit)) best = Math.min(best, boxDistance(p, q));
  return best;
};

// ---- the parts: two boxes of different heights in an L, so that none is its own mirror image
const BOXES: Record<string, Box[]> = {
  ell1: [{ lo: [0, 0, 0], hi: [12, 4, 5] }, { lo: [0, -6, 0], hi: [3, 0, 2] }],
  ell2: [{ lo: [-1, 0, 0], hi: [5, 9, 3] }, { lo: [5, 0, 0], hi: [14, 2, 7] }],
  ell3: [{ lo: [2, -3, 0], hi: [6, 8, 9] }, { lo: [-7, 5, 0], hi: [2, 8, 4] }],
  block: [{ lo: [-3, -2, 0], hi: [3, 2, 4] }],
};
const partOf = (boxes: Box[]): PartDoc =>
  build(...boxes.flatMap((b, i) => [sketch(`s${i}`, front, rectangle(`r${i}`, b.lo[0], b.lo[1], b.hi[0] - b.lo[0], b.hi[1] - b.lo[1])), extrude(`e${i}`, `s${i}`, 'boss', { type: 'blind', depth: String(b.hi[2]) })]));

let kernel: Kernel;
const shapes: Record<string, ShapeId> = {};
const kept: Regenerator[] = [];
beforeAll(async () => {
  kernel = await Kernel.load();
  const solver = await PlaneGcsSolver.create();
  for (const [key, boxes] of Object.entries(BOXES)) {
    const regen = new Regenerator(kernel, solver);
    kept.push(regen);
    const r = regen.rebuild(partOf(boxes));
    if (!r.body || r.features.some((f) => f.status !== 'ok')) throw new Error(`${key} is not built`);
    shapes[key] = r.body.shape;
    // the boxes are the part: its volume is theirs (they only share a face)
    const volume = boxes.reduce((v, b) => v + (b.hi[0] - b.lo[0]) * (b.hi[1] - b.lo[1]) * (b.hi[2] - b.lo[2]), 0);
    expect(Math.abs(kernel.massProps(r.body.shape).volume - volume)).toBeLessThan(1e-6);
  }
});

/** mulberry32: the same sequence every run. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS = ['linear', 'grid', 'circular', 'circular about a line of the assembly', 'fixed seed, moving direction', 'mirror', 'about its own seed'] as const;
const AXIS_DIR: Record<'x' | 'y' | 'z', Vec3> = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
const PLANE_NORMAL: Record<string, Vec3> = { 'plane:front': [0, 0, 1], 'plane:top': [0, 1, 0], 'plane:right': [1, 0, 0] };
/** A plain number as the pattern's expression has it. */
const said = (v: number) => v.toFixed(3);

function study(seed: number) {
  const r = random(seed);
  const within = (a: number, b: number) => a + (b - a) * r();
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)]!;
  const unit = (): Vec3 => {
    const v = [r() - 0.5, r() - 0.5, r() - 0.5] as Vec3;
    const l = Math.hypot(...v);
    return v.map((x) => x / l) as Vec3;
  };
  const pose = (span: number): Pose => {
    const q = [r() - 0.5, r() - 0.5, r() - 0.5, r() - 0.5];
    const l = Math.hypot(...q);
    return { position: [within(-span, span), within(-span, span), within(-span, span)], rotation: q.map((v) => v / l) as Pose['rotation'] };
  };
  const kind = KINDS[seed % KINDS.length]!;
  const turning = r() < 0.5;
  const rest = pose(25);
  const from = turning ? within(-Math.PI, Math.PI) : within(1, 10);
  const to = turning ? from + pick([-1, 1]) * within(0.5, 5) : from + within(5, 50);
  /** Where the driven component is at a driver value. */
  const moverPose = (v: number): Pose => {
    if (!turning) return { position: [rest.position[0], rest.position[1], rest.position[2] + v], rotation: rest.rotation };
    return { position: apply(turnAbout([0, 0, 0], [0, 0, 1], v), rest.position), rotation: zTurned(rest.rotation, v) };
  };
  const P = matrixOf(rest);
  const post = pose(30);
  const seedId = kind === 'fixed seed, moving direction' ? 'post' : 'mover';

  // ---- the pattern, and where it puts its copies, each written from its definition
  const own: PatternLine = { origin: [within(-9, 9), within(-9, 9), within(-9, 9)], dir: unit() }; // in the mover's coordinates
  const line: PatternLine = { origin: [within(-20, 20), within(-20, 20), within(-20, 20)], dir: unit() }; // the assembly's own
  const onMover: PatternAxis = { kind: 'ref', ref: { component: 'mover', ref: { kind: 'face', name: 'own' } } };
  const onAssembly: PatternAxis = { kind: 'ref', ref: { component: null, ref: { kind: 'face', name: 'line' } } };
  const axis = pick(['x', 'y', 'z'] as const);
  const count = 2 + Math.floor(r() * 3);
  const flip = r() < 0.5;
  const [d1, d2, ang] = [said(within(8, 30)), said(within(8, 30)), said(within(20, 90))];
  const plane = pick(['plane:front', 'plane:top', 'plane:right'] as MirrorPlane[]);
  const base = { id: 'p', name: 'p', seed: seedId } as const;
  const sign = flip ? -1 : 1;
  const flipped = flip ? { flip1: true } : {};
  const lineAt = (v: number): PatternLine => {
    const m = matrixOf(moverPose(v));
    return { origin: apply(m, own.origin), dir: apply(m, own.dir, 0) };
  };
  const along = (d: Vec3, s: number) => shift(d.map((x) => x * s));
  let pattern: ComponentPattern;
  let copies: { id: string; at: (v: number) => M }[];
  const rest1 = Array.from({ length: count - 1 }, (_, i) => i + 1);
  if (kind === 'linear') {
    pattern = { ...base, kind: 'linear', axis1: { kind: 'axis', axis }, count1: count, spacing1: d1, ...flipped };
    copies = rest1.map((i) => ({ id: `#${i + 1}`, at: () => along(AXIS_DIR[axis], sign * i * +d1) }));
  } else if (kind === 'grid') {
    pattern = { ...base, kind: 'linear', axis1: { kind: 'axis', axis }, count1: 2, spacing1: d1, axis2: onMover, count2: 2, spacing2: d2, ...flipped };
    copies = [[1, 0], [0, 1], [1, 1]].map(([i, j]) => ({ id: `#${i! + 1}x${j! + 1}`, at: (v) => mul(along(AXIS_DIR[axis], sign * i! * +d1), along(lineAt(v).dir, j! * +d2)) }));
  } else if (kind === 'mirror') {
    pattern = { ...base, kind: 'mirror', plane };
    const n = PLANE_NORMAL[plane]!;
    copies = [{ id: '', at: () => [1 - 2 * n[0], 0, 0, 0, 0, 1 - 2 * n[1], 0, 0, 0, 0, 1 - 2 * n[2], 0] }];
  } else if (kind === 'fixed seed, moving direction') {
    pattern = { ...base, kind: 'linear', axis1: onMover, count1: count, spacing1: d1, ...flipped };
    copies = rest1.map((i) => ({ id: `#${i + 1}`, at: (v) => along(lineAt(v).dir, sign * i * +d1) }));
  } else {
    const a: PatternAxis = kind === 'circular' ? { kind: 'axis', axis } : kind === 'about its own seed' ? onMover : onAssembly;
    pattern = { ...base, kind: 'circular', axis1: a, count1: count, spacing1: ang, ...flipped };
    const lineOf = (v: number): PatternLine => (kind === 'circular' ? { origin: [0, 0, 0], dir: AXIS_DIR[axis] } : kind === 'about its own seed' ? lineAt(v) : line);
    copies = rest1.map((i) => ({ id: `#${i + 1}`, at: (v) => turnAbout(lineOf(v).origin, lineOf(v).dir, (sign * i * +ang * Math.PI) / 180) }));
  }

  // ---- the units, and where each is at a driver value
  const parts: Record<string, string> = { mover: pick(['ell1', 'ell2', 'ell3']), block: 'block', ...(seedId === 'post' ? { post: pick(['ell1', 'ell2', 'ell3']) } : {}) };
  const seedAt = (v: number) => (seedId === 'post' ? matrixOf(post) : matrixOf(moverPose(v)));
  const places = new Map<string, { part: string; at: (v: number) => M }>([['mover', { part: parts.mover!, at: (v) => matrixOf(moverPose(v)) }]]);
  if (seedId === 'post') places.set('post', { part: parts.post!, at: () => matrixOf(post) });
  for (const c of copies) places.set(`${seedId}@p${c.id}`, { part: parts[seedId]!, at: (v) => mul(c.at(v), seedAt(v)) });
  // the block near where some unit comes by, so that it is often met
  const met = pick([...places.values()]);
  const near = apply(met.at(within(from, to)), [3, 2, 2]);
  const [away, dist] = [unit(), within(4, 28)];
  const block: Pose = { ...pose(0), position: near.map((x, k) => x + away[k]! * dist) as Vec3 };
  places.set('block', { part: 'block', at: () => matrixOf(block) });
  const names = [...places.keys()];
  /** Pairs no mate could ever move against each other: the fixed ones, and a component with its copies about its own axis. */
  const rigid = (a: string, b: string) => (['block', 'post'].includes(a) && ['block', 'post'].includes(b)) || (kind === 'about its own seed' && a.startsWith('mover') && b.startsWith('mover'));
  const pairs: [string, string][] = names.flatMap((a, i) => names.slice(i + 1).map((b): [string, string] => [a, b])).filter(([a, b]) => !rigid(a, b));
  const solidsAt = (v: number) => new Map([...places].map(([id, u]) => [id, BOXES[u.part]!.map((b) => solid(u.at(v), b))]));

  // ---- the study, as the product has it
  const doc = {
    components: Object.keys(parts).map((id) => ({ id, file: id, instance: 1, fixed: id !== 'mover', placement: id === 'mover' ? moverPose(from) : id === 'post' ? post : block })),
    patterns: [pattern],
    mates: [],
    files: [],
  } as unknown as AssemblyDoc;
  const trees: Record<string, SourceTree> = Object.fromEntries(Object.entries(parts).map(([id, key]) => [id, { kind: 'part', key }]));
  const poseOf = (id: string) => doc.components.find((c) => c.id === id)?.placement ?? null;
  const lineOf = (a: PatternAxis): PatternLine | null => (a.kind === 'axis' ? ASSEMBLY_AXES[a.axis] : a.ref.component === null ? line : lineAt(from));
  const leaves = leavesOf(doc, trees, poseOf);
  const { components, unchecked } = motionComponentsOf([...leaves, ...patternLeavesOf(doc, leaves, lineOf).leaves], poseOf, (k) => k.replace(/:mx$/, ''), false, { patterns: [pattern], lineOf });
  expect(unchecked).toEqual([]);
  expect(components.map((c) => c.id).sort()).toEqual([...names].sort());
  // the mates hold the mover to the z axis; their elements in its coordinates are the assembly's seen from where it rests
  const bodies: SolverBody[] = doc.components.map((c) => ({ id: c.id, fixed: c.fixed, pose: c.placement, pivot: [3, 2, 2], size: 12 }));
  const inMover = (o: Vec3, d: Vec3) => ({ o: back(P, o), d: back(P, d, 0) });
  const [z, down, x] = [inMover([0, 0, 0], [0, 0, 1]), inMover([0, 0, 0], [0, 0, -1]), inMover([0, 0, 0], [1, 0, 0])];
  const X: MateGeometry = { kind: 'line', origin: [0, 0, 0], dir: [1, 0, 0] };
  const Z: MateGeometry = { kind: 'line', origin: [0, 0, 0], dir: [0, 0, 1] };
  const mark: MateGeometry = { kind: 'line', origin: x.o, dir: x.d };
  const specs: MateSpec[] = [
    { id: 'axis', type: 'concentric', a: { body: null, geom: Z }, b: { body: 'mover', geom: { kind: 'cylinder', origin: z.o, axis: z.d, radius: 5, convex: true } } },
    { id: 'height', type: 'distance', a: { body: null, geom: { kind: 'plane', origin: [0, 0, turning ? -7 : 0], normal: [0, 0, 1] } }, b: { body: 'mover', geom: { kind: 'plane', origin: down.o, normal: down.d } }, value: turning ? 7 : from, align: 'antiAligned' },
    ...(turning ? [] : [{ id: 'square', type: 'parallel' as const, a: { body: null, geom: X }, b: { body: 'mover', geom: mark } }]),
  ];
  const drive: MotionDrive = turning ? { turn: { axis: { body: null, geom: Z }, a: { body: null, geom: X }, b: { body: 'mover', geom: mark } }, from, to } : { mate: 'height', from, to };
  return { kind, turning, from, to, pairs, places, solidsAt, moverPose, components, bodies, specs, drive };
}

/** The solver's residual (1e-10 × the bodies' mean size) taken out to the furthest copy, and the distance's own error: well inside a µm. */
const TOL = 1e-6;
/** How finely the least clearance is told (`motionClearance.ts`). */
const RESOLUTION = 1e-6;

describe('random patterns, mirrors and drivers, against distances worked out from the boxes (ADR 0301 §12)', () => {
  const tally = { studies: 0, contact: 0, done: 0, start: 0, copyContact: 0, mirrorContact: 0, copyLeast: 0 };
  const contactsOf = new Map<string, number>();
  const [BLOCKS, EACH] = [7, 15];
  it.each(Array.from({ length: BLOCKS }, (_, i) => i * EACH))(`${EACH} studies from seed %i: no contact missed or made up, the right two named, the least clearance right`, (start) => {
    const live = kernel.liveShapes;
    expect(live).toBeGreaterThan(0);
    for (let seed = start; seed < start + EACH; seed++) {
      tally.studies++;
      const s = study(seed);
      const say = (what: string) => `seed ${seed} (${s.kind}, ${s.turning ? 'turn' : 'slide'}): ${what}`;
      const clearance = motionClearance(kernel, s.components, (k) => shapes[k] ?? null, new Set(['block', 'post']));
      let swept: ReturnType<typeof sweepMotion>;
      try {
        swept = sweepMotion(s.bodies, s.specs, s.drive, { clearance, steps: 30 });
      } finally {
        clearance.dispose();
      }
      expect(kernel.liveShapes, say('shapes left')).toBe(live);
      const { stop, frames } = swept;
      const report = swept.clearance!;
      expect(['done', 'contact'], say(stop.reason)).toContain(stop.reason);
      // the frames are where the formula has the driven component
      for (const f of frames) for (const [k, v] of matrixOf(f.poses.get('mover')!).entries()) expect(Math.abs(v - matrixOf(s.moverPose(f.value))[k]!), say(`frame ${f.value}`)).toBeLessThan(1e-7);

      const key = (a: string, b: string) => [a, b].sort().join(' | ');
      const first = s.solidsAt(s.from);
      const touchingAtStart = s.pairs.filter(([a, b]) => apart(first.get(a)!, first.get(b)!, 1) <= CONTACT_DISTANCE).map(([a, b]) => key(a, b));
      expect(report.startContacts.map((c) => key(c.a, c.b)).sort(), say('start contacts')).toEqual(touchingAtStart.sort());
      if (touchingAtStart.length > 0) tally.start++;
      const pairs = s.pairs.filter(([a, b]) => !touchingAtStart.includes(key(a, b)));
      /** The least distance at a driver value, or 1 when it is over 1 mm. */
      const leastAt = (v: number) => {
        const at = s.solidsAt(v);
        let best = 1;
        for (const [a, b] of pairs) best = Math.min(best, apart(at.get(a)!, at.get(b)!, best));
        return best;
      };
      const pairAt = (v: number, a: string, b: string) => {
        const at = s.solidsAt(v);
        return apart(at.get(a)!, at.get(b)!);
      };

      // nothing touches before the end, looked at closer than the frames are
      const end = stop.reason === 'contact' ? frames.at(-1)!.value : s.to;
      for (let i = 0; i <= 120; i++) {
        const v = s.from + ((end - s.from) * i) / 120;
        expect(leastAt(v), say(`driver ${v}`)).toBeGreaterThan(CONTACT_DISTANCE - TOL);
      }
      if (stop.reason === 'contact') {
        tally.contact++;
        contactsOf.set(s.kind, (contactsOf.get(s.kind) ?? 0) + 1);
        if (stop.a.includes('@') || stop.b.includes('@')) tally.copyContact++;
        if (s.kind === 'mirror' && (stop.a.includes('@') || stop.b.includes('@'))) tally.mirrorContact++;
        expect(pairAt(stop.value, stop.a, stop.b), say(`${stop.a} and ${stop.b} at ${stop.value}`)).toBeLessThanOrEqual(CONTACT_DISTANCE + TOL);
        expect(Math.abs(stop.value - end), say('the last frame')).toBeLessThanOrEqual((s.turning ? (1e-3 * Math.PI) / 180 : 1e-3) + 1e-9);
      } else tally.done++;

      // the least clearance: of the pairs one of which moves, over the frames (in a contact search the values tried may come a little nearer)
      const moves = new Set([...s.places].filter(([, u]) => [0.3, 0.6, 1].some((t) => u.at(s.from + (s.to - s.from) * t).some((v, k) => Math.abs(v - u.at(s.from)[k]!) > 1e-9))).map(([id]) => id));
      let truth = Infinity;
      for (const f of frames) {
        const at = s.solidsAt(f.value);
        for (const [a, b] of pairs) if (moves.has(a) || moves.has(b)) truth = Math.min(truth, apart(at.get(a)!, at.get(b)!, truth));
      }
      const least = report.least!;
      expect(least.distance, say('the least, too large')).toBeLessThanOrEqual(truth + TOL + RESOLUTION);
      expect(Math.abs(pairAt(least.value, least.a, least.b) - least.distance), say(`${least.a} and ${least.b} at ${least.value}`)).toBeLessThanOrEqual(TOL);
      if (stop.reason === 'done') expect(least.distance, say('the least, too small')).toBeGreaterThanOrEqual(truth - TOL);
      expect(moves.has(least.a) || moves.has(least.b), say('the least is of two that never move')).toBe(true);
      if (least.a.includes('@') || least.b.includes('@')) tally.copyLeast++;
    }
  }, 120_000);

  it('the random studies came to what they are for: contacts of copies in every kind of pattern, and motions that end', () => {
    console.log(JSON.stringify({ ...tally, contacts: Object.fromEntries(contactsOf) }));
    expect(tally.studies).toBe(BLOCKS * EACH);
    expect([...contactsOf.keys()].sort()).toEqual([...KINDS].sort());
    expect(tally.contact).toBeGreaterThanOrEqual(20);
    expect(tally.done).toBeGreaterThanOrEqual(40);
    expect(tally.start).toBeGreaterThanOrEqual(5);
    expect(tally.copyContact).toBeGreaterThanOrEqual(10);
    expect(tally.mirrorContact).toBeGreaterThanOrEqual(1);
    expect(tally.copyLeast).toBeGreaterThanOrEqual(40);
  });
});
