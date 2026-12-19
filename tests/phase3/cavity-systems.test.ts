/**
 * cavitySystems (ADR 0267): history-free discovery of enclosed cavities from the shape itself, so imported
 * bodies without a feature history (STEP) can show 空腔分布. A void reachable through openings on the outer
 * surface is discovered and measured; a void fully sealed in material with no opening is NOT (documented
 * limitation: without a mouth there is nothing to seed the search from).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { buildSolidMeshBvh, classifyPointMesh, Kernel } from '@3db/kernel';
import { PlaneGcsSolver } from '@3db/sketch';
import { Regenerator, type RebuildResult } from '@3db/regen';
import { applyCommand, type CombineFeature, type Feature, type PartDoc } from '@3db/model';
import { build, circle, extrude, front, line, rectangle, revolve, sketch, statuses } from '../phase1/builders';

let kernel: Kernel;
let solver: PlaneGcsSolver;
beforeAll(async () => {
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
});

const ok = (r: RebuildResult) => statuses(r).filter((s) => !s.endsWith('=ok'));
const combine = (id: string, op: CombineFeature['op'], main: string, ...tools: string[]): Feature => ({
  id,
  type: 'combine',
  name: id,
  suppressed: false,
  op,
  main: { kind: 'body', name: main },
  tools: tools.map((name) => ({ kind: 'body', name })),
});
const add = (doc: PartDoc, ...features: Feature[]) => features.reduce((d, feature) => applyCommand(d, { type: 'insertFeature', feature, index: d.features.length }), doc);

/** A box x0..x1 × 0..depth on the front plane, height high. */
const slab = (id: string, x0: number, width: number, depth: number, height: number): Feature[] => [
  sketch(`s${id}`, front, rectangle(`r${id}`, x0, 0, width, depth)),
  extrude(`e${id}`, `s${id}`, 'boss', { type: 'blind', depth: String(height) }),
];
/** A cylinder on the front plane at (x, y), radius r, depth deep, as its own body. */
const pin = (n: number, x: number, y: number, r: number, deep: number): Feature[] => [
  sketch(`s${n}`, front, circle(`c${n}`, x, y, r)),
  { ...extrude(`e${n}`, `s${n}`, 'boss', { type: 'blind', depth: String(deep) }), merge: false } as Feature,
];

