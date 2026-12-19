import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { page } from '@3db/model';
import { CadSession } from '../src/session';
import { drawingOf } from '../src/drawingTools';
import { callTool } from '../src/server';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-section-circle-'));

beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'zh-TW' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const jsonOf = (r: Awaited<ReturnType<typeof callTool>>) =>
  JSON.parse((r.content.find((c) => c.type === 'text') as { text: string }).text);

it('D4: MCP inspect exposes projected section circle and apply dimensions its diameter cleanly', async () => {
  const built = await s.apply([
    {
      type: 'insertFeature',
      index: 0,
      feature: {
        id: 'sk1',
        type: 'sketch',
        name: 'sk1',
        suppressed: false,
        plane: { kind: 'datum', name: 'plane:front' },
        entities: [
          { id: 'p0', type: 'point', x: 0, y: 0 },
          { id: 'p1', type: 'point', x: 12, y: 0 },
          { id: 'p2', type: 'point', x: 6, y: 24 },
          { id: 'p3', type: 'point', x: 0, y: 24 },
          { id: 'l0', type: 'line', p1: 'p0', p2: 'p1' },
          { id: 'l1', type: 'line', p1: 'p1', p2: 'p2' },
          { id: 'l2', type: 'line', p1: 'p2', p2: 'p3' },
          { id: 'l3', type: 'line', p1: 'p3', p2: 'p0' },
          { id: 'a0', type: 'point', x: 0, y: -1 },
          { id: 'a1', type: 'point', x: 0, y: 25 },
          { id: 'axis', type: 'line', p1: 'a0', p2: 'a1', construction: true },
        ],
        constraints: [],
      },
    },
    {
      type: 'insertFeature',
      index: 1,
      feature: {
        id: 'rv1',
        type: 'revolve',
        name: 'rv1',
        suppressed: false,
        sketch: 'sk1',
        axis: 'axis',
        op: 'boss',
        dir1: { type: 'blind', angle: '360deg' },
      },
    },
  ]);
  expect(built.committed, JSON.stringify(built.error)).toBe(true);
  await callTool(s, 'part_save', { path: 'frustum.3dbx' });

  const created = jsonOf(await callTool(s, 'drawing_create', { main: 'front', section: false, picture: false }));
  const mainId = created.drawing.views[0].id as string;

  // Insert a horizontal section looking straight along the cone axis at y = 12 (diameter = 18).
  const secRes = await callTool(s, 'drawing_apply', {
    picture: false,
    commands: [
      {
        type: 'insertViews',
        views: [{ id: 'sec_a', name: '剖面 A-A', kind: 'section', parent: mainId, label: 'A', line: [[-20, 12], [20, 12]], flip: true }],
      },
    ],
  });
  expect(secRes.isError, JSON.stringify(secRes.content[0])).toBeFalsy();

  const inspected = jsonOf(await callTool(s, 'drawing_inspect', {}));
  const secView = inspected.views.find((v: { id: string }) => v.id === 'sec_a');
  expect(secView).toBeDefined();
  const secCircle = secView.elements.find((e: { type: string; diameter?: number }) => e.type === 'section circle' && Math.abs((e.diameter ?? 0) - 18) < 0.05);
  expect(secCircle, JSON.stringify(secView.elements)).toBeDefined();
  expect(secCircle.refKind).toBe('projection');

  const dimRes = await callTool(s, 'drawing_apply', {
    picture: false,
    commands: [
      {
        type: 'insertDimensions',
        dimensions: [{ id: 'd_sec', view: 'sec_a', kind: 'diameter', ref: { kind: 'projection', name: secCircle.ref }, angle: 45, leader: 10 }],
      },
    ],
  });
  expect(dimRes.isError, JSON.stringify(dimRes.content[0])).toBeFalsy();

  const d = drawingOf(s);
  const checks = d.checks(d.doc!);
  expect(checks.failed).toEqual([]);
  const dimOutcome = d.build(d.doc!, 0).outcomes.get('d_sec');
  expect(dimOutcome && 'text' in dimOutcome ? dimOutcome.text : null).toBe('Ø18');
  expect(page(d.doc!, 0).dimensions.some((x) => x.id === 'd_sec')).toBe(true);
});
