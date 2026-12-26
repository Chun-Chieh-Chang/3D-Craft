import { isDimension, isShown, Parameters, settingsOf, type Id, type PartDoc } from '@3db/model';
import type { OverlayFill, SketchOverlay } from '@3db/render';
import type { P2 } from '@3db/sketch';
import { layoutSketchDimensions, measuredText, sample } from '@3db/sketch/interact';
import type { AreasOf } from '@3db/sketch/cells';
import type { RebuildPayload } from '../worker/protocol';
import { dimensionLabel, SKETCH_COLORS } from './overlay';

export interface ShownSketchContourPick {
  featureId: Id;
  sketchId: Id;
  outlines: { outer: P2[]; holes: P2[][] }[];
  on(f: AreasOf): boolean[];
}

export interface ShownSketchActiveAxis {
  sketchId?: Id;
  sketchLineId?: Id;
}

export interface ShownSketchOverlayInput {
  doc: PartDoc;
  result: Pick<RebuildPayload, 'sketchGeometry' | 'frames' | 'features'> | null;
  editingFeatureId?: Id;
  px: number;
  contourPick?: ShownSketchContourPick | null;
  contourHover?: number | null;
  activeAxis?: ShownSketchActiveAxis | null;
}

/**
 * Builds the non-editing shown sketch overlays (curves, read-only dimensions with `fit: false`, and contour-pick fills).
 * Explicitly skips `editingFeatureId` so the transient frame before rebuild completes never duplicates the editing overlay.
 */
export function buildShownSketchOverlays({
  doc,
  result,
  editingFeatureId,
  px,
  contourPick = null,
  contourHover = null,
  activeAxis = null,
}: ShownSketchOverlayInput): SketchOverlay[] {
  const overlays: SketchOverlay[] = [];
  const pickedFeature = contourPick ? doc.features.find((f) => f.id === contourPick.featureId) : undefined;
  const params = new Parameters(doc);
  const precision = settingsOf(doc).dimensionPrecision;
  for (const [id, geometry] of result?.sketchGeometry ?? []) {
    const frame = result?.frames.get(id);
    const forced = id === contourPick?.sketchId || activeAxis?.sketchId === id;
    if (!frame || id === editingFeatureId || (!forced && !isShown(doc, id))) continue;
    const status = result?.features.find((f) => f.id === id)?.sketch?.status;
    const color = status === 'over' ? SKETCH_COLORS.over : status === 'fully' ? SKETCH_COLORS.fully : SKETCH_COLORS.under;
    const curves: SketchOverlay['curves'] = [];
    for (const [eid, g] of geometry) {
      if (g.type !== 'point') {
        const curveColor = activeAxis?.sketchId === id && activeAxis.sketchLineId === eid ? SKETCH_COLORS.hover : color;
        curves.push({ points: sample(g, px), color: curveColor, dashed: g.construction });
      }
    }
    const labels: SketchOverlay['labels'] = [];
    const sketchFeature = !forced ? doc.features.find((f) => f.id === id) : undefined;
    if (sketchFeature?.type === 'sketch' && sketchFeature.constraints.some(isDimension)) {
      const pts = [...geometry.values()].flatMap((g) => (g.type === 'point' ? [g.p] : []));
      const center: P2 = pts.length ? [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length] : [0, 0];
      const layouts = layoutSketchDimensions(sketchFeature.constraints, geometry, px, center);
      for (const c of sketchFeature.constraints) {
        if (!isDimension(c)) continue;
        const layout = layouts.get(c.id);
        if (!layout) continue;
        const evaluated = params.dimensionValue(sketchFeature, c);
        const value = evaluated && 'value' in evaluated ? evaluated.value : undefined;
        for (const [a, b] of layout.segments) curves.push({ points: [a, b], color: SKETCH_COLORS.dimension, fit: false });
        labels.push({
          key: `shown-dim:${id}:${c.id}`,
          p: layout.text,
          text: dimensionLabel(c, value, measuredText(c, geometry), precision),
          className: `dimension shown-sketch-dim${c.driving === false ? ' driven' : ''}`,
          interactive: false,
          title: c.label ?? undefined,
        });
      }
    }
    const fills: OverlayFill[] = [];
    if (forced && contourPick) {
      const used = contourPick.on((pickedFeature ?? {}) as AreasOf);
      contourPick.outlines.forEach((o, i) => {
        const on = used[i];
        const hovered = contourHover === i;
        fills.push({
          outer: o.outer,
          holes: o.holes,
          color: hovered ? SKETCH_COLORS.hover : on ? SKETCH_COLORS.selected : SKETCH_COLORS.preview,
          opacity: hovered ? 0.3 : on ? 0.26 : 0.14,
        });
      });
    }
    overlays.push({ frame, curves, points: [], labels, ...(fills.length > 0 ? { fills } : {}) });
  }
  return overlays;
}
