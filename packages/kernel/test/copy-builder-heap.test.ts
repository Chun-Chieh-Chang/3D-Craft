/**
 * Q6 (2026-12-27): the five remaining `BRepBuilderAPI_Copy` call sites in kernel.ts (ADR 1008 §18, §21). With libcascade 3.1.0 `delete()` really frees,
 * so the builder need no longer be replaced by `ShapeProcess_OperLibrary.ApplyModifier` at those sites, provided each copy is owned by the Arena and the
 * result is released. Each case runs on a fresh Emscripten heap, with the spare room taken up first (`fill`), and is measured against the same call with
 * `delete()` disabled (`freesNothing`), so a zero reading cannot be a dead measure (AGENTS.md §3.1, §3.5).
 */
import { expect, it } from 'vitest';
import { Kernel, type ShapeId } from '../src';
import { __body, sample } from './exact-round-fuzz.kit';
import { fill, heapOf, mib } from './kept.kit';
import { freesNothing } from '../../../tests/support/heapControl';
import { PlaneGcsSolver } from '@3db/sketch';
import { Regenerator } from '@3db/regen';
import type { Feature } from '@3db/model';
import { build, edge, extrude, fillet, front, line, sketch, spline } from '../../../tests/phase1/builders';

const XY = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] } as const;
const cylinder = (k: Kernel): ShapeId =>
  k.extrude(XY as never, [{ outer: [{ kind: 'circle', c: [0, 0], r: 10, source: 'c' }], holes: [] }] as never, [0, 0, 20]).shape;
const cylinderFaces = (k: Kernel, shape: ShapeId): number[] =>
  k.topology(shape).faces.flatMap((f, i) => (f.surface === 'cylinder' || (f.normal && Math.abs(f.normal[2] - 1) < 1e-9) ? [i] : []));

const TOP: [number, number][] = [[30, 20], [22.5, 26], [15, 17], [7.5, 23], [0, 20]];
const roundedDoc = () => [
  sketch('s1', front, line('a', 0, 0, 30, 0), line('b', 30, 0, 30, 20), spline('c', TOP), line('d', 0, 20, 0, 0)),
  extrude('e1', 's1', 'boss', { type: 'blind', depth: '12' } as never),
  fillet('f1', [edge('{e1:cap:start|e1:side:s1.c}')], '1.2'),
] as Feature[];

interface Case {
  what: string;
  turns: number;
  minControl: number;
  maxNow: number;
  setup: (k: Kernel) => Promise<() => void>;
}

const CASES: Case[] = [
  {
    what: 'offset faces by 0 (sewing + copy)',
    turns: 2000,
    minControl: 20,
    maxNow: 20,
    setup: async (k) => {
      const c = cylinder(k);
      const faces = cylinderFaces(k, c);
      return () => k.release(k.offsetFaces(c, faces, 0).shape);
    },
  },
  {
    what: 'offset faces by 3 (MakeOffsetShape + copy)',
    turns: 200,
    minControl: 20,
    maxNow: 20,
    setup: async (k) => {
      const c = cylinder(k);
      const faces = cylinderFaces(k, c);
      return () => k.release(k.offsetFaces(c, faces, 3).shape);
    },
  },
  {
    what: 'thicken a cylindrical face',
    turns: 60,
    minControl: 20,
    maxNow: 20,
    setup: async (k) => {
      const c = cylinder(k);
      const side = k.subShape(c, 'face', k.topology(c).faces.findIndex((f) => f.surface === 'cylinder'));
      return () => k.release(k.thicken(side, 2).shape);
    },
  },
  {
    what: 'merge pieces of a fillet cut at spline joints',
    turns: 20,
    minControl: 20,
    maxNow: 20,
    setup: async (k) => {
      const regen = new Regenerator(k, await PlaneGcsSolver.create(), new Map());
      const doc = build(...roundedDoc());
      return () => {
        const result = regen.rebuild(doc);
        if (!result.body) throw new Error('no body');
        if (!k.lastFilletMerge.startsWith('merged')) throw new Error(`merge not hit: ${k.lastFilletMerge}`);
      };
    },
  },
  {
    what: 'exact rounds (variable fillet trials)',
    turns: 20,
    minControl: 20,
    maxNow: 20,
    setup: async (k) => {
      const input = sample(41);
      const { shape, edges } = __body(k, input);
      return () => {
        const result = k.fillet(shape, edges, input.r, undefined, undefined, true);
        expect(k.exactRoundLog.map(({ outcome }) => outcome)).toEqual(['exact', 'exact']);
        k.release(result.shape);
      };
    },
  },
];

async function growth(turns: number, before: boolean, setup: (k: Kernel) => Promise<() => void>): Promise<number> {
  const k = await Kernel.load();
  const restore = before ? freesNothing(k) : null;
  const turn = await setup(k);
  turn();
  fill(k);
  const start = heapOf(k);
  expect(start).toBeGreaterThan(0);
  const live = k.liveShapes;
  for (let i = 0; i < turns; i++) turn();
  expect(k.liveShapes).toBe(live);
  restore?.();
  return heapOf(k) - start;
}

for (const c of CASES) {
  it(`${c.what}: heap growth is visible in the control and bounded now`, async () => {
    const control = await growth(c.turns, true, c.setup);
    const now = await growth(c.turns, false, c.setup);
    console.log(`copy builder, ${c.what} × ${c.turns}: control ${mib(control)}, now ${mib(now)}`);
    expect(control).toBeGreaterThan(c.minControl * 1048576);
    expect(now).toBeLessThan(c.maxNow * 1048576);
  }, 300_000);
}
