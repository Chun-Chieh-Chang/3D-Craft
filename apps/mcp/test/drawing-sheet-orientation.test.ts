/**
 * ADR 0289: an automatic drawing is landscape first, portrait only when no landscape sheet holds the part at 1:1 (the user's order of preference, 2026-12-12), and a
 * part clearly taller than wide in its main view lies flat: its main view is turned a quarter (`orientation.roll`), as a shaft is drawn, so its long side runs along the
 * sheet's long side. Measured on the user's 零件2 (62.6 x 10 x 11.5): upright it lay in a corner of a landscape A3 at 1:1; flat it is 2:1 on the same sheet.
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
const root = mkdtempSync(join(tmpdir(), 'drawing-orientation-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const bar = (w: number, h: number) => [
  { id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: { kind: 'datum', name: 'plane:front' },
    entities: [[0, 0], [w, 0], [w, h], [0, h]].map(([x, y], i) => ({ id: `p${i}`, type: 'point', x, y })).concat([0, 1, 2, 3].map((i) => ({ id: `l${i}`, type: 'line', p1: `p${i}`, p2: `p${(i + 1) % 4}` })) as never),
    constraints: [0, 1, 2, 3].map((i) => ({ id: `f${i}`, type: 'fix', point: `p${i}` })) },
  { id: 'e1', type: 'extrude', name: 'Bar', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '12' } },
];

async function sheetOf(name: string, w: number, h: number, extra: Record<string, unknown> = {}) {
  await s.newPart();
  const built = await s.apply(bar(w, h).map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save(`${name}.3dbx`);
  const r = await callTool(s, 'drawing_create', { picture: false, ...extra });
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 1500)).toBeFalsy();
  const doc = drawingOf(s).doc!;
  return page(doc, 0).sheet;
}

describe('sheet orientation of an automatic drawing', () => {
  it('a part that fits a landscape sheet at 1:1 stays landscape, however tall for its width', async () => {
    const sh = await sheetOf('tall-small', 10, 63);
    expect(sh.orientation).toBe('landscape');
  }, 120_000);

  it('a wide part is landscape', async () => {
    expect((await sheetOf('wide', 200, 20)).orientation).toBe('landscape');
  }, 120_000);

  it('a tall part lies flat on a landscape sheet: its main view is turned a quarter, and it holds at 1:1 or better', async () => {
    const sh = await sheetOf('tall-big', 30, 280);
    expect(sh.orientation).toBe('landscape');
    expect(sh.scale[0] / sh.scale[1]).toBeGreaterThanOrEqual(1);
    const main = page(drawingOf(s).doc!, 0).views.find((v) => !('parent' in v)) as { orientation?: { roll?: number } };
    expect(Math.abs(main.orientation?.roll ?? 0) % 360, 'the main view is turned').toBeGreaterThan(1);
  }, 120_000);

  it('a wide part is not turned', async () => {
    await sheetOf('wide-flat', 200, 20);
    const main = page(drawingOf(s).doc!, 0).views.find((v) => !('parent' in v)) as { orientation?: unknown };
    expect(main.orientation).toBeUndefined();
  }, 120_000);

  it('asked for portrait, a tall part is drawn upright on a portrait sheet', async () => {
    const sh = await sheetOf('tall-portrait', 30, 280, { orientation: 'portrait' });
    expect(sh.orientation).toBe('portrait');
    const main = page(drawingOf(s).doc!, 0).views.find((v) => !('parent' in v)) as { orientation?: unknown };
    expect(main.orientation).toBeUndefined();
  }, 120_000);
});
