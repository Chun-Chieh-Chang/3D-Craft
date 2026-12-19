/**
 * ADR 0290: an automatic drawing writes the designer's dimensions first — the depths of the extrusions and the lengths in the sketches — as SolidWorks' model
 * items, and finds from the part only what those do not say. A plate (40 × 30, 20 deep), a boss on it (7) and a pocket in the boss (3): the boss's start and the
 * pocket's opening are not faces of the part, so those two depths are found from their other end and the face the depth away.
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
const root = mkdtempSync(join(tmpdir(), 'drawing-model-dimensions-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const square = (k: string, half: number, plane: object) => ({
  id: `s${k}`, type: 'sketch', name: `Sketch ${k}`, suppressed: false, plane,
  entities: [
    ...[[-half, -half], [half, -half], [half, half], [-half, half]].map(([x, y], i) => ({ id: `${k}p${i}`, type: 'point', x, y })),
    ...[0, 1, 2, 3].map((i) => ({ id: `${k}l${i}`, type: 'line', p1: `${k}p${i}`, p2: `${k}p${(i + 1) % 4}` })),
  ],
  constraints: [0, 1, 2, 3].map((i) => ({ id: `${k}f${i}`, type: 'fix', point: `${k}p${i}` })),
});

const features = [
  {
    id: 's1', type: 'sketch', name: 'Plate sketch', suppressed: false, plane: { kind: 'datum', name: 'plane:front' },
    entities: [
      ...[[-20, -15], [20, -15], [20, 15], [-20, 15]].map(([x, y], i) => ({ id: `p${i}`, type: 'point', x, y })),
      ...[0, 1, 2, 3].map((i) => ({ id: `l${i}`, type: 'line', p1: `p${i}`, p2: `p${(i + 1) % 4}` })),
    ],
    constraints: [
      { id: 'c0', type: 'fix', point: 'p0' },
      { id: 'c1', type: 'horizontal', a: 'l0' }, { id: 'c2', type: 'vertical', a: 'l1' }, { id: 'c3', type: 'horizontal', a: 'l2' }, { id: 'c4', type: 'vertical', a: 'l3' },
      { id: 'd1', type: 'distance', a: 'l0', value: '40' },
      { id: 'd2', type: 'distance', a: 'l1', value: '30' },
    ],
  },
  { id: 'e1', type: 'extrude', name: 'Plate', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '20' } },
  square('b', 5, { kind: 'face', name: 'e1:cap:end' }),
  { id: 'e2', type: 'extrude', name: 'Boss', suppressed: false, sketch: 'sb', op: 'boss', dir1: { type: 'blind', depth: '7' } },
  square('c', 2, { kind: 'face', name: 'e2:cap:end' }),
  { id: 'e3', type: 'extrude', name: 'Pocket', suppressed: false, sketch: 'sc', op: 'cut', dir1: { type: 'blind', depth: '3' } },
];

type Report = { modelDimensions?: { imported: string[]; covered: string[]; skipped: { what: string; reason: string }[] }; checks: { coverage: { complete: boolean } } };

it("writes the extrusions' depths and the sketch's lengths as the designer gave them, each once, and the drawing stays complete", async () => {
  await s.newPart();
  const built = await s.apply(features.map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save('model-dims.3dbx');
  const r = await callTool(s, 'drawing_create', { picture: false });
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 1500)).toBeFalsy();
  const rep = JSON.parse((r.content.find((x) => x.type === 'text') as { text: string }).text).drawing as Report;
  const md = rep.modelDimensions!;
  expect(md, 'the report says which of the designer\'s dimensions it wrote').toBeDefined();
  const written = [...md.imported, ...md.covered];
  for (const what of ['Plate depth 20', 'Boss depth 7', 'Pocket depth 3', 'Plate sketch d1 = 40', 'Plate sketch d2 = 30'])
    expect(written, `${what} — skipped: ${JSON.stringify(md.skipped)}`).toContain(what);
  // the boss's start and the pocket's opening are not faces: those two are found from their other end, one-sided, and still written by the planner itself
  expect(md.imported).toContain('Boss depth 7');
  expect(md.imported).toContain('Pocket depth 3');
  expect(rep.checks.coverage.complete).toBe(true);

  const d = drawingOf(s);
  const doc = d.doc!;
  const texts: string[] = [];
  const pairs = new Set<string>();
  for (let i = 0; i < doc.pages.length; i++) {
    const b = d.build(doc, i);
    for (const dim of page(doc, i).dimensions) {
      if (dim.kind !== 'linear') continue;
      const t = (b.outcomes.get(dim.id) as { text?: string }).text ?? '';
      texts.push(t);
      const key = [JSON.stringify(dim.a), JSON.stringify(dim.b)].sort().join('|');
      expect(pairs.has(key), `two dimensions between the same faces: ${t}`).toBe(false);
      pairs.add(key);
    }
  }
  for (const v of ['20', '7', '3', '40', '30']) expect(texts, `the drawing says ${v}`).toContain(v);
  // a depth given by the designer is not said a second time as the sum it is part of
  expect(texts.filter((t) => t === '7').length).toBe(1);
  expect(texts.filter((t) => t === '3').length).toBe(1);
});
