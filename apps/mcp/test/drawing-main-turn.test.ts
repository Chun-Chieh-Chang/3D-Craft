/**
 * ADR 0292: the user chooses the main view — the direction it looks from and how the part lies in it. 'auto' lays a part clearly taller than wide flat (ADR
 * 0289); 'flat' always turns it a quarter, 'upright' never. A 10 × 60 strip seen from the front is tall; the same strip as 60 × 10 is wide.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Command, DrawingDoc } from '@3db/model';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { drawingOf } from '../src/drawingTools';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-main-turn-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const strip = (w: number, h: number) => {
  const pts: [string, number, number][] = [['a', 0, 0], ['b', w, 0], ['c', w, h], ['d', 0, h]];
  return [
    {
      id: 's1', type: 'sketch', name: 'Strip', suppressed: false, plane: { kind: 'datum', name: 'plane:front' },
      entities: [...pts.map(([id, x, y]) => ({ id, type: 'point', x, y })), ...pts.map(([id], i) => ({ id: `l${i}`, type: 'line', p1: id, p2: pts[(i + 1) % 4]![0] }))],
      constraints: pts.map(([id]) => ({ id: `f${id}`, type: 'fix', point: id })),
    },
    { id: 'e1', type: 'extrude', name: 'Plate', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '5' } },
  ];
};
async function part(name: string, w: number, h: number) {
  await s.newPart();
  const built = await s.apply(strip(w, h).map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save(`${name}.3dbx`);
}
/** The main view of the drawing made with `args`: the first model view. */
async function main(args: object) {
  const r = await callTool(s, 'drawing_create', { picture: false, ...args });
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 800)).toBeFalsy();
  const doc = drawingOf(s).doc as DrawingDoc;
  const v = doc.pages[0]!.views.find((x) => !('kind' in x) || !x.kind) as { direction: string; orientation?: string } | undefined;
  return { direction: v?.direction, turned: v?.orientation !== undefined };
}

it('a tall strip: auto and flat lay it flat, upright keeps it upright', async () => {
  await part('tall', 10, 60);
  expect(await main({ main: 'front' })).toEqual({ direction: 'front', turned: true });
  expect(await main({ main: 'front', turn: 'flat' })).toEqual({ direction: 'front', turned: true });
  expect(await main({ main: 'front', turn: 'upright' })).toEqual({ direction: 'front', turned: false });
}, 240_000);

it('a wide strip: auto and upright keep it, flat turns it; the direction chosen is the one drawn', async () => {
  await part('wide', 60, 10);
  expect(await main({ main: 'front' })).toEqual({ direction: 'front', turned: false });
  expect(await main({ main: 'front', turn: 'upright' })).toEqual({ direction: 'front', turned: false });
  expect(await main({ main: 'front', turn: 'flat' })).toEqual({ direction: 'front', turned: true });
  expect((await main({ main: 'back', turn: 'upright' })).direction).toBe('back');
}, 240_000);

it("flat as asked even when the flat drawing has a fault: 'auto' would keep the cleaner upright one, a choice is not overruled", async () => {
  await part('tall-fault', 10, 60);
  const d = drawingOf(s) as unknown as { layoutFaults: (doc: unknown, i: number) => number; layFlat: unknown };
  const own = d.layoutFaults;
  // every flat drawing has a fault, every upright one none
  d.layoutFaults = function (this: typeof d) {
    return this.layFlat ? 1 : 0;
  };
  try {
    expect(await main({ main: 'front' })).toEqual({ direction: 'front', turned: false });
    expect(await main({ main: 'front', turn: 'flat' })).toEqual({ direction: 'front', turned: true });
  } finally {
    d.layoutFaults = own;
  }
}, 240_000);

it("'auto' weighs a failed layout check above any amount of clutter: the passing upright drawing beats the failing flat one (ADR 0294)", async () => {
  await part('tall-failing', 10, 60);
  type Probe = { layoutFaults: (doc: unknown, i: number) => number; clutter: (doc: unknown, i?: number) => number; layFlat: unknown };
  const d = drawingOf(s) as unknown as Probe;
  const { layoutFaults, clutter } = d;
  // flat: one failed check and no clutter; upright: passes, with more clutter than that
  d.layoutFaults = function (this: Probe) {
    return this.layFlat ? 1 : 0;
  };
  d.clutter = function (this: Probe) {
    return this.layFlat ? 0 : 5;
  };
  try {
    expect(await main({ main: 'front' })).toEqual({ direction: 'front', turned: false });
  } finally {
    Object.assign(d, { layoutFaults, clutter });
  }
}, 240_000);
