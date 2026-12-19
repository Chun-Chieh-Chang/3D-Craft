import { describe, expect, it } from 'vitest';
import { MAX_OUTLINE_INTERSECTION_WORK, MAX_OUTLINE_SEGMENTS, outerContoursFromLines } from '@3db/kernel';
import {
  chamferDistance,
  closeContour,
  contourExcessLength,
  contourLength,
  hausdorffDistance,
  mismatchClusters,
  resampleClosedContour,
  segmentWithinTolerance,
  simplifyClosedContour,
  type OutlineEvaluationBudget,
  type Point2,
} from '@3db/regen';

const rectangle = (x0: number, y0: number, x1: number, y1: number): number[] => [x0, y0, x1, y0, x1, y1, x0, y1, x0, y0];
const points = (line: number[]): Point2[] => Array.from({ length: line.length / 2 }, (_, i) => [line[i * 2]!, line[i * 2 + 1]!] as Point2);
const bbox = (line: number[]) => {
  const xs = line.filter((_, i) => i % 2 === 0);
  const ys = line.filter((_, i) => i % 2 === 1);
  return { min: [Math.min(...xs), Math.min(...ys)], max: [Math.max(...xs), Math.max(...ys)] };
};

describe('visible-edge outer contours', () => {
  it('keeps the outside of a rectangle and ignores a connected interior cross', () => {
    const lines = [rectangle(0, 0, 10, 10), [5, 0, 5, 10], [0, 5, 10, 5]];
    const out = outerContoursFromLines(lines, 1e-7);
    expect(out).toHaveLength(1);
    expect(bbox(out[0]!)).toEqual({ min: [0, 0], max: [10, 10] });
    expect(contourLength(points(out[0]!))).toBeCloseTo(40, 8);
  });

  it('keeps outer material and islands while excluding nested hole boundaries', () => {
    const inRectangle = (p: Point2, x0: number, y0: number, x1: number, y1: number) => p[0] > x0 && p[0] < x1 && p[1] > y0 && p[1] < y1;
    const material = (p: Point2) => (inRectangle(p, 0, 0, 10, 10) && !inRectangle(p, 3, 3, 7, 7)) || inRectangle(p, 4, 4, 6, 6);
    const out = outerContoursFromLines([rectangle(0, 0, 10, 10), rectangle(3, 3, 7, 7), rectangle(4, 4, 6, 6)], 1e-7, material);
    expect(out).toHaveLength(2);
    expect(out.map(bbox)).toEqual([
      { min: [0, 0], max: [10, 10] },
      { min: [4, 4], max: [6, 6] },
    ]);
  });

  it('joins endpoints that fall in neighboring tolerance quantization bins', () => {
    const tolerance = 1e-7;
    const line = [0.49e-7, 0, 1, 0, 1, 1, 0.51e-7, 1, 0.49e-7, 0];
    const out = outerContoursFromLines([line], tolerance);
    expect(out).toHaveLength(1);
    expect(contourLength(points(out[0]!))).toBeCloseTo(4, 6);
  });

  it('retains a non-convex L contour exactly', () => {
    const out = outerContoursFromLines([[0, 0, 10, 0, 10, 4, 4, 4, 4, 10, 0, 10, 0, 0]], 1e-7);
    expect(out).toHaveLength(1);
    expect(bbox(out[0]!)).toEqual({ min: [0, 0], max: [10, 10] });
    expect(contourLength(points(out[0]!))).toBeCloseTo(40, 8);
  });

  it('splits crossing interior segments before tracing face cycles', () => {
    const out = outerContoursFromLines([rectangle(0, 0, 10, 10), [0, 0, 10, 10], [0, 10, 10, 0]], 1e-7);
    expect(out).toHaveLength(1);
    expect(bbox(out[0]!)).toEqual({ min: [0, 0], max: [10, 10] });
    expect(contourLength(points(out[0]!))).toBeCloseTo(40, 8);
  });

  it('retains disconnected outer components and rejects an invalid tolerance', () => {
    expect(outerContoursFromLines([rectangle(0, 0, 2, 2), rectangle(5, 5, 7, 8)], 1e-7)).toHaveLength(2);
    expect(() => outerContoursFromLines([rectangle(0, 0, 2, 2)], 0)).toThrow('joinTolerance');
    expect(() => outerContoursFromLines([rectangle(0, 0, 2, 2)], Number.NaN)).toThrow('joinTolerance');
  });

  it('classifies every cycle when visible edges connect separate material islands', () => {
    const material = (p: Point2) => (p[0] >= 0 && p[0] <= 2 && p[1] >= 0 && p[1] <= 2) || (p[0] >= 5 && p[0] <= 7 && p[1] >= 0 && p[1] <= 2);
    const out = outerContoursFromLines([rectangle(0, 0, 2, 2), rectangle(5, 0, 7, 2), [2, 1, 5, 1]], 1e-7, material);
    expect(out.map(bbox)).toEqual([
      { min: [0, 0], max: [2, 2] },
      { min: [5, 0], max: [7, 2] },
    ]);
  });

  it('rejects projected edge graphs that exceed explicit preprocessing budgets', () => {
    const segments = Array.from({ length: MAX_OUTLINE_SEGMENTS + 1 }, (_, i) => [i * 2, 0, i * 2 + 1, 0]);
    expect(() => outerContoursFromLines(segments, 1e-7)).toThrow('segment budget');
    const pairCount = Math.ceil((1 + Math.sqrt(1 + 8 * MAX_OUTLINE_INTERSECTION_WORK)) / 2);
    const disjoint = Array.from({ length: pairCount }, (_, i) => [i * 2, 0, i * 2 + 1, 0]);
    expect(() => outerContoursFromLines(disjoint, 1e-7)).toThrow('intersection budget');
  });
});

