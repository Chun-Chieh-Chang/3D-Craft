/**
 * Generates the representative `.brep` corpus and ground-truth manifest for `npm run verify:usd-brep`.
 * Every positive part passes through the same `portableShape` normalization used by `exportPartStep`.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { Kernel, type Frame, type Region, type Segment, type ShapeId, type Vec3 } from '@3db/kernel';
import { applyCommand, createEmptyPart, type Feature } from '@3db/model';
import { portableShape, readPartFile } from '@3db/io';
import { PlaneGcsSolver } from '@3db/sketch';
import { Regenerator } from '@3db/regen';
import { gear, gearArea } from '../phase3/gear-helpers';

const corpusDir = process.env.USD_BREP_CORPUS_DIR;
if (!corpusDir || !isAbsolute(corpusDir)) {
  throw new Error('USD_BREP_CORPUS_DIR must be set to an absolute directory path.');
}
const brepDir = join(corpusDir, 'breps');
const manifestPath = join(corpusDir, 'manifest.json');

type CorpusTier = 'analytic' | 'freeform';
type CorpusRole = 'positive_control' | 'negative_control' | 'golden' | 'feature' | 'public_step';

interface CorpusRecord {
  name: string;
  role: CorpusRole;
  tier: CorpusTier;
  brepFile: string;
  ourValid: boolean;
  ourFreeEdges: number;
  ourSolids: number;
  ourFaces: number;
  ourEdges: number;
  ourVertices: number;
  ourVolume: number;
  ourArea: number;
  ourBounds: { min: Vec3; max: Vec3 };
  analyticVolume?: number;
  note: string;
}

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const XZ: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
const Z_AXIS = { origin: [0, 0, 0] as Vec3, dir: [0, 0, 1] as Vec3 };

const rectLoop = (w: number, h: number, ox = 0, oy = 0): Segment[] => [
  { kind: 'line', a: [ox, oy], b: [ox + w, oy], source: 'r0' },
  { kind: 'line', a: [ox + w, oy], b: [ox + w, oy + h], source: 'r1' },
  { kind: 'line', a: [ox + w, oy + h], b: [ox, oy + h], source: 'r2' },
  { kind: 'line', a: [ox, oy + h], b: [ox, oy], source: 'r3' },
];

const polyRegion = (pts: [number, number][]): Region => ({
  outer: pts.map((a, i) => ({ kind: 'line' as const, a, b: pts[(i + 1) % pts.length]!, source: `p${i}` })),
  holes: [],
});

let kernel: Kernel;
let solver: PlaneGcsSolver;
const keptShapes: ShapeId[] = [];
const keptRegens: Regenerator[] = [];
const keep = (id: ShapeId) => {
  keptShapes.push(id);
  return id;
};

beforeAll(async () => {
  mkdirSync(brepDir, { recursive: true });
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
});

afterAll(() => {
  for (const r of keptRegens) r.dispose();
  for (const id of keptShapes.reverse()) kernel.release(id);
});

it('exports the representative .brep corpus with ground-truth facts', async () => {
  const records: CorpusRecord[] = [];

  const record = (
    name: string,
    role: CorpusRole,
    tier: CorpusTier,
    rawId: ShapeId,
    opts: { skipPortable?: boolean; analyticVolume?: number; note: string },
  ) => {
    let shapeId = rawId;
    let releasePortable = false;
    if (!opts.skipPortable) {
      const fit = portableShape(kernel, rawId);
      shapeId = fit.shape;
      releasePortable = fit.converted;
    }
    try {
      const check = kernel.check(shapeId);
      const mp = kernel.massProps(shapeId);
      const topo = kernel.topology(shapeId);
      const bounds = kernel.bounds(shapeId);
      if (role !== 'negative_control') {
        expect(check.valid, `${name} must be valid in OCCT`).toBe(true);
        expect(mp.volume, `${name} must have positive volume`).toBeGreaterThan(0);
      }
      const brepFile = `${name}.brep`;
      writeFileSync(join(brepDir, brepFile), kernel.exportBrep(shapeId));
      records.push({
        name,
        role,
        tier,
        brepFile,
        ourValid: check.valid,
        ourFreeEdges: check.freeEdges,
        ourSolids: check.solids,
        ourFaces: topo.faces.length,
        ourEdges: topo.edges.length,
        ourVertices: topo.vertices.length,
        ourVolume: mp.volume,
        ourArea: mp.area,
        ourBounds: bounds,
        ...(opts.analyticVolume !== undefined ? { analyticVolume: opts.analyticVolume } : {}),
        note: opts.note,
      });
    } finally {
      if (releasePortable) kernel.release(shapeId);
    }
  };

  const load3dbx = async (relPath: string): Promise<ShapeId> => {
    const bytes = new Uint8Array(readFileSync(join(process.cwd(), relPath)));
    const parsed = await readPartFile(bytes);
    const regen = new Regenerator(kernel, solver);
    keptRegens.push(regen);
    const res = regen.rebuild(parsed.doc);
    if (!res.body) throw new Error(`Rebuild produced no body for ${relPath}`);
    return res.body.shape;
  };

  const rebuildFeatures = (features: Feature[]): ShapeId => {
    let doc = createEmptyPart();
    for (let i = 0; i < features.length; i++) {
      doc = applyCommand(doc, { type: 'insertFeature', index: i, feature: features[i]! });
    }
    const regen = new Regenerator(kernel, solver);
    keptRegens.push(regen);
    const res = regen.rebuild(doc);
    if (!res.body) throw new Error('Rebuild produced no body');
    return res.body.shape;
  };

  // 1. Positive control: 20 x 30 x 10 analytic box
  const box = keep(kernel.extrude(XY, [{ outer: rectLoop(20, 30), holes: [] }], [0, 0, 10]).shape);
  record('01_positive_box', 'positive_control', 'analytic', box, {
    analyticVolume: 6000,
    note: '20x30x10 analytic box (exact 6000 mm^3)',
  });

  // 2. Negative control: open shell (box with 1 face removed — MUST fail is_manifold_solid)
  const oc = kernel.oc as any;
  const rawBox = (kernel as any).shapes.get(box);
  const exp = new oc.TopExp_Explorer(rawBox, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const reshape = new oc.BRepTools_ReShape();
  reshape.Remove(exp.Current());
  const openShellId = keep((kernel as any).put(reshape.Apply(rawBox)) as ShapeId);
  exp.delete();
  reshape.delete();
  record('02_negative_open_shell', 'negative_control', 'analytic', openShellId, {
    skipPortable: true,
    note: 'Deliberately broken open shell (1 face removed); probe must reject as non-manifold',
  });

  // 3-6. Golden parts
  record('03_golden_locating_plate', 'golden', 'freeform', await load3dbx('tests/golden/locating-plate.3dbx'), {
    note: 'Golden locating plate (holes + fillets)',
  });
  record('04_golden_diamond_pin', 'golden', 'freeform', await load3dbx('tests/golden/diamond-pin.3dbx'), {
    note: 'Golden diamond pin (revolve + flats + chamfers)',
  });
  record('05_golden_v_block', 'golden', 'freeform', await load3dbx('tests/golden/v-block.3dbx'), {
    note: 'Golden V-block (V-groove + fillets/chamfers)',
  });
  record('06_golden_sds_plus_bit', 'golden', 'freeform', await load3dbx('tests/golden/sds-plus-bit.3dbx'), {
    note: 'Golden SDS-plus drill bit (flutes + grooves)',
  });

  // 7-8. Fixture parts
  record('07_fixture_bracket', 'golden', 'freeform', await load3dbx('tests/fixtures/parts/bracket.3dbx'), {
    note: 'Fixture bracket part',
  });
  record('08_fixture_hole_callouts', 'golden', 'freeform', await load3dbx('tests/fixtures/parts/hole-callouts.3dbx'), {
    note: 'Fixture hole-callouts part (countersink/counterbore/tapped)',
  });

  // 9. Edge chamfer (Benefit 1: chamfer validation beyond ADR 0214)
  const boxTopo = kernel.topology(box);
  const topFaceIdx = boxTopo.faces.findIndex((f) => f.surface === 'plane' && Math.abs(f.center[2] - 10) < 1e-6);
  const topEdges = boxTopo.edges
    .map((e, edge) => (e.faces.includes(topFaceIdx) ? { edge, face: topFaceIdx } : null))
    .filter((x): x is { edge: number; face: number } => x !== null);
  const chamfered = keep(kernel.chamfer(box, topEdges, 'distanceDistance', 1.5, 1.5).shape);
  record('09_feature_edge_chamfer', 'feature', 'analytic', chamfered, {
    note: 'All 4 top edges chamfered 1.5x1.5 mm',
  });

  // 10. Combined fillet + tight chamfer (Benefit 1: stress chamfer/fillet junctions)
  const sideEdges = boxTopo.edges
    .map((e, edge) => (!e.faces.includes(topFaceIdx) && Math.abs(e.mid[2] - 5) < 1e-6 ? edge : -1))
    .filter((i) => i >= 0);
  const filleted = keep(kernel.fillet(box, sideEdges, 3.0).shape);
  const filTopo = kernel.topology(filleted);
  const filTopFace = filTopo.faces.findIndex((f) => f.surface === 'plane' && Math.abs(f.center[2] - 10) < 1e-6);
  const filTopEdges = filTopo.edges
    .map((e, edge) => (e.faces.includes(filTopFace) ? { edge, face: filTopFace } : null))
    .filter((x): x is { edge: number; face: number } => x !== null);
  const filletChamfer = keep(kernel.chamfer(filleted, filTopEdges, 'angleDistance', 1.2, Math.PI / 4).shape);
  record('10_feature_fillet_chamfer_junction', 'feature', 'freeform', filletChamfer, {
    note: 'Vertical R3 fillets + top perimeter 1.2x45deg chamfer (toroidal/conical junctions)',
  });

  // 11. Internal B-spline helical thread (Benefit 2)
  const tube = keep(kernel.revolve(XZ, [polyRegion([[3.6, 0], [7, 0], [7, 12], [3.6, 12]])], Z_AXIS, 2 * Math.PI).shape);
  const threadTool = keep(
    kernel.thread(XZ, [polyRegion([[3.5, -0.75], [4.3, -0.35], [4.3, 0.35], [3.5, 0.75]])], {
      axis: Z_AXIS,
      pitch: 2.5,
      starts: 1,
      hand: 'right',
      from: 0,
      to: 8,
    }).shape,
  );
  const threadedTube = keep(kernel.boolean('cut', tube, threadTool).shape);
  record('11_feature_internal_thread', 'feature', 'freeform', threadedTube, {
    note: 'Internal B-spline helical thread cut into tube',
  });

  // 12. Helical knurl (Benefit 2: multi-helix B-spline cut)
  const knurlBlank = keep(kernel.revolve(XZ, [polyRegion([[0, -2], [10, -2], [10, 12], [0, 12]])], Z_AXIS, 2 * Math.PI).shape);
  const knurlTool = keep(
    kernel.knurl({
      axis: Z_AXIS,
      radius: 10,
      count: 12,
      from: 0,
      to: 10,
      depth: 0.5,
      included: (90 * Math.PI) / 180,
      pattern: 'helical',
      angle: (30 * Math.PI) / 180,
      hand: 'right',
    }).shape,
  );
  const knurled = keep(kernel.boolean('cut', knurlBlank, knurlTool).shape);
  record('12_feature_helical_knurl', 'feature', 'freeform', knurled, {
    note: '12-groove helical B-spline knurl on R10 cylinder',
  });

  // 13. Thin-walled shell box (Benefit 1: shell topology)
  const shelled = keep(kernel.shell(box, [topFaceIdx], 1.5, false).shape);
  record('13_feature_shell_box', 'feature', 'analytic', shelled, {
    analyticVolume: 6000 - (20 - 3) * (30 - 3) * (10 - 1.5),
    note: '20x30x10 box shelled inward 1.5 mm with top face open',
  });

  // 14. Loft square-to-circle transition (Benefit 2: freeform ruled/B-spline skin)
  const topFrame: Frame = { origin: [0, 0, 20], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
  const circleLoop = (r: number): Segment[] => [{ kind: 'circle', c: [0, 0], r, source: 'c0' }];
  const lofted = keep(
    kernel.loft([
      { frame: XY, outer: rectLoop(20, 20, -10, -10) },
      { frame: topFrame, outer: circleLoop(8) },
    ]).shape,
  );
  record('14_feature_loft_transition', 'feature', 'freeform', lofted, {
    note: 'Loft from 20x20 square to R8 circle over 20 mm',
  });

  // 15. Involute spur gear (Benefit 2: involute B-spline flanks with analytic area check)
  const gearShape = rebuildFeatures([gear({ module: '2', teeth: '20', width: '8', bore: '6' })]);
  const gearAnalyticVol =
    gearArea({ kind: 'gear', module: 2, teeth: 20, pressureAngle: (20 * Math.PI) / 180, width: 8, backlash: 0, bore: 6, baseHeight: 0 }) * 8;
  record('15_feature_spur_gear', 'feature', 'freeform', gearShape, {
    analyticVolume: gearAnalyticVol,
    note: 'Involute spur gear m=2 z=20 w=8 bore=6 (analytic integral reference)',
  });

  // 16-17. Public OSF STEP samples imported through our kernel
  const importStepFixture = (file: string) => {
    const text = readFileSync(join(process.cwd(), 'tests/fixtures/public-cad/osf-sheet-press', file), 'utf8');
    return keep(kernel.importStep(text).shape);
  };
  record('16_public_step_bracket', 'public_step', 'freeform', importStepFixture('mounting-bracket.step'), {
    note: 'Public OSF mounting-bracket.step imported by our kernel',
  });
  record(
    '17_public_step_sheet_enclosure',
    'public_step',
    'freeform',
    importStepFixture('upper-sheet-metal-enclosure.step'),
    { note: 'Public OSF upper-sheet-metal-enclosure.step (sheet metal bends)' },
  );

  writeFileSync(
    manifestPath,
    `${JSON.stringify({ schemaVersion: 1, generatedAt: new Date().toISOString(), records }, null, 2)}\n`,
    'utf8',
  );
});
