// The offset of a spline in a solid (ADR 0315): the ring between a closed spline and its offset, and the strip of an open one with its ends closed.
// The truth is Steiner's: a curve of length L offset by d takes L·d of area on the way, and ±π·d² where it goes all the way round.
import { beforeAll, expect, it } from 'vitest';
import { applyCommand, createEmptyPart, IdAllocator, idsInUse, resolveSketch, type PartDoc, type SketchEntity, type SketchFeature } from '@3db/model';
import { Kernel, type Frame, type Region } from '@3db/kernel';
import { findProfiles, PlaneGcsSolver } from '@3db/sketch';
import { offset } from '../../packages/sketch/src/ops';
import { splinePoint } from '../../packages/sketch/src/interact';

const XY: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
let kernel: Kernel, solver: PlaneGcsSolver;
beforeAll(async () => { [kernel, solver] = await Promise.all([Kernel.load(), PlaneGcsSolver.create()]); });

const sketchOf = (d: PartDoc) => d.features.find((f) => f.id === 's1') as SketchFeature;
const solve = (d: PartDoc) => solver.solve(resolveSketch(sketchOf(d), d), { analyze: false });

it('60 random splines, open and closed: valid solids with the area the offset sweeps', () => {
  let s = 315; const rnd = () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const live = kernel.liveShapes;
  let [open, closed, refused, worst, solid] = [0, 0, 0, 0, 0];
  for (let k = 0; k < 60; k++) {
    const round = k % 2 === 1, n = 4 + Math.floor(rnd() * 4), d = Math.round(300 + rnd() * 2500) / 1000, side = rnd() < 0.5 ? 1 : -1;
    const at = Array.from({ length: n }, (_, i): [number, number] => {
      if (!round) return [i * 15, rnd() * 14];
      const r = 20 + rnd() * 10, a = (2 * Math.PI * i) / n;
      return [r * Math.cos(a), r * Math.sin(a)];
    });
    let doc: PartDoc = applyCommand(createEmptyPart(), { type: 'insertFeature', index: 0, feature: { id: 's1', type: 'sketch', name: 'S', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities: [], constraints: [] } });
    const sp: SketchEntity = { id: 'sp1', type: 'spline', points: at.map((_, i) => `p${i + 1}`), ...(round ? { closed: true } : {}) };
    doc = applyCommand(doc, { type: 'addSketchItems', featureId: 's1', entities: [...at.map((p, i): SketchEntity => ({ id: `p${i + 1}`, type: 'point', x: p[0], y: p[1] })), sp], constraints: [] });
    const g = solve(doc).geometry, curve = g.get('sp1');
    if (curve?.type !== 'spline') throw new Error('no spline');
    // for a closed one the side is in or out; the rings here run counter-clockwise, so left is in
    const toward: [number, number] = round ? (side > 0 ? [0, 0] : [500, 0]) : [n * 7.5, side * 500];
    const r = offset(sketchOf(doc), g, new IdAllocator(doc.idCounters, idsInUse(doc)), ['sp1'], d, toward, { caps: !round });
    if ('error' in r) { refused++; continue; }
    const next = applyCommand(doc, { type: 'editSketch', featureId: 's1', ...r.edit }), solved = solve(next), oc = sketchOf(next).entities.find((e) => e.type === 'offsetCurve')!;
    expect(solved.status, `${k}`).toBe('under');
    const { shape } = kernel.extrude(XY, findProfiles(sketchOf(next), solved).regions as Region[], [0, 0, 10]);
    expect(kernel.check(shape).valid, `${k}`).toBe(true);
    const volume = kernel.massPropsExact(shape).volume;
    kernel.release(shape);
    // the length of the spline, by its chords
    const spans = round ? n : n - 1, steps = 40000;
    let length = 0, last = splinePoint(curve, 0);
    for (let i = 1; i <= steps; i++) { const p = splinePoint(curve, (spans * i) / steps); length += Math.hypot(p[0] - last[0], p[1] - last[1]); last = p; }
    // an open one also turns from its first direction to its last: half the turn times d²
    const turn = (u: number) => { const [a, b] = [splinePoint(curve, Math.max(0, u - 1e-5)), splinePoint(curve, Math.min(spans, u + 1e-5))]; return Math.atan2(b[1] - a[1], b[0] - a[0]); };
    const sign = (oc as Extract<SketchEntity, { type: 'offsetCurve' }>).side, total = round ? 2 * Math.PI : turn(spans) - turn(0);
    const area = length * d - (sign * total * d * d) / 2;
    // the curves themselves, by their chords; the solid is measured on its own, since the kernel's volume of some spline walls is only good to about 1e-5 (ADR 0315)
    const run = (g: typeof curve, whole: number) => Array.from({ length: steps + 1 }, (_, i) => splinePoint(g, (whole * i) / steps));
    const loop = [...run(curve, spans), ...run(solved.geometry.get(oc.id) as typeof curve, 1).reverse()]; // a cut from one ring to the other and back encloses nothing
    let swept = 0;
    loop.forEach((p, i) => { const q = loop[(i + 1) % loop.length]!; swept += (p[0] * q[1] - q[0] * p[1]) / 2; });
    worst = Math.max(worst, Math.abs(Math.abs(swept) / area - 1));
    solid = Math.max(solid, Math.abs(volume / 10 / area - 1));
    if (round) closed++; else open++;
  }
  expect(worst).toBeLessThan(2e-7);
  expect(solid).toBeLessThan(2e-5);
  expect([open > 10, closed > 10, refused < 30]).toEqual([true, true, true]);
  expect(kernel.liveShapes).toBe(live);
}, 120_000);

