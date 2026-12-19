/**
 * ADR 0289: of equal slants (and equal rounds) one stands for the group, and it is the one at the upper left of its view. The rows of linear dimensions go to the right of
 * and below a view, and their extension lines run along the outline a leader or an angle ends on, so a representative at the right or below crossed them
 * (measured on the user's 零件2: the hexagon's "4×60°" and "6×R0.2" each crossed an extension line, a D5 failure at 2:1).
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { page, type Command } from '@3db/model';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { drawingOf } from '../src/drawingTools';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-representative-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const R = 10;
const hex: [number, number][] = [0, 1, 2, 3, 4, 5].map((k) => [R * Math.cos((60 * k * Math.PI) / 180), R * Math.sin((60 * k * Math.PI) / 180)]);
const features = [
  { id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: { kind: 'datum', name: 'plane:front' },
    entities: [...hex.map(([x, y], i) => ({ id: `p${i}`, type: 'point', x, y })), ...hex.map((_, i) => ({ id: `l${i}`, type: 'line', p1: `p${i}`, p2: `p${(i + 1) % 6}` }))],
    constraints: hex.map((_, i) => ({ id: `f${i}`, type: 'fix', point: `p${i}` })) },
  { id: 'e1', type: 'extrude', name: 'Prism', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '12' } },
];

it('the counted angle of a hexagon stands for the slant at the upper left of its view, clear of the rows to the right and below', async () => {
  await s.newPart();
  const built = await s.apply(features.map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save('hex-rep.3dbx');
  const r = await callTool(s, 'drawing_create', { picture: false });
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 1500)).toBeFalsy();
  const d = drawingOf(s);
  const doc = d.doc!;
  const b = d.build(doc, 0);
  const angles = page(doc, 0).dimensions.filter((x) => x.kind === 'angle');
  expect(angles.length, 'the hexagon has one counted angle').toBe(1);
  const out = b.outcomes.get(angles[0]!.id) as { text?: string; handle?: { kind: string; centre: [number, number] } };
  expect(out.text).toBe('4×60°');
  expect(out.handle?.kind).toBe('angle');
  const view = b.placed.get(angles[0]!.view)!;
  const c = out.handle!.centre;
  // the corner the angle is drawn at is left of the view's middle: the representative is on the left of the hexagon
  expect(c[0], 'the angle is at the left of its view').toBeLessThan(view.at[0] + 1e-6);
});
