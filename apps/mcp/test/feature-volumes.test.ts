/**
 * apply_commands reports the volume each new or changed feature adds or removes at its own place in the tree, and marks the ones that change nothing.
 * Origin: in the R1-9035 rehearsal (2026-12-12) a cut set the wrong way reported ok while the needle's point stayed flat; status, total volume and box
 * all looked right. The figures here are worked out by hand: 60·40·10 for the plate, π·5²·10 for the hole.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { PLATE_WITH_HOLE } from '../src/examples';

let s: CadSession;
let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), '3db-fv-'));
  s = await CadSession.create({ root });
});
afterAll(() => {
  s.dispose();
  rmSync(root, { recursive: true, force: true });
});

const data = (r: CallToolResult) => {
  const text = (r.content[0] as { text: string }).text;
  expect(r.isError, text).toBeFalsy();
  return JSON.parse(text);
};
type Fv = { id: string; volumeChange: number; noEffect?: true };
const byId = (report: { featureVolumes?: Fv[] }) => new Map((report.featureVolumes ?? []).map((f) => [f.id, f]));
const HOLE = Math.PI * 25 * 10;

describe('the volume each feature of a batch changes', () => {
  it('gives the plate and the hole their own volumes, and measures no sketch', async () => {
    data(await callTool(s, 'part_new', {}));
    const r = data(await callTool(s, 'apply_commands', { commands: PLATE_WITH_HOLE }));
    const v = byId(r);
    expect([...v.keys()].sort()).toEqual(['c1', 'e1']);
    expect(v.get('e1')).toMatchObject({ name: 'Plate', type: 'extrude', volumeChange: expect.closeTo(24000, 6) });
    expect(v.get('c1')).toMatchObject({ volumeChange: expect.closeTo(-HOLE, 6) });
    for (const f of v.values()) expect(f).not.toHaveProperty('noEffect');
  });

  it('marks a boss that rebuilds and adds nothing: it lies inside the plate', async () => {
    const sketch = { id: 's3', type: 'sketch', name: 'Inner boss sketch', suppressed: false, plane: { kind: 'datum', name: 'plane:top' },
      entities: [{ id: 'bc', type: 'point', x: 20, y: 0 }, { id: 'bo', type: 'circle', center: 'bc', radius: 4 }],
      constraints: [{ id: 'br', type: 'radius', circle: 'bo', value: '4' }, { id: 'bx', type: 'distanceX', a: 'bc', b: '@origin', value: '20' }, { id: 'by', type: 'horizontal', a: 'bc', b: '@origin' }] };
    const boss = { id: 'e3', type: 'extrude', name: 'Inner boss', suppressed: false, sketch: 's3', op: 'boss', dir1: { type: 'blind', depth: '5' } };
    const r = data(await callTool(s, 'apply_commands', { commands: [{ type: 'insertFeature', index: 4, feature: sketch }, { type: 'insertFeature', index: 5, feature: boss }], dry_run: true }));
    expect(r.error, JSON.stringify(r.error)).toBeUndefined();
    expect(r.after.features.find((f: { id: string }) => f.id === 'e3').status).toBe('ok');
    expect(byId(r).get('e3')).toMatchObject({ volumeChange: expect.closeTo(0, 6), noEffect: true });
  });

  it('shows a cut that removes half of what it should: one direction set away from the plate', async () => {
    // the hole cut from the plate's mid-plane both ways removes all of it; with the second way reversed it cuts only the upper half
    const mid = [{ type: 'setExtrudeDirections', featureId: 'c1', first: { type: 'blind', depth: '5' }, second: { type: 'blind', depth: '5' } }];
    const r = data(await callTool(s, 'apply_commands', { commands: mid, dry_run: true }));
    // the sketch is on the plate's bottom (plane:top): upward 5 mm takes half the hole, downward takes nothing
    expect(r.after.features.find((f: { id: string }) => f.id === 'c1').status).toBe('ok');
    const v = byId(r).get('c1')!;
    expect(v.volumeChange).toBeCloseTo(-HOLE / 2, 6);
    expect(v).not.toHaveProperty('noEffect');
  });

  it('measures only what the batch adds or changes', async () => {
    const r = data(await callTool(s, 'apply_commands', { commands: [{ type: 'renameFeature', featureId: 's1', name: 'Plate outline' }], dry_run: true }));
    expect(r.featureVolumes).toBeUndefined();
    expect(r.featureMs).toHaveLength(1);
    expect(r.featureMs[0]).toMatchObject({ id: 's1', name: 'Plate outline', type: 'sketch' });
    expect(Number.isFinite(r.featureMs[0].ms) && r.featureMs[0].ms >= 0).toBe(true);
  });

  it('reports per-feature rebuild timing in featureMs and after.features[].ms', async () => {
    data(await callTool(s, 'part_new', {}));
    const r = data(await callTool(s, 'apply_commands', { commands: PLATE_WITH_HOLE }));
    expect(r.after.rebuildMs).toBeGreaterThanOrEqual(0);
    expect(r.featureMs.map((f: { id: string }) => f.id)).toEqual(['s1', 'e1', 's2', 'c1']);
    for (const row of r.featureMs as { id: string; ms: number }[]) {
      expect(Number.isFinite(row.ms) && row.ms >= 0).toBe(true);
      const summaryRow = r.after.features.find((f: { id: string }) => f.id === row.id);
      expect(summaryRow.ms).toBe(row.ms);
    }
    // at least one geometry feature takes measurable non-zero time
    expect((r.featureMs as { ms: number }[]).some((f) => f.ms > 0)).toBe(true);
    // a batch that changes no feature directly omits featureMs, while after.features still carries ms
    const varOnly = data(await callTool(s, 'apply_commands', { commands: [{ type: 'addVariable', name: 'T', expr: '10' }], dry_run: true }));
    expect(varOnly.featureMs).toBeUndefined();
    expect(varOnly.after.features.every((f: { ms: number }) => Number.isFinite(f.ms) && f.ms >= 0)).toBe(true);
  });
});
