/**
 * Chamfer validity and tolerance gate (ADR 0214 §7).
 *
 * Mirrors tests/phase3/fillet-tolerance.test.ts for `Kernel.chamfer`:
 * - Coincident-edge chamfers (where an adjacent chamfer equals the ring wall thickness) blow edge tolerance up to 18+ mm and leave 19–21 open mesh edges.
 * - Near-coincident chamfers (c1 = 0.9, or c1 = 0.5 with d = 0.8) and oversized chamfers on wavy threaded B-spline edges keep tolerance small (~1e-4 mm)
 *   yet fail `BRepCheck` and leave 3–22 open mesh edges.
 * Truth: independent mesh open-edge count (welding vertices by position, using nothing of the kernel's validity判定), OCCT's `BRep_Tool::Tolerance`,
 * `BRepCheck`, `liveShapes` conservation, and Emscripten WASM heap ground-truth existence (`wasmMemory.buffer.byteLength > 0`).
 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { t } from '@3db/i18n';
import { readPartFile } from '@3db/io';
import { Kernel, type Frame, type Region, type ShapeId } from '@3db/kernel';
import { Regenerator } from '@3db/regen';
import { PlaneGcsSolver } from '@3db/sketch';

let kernel: Kernel;
let regen: Regenerator;
beforeAll(async () => {
  kernel = await Kernel.load();
  regen = new Regenerator(kernel, await PlaneGcsSolver.create());
});

type Feature = Record<string, unknown> & { id: string };
const fixture = async () => (await readPartFile(new Uint8Array(readFileSync(new URL('../fixtures/fillet-chamfer-equals-wall.3dbx', import.meta.url))))).doc;

/** Independent oracle: edges of the tessellated mesh used by only one triangle after welding vertices by position. */
function openEdges(shape: ShapeId): number {
  const mesh = kernel.mesh(shape);
  const ids = new Map<string, number>();
  const vid = (k: number) => {
    const key = [0, 1, 2].map((c) => Math.round(mesh.positions[3 * k + c]! * 1e4)).join(',');
    if (!ids.has(key)) ids.set(key, ids.size);
    return ids.get(key)!;
  };
  const use = new Map<string, number>();
  for (let tr = 0; tr < mesh.indices.length / 3; tr++) {
    const v = [0, 1, 2].map((k) => vid(mesh.indices[3 * tr + k]!));
    for (let k = 0; k < 3; k++) {
      const [a, b] = [v[k]!, v[(k + 1) % 3]!];
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      use.set(key, (use.get(key) ?? 0) + 1);
    }
  }
  return [...use.values()].filter((n) => n === 1).length;
}

/** Maximum edge/vertex tolerance read directly through OCCT's BRep_Tool. */
function maxTolerance(shape: ShapeId): number {
  const oc = (kernel as unknown as { oc: any }).oc;
  const s = (kernel as unknown as { get(id: unknown): unknown }).get(shape);
  let max = 0;
  for (const type of [oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_VERTEX]) {
    for (const ex = new oc.TopExp_Explorer(s, type, oc.TopAbs_ShapeEnum.TopAbs_SHAPE); ex.More(); ex.Next()) {
      const v = type === oc.TopAbs_ShapeEnum.TopAbs_EDGE ? oc.BRep_Tool.Tolerance(oc.TopoDS.Edge(ex.Current())) : oc.BRep_Tool.Tolerance(oc.TopoDS.Vertex(ex.Current()));
      max = Math.max(max, v);
    }
  }
  return max;
}

async function rebuilt(
  chamfer1: string,
  distance: string,
  mode: 'distanceDistance' | 'angleDistance' = 'distanceDistance',
  second: string = distance,
) {
  const doc = structuredClone(await fixture()) as unknown as { features: Feature[] };
  for (let i = 0; i < doc.features.length; i++) {
    const f = doc.features[i]!;
    if (f.id === 'chamfer1') f.distance = chamfer1;
    if (f.id === 'fillet1') {
      doc.features[i] = {
        id: 'chamfer2',
        type: 'chamfer',
        name: 'Chamfer 2',
        edges: f.edges,
        mode,
        distance,
        second,
      };
    }
  }
  const r = regen.rebuild(doc as never);
  return { r, chamfer: r.features.find((f) => f.id === 'chamfer2')! };
}