describe('cavitySystems (imported-body discovery, ADR 0267)', () => {
  it('discovers a through tunnel from the geometry alone and reports its volume, mesh and anchor', () => {
    const doc = add(build(...slab('a', 0, 20, 10, 10)), ...pin(2, 4, 5, 1.5, 12), combine('bore2', 'subtract', 'ea', 'e2'));
    const master = new Regenerator(kernel, solver);
    try {
      const r = master.rebuild(doc);
      expect(ok(r)).toEqual([]);
      expect(r.bodies).toHaveLength(1);
      const systems = kernel.cavitySystems(r.bodies[0]!.shape);
      expect(systems).toHaveLength(1);
      expect(systems[0]!.volume).toBeCloseTo(Math.PI * 1.5 ** 2 * 10, 5);
      expect(systems[0]!.mesh.indices.length / 3).toBeGreaterThan(0);
      const anchor = systems[0]!.anchor;
      expect(Math.hypot(anchor[0] - 4, anchor[1] - 5)).toBeLessThan(1.5);
      expect(anchor[2]).toBeGreaterThan(0);
      expect(anchor[2]).toBeLessThan(10);
    } finally {
      master.dispose();
    }
  });

  it('reports disjoint tunnels separately, largest volume first', () => {
    const doc = add(
      build(...slab('a', 0, 20, 10, 10)),
      ...pin(2, 4, 5, 1.5, 12),
      ...pin(3, 13, 5, 2.5, 12),
      combine('bore2', 'subtract', 'ea', 'e2'),
      combine('bore3', 'subtract', 'ea', 'e3'),
    );
    const master = new Regenerator(kernel, solver);
    try {
      const r = master.rebuild(doc);
      expect(ok(r)).toEqual([]);
      const systems = kernel.cavitySystems(r.bodies[0]!.shape);
      expect(systems).toHaveLength(2);
      expect(systems[0]!.volume).toBeCloseTo(Math.PI * 2.5 ** 2 * 10, 5);
      expect(systems[1]!.volume).toBeCloseTo(Math.PI * 1.5 ** 2 * 10, 5);
      expect(Math.hypot(systems[1]!.anchor[0] - 4, systems[1]!.anchor[1] - 5)).toBeLessThan(1.5);
      expect(Math.hypot(systems[0]!.anchor[0] - 13, systems[0]!.anchor[1] - 5)).toBeLessThan(2.5);
    } finally {
      master.dispose();
    }
  });

  it('does not list a void fully enclosed in material (documented limitation: no mouth to seed from)', () => {
    const doc = add(build(...slab('a', 0, 20, 10, 10)), ...pin(2, 4, 5, 1.5, 4));
    const master = new Regenerator(kernel, solver);
    try {
      const r = master.rebuild(doc);
      expect(ok(r)).toEqual([]);
      const body = r.bodies.find((b) => b.id === 'ea')!.shape;
      const tool = r.bodies.find((b) => b.id === 'e2')!.shape;
      const moved = kernel.transformed(tool, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 3]);
      try {
        const cut = kernel.boolean('cut', body, moved).shape;
        try {
          expect(kernel.cavitySystems(cut)).toEqual([]);
        } finally {
          kernel.release(cut);
        }
      } finally {
        kernel.release(moved);
      }
    } finally {
      master.dispose();
    }
  });

  it('releases every shape it makes: liveShapes is the same after repeated runs', () => {
    const doc = add(build(...slab('a', 0, 20, 10, 10)), ...pin(2, 4, 5, 1.5, 12), combine('bore2', 'subtract', 'ea', 'e2'));
    const master = new Regenerator(kernel, solver);
    try {
      const r = master.rebuild(doc);
      expect(ok(r)).toEqual([]);
      const shape = r.bodies[0]!.shape;
      kernel.cavitySystems(shape);
      const live = kernel.liveShapes;
      for (let i = 0; i < 5; i++) {
        expect(kernel.cavitySystems(shape)).toHaveLength(1);
        expect(kernel.liveShapes).toBe(live);
      }
    } finally {
      master.dispose();
    }
  });

  it('WASM Heap gate: ground truth exists and stays above 0; growth is printed, not asserted away (§3.1/§3.5)', () => {
    const getHeap = (): number => {
      const oc = (kernel as unknown as { oc?: { wasmMemory?: { buffer?: { byteLength?: number } } } }).oc;
      const size = oc?.wasmMemory?.buffer?.byteLength;
      if (!size) throw new Error('WASM Memory buffer not found');
      return size;
    };
    const doc = add(build(...slab('a', 0, 20, 10, 10)), ...pin(2, 4, 5, 1.5, 12), combine('bore2', 'subtract', 'ea', 'e2'));
    const master = new Regenerator(kernel, solver);
    try {
      const r = master.rebuild(doc);
      const shape = r.bodies[0]!.shape;
      expect(getHeap()).toBeGreaterThan(0);
      const initial = getHeap();
      for (let i = 0; i < 5; i++) kernel.cavitySystems(shape);
      const growthMiB = (getHeap() - initial) / (1024 * 1024);
      // eslint-disable-next-line no-console
      console.log(`[cavity-systems heap] growth over 5 analytic discoveries: ${growthMiB.toFixed(3)} MiB (analytic operands; not asserted to 0, §3.5)`);
    } finally {
      master.dispose();
    }
  });

  it('preserves a shallow blind hole whose floor has high sky visibility (allRims blocks exterior flood-fill)', () => {
    const doc = add(
      build(...slab('a', 0, 20, 20, 10)),
      ...pin(2, 10, 10, 4, 2),
      combine('blind', 'subtract', 'ea', 'e2'),
    );
    const master = new Regenerator(kernel, solver);
    try {
      const r = master.rebuild(doc);
      expect(ok(r)).toEqual([]);
      const systems = kernel.cavitySystems(r.bodies[0]!.shape);
      expect(systems).toHaveLength(1);
      const expected = Math.PI * 4 * 4 * 2;
      expect(Math.abs(systems[0]!.volume - expected) / expected).toBeLessThan(1e-4);
      expect(Math.hypot(systems[0]!.anchor[0] - 10, systems[0]!.anchor[1] - 10)).toBeLessThan(4);
      expect(systems[0]!.anchor[2]).toBeGreaterThan(0);
      expect(systems[0]!.anchor[2]).toBeLessThan(2);
    } finally {
      master.dispose();
    }
  });

  it('does not leak onto non-convex exterior shrouds/wings flanking an internal bore', () => {
    // Base plate + central boss with through-bore + two flanking exterior wings (non-convex pocket between wings).
    const doc = add(
      build(...slab('base', 0, 30, 14, 3)),
      ...slab('center', 10, 10, 14, 15),
      ...slab('wingL', 0, 3, 14, 15),
      ...slab('wingR', 27, 3, 14, 15),
      ...pin(2, 15, 7, 2, 18),
      combine('bore', 'subtract', 'ebase', 'e2'),
    );
    const master = new Regenerator(kernel, solver);
    try {
      const r = master.rebuild(doc);
      expect(ok(r)).toEqual([]);
      expect(r.bodies).toHaveLength(1);
      const shape = r.bodies[0]!.shape;
      const systems = kernel.cavitySystems(shape);
      expect(systems).toHaveLength(1);
      const expected = Math.PI * 2 * 2 * 15;
      expect(Math.abs(systems[0]!.volume - expected) / expected).toBeLessThan(1e-4);
      expect(Math.hypot(systems[0]!.anchor[0] - 15, systems[0]!.anchor[1] - 7)).toBeLessThan(2);
      expect(systems[0]!.anchor[2]).toBeGreaterThan(0);
      expect(systems[0]!.anchor[2]).toBeLessThan(15);
    } finally {
      master.dispose();
    }
  });

  it('does not split or double-count a through-bore with a chamfered inlet on the bounding box', () => {
    // Revolved cylinder OD 7 (r=3.5), length 12, with a through-bore having a flared 45° inlet chamfer
    // at x=0..0.8 (r=1.8->1.0) and cylindrical bore x=0.8..12 (r=1.0). The inlet chamfer touches minX and
    // has high sky visibility; it must stay part of the single cavity and never produce an open-shell duplicate.
    const poly = (id: string, pts: [number, number][]) => ({
      entities: [
        ...pts.map(([x, y], i) => ({ id: `${id}p${i}`, type: 'point' as const, x, y })),
        ...pts.map((_, i) => ({ id: `${id}l${i}`, type: 'line' as const, p1: `${id}p${i}`, p2: `${id}p${(i + 1) % pts.length}` })),
      ],
      constraints: [],
    });
    const doc = build(
      sketch('sbody', front, poly('b', [[0, 0], [12, 0], [12, 3.5], [0, 3.5]]), line('ax1', 0, 0, 12, 0, true)),
      revolve('rbody', 'sbody', 'ax1', 'boss'),
      sketch('sbore', front, poly('c', [[-0.2, 0], [-0.2, 2.0], [0.8, 1.0], [12.2, 1.0], [12.2, 0]]), line('ax2', -0.2, 0, 12.2, 0, true)),
      revolve('rbore', 'sbore', 'ax2', 'cut'),
    );
    const master = new Regenerator(kernel, solver);
    try {
      const r = master.rebuild(doc);
      expect(ok(r)).toEqual([]);
      expect(r.bodies).toHaveLength(1);
      const systems = kernel.cavitySystems(r.bodies[0]!.shape);
      expect(systems).toHaveLength(1);
      // Exact bore volume on x in [0, 12]: frustum (r=1.8 -> 1.0, h=0.8) + cylinder (r=1.0, h=11.2)
      const frustum = (Math.PI / 3) * 0.8 * (1.8 * 1.8 + 1.8 * 1.0 + 1.0 * 1.0);
      const cyl = Math.PI * 1.0 * 1.0 * 11.2;
      const expected = frustum + cyl;
      expect(Math.abs(systems[0]!.volume - expected) / expected).toBeLessThan(1e-4);
      expect(systems[0]!.anchor[0]).toBeGreaterThan(0);
      expect(systems[0]!.anchor[0]).toBeLessThan(12);
      expect(Math.hypot(systems[0]!.anchor[1], systems[0]!.anchor[2])).toBeLessThan(1.0);
    } finally {
      master.dispose();
    }
  });

  it('preserves a through-bore with chamfered inlets at both ends on the bounding box', () => {
    const poly = (id: string, pts: [number, number][]) => ({
      entities: [
        ...pts.map(([x, y], i) => ({ id: `${id}p${i}`, type: 'point' as const, x, y })),
        ...pts.map((_, i) => ({ id: `${id}l${i}`, type: 'line' as const, p1: `${id}p${i}`, p2: `${id}p${(i + 1) % pts.length}` })),
      ],
      constraints: [],
    });
    const doc = build(
      sketch('sbody', front, poly('b', [[0, 0], [12, 0], [12, 3.5], [0, 3.5]]), line('ax1', 0, 0, 12, 0, true)),
      revolve('rbody', 'sbody', 'ax1', 'boss'),
      sketch('sbore', front, poly('c', [[-0.2, 0], [-0.2, 2.2], [1.0, 1.0], [11.0, 1.0], [12.2, 2.2], [12.2, 0]]), line('ax2', -0.2, 0, 12.2, 0, true)),
      revolve('rbore', 'sbore', 'ax2', 'cut'),
    );
    const master = new Regenerator(kernel, solver);
    try {
      const r = master.rebuild(doc);
      expect(ok(r)).toEqual([]);
      expect(r.bodies).toHaveLength(1);
      const systems = kernel.cavitySystems(r.bodies[0]!.shape);
      expect(systems).toHaveLength(1);
      // Exact bore volume on x in [0, 12]: 2x frustum (r=2.0 -> 1.0, h=1.0) + cylinder (r=1.0, h=10.0)
      const frustum = (Math.PI / 3) * 1.0 * (2.0 * 2.0 + 2.0 * 1.0 + 1.0 * 1.0);
      const cyl = Math.PI * 1.0 * 1.0 * 10.0;
      const expected = 2 * frustum + cyl;
      expect(Math.abs(systems[0]!.volume - expected) / expected).toBeLessThan(1e-4);
      expect(systems[0]!.anchor[0]).toBeGreaterThan(0);
      expect(systems[0]!.anchor[0]).toBeLessThan(12);
      expect(Math.hypot(systems[0]!.anchor[1], systems[0]!.anchor[2])).toBeLessThan(1.0);
    } finally {
      master.dispose();
    }
  });

  it('fuzz: 100 random blocks with a through tunnel discover exactly one void of the right volume, 0 crashes (§3.4)', () => {
    let seed = 0x2545f491;
    const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
    for (let k = 0; k < 100; k++) {
      const width = 8 + rnd() * 24;
      const depth = 6 + rnd() * 12;
      const height = 4 + rnd() * 12;
      const radius = 0.6 + rnd() * 2.2;
      const cx = 1 + radius + rnd() * (width - 2 - 2 * radius);
      const cy = 1 + radius + rnd() * (depth - 2 - 2 * radius);
      const doc = add(
        build(...slab(`a${k}`, 0, width, depth, height)),
        ...pin(k + 10, cx, cy, radius, height + 2),
        combine(`bore${k}`, 'subtract', `ea${k}`, `e${k + 10}`),
      );
      const master = new Regenerator(kernel, solver);
      try {
        const r = master.rebuild(doc);
        expect(ok(r), `seed case ${k}`).toEqual([]);
        const systems = kernel.cavitySystems(r.bodies[0]!.shape);
        expect(systems, `seed case ${k}`).toHaveLength(1);
        const expected = Math.PI * radius * radius * height;
        expect(Math.abs(systems[0]!.volume - expected) / expected, `seed case ${k}`).toBeLessThan(1e-4);
        expect(Math.hypot(systems[0]!.anchor[0] - cx, systems[0]!.anchor[1] - cy), `seed case ${k}`).toBeLessThan(radius);
      } finally {
        master.dispose();
      }
    }
  }, 300_000);
});

