/**
 * Copies of patterns and mirrors in a motion study (ADR 0301 §12): where `motionCopyPoses` puts a copy when the components are elsewhere than where
 * its units were made must be where the assembly itself would put it (`patternLeavesOf`, which draws them), for every kind of pattern and axis.
 */
import { describe, expect, it } from 'vitest';
import {
  ASSEMBLY_AXES,
  axisAngle,
  composePose,
  IDENTITY_ROTATION,
  leavesOf,
  patternLeavesOf,
  placementRows,
  toPartPoint,
  transformPoint,
  type AssemblyDoc,
  type ComponentPattern,
  type PatternAxis,
  type PatternLine,
  type Pose,
  type SourceTree,
  type Vec3,
} from '@3db/model';
import { motionComponentsOf, motionCopyPoses, moverOf, rigidTogether, ringDrift, rowDrift, type MotionComponent } from '../src';

/** mulberry32: the same sequence every run. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}
const poseFrom = (r: () => number): Pose => {
  const q = [r() - 0.5, r() - 0.5, r() - 0.5, r() - 0.5];
  const n = Math.hypot(...q);
  return { position: [200 * (r() - 0.5), 200 * (r() - 0.5), 200 * (r() - 0.5)], rotation: q.map((v) => v / n) as Pose['rotation'] };
};
const component = (id: string, file: string) => ({ id, file, instance: 1, fixed: false, placement: { position: [0, 0, 0] as Vec3, rotation: [...IDENTITY_ROTATION] as Pose['rotation'] } });
const emptyDoc = (components: ReturnType<typeof component>[], patterns: ComponentPattern[] = []) => ({ components, patterns, mates: [], files: [] }) as unknown as AssemblyDoc;

/** The seed is a sub-assembly of two parts; `arm` is a part whose own line gives a pattern its direction. */
const INNER = emptyDoc([component('pa', 'f1'), component('pb', 'f2')]);
INNER.components[1]!.placement = { position: [7, -3, 11], rotation: [0.5, 0.5, 0.5, 0.5] };
const TREES: Record<string, SourceTree> = {
  seed: { kind: 'assembly', doc: INNER, children: { pa: { kind: 'part', key: 'A' }, pb: { kind: 'part', key: 'B' } } },
  arm: { kind: 'part', key: 'ARM' },
  base: { kind: 'part', key: 'BASE' },
};
/** The line each component's element is on, in its own coordinates. */
const LINES: Record<string, PatternLine> = {
  arm: { origin: [3, -2, 5], dir: [0.6, 0, 0.8] },
  seed: { origin: [-4, 1, 2], dir: [0, 1, 0] },
};
const ref = (component: string | null): PatternAxis => ({ kind: 'ref', ref: { component, ref: { kind: 'face', name: 'x' } } });
const assemblyLine: PatternLine = { origin: [10, 20, 30], dir: [0, 0.8, 0.6] };

const PATTERNS: Record<string, ComponentPattern> = {
  'linear along an axis of the assembly': { id: 'p', name: 'p', kind: 'linear', seed: 'seed', axis1: { kind: 'axis', axis: 'y' }, count1: 4, spacing1: '12.5', flip1: true, skip: ['3'] },
  'a grid, one direction on a moving component': { id: 'p', name: 'p', kind: 'linear', seed: 'seed', axis1: ref('arm'), count1: 3, spacing1: '9', axis2: { kind: 'axis', axis: 'z' }, count2: 2, spacing2: '31' },
  'a grid, the second direction on a moving component': { id: 'p', name: 'p', kind: 'linear', seed: 'seed', axis1: { kind: 'axis', axis: 'x' }, count1: 2, spacing1: '14', axis2: ref('arm'), count2: 3, spacing2: '27', flip2: true },
  'circular about a moving component': { id: 'p', name: 'p', kind: 'circular', seed: 'seed', axis1: ref('arm'), count1: 5, spacing1: '360', equal: true },
  'circular about a line of the assembly itself': { id: 'p', name: 'p', kind: 'circular', seed: 'seed', axis1: ref(null), count1: 3, spacing1: '40' },
  'circular about its own seed': { id: 'p', name: 'p', kind: 'circular', seed: 'seed', axis1: ref('seed'), count1: 3, spacing1: '50' },
  'mirror front': { id: 'p', name: 'p', kind: 'mirror', seed: 'seed', plane: 'plane:front' },
  'mirror top': { id: 'p', name: 'p', kind: 'mirror', seed: 'seed', plane: 'plane:top' },
  'mirror right': { id: 'p', name: 'p', kind: 'mirror', seed: 'seed', plane: 'plane:right' },
};

