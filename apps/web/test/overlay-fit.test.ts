/**
 * 「全部顯示」 while a sketch is edited (found by tests/e2e/manual-c7.js after ADR 0170): the sketch's axes and the grid are drawn to the edges of what is
 * on screen, so counted in the fit they made it take in the whole view — and the next drawing, of the wider view, was larger again: every fit zoomed
 * further out (the block of c7 shrank until a hidden edge and a top edge were a few pixels apart, and the click took the wrong one). What is drawn to the
 * view's edges is left out of the fit; what the sketch is made of counts.
 */
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { applyCommand, createEmptyPart, type PartDoc, type SketchFeature } from '@3db/model';
import { buildOverlayObjects, overlayFitBox, type PlaneFrame } from '@3db/render';
import type { RebuildPayload } from '../src/worker/protocol';
import { buildOverlay, gridCurves } from '../src/sketcher/overlay';
import { buildShownSketchOverlays } from '../src/sketcher/shownOverlay';
import type { ControllerView } from '../src/sketcher/controller';

const FRONT: PlaneFrame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const sketch = (): SketchFeature => ({ ...(createEmptyPart().features[0] as SketchFeature), entities: [], constraints: [] });
const view = (grid: number | null): ControllerView =>
  ({ tool: 'select', selection: [], hover: null, snap: null, inference: null, inferLine: null, quickSnap: null, grid, preview: [], picks: [], pickedCrossings: [], cursor: null, hint: '', message: null, options: {} }) as unknown as ControllerView;

type SketchGeom = RebuildPayload['sketchGeometry'] extends Map<string, infer V> ? V : never;

function shownRectFixture(): { doc: PartDoc; sketchId: string; geometry: SketchGeom; frames: Map<string, PlaneFrame> } {
  let doc = createEmptyPart();
  const sketchId = 'sk-shown';
  const sk: SketchFeature = {
    id: sketchId,
    type: 'sketch',
    name: '草圖1',
    plane: { kind: 'datum', name: 'plane:front' },
    suppressed: false,
    entities: [
      { id: 'p0', type: 'point', x: 0, y: 0 },
      { id: 'p1', type: 'point', x: 24, y: 0 },
      { id: 'p2', type: 'point', x: 24, y: 16 },
      { id: 'p3', type: 'point', x: 0, y: 16 },
      { id: 'l0', type: 'line', p1: 'p0', p2: 'p1' },
      { id: 'l1', type: 'line', p1: 'p1', p2: 'p2' },
      { id: 'l2', type: 'line', p1: 'p2', p2: 'p3' },
      { id: 'l3', type: 'line', p1: 'p3', p2: 'p0' },
    ],
    constraints: [
      { id: 'd0', type: 'distance', a: 'p0', b: 'p1', value: '24' },
      { id: 'd1', type: 'distance', a: 'p1', b: 'p2', value: '16' },
    ],
  };
  doc = applyCommand(doc, { type: 'insertFeature', feature: sk, index: doc.features.length });
  const geometry: SketchGeom = new Map([
    ['p0', { type: 'point', p: [0, 0] }],
    ['p1', { type: 'point', p: [24, 0] }],
    ['p2', { type: 'point', p: [24, 16] }],
    ['p3', { type: 'point', p: [0, 16] }],
    ['l0', { type: 'line', a: [0, 0], b: [24, 0], p1: 'p0', p2: 'p1', construction: false }],
    ['l1', { type: 'line', a: [24, 0], b: [24, 16], p1: 'p1', p2: 'p2', construction: false }],
    ['l2', { type: 'line', a: [24, 16], b: [0, 16], p1: 'p2', p2: 'p3', construction: false }],
    ['l3', { type: 'line', a: [0, 16], b: [0, 0], p1: 'p3', p2: 'p0', construction: false }],
  ]);
  const frames = new Map<string, PlaneFrame>([[sketchId, FRONT]]);
  return { doc, sketchId, geometry, frames };
}

