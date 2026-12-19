/**
 * One-to-one comparison of outer contours, shared by the MCP tool and the Web outline-check panel (P4). The metrics
 * and the evaluation budget are the same on both sides; only the source of the contours differs.
 */
import {
  assertOutlineContour,
  chamferDistance,
  contourExcessLength,
  contourLength,
  hausdorffDistance,
  mismatchClusters,
  type DistanceSummary,
  type MismatchCluster,
  type OutlineEvaluationBudget,
  type Point2,
} from './outlineMath';

export const MAX_VERIFY_CONTOURS = 256;
export const MAX_COMPARISON_WORK = 10_000_000;

export interface OutlineMatch {
  referenceIndex: number;
  actualIndex: number;
  hausdorff: number;
  chamfer: DistanceSummary;
  referenceExcessLength: number;
  actualExcessLength: number;
  referenceMismatchClusters: MismatchCluster[];
  actualMismatchClusters: MismatchCluster[];
  accepted: boolean;
}

export interface OutlineSetComparison {
  accepted: boolean;
  reason?: string;
  matchedContourCount: number;
  maxHausdorff: number | null;
  maxChamfer: number | null;
  unmatchedReference: number;
  unmatchedActual: number;
  referenceExcessLength: number;
  actualExcessLength: number;
  mismatchClusterCount: number;
  matches: OutlineMatch[];
  unmatched: { side: 'reference' | 'actual'; index: number; length: number }[];
}

function minimumCostAssignment(cost: readonly (readonly number[])[]): number[] {
  const rows = cost.length;
  const columns = cost[0]?.length ?? 0;
  const rowPotential = new Array<number>(rows + 1).fill(0);
  const columnPotential = new Array<number>(columns + 1).fill(0);
  const matchedRow = new Array<number>(columns + 1).fill(0);
  const previousColumn = new Array<number>(columns + 1).fill(0);
  for (let row = 1; row <= rows; row++) {
    matchedRow[0] = row;
    let column = 0;
    const minimum = new Array<number>(columns + 1).fill(Infinity);
    const used = new Array<boolean>(columns + 1).fill(false);
    do {
      used[column] = true;
      const currentRow = matchedRow[column]!;
      let delta = Infinity;
      let nextColumn = 0;
      for (let candidate = 1; candidate <= columns; candidate++) {
        if (used[candidate]) continue;
        const reduced = cost[currentRow - 1]![candidate - 1]! - rowPotential[currentRow]! - columnPotential[candidate]!;
        if (reduced < minimum[candidate]!) {
          minimum[candidate] = reduced;
          previousColumn[candidate] = column;
        }
        if (minimum[candidate]! < delta) {
          delta = minimum[candidate]!;
          nextColumn = candidate;
        }
      }
      for (let candidate = 0; candidate <= columns; candidate++) {
        if (used[candidate]) {
          const activeRow = matchedRow[candidate]!;
          rowPotential[activeRow] = rowPotential[activeRow]! + delta;
          columnPotential[candidate] = columnPotential[candidate]! - delta;
        } else minimum[candidate] = minimum[candidate]! - delta;
      }
      column = nextColumn;
    } while (matchedRow[column] !== 0);
    do {
      const next = previousColumn[column]!;
      matchedRow[column] = matchedRow[next]!;
      column = next;
    } while (column !== 0);
  }
  const assignment = new Array<number>(rows).fill(-1);
  for (let column = 1; column <= columns; column++) if (matchedRow[column] !== 0) assignment[matchedRow[column]! - 1] = column - 1;
  return assignment;
}