const scene = (pattern: ComponentPattern, poses: ReadonlyMap<string, Pose>) => {
  const doc = emptyDoc([component('seed', 'f0'), component('arm', 'f3'), component('base', 'f4')], [pattern]);
  const base = leavesOf(doc, TREES, (id) => poses.get(id) ?? null);
  const lineOf = (axis: PatternAxis): PatternLine | null => {
    if (axis.kind === 'axis') return ASSEMBLY_AXES[axis.axis];
    const c = axis.ref.component;
    if (c === null) return assemblyLine;
    const [pose, line] = [poses.get(c)!, LINES[c]!];
    const o = transformPoint(pose, line.origin);
    const e = transformPoint(pose, [line.origin[0] + line.dir[0], line.origin[1] + line.dir[1], line.origin[2] + line.dir[2]]);
    return { origin: o, dir: [e[0] - o[0], e[1] - o[1], e[2] - o[2]] };
  };
  const made = patternLeavesOf(doc, base, lineOf);
  expect(made.problems.size).toBe(0);
  return { leaves: [...base, ...made.leaves], lineOf };
};
const unmirror = (key: string) => key.replace(/:mx$/, '');

describe('where a motion study puts the copies of a pattern or mirror (ADR 0301 §12)', () => {
  for (const [what, pattern] of Object.entries(PATTERNS)) {
    it(`${what}: as the assembly draws them, wherever the components have gone (40 random motions)`, () => {
      const r = random(what.length * 7919);
      let compared = 0;
      for (let k = 0; k < 40; k++) {
        const start = new Map(['seed', 'arm', 'base'].map((id) => [id, poseFrom(r)]));
        const later = new Map(['seed', 'arm', 'base'].map((id) => [id, poseFrom(r)]));
        const then = scene(pattern, start);
        const { components, unchecked } = motionComponentsOf(then.leaves, (id) => start.get(id) ?? null, unmirror, false, { patterns: [pattern], lineOf: then.lineOf });
        expect(unchecked).toEqual([]);
        const copies = components.filter((c) => c.copy);
        const poses = motionCopyPoses(components, later);
        const truth = scene(pattern, later).leaves.filter((l) => l.instanceOf);
        expect(copies.reduce((n, c) => n + c.parts.length, 0)).toBe(truth.length);
        for (const c of copies) {
          // the copy's parts, in the order of its leaves: "seed/pa@p#2" of the unit "seed@p#2"
          const mine = truth.filter((l) => `seed@${l.id.slice(l.id.indexOf('@') + 1)}` === c.id);
          expect(mine.length).toBe(2);
          for (const [i, part] of c.parts.entries()) {
            const leaf = mine[i]!;
            expect([part.part, part.mirrored]).toEqual([unmirror(leaf.key), !!leaf.mirrored]);
            const got = placementRows(composePose(poses.get(c.id)!, part.pose), part.mirrored);
            const want = placementRows(leaf.pose, !!leaf.mirrored);
            got.forEach((v, n) => expect(Math.abs(v - want[n]!)).toBeLessThan(1e-9));
            compared++;
          }
        }
      }
      expect(compared).toBeGreaterThanOrEqual(80);
    });
  }

  it('a copy whose direction is not found is left out and named; without the patterns every copy is', () => {
    const start = new Map(['seed', 'arm', 'base'].map((id, i) => [id, { position: [i * 10, 0, 0] as Vec3, rotation: [...IDENTITY_ROTATION] as Pose['rotation'] }]));
    const pattern = PATTERNS['circular about a moving component']!;
    const { leaves } = scene(pattern, start);
    const names = ['seed@p#2', 'seed@p#3', 'seed@p#4', 'seed@p#5'];
    expect(motionComponentsOf(leaves, (id) => start.get(id) ?? null, unmirror, false, { patterns: [pattern], lineOf: () => null }).unchecked).toEqual(names);
    expect(motionComponentsOf(leaves, (id) => start.get(id) ?? null, unmirror).unchecked).toEqual(names);
  });
});