describe('what 「全部顯示」 takes in while a sketch is edited', () => {
  it('the axes and the grid, as large as the view, are marked to be left out', () => {
    const visible = { min: [-500, -400] as [number, number], max: [500, 400] as [number, number] };
    const o = buildOverlay(FRONT, sketch(), null, view(10), 1, { showRelations: false, dimensionPreview: null, visible });
    const wide = o.curves.filter((c) => c.points.some((p) => Math.abs(p[0]) >= 500 || Math.abs(p[1]) >= 400));
    expect(wide.length).toBeGreaterThan(2); // both axes and grid lines
    expect(wide.every((c) => c.fit === false)).toBe(true);
    expect(gridCurves(visible, 10, 1).every((c) => c.fit === false)).toBe(true);
  });

  it('the fit box is what the sketch is made of: the origin mark, not the axes across a 1000-wide view', () => {
    const visible = { min: [-500, -400] as [number, number], max: [500, 400] as [number, number] };
    const o = buildOverlay(FRONT, sketch(), null, view(10), 0.1, { showRelations: false, dimensionPreview: null, visible });
    const group = buildOverlayObjects(o, 0.1);
    const box = overlayFitBox(group);
    // the origin's own short axes (14 px at 0.1 mm a pixel) and its point: within a couple of millimetres, not ±500
    expect(box.max.x - box.min.x).toBeLessThan(5);
    expect(box.max.y - box.min.y).toBeLessThan(5);
  });

  it('reverse check: counting every line (as before) the box is the whole view', () => {
    const visible = { min: [-500, -400] as [number, number], max: [500, 400] as [number, number] };
    const o = buildOverlay(FRONT, sketch(), null, view(10), 0.1, { showRelations: false, dimensionPreview: null, visible });
    const group = buildOverlayObjects({ ...o, curves: o.curves.map(({ fit: _fit, ...c }) => c) }, 0.1);
    const box = overlayFitBox(group);
    expect(box.max.x - box.min.x).toBeGreaterThanOrEqual(1000);
  });
});

describe('shown-sketch overlays (non-editing): fit box and transient editing guard', () => {
  it('fits the 24×16 sketch contour and leaves out its dimension lines (fit: false)', () => {
    const { doc, sketchId, geometry, frames } = shownRectFixture();
    const overlays = buildShownSketchOverlays({
      doc,
      result: { sketchGeometry: new Map([[sketchId, geometry]]), frames, features: [] },
      px: 0.5,
    });
    expect(overlays).toHaveLength(1);
    const o = overlays[0]!;
    expect(o.labels.map((l) => l.text).sort()).toEqual(['16', '24']);
    expect(o.curves.some((c) => c.fit === false)).toBe(true);

    // Mirror Viewer.setSketches nesting: outer group wrapping per-sketch group
    const outer = new THREE.Group();
    outer.add(buildOverlayObjects({ ...o, labels: [] }, 0.5));
    const box = overlayFitBox(outer);
    expect(box.min.x).toBeCloseTo(0, 6);
    expect(box.max.x).toBeCloseTo(24, 6);
    expect(box.min.y).toBeCloseTo(0, 6);
    expect(box.max.y).toBeCloseTo(16, 6);

    // Reverse check: without fit: false, dimension extension lines push outside the 24×16 contour
    const stripped = new THREE.Group();
    stripped.add(buildOverlayObjects({ ...o, labels: [], curves: o.curves.map(({ fit: _fit, ...c }) => c) }, 0.5));
    const expanded = overlayFitBox(stripped);
    expect(expanded.max.x - expanded.min.x > 24.5 || expanded.max.y - expanded.min.y > 16.5).toBe(true);
  });

  it('skips the sketch being edited even while result.sketchGeometry still holds it (transient frame before rebuild)', () => {
    const { doc, sketchId, geometry, frames } = shownRectFixture();
    const overlays = buildShownSketchOverlays({
      doc,
      result: { sketchGeometry: new Map([[sketchId, geometry]]), frames, features: [] },
      editingFeatureId: sketchId,
      px: 0.5,
    });
    expect(overlays).toHaveLength(0);
  });
});
