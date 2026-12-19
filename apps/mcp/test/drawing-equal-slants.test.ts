/**
 * Equal slants are one counted angle (ADR 0286). Measured 2026-12-12 on the user's 零件2: the hexagon's four slanted sides were four 60° dimensions on one small view,
 * crowding each other. Only slants within the draft range were counted; those past it never were. The sides of a hexagon are equal (the same tilt, the same size), so
 * "4×60°" says all four, and the self-check, which holds a counted angle to exactly that many equal slants in the view, still calls them sized.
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
const root = mkdtempSync(join(tmpdir(), 'drawing-slants-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const prism = (pts: [number, number][]) => [
  {
    id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: { kind: 'datum', name: 'plane:front' },
    entities: [...pts.map(([x, y], i) => ({ id: `p${i}`, type: 'point', x, y })), ...pts.map((_, i) => ({ id: `l${i}`, type: 'line', p1: `p${i}`, p2: `p${(i + 1) % pts.length}` }))],
    constraints: pts.map((_, i) => ({ id: `f${i}`, type: 'fix', point: `p${i}` })),
  },
  { id: 'e1', type: 'extrude', name: 'Prism', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '12' } },
];

async function angles(name: string, features: unknown[]) {
  await s.newPart();
  const built = await s.apply(features.map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save(`${name}.3dbx`);
  const r = await callTool(s, 'drawing_create', { picture: false });
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 1500)).toBeFalsy();
  const coverage = JSON.parse((r.content.find((c) => c.type === 'text') as { text: string }).text).drawing.checks.coverage;
  const d = drawingOf(s);
  const doc = d.doc!;
  const texts: string[] = [];
  for (let i = 0; i < doc.pages.length; i++) {
    const b = d.build(doc, i);
    for (const dim of page(doc, i).dimensions) if (dim.kind === 'angle') texts.push((b.outcomes.get(dim.id) as { text?: string }).text ?? '');
  }
  return { texts, coverage };
}

const R = 10;
const hexagon: [number, number][] = [0, 1, 2, 3, 4, 5].map((k) => [R * Math.cos(((30 + 60 * k) * Math.PI) / 180), R * Math.sin(((30 + 60 * k) * Math.PI) / 180)]);

describe('equal slants past the draft range', () => {
  it('a hexagon: its four slanted sides are one 4×60°, and the self-check calls them sized', async () => {
    const r = await angles('hex', prism(hexagon));
    expect(r.texts).toEqual(['4×60°']);
    expect(r.coverage.slants).toMatchObject({ total: 4, determined: 4, missing: [] });
    expect(r.coverage.complete).toBe(true);
  }, 120_000);

  it('slants that differ are each written: a block with a 45° and a shallower corner', async () => {
    const r = await angles('unequal', prism([[0, 0], [40, 0], [40, 20], [25, 35], [0, 20]]));
    expect(r.texts.length).toBe(2);
    expect(r.texts.every((t) => !t.includes('×'))).toBe(true);
    expect(r.coverage.slants).toMatchObject({ total: 2, determined: 2, missing: [] });
  }, 120_000);
});
