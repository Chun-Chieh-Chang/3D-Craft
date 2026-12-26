// A closed spline cut in two (ADR 0314) makes the same solid: through the sketch's own solve and profiles, and the kernel.
import { beforeAll, expect, it } from 'vitest';
import { applyCommand, createEmptyPart, IdAllocator, idsInUse, resolveSketch, type Command, type PartDoc, type SketchFeature } from '@3db/model';
import { Kernel, type Frame, type Region } from '@3db/kernel';
import { findProfiles, PlaneGcsSolver } from '@3db/sketch';
import { split } from '../../packages/sketch/src/ops';

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
let kernel: Kernel, solver: PlaneGcsSolver;
beforeAll(async () => { [kernel, solver] = await Promise.all([Kernel.load(), PlaneGcsSolver.create()]); });

it('20 random closed splines: valid solids of the same volume, centre and size, with a face for each piece', () => {
  let s = 20; const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const live = kernel.liveShapes;
  for (let k = 0; k < 20; k++) {
    const n = 4 + Math.floor(rnd() * 5), at = Array.from({ length: n }, (_, i) => { const r = 20 + rnd() * 12, a = (2 * Math.PI * i) / n; return [r * Math.cos(a), r * Math.sin(a)] as const; });
    let doc: PartDoc = applyCommand(createEmptyPart(), { type: 'insertFeature', index: 0, feature: { id: 's1', type: 'sketch', name: 'a', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities: [], constraints: [] } } as Command);
    doc = applyCommand(doc, { type: 'addSketchItems', featureId: 's1', entities: [...at.map((p, i) => ({ id: `p${i}`, type: 'point' as const, x: p[0], y: p[1] })), { id: 'sp1', type: 'spline', points: at.map((_, i) => `p${i}`), closed: true }], constraints: [] });
    const sketch = (d: PartDoc) => d.features.find((f) => f.id === 's1') as SketchFeature, solve = (d: PartDoc) => solver.solve(resolveSketch(sketch(d), d), { analyze: false });
    const solid = (d: PartDoc) => {
      const { shape } = kernel.extrude(XY, findProfiles(sketch(d), solve(d)).regions as Region[], [0, 0, 10]), out = { valid: kernel.check(shape).valid, mass: kernel.massPropsExact(shape), faces: kernel.topology(shape).faces.length };
      kernel.release(shape);
      return out;
    };
    const r = split(sketch(doc), solve(doc).geometry, new IdAllocator(doc.idCounters, idsInUse(doc)), 'sp1', [...at[0]!], [...at[1 + Math.floor(rnd() * (n - 1))]!]);
    if ('error' in r) throw new Error(r.error);
    const [one, two] = [solid(doc), solid(applyCommand(doc, { type: 'editSketch', featureId: 's1', ...r.edit }))];
    expect([one.valid, two.valid, one.faces, two.faces]).toEqual([true, true, 3, 4]);
    expect(Math.abs(two.mass.volume / one.mass.volume - 1)).toBeLessThan(1e-7);
    two.mass.center.forEach((c, i) => expect(Math.abs(c - one.mass.center[i]!)).toBeLessThan(2.4e-3)); // each within 1.2e-3 of the truth (ADR 0244)
  }
  expect(kernel.liveShapes).toBe(live);
});
