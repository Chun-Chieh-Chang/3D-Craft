export type Point2 = [number, number];

export const MAX_OUTLINE_COORDINATE = 1e100;
export const MAX_OUTLINE_SAMPLES = 250_000;

export interface DistanceSummary {
  mean: number;
  p95: number;
  max: number;
}

export interface MismatchCluster {
  points: Point2[];
  length: number;
  box: { min: Point2; max: Point2 };
}

const distance = (a: Point2, b: Point2): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function contourLength(points: readonly Point2[]): number {
  let length = 0;
  for (let i = 1; i < points.length; i++) length += distance(points[i - 1]!, points[i]!);
  return length;
}

export function closeContour(points: readonly Point2[]): Point2[] {
  if (points.length === 0) return [];
  const out = points.map((p) => [p[0], p[1]] as Point2);
  if (out[0]![0] !== out[out.length - 1]![0] || out[0]![1] !== out[out.length - 1]![1]) out.push([...out[0]!]);
  return out;
}

export function assertOutlineContour(points: readonly Point2[]): void {
  for (const p of points) {
    if (!p.every((value) => Number.isFinite(value) && Math.abs(value) <= MAX_OUTLINE_COORDINATE)) {
      throw new Error(`outline coordinates must be finite and within ±${MAX_OUTLINE_COORDINATE}`);
    }
  }
}

export function resampleClosedContour(points: readonly Point2[], spacing: number): Point2[] {
  if (!(Number.isFinite(spacing) && spacing > 0)) throw new Error('spacing must be a finite positive number');
  assertOutlineContour(points);
  const contour = closeContour(points);
  if (new Set(contour.map(([x, y]) => `${x},${y}`)).size < 3) throw new Error('a closed contour needs at least three distinct points');
  const perimeter = contourLength(contour);
  if (!(Number.isFinite(perimeter) && perimeter > 0)) throw new Error('a closed contour must have finite positive length');
  const out: Point2[] = [];
  let sampled = 0;
  for (let i = 1; i < contour.length; i++) {
    const a = contour[i - 1]!;
    const b = contour[i]!;
    const length = distance(a, b);
    if (length === 0) continue;
    const requested = length / spacing;
    if (!Number.isFinite(requested) || requested > MAX_OUTLINE_SAMPLES) throw new Error('outline sampling budget exceeded; increase spacing');
    const count = Math.max(2, Math.ceil(requested));
    sampled += count;
    if (sampled > MAX_OUTLINE_SAMPLES) throw new Error('outline sampling budget exceeded; increase spacing');
    for (let j = 0; j < count; j++) {
      const t = j / count;
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
    }
  }
  out.push([...out[0]!]);
  return out;
}

function subdivideClosedContour(points: readonly Point2[], spacing: number): Point2[] {
  return resampleClosedContour(points, spacing);
}

export function pointToContourDistance(p: Point2, contour: readonly Point2[]): number {
  let best = Infinity;
  for (let i = 1; i < contour.length; i++) {
    const a = contour[i - 1]!;
    const b = contour[i]!;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const length2 = dx * dx + dy * dy;
    const t = length2 > 0 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2)) : 0;
    best = Math.min(best, distance(p, [a[0] + t * dx, a[1] + t * dy]));
  }
  return best;
}

export function directedDistances(source: readonly Point2[], target: readonly Point2[]): number[] {
  return source.map((p) => pointToContourDistance(p, target));
}

export function summarizeDistances(values: readonly number[]): DistanceSummary {
  if (values.length === 0) throw new Error('at least one distance is required');
  const sorted = [...values].sort((a, b) => a - b);
  const sum = sorted.reduce((n, value) => n + value, 0);
  return {
    mean: sum / sorted.length,
    p95: sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!,
    max: sorted[sorted.length - 1]!,
  };
}

export function chamferDistance(a: readonly Point2[], b: readonly Point2[], spacing: number): DistanceSummary {
  const left = resampleClosedContour(a, spacing);
  const right = resampleClosedContour(b, spacing);
  return summarizeDistances([...directedDistances(left, right), ...directedDistances(right, left)]);
}