export function compareOutlineSets(reference: readonly Point2[][], actual: readonly Point2[][], spacing: number, tolerance: number): OutlineSetComparison {
  if (!(Number.isFinite(spacing) && spacing > 0)) throw new Error('spacing must be a finite positive number');
  if (!(Number.isFinite(tolerance) && tolerance >= 0)) throw new Error('tolerance must be a finite non-negative number');
  if (reference.length === 0 || actual.length === 0) throw new Error('both sides need at least one outer contour');
  if (reference.length > MAX_VERIFY_CONTOURS || actual.length > MAX_VERIFY_CONTOURS) throw new Error(`at most ${MAX_VERIFY_CONTOURS} contours per side can be compared`);
  for (const contour of [...reference, ...actual]) assertOutlineContour(contour);
  let work = 0;
  for (const left of reference) for (const right of actual) {
    const leftSamples = Math.max(2 * left.length, Math.ceil(contourLength(left) / spacing));
    const rightSamples = Math.max(2 * right.length, Math.ceil(contourLength(right) / spacing));
    work += leftSamples * right.length + rightSamples * left.length + leftSamples + rightSamples;
    if (!Number.isFinite(work) || work > MAX_COMPARISON_WORK) throw new Error('outline comparison budget exceeded; increase spacing or reduce contour detail');
  }
  const evaluationBudget: OutlineEvaluationBudget = { remaining: MAX_COMPARISON_WORK };
  const metrics = reference.map((contour, i) => actual.map((other, j) => {
    const distance = hausdorffDistance(contour, other, spacing);
    const referenceExcessLength = contourExcessLength(contour, other, spacing, tolerance, evaluationBudget);
    const actualExcessLength = contourExcessLength(other, contour, spacing, tolerance, evaluationBudget);
    if (evaluationBudget.exhausted) throw new Error('outline comparison evaluation budget exceeded; increase spacing or reduce contour detail');
    return { i, j, contour, other, distance, referenceExcessLength, actualExcessLength, accepted: referenceExcessLength === 0 && actualExcessLength === 0 };
  }));
  const referenceRows = reference.length <= actual.length;
  const rows = referenceRows ? metrics : metrics[0]!.map((_, j) => metrics.map((row) => row[j]!));
  const penalty = rows.reduce((sum, row) => sum + row.reduce((max, pair) => Math.max(max, pair.distance), 0), 0) + 1;
  const assignment = minimumCostAssignment(rows.map((row) => row.map((pair) => pair.distance + (pair.accepted ? 0 : penalty))));
  const assigned: OutlineMatch[] = assignment.map((column, row) => {
    const pair = rows[row]![column]!;
    return {
      referenceIndex: pair.i,
      actualIndex: pair.j,
      hausdorff: pair.distance,
      chamfer: chamferDistance(pair.contour, pair.other, spacing),
      referenceExcessLength: pair.referenceExcessLength,
      actualExcessLength: pair.actualExcessLength,
      referenceMismatchClusters: mismatchClusters(pair.contour, pair.other, spacing, tolerance, evaluationBudget),
      actualMismatchClusters: mismatchClusters(pair.other, pair.contour, spacing, tolerance, evaluationBudget),
      accepted: pair.accepted,
    };
  });
  if (evaluationBudget.exhausted) throw new Error('outline comparison evaluation budget exceeded; increase spacing or reduce contour detail');
  assigned.sort((a, b) => a.referenceIndex - b.referenceIndex);
  const usedReference = new Set(assigned.map((match) => match.referenceIndex));
  const usedActual = new Set(assigned.map((match) => match.actualIndex));
  const unmatchedReference = reference.length - usedReference.size;
  const unmatchedActual = actual.length - usedActual.size;
  const unmatched = [
    ...reference.flatMap((contour, index) => usedReference.has(index) ? [] : [{ side: 'reference' as const, index, length: contourLength(contour) }]),
    ...actual.flatMap((contour, index) => usedActual.has(index) ? [] : [{ side: 'actual' as const, index, length: contourLength(contour) }]),
  ];
  const maxHausdorff = unmatched.length > 0 ? null : assigned.reduce((max, match) => Math.max(max, match.hausdorff), 0);
  const accepted = unmatched.length === 0 && assigned.every((match) => match.accepted);
  const reason = accepted
    ? undefined
    : unmatched.length > 0
      ? `${unmatchedReference} reference and ${unmatchedActual} actual contour(s) are unmatched`
      : assigned.some((match) => match.referenceExcessLength > 0 || match.actualExcessLength > 0)
        ? 'contour length remains outside the tolerance band'
        : `maximum Hausdorff distance ${maxHausdorff} mm exceeds tolerance ${tolerance} mm`;
  return {
    accepted,
    ...(reason ? { reason } : {}),
    matchedContourCount: assigned.length,
    maxHausdorff,
    maxChamfer: assigned.length > 0 ? assigned.reduce((max, match) => Math.max(max, match.chamfer.max), 0) : null,
    unmatchedReference,
    unmatchedActual,
    referenceExcessLength: assigned.reduce((sum, match) => sum + match.referenceExcessLength, 0) + unmatched.filter((item) => item.side === 'reference').reduce((sum, item) => sum + item.length, 0),
    actualExcessLength: assigned.reduce((sum, match) => sum + match.actualExcessLength, 0) + unmatched.filter((item) => item.side === 'actual').reduce((sum, item) => sum + item.length, 0),
    mismatchClusterCount: assigned.reduce((sum, match) => sum + match.referenceMismatchClusters.length + match.actualMismatchClusters.length, 0),
    matches: assigned,
    unmatched,
  };
}
