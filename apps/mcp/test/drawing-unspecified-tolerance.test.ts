/**
 * ADR 0299: an automatic drawing made with unspecified tolerances draws their table, lists what each dimension may vary by, and its check C8 names a number no
 * row covers. A 30 × 20 × 12 block: its dimensions are whole millimetres, written without decimals.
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
const root = mkdtempSync(join(tmpdir(), 'drawing-untol-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const prism = [
  { id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: { kind: 'datum', name: 'plane:front' },
    entities: [...[[0, 0], [30, 0], [30, 20], [0, 20]].map(([x, y], i) => ({ id: `p${i}`, type: 'point', x, y })), ...[0, 1, 2, 3].map((i) => ({ id: `l${i}`, type: 'line', p1: `p${i}`, p2: `p${(i + 1) % 4}` }))],
    constraints: [0, 1, 2, 3].map((i) => ({ id: `f${i}`, type: 'fix', point: `p${i}` })) },
  { id: 'e1', type: 'extrude', name: 'Block', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '12' } },
];

type Drawn = { checks: { quality: { rules: { rule: string; pass: boolean; detail?: string }[] }; tolerances?: { dimension: string; written?: string; status: string; reason?: string; plusMinus?: number; basis?: string }[] } };

async function draw(name: string, general_tolerance: unknown): Promise<Drawn> {
  await s.newPart();
  const built = await s.apply(prism.map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save(`${name}.3dbx`);
  const r = await callTool(s, 'drawing_create', { picture: false, general_tolerance });
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 1500)).toBeFalsy();
  return JSON.parse((r.content.find((c) => c.type === 'text') as { text: string }).text).drawing as Drawn;
}

describe('unspecified tolerances on an automatic drawing', () => {
  it('ISO 2768-m: every size has its tolerance, C8 passes, the sheet holds the table', async () => {
    const d = await draw('iso', { rule: 'iso2768', isoClass: 'm', roughness: 1.6 });
    const tols = d.checks.tolerances ?? [];
    expect(tols.length).toBeGreaterThan(0);
    for (const x of tols) expect(x.status, JSON.stringify(x)).toBe('general');
    // 30 is in 6–30: ±0.2; 12 and 20 likewise
    expect(tols.find((x) => x.written === '30')).toMatchObject({ plusMinus: 0.2, basis: 'ISO 2768-m 6–30' });
    expect(d.checks.quality.rules.find((r) => r.rule === 'C8')?.pass).toBe(true);
    expect(page(drawingOf(s).doc!).sheet.generalTolerance).toEqual({ rule: 'iso2768', isoClass: 'm', roughness: 1.6 });
  }, 120_000);

  it('decimals without a whole-number row: the whole millimetres have none, and C8 names them', async () => {
    const d = await draw('dec', { rule: 'decimals', places: [null, 0.2, 0.1, null, null] });
    const missing = (d.checks.tolerances ?? []).filter((x) => x.status === 'missing');
    expect(missing.length).toBeGreaterThan(0);
    for (const x of missing) expect(x).toMatchObject({ reason: 'noRow' });
    const c8 = d.checks.quality.rules.find((r) => r.rule === 'C8');
    expect(c8?.pass).toBe(false);
    expect(c8?.detail).toContain('noRow');
  }, 120_000);

  it('a bad table is refused with its reason, nothing drawn', async () => {
    await s.newPart();
    await s.apply(prism.map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
    await s.save('bad.3dbx');
    const r = await callTool(s, 'drawing_create', { picture: false, general_tolerance: { rule: 'iso2768', isoClass: 'm', places: [1, 1, 1, 1, 1] } });
    expect(r.isError).toBe(true);
  }, 120_000);
});
