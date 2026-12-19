/**
 * ADR 0293: a dimension taken from the part's own values records which one — the extrusion, or the sketch dimension — and the record stays with it: saved and opened
 * again, and after the value is changed in the part (the number follows the part, as it did before). A dimension pointed at other elements no longer speaks for
 * that value.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyDrawingCommand, page, sourceHolds, type Command, type Dimension } from '@3db/model';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { drawingOf } from '../src/drawingTools';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-dimension-source-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const pts: [string, number, number][] = [['a', 0, 0], ['b', 40, 0], ['c', 40, 30], ['d', 0, 30]];
const part = [
  {
    id: 's1', type: 'sketch', name: 'Plate sketch', suppressed: false, plane: { kind: 'datum', name: 'plane:front' },
    entities: [...pts.map(([id, x, y]) => ({ id, type: 'point', x, y })), ...pts.map(([id], i) => ({ id: `l${i}`, type: 'line', p1: id, p2: pts[(i + 1) % 4]![0] }))],
    constraints: [
      { id: 'f', type: 'fix', point: 'a' }, { id: 'h0', type: 'horizontal', a: 'l0' }, { id: 'v1', type: 'vertical', a: 'l1' }, { id: 'h2', type: 'horizontal', a: 'l2' }, { id: 'v3', type: 'vertical', a: 'l3' },
      { id: 'd1', type: 'distance', a: 'l0', value: '40' }, { id: 'd2', type: 'distance', a: 'l1', value: '30' },
    ],
  },
  { id: 'e1', type: 'extrude', name: 'Plate', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '20' } },
];
type Listed = { id: string; text: string | null; source?: { feature: string; constraint?: string } };
const listed = async () => {
  const r = await callTool(s, 'drawing_inspect', {});
  return JSON.parse((r.content.find((x) => x.type === 'text') as { text: string }).text).dimensions as Listed[];
};
const bySource = (rows: Listed[], feature: string, constraint?: string) => rows.find((r) => r.source?.feature === feature && r.source.constraint === constraint);

it('records the extrusion and the sketch dimensions, keeps them through save and a model change, and drops them when pointed elsewhere', async () => {
  const built = await s.apply(part.map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save('p.3dbx');
  const made = await callTool(s, 'drawing_create', { picture: false });
  expect(made.isError, JSON.stringify(made.content[0]).slice(0, 800)).toBeFalsy();
  const before = await listed();
  expect(bySource(before, 'e1')?.text).toBe('20');
  expect(bySource(before, 's1', 'd1')?.text).toBe('40');
  expect(bySource(before, 's1', 'd2')?.text).toBe('30');

  const changed = await s.apply([
    { type: 'setEndCondition', featureId: 'e1', dir: 'dir1', value: { type: 'blind', depth: '25' } },
    { type: 'setDimension', featureId: 's1', constraintId: 'd1', value: '55' },
  ] as Command[]);
  expect(changed.committed, JSON.stringify(changed.error ?? changed.broken)).toBe(true);
  await s.save('p.3dbx');
  await callTool(s, 'drawing_open', { path: 'p.3dbd' });
  const after = await listed();
  expect(bySource(after, 'e1')?.text).toBe('25');
  expect(bySource(after, 's1', 'd1')?.text).toBe('55');
  expect(bySource(after, 's1', 'd2')?.text).toBe('30');

  // the depth dimension pointed between the two faces of the width: the number is no longer the depth
  const d = drawingOf(s);
  const all = () => page(d.doc!).dimensions as Dimension[];
  const depth = all().find((x) => sourceHolds(x) && !x.source.constraint)!;
  const width = all().find((x) => sourceHolds(x) && x.source.constraint === 'd1')!;
  expect(depth.kind === 'linear' && width.kind === 'linear').toBe(true);
  const w = width as Extract<Dimension, { kind: 'linear' }>;
  (d as unknown as { doc: unknown }).doc = applyDrawingCommand(d.doc!, { type: 'setDimension', dimensionId: depth.id, patch: { a: w.a, b: w.b } as never });
  const moved = all().find((x) => x.id === depth.id)!;
  expect(sourceHolds(moved)).toBe(false);
  expect((await listed()).find((r) => r.id === depth.id)?.source).toBeUndefined();
}, 240_000);
