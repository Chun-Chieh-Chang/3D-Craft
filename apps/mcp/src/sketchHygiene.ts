import { isDimension, type PartDoc, type SketchFeature } from '@3db/model';
import type { PartSummary } from './session';

export type SketchHygieneIssue = 'unconstrained' | 'under_defined' | 'not_fully_defined' | 'fixed_geometry' | 'no_dimensions';

export interface SketchHygieneItem {
  id: string;
  name: string;
  entities: number;
  constraints: number;
  dimensions: number;
  fixed: number;
  status: string;
  dof: number;
  issues: SketchHygieneIssue[];
}

export interface SketchHygieneReport {
  totalSketches: number;
  fullyDefinedSketches: number;
  unconstrainedSketches: string[];
  fixedSketches: string[];
  undimensionedSketches: string[];
  underDefinedSketches: SketchHygieneItem[];
  pass: boolean;
}

/** True when the sketch has free (non-construction, non-projected) curve geometry and at least one non-projected point that should be driven by real engineering dimensions. */
function needsDimensions(sk: SketchFeature): boolean {
  const hasFreeCurve = sk.entities.some(
    (e) => e.type !== 'point' && e.type !== 'text' && !e.construction && !('ref' in e && e.ref),
  );
  if (!hasFreeCurve) return false;
  const hasFreePoint = sk.entities.some(
    (e) => e.type === 'point' && !e.construction && !e.ref && !e.pierce,
  );
  return hasFreePoint;
}

/**
 * Deterministic Layer-1 Sketch Hygiene Gate:
 * Every active (non-suppressed) sketch with geometry must be fully defined (status === 'fully', dof === 0),
 * must not rely on raw hardcoded coordinates with an empty constraint list,
 * must not substitute `fix` / `block` for real engineering constraints,
 * and when containing free profile geometry must include real driving dimensions (`isDimension`).
 */
export function assessSketchHygiene(doc: PartDoc, summary: PartSummary): SketchHygieneReport {
  const byId = new Map(summary.features.map((f) => [f.id, f]));
  const activeSketches = doc.features.filter((f): f is SketchFeature => f.type === 'sketch' && !f.suppressed);
  const unconstrainedSketches: string[] = [];
  const fixedSketches: string[] = [];
  const undimensionedSketches: string[] = [];
  const underDefinedSketches: SketchHygieneItem[] = [];
  let fullyDefinedSketches = 0;

  for (const sk of activeSketches) {
    const row = byId.get(sk.id);
    const status = row?.sketch?.status ?? 'unknown';
    const dof = row?.sketch?.dof ?? -1;
    const entities = sk.entities.length;
    const constraints = sk.constraints.length;
    const dimensions = sk.constraints.filter(isDimension).length;
    const fixed = sk.constraints.filter((c) => c.type === 'fix' || c.type === 'block').length;
    const issues: SketchHygieneIssue[] = [];

    if (entities > 0 && constraints === 0) {
      issues.push('unconstrained');
      unconstrainedSketches.push(sk.id);
    }
    if (fixed > 0) {
      issues.push('fixed_geometry');
      fixedSketches.push(sk.id);
    }
    if (dimensions === 0 && needsDimensions(sk)) {
      issues.push('no_dimensions');
      undimensionedSketches.push(sk.id);
    }
    if (status === 'under' || dof > 0) {
      issues.push('under_defined');
    } else if (status !== 'fully' || dof !== 0) {
      issues.push('not_fully_defined');
    }

    if (issues.length === 0) {
      fullyDefinedSketches++;
    } else {
      underDefinedSketches.push({
        id: sk.id,
        name: sk.name,
        entities,
        constraints,
        dimensions,
        fixed,
        status,
        dof,
        issues,
      });
    }
  }

  return {
    totalSketches: activeSketches.length,
    fullyDefinedSketches,
    unconstrainedSketches,
    fixedSketches,
    undimensionedSketches,
    underDefinedSketches,
    pass: underDefinedSketches.length === 0,
  };
}
