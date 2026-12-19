/**
 * With hidden lines removed, a thread nobody can see is not drawn (ADR 0276); with hidden lines shown, it is drawn dashed (ISO 6410-1, ADR 0276). The projection is
 * the real kernel's exact hidden-line removal.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Kernel } from '@3db/kernel';
import { PlaneGcsSolver } from '@3db/sketch';
import { Regenerator, elementFacts, holeFeatures, projectDrawingView, viewFeatures } from '@3db/regen';
import { applyDrawingCommand, createEmptyDrawing, viewVectors, type Feature, type SectionCut, type ViewDisplay, type ViewFeature } from '@3db/model';
import { buildScene, readDxf, readPdf, threadItems, toDxf, toPdf, toSvg, type PlacedView, type Scene, type ViewLines } from '@3db/drawing';
import { build, extrude, face, front, sketch } from '../phase1/builders';

let kernel: Kernel;
let reg: Regenerator;
beforeAll(async () => { kernel = await Kernel.load(); reg = new Regenerator(kernel, await PlaneGcsSolver.create()); });
afterAll(() => { reg.dispose(); });

const disc = (r: number) => sketch('s1', front, { entities: [{ id: 'p', type: 'point', x: 0, y: 0 }, { id: 'c', type: 'circle', center: 'p', radius: r }], constraints: [] });

/** The gauge of the report: a Ø10.6 × 25.4 cylinder with a blind M3 tapped hole in its +z end. */
const gauge = () => build(disc(5.3), extrude('e1', 's1', 'boss', { type: 'blind', depth: '25.4' }),
  { ...sketch('s2', face('e1:cap:end')), entities: [{ id: 'q', type: 'point', x: 0, y: 0 }] } as Feature,
  { id: 'h', name: 'h', type: 'hole', suppressed: false, sketch: 's2', kind: 'tapped', size: 'M3', diameter: '2.5', end: { type: 'blind', depth: '5.6' } } as Feature);

const stud = () => build(disc(4), extrude('e1', 's1', 'boss', { type: 'blind', depth: '30' }), {
  id: 'ct', name: 'Thread', type: 'cosmeticThread', suppressed: false, targetFace: { kind: 'face', name: 'e1:side:s1.c' },
  standardMode: 'standard', standardDesignation: 'M8', threadType: 'external', majorDiameter: '8', minorDiameter: '6.466', pitch: '1.25', endCondition: 'blind', depth: '12',
} as Feature);

type Direction = Parameters<typeof viewVectors>[0];

