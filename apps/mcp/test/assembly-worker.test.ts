/**
 * Isolated assembly worker and hard timeout verification (ADR 0308).
 *
 * Proves with real OCCT geometry (an 8-tooth diamond-knurled cylinder that blocks OCCT synchronously for several seconds):
 * 1. `assembly_apply_commands` / `assembly_inspect` runs inside `dist/assemblyWorker.mjs` (`assembly.isolated === true`).
 * 2. Exceeding `timeout_ms` triggers a real `setTimeout` → `worker.terminate()` hard kill within seconds (`workerRestarts === 1`),
 *    atomically preserves the committed assembly state, and immediately serves the next `assembly_inspect` on a fresh worker.
 * 3. Corrupted `timeout_ms` inputs (`0`, `-100`, `99`, `300001`, `NaN`, `Infinity`, string) are rejected before touching the worker.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { writePartFile } from '@3db/io';
import type { Feature } from '@3db/model';
import { build, circle, extrude, front, rectangle, sketch } from '../../../tests/phase1/builders';
import { assemblyOf, callAssemblyTool } from '../src/assemblyTools';
import { CadSession } from '../src/session';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distWorker = join(here, 'dist', 'assemblyWorker.mjs');

let dir: string;
let session: CadSession;

beforeAll(async () => {
  if (!existsSync(distWorker)) {
    execFileSync(process.execPath, [resolve(here, '../../node_modules/vite/bin/vite.js'), 'build'], { cwd: here, stdio: 'ignore' });
  }
  dir = mkdtempSync(join(tmpdir(), '3db-asm-worker-'));
  const plateDoc = build(
    sketch('s1', front, rectangle('r', 0, 0, 40, 30)),
    extrude('e1', 's1', 'boss', { type: 'blind', depth: '10' }),
  );
  // Real heavy single-feature OCCT workload (8-groove diamond knurl on Ø20×20 takes many seconds synchronously in OCCT)
  const heavyKnurl: Feature = {
    id: 'k1',
    type: 'knurl',
    name: 'HeavyKnurl',
    axis: { kind: 'face', name: 'e1:side:s1.c' },
    diameter: '20',
    length: '20',
    count: '8',
    depth: '0.5',
    pattern: 'diamond',
    angle: '30',
    suppressed: false,
  };
  const heavyDoc = build(
    sketch('s1', front, circle('c', 0, 0, 10)),
    extrude('e1', 's1', 'boss', { type: 'blind', depth: '20' }),
    heavyKnurl,
  );
  writeFileSync(join(dir, 'plate.3dbx'), await writePartFile(plateDoc));
  writeFileSync(join(dir, 'heavy.3dbx'), await writePartFile(heavyDoc));

  session = await CadSession.create({ root: dir, isolateRebuild: true });
}, 120_000);

afterAll(() => {
  session?.dispose();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

function parseText(res: Awaited<ReturnType<typeof callAssemblyTool>>) {
  const first = res.content[0];
  if (!first || first.type !== 'text') throw new Error('expected text content');
  return JSON.parse(first.text);
}

describe('MCP isolated assembly worker and hard timeout (ADR 0308)', () => {
  it('terminates a hung assembly evaluation on hard timeout, rolls back atomically, and recovers on a fresh worker', async () => {
    const assembly = assemblyOf(session);
    expect(assembly.isolated).toBe(true);
    expect(assembly.workerRestarts).toBe(0);

    // 1. Commit a clean 1-part assembly (40 x 30 x 10 = 12,000 mm³)
    const addPlate = await callAssemblyTool(session, 'assembly_apply_commands', {
      commands: [
        {
          type: 'insertComponent',
          file: { id: 'f1', path: 'plate.3dbx' },
          component: { id: 'plate1', file: 'f1', instance: 1, fixed: true, placement: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } },
        },
      ],
    });
    expect(addPlate.isError).toBeFalsy();
    const plateReport = parseText(addPlate);
    expect(plateReport.valid).toBe(true);
    expect(plateReport.committed).toBe(true);
    expect(assembly.workerRestarts).toBe(0);

    // 2. Attempt to insert the heavy 8-tooth diamond-knurled part with a tight 150 ms hard timeout
    const t0 = performance.now();
    const timed = await callAssemblyTool(session, 'assembly_apply_commands', {
      commands: [
        {
          type: 'insertComponent',
          file: { id: 'f2', path: 'heavy.3dbx' },
          component: { id: 'heavy1', file: 'f2', instance: 1, fixed: false, placement: { position: [60, 0, 0], rotation: [0, 0, 0, 1] } },
        },
      ],
      timeout_ms: 150,
    });
    const elapsed = performance.now() - t0;

    expect(timed.isError).toBe(true);
    const timedReport = parseText(timed);
    expect(timedReport.valid).toBe(false);
    expect(timedReport.timedOut).toBe(true);
    expect(timedReport.timeoutMs).toBe(150);
    expect(timedReport.committed).toBe(false);
    expect(elapsed).toBeLessThan(3000);
    expect(assembly.workerRestarts).toBe(1);

    // 3. Committed assembly state is untouched and next inspect immediately recovers on a fresh worker
    const after = await callAssemblyTool(session, 'assembly_inspect', {});
    expect(after.isError).toBeFalsy();
    const afterReport = parseText(after);
    expect(afterReport.valid).toBe(true);
    expect(afterReport.components).toHaveLength(1);
    expect(afterReport.components[0].id).toBe('plate1');
    expect(afterReport.totals.parts).toBe(1);
    expect(afterReport.totals.volume).toBeCloseTo(12_000, 2);
    expect(assembly.workerRestarts).toBe(1);
  }, 60_000);

  it('rejects corrupted timeout_ms values immediately without restarting the worker', async () => {
    const assembly = assemblyOf(session);
    const restartsBefore = assembly.workerRestarts;
    for (const bad of [0, -100, 99, 300_001, Number.NaN, Number.POSITIVE_INFINITY, '250']) {
      await expect(callAssemblyTool(session, 'assembly_inspect', { timeout_ms: bad })).rejects.toThrow();
      await expect(assembly.inspect({ timeoutMs: bad as number })).rejects.toThrow(/timeout_ms/);
    }
    expect(assembly.workerRestarts).toBe(restartsBefore);
  });
});