describe('chamfer tolerance and validity gates (ADR 0214 §7)', () => {
  it('refuses coincident-edge chamfer (c1 = 1, d = 0.5) via the tolerance gate with actual tolerance and distance', async () => {
    const initialHeap = ((kernel as unknown as { oc: any }).oc as any).wasmMemory?.buffer?.byteLength;
    expect(initialHeap).toBeGreaterThan(0);

    const { chamfer } = await rebuilt('1', '0.5');
    expect(chamfer.status).toBe('error');
    expect(chamfer.message).toContain(t('feature.chamferTolerance', { tolerance: '', distance: '' }).slice(0, 4));
    expect(chamfer.message).toMatch(/18\.4/);
    expect(chamfer.message).toMatch(/0\.5 mm/);
  });

  it.each([['0.2'], ['0.3'], ['0.4'], ['0.6'], ['0.8']])('c1 = 1, distance = %s: every distance hits the coincidence and is refused by the tolerance gate', async (d) => {
    const { chamfer } = await rebuilt('1', d);
    expect(chamfer.status).toBe('error');
    expect(chamfer.message).toContain(t('feature.chamferTolerance', { tolerance: '', distance: '' }).slice(0, 4));
  });

  it('angleDistance mode scales the tolerance gate by min(d1, d1 * tan(angle))', async () => {
    const { chamfer } = await rebuilt('1', '0.5', 'angleDistance', '30');
    expect(chamfer.status).toBe('error');
    expect(chamfer.message).toContain(t('feature.chamferTolerance', { tolerance: '', distance: '' }).slice(0, 4));
    const expectedSmallest = String(+(0.5 * Math.tan((30 * Math.PI) / 180)).toPrecision(6));
    expect(chamfer.message).toContain(`${expectedSmallest} mm`);
  });

  it.each([
    ['0.9', '0.5'],
    ['0.5', '0.8'],
  ])('c1 = %s, d = %s: invalid solid with small tolerance is refused by BRepCheck instead of returning open mesh edges', async (c1, d) => {
    const { chamfer } = await rebuilt(c1, d);
    expect(chamfer.status).toBe('error');
    expect(chamfer.message).toBe(t('feature.chamferInvalid'));
  });

  it.each([
    ['0.5', '0.2'],
    ['0.5', '0.5'],
    ['1.1', '0.5'],
    ['1.5', '0.5'],
  ])('c1 = %s, d = %s: clean chamfer succeeds, is valid, has small tolerance, and has 0 open mesh edges', async (c1, d) => {
    const { r, chamfer } = await rebuilt(c1, d);
    expect(chamfer.status).toBe('ok');
    const shape = r.body!.shape;
    expect(kernel.isValid(shape)).toBe(true);
    expect(maxTolerance(shape)).toBeLessThan(0.05 * Number(d));
    expect(openEdges(shape)).toBe(0);
  });

  it('refuses invalid chamfers on a threaded B-spline entrance edge (d = 0.4, 0.5, 0.7) while keeping d = 0.2 valid and conserving liveShapes', () => {
    const frame: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
    const axis = { origin: [0, 0, 0] as [number, number, number], dir: [0, 0, 1] as [number, number, number] };
    const region = (points: [number, number][]): Region => ({
      outer: points.map((a, i) => ({ kind: 'line', a, b: points[(i + 1) % points.length]!, source: `profile:${i}` })),
      holes: [],
    });
    const tube = kernel.revolve(frame, [region([[3.6, 0], [7, 0], [7, 12], [3.6, 12]])], axis, 2 * Math.PI).shape;
    const tool = kernel.thread(frame, [region([[3.5, -0.75], [4.3, -0.35], [4.3, 0.35], [3.5, 0.75]])], {
      axis, pitch: 2.5, starts: 1, hand: 'right', from: 0, to: 8,
    }).shape;
    const threaded = kernel.boolean('cut', tube, tool).shape;
    try {
      const topo = kernel.topology(threaded);
      const face = topo.faces.findIndex((f) => f.surface === 'plane' && Math.abs(f.center[2]) < 1e-6);
      const bsplineEdge = topo.edges.findIndex((e) => e.faces.includes(face) && e.curve === 'bsplinecurve');
      expect(bsplineEdge).toBeGreaterThanOrEqual(0);

      const beforeLive = kernel.liveShapes;
      const okOut = kernel.chamfer(threaded, [{ edge: bsplineEdge, face }], 'distanceDistance', 0.2, 0.2).shape;
      try {
        expect(kernel.isValid(okOut)).toBe(true);
        expect(openEdges(okOut)).toBe(0);
      } finally {
        kernel.release(okOut);
      }
      expect(kernel.liveShapes).toBe(beforeLive);

      for (const badD of [0.4, 0.5, 0.7]) {
        expect(() => kernel.chamfer(threaded, [{ edge: bsplineEdge, face }], 'distanceDistance', badD, badD)).toThrow(t('feature.chamferInvalid'));
        expect(kernel.liveShapes).toBe(beforeLive);
      }
    } finally {
      kernel.release(threaded);
      kernel.release(tool);
      kernel.release(tube);
    }
  });

  it('explicitly rejects corrupted numeric inputs without silently clamping or leaking handles', () => {
    const frame: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
    const sq: Region = {
      outer: [
        { kind: 'line', a: [0, 0], b: [10, 0], source: 'p0' },
        { kind: 'line', a: [10, 0], b: [10, 10], source: 'p1' },
        { kind: 'line', a: [10, 10], b: [0, 10], source: 'p2' },
        { kind: 'line', a: [0, 10], b: [0, 0], source: 'p3' },
      ],
      holes: [],
    };
    const box = kernel.extrude(frame, [sq], [0, 0, 10]).shape;
    try {
      const topo = kernel.topology(box);
      const spec = [{ edge: 0, face: topo.edges[0]!.faces[0]! }];
      const beforeLive = kernel.liveShapes;
      const badCalls: [mode: 'distanceDistance' | 'angleDistance', d1: number, d2: number][] = [
        ['distanceDistance', 0, 1],
        ['distanceDistance', -1, 1],
        ['distanceDistance', 1, 0],
        ['distanceDistance', 1, -0.5],
        ['distanceDistance', Number.NaN, 1],
        ['distanceDistance', 1, Number.POSITIVE_INFINITY],
        ['angleDistance', 1, 0],
        ['angleDistance', 1, -0.1],
        ['angleDistance', 1, Math.PI / 2],
        ['angleDistance', 1, Math.PI],
        ['angleDistance', 1, Number.NaN],
      ];
      for (const [mode, d1, d2] of badCalls) {
        expect(() => kernel.chamfer(box, spec, mode, d1, d2)).toThrow();
        expect(kernel.liveShapes).toBe(beforeLive);
      }
    } finally {
      kernel.release(box);
    }
  });
});