/** The scene items the thread adds to a view: the scene with it, less the scene of the same view with the thread taken out of its features. */
function threadsOf(part: ReturnType<typeof gauge>, direction: Direction, display: ViewDisplay, cut?: SectionCut) {
  const result = reg.rebuild(part);
  expect(result.features.every((f) => f.status === 'ok')).toBe(true);
  const body = result.body!;
  const axes = viewVectors(direction);
  const features = viewFeatures(body.topology, body.names, axes, undefined, holeFeatures(part), result.cosmeticThreads);
  const plain = features.map((f): ViewFeature => (f.type === 'axis' || f.type === 'circle') ? { ...f, thread: undefined, hole: f.hole ? { ...f.hole, thread: undefined } : undefined } : f);
  const lines = new Map([['v', projectDrawingView(kernel, [{ shape: body.shape, pose: { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, mirrored: false }], axes, cut)]]);
  let doc = applyDrawingCommand(createEmptyDrawing(), { type: 'insertViews', views: [{ id: 'v', name: 'V', source: 'part.3dbx', direction, at: [100, 130] }] });
  doc = applyDrawingCommand(doc, { type: 'setView', viewId: 'v', patch: { display } });
  const scene = buildScene(doc, lines, undefined, new Map([['v', features]])).scene;
  const without = buildScene(doc, lines, undefined, new Map([['v', plain]])).scene;
  const seen = new Set(without.items.map((i) => JSON.stringify(i)));
  return { added: scene.items.filter((i) => !seen.has(JSON.stringify(i))), scene, without };
}

const polylines = (s: Scene) => s.items.filter((i) => i.kind === 'polyline').length;

describe('internal thread seen from the side', () => {
  it('is not drawn where hidden lines are removed', () => {
    expect(threadsOf(gauge(), 'top', 'hiddenRemoved').added).toEqual([]);
  });

  it('is drawn dashed over its whole length where hidden lines are shown', () => {
    const { added } = threadsOf(gauge(), 'top', 'hiddenVisible');
    expect(added).toHaveLength(2);
    for (const i of added) {
      if (i.kind !== 'polyline') throw new Error('not a line');
      expect(i.style).toBe('hidden');
      expect(Math.hypot(i.points[2]! - i.points[0]!, i.points[3]! - i.points[1]!)).toBeCloseTo(5.6, 3);
    }
  });

  it('stays thin in a wireframe, which draws every edge alike', () => {
    const { added } = threadsOf(gauge(), 'top', 'wireframe');
    expect(added.map((i) => (i.kind === 'polyline' ? i.style : i.kind))).toEqual(['thin', 'thin']);
  });

  it('is thin, not dashed, in a section through the hole with hidden lines shown', () => {
    const { added } = threadsOf(gauge(), 'top', 'hiddenVisible', { origin: [0, 0, 0], normal: [0, 1, 0] });
    expect(added.map((i) => (i.kind === 'polyline' ? i.style : i.kind))).toEqual(['thin', 'thin']);
  });

  it('is drawn at full length in a section through the hole', () => {
    const { added } = threadsOf(gauge(), 'top', 'hiddenRemoved', { origin: [0, 0, 0], normal: [0, 1, 0] });
    expect(added).toHaveLength(2);
    for (const i of added) {
      if (i.kind !== 'polyline') throw new Error('not a line');
      expect(i.style).toBe('thin');
      expect(Math.hypot(i.points[2]! - i.points[0]!, i.points[3]! - i.points[1]!)).toBeCloseTo(5.6, 3);
    }
  });
});

describe('internal thread seen end on', () => {
  it('draws the three-quarter arc from the side the hole opens on', () => {
    for (const display of ['hiddenRemoved', 'shadedEdges', 'hiddenVisible'] as const) expect(threadsOf(gauge(), 'front', display).added).toHaveLength(1);
  });

  it('does not draw it from the far end unless hidden lines are shown, and then dashed', () => {
    for (const display of ['hiddenRemoved', 'shadedEdges', 'shaded'] as const) expect(threadsOf(gauge(), 'back', display).added).toEqual([]);
    expect(threadsOf(gauge(), 'back', 'hiddenVisible').added.map((i) => (i.kind === 'polyline' ? i.style : i.kind))).toEqual(['hidden']);
    expect(threadsOf(gauge(), 'back', 'wireframe').added.map((i) => (i.kind === 'polyline' ? i.style : i.kind))).toEqual(['thin']);
  });

  it('keeps the arc seen from the mouth thin where hidden lines are shown', () => {
    expect(threadsOf(gauge(), 'front', 'hiddenVisible').added.map((i) => (i.kind === 'polyline' ? i.style : i.kind))).toEqual(['thin']);
  });
});

describe('the reported gauge: C0.5 at the mouth of the hole', () => {
  const chamfered = () => {
    const part = gauge();
    const body = reg.rebuild(part).body!;
    const rim = body.topology.edges.findIndex((_, i) => {
      const facts = elementFacts(body.topology, body.names, { kind: 'edge', name: body.names.edges[i]! });
      return !('error' in facts) && facts.type === 'circle' && Math.abs(facts.radius! - 1.25) < 1e-6 && Math.abs(facts.point[2] - 25.4) < 1e-6;
    });
    expect(rim).toBeGreaterThanOrEqual(0);
    return build(...part.features, { id: 'ch', name: 'C0.5', type: 'chamfer', suppressed: false, edges: [{ kind: 'edge', name: body.names.edges[rim]! }], mode: 'distanceDistance', distance: '0.5', second: '0.5' } as Feature);
  };

  it('hides the side lines, keeps them in section and keeps the arc seen from the mouth', () => {
    expect(threadsOf(chamfered(), 'top', 'hiddenRemoved').added).toEqual([]);
    expect(threadsOf(chamfered(), 'top', 'hiddenRemoved', { origin: [0, 0, 0], normal: [0, 1, 0] }).added).toHaveLength(2);
    expect(threadsOf(chamfered(), 'front', 'hiddenRemoved').added).toHaveLength(1);
    expect(threadsOf(chamfered(), 'back', 'hiddenRemoved').added).toEqual([]);
  });
});

describe('visible external thread', () => {
  it('keeps both root lines and the thread limit with hidden lines removed', () => {
    const { added } = threadsOf(stud(), 'top', 'hiddenRemoved');
    expect(added.map((i) => (i.kind === 'polyline' ? i.style : i.kind)).sort()).toEqual(['thin', 'thin', 'visible']);
  });

  it('is not dashed where hidden lines are shown', () => {
    const { added } = threadsOf(stud(), 'top', 'hiddenVisible');
    expect(added.map((i) => (i.kind === 'polyline' ? i.style : i.kind)).sort()).toEqual(['thin', 'thin', 'visible']);
  });
});

describe('exports carry what the sheet shows', () => {
  it('has no thread line in DXF, SVG or PDF of the hidden-lines-removed side view', () => {
    const { scene, without } = threadsOf(gauge(), 'top', 'hiddenRemoved');
    expect(polylines(scene)).toBe(polylines(without));
    expect(readDxf(toDxf(scene)).entities).toHaveLength(readDxf(toDxf(without)).entities.length);
    expect(toSvg(scene)).toBe(toSvg(without));
    expect(readPdf(toPdf(scene).bytes).pages[0]).toEqual(readPdf(toPdf(without).bytes).pages[0]);
  });

  it('writes the hidden thread on the HIDDEN layer of the DXF and dashed in SVG and PDF', () => {
    const { scene, without } = threadsOf(gauge(), 'top', 'hiddenVisible');
    const hidden = (s: Scene) => readDxf(toDxf(s)).entities.filter((e) => e.layer === 'HIDDEN').length;
    expect(hidden(scene)).toBe(hidden(without) + 2);
    expect(toSvg(scene)).not.toBe(toSvg(without));
    expect(readPdf(toPdf(scene).bytes).pages[0]).not.toEqual(readPdf(toPdf(without).bytes).pages[0]);
  });

  it('has them in all three of the section', () => {
    const { scene, without } = threadsOf(gauge(), 'top', 'hiddenRemoved', { origin: [0, 0, 0], normal: [0, 1, 0] });
    expect(readDxf(toDxf(scene)).entities.length).toBe(readDxf(toDxf(without)).entities.length + 2);
    expect(toSvg(scene)).not.toBe(toSvg(without));
    expect(readPdf(toPdf(scene).bytes).pages[0]).not.toEqual(readPdf(toPdf(without).bytes).pages[0]);
  });
});

describe('how much of the wall has to be seen', () => {
  const placed: PlacedView = { id: 'v', at: [0, 0], scale: 1, w: 20, h: 20, centre: [0, 0] };
  const view = { id: 'v', name: 'V', source: 'p', direction: 'front' as const, at: [0, 0] as [number, number], display: 'hiddenRemoved' as const };
  const axis: ViewFeature = { type: 'axis', ref: { kind: 'face', name: 'f' }, from: [0, 0], to: [10, 0], radius: 1.25, hole: { through: false, depth: 10, thread: { size: 'M3' } } as never };
  const spans = (visible: number[][]) => threadItems(view, [axis], placed, undefined, { visible, hidden: [], box: null } satisfies ViewLines)
    .map((i) => (i.kind === 'polyline' ? [i.points[0]!, i.points[2]!] : []));

  it('runs on over a short chamfer at the mouth', () => {
    expect(spans([[0.5, 1.25, 10, 1.25], [0.5, -1.25, 10, -1.25]])).toEqual([[0, 10], [0, 10]]);
  });

  it('draws only the opened part of a wall opened half way', () => {
    expect(spans([[0, 1.25, 4, 1.25]])).toEqual([[0, 4]]);
  });

  it('draws nothing for lines that only cross or run beside the wall', () => {
    expect(spans([[0, 2, 10, 2], [3, -5, 3, 5]])).toEqual([]);
  });

  const shown = (visible: number[][], feature: ViewFeature = axis) => threadItems({ ...view, display: 'hiddenVisible' }, [feature], placed, undefined, { visible, hidden: [], box: null } satisfies ViewLines)
    .map((i) => (i.kind === 'polyline' ? [i.style, i.points[0]!, i.points[1]!, i.points[2]!, i.points[3]!] : []));

  it('with hidden lines shown, dashes the part of a wall opened half way that is not seen', () => {
    expect(shown([[0, 1.25, 4, 1.25]])).toEqual([['thin', 0, 1.5, 4, 1.5], ['hidden', 4, 1.5, 10, 1.5], ['hidden', 0, -1.5, 10, -1.5]]);
  });

  it('with hidden lines shown, dashes the gap between two seen parts', () => {
    expect(shown([[0, 1.25, 3, 1.25], [7, 1.25, 10, 1.25]]).filter((i) => i[2] === 1.5))
      .toEqual([['thin', 0, 1.5, 3, 1.5], ['hidden', 3, 1.5, 7, 1.5], ['thin', 7, 1.5, 10, 1.5]]);
  });

  it('with hidden lines shown, dashes the limit of a blind thread that is not seen and keeps a seen one thick', () => {
    const blind: ViewFeature = { type: 'axis', ref: { kind: 'face', name: 'f' }, from: [0, 0], to: [10, 0], radius: 1.25,
      thread: { threadType: 'internal', majorDiameter: 3, minorDiameter: 2.5, endCondition: 'blind', depth: 6 } as never };
    const limit = (visible: number[][]) => shown(visible, blind).filter((i) => i[1] === 6 && i[3] === 6).map((i) => i[0]);
    expect(limit([])).toEqual(['hidden']);
    expect(limit([[0, 1.25, 10, 1.25], [0, -1.25, 10, -1.25]])).toEqual(['visible']);
  });
});
