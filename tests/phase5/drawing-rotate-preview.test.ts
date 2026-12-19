/**
 * ADR 0280: the preview of an axonometric view being turned. The truth it is held against is the exact projection of the same part (`projectDrawingView`): the
 * preview must cover the same rectangle of the view, so that nothing jumps when the lines come.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { mergePreviewMeshes, previewExtent, rasterizePreview, type PreviewMesh } from '@3db/drawing';
import { orientationAxes, viewVectors, type ViewAxes } from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { projectDrawingView, Regenerator } from '@3db/regen';
import { build, extrude, front, rectangle, sketch } from '../phase1/builders';

let kernel: Kernel;
let plate: ShapeId;
let mesh: PreviewMesh;
const kept: Regenerator[] = [];
const here = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] };

beforeAll(async () => {
  kernel = await Kernel.load();
  const regen = new Regenerator(kernel, await PlaneGcsSolver.create());
  kept.push(regen);
  plate = regen.rebuild(build(sketch('s1', front, rectangle('a', 0, 0, 40, 30)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '20' }))).body!.shape;
  mesh = mergePreviewMeshes([kernel.mesh(plate)]);
});

const projected = (axes: ViewAxes) => {
  const lines = projectDrawingView(kernel, [{ shape: plate, pose: here, mirrored: false }], axes);
  const all = [...lines.visible, ...lines.hidden];
  const xs = all.flatMap((l) => l.filter((_, i) => i % 2 === 0));
  const ys = all.flatMap((l) => l.filter((_, i) => i % 2 === 1));
  return { min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] };
};

describe('the preview of a view being turned', () => {
  const cases: [string, ViewAxes][] = [
    ['front', viewVectors('front')],
    ['isometric', viewVectors('isometric')],
    ['turned', orientationAxes({ azimuth: -62, elevation: 18, roll: 25 })],
    ['from below', orientationAxes({ azimuth: 150, elevation: -55, roll: -80 })],
  ];
  it.each(cases)('covers the rectangle the exact projection covers: %s', (_, axes) => {
    const exact = projected(axes);
    const [w, h] = previewExtent(mesh, axes);
    expect(w).toBeCloseTo(exact.max[0]! - exact.min[0]!, 3);
    expect(h).toBeCloseTo(exact.max[1]! - exact.min[1]!, 3);
    const raster = rasterizePreview(mesh, axes, 8, true)!;
    // the image is the part with a pixel of margin
    for (const k of [0, 1] as const) {
      expect(Math.abs(raster.box.min[k] - exact.min[k]!)).toBeLessThan(0.3);
      expect(Math.abs(raster.box.max[k] - exact.max[k]!)).toBeLessThan(0.3);
    }
  });

  /** The colour at a point of the view (mm). */
  const at = (r: NonNullable<ReturnType<typeof rasterizePreview>>, x: number, y: number) => {
    const i = Math.floor((x - r.box.min[0]) * r.px);
    const j = Math.floor((r.box.max[1] - y) * r.px);
    return [...r.rgba.slice((j * r.width + i) * 4, (j * r.width + i) * 4 + 4)];
  };
  const inked = (r: NonNullable<ReturnType<typeof rasterizePreview>>, x: number, y: number) => {
    for (let dx = -2; dx <= 2; dx++) for (let dy = -2; dy <= 2; dy++) {
      const c = at(r, x + dx / r.px, y + dy / r.px);
      if (c[3] === 255 && c[0] === 34) return true;
    }
    return false;
  };

  it('draws the edges in front and not those behind, shaded or not', () => {
    // a near square of side 10 over the middle of a far one of side 30: the far square's own edges show, the near one's too, a far edge behind the near face does not
    const square = (half: number, z: number) => [-half, -half, z, half, -half, z, half, half, z, -half, half, z];
    const quad = (o: number) => [o, o + 1, o + 2, o, o + 2, o + 3];
    const behind = [-15, 0, 0, 15, 0, 0];
    const two: PreviewMesh = {
      positions: Float32Array.from([...square(15, 0), ...square(5, 10)]),
      normals: Float32Array.from(Array.from({ length: 8 }, () => [0, 0, 1]).flat()),
      indices: Uint32Array.from([...quad(0), ...quad(4)]),
      edgePoints: Float32Array.from(behind),
      edgeRanges: Int32Array.from([0, 2]),
    };
    for (const shaded of [true, false]) {
      const r = rasterizePreview(two, viewVectors('front'), 10, shaded)!;
      expect(inked(r, -10, 0)).toBe(true);
      expect(inked(r, 10, 0)).toBe(true);
      expect(inked(r, 0, 0)).toBe(false);
      // unshaded, the faces are clear (but still hide)
      expect(at(r, 0, 8)[3]).toBe(shaded ? 255 : 0);
    }
  });

  it('puts several meshes together, indices and edges following', () => {
    const one = kernel.mesh(plate);
    const both = mergePreviewMeshes([one, one]);
    const n = one.positions.length / 3;
    expect(both.positions.length).toBe(2 * one.positions.length);
    expect(both.indices[one.indices.length]).toBe(one.indices[0]! + n);
    expect(both.edgeRanges.length).toBe((one.edgeRanges.length / 3) * 4);
    const half = both.edgeRanges.length / 2;
    expect(both.edgeRanges[half]).toBe(one.edgeRanges[0]! + one.edgePoints.length / 3);
    expect(both.edgeRanges[half + 1]).toBe(one.edgeRanges[1]);
    // a box has twelve edges
    expect(one.edgeRanges.length / 3).toBe(12);
  });
});
