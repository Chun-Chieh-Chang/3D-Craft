import { afterAll, beforeAll, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { allViews, page } from '@3db/model';
import { CadSession } from '../src/session';
import { drawingOf } from '../src/drawingTools';
import { callTool } from '../src/server';
import { PLATE_WITH_HOLE } from '../src/examples';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-cross-page-'));

beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'zh-TW' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const jsonOf = (r: Awaited<ReturnType<typeof callTool>>) =>
  JSON.parse((r.content.find((c) => c.type === 'text') as { text: string }).text);

it('D2/D3: MCP drawing_apply moves section/detail views across pages, builds non-empty geometry, exports PDF, and refuses invalid/orphan inputs', async () => {
  const builtPart = await s.apply(PLATE_WITH_HOLE);
  expect(builtPart.committed, JSON.stringify(builtPart.error)).toBe(true);
  await callTool(s, 'part_save', { path: 'plate.3dbx' });

  const created = jsonOf(await callTool(s, 'drawing_create', { section: true, picture: false }));
  expect(created.drawing.views.length).toBeGreaterThanOrEqual(2);
  const d = drawingOf(s);
  const doc0 = d.doc!;
  const mainView = page(doc0, 0).views.find((v) => !('parent' in v))!;
  const sectionView = page(doc0, 0).views.find((v) => v.kind === 'section');
  expect(mainView).toBeDefined();

  // Add page 2, insert a detail view of mainView on page 1, and move both section (if present) and detail to page 2 via drawing_apply.
  const applyRes = await callTool(s, 'drawing_apply', {
    picture: false,
    commands: [
      { type: 'insertPage', page: { name: '詳圖與剖面頁' } },
      {
        type: 'insertViews',
        pageIndex: 0,
        views: [{ id: 'det_cross', name: '詳圖 B', kind: 'detail', parent: mainView.id, centre: [0, 0], radius: 8, label: 'B' }],
      },
      { type: 'moveViewToPage', viewId: 'det_cross', targetPageIndex: 1 },
      ...(sectionView ? [{ type: 'moveViewToPage', viewId: sectionView.id, targetPageIndex: 1 }] : []),
    ],
  });
  expect(applyRes.isError, JSON.stringify(applyRes.content[0])).toBeFalsy();

  const docAfter = d.doc!;
  expect(docAfter.pages).toHaveLength(2);
  expect(page(docAfter, 1).views.some((v) => v.id === 'det_cross')).toBe(true);
  if (sectionView) expect(page(docAfter, 1).views.some((v) => v.id === sectionView.id)).toBe(true);

  // Page 2 must render non-empty geometry and valid placement (not silent blank).
  const built1 = d.build(docAfter, 1);
  expect(built1.viewErrors).toEqual([]);
  const detPlaced = built1.placed.get('det_cross');
  expect(detPlaced).toBeDefined();
  expect(detPlaced!.w).toBeGreaterThan(0);
  expect(detPlaced!.h).toBeGreaterThan(0);
  expect(built1.scene.items.some((i) => i.owner === 'view:det_cross' && i.kind === 'polyline')).toBe(true);

  // Page 1 must still draw detail circle B onto mainView.
  const built0 = d.build(docAfter, 0);
  expect(built0.scene.items.some((i) => i.owner === 'detailLabel:det_cross')).toBe(true);

  // Picture on page 2 & multi-page PDF export succeed.
  const pic1 = await d.picture({ pageIndex: 1 });
  expect(pic1.png.byteLength).toBeGreaterThan(100);
  const pdf = await d.export('cross-page.pdf', 'pdf');
  expect(pdf.bytes).toBeGreaterThan(500);

  // Red-team input corruption: invalid page index and missing viewId throw and leave doc untouched.
  const snapBefore = JSON.stringify(d.doc);
  const badPageLow = await callTool(s, 'drawing_apply', {
    picture: false,
    commands: [{ type: 'moveViewToPage', viewId: 'det_cross', targetPageIndex: -1 }],
  });
  expect(badPageLow.isError).toBe(true);
  const badPageHigh = await callTool(s, 'drawing_apply', {
    picture: false,
    commands: [{ type: 'moveViewToPage', viewId: 'det_cross', targetPageIndex: 99 }],
  });
  expect(badPageHigh.isError).toBe(true);
  const badView = await callTool(s, 'drawing_apply', {
    picture: false,
    commands: [{ type: 'moveViewToPage', viewId: 'no_such_view', targetPageIndex: 0 }],
  });
  expect(badView.isError).toBe(true);
  expect(JSON.stringify(d.doc)).toBe(snapBefore);

  // Red-team orphan check: a corrupted doc with missing parent must surface explicitly in checks().failed rather than silently staying blank.
  const orphanDoc = structuredClone(d.doc!);
  orphanDoc.pages[1]!.views.push({
    id: 'orphan_det',
    name: '孤兒詳圖',
    kind: 'detail',
    parent: 'missing_parent',
    centre: [0, 0],
    radius: 5,
    label: 'Z',
  });
  expect(allViews(orphanDoc).some((v) => v.id === 'orphan_det')).toBe(true);
  const checks = d.checks(orphanDoc);
  expect(checks.failed.some((f) => f.id === 'orphan_det')).toBe(true);
}, 120_000);
