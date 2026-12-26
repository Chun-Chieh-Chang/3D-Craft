/**
 * Isolated headless rebuild worker & hard single-feature timeout (ADR 0306).
 * Proves that a genuinely expensive single OCCT WASM feature (an 8-groove diamond knurl, which blocks OCCT synchronously for many seconds)
 * is terminated hard by the main thread's timer via `worker.terminate()`, rolls back atomically without corrupting main-thread state or leaking shapes,
 * and automatically recovers on a fresh worker for the next command batch.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';

const here = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const distWorker = join(here, 'dist', 'rebuildWorker.mjs');
const data = (r: CallToolResult) => JSON.parse((r.content[0] as { text: string }).text);

let root: string;
let session: CadSession;

beforeAll(async () => {
  if (!existsSync(distWorker)) {
    execFileSync(process.execPath, [resolve(here, '../../node_modules/vite/bin/vite.js'), 'build'], { cwd: here, stdio: 'ignore' });
  }
  root = await mkdtemp(join(tmpdir(), '3db-mcp-worker-'));
  session = await CadSession.create({ root, isolateRebuild: true });
}, 120_000);

afterAll(async () => {
  session?.dispose();
  if (root) await rm(root, { recursive: true, force: true });
});

describe('MCP isolated rebuild worker (ADR 0306)', () => {
  it('terminates a single blocking OCCT feature hard at timeout_ms, rolls back atomically, and recovers on a fresh worker', async () => {
    expect(session.isolated).toBe(true);
    expect(session.workerRestarts).toBe(0);

    // 1. Build a Ø20 × 20 mm cylinder in the isolated worker (warms the worker so boot cost is excluded from the timeout test).
    const rodBatch = [
      {
        type: 'insertFeature',
        index: 0,
        feature: {
          id: 'sk-rod',
          type: 'sketch',
          name: 'RodSketch',
          plane: { kind: 'datum', name: 'plane:top' },
          suppressed: false,
          entities: [
            { id: 'pc', type: 'point', x: 0, y: 0 },
            { id: 'c0', type: 'circle', center: 'pc', radius: 10 },
          ],
          constraints: [
            { id: 'co0', type: 'coincident', a: 'pc', b: '@origin' },
            { id: 'd0', type: 'diameter', circle: 'c0', value: '20' },
          ],
        },
      },
      {
        type: 'insertFeature',
        index: 1,
        feature: {
          id: 'ex-rod',
          type: 'extrude',
          name: 'Rod',
          sketch: 'sk-rod',
          op: 'boss',
          dir1: { type: 'blind', depth: '20' },
          suppressed: false,
        },
      },
    ];
    const built = await callTool(session, 'apply_commands', { commands: rodBatch, timeout_ms: 30_000 });
    expect(built.isError, JSON.stringify(built.content[0])).toBeFalsy();
    const builtData = data(built);
    expect(builtData.committed).toBe(true);
    const vRod = Math.PI * 10 * 10 * 20;
    expect(builtData.after.mass.volume).toBeCloseTo(vRod, 1);

    const cylFaces = data(await callTool(session, 'query_elements', { kind: 'face', type: 'cylinder' }));
    expect(cylFaces.length).toBeGreaterThanOrEqual(1);
    const cylRef = cylFaces[0].ref;
    const shapesBefore = session.liveShapes();

    // 2. Submit one genuinely expensive OCCT feature (8-groove diamond knurl on Ø20×20 takes many seconds synchronously inside OCCT).
    //    With timeout_ms: 250, the main thread's hard timer must terminate() the worker well before OCCT finishes.
    const knurlCmd = [
      {
        type: 'insertFeature',
        index: 2,
        feature: {
          id: 'kn-heavy',
          type: 'knurl',
          name: 'HeavyKnurl',
          axis: cylRef,
          diameter: '20',
          length: '20',
          count: '8',
          depth: '0.5',
          pattern: 'diamond',
          angle: '30',
          suppressed: false,
        },
      },
    ];
    const t0 = performance.now();
    const timedRes = await callTool(session, 'apply_commands', { commands: knurlCmd, timeout_ms: 250 });
    const elapsed = performance.now() - t0;

    expect(timedRes.isError).toBe(true);
    const timed = data(timedRes);
    expect(timed.committed).toBe(false);
    expect(timed.timedOut).toBe(true);
    expect(timed.error?.message).toMatch(/timed out/i);
    // Hard termination must interrupt the multi-second single OCCT call promptly (without terminate(), this blocks for >5–15 s).
    expect(elapsed).toBeLessThan(2000);
    expect(session.workerRestarts).toBe(1);

    // 3. Atomic rollback: main-thread document, geometry, and liveShapes are untouched, and part_summary responds immediately.
    const tSummary = performance.now();
    const afterTimeout = data(await callTool(session, 'part_summary', {}));
    expect(performance.now() - tSummary).toBeLessThan(500);
    expect(afterTimeout.features.map((f: { id: string }) => f.id)).toEqual(['sk-rod', 'ex-rod']);
    expect(afterTimeout.mass.volume).toBeCloseTo(vRod, 1);
    expect(session.liveShapes()).toBe(shapesBefore);

    // 4. Recovery: next valid apply_commands automatically spawns a fresh worker and commits cleanly.
    const holeBatch = [
      {
        type: 'insertFeature',
        index: 2,
        feature: {
          id: 'sk-hole',
          type: 'sketch',
          name: 'HoleSketch',
          plane: { kind: 'datum', name: 'plane:top' },
          suppressed: false,
          entities: [
            { id: 'ph', type: 'point', x: 0, y: 0 },
            { id: 'ch', type: 'circle', center: 'ph', radius: 4 },
          ],
          constraints: [
            { id: 'coh', type: 'coincident', a: 'ph', b: '@origin' },
            { id: 'dh', type: 'diameter', circle: 'ch', value: '8' },
          ],
        },
      },
      {
        type: 'insertFeature',
        index: 3,
        feature: {
          id: 'cut-hole',
          type: 'extrude',
          name: 'CenterHole',
          sketch: 'sk-hole',
          op: 'cut',
          dir1: { type: 'throughAll', reverse: true },
          suppressed: false,
        },
      },
    ];
    const recovered = await callTool(session, 'apply_commands', { commands: holeBatch, timeout_ms: 30_000 });
    expect(recovered.isError, JSON.stringify(recovered.content[0])).toBeFalsy();
    const recData = data(recovered);
    expect(recData.committed).toBe(true);
    const vExpected = vRod - Math.PI * 4 * 4 * 20;
    expect(recData.after.mass.volume).toBeCloseTo(vExpected, 1);
    expect(session.liveShapes()).toBe(shapesBefore);
  }, 60_000);

  it('rejects invalid timeout_ms before spawning or touching the worker', async () => {
    const restartsBefore = session.workerRestarts;
    for (const bad of [0, -100, 99, 300_001, Number.NaN, Number.POSITIVE_INFINITY, '1000']) {
      const res = await callTool(session, 'apply_commands', { commands: [{ type: 'addVariable', name: 'A', expr: '1' }], timeout_ms: bad });
      expect(res.isError).toBe(true);
      expect((res.content[0] as { text: string }).text).toMatch(/timeout_ms must be/);
    }
    expect(session.workerRestarts).toBe(restartsBefore);
  });
});
