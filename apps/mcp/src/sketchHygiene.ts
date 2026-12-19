import type { PartDoc, SketchFeature } from '@3db/model';
import type { PartSummary } from './session';

export type SketchHygieneIssue = 'unconstrained' | 'under_defined' | 'not_fully_defined';

export interface SketchHygieneItem {
  id: string;
  name: string;
  entities: number;
  constraints: number;
  status: string;
  dof: number;
  issues: SketchHygieneIssue[];
}

export interface SketchHygieneReport {
  totalSketches: number;
  fullyDefinedSketches: number;
  unconstrainedSketches: string[];
  underDefinedSketches: SketchHygieneItem[];
  pass: boolean;
}

/**
 * Deterministic Layer-1 Sketch Hygiene Gate:
 * Every active (non-suppressed) sketch with geometry must be fully defined (status === 'fully', dof === 0)
 * and must not rely on raw hardcoded coordinates with an empty constraint list.
 */
export function assessSketchHygiene(doc: PartDoc, summary: PartSummary): SketchHygieneReport {
  const byId = new Map(summary.features.map((f) => [f.id, f]));
  const activeSketches = doc.features.filter((f): f is SketchFeature => f.type === 'sketch' && !f.suppressed);
  const unconstrainedSketches: string[] = [];
  const underDefinedSketches: SketchHygieneItem[] = [];
  let fullyDefinedSketches = 0;

  for (const sk of activeSketches) {
    const row = byId.get(sk.id);
    const status = row?.sketch?.status ?? 'unknown';
    const dof = row?.sketch?.dof ?? -1;
    const entities = sk.entities.length;
    const constraints = sk.constraints.length;
    const issues: SketchHygieneIssue[] = [];

    if (entities > 0 && constraints === 0) {
      issues.push('unconstrained');
      unconstrainedSketches.push(sk.id);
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
    underDefinedSketches,
    pass: underDefinedSketches.length === 0,
  };
}