it('a closed spline as a hole is cut out, whichever way it was drawn and whatever is round it', () => {
  const ring = (id: string, r: number, cw: boolean) => { const p = [0, 1, 2, 3, 4].map((i): [number, number] => [r * Math.cos(i * 1.2566), r * Math.sin(i * 1.2566)]); return { type: 'spline' as const, points: cw ? p.reverse() : p, closed: true, pointIds: [id], construction: false }; };
  const solid = (list: [string, object][]) => {
    const { regions } = findProfiles({ entities: list.map(([id]) => ({ id, type: 'spline' })), constraints: [] } as never, { geometry: new Map(list) } as never);
    const { shape } = kernel.extrude(XY, regions as Region[], [0, 0, 10]), out = { valid: kernel.check(shape).valid, v: kernel.massPropsExact(shape).volume };
    kernel.release(shape);
    return out;
  };
  const circle = { type: 'circle', c: [0, 0], r: 20, center: 'c', construction: false }, inner = solid([['i', ring('i', 10, false)]]).v;
  for (const cw of [false, true]) for (const [outer, whole] of [[circle, Math.PI * 4000], [ring('o', 20, !cw), solid([['o', ring('o', 20, false)]]).v]] as const) {
    const r = solid([['o', outer], ['i', ring('i', 10, cw)]]);
    expect(r.valid).toBe(true);
    expect(Math.abs(r.v / (whole - inner) - 1)).toBeLessThan(1e-7);
  }
});

it('a hole of several pieces, one of them a spline or a Bézier, is cut out as well', () => {
  const point = (id: string, p: [number, number]) => [id, { type: 'point', p, construction: false }] as const;
  const corners: [number, number][] = [[-6, -5], [6, -5]], poles: [number, number][] = [corners[1]!, [8, 9], [-8, 9], corners[0]!];
  for (const back of [false, true]) for (const bezier of [false, true]) {
    const pts = back ? [...poles].reverse() : poles, ends = back ? ['a', 'b'] : ['b', 'a'];
    const list: [string, object][] = [...[point('a', corners[0]!), point('b', corners[1]!)] as [string, object][],
      ['l', { type: 'line', a: corners[0], b: corners[1], p1: 'a', p2: 'b', construction: false }],
      ['s', { type: 'spline', points: pts, closed: false, pointIds: [ends[0]!, 'm', 'n', ends[1]!], construction: false, ...(bezier ? { bezier: true } : {}) }]];
    const area = (extra: [string, object][]) => {
      const all = [...list, ...extra], { regions, problems } = findProfiles({ entities: all.map(([id, g]) => ({ id, type: (g as { type: string }).type })), constraints: [] } as never, { geometry: new Map(all) } as never);
      expect(problems).toEqual([]);
      const { shape } = kernel.extrude(XY, regions as Region[], [0, 0, 10]), out = { valid: kernel.check(shape).valid, v: kernel.massPropsExact(shape).volume };
      kernel.release(shape);
      expect(out.valid).toBe(true);
      return out.v;
    };
    expect(Math.abs(area([['c', { type: 'circle', c: [0, 0], r: 20, center: 'c0', construction: false }]]) / (Math.PI * 4000 - area([])) - 1)).toBeLessThan(1e-7);
  }
});
