/**
 * drawing_apply says so when a command takes a view out of line: a `patch.at` on a projected view was accepted silently, and a drawing arranged that way
 * no longer moved together in the app.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { page, type Command, type DrawingView } from '@3db/model';
import { CadSession } from '../src/session';
import { drawingOf } from '../src/drawingTools';
import { callTool, TOOLS } from '../src/server';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-align-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const BLOCK: Command[] = [
  {
    type: 'insertFeature', index: 0,
    feature: {
      id: 's1', type: 'sketch', name: 's1', suppressed: false, plane: { kind: 'datum', name: 'plane:top' },
      entities: [
        { id: 'p0', type: 'point', x: 0, y: 0 }, { id: 'p1', type: 'point', x: 40, y: 0 }, { id: 'p2', type: 'point', x: 40, y: 30 }, { id: 'p3', type: 'point', x: 0, y: 30 },
        { id: 'l0', type: 'line', p1: 'p0', p2: 'p1' }, { id: 'l1', type: 'line', p1: 'p1', p2: 'p2' }, { id: 'l2', type: 'line', p1: 'p2', p2: 'p3' }, { id: 'l3', type: 'line', p1: 'p3', p2: 'p0' },
      ],
      constraints: [
        { id: 'h0', type: 'horizontal', a: 'l0' }, { id: 'v1', type: 'vertical', a: 'l1' }, { id: 'h2', type: 'horizontal', a: 'l2' }, { id: 'v3', type: 'vertical', a: 'l3' },
        { id: 'w', type: 'distance', a: 'l0', value: '40' }, { id: 'd', type: 'distance', a: 'l1', value: '30' }, { id: 'o', type: 'coincident', a: 'p0', b: '@origin' },
      ],
    },
  } as Command,
  { type: 'insertFeature', index: 1, feature: { id: 'e1', type: 'extrude', name: 'e1', suppressed: false, sketch: 's1', op: 'boss', dir1: { type: 'blind', depth: '8' } } } as Command,
];

const apply = async (...commands: object[]): Promise<string[]> => {
  const r = await callTool(s, 'drawing_apply', { commands, picture: false });
  const body = (r.content[0] as { text: string }).text;
  expect(r.isError, body.slice(0, 2000)).toBeFalsy();
  return (JSON.parse(body) as { warnings?: string[] }).warnings ?? [];
};
const views = () => page(drawingOf(s).doc!).views;
const at = (viewId: string, place: [number, number] | null) => ({ type: 'setView', viewId, patch: { at: place } });

it('warns when a view leaves alignment, and only then', async () => {
  expect((await s.apply(BLOCK)).committed).toBe(true);
  await s.save('block.3dbx');
  const made = await callTool(s, 'drawing_create', { views: ['up', 'right'], section: false, picture: false });
  expect(made.isError).toBeFalsy();

  const main = views().find((v) => v.kind === undefined || v.kind === 'model')!;
  const up = views().find((v): v is Extract<DrawingView, { kind: 'projected' }> => v.kind === 'projected' && v.side === 'up')!;
  const iso = views().find((v) => v.kind === 'projected' && v.side === 'upRight')!;
  expect([main.at, up.at]).toEqual([undefined, undefined]);
  expect(iso.at).toBeDefined();

  // what keeps the alignment says nothing: a slide, a free view moved, the one view the others hang on
  expect(await apply({ type: 'setView', viewId: up.id, patch: { slide: 5 } })).toEqual([]);
  expect(await apply(at(iso.id, [60, 60]))).toEqual([]);
  expect(await apply(at(main.id, [150, 120]))).toEqual([]);

  const warned = await apply({ type: 'batch', commands: [at(up.id, [150, 200])] });
  expect(warned).toHaveLength(1);
  expect(warned[0]).toContain(`${up.id} (`);
  expect(warned[0]).toContain(`out of line with ${main.id}`);
  // moved again while already out of line: said once
  expect(await apply(at(up.id, [150, 210]))).toEqual([]);
  // the way back the warning gives is accepted
  expect(await apply({ type: 'setView', viewId: up.id, patch: { at: null, slide: 5 } })).toEqual([]);
  expect(views().find((v) => v.id === up.id)!.at).toBeUndefined();
});

it('warns when one of several model views leaves the arrangement', async () => {
  const main = views().find((v) => v.kind === undefined || v.kind === 'model')!;
  const source = (main as { source: string }).source;
  expect(await apply(at(main.id, null))).toEqual([]);
  expect(await apply({ type: 'insertViews', views: [{ id: 'view90', name: 'Top', source, direction: 'top' }] })).toEqual([]);
  const warned = await apply(at(main.id, [150, 120]));
  expect(warned).toHaveLength(1);
  expect(warned[0]).toContain('out of the orthographic arrangement');
});

it('says in the tool description how to keep views in line', () => {
  expect(TOOLS.find((t) => t.name === 'drawing_apply')!.description).toMatch(/patch \{ slide \}[\s\S]*setSheet sheet \{ shift \}/);
});