describe('which units can move against each other', () => {
  const unit = (id: string, body: string, copy?: { def: Partial<ComponentPattern>; axis?: string | null; label?: string }): MotionComponent => ({
    id,
    body,
    parts: [],
    ...(copy
      ? {
          copy: {
            label: copy.label ?? '2',
            pattern: { def: { id: 'p', name: 'p', kind: 'linear', seed: body, ...copy.def } as ComponentPattern, ...(copy.axis !== undefined ? { axis1: { body: copy.axis, line: { origin: [0, 0, 0], dir: [1, 0, 0] } } } : {}) },
          },
        }
      : {}),
  });
  const fixed = new Set(['base', 'base2']);
  const wheel = unit('wheel', 'wheel');
  const base = unit('base', 'base');
  it.each([
    ['two on one body', unit('a', 'wheel'), wheel, true],
    ['two fixed', base, unit('base2', 'base2'), true],
    ['a wheel and the base', wheel, base, false],
    ['a copy along an assembly axis of a fixed seed, and the base', unit('c', 'base', { def: {}, axis: null }), base, true],
    ['two copies of a fixed seed', unit('c', 'base', { def: {}, axis: null }), unit('d', 'base', { def: {}, axis: 'base2', label: '3' }), true],
    // the seed may turn while its copy only slides over: they can meet
    ['a moving seed and its copy along an assembly axis', wheel, unit('c', 'wheel', { def: {}, axis: null }), false],
    ['a moving seed and its copy about its own axis', wheel, unit('c', 'wheel', { def: { kind: 'circular' }, axis: 'wheel' }), true],
    ['a moving seed and its mirror', wheel, unit('c', 'wheel', { def: { kind: 'mirror' } }), false],
    ['a fixed seed and its mirror', base, unit('c', 'base', { def: { kind: 'mirror' } }), true],
    // the direction turns with the wheel: the copy moves though its seed does not
    ['a fixed seed and its copy along a moving direction', base, unit('c', 'base', { def: {}, axis: 'wheel' }), false],
    ['two parts of one copy', unit('c', 'wheel', { def: {}, axis: null }), unit('d', 'wheel', { def: {}, axis: null }), true],
    ['two copies of a moving seed', unit('c', 'wheel', { def: {}, axis: null }), unit('d', 'wheel', { def: {}, axis: null, label: '3' }), false],
  ])('%s', (_what, a, b, rigid) => {
    expect(rigidTogether(a, b, fixed)).toBe(rigid);
    expect(rigidTogether(b, a, fixed)).toBe(rigid);
  });
  it('a copy moves as itself, a component as its body', () => {
    expect(moverOf(wheel)).toBe('wheel');
    expect(moverOf(unit('c', 'wheel', { def: {}, axis: null }))).toBe('c');
  });
});

