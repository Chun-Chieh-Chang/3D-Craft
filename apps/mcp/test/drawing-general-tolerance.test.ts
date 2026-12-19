/**
 * ADR 0288: a drawing made with a general tolerance passes the title-block check C5; one made without says so. Measured 2026-12-12: the user's 零件2 failed C5
 * (generalTolerance blank on pages 1 and 2) and nothing in the app let them say what to write.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { page, type Command } from '@3db/model';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { drawingOf } from '../src/drawingTools';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-tol-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const prism = [
  { id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: { kind: 'datum', name: 'plane:front' },
    entities: [...[[0, 0], [30, 0], [30, 20], [0, 20]].map(([x, y], i) => ({ id: `p${i}`, type: 'point', x, y })), ...[0, 1, 2, 3].map((i) => ({ id: `l${i}`, type: 'line', p1: `p${i}`, p2: `p${(i + 1) % 4}` }))],
    constraints: [0, 1, 2, 3].map((i) => ({ id: `f${i}`, type: 'fix', point: `p${i}` })) },
  { id: 'e1', type: 'extrude', name: 'Block', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '12' } },
];

async function checks(name: string, title?: Record<string, string>) {
  await s.newPart();
  const built = await s.apply(prism.map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save(`${name}.3dbx`);
  const r = await callTool(s, 'drawing_create', { picture: false, ...(title ? { title } : {}) });
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 1500)).toBeFalsy();
  return JSON.parse((r.content.find((c) => c.type === 'text') as { text: string }).text).drawing.checks.quality as { failed?: { rule: string; detail: string }[] };
}

describe('the general tolerance of an automatic drawing', () => {
  it('written: C5 is not among the failed checks', async () => {
    const q = await checks('with', { generalTolerance: 'ISO 2768-m' });
    expect((q.failed ?? []).map((f) => f.rule)).not.toContain('C5');
  }, 120_000);

  it('left out: C5 fails and names the blank field', async () => {
    const q = await checks('without');
    const c5 = (q.failed ?? []).find((f) => f.rule === 'C5');
    expect(c5?.detail).toContain('generalTolerance is blank');
  }, 120_000);

  it('a second page carries the same title block: both pages have the tolerance and the name, and C5 passes', async () => {
    // a 40 x 30 x 8 plate with four micro radii: the drawing gets a page 2 with detail views
    const W = 40, H = 30;
    const plate: Command[] = [
      { type: 'insertFeature', index: 0, feature: { id: 's1', type: 'sketch', name: 's1', suppressed: false, plane: { kind: 'datum', name: 'plane:top' },
        entities: [{ id: 'p0', type: 'point', x: 0, y: 0 }, { id: 'p1', type: 'point', x: W, y: 0 }, { id: 'p2', type: 'point', x: W, y: H }, { id: 'p3', type: 'point', x: 0, y: H },
          { id: 'l0', type: 'line', p1: 'p0', p2: 'p1' }, { id: 'l1', type: 'line', p1: 'p1', p2: 'p2' }, { id: 'l2', type: 'line', p1: 'p2', p2: 'p3' }, { id: 'l3', type: 'line', p1: 'p3', p2: 'p0' }],
        constraints: [{ id: 'h0', type: 'horizontal', a: 'l0' }, { id: 'v1', type: 'vertical', a: 'l1' }, { id: 'h2', type: 'horizontal', a: 'l2' }, { id: 'v3', type: 'vertical', a: 'l3' },
          { id: 'w', type: 'distance', a: 'l0', value: String(W) }, { id: 'd', type: 'distance', a: 'l1', value: String(H) }, { id: 'o', type: 'coincident', a: 'p0', b: '@origin' }] } } as Command,
      { type: 'insertFeature', index: 1, feature: { id: 'e1', type: 'extrude', name: 'e1', suppressed: false, sketch: 's1', op: 'boss', dir1: { type: 'blind', depth: '8' } } } as Command,
      ...['{e1:side:s1.l0|e1:side:s1.l1}', '{e1:side:s1.l1|e1:side:s1.l2}', '{e1:side:s1.l2|e1:side:s1.l3}', '{e1:side:s1.l0|e1:side:s1.l3}'].map(
        (name, i) => ({ type: 'insertFeature', index: 2 + i, feature: { id: `f${i}`, type: 'fillet', name: `f${i}`, suppressed: false, edges: [{ kind: 'edge', name }], radius: ['0.3', '0.4', '0.5', '0.6'][i]! } }) as Command),
    ];
    await s.newPart();
    const built = await s.apply(plate);
    expect(built.committed, JSON.stringify(built.error)).toBe(true);
    await s.save('micro.3dbx');
    const r = await callTool(s, 'drawing_create', { picture: false, title: { generalTolerance: 'ISO 2768-m', material: 'S45C' } });
    expect(r.isError, JSON.stringify(r.content[0]).slice(0, 1500)).toBeFalsy();
    const doc = drawingOf(s).doc!;
    expect(doc.pages).toHaveLength(2);
    for (const i of [0, 1]) {
      expect(page(doc, i).title.generalTolerance, `page ${i + 1}`).toBe('ISO 2768-m');
      expect(page(doc, i).title.material, `page ${i + 1}`).toBe('S45C');
      expect(page(doc, i).title.drawingName, `page ${i + 1}`).toBe(page(doc, 0).title.drawingName);
    }
    const failed = JSON.parse((r.content.find((c) => c.type === 'text') as { text: string }).text).drawing.checks.quality.failed as { rule: string }[] | undefined;
    expect((failed ?? []).map((f) => f.rule)).not.toContain('C5');
  }, 180_000);
});