describe('vector contour comparison', () => {
  const square = points(rectangle(0, 0, 10, 10));

  it('resamples every segment, preserves its vertices and closes the contour', () => {
    const sampled = resampleClosedContour(square, 2);
    expect(sampled).toHaveLength(21);
    expect(sampled[0]).toEqual(sampled[sampled.length - 1]);
    expect(contourLength(sampled)).toBeCloseTo(40, 10);
    expect(() => resampleClosedContour(square, 0)).toThrow('spacing');
    expect(() => resampleClosedContour([[0, 0], [1, 0], [1, 0]], 0.5)).toThrow('three distinct points');
    const nearlyClosed: Point2[] = [[0, 0], [1, 0], [1, 1], [0, 1], [0, 1e-13]];
    expect(closeContour(nearlyClosed).at(-1)).toEqual([0, 0]);
    expect(resampleClosedContour(nearlyClosed, 0.5).at(-1)).toEqual([0, 0]);
  });

  it('reports exact directed distances for a unit translation', () => {
    expect(chamferDistance(square, closeContour(square), 0.5)).toEqual({ mean: 0, p95: 0, max: 0 });
    expect(chamferDistance(square, points(rectangle(1, 0, 11, 10)), 0.5)).toEqual({ mean: 0.5, p95: 1, max: 1 });
    expect(hausdorffDistance(square, points(rectangle(1, 0, 11, 10)), 0.5)).toBeCloseTo(1, 10);
  });

  it('measures missing length and groups a local mismatch in both model units', () => {
    const target = points(rectangle(0, 0, 10, 10));
    expect(contourExcessLength(square, target, 0.25, 0.1)).toBe(0);
    const bumped: Point2[] = [[0, 0], [5, 0], [5, 2], [10, 0], [10, 10], [0, 10], [0, 0]];
    const excess = contourExcessLength(bumped, target, 0.25, 0.5);
    expect(excess).toBeGreaterThan(3);
    const clusters = mismatchClusters(bumped, target, 0.25, 0.5);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.length).toBeCloseTo(excess, 10);
    expect(clusters[0]!.box.max[1]).toBe(2);
    const budget: OutlineEvaluationBudget = { remaining: 0 };
    expect(contourExcessLength(square, target, 0.25, 0.1, budget)).toBeGreaterThan(0);
    expect(budget.exhausted).toBe(true);
  });

  it('rejects impossible sampling budgets and out-of-range coordinates before allocating', () => {
    expect(() => resampleClosedContour(square, Number.MIN_VALUE)).toThrow('sampling budget');
    expect(() => hausdorffDistance(square, square, Number.MIN_VALUE)).toThrow('sampling budget');
    expect(() => hausdorffDistance([[-1e200, 0], [1e200, 0], [0, 1], [-1e200, 0]], square, 1)).toThrow('coordinates');
  });

  it('keeps segment interiors in the comparison when spacing is coarser than the edges', () => {
    const first: Point2[] = [[0, 0], [10, 0], [0, 10], [0, 0]];
    const second: Point2[] = [[0, 0], [10, 0], [10, 10], [0, 0]];
    expect(hausdorffDistance(first, second, 1000)).toBeGreaterThan(1);
    expect(contourExcessLength(first, second, 1000, 0.1)).toBeGreaterThan(0);
  });

  it('certifies whole segments instead of accepting gaps between coarse samples', () => {
    const comb: Point2[] = [
      [-0.05, -2], [-0.05, 0], [0.05, 0], [0.05, -2],
      [0.95, -2], [0.95, 0], [1.05, 0], [1.05, -2],
      [1.95, -2], [1.95, 0], [2.05, 0], [2.05, -2],
      [2.95, -2], [2.95, 0], [3.05, 0], [3.05, -2],
      [3.95, -2], [3.95, 0], [4.05, 0], [4.05, -2], [-0.05, -2],
    ];
    expect(segmentWithinTolerance([0, 0], [4, 0], comb, 0.1)).toBe(false);
    expect(segmentWithinTolerance([0, 0], [0.1, 0], comb, 0.1)).toBe(true);
    expect(segmentWithinTolerance([0, 0], [4, 0], [[0, 0], [4, 0]], 0)).toBe(true);
    expect(segmentWithinTolerance([0, 0], [4, 0], [[0, 0], [2, 0], [4, 0]], 0)).toBe(true);
    expect(segmentWithinTolerance([0, 0], [4, 0], [[0, 0], [3, 0]], 0)).toBe(false);
    expect(segmentWithinTolerance([0, 0], [10, 0], [[0, 0.5], [10, 0.5]], 0.5)).toBe(true);
    expect(segmentWithinTolerance([0, 0], [10, 0], [[0, 0.5], [10, 0.5]], 0.5 - 1e-12)).toBe(false);
    expect(segmentWithinTolerance([0, 0], [10, 0], [[0, 0.5], [5, 10], [10, 0.5]], 0.5)).toBe(false);
  });

  it('simplifies collinear points without changing the contour', () => {
    const dense: Point2[] = [[0, 0], [2, 0], [4, 0], [6, 0], [8, 0], [10, 0], [10, 5], [10, 10], [5, 10], [0, 10], [0, 0]];
    expect(simplifyClosedContour(dense, 1e-6)).toEqual(square);
    expect(() => simplifyClosedContour(dense, -1)).toThrow('tolerance');
    expect(() => simplifyClosedContour(dense, 1e-6, 1)).toThrow('simplification budget');
  });
});
