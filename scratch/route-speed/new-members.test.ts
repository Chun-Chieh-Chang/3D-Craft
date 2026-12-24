/**
 * Calls members the recording never reached (found by scripts/occt-members.mjs) on both engines and compares the answers, and checks that the built
 * binding has every member of tests/native-parity/occt-members.json. Run: npx vitest run --config scratch/route-speed/members.config.ts
 */
import { readFileSync } from 'node:fs';
import { createInstance } from 'libcascade/single/init';
import { expect, it } from 'vitest';
import { loadNativeOc } from './native-oc';

/* eslint-disable @typescript-eslint/no-explicit-any */
function answers(oc: any): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const p = (x: any) => [x.X(), x.Y(), x.Z()];
  const say = (k: string, f: () => unknown) => { try { out[k] = f(); } catch (e) { out[k] = `threw ${(e as Error).message}`; } };
  const pnt = (x = 1, y = 2, z = 3.5) => new oc.gp_Pnt(x, y, z);
  const ax2 = new oc.gp_Ax2(pnt(), new oc.gp_Dir(0, 0.6, 0.8));
  const ax3 = new oc.gp_Ax3(pnt(), new oc.gp_Dir(0, 0.6, 0.8), new oc.gp_Dir(1, 0, 0));
  say('gp_Ax2', () => [p(ax2.Direction()), p(ax2.Location()), p(ax2.Axis().Location())]);
  say('gp_Ax3', () => [p(ax3.Direction()), p(ax3.Location()), p(ax3.Axis().Direction())]);
  say('gp_Pnt.Translate', () => { const q = pnt(); q.Translate(new oc.gp_Vec(1, 1.5, 2)); return p(q); });
  say('gp_Pnt2d', () => new oc.gp_Pnt2d(0.5, 1.5).Distance(new oc.gp_Pnt2d(3.5, 5.5)));
  say('gp_Dir2d', () => { const d = new oc.gp_Dir2d(0.6, 0.8); return [d.X(), d.Y()]; });
  say('gp_Pln.Distance', () => new oc.gp_Pln(ax3).Distance(pnt(4, 5, 6.25)));
  const cyl = new oc.Geom_CylindricalSurface(ax3, 4.5);
  say('cylinder', () => [cyl.Radius(), p(cyl.Location()), p(cyl.Axis().Direction()), cyl.DynamicType().Name(), cyl.IsUPeriodic(), cyl.IsVPeriodic()]);
  say('cylinder iso', () => [p(cyl.UIso(0.3).Value(1.25)), p(cyl.VIso(1.25).Value(0.3))]);
  say('Bounds', () => cyl.Bounds(0, 0, 0, 0));
  say('surface D1', () => { const [a, b, c] = [pnt(), new oc.gp_Vec(), new oc.gp_Vec()]; cyl.D1(0.3, 1.25, a, b, c); return [p(a), p(b), p(c)]; });
  say('surface D2', () => { const a = pnt(), v = [1, 2, 3, 4, 5].map(() => new oc.gp_Vec()); cyl.D2(0.3, 1.25, a, ...v); return [p(a), ...v.map(p)]; });
  const box = new oc.BRepPrimAPI_MakeBox(pnt(0, 0, 0), 10.5, 20, 30).Shape();
  const exp = new oc.TopExp_Explorer(box, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  const edge = oc.TopoDS.Edge(exp.Current());
  const cham = new oc.BRepFilletAPI_MakeChamfer(box);
  const face = new oc.TopExp_Explorer(box, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
  cham.Add(1.5, 2, edge, oc.TopoDS.Face(face.Current()));
  say('chamfer', () => { cham.Build(new oc.Message_ProgressRange()); return [cham.NbContours(), cham.NbEdges(1), cham.Edge(1, 1).IsSame(edge), cham.Generated(edge).First().ShapeType(), cham.IsDeleted(edge)]; });
  say('fillet SetParams', () => { const f = new oc.BRepFilletAPI_MakeFillet(box, oc.ChFi3d_FilletShape.ChFi3d_Rational); f.SetParams(1e-2, 1e-4, 1e-5, 1e-4, 1e-5, 1e-3); f.Add(1.5, edge); f.Build(new oc.Message_ProgressRange()); return [f.IsDone(), f.NbContours()]; });
  say('char', () => new oc.TCollection_AsciiString(new oc.TCollection_ExtendedString('Ab', true), '?').Value(1));
  return out;
}

const list = (JSON.parse(readFileSync('tests/native-parity/occt-members.json', 'utf8')) as { members: string[] }).members;

it('the built binding has every member of the list', () => {
  const oc = loadNativeOc().oc as any;
  const without = list.filter((k) => {
    const m = /^(?:new (\w+)|(\w+)(::|\.)(\w+))\(/.exec(k);
    if (!m) { const n = /^oc\.(\w+)$/.exec(k)?.[1]; return n !== undefined && !(n in oc); }
    if (m[1]) return typeof oc[m[1]] !== 'function';
    return typeof (m[3] === '::' ? oc[m[2]!]?.[m[4]!] : oc[m[2]!]?.prototype?.[m[4]!]) !== 'function';
  });
  expect(without).toEqual([]);
});

it('members no test had reached answer as on WASM', async () => {
  const wasm = answers(await createInstance({ print() {}, printErr() {} }));
  const native = answers(loadNativeOc().oc);
  console.log(JSON.stringify(wasm));
  expect(Object.values(wasm).filter((v) => String(v).startsWith('threw'))).toEqual([]);
  expect(native).toEqual(wasm);
});
