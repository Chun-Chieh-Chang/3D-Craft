import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Kernel } from '@3db/kernel';
import { PlaneGcsSolver } from '@3db/sketch';
import { Regenerator, projectDrawingView, viewFeatures } from '@3db/regen';
import {
  applyCommand,
  applyDrawingCommand,
  axesOf,
  createEmptyDrawing,
  createEmptyPart,
  DIM_STYLE_DEFAULT,
  page,
  parseDrawing,
  sectionCut,
  serializeDrawing,
  viewVectors,
  type Command,
  type Dimension,
  type Feature,
  type Ref,
  type SketchEntity,
} from '@3db/model';
import {
  buildScene,
  evaluateDimension,
  planDimension,
  projectionEntities,
  projectionFacts,
  resolveLines,
  roundReferenceAt,
  toDxf,
  toPdf,
  toSvg,
  type PlacedView,
  type ViewLines,
} from '@3db/drawing';

let kernel: Kernel;
let regen: Regenerator;

const FRONT: Ref = { kind: 'datum', name: 'plane:front' };

function makeConeFrustumPart() {
  const pts: readonly [number, number][] = [[0, 0], [12, 0], [6, 24], [0, 24]];
  const entities: SketchEntity[] = pts.map(([x, y], i) => ({ id: `p${i}`, type: 'point', x, y }));
  for (let i = 0; i < pts.length; i++) entities.push({ id: `l${i}`, type: 'line', p1: `p${i}`, p2: `p${(i + 1) % pts.length}` });
  entities.push({ id: 'a0', type: 'point', x: 0, y: -1 }, { id: 'a1', type: 'point', x: 0, y: 25 });
  entities.push({ id: 'axis', type: 'line', p1: 'a0', p2: 'a1', construction: true });
  const features: Feature[] = [
    { id: 'sk1', type: 'sketch', name: 'sk1', suppressed: false, plane: FRONT, entities, constraints: [] },
    { id: 'rv1', type: 'revolve', name: 'rv1', suppressed: false, sketch: 'sk1', axis: 'axis', op: 'boss', dir1: { type: 'blind', angle: '360deg' } },
  ];
  return features.reduce((doc, f, i) => applyCommand(doc, { type: 'insertFeature', feature: f, index: i } satisfies Command), createEmptyPart());
}

beforeAll(async () => {
  kernel = await Kernel.load();
  regen = new Regenerator(kernel, await PlaneGcsSolver.create());
});

afterAll(() => {
  regen?.dispose();
});

