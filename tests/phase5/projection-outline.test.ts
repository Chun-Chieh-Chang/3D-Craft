import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readPartFile } from '@3db/io';
import { Kernel, type Frame, type Region, type ShapeId } from '@3db/kernel';
import { viewVectors, type ViewName } from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { projectDrawingView, Regenerator } from '@3db/regen';

let kernel: Kernel;
let solver: PlaneGcsSolver;
let plate: ShapeId;
let regen: Regenerator;

beforeAll(async () => {
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
  const doc = (await readPartFile(new Uint8Array(readFileSync(new URL('../golden/locating-plate.3dbx', import.meta.url))))).doc;
  regen = new Regenerator(kernel, solver);
  plate = regen.rebuild(doc).body!.shape;
});

afterAll(() => {
  regen.dispose();
});

const view = (name: ViewName) => projectDrawingView(kernel, [{ shape: plate, pose: { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, mirrored: false }], viewVectors(name), undefined, false, true);

const bounds = (line: number[]) => {
  const xs = line.filter((_, i) => i % 2 === 0);
  const ys = line.filter((_, i) => i % 2 === 1);
  return { min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] };
};

describe('exact HLR outer contour', () => {
  it('top view has only the 120 by 80 plate outline, not the six hole loops', () => {
    const projected = view('top');
    expect(projected.outline).toHaveLength(1);
    const box = bounds(projected.outline![0]!);
    expect(box.min[0]).toBeCloseTo(-60, 6);
    expect(box.min[1]).toBeCloseTo(-40, 6);
    expect(box.max[0]).toBeCloseTo(60, 6);
    expect(box.max[1]).toBeCloseTo(40, 6);
  });

  it('front view has only the 120 by 15 rectangular outline', () => {
    const projected = view('front');
    expect(projected.outline).toHaveLength(1);
    const box = bounds(projected.outline![0]!);
    expect(box.min[0]).toBeCloseTo(-60, 6);
    expect(box.min[1]).toBeCloseTo(0, 6);
    expect(box.max[0]).toBeCloseTo(60, 6);
    expect(box.max[1]).toBeCloseTo(15, 6);
  });

  it('classifies material when the part is far from the projection origin', () => {
    const projected = projectDrawingView(
      kernel,
      [{ shape: plate, pose: { position: [0, 100, 0], rotation: [0, 0, 0, 1] }, mirrored: false }],
      viewVectors('top'),
      undefined,
      false,
      true,
    );
    expect(projected.outline).toHaveLength(1);
    const box = bounds(projected.outline![0]!);
    expect(box.min[0]).toBeCloseTo(-60, 6);
    expect(box.min[1]).toBeCloseTo(-40, 6);
    expect(box.max[0]).toBeCloseTo(60, 6);
    expect(box.max[1]).toBeCloseTo(40, 6);
  });

  it('keeps a real material island inside a hole as its own outer contour', () => {
    const rectangle = (outer: [number, number][], holes: [number, number][][]): Region => {
      const line = (points: [number, number][], prefix: string) => points.map((a, i) => ({
        kind: 'line' as const,
        a,
        b: points[(i + 1) % points.length]!,
        source: `${prefix}${i}`,
      }));
      return { outer: line(outer, 'outer'), holes: holes.map((points, i) => line(points, `hole${i}-`)) };
    };
    const frame = (z: number): Frame => ({ origin: [0, 0, z], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] });
    const outer: [number, number][] = [[0, 0], [20, 0], [20, 20], [0, 20]];
    const hole: [number, number][] = [[5, 5], [5, 15], [15, 15], [15, 5]];
    const island: [number, number][] = [[8, 8], [12, 8], [12, 12], [8, 12]];
    let ring: ShapeId | undefined;
    let post: ShapeId | undefined;
    try {
      ring = kernel.extrude(frame(0), [rectangle(outer, [hole])], [0, 0, 8]).shape;
      post = kernel.extrude(frame(0), [rectangle(island, [])], [0, 0, 8]).shape;
      const pose = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] };
      const projected = projectDrawingView(
        kernel,
        [{ shape: ring, pose, mirrored: false }, { shape: post, pose, mirrored: false }],
        viewVectors('flat'),
        undefined,
        false,
        true,
      );
      expect(projected.outline).toHaveLength(2);
      const boxes = projected.outline!.map((line) => bounds(line));
      expect(boxes).toEqual(expect.arrayContaining([
        { min: [0, 0], max: [20, 20] },
        { min: [8, 8], max: [12, 12] },
      ]));
    } finally {
      if (ring !== undefined) kernel.release(ring);
      if (post !== undefined) kernel.release(post);
    }
  });

  it('asking for outlines does not retain shape handles', () => {
    view('front');
    const live = kernel.liveShapes;
    for (const name of ['front', 'top', 'right', 'isometric'] as const) view(name);
    expect(kernel.liveShapes).toBe(live);
  });
});