export function hausdorffDistance(a: readonly Point2[], b: readonly Point2[], spacing: number): number {
  const left = [...resampleClosedContour(a, spacing), ...closeContour(a)];
  const right = [...resampleClosedContour(b, spacing), ...closeContour(b)];
  const leftMax = directedDistances(left, right).reduce((max, value) => Math.max(max, value), 0);
  const rightMax = directedDistances(right, left).reduce((max, value) => Math.max(max, value), 0);
  return Math.max(leftMax, rightMax);
}

interface EvaluationBudget {
  remaining: number;
  exhausted?: boolean;
}

export type OutlineEvaluationBudget = EvaluationBudget;

function segmentCoveredByContour(a: Point2, b: Point2, target: readonly Point2[]): boolean {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  if (length2 === 0) return pointToContourDistance(a, target) === 0;
  const intervals: [number, number][] = [];
  for (let i = 1; i < target.length; i++) {
    const c = target[i - 1]!;
    const d = target[i]!;
    const ex = d[0] - c[0];
    const ey = d[1] - c[1];
    if ((a[0] - c[0]) * ey - (a[1] - c[1]) * ex !== 0 || (b[0] - c[0]) * ey - (b[1] - c[1]) * ex !== 0) continue;
    const t0 = ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / length2;
    const t1 = ((d[0] - a[0]) * dx + (d[1] - a[1]) * dy) / length2;
    const lo = Math.max(0, Math.min(t0, t1));
    const hi = Math.min(1, Math.max(t0, t1));
    if (hi >= lo) intervals.push([lo, hi]);
  }
  intervals.sort((left, right) => left[0] - right[0]);
  let covered = 0;
  for (const [lo, hi] of intervals) {
    if (lo > covered) return false;
    covered = Math.max(covered, hi);
    if (covered >= 1) return true;
  }
  return false;
}

function endpointsWithinToleranceOfSameSegment(a: Point2, b: Point2, target: readonly Point2[], tolerance: number): boolean {
  for (let i = 1; i < target.length; i++) {
    const c = target[i - 1]!;
    const d = target[i]!;
    if (perpendicularDistance(a, c, d) <= tolerance && perpendicularDistance(b, c, d) <= tolerance) return true;
  }
  return false;
}

function segmentWithinToleranceBudget(a: Point2, b: Point2, target: readonly Point2[], tolerance: number, budget: EvaluationBudget): boolean {
  if (tolerance === 0) return segmentCoveredByContour(a, b, target);
  const stack: [Point2, Point2][] = [[a, b]];
  while (stack.length > 0) {
    if (budget.remaining-- <= 0) {
      budget.exhausted = true;
      return false;
    }
    const [left, right] = stack.pop()!;
    const leftDistance = pointToContourDistance(left, target);
    const rightDistance = pointToContourDistance(right, target);
    const maximum = Math.max(leftDistance, rightDistance);
    const slack = Number.EPSILON * 64 * Math.max(1, tolerance, Math.abs(left[0]), Math.abs(left[1]), Math.abs(right[0]), Math.abs(right[1]));
    if (maximum > tolerance + slack) return false;
    if (endpointsWithinToleranceOfSameSegment(left, right, target, tolerance + slack)) continue;
    if (maximum + distance(left, right) / 2 <= tolerance + slack) continue;
    const midpoint: Point2 = [(left[0] + right[0]) / 2, (left[1] + right[1]) / 2];
    if (midpoint[0] === left[0] && midpoint[1] === left[1]) return false;
    stack.push([left, midpoint], [midpoint, right]);
  }
  return true;
}

export function segmentWithinTolerance(a: Point2, b: Point2, target: readonly Point2[], tolerance: number, maxEvaluations = MAX_OUTLINE_SAMPLES): boolean {
  if (!(Number.isFinite(tolerance) && tolerance >= 0)) throw new Error('tolerance must be a finite non-negative number');
  if (!Number.isInteger(maxEvaluations) || maxEvaluations <= 0) throw new Error('maxEvaluations must be a positive integer');
  assertOutlineContour([a, b, ...target]);
  return segmentWithinToleranceBudget(a, b, target, tolerance, { remaining: maxEvaluations });
}

