import { beforeAll, describe, expect, it } from 'vitest';
import { parsePart, type PartDoc, type SketchFeature } from '@3db/model';
import { Regenerator, type RebuildResult } from '@3db/regen';
import { Kernel } from '@3db/kernel';
import { PlaneGcsSolver } from '@3db/sketch';
import { statuses } from '../phase1/builders';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * T connector A01-210-111: female Luer lock lugs per ISO 80369-7:2021 Table B.6 (variant A) and the 0.2 fillet on the outer corner of the
 * x = 12.51 shoulder. Every number below is measured from the kernel mesh of the rebuilt body (AGENTS.md §2.1 item 4), not taken from the document.
 */
const DOC_PATH = resolve(process.cwd(), 'tests/fixtures/t-connector/doc.json');
const FACE_X = 28.51; // the connector face (hub face)

let kernel: Kernel;
let solver: PlaneGcsSolver;

beforeAll(async () => {
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
});

const rebuild = (doc: PartDoc) => new Regenerator(kernel, solver, new Map()).rebuild(doc);
const failures = (r: RebuildResult) => statuses(r).filter((s) => !s.endsWith('=ok'));
const rad = (v: number[]) => Math.hypot(v[1]!, v[2]!);

function load() {
  const result = rebuild(parsePart(readFileSync(DOC_PATH, 'utf8')));
  const body = result.bodies[0]!;
  const m = kernel.mesh(body.shape, { tolerance: 0.005 } as never) as { positions: Float32Array };
  const V: number[][] = [];
  for (let i = 0; i < m.positions.length; i += 3) V.push([m.positions[i]!, m.positions[i + 1]!, m.positions[i + 2]!]);
  return { result, body, V };
}