describe('how far the copies of a row can have closed on each other (`rowDrift`)', () => {
  const made = (pattern: ComponentPattern, poses: ReadonlyMap<string, Pose>) => {
    const then = scene(pattern, poses);
    return motionComponentsOf(then.leaves, (id) => poses.get(id) ?? null, unmirror, false, { patterns: [pattern], lineOf: then.lineOf }).components.filter((c) => c.body === 'seed');
  };
  /** Every point of `b` seen from `a` moved by this much: they turn as one, so one point tells it. */
  const seenMove = (a: string, b: string, was: ReadonlyMap<string, Pose>, is: ReadonlyMap<string, Pose>) => {
    const from = (at: ReadonlyMap<string, Pose>) => toPartPoint(at.get(a)!, at.get(b)!.position);
    const [p, q] = [from(was), from(is)];
    return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  };
  const turned = (p: Pose, axis: Vec3, angle: number, by: Vec3): Pose => {
    const q = axisAngle(axis, angle);
    return { position: [p.position[0] + by[0], p.position[1] + by[1], p.position[2] + by[2]], rotation: composePose({ position: [0, 0, 0], rotation: q }, p).rotation };
  };
  const all = (components: MotionComponent[], poses: ReadonlyMap<string, Pose>) => new Map([...poses, ...motionCopyPoses(components, poses)]);

  it.each(['linear along an axis of the assembly', 'a grid, one direction on a moving component', 'a grid, the second direction on a moving component'])('%s: never less than they moved, seen from one another (60 random steps); nothing when nothing turned', (what) => {
    const r = random(what.length);
    const unit = (): Vec3 => {
      const v = [r() - 0.5, r() - 0.5, r() - 0.5];
      return v.map((x) => x / Math.hypot(...v)) as Vec3;
    };
    let tight = 0;
    for (let k = 0; k < 60; k++) {
      const poses = new Map(['seed', 'arm', 'base'].map((id) => [id, poseFrom(r)]));
      const components = made(PATTERNS[what]!, poses);
      expect(components.length).toBeGreaterThan(2);
      const step = (angle: number) => new Map([...poses].map(([id, p]) => [id, id === 'base' ? p : turned(p, unit(), angle * r(), [20 * r(), -30 * r(), 10 * r()])]));
      const [was, turning, sliding] = [all(components, poses), all(components, step(0.2)), all(components, step(0))];
      for (const a of components) for (const b of components) {
        if (a === b) continue;
        const [seen, bound] = [seenMove(a.id, b.id, was, turning), rowDrift(was, turning)(a, b)];
        expect(bound).toBeGreaterThanOrEqual(seen - 1e-9);
        if (seen > 0.5 * bound) tight++;
        expect(rowDrift(was, sliding)(a, b)).toBeLessThan(1e-9);
        expect(seenMove(a.id, b.id, was, sliding)).toBeLessThan(1e-9);
      }
    }
    expect(tight).toBeGreaterThan(20); // it is a bound of this, not just a large number
  });

  it('nothing is said of any other pair: circular patterns, mirrors, another component', () => {
    const r = random(5);
    const poses = new Map(['seed', 'arm', 'base'].map((id) => [id, poseFrom(r)]));
    for (const what of ['circular about a moving component', 'mirror top']) {
      const c = made(PATTERNS[what]!, poses);
      const at = all(c, poses);
      expect(rowDrift(at, at)(c[0]!, c[1]!)).toBe(Infinity);
    }
    const row = made(PATTERNS['linear along an axis of the assembly']!, poses);
    const at = all(row, poses);
    const base: MotionComponent = { id: 'base', body: 'base', parts: [] };
    expect(rowDrift(at, at)(row[0]!, base)).toBe(Infinity);
    expect(rowDrift(at, at)(base, row[1]!)).toBe(Infinity);
    // copies of one seed by two patterns
    const other = made({ ...PATTERNS['linear along an axis of the assembly']!, id: 'q' }, poses);
    expect(rowDrift(at, at)(row[1]!, other[1]!)).toBe(Infinity);
  });
});