describe('what chamfer hands back is never a body that meshes with a hole', () => {
  it('150 random chamfers (both modes, half on the coincidence c1 = 1): accepted chamfers are valid with 0 open edges and small tolerance; refused ones say why', async () => {
    let seed = 20261225;
    const rnd = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    let made = 0;
    let refused = 0;
    const holey: string[] = [];
    for (let i = 0; i < 150; i++) {
      const c1 = rnd() < 0.5 ? '1' : (0.3 + rnd() * 1.3).toFixed(3);
      const mode = rnd() < 0.65 ? 'distanceDistance' : 'angleDistance';
      const d1Num = 0.12 + rnd() * 0.65;
      const d1 = d1Num.toFixed(3);
      const d2Num = mode === 'distanceDistance' ? 0.12 + rnd() * 0.65 : 20 + rnd() * 50;
      const second = d2Num.toFixed(3);
      const smallest = mode === 'distanceDistance' ? Math.min(Number(d1), Number(second)) : Math.min(Number(d1), Number(d1) * Math.tan((Number(second) * Math.PI) / 180));

      const { r, chamfer } = await rebuilt(c1, d1, mode, second);
      if (chamfer.status !== 'ok') {
        refused++;
        expect(chamfer.message, `c1=${c1} ${mode} d1=${d1} second=${second}`).toBeTruthy();
        continue;
      }
      made++;
      const shape = r.body!.shape;
      const valid = kernel.isValid(shape);
      const open = openEdges(shape);
      const tol = maxTolerance(shape);
      if (!valid || open > 0 || tol > 0.25 * smallest) {
        holey.push(`c1=${c1} ${mode} d1=${d1} second=${second}: valid=${valid}, open=${open}, tol=${tol}, smallest=${smallest}`);
      }
    }
    expect(holey).toEqual([]);
    expect(made).toBeGreaterThan(15);
    expect(refused).toBeGreaterThan(15);
  }, 600000);
});
