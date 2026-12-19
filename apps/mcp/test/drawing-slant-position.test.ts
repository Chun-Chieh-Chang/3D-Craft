/**
 * A slanted face is determined by its tilt and by where it is. Automatic dimensioning wrote only the tilt (an angle) and the self-check counted the slant as
 * determined, so the drawings of two golden parts were called complete with a size missing that nobody could read off the sheet (2026-12-15, found while
 * building the agent benchmark): the V groove of v-block.3dbx (2×45°, R2, but not where the groove is) and the 1 mm chamfer round the top of
 * locating-plate.3dbx (2×45°, no length).
 *
 * The truths are the designer's, read from the parts' own features (tests/golden): the chamfer is `chamfer1`, distance 1; the V's top corners are the
 * sketch points (±15, 40), the groove 30 wide at the top (`d3 = 30`).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { page, type Dimension, type DrawingDoc } from '@3db/model';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { drawingOf } from '../src/drawingTools';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-slant-position-'));
beforeAll(async () => {
  for (const f of ['v-block.3dbx', 'locating-plate.3dbx']) copyFileSync(resolve('tests/golden', f), join(root, f));
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const text = (r: Awaited<ReturnType<typeof callTool>>) => {
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 2000)).toBeFalsy();
  return JSON.parse((r.content.find((c) => c.type === 'text') as { text: string }).text);
};
type Coverage = { complete: boolean; slants: { total: number; determined: number; missing: string[] }; ways: { way: string; missing: unknown[] }[] };

/** The drawing the tools make of a golden part (create, then complete): its document and its self-check. */
async function drawn(file: string): Promise<{ doc: DrawingDoc; coverage: Coverage }> {
  text(await callTool(s, 'part_open', { path: file }));
  text(await callTool(s, 'drawing_create', { picture: false }));
  text(await callTool(s, 'drawing_complete', { picture: false }));
  const report = text(await callTool(s, 'drawing_inspect', {})).report;
  return { doc: drawingOf(s).doc!, coverage: report.checks.coverage };
}
const value = (doc: DrawingDoc, d: Dimension): number => {
  const out = drawingOf(s).build(doc).outcomes.get(d.id);
  if (!out || 'error' in out) throw new Error(`no value for ${d.id}: ${JSON.stringify(out)}`);
  return out.value;
};
/** The coverage of the same drawing with some of its dimensions taken away. */
async function without(doc: DrawingDoc, drop: (d: Dimension) => boolean): Promise<Coverage> {
  const p = page(doc);
  const kept = { ...doc, pages: doc.pages.map((x) => (x === p ? { ...x, dimensions: x.dimensions.filter((d) => !drop(d)) } : x)) };
  return drawingOf(s).checks(kept).coverage as unknown as Coverage;
}

describe('v-block.3dbx: the V groove', () => {
  it('has where the groove opens on the sheet (a top corner at 15 from the middle, 30 apart), and is complete with it', async () => {
    const { doc, coverage } = await drawn('v-block.3dbx');
    expect(coverage.complete, JSON.stringify(coverage)).toBe(true);
    const toCorners = page(doc).dimensions.filter((d) => d.kind === 'linear' && (d.a.kind === 'vertex' || d.b.kind === 'vertex'));
    expect(toCorners.length, JSON.stringify(page(doc).dimensions)).toBeGreaterThan(0);
    // measured from the side faces (x = ±30) a top corner is 15 or 45 away; from each other they are 30 apart
    for (const d of toCorners) expect([15, 30, 45].some((v) => Math.abs(value(doc, d) - v) < 1e-6), `${JSON.stringify(d)} = ${value(doc, d)}`).toBe(true);
  });

  it('writes the two equal 45° sides once (「2×45°」), not again on the second side', async () => {
    const { doc } = await drawn('v-block.3dbx');
    const angles = page(doc).dimensions.filter((d) => d.kind === 'angle');
    expect(angles.length, JSON.stringify(angles)).toBe(1);
    expect(angles[0]!.kind === 'angle' && angles[0]!.count).toBe(2);
  });

  it('is not complete without them: the slants are missing their place', async () => {
    const { doc } = await drawn('v-block.3dbx');
    const c = await without(doc, (d) => d.kind === 'linear' && (d.a.kind === 'vertex' || d.b.kind === 'vertex'));
    expect(c.complete).toBe(false);
    expect(c.slants.missing.length, JSON.stringify(c.slants)).toBeGreaterThan(0);
  });
});

describe('locating-plate.3dbx: the chamfer round the top', () => {
  it('is written as a chamfer of its designed size (C1), not as a bare 45°', async () => {
    const { doc, coverage } = await drawn('locating-plate.3dbx');
    expect(coverage.complete, JSON.stringify(coverage)).toBe(true);
    const chamfers = page(doc).dimensions.filter((d) => d.kind === 'chamfer');
    expect(chamfers.length, JSON.stringify(page(doc).dimensions)).toBeGreaterThan(0);
    for (const d of chamfers) expect(Math.abs(value(doc, d) - 1), JSON.stringify(d)).toBeLessThan(1e-6);
    // no plain angle is left on a chamfer
    expect(page(doc).dimensions.filter((d) => d.kind === 'angle'), JSON.stringify(page(doc).dimensions)).toEqual([]);
  });

  it('is not complete without the chamfer size', async () => {
    const { doc } = await drawn('locating-plate.3dbx');
    const c = await without(doc, (d) => d.kind === 'chamfer');
    expect(c.complete).toBe(false);
    expect(c.slants.missing.length).toBeGreaterThan(0);
  });
});
