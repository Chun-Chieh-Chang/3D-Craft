/**
 * Probe (not a test): a heavier motion study — closed-spline bosses, lugs and a spline flange, two fixed spline posts — swept in WASM with every
 * kernel.distance recorded (its two located shapes, their matrices, its time and value), grouped by `measure` call. The base shapes are written as
 * BinTools bytes so the native replay (`craft-kernel` example `motion_replay`) can redo exactly the same distances.
 */
import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { applyAssemblyCommand, axisAngle, createEmptyAssembly, leavesOf, type AssemblyDoc, type PartDoc, type SourceTree } from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { motionComponentsOf } from '@3db/assembly';
import { Regenerator, sweepAssemblyCollisions, sweepAssemblyMotion, type MatePart } from '@3db/regen';
import { build, circle, extrude, front, rectangle, sketch, spline } from '../phase1/builders';

const OUT = 'out/motion-heavy';

/** A closed irregular outline of n points around (cx, cy). */
const outline = (n: number, cx: number, cy: number, r: number, seed: number): [number, number][] =>
  Array.from({ length: n }, (_, i) => {
    const a = (2 * Math.PI * i) / n;
    const k = 1 + 0.18 * Math.sin(3 * a + seed) + 0.09 * Math.sin(7 * a + 2 * seed) + 0.05 * Math.cos(11 * a + seed);
    return [cx + r * k * Math.cos(a), cy + r * k * Math.sin(a)];
  });

const N = 24;
function docs(): Record<string, PartDoc> {
  const plate = [sketch('s1', front, rectangle('r', -60, -45, 120, 90)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '10' }), sketch('s2', front, circle('h', 0, 0, 5)), extrude('c1', 's2', 'cut', { type: 'throughAll', reverse: true })];
  // four spline bosses standing 2 mm above the plate's top (z 10)
  [[-28, 18], [26, 22], [-22, -24], [30, -20]].forEach(([x, y], i) => plate.push(sketch(`b${i}`, front, spline(`k${i}`, outline(N, x!, y!, 7, i + 1), true)), extrude(`eb${i}`, `b${i}`, 'boss', { type: 'blind', depth: '12' })));
  const pin = [sketch('s1', front, circle('a', 0, 0, 4)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '24' }), sketch('s2', front, circle('b', 0, 0, 7)), extrude('e2', 's2', 'boss', { type: 'blind', depth: '4' })];
  // a spline flange flush with the head's face, and three lugs 2 mm proud of it
  pin.push(sketch('f', front, spline('fl', outline(N * 2, 0, 0, 36, 5), true)), extrude('ef', 'f', 'boss', { type: 'blind', depth: '4' }));
  [[14, 6], [-12, 14], [2, -18]].forEach(([x, y], i) => pin.push(sketch(`l${i}`, front, spline(`m${i}`, outline(N, x!, y!, 4, i + 7), true)), extrude(`el${i}`, `l${i}`, 'boss', { type: 'blind', depth: '6' })));
  const post = [sketch('s1', front, spline('p', outline(N, 50, 0, 6, 3), true)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '40' })];
  return { plate: build(...plate), pin: build(...pin), post: build(...post) };
}

const face = (component: string, name: string) => ({ component, ref: { kind: 'face' as const, name } });
function assembly(): AssemblyDoc {
  let doc = createEmptyAssembly();
  const ins = (id: string, file: string, path: string, instance: number, fixed: boolean, position: [number, number, number], rotation: [number, number, number, number]) =>
    (doc = applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: file, path }, component: { id, file, instance, fixed, placement: { position, rotation } } }));
  ins('plate', 'file1', 'plate.3dbx', 1, true, [0, 0, 0], [0, 0, 0, 1]);
  ins('pin', 'file2', 'pin.3dbx', 1, false, [0, 0, 40], axisAngle([1, 0, 0], Math.PI) as [number, number, number, number]);
  ins('post1', 'file3', 'post.3dbx', 1, true, [0, 0, 0], [0, 0, 0, 1]);
  ins('post2', 'file4', 'post2.3dbx', 1, true, [-96, 4, 0], [0, 0, 0, 1]);
  doc = applyAssemblyCommand(doc, { type: 'insertMate', mate: { id: 'shaft', name: 'shaft', type: 'concentric', a: face('plate', 'c1:side:s2.h'), b: face('pin', 'e1:side:s1.a'), suppressed: false } });
  doc = applyAssemblyCommand(doc, { type: 'insertMate', mate: { id: 'gap', name: 'gap', type: 'distance', a: face('plate', 'e1:cap:end'), b: face('pin', 'e2:cap:end'), value: '15', align: 'antiAligned', suppressed: false } });
  return applyAssemblyCommand(doc, { type: 'insertMotion', motion: { id: 'motion1', name: 'lower', driver: { kind: 'mate', mate: 'gap' }, from: '15', to: '0', suppressed: false } });
}

