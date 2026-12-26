import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildOverlayObjects, overlayFitBox, type PlaneFrame, type SketchOverlay } from '../src/overlay';

const TOP: PlaneFrame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, -1], normal: [0, 1, 0] };
const FRONT: PlaneFrame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };

describe('overlayFitBox on nested shown-sketch groups', () => {
  it('includes contour curves and excludes fit: false dimension lines inside nested groups', () => {
    const sketch: SketchOverlay = {
      frame: TOP,
      curves: [
        { points: [[0, 0], [24, 0], [24, 16], [0, 16], [0, 0]], color: 0x000000 },
        // Dimension extension/line pushed far outside the rectangle, marked fit: false
        { points: [[0, 16], [0, 60]], color: 0x555555, fit: false },
        { points: [[0, 56], [24, 56]], color: 0x555555, fit: false },
      ],
      points: [],
      labels: [],
    };
    // Mirror Viewer.setSketches: an outer THREE.Group wrapping per-sketch groups
    const outer = new THREE.Group();
    outer.add(buildOverlayObjects(sketch, 0.2));

    const box = overlayFitBox(outer);
    expect(box.isEmpty()).toBe(false);
    expect(box.min.x).toBeCloseTo(0, 6);
    expect(box.max.x).toBeCloseTo(24, 6);
    expect(box.min.z).toBeCloseTo(-16, 6);
    expect(box.max.z).toBeCloseTo(0, 6);
  });

  it('reverse check: stripping fit: false expands the nested group box to the dimension lines', () => {
    const sketch: SketchOverlay = {
      frame: TOP,
      curves: [
        { points: [[0, 0], [24, 0], [24, 16], [0, 16], [0, 0]], color: 0x000000 },
        { points: [[0, 16], [0, 60]], color: 0x555555 },
      ],
      points: [],
      labels: [],
    };
    const outer = new THREE.Group();
    outer.add(buildOverlayObjects(sketch, 0.2));

    const box = overlayFitBox(outer);
    expect(box.min.z).toBeCloseTo(-60, 6);
  });

  it('unions multiple shown sketches on different planes and returns empty for noFit-only groups', () => {
    const s1: SketchOverlay = {
      frame: TOP,
      curves: [{ points: [[-10, 0], [10, 0]], color: 0x000000 }],
      points: [],
      labels: [],
    };
    const s2: SketchOverlay = {
      frame: FRONT,
      curves: [{ points: [[0, 5], [0, 40]], color: 0x000000 }],
      points: [],
      labels: [],
    };
    const multi = new THREE.Group();
    multi.add(buildOverlayObjects(s1, 0.2));
    multi.add(buildOverlayObjects(s2, 0.2));
    const box = overlayFitBox(multi);
    expect(box.min.x).toBeCloseTo(-10, 6);
    expect(box.max.x).toBeCloseTo(10, 6);
    expect(box.min.y).toBeCloseTo(0, 6);
    expect(box.max.y).toBeCloseTo(40, 6);

    const noFitOnly = new THREE.Group();
    noFitOnly.add(
      buildOverlayObjects(
        { frame: FRONT, curves: [{ points: [[0, 0], [500, 500]], color: 0x555555, fit: false }], points: [], labels: [] },
        0.2,
      ),
    );
    expect(overlayFitBox(noFitOnly).isEmpty()).toBe(true);
  });
});
