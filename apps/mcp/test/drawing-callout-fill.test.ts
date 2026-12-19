/**
 * ADR 0291: the self-check holds a drawing to V1 (views at least minViewClearance apart, counting their dimensions and callouts) and to rule 2-2 (fill <= 0.95), and
 * the sheet search did not: it tried a larger sheet only for fill. A Ø20 bar with a Ø6 tapped side hole chamfered at its mouth (like the user's 零件3): its callout
 * took the top view's box 12.6 mm into the isometric's on A4, and A4 stood. The search now takes the next size for either fault. (The other half of ADR 0291, a
 * leader steered so the page is not fuller than 2-2, reproduces only on 零件3 itself, which is not in the repository; checked there by hand.)
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Command } from '@3db/model';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-callout-fill-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const front = { kind: 'datum', name: 'plane:front' } as const;
it('a tapped bar: its long callout does not leave two views overlapping', async () => {
  await s.newPart();
  const features = [
    { id: 's1', type: 'sketch', name: 's1', suppressed: false, plane: front, entities: [{ id: 'o', type: 'point', x: 0, y: 0 }, { id: 'c1', type: 'circle', center: 'o', radius: 10 }], constraints: [{ id: 'f', type: 'fix', point: 'o' }] },
    { id: 'e1', type: 'extrude', name: 'Bar', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '40' } },
    { id: 'pl', type: 'refPlane', name: 'Tangent', suppressed: false, def: { mode: 'offset', plane: { kind: 'datum', name: 'plane:top' }, distance: '10' } },
    { id: 's2', type: 'sketch', name: 'Spot', suppressed: false, plane: { kind: 'datum', name: 'pl' }, entities: [{ id: 'p', type: 'point', x: 0, y: -20 }], constraints: [{ id: 'f2', type: 'fix', point: 'p' }] },
    { id: 'h1', type: 'hole', name: 'Tap', suppressed: false, sketch: 's2', kind: 'tapped', diameter: '6', end: { type: 'blind', depth: '10' } },
    { id: 'ch', type: 'chamfer', name: 'Mouth', suppressed: false, edges: [{ kind: 'edge', name: '{e1:side:s1.c1|h1:side:s2.p.wall}' }], faces: [], mode: 'angleDistance', distance: '0.3', second: '45' },
  ];
  const built = await s.apply(features.map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save('tapped.3dbx');
  const r = await callTool(s, 'drawing_create', { picture: false, title: { generalTolerance: 'ISO 2768-m' } });
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 800)).toBeFalsy();
  const rep = JSON.parse((r.content.find((x) => x.type === 'text') as { text: string }).text).drawing;
  expect(rep.checks.quality.failed, JSON.stringify(rep.checks.quality.failed)).toEqual([]);
  expect(rep.checks.clutter.count).toBe(0);
}, 180_000);