function boxTriangles(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, skipFace = -1): {
  positions: number[];
  indices: number[];
} {
  const verts = [
    [x0, y0, z0], [x1, y0, z0], [x1, y1, z0], [x0, y1, z0],
    [x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1],
  ];
  const quads: [number, number, number, number][] = [
    [0, 3, 2, 1], // -Z
    [4, 5, 6, 7], // +Z
    [0, 1, 5, 4], // -Y
    [2, 3, 7, 6], // +Y
    [0, 4, 7, 3], // -X
    [1, 2, 6, 5], // +X
  ];
  const positions = verts.flat();
  const indices: number[] = [];
  quads.forEach(([a, b, c, d], fi) => {
    if (fi === skipFace) return;
    indices.push(a, b, c, a, c, d);
  });
  return { positions, indices };
}

describe('classifyPointMesh (certified BVH point-in-solid, ADR 0267)', () => {
  it('classifies interior, exterior, hollow voids, surface margin, and open meshes without false positives', () => {
    const cube = boxTriangles(0, 0, 0, 10, 10, 10);
    const bvh = buildSolidMeshBvh(cube.positions, cube.indices, new Float64Array(cube.indices.length / 3).fill(0.05));
    expect(classifyPointMesh(bvh, [5, 5, 5])).toBe('in');
    expect(classifyPointMesh(bvh, [20, 5, 5])).toBe('out');
    expect(classifyPointMesh(bvh, [-0.06, 5, 5])).toBe('out');
    expect(classifyPointMesh(bvh, [0.06, 5, 5])).toBe('in');
    // Points within triMargin = 0.05 of any face must fall back to OCCT ('uncertain')
    expect(classifyPointMesh(bvh, [0.02, 5, 5])).toBe('uncertain');
    expect(classifyPointMesh(bvh, [-0.02, 5, 5])).toBe('uncertain');
    expect(classifyPointMesh(bvh, [0.02, 0.02, 5])).toBe('uncertain');
    // Ray 1 aimed directly at corner vertex (10,10,10) resolves cleanly via secondary skewed rays
    const d1x = 0.731055, d1y = 0.483192, d1z = 0.481755;
    expect(classifyPointMesh(bvh, [5, 10 - 5 * (d1y / d1x), 10 - 5 * (d1z / d1x)])).toBe('in');

    // Hollow cube: outer [0,10]^3 minus inner [3,7]^3
    const inner = boxTriangles(3, 3, 3, 7, 7, 7);
    const hollowPos = [...cube.positions, ...inner.positions];
    const hollowIdx = [...cube.indices, ...inner.indices.map((i) => i + 8)];
    const hollowBvh = buildSolidMeshBvh(hollowPos, hollowIdx, new Float64Array(hollowIdx.length / 3).fill(0.05));
    expect(classifyPointMesh(hollowBvh, [5, 5, 5])).toBe('out');
    expect(classifyPointMesh(hollowBvh, [1.5, 5, 5])).toBe('in');
    expect(classifyPointMesh(hollowBvh, [3.02, 5, 5])).toBe('uncertain');

    // Open mesh (missing +Z face): point directly under the missing face where skewed rays disagree
    const open = boxTriangles(0, 0, 0, 10, 10, 10, 1);
    const openBvh = buildSolidMeshBvh(open.positions, open.indices, new Float64Array(open.indices.length / 3).fill(0.05));
    expect(classifyPointMesh(openBvh, [5, 5, 9.8])).toBe('uncertain');
  });

  it('matches BRepClass3d_SolidClassifier with 0 mismatches on a curved OCCT solid', () => {
    const doc = add(build(...slab('m', 0, 20, 12, 10)), ...pin(99, 10, 6, 3.2, 14), combine('cut99', 'subtract', 'em', 'e99'));
    const master = new Regenerator(kernel, solver);
    try {
      const r = master.rebuild(doc);
      expect(ok(r)).toEqual([]);
      const shapeId = r.bodies[0]!.shape;
      const mesh = kernel.mesh(shapeId, { tolerance: 0.005, angular: 0.25 });
      const bvh = buildSolidMeshBvh(mesh.positions, mesh.indices, new Float64Array(mesh.indices.length / 3).fill(0.05));

      const oc = (kernel as unknown as { oc: any; get(id: number): any }).oc;
      const shape = (kernel as unknown as { get(id: number): any }).get(shapeId);
      const clf = new oc.BRepClass3d_SolidClassifier(shape);
      try {
        let seed = 0x12345678;
        const rnd = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
        let certified = 0;
        let mismatches = 0;
        for (let i = 0; i < 300; i++) {
          const p: [number, number, number] = [-1 + rnd() * 22, -1 + rnd() * 14, -1 + rnd() * 12];
          const fast = classifyPointMesh(bvh, p);
          if (fast === 'uncertain') continue;
          certified++;
          const q = new oc.gp_Pnt(p[0], p[1], p[2]);
          try {
            clf.Perform(q, 1e-7);
          } finally {
            q.delete();
          }
          const st = clf.State();
          const exact = st === oc.TopAbs_State.TopAbs_IN ? 'in' : st === oc.TopAbs_State.TopAbs_ON ? 'on' : 'out';
          if (fast !== exact) mismatches++;
        }
        expect(certified).toBeGreaterThan(150);
        expect(mismatches).toBe(0);
      } finally {
        clf.delete();
      }
    } finally {
      master.dispose();
    }
  });
});
