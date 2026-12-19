/**
 * The kernel's side of a motion study's collision check (ADR 0301 S3, `motionClearance`), on shapes whose distances are known from their sizes:
 * a frame (60 × 60 with a 40 × 40 window) and a small block in the window, as one component; a cube as the other.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { IDENTITY_ROTATION, type Pose, type Vec3 } from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { motionClearance, Regenerator } from '@3db/regen';
import { build, extrude, front, rectangle, sketch } from '../phase1/builders';

let kernel: Kernel;
const shapes: Record<string, ShapeId> = {};
const kept: Regenerator[] = [];

beforeAll(async () => {
  kernel = await Kernel.load();
  const solver = await PlaneGcsSolver.create();
  const docs = {
    // x, y ∈ [−30, 30] with a window x, y ∈ [−20, 20]; z ∈ [0, 10]
    frame: build(sketch('s1', front, rectangle('o', -30, -30, 60, 60)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '10' }), sketch('s2', front, rectangle('w', -20, -20, 40, 40)), extrude('c1', 's2', 'cut', { type: 'throughAll', reverse: true })),
    // in the window: x ∈ [10, 14], y ∈ [−2, 2], z ∈ [0, 10]
    block: build(sketch('s1', front, rectangle('b', 10, -2, 4, 4)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '10' })),
    // a cube of 4 about its origin: x, y ∈ [−2, 2], z ∈ [0, 4]
    cube: build(sketch('s1', front, rectangle('c', -2, -2, 4, 4)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '4' })),
  };
  for (const [key, doc] of Object.entries(docs)) {
    const regen = new Regenerator(kernel, solver);
    kept.push(regen);
    shapes[key] = regen.rebuild(doc).body!.shape;
  }
});

const at = (position: Vec3): Pose => ({ position, rotation: [...IDENTITY_ROTATION] });
const here = at([0, 0, 0]);

describe('the collision check of a motion study, on the kernel (ADR 0301 S3)', () => {
  it('measures the nearest part, not the part with the nearest box: the cube in the window is 18 mm from the frame (whose box holds it), 8 from the block', () => {
    const check = motionClearance(
      kernel,
      [
        { id: 'fixture', body: 'base', parts: [{ part: 'frame', mirrored: false, pose: here }, { part: 'block', mirrored: false, pose: here }] },
        { id: 'slider', body: 'mover', parts: [{ part: 'cube', mirrored: false, pose: here }] },
      ],
      (k) => shapes[k] ?? null,
      new Set(['base']),
    );
    try {
      // the cube at x 0 (x ∈ [−2, 2]): the frame's box holds it (box gap 0) but the frame is 18 away (x −20); the block (x 10) is 8 away
      const inWindow = check.measure(new Map([['base', here], ['mover', at([0, 0, 3])]]), Infinity);
      expect(inWindow).toHaveLength(1);
      expect(inWindow[0]!.exact!.distance).toBeCloseTo(8, 9);
      // outside the frame: x ∈ [46, 50] is 16 from the frame (x 30), 32 from the block (x 14)
      const beside = check.measure(new Map([['base', here], ['mover', at([48, 0, 3])]]), Infinity);
      expect(beside[0]!.exact!.distance).toBeCloseTo(16, 9);
      // far: only the boxes' gap, as a lower bound
      const far = check.measure(new Map([['base', here], ['mover', at([200, 0, 3])]]), 10);
      expect(far[0]!.exact).toBeNull();
      expect(far[0]!.lower).toBeGreaterThan(10);
      expect(far[0]!.lower).toBeLessThanOrEqual(200 - 2 - 30);
      // the cube's corners from its own origin: (±2, ±2, 0…4)
      expect(check.reach('mover', [0, 0, 0])).toBeCloseTo(Math.hypot(2, 2, 4), 6);
    } finally {
      check.dispose();
    }
  });

  it('compares only units on different bodies, not both fixed: two cubes on one body overlap and are not a pair; nor are two fixed ones', () => {
    const check = motionClearance(
      kernel,
      [
        { id: 'a', body: 'mover', parts: [{ part: 'cube', mirrored: false, pose: here }] },
        { id: 'b', body: 'mover', parts: [{ part: 'cube', mirrored: false, pose: at([1, 0, 0]) }] },
        { id: 'f', body: 'base', parts: [{ part: 'frame', mirrored: false, pose: here }] },
        { id: 'g', body: 'base2', parts: [{ part: 'block', mirrored: false, pose: here }] },
      ],
      (k) => shapes[k] ?? null,
      new Set(['base', 'base2']),
    );
    try {
      const pairs = check.measure(new Map([['base', here], ['base2', here], ['mover', at([0, 0, 3])]]), Infinity);
      expect(pairs.map((p) => `${p.a}|${p.b}`).sort()).toEqual(['a|f', 'a|g', 'b|f', 'b|g']);
    } finally {
      check.dispose();
    }
  });

  it('a part moved by its location measures as its copy does, and a mirror is no location', () => {
    const turn = [0, -1, 0, 5, 1, 0, 0, -3, 0, 0, 1, 2]; // 90° about z, then (5, −3, 2)
    const moved = kernel.located(shapes.cube!, turn);
    const copy = kernel.transformed(shapes.cube!, turn);
    try {
      expect(kernel.distance(shapes.frame!, moved).distance).toBeCloseTo(kernel.distance(shapes.frame!, copy).distance, 12);
      expect(kernel.distance(shapes.block!, moved).distance).toBeCloseTo(kernel.distance(shapes.block!, copy).distance, 12);
      expect(kernel.extent(moved)).toEqual(kernel.extent(copy));
    } finally {
      kernel.release(moved);
      kernel.release(copy);
    }
    expect(() => kernel.located(shapes.cube!, [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0])).toThrow();
  });

  it('leaves no shape behind (liveShapes back where it was)', () => {
    const before = kernel.liveShapes;
    expect(before).toBeGreaterThan(0);
    const check = motionClearance(kernel, [{ id: 'f', body: 'base', parts: [{ part: 'frame', mirrored: false, pose: here }] }, { id: 'c', body: 'mover', parts: [{ part: 'cube', mirrored: true, pose: here }] }], (k) => shapes[k] ?? null, new Set(['base']));
    for (let i = 0; i < 5; i++) check.measure(new Map([['base', here], ['mover', at([i, 0, 3])]]), Infinity);
    check.dispose();
    expect(kernel.liveShapes).toBe(before);
  });
});