describe('how far the copies of a circular ring can have closed on each other (`ringDrift`)', () => {
  const made = (pattern: ComponentPattern, poses: ReadonlyMap<string, Pose>) => {
    const then = scene(pattern, poses);
    return motionComponentsOf(then.leaves, (id) => poses.get(id) ?? null, unmirror, false, { patterns: [pattern], lineOf: then.lineOf }).components.filter((c) => c.body === 'seed');
  };
  const all = (components: MotionComponent[], poses: ReadonlyMap<string, Pose>) => new Map([...poses, ...motionCopyPoses(components, poses)]);
  const pivot: Vec3 = [1, -2, 3];
  const reach = 10;
  const samplePoints: Vec3[] = [
    pivot,
    [pivot[0] + reach, pivot[1], pivot[2]],
    [pivot[0] - reach, pivot[1], pivot[2]],
    [pivot[0], pivot[1] + reach, pivot[2]],
    [pivot[0], pivot[1], pivot[2] + reach],
  ];
  const maxSeenMove = (a: string, b: string, was: ReadonlyMap<string, Pose>, is: ReadonlyMap<string, Pose>) => {
    let most = 0;
    for (const local of samplePoints) {
      const world = (at: ReadonlyMap<string, Pose>, id: string) => {
        const p = at.get(id)!;
        const [x, y, z] = local;
        const [qx, qy, qz, qw] = p.rotation;
        const tx = 2 * (qy * z - qz * y);
        const ty = 2 * (qz * x - qx * z);
        const tz = 2 * (qx * y - qy * x);
        return [
          p.position[0] + x + qw * tx + (qy * tz - qz * ty),
          p.position[1] + y + qw * ty + (qz * tx - qx * tz),
          p.position[2] + z + qw * tz + (qx * ty - qy * tx),
        ] as Vec3;
      };
      const [p0, p1] = [toPartPoint(was.get(a)!, world(was, b)), toPartPoint(is.get(a)!, world(is, b))];
      most = Math.max(most, Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]));
    }
    return most;
  };
  const turned = (p: Pose, axis: Vec3, angle: number, by: Vec3): Pose => {
    const q = axisAngle(axis, angle);
    return { position: [p.position[0] + by[0], p.position[1] + by[1], p.position[2] + by[2]], rotation: composePose({ position: [0, 0, 0], rotation: q }, p).rotation };
  };

  it.each(['circular about a line of the assembly itself', 'circular about a moving component'])('%s: never less than any sample point moved (60 random steps); zero on pure spin/slide about the axis', (what) => {
    const r = random(what.length + 17);
    const unitVec = (): Vec3 => {
      const v = [r() - 0.5, r() - 0.5, r() - 0.5];
      return v.map((x) => x / Math.hypot(...v)) as Vec3;
    };
    const reachOf = () => ({ pivot, reach });
    for (let k = 0; k < 60; k++) {
      const poses = new Map(['seed', 'arm', 'base'].map((id) => [id, poseFrom(r)]));
      const components = made(PATTERNS[what]!, poses);
      expect(components.length).toBeGreaterThan(2);
      const step = new Map([...poses].map(([id, p]) => [id, id === 'base' ? p : turned(p, unitVec(), 0.2 * r(), [10 * r(), -15 * r(), 8 * r()])]));
      const [was, is] = [all(components, poses), all(components, step)];
      const drift = ringDrift(was, is, reachOf);
      for (const a of components) for (const b of components) {
        if (a === b) continue;
        const seen = maxSeenMove(a.id, b.id, was, is);
        expect(drift(a, b)).toBeGreaterThanOrEqual(seen - 1e-9);
      }
    }
    // Pure spin + slide about assemblyLine gives 0 drift
    const poses0 = new Map(['seed', 'arm', 'base'].map((id) => [id, poseFrom(r)]));
    const compsL = made(PATTERNS['circular about a line of the assembly itself']!, poses0);
    const q = axisAngle(assemblyLine.dir, 0.4);
    const o = assemblyLine.origin;
    const rotAboutOrigin = (p: Vec3): Vec3 => {
      const [x, y, z] = [p[0] - o[0], p[1] - o[1], p[2] - o[2]];
      const [qx, qy, qz, qw] = q;
      const tx = 2 * (qy * z - qz * y);
      const ty = 2 * (qz * x - qx * z);
      const tz = 2 * (qx * y - qy * x);
      return [
        o[0] + x + qw * tx + (qy * tz - qz * ty) + 12 * assemblyLine.dir[0],
        o[1] + y + qw * ty + (qz * tx - qx * tz) + 12 * assemblyLine.dir[1],
        o[2] + z + qw * tz + (qx * ty - qy * tx) + 12 * assemblyLine.dir[2],
      ];
    };
    const seed0 = poses0.get('seed')!;
    const poses1 = new Map(poses0);
    poses1.set('seed', { position: rotAboutOrigin(seed0.position), rotation: composePose({ position: [0, 0, 0], rotation: q }, seed0).rotation });
    const [wasL, isL] = [all(compsL, poses0), all(compsL, poses1)];
    const driftL = ringDrift(wasL, isL, reachOf);
    for (const a of compsL) for (const b of compsL) {
      if (a === b) continue;
      expect(driftL(a, b)).toBeLessThan(1e-9);
      expect(maxSeenMove(a.id, b.id, wasL, isL)).toBeLessThan(1e-9);
    }
  });

  it('returns Infinity for non-circular patterns, mirrors, and unrelated components', () => {
    const r = random(9);
    const poses = new Map(['seed', 'arm', 'base'].map((id) => [id, poseFrom(r)]));
    const reachOf = () => ({ pivot, reach });
    for (const what of ['linear along an axis of the assembly', 'mirror top']) {
      const c = made(PATTERNS[what]!, poses);
      const at = all(c, poses);
      expect(ringDrift(at, at, reachOf)(c[0]!, c[1]!)).toBe(Infinity);
    }
    const ring = made(PATTERNS['circular about a line of the assembly itself']!, poses);
    const at = all(ring, poses);
    const base: MotionComponent = { id: 'base', body: 'base', parts: [] };
    expect(ringDrift(at, at, reachOf)(ring[0]!, base)).toBe(Infinity);
    const other = made({ ...PATTERNS['circular about a line of the assembly itself']!, id: 'q' }, poses);
    expect(ringDrift(at, at, reachOf)(ring[1]!, other[1]!)).toBe(Infinity);
  });
});