export function contourExcessLength(source: readonly Point2[], target: readonly Point2[], spacing: number, tolerance: number, budget: OutlineEvaluationBudget = { remaining: MAX_OUTLINE_SAMPLES }): number {
  if (!(Number.isFinite(tolerance) && tolerance >= 0)) throw new Error('tolerance must be a finite non-negative number');
  const points = subdivideClosedContour(source, spacing);
  let excess = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    if (!segmentWithinToleranceBudget(a, b, target, tolerance, budget)) excess += distance(a, b);
  }
  return excess;
}

export function mismatchClusters(source: readonly Point2[], target: readonly Point2[], spacing: number, tolerance: number, budget: OutlineEvaluationBudget = { remaining: MAX_OUTLINE_SAMPLES }): MismatchCluster[] {
  if (!(Number.isFinite(tolerance) && tolerance >= 0)) throw new Error('tolerance must be a finite non-negative number');
  const points = subdivideClosedContour(source, spacing);
  const clusters: MismatchCluster[] = [];
  let current: Point2[] = [];
  let currentLength = 0;
  const flush = () => {
    if (current.length === 0) return;
    const xs = current.map((p) => p[0]);
    const ys = current.map((p) => p[1]);
    clusters.push({ points: current, length: currentLength, box: { min: [xs.reduce((a, b) => Math.min(a, b), Infinity), ys.reduce((a, b) => Math.min(a, b), Infinity)], max: [xs.reduce((a, b) => Math.max(a, b), -Infinity), ys.reduce((a, b) => Math.max(a, b), -Infinity)] } });
    current = [];
    currentLength = 0;
  };
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const outside = !segmentWithinToleranceBudget(a, b, target, tolerance, budget);
    if (outside) {
      if (current.length === 0) current.push(a);
      current.push(b);
      currentLength += distance(a, b);
    } else flush();
  }
  flush();
  return clusters;
}

function perpendicularDistance(p: Point2, a: Point2, b: Point2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const length2 = dx * dx + dy * dy;
  if (length2 === 0) return distance(p, a);
  const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length2));
  return distance(p, [a[0] + t * dx, a[1] + t * dy]);
}

export function simplifyClosedContour(points: readonly Point2[], tolerance: number, maxEvaluations = MAX_OUTLINE_SAMPLES): Point2[] {
  if (!(Number.isFinite(tolerance) && tolerance >= 0)) throw new Error('tolerance must be a finite non-negative number');
  if (!Number.isInteger(maxEvaluations) || maxEvaluations <= 0) throw new Error('maxEvaluations must be a positive integer');
  const contour = closeContour(points);
  if (contour.length <= 4) return contour;
  const open = contour.slice(0, -1);
  let anchor = 0;
  for (let i = 1; i < open.length; i++) if (open[i]![0] < open[anchor]![0] || (open[i]![0] === open[anchor]![0] && open[i]![1] < open[anchor]![1])) anchor = i;
  const rotated = [...open.slice(anchor), ...open.slice(0, anchor)];
  const keep = new Uint8Array(rotated.length);
  keep[0] = 1;
  keep[rotated.length - 1] = 1;
  const stack: [number, number][] = [[0, rotated.length - 1]];
  let evaluations = 0;
  while (stack.length) {
    const [first, last] = stack.pop()!;
    let furthest = -1;
    let maxDistance = tolerance;
    for (let i = first + 1; i < last; i++) {
      if (evaluations++ >= maxEvaluations) throw new Error('outline simplification budget exceeded');
      const d = perpendicularDistance(rotated[i]!, rotated[first]!, rotated[last]!);
      if (d > maxDistance) {
        maxDistance = d;
        furthest = i;
      }
    }
    if (furthest >= 0) {
      keep[furthest] = 1;
      stack.push([first, furthest], [furthest, last]);
    }
  }
  const simplified = rotated.filter((_, i) => keep[i] === 1);
  return closeContour(simplified);
}