describe('heavy motion sweep (probe)', () => {
  it('records every distance of a WASM sweep for the native replay', async () => {
    mkdirSync(OUT, { recursive: true });
    const kernel = await Kernel.load();
    const solver = await PlaneGcsSolver.create();
    const parts: Record<string, MatePart> = {};
    const shapes: Record<string, ShapeId> = {};
    for (const [key, d] of Object.entries(docs())) {
      const r = new Regenerator(kernel, solver).rebuild(d);
      expect(r.body, `${key} built`).toBeTruthy();
      parts[key] = { topology: r.body!.topology, names: r.body!.names, frames: r.frames };
      shapes[key] = r.body!.shape;
    }
    const doc = assembly();
    const trees: Record<string, SourceTree> = { plate: { kind: 'part', key: 'plate' }, pin: { kind: 'part', key: 'pin' }, post1: { kind: 'part', key: 'post' }, post2: { kind: 'part', key: 'post' } };
    const partOf = (c: string) => parts[c.startsWith('post') ? 'post' : c] ?? null;
    const asIs = sweepAssemblyMotion(doc, partOf, 'motion1', { steps: 1 }).frames[0]!.poses;
    const { components } = motionComponentsOf(leavesOf(doc, trees, (id) => asIs.get(id) ?? null), (id) => asIs.get(id) ?? null, (k) => k);

    const results: unknown[] = [];
    for (const steps of [60, 200]) {
      const k = kernel as any;
      const dist = k.distance.bind(kernel);
      const loc = k.located.bind(kernel);
      const rel = k.release.bind(kernel);
      const bases = new Map<number, number>(); // source shape id -> index of its bytes file
      const located = new Map<number, { base: number; m: number[] }>();
      const calls: { measure: number; a: { base: number; m: number[] }; b: { base: number; m: number[] }; ms: number; d: number }[] = [];
      let measure = 0;
      let releasedSince = true;
      k.located = (s: ShapeId, m: number[]) => {
        if (releasedSince) { measure++; releasedSince = false; }
        if (!bases.has(s as unknown as number)) {
          const i = bases.size;
          bases.set(s as unknown as number, i);
          writeFileSync(`${OUT}/s${steps}-base${i}.bin`, kernel.shapeBytes(s));
        }
        const id = loc(s, m);
        located.set(id as unknown as number, { base: bases.get(s as unknown as number)!, m: [...m] });
        return id;
      };
      k.distance = (a: ShapeId, b: ShapeId) => {
        const t0 = performance.now();
        const r = dist(a, b);
        calls.push({ measure, a: located.get(a as unknown as number)!, b: located.get(b as unknown as number)!, ms: performance.now() - t0, d: r.distance });
        return r;
      };
      k.release = (s: ShapeId) => {
        if (located.has(s as unknown as number)) releasedSince = true;
        return rel(s);
      };
      const t0 = performance.now();
      const r = sweepAssemblyCollisions(kernel, doc, partOf, 'motion1', components, (key) => shapes[key] ?? null, { steps });
      const totalMs = performance.now() - t0;
      k.located = loc; k.distance = dist; k.release = rel;
      const distMs = calls.reduce((s, c) => s + c.ms, 0);
      const perMeasure = new Map<number, number>();
      for (const c of calls) perMeasure.set(c.measure, (perMeasure.get(c.measure) ?? 0) + 1);
      const summary = {
        steps, stop: r.stop.reason, stopAt: 'value' in r.stop ? r.stop.value : null, frames: r.frames.length, solves: r.solves,
        pairsPerMeasureMax: Math.max(...perMeasure.values()), measures: measure, measuresWithDistance: perMeasure.size,
        distanceCalls: calls.length, totalMs: +totalMs.toFixed(1), distanceMs: +distMs.toFixed(1), distanceShare: +(distMs / totalMs).toFixed(3),
        distanceMsEach: +(distMs / calls.length).toFixed(2), restMs: +(totalMs - distMs).toFixed(1), bases: bases.size,
      };
      results.push(summary);
      writeFileSync(`${OUT}/s${steps}-calls.json`, JSON.stringify(calls));
      // the native replay's input: `measure baseA m[12] baseB m[12] wasm_ms wasm_distance`, one distance a line
      writeFileSync(`${OUT}/s${steps}-calls.txt`, calls.map((c) => [c.measure, c.a.base, ...c.a.m, c.b.base, ...c.b.m, c.ms, c.d].join(' ')).join('\n') + '\n');
      console.log(JSON.stringify(summary));
    }
    writeFileSync(`${OUT}/summary.json`, JSON.stringify(results, null, 2));
  }, 1_200_000);
});
