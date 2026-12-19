/**
 * ADR 0290: a dimension starts at what it measures, so the place it measures must be drawn there. diamond-pin's flats are at the top of the pin; the view below
 * draws them only with hidden lines (behind the Ø16 collar), and dimensioned there, "6" and "3" started near the middle of the view and ran across the circle,
 * where the Ø16 crossed them (D5), and "3" slid 20 mm off to clear it. With the side view that shows the flats taken, no linear dimension of the drawing starts
 * at a face its own view draws only with hidden lines, and the sheet is clear.
 */
import { afterAll, beforeAll, expect, it } from 'vitest';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { page } from '@3db/model';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { drawingOf } from '../src/drawingTools';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-visible-places-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

it('diamond-pin: the flats are dimensioned where they are drawn, and nothing crosses', async () => {
  copyFileSync('tests/golden/diamond-pin.3dbx', join(root, 'diamond-pin.3dbx'));
  await s.open('diamond-pin.3dbx');
  const r = await callTool(s, 'drawing_create', { picture: false, title: { generalTolerance: 'ISO 2768-m' } });
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 800)).toBeFalsy();
  const rep = JSON.parse((r.content.find((x) => x.type === 'text') as { text: string }).text).drawing as { checks: { clutter: { count: number }; quality: { failed: unknown[] }; coverage: { complete: boolean } } };
  expect(rep.checks.clutter.count, JSON.stringify(rep.checks.clutter)).toBe(0);
  expect(rep.checks.quality.failed, JSON.stringify(rep.checks.quality.failed)).toEqual([]);
  expect(rep.checks.coverage.complete).toBe(true);
  const d = drawingOf(s) as unknown as { doc: Parameters<typeof page>[0]; dimensionViews(doc: unknown, all?: boolean): { viewId: string; hidden?: ReadonlySet<string> }[] };
  const doc = d.doc;
  const hiddenIn = new Map(d.dimensionViews(doc, true).map((v) => [v.viewId, v.hidden ?? new Set<string>()]));
  let flats = 0;
  for (let i = 0; i < doc.pages.length; i++)
    for (const dim of page(doc, i).dimensions) {
      if (dim.kind !== 'linear') continue;
      const hidden = hiddenIn.get(dim.view)!;
      for (const ref of [dim.a, dim.b]) {
        expect(hidden.has(ref.name), `${dim.id} starts at ${ref.name}, which ${dim.view} draws only with hidden lines`).toBe(false);
        if (ref.name.startsWith('cut1:cap:start') || ref.name.startsWith('cut2:cap:start')) flats++;
      }
    }
  expect(flats, 'the flats are dimensioned').toBeGreaterThanOrEqual(2);
});
