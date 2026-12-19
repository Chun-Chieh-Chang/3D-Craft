/**
 * render_view close-ups (center + width): the picture shows a square `width` mm across round a model point, as a drawing's detail view does. Measured on
 * the worked example (a 60 × 40 × 10 plate with a Ø10 hole through its middle), seen from the top, by counting the pixels of one row: the figures come
 * from the window, not from the picture. Origin: in the R1-9035 rehearsal (2026-12-12) the needle's point was a few pixels of the whole picture.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { decodePng } from '../src/outlineReference';
import { PLATE_WITH_HOLE } from '../src/examples';

let s: CadSession;
let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), '3db-zoom-'));
  s = await CadSession.create({ root });
  await callTool(s, 'part_new', {});
  const r = await callTool(s, 'apply_commands', { commands: PLATE_WITH_HOLE });
  expect(r.isError).toBeFalsy();
});
afterAll(() => {
  s.dispose();
  rmSync(root, { recursive: true, force: true });
});

const SIZE = 400;
const MARGIN = 16; // render.ts: the picture's margin in pixels
const INNER = SIZE - 2 * MARGIN;

async function picture(args: object) {
  const r: CallToolResult = await callTool(s, 'render_view', { view: 'top', size: SIZE, ...args });
  expect(r.isError, JSON.stringify(r.content)).toBeFalsy();
  const image = decodePng(Buffer.from((r.content[0] as { data: string }).data, 'base64'));
  const meta = JSON.parse((r.content[1] as { text: string }).text) as { lookingAlong: number[]; up: number[] };
  // a close-up is square; the whole picture has the proportions of the part
  if ('width' in args) expect([image.width, image.height]).toEqual([SIZE, SIZE]);
  return { image, meta };
}

/** Which pixels of the middle row, inside the margins, are the white ground (seen through the hole or past the plate). */
function whiteRow(image: { width: number; height: number; rgba: Uint8ClampedArray }): boolean[] {
  const row: boolean[] = [];
  const y = Math.floor(image.height / 2);
  for (let x = MARGIN; x < image.width - MARGIN; x++) {
    const i = (y * image.width + x) * 4;
    row.push(image.rgba[i]! >= 250 && image.rgba[i + 1]! >= 250 && image.rgba[i + 2]! >= 250);
  }
  return row;
}
const count = (row: boolean[]) => row.filter(Boolean).length;

describe('render_view close-up', () => {
  it('magnifies: the Ø10 hole fills half of a 20 mm window, a sixth of the whole plate', async () => {
    const all = (await picture({})).image;
    const whole = count(whiteRow(all));
    // the whole picture is the plate's 60 mm across, inside its margins: the hole is 10/60 of it (the row is past the plate on neither side)
    expect(Math.abs(whole - (all.width - 2 * MARGIN) / 6)).toBeLessThanOrEqual(6);
    const close = count(whiteRow((await picture({ center: [0, 5, 0], width: 20 })).image));
    expect(Math.abs(close - INNER / 2)).toBeLessThanOrEqual(6);
    expect(close / whole).toBeGreaterThan(2.5);
  });

  it('is centred on the point given: a window over the plate edge is white past the edge, on the side the edge is', async () => {
    const { image, meta } = await picture({ center: [25, 5, 0], width: 20 });
    const d = meta.lookingAlong, u = meta.up;
    const rightX = d[1]! * u[2]! - d[2]! * u[1]!; // x of the view's right (dir × up)
    expect(Math.abs(rightX)).toBeCloseTo(1, 9);
    const row = whiteRow(image);
    // x from 15 to 35 mm: plate to x = 30, then 5 mm (a quarter) of ground
    expect(Math.abs(count(row) - INNER / 4)).toBeLessThanOrEqual(4);
    const ground = rightX > 0 ? row.slice(Math.round((INNER * 3) / 4) + 3) : row.slice(0, Math.round(INNER / 4) - 3);
    const plate = rightX > 0 ? row.slice(0, Math.round((INNER * 3) / 4) - 3) : row.slice(Math.round(INNER / 4) + 3);
    expect(ground.every(Boolean)).toBe(true);
    expect(plate.some(Boolean)).toBe(false);
  });

  it('draws a window far smaller than the part: 1 mm across the rim of the hole, half hole and half plate', async () => {
    // the whole plate at this scale (368 px a mm) is past the shading's pixel limit: only the faces cut to the window are shaded
    const { image, meta } = await picture({ center: [5, 5, 0], width: 1 });
    const d = meta.lookingAlong, u = meta.up;
    const rightX = d[1]! * u[2]! - d[2]! * u[1]!;
    const row = whiteRow(image);
    expect(Math.abs(count(row) - INNER / 2)).toBeLessThanOrEqual(6);
    // the hole (x < 5) is on the left when the view's right is +x
    const hole = rightX > 0 ? row.slice(0, INNER / 2 - 6) : row.slice(INNER / 2 + 6);
    const plate = rightX > 0 ? row.slice(INNER / 2 + 6) : row.slice(0, INNER / 2 - 6);
    expect(hole.every(Boolean)).toBe(true);
    expect(plate.some(Boolean)).toBe(false);
  });

  it('shows the white ground for a window that misses the part', async () => {
    const { image } = await picture({ center: [200, 0, 200], width: 5 });
    expect(count(whiteRow(image))).toBe(INNER);
  });

  it('refuses half a close-up and sizes that are not sizes', async () => {
    const refused = async (args: object, pattern: RegExp) => {
      const r = await callTool(s, 'render_view', { view: 'top', ...args });
      expect(r.isError).toBe(true);
      expect((r.content[0] as { text: string }).text).toMatch(pattern);
    };
    await refused({ center: [0, 0, 0] }, /width must be a positive number/);
    await refused({ width: 10 }, /center must be three finite numbers/);
    await refused({ center: [0, 0], width: 10 }, /center must be three finite numbers/);
    await refused({ center: [0, 0, 0], width: 0 }, /width must be a positive number/);
    await refused({ center: [0, 0, 0], width: -5 }, /width must be a positive number/);
    await refused({ center: [0, 0, 0], width: Number.POSITIVE_INFINITY }, /width must be a positive number/);
    await refused({ center: [0, Number.NaN, 0], width: 10 }, /center must be three finite numbers/);
  });
});
