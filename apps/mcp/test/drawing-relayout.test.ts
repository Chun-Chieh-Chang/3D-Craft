/**
 * With the sheet left to the program, the first page used to be laid out twice: once with 'auto', then again on the size that came out. The second layout is
 * now made only when some fit of the first took another size. The shortcut is held to the long way here: the same drawing, and both branches really taken.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { writePartFile } from '@3db/io';
import * as B from '../../../tests/phase1/builders';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { drawingOf } from '../src/drawingTools';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-relayout-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

/** A 5 mm plate, w × h, with `holes` holes in a grid. */
async function plate(w: number, h: number, holes: number): Promise<string> {
  const n = Math.ceil(Math.sqrt(holes || 1));
  const circles = Array.from({ length: holes }, (_, i) => B.circle(`c${i}`, ((i % n) + 1) * (w / (n + 1)), (Math.floor(i / n) + 1) * (h / (n + 1)), Math.min(w, h) / (6 * n)));
  const doc = B.build(B.sketch('s', B.front, B.rectangle('r', 0, 0, w, h), ...circles), B.extrude('e', 's', 'boss', { type: 'blind', depth: '5' }));
  const name = `p-${w}-${h}-${holes}.3dbx`;
  writeFileSync(join(root, name), await writePartFile(doc));
  return name;
}

async function draw(part: string, twice: boolean) {
  await s.open(part);
  const d = drawingOf(s);
  d.layOutAlwaysTwice = twice;
  const r = await callTool(s, 'drawing_create', { path: `${part}-${twice}.3dbd`, picture: false });
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 500)).toBeFalsy();
  d.layOutAlwaysTwice = false;
  return { pages: d.doc!.pages, layouts: d.firstPageLayouts };
}

describe.each([
  // [w, h, holes, layouts of the first page]: one layout where every fit took the final sheet, two where one of them took another
  [40, 16, 0, 1],
  [70, 53, 9, 1],
  [120, 90, 25, 1],
  [40, 30, 9, 1],
  [100, 75, 0, 1],
  [150, 60, 9, 1],
  // the plates found, in a scan of 276 sizes, where a fit of the first layout took another sheet (the names of the views are off by default, ADR 0297: with them on,
  // plates as small as 40 × 30 did it, because the names took room under the views)
  [160, 60, 25, 2],
  [180, 60, 25, 2],
])('a %i × %i plate with %i holes', (w, h, holes, layouts) => {
  it(`lays the first page out ${layouts} time(s) and draws what laying it out twice draws`, async () => {
    const part = await plate(w, h, holes);
    const short = await draw(part, false);
    expect(short.layouts).toBe(layouts);
    const long = await draw(part, true);
    expect(long.layouts).toBe(2);
    expect(short.pages).toEqual(long.pages);
  }, 120_000);
});
