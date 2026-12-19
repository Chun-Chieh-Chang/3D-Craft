import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { page } from '@3db/model';
import { CadSession } from '../src/session';
import { drawingOf } from '../src/drawingTools';
import { callTool } from '../src/server';
import { PLATE_WITH_HOLE } from '../src/examples';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-stacked-trailing-'));

beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'zh-TW' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const jsonOf = (r: Awaited<ReturnType<typeof callTool>>) =>
  JSON.parse((r.content.find((c) => c.type === 'text') as { text: string }).text);

it('D5/D6: MCP validates 1.8 mm stacked tolerance floor under P6 gate, flags small non-stacked text, and toggles trailingZeros', async () => {
  const built = await s.apply(PLATE_WITH_HOLE);
  expect(built.committed, JSON.stringify(built.error)).toBe(true);
  await callTool(s, 'part_save', { path: 'plate.3dbx' });

  await callTool(s, 'drawing_create', { picture: false });
  const tolRes = jsonOf(await callTool(s, 'drawing_tolerance', { dimension: '60', tolerance: '+0.05/-0.02', precision: 3, trailingZeros: true, picture: false }));
  expect(tolRes.changed).toBeTruthy();

  const d = drawingOf(s);
  const dim60 = page(d.doc!, 0).dimensions.find((x) => x.id === tolRes.changed)!;
  expect(dim60.trailingZeros).toBe(true);
  expect(d.build(d.doc!, 0).outcomes.get(dim60.id)).toMatchObject({ text: '60.000 +0.050/-0.020' });

  // Scale drawing text down to 3.0 mm: stacked tolerance floors at 1.8 mm and passes P6 (outOfRange is empty).
  const sizeRes = jsonOf(await callTool(s, 'drawing_text_size', { all: 3, picture: false }));
  expect(sizeRes.drawing.checks.text.outOfRange).toEqual([]);
  const p6 = sizeRes.drawing.checks.quality.rules.find((r: { rule: string }) => r.rule === 'P6');
  expect(p6?.pass).toBe(true);
  expect(sizeRes.drawing.checks.text.min).toBeCloseTo(1.8, 2);

  // Red-team negative check: a non-stacked note smaller than 2.5 mm must still fail outOfRange and P6.
  const mainViewId = page(d.doc!, 0).views[0]!.id;
  await callTool(s, 'drawing_apply', {
    picture: false,
    commands: [{ type: 'insertAnnotations', annotations: [{ id: 'tiny_note', view: mainViewId, kind: 'note', at: [0, 0], text: 'TINY', height: 2.0 }] }],
  });
  const badChecks = d.checks(d.doc!);
  expect(badChecks.text.outOfRange.some((x) => x.includes('TINY'))).toBe(true);
  expect(badChecks.quality.rules.find((r) => r.rule === 'P6')?.pass).toBe(false);
});