describe('t-connector rebuild (ISO 80369-7 Luer lugs, variant A)', () => {
  it('rebuilds every feature into one valid solid', () => {
    const { result, body } = load();
    expect(failures(result)).toEqual([]);
    expect(result.bodies.length).toBe(1);
    const check = kernel.check(body.shape);
    expect(check.valid).toBe(true);
    expect(check.solids).toBe(1);
    expect(check.freeEdges).toBe(0);
  });

  it('lugs: crest Ø7.73-7.83, two lugs on the branch axis, nothing outside their walls', () => {
    const { V } = load();
    const lug = V.filter((v) => v[0]! > 27.3 && v[0]! < 28.4);
    expect(lug.length).toBeGreaterThan(0);
    const maxR = Math.max(...lug.map(rad));
    expect(maxR * 2).toBeGreaterThanOrEqual(7.73);
    expect(maxR * 2).toBeLessThanOrEqual(7.83);
    const outer = lug.filter((v) => rad(v) > 3.3);
    expect(outer.length).toBeGreaterThan(0);
    expect(outer.every((v) => Math.abs(v[1]!) > Math.abs(v[2]!))).toBe(true); // lugs only at +/-y
    expect(Math.max(...outer.map((v) => v[1]!))).toBeGreaterThan(3.8);
    expect(Math.min(...outer.map((v) => v[1]!))).toBeLessThan(-3.8);
    // the body cylinder (r = 3.2) is all that remains outside the walls
    const beyond = lug.filter((v) => Math.abs(v[2]!) > 1.7);
    expect(beyond.length).toBeGreaterThan(0);
    expect(Math.max(...beyond.map(rad))).toBeLessThanOrEqual(3.2 + 1e-3);
  });

  it('lugs: Y >= 2.71 at the crest, X <= 3.5 on the D7.0 chord, Q <= 0.3, M >= 0.3, bearing angle 25-30 deg, N1 <= 1.2, N2 <= 2.07, non-bearing side 0-7.5 deg', () => {
    const { V } = load();
    const lug = V.filter((v) => v[0]! > 27.3 && v[0]! < 28.4);
    const crest = lug.filter((v) => rad(v) > 3.885);
    const Y = Math.max(...crest.map((v) => v[2]!)) - Math.min(...crest.map((v) => v[2]!));
    expect(Y).toBeGreaterThanOrEqual(2.71);
    // wall: the planar side faces between crest end and the body, on the +y lug, z > 0
    const wall = lug.filter((v) => v[1]! > 0 && v[2]! > 1.4 && v[2]! < 1.75 && rad(v) > 3.19 && v[0]! > 27.8 && v[0]! < 28.32);
    const rLow = wall.reduce((a, v) => (rad(v) < rad(a) ? v : a));
    const rHigh = wall.reduce((a, v) => (rad(v) > rad(a) ? v : a));
    const zAt = (r: number) => rLow[2]! + ((r - rad(rLow)) / (rad(rHigh) - rad(rLow))) * (rHigh[2]! - rLow[2]!);
    expect(rad(rHigh) - rad(rLow)).toBeGreaterThan(0.5);
    const X = 2 * zAt(3.5);
    expect(X).toBeGreaterThan(0);
    expect(X).toBeLessThanOrEqual(3.5);
    // axial profile
    const flatX = Math.max(...crest.map((v) => v[0]!));
    const crestX0 = Math.min(...crest.map((v) => v[0]!));
    expect(FACE_X - flatX).toBeLessThanOrEqual(0.3); // Q
    expect(flatX - crestX0).toBeGreaterThanOrEqual(0.3); // M
    // the lug's section in the +y lug, between its walls; the body there is r 3.2. Taken from x 27.0, so a longer lug is still seen whole
    const crestR = Math.max(...crest.map(rad));
    const mid = V.filter((v) => v[0]! > 27.0 && v[0]! < FACE_X && v[1]! > 0 && Math.abs(v[2]!) < 1.4);
    const onBody = (v: number[]) => Math.abs(rad(v) - 3.2) < 0.005; // the mesh tolerance: a body point may sit that far off r 3.2
    // the bearing cone: from where it leaves the body (the last body point before the crest) up to the crest's start
    const before = mid.filter((v) => onBody(v) && v[0]! < crestX0);
    expect(before.length).toBeGreaterThan(0);
    const xBase = Math.max(...before.map((v) => v[0]!));
    const k = (crestX0 - xBase) / (crestR - 3.2);
    expect(k).toBeGreaterThan(0);
    const angle = (Math.atan(k) * 180) / Math.PI;
    expect(angle).toBeGreaterThanOrEqual(25);
    expect(angle).toBeLessThanOrEqual(30);
    // one cone, not a scatter: the points the mesh has between body and crest (a ring at r 3.545) lie on the same slope
    const between = mid.filter((v) => v[0]! > xBase && v[0]! < crestX0 && rad(v) > 3.21 && rad(v) < crestR - 0.005);
    expect(between.length).toBeGreaterThan(0);
    for (const v of between) expect(Math.abs((crestX0 - v[0]!) / (crestR - rad(v)) - k)).toBeLessThan(0.01);
    // N1, N2 (Table B.6, variant A): from the connector face to the leading / trailing end of the lug on Ø6.730. The lugs are at a right
    // angle to the axis, so both ends sit at the same x, where the bearing cone crosses r 3.365
    const xEnd = crestX0 - (crestR - 6.73 / 2) * k;
    expect(FACE_X - xEnd).toBeLessThanOrEqual(1.2); // N1
    expect(FACE_X - xEnd).toBeLessThanOrEqual(2.07); // N2
    // the non-bearing side (toward the face): 0° to 7.5° from a plane at a right angle to the axis, from where it leaves the body (the first
    // body point after the crest) up to the crest's end
    const after = mid.filter((v) => onBody(v) && v[0]! > crestX0);
    expect(after.length).toBeGreaterThan(0);
    const xBack = Math.min(...after.map((v) => v[0]!));
    const backAngle = (Math.atan(Math.abs(flatX - xBack) / (crestR - 3.2)) * 180) / Math.PI;
    expect(backAngle).toBeGreaterThanOrEqual(0);
    expect(backAngle).toBeLessThanOrEqual(7.5);
  });

  it('J: the minor outside diameter under the lugs is 5.515-6.730 for 5.5 mm from the hub face', () => {
    const { V } = load();
    // outside the lugs (|z| > 1.75 on the lug band) and everywhere else within 5.5 mm of the face
    const zone = V.filter((v) => v[0]! >= FACE_X - 5.5 && v[0]! <= FACE_X && !(v[0]! > 27.3 && v[0]! < 28.4 && Math.abs(v[2]!) <= 1.75));
    expect(zone.length).toBeGreaterThan(100);
    const outside = Math.max(...zone.map(rad));
    expect(outside * 2).toBeGreaterThanOrEqual(5.515);
    expect(outside * 2).toBeLessThanOrEqual(6.73);
  });

  it('STEP round trip: one valid solid with the same volume, area, centre and extent; only the full torus is split', () => {
    const { body } = load();
    const step = kernel.exportStep(body.shape, 'A01-210-111');
    const back = kernel.importStep(step).shape;
    try {
      const check = kernel.check(back);
      expect(check.valid).toBe(true);
      expect(check.solids).toBe(1);
      expect(check.freeEdges).toBe(0);
      const a = kernel.massProps(body.shape);
      const b = kernel.massProps(back);
      expect(a.volume).toBeGreaterThan(0);
      // measured 2026-12-17: volume 6.7e-10, area 2.4e-9 relative; centre 4e-8 mm
      expect(Math.abs(b.volume - a.volume) / a.volume).toBeLessThan(1e-8);
      expect(Math.abs(b.area - a.area) / a.area).toBeLessThan(1e-8);
      for (let i = 0; i < 3; i++) expect(Math.abs(b.center[i]! - a.center[i]!)).toBeLessThan(1e-6);
      const ea = kernel.extent(body.shape);
      const eb = kernel.extent(back);
      for (let i = 0; i < 3; i++) {
        expect(Math.abs(eb.min[i]! - ea.min[i]!)).toBeLessThan(1e-6);
        expect(Math.abs(eb.max[i]! - ea.max[i]!)).toBeLessThan(1e-6);
      }
      // the exporter splits faces closed in both directions (a torus, a sphere) so other CAD read them right (AGENTS §4 2026-10-27);
      // every other face comes back as the same kind of surface
      const kinds = (id: typeof back) => {
        const n = new Map<string, number>();
        for (const f of kernel.topology(id).faces) n.set(f.surface, (n.get(f.surface) ?? 0) + 1);
        return n;
      };
      const ka = kinds(body.shape);
      const kb = kinds(back);
      expect(ka.get('torus')).toBe(1); // fillet-0.2 rounds a full ring
      expect(kb.get('torus')).toBe(2 * ka.get('torus')!);
      for (const [s, n] of ka) if (s !== 'torus' && s !== 'sphere') expect(kb.get(s)).toBe(n);
      expect([...kb.keys()].every((s) => ka.has(s))).toBe(true);
    } finally {
      kernel.release(back);
    }
  });

  it('every sketch is fully defined (dof === 0, no redundant/conflicting constraints) and matches stored coordinates', () => {
    const doc = parsePart(readFileSync(DOC_PATH, 'utf8'));
    const sketches = doc.features.filter((f): f is SketchFeature => f.type === 'sketch');
    expect(sketches.map((s) => s.id)).toEqual(['s_body', 's_branch', 's_bore', 's_bbore', 's_lug', 's_notch']);

    const result = rebuild(doc);
    const byId = new Map(result.features.map((f) => [f.id, f]));

    for (const sk of sketches) {
      expect(sk.constraints.length, `${sk.id} constraints`).toBeGreaterThan(0);
      expect(sk.constraints.some((c) => c.type === 'fix' || c.type === 'block'), `${sk.id} avoids fix/block`).toBe(false);

      const feat = byId.get(sk.id);
      expect(feat?.status, `${sk.id} feature status`).toBe('ok');
      expect(feat?.sketch?.status, `${sk.id} rebuild status`).toBe('fully');
      expect(feat?.sketch?.dof, `${sk.id} rebuild dof`).toBe(0);
      expect(feat?.sketch?.conflicting, `${sk.id} rebuild conflicting`).toEqual([]);
      expect(feat?.sketch?.redundant, `${sk.id} rebuild redundant`).toEqual([]);
      expect(feat?.sketch?.problems, `${sk.id} rebuild problems`).toEqual([]);

      const solved = solver.solve(sk, { analyze: true });
      expect(solved.status, `${sk.id} solver status`).toBe('fully');
      expect(solved.dof, `${sk.id} solver dof`).toBe(0);
      expect(solved.conflicting, `${sk.id} solver conflicting`).toEqual([]);
      expect(solved.redundant, `${sk.id} solver redundant`).toEqual([]);
      const nonFully = [...(solved.entityStatus?.entries() ?? [])].filter(([, st]) => st !== 'fully');
      expect(nonFully, `${sk.id} entityStatus`).toEqual([]);

      for (const e of sk.entities) {
        if (e.type !== 'point') continue;
        const g = solved.geometry.get(e.id);
        expect(g?.type, `${sk.id}.${e.id}`).toBe('point');
        if (g?.type === 'point') {
          expect(Math.abs(g.p[0] - e.x), `${sk.id}.${e.id}.x`).toBeLessThan(1e-5);
          expect(Math.abs(g.p[1] - e.y), `${sk.id}.${e.id}.y`).toBeLessThan(1e-5);
        }
      }

      // Negative control (mutation): removing any one constraint makes the sketch under-defined (dof > 0).
      const mutated: SketchFeature = { ...sk, constraints: sk.constraints.slice(0, -1) };
      const ms = solver.solve(mutated);
      expect(ms.status, `${sk.id} mutated status`).toBe('under');
      expect(ms.dof, `${sk.id} mutated dof`).toBeGreaterThan(0);
    }
  });

  it('fillet-0.2 rounds the outer corner of the x = 12.51 shoulder with radius 0.2', () => {
    const { V } = load();
    const fv = V.filter((v) => v[0]! > 12.505 && v[0]! < 12.715 && rad(v) > 2.905 && rad(v) < 3.105);
    expect(fv.length).toBeGreaterThan(100);
    const dist = fv.map((v) => Math.hypot(v[0]! - 12.71, rad(v) - 2.9));
    expect(Math.min(...dist)).toBeGreaterThan(0.195);
    expect(Math.max(...dist)).toBeLessThan(0.205);
    // the sharp corner (12.51, 3.1) is gone
    expect(V.some((v) => Math.abs(v[0]! - 12.51) < 1e-3 && Math.abs(rad(v) - 3.1) < 1e-3)).toBe(false);
  });
});