describe('D4: projected circles in section views can be dimensioned as diameter and radius', () => {
  it('fits, picks, plans, evaluates, serializes, and exports a diameter/radius on a face-on section cut circle of a conical frustum', () => {
    const partDoc = makeConeFrustumPart();
    const builtPart = regen.rebuild(partDoc);
    expect(builtPart.features.every((f) => f.status === 'ok')).toBe(true);
    const body = builtPart.body!;

    let drw = applyDrawingCommand(createEmptyDrawing('ISO'), {
      type: 'insertViews',
      views: [
        { id: 'v1', name: '前視圖', source: 'cone.3dbx', direction: 'front' },
        // Horizontal section at y = 12 with flip: true looks down the cone axis (-Y), revealing a cut circle of radius 9 (diameter 18).
        { id: 'sec1', name: '剖面 A-A', kind: 'section', parent: 'v1', label: 'A', line: [[-20, 12], [20, 12]], flip: true },
      ],
    });

    const secView = page(drw, 0).views.find((v) => v.id === 'sec1')!;
    const frontAxes = viewVectors('front');
    const secAxes = axesOf(page(drw, 0).views, page(drw, 0).sheet.projection, secView)!;
    const cut = sectionCut(frontAxes, secView);
    const frontLines = projectDrawingView(kernel, [{ shape: body.shape, pose: { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, mirrored: false }], frontAxes);
    const secLines = projectDrawingView(kernel, [{ shape: body.shape, pose: { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, mirrored: false }], secAxes, cut);

    const entities = projectionEntities(secLines);
    const cutCircle = entities.find((e) => e.circle && Math.abs(e.circle.radius - 9) < 0.05);
    expect(cutCircle).toBeDefined();
    expect(cutCircle!.circle!.full).toBe(true);
    expect(cutCircle!.circle!.radius).toBeCloseTo(9, 2);

    // Ensure the cut circle is truly a generated section edge (not already listed in native cylinder circles).
    const secFeatures = viewFeatures(body.topology, body.names, secAxes);
    expect(secFeatures.some((f) => f.type === 'circle' && Math.abs(f.radius - 9) < 0.05)).toBe(false);

    // roundReferenceAt picks the projected cut circle in both diameter and radius modes.
    const ptr: [number, number] = [cutCircle!.circle!.centre[0] + cutCircle!.circle!.radius, cutCircle!.circle!.centre[1]];
    const pickedDia = roundReferenceAt(secLines, secFeatures, ptr, 0.5, undefined, 'diameter');
    expect(pickedDia?.type).toBe('circle');
    expect(pickedDia?.ref).toEqual(cutCircle!.ref);

    const pickedRad = roundReferenceAt(secLines, secFeatures, ptr, 0.5, undefined, 'radius');
    expect(pickedRad?.type).toBe('circle');
    expect(pickedRad?.ref).toEqual(cutCircle!.ref);

    // planDimension works for both diameter and radius modes.
    const placed: PlacedView = { id: 'sec1', at: [180, 140], centre: [0, 0], w: 60, h: 60, scale: 1 };
    const diaPlan = planDimension([pickedDia!], [195, 155], placed, secAxes, 'diameter');
    expect('draft' in diaPlan && diaPlan.draft.kind === 'diameter').toBe(true);
    const radPlan = planDimension([pickedRad!], [195, 155], placed, secAxes, 'radius');
    expect('draft' in radPlan && radPlan.draft.kind === 'radius').toBe(true);

    // projectionFacts resolves the projected circle and evaluateDimension returns 18 / 9.
    const facts = projectionFacts(cutCircle!.ref, secLines, secAxes);
    expect(facts).toMatchObject({ kind: 'edge', type: 'circle', radius: expect.closeTo(9, 2) });

    const dimDia: Dimension = { id: 'd1', view: 'sec1', kind: 'diameter', ref: cutCircle!.ref, angle: 45, leader: 10 };
    const dimRad: Dimension = { id: 'd2', view: 'sec1', kind: 'radius', ref: cutCircle!.ref, angle: 135, leader: 10 };
    drw = applyDrawingCommand(drw, { type: 'insertDimensions', dimensions: [dimDia, dimRad] });

    const outDia = evaluateDimension(dimDia, { elements: [null] }, secAxes, placed, 'mm', DIM_STYLE_DEFAULT, secLines);
    const outRad = evaluateDimension(dimRad, { elements: [null] }, secAxes, placed, 'mm', DIM_STYLE_DEFAULT, secLines);
    expect('error' in outDia).toBe(false);
    expect('error' in outRad).toBe(false);
    if (!('error' in outDia)) {
      expect(outDia.value).toBeCloseTo(18, 2);
      expect(outDia.text).toBe('Ø18');
    }
    if (!('error' in outRad)) {
      expect(outRad.value).toBeCloseTo(9, 2);
      expect(outRad.text).toBe('R9');
    }

    // Scene, SVG, PDF, DXF and serialization round-trip all preserve the dimensions.
    const resolved = resolveLines(drw, new Map<string, ViewLines | null>([['v1', frontLines], ['sec1', secLines]]));
    const builtScene = buildScene(drw, resolved, new Map([['d1', { elements: [null] }], ['d2', { elements: [null] }]]), new Map());
    expect(toSvg(builtScene.scene)).toContain('Ø18');
    expect(toSvg(builtScene.scene)).toContain('R9');
    expect(toDxf(builtScene.scene)).toContain('Ø18');
    const pdfTexts = toPdf(builtScene.scene).bytes.length;
    expect(pdfTexts).toBeGreaterThan(500);
    expect(page(parseDrawing(serializeDrawing(drw)), 0).dimensions).toHaveLength(2);
  });

  it('rejects point-level projection refs (at) on diameter/radius and refuses polygons, ellipses, and splines as circles', () => {
    const samplePolygon = (sides: number, r = 10): number[] => {
      const pts: number[] = [];
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * 2 * Math.PI;
        pts.push(r * Math.cos(a), r * Math.sin(a));
      }
      return pts;
    };
    const sampleEllipse = (rx: number, ry: number, steps = 48): number[] => {
      const pts: number[] = [];
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * 2 * Math.PI;
        pts.push(rx * Math.cos(a), ry * Math.sin(a));
      }
      return pts;
    };
    const sampleWave = (steps = 40): number[] => {
      const pts: number[] = [];
      for (let i = 0; i <= steps; i++) {
        const t = (i / steps) * Math.PI;
        pts.push(t * 5, Math.sin(t * 2) * 3);
      }
      return pts;
    };
    const sampleTinyArc = (steps = 12): number[] => {
      const pts: number[] = [];
      for (let i = 0; i <= steps; i++) {
        const a = (i / steps) * (5 * Math.PI / 180); // 5 degree arc (< 15 deg minimum)
        pts.push(10 * Math.cos(a), 10 * Math.sin(a));
      }
      return pts;
    };

    const nonCircles: ViewLines = {
      visible: [
        samplePolygon(6),
        samplePolygon(8),
        samplePolygon(12),
        sampleEllipse(10, 8.5),
        sampleWave(),
        sampleTinyArc(),
      ],
      hidden: [],
      box: { min: [-20, -20], max: [20, 20] },
    };
    const entities = projectionEntities(nonCircles);
    expect(entities.length).toBe(6);
    for (const e of entities) expect(e.circle).toBeUndefined();

    // True circular open arc (>= 15 deg, >= 6 pts) IS recognized with full: false.
    const arcPts: number[] = [];
    for (let i = 0; i <= 24; i++) {
      const a = (i / 24) * (Math.PI / 2);
      arcPts.push(15 * Math.cos(a), 15 * Math.sin(a));
    }
    const arcLines: ViewLines = { visible: [arcPts], hidden: [], box: { min: [0, 0], max: [15, 15] } };
    const [arcEntity] = projectionEntities(arcLines);
    expect(arcEntity?.circle).toBeDefined();
    expect(arcEntity!.circle!.full).toBe(false);
    expect(arcEntity!.circle!.radius).toBeCloseTo(15, 3);

    // Point-selected projection refs with `at` must be rejected by both command and parser validation for diameter/radius.
    let drw = applyDrawingCommand(createEmptyDrawing('ISO'), {
      type: 'insertViews',
      views: [{ id: 'v1', name: '前視圖', source: 'p.3dbx', direction: 'front' }],
    });
    const pointRef = { ...arcEntity!.ref, at: 0.5 };
    expect(() => applyDrawingCommand(drw, {
      type: 'insertDimensions',
      dimensions: [{ id: 'bad1', view: 'v1', kind: 'diameter', ref: pointRef, angle: 45 }],
    })).toThrow();
    expect(() => applyDrawingCommand(drw, {
      type: 'insertDimensions',
      dimensions: [{ id: 'bad2', view: 'v1', kind: 'radius', ref: pointRef, angle: 45 }],
    })).toThrow();

    const validDoc = applyDrawingCommand(drw, {
      type: 'insertDimensions',
      dimensions: [{ id: 'd1', view: 'v1', kind: 'radius', ref: arcEntity!.ref, angle: 45 }],
    });
    const raw = JSON.parse(serializeDrawing(validDoc));
    raw.pages[0].dimensions[0].ref.at = 0.5;
    expect(() => parseDrawing(JSON.stringify(raw))).toThrow();
  });

  it('passes 100-case fuzz across circles, open arcs, polygons, and ellipses', () => {
    let seed = 20261205;
    const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
    for (let i = 0; i < 100; i++) {
      const cx = (rand() - 0.5) * 80;
      const cy = (rand() - 0.5) * 60;
      const r = 0.5 + rand() * 45;
      const full = i % 2 === 0;
      const sweep = full ? 2 * Math.PI : (Math.PI / 8) + rand() * (Math.PI * 1.5);
      const start = rand() * Math.PI * 2;
      const steps = full ? 48 : 24;
      const circlePts: number[] = [];
      for (let k = 0; k <= steps; k++) {
        const a = start + (k / steps) * sweep;
        circlePts.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
      }
      const [ce] = projectionEntities({ visible: [circlePts], hidden: [], box: null });
      expect(ce?.circle).toBeDefined();
      expect(ce!.circle!.full).toBe(full);
      expect(ce!.circle!.radius).toBeCloseTo(r, 2);
      expect(ce!.circle!.centre[0]).toBeCloseTo(cx, 2);
      expect(ce!.circle!.centre[1]).toBeCloseTo(cy, 2);

      // Matching ellipse (>= 10% eccentricity) or polygon (6..12 sides) must be rejected.
      const polyPts: number[] = [];
      if (i % 2 === 0) {
        const sides = 6 + (i % 7); // 6..12 sides
        for (let k = 0; k <= sides; k++) {
          const a = start + (k / sides) * 2 * Math.PI;
          polyPts.push(cx + r * Math.cos(a), cy + r * Math.sin(a));
        }
      } else {
        const aspect = 1.12 + rand() * 0.6;
        for (let k = 0; k <= 48; k++) {
          const a = (k / 48) * 2 * Math.PI;
          polyPts.push(cx + r * aspect * Math.cos(a), cy + r * Math.sin(a));
        }
      }
      const [ne] = projectionEntities({ visible: [polyPts], hidden: [], box: null });
      expect(ne?.circle).toBeUndefined();
    }
  });
});
