/**
 * ADR 0259 slice 4a: a cup with several windows (`recognize-multi-window.kit.ts`). Recognition must give one revolve and the windows' cuts (a drafted
 * window up and down from its curve's plane, a loft one as one loft), and the rebuilt solid must be the same solid. Before slice 4a every case was
 * refused: the window path took one window only.
 */
import { beforeAll, expect, it } from 'vitest';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel } from '@3db/kernel';
import { RECOGNIZE_TOLERANCE } from '@3db/regen';
import { recognizeStep } from './recognize-rolling-ball.kit';
import { cupWithWindows, type MultiCup, type Window } from './recognize-multi-window.kit';

let kernel: Kernel;
let solver: PlaneGcsSolver;
beforeAll(async () => {
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
});

const CUP = { r: 18.5, wall: 1, height: 18 };
const drafted = (at: number, draft = 1.5): Window => ({ kind: 'drafted', at, top: [[-3.5, 4], [0, 12], [3.5, 4]], draft });
const loft = (at: number, tilt = 20): Window => ({ kind: 'loft', at, first: [[-3, 3], [-1, 9], [1.5, 10], [3, 3]], second: [[-2.5, 3], [0, 11], [2.5, 3]], chord: 3, near: 15, far: 21, tilt });

async function check(p: MultiCup) {
  const shape = cupWithWindows(kernel, p);
  try {
    const r = await recognizeStep(kernel, solver, shape);
    expect(r.report.volumeError).toBeLessThan(RECOGNIZE_TOLERANCE);
    expect(r.report.difference).toBeLessThan(RECOGNIZE_TOLERANCE);
    expect(r.doc.features.filter((f) => f.type === 'revolve')).toHaveLength(1);
    expect(r.doc.features.filter((f) => f.type === 'loft')).toHaveLength(p.windows.filter((w) => w.kind === 'loft').length);
    const cuts = r.doc.features.filter((f) => f.type === 'extrude' && f.op === 'cut').length;
    // a drafted window is one or two extrude cuts (up and down from its curve's plane)
    const n = p.windows.filter((w) => w.kind === 'drafted').length;
    expect(cuts).toBeGreaterThanOrEqual(n);
    expect(cuts).toBeLessThanOrEqual(2 * n);
  } finally {
    kernel.release(shape);
  }
}

it('two drafted windows opposite each other', async () => {
  await check({ ...CUP, windows: [drafted(0), drafted(180, -1)] });
}, 300_000);

it("windows at ±x and ±z (part-3's layout: no half-plane along a default direction is clear)", async () => {
  await check({ ...CUP, windows: [drafted(0), drafted(180), loft(90), loft(270, -15)] });
}, 300_000);

it('a drafted, a straight and a loft window', async () => {
  await check({ ...CUP, windows: [drafted(0), drafted(270, 0), loft(90)] });
}, 300_000);

// two cups the volume rule before ADR 1009 told apart from their own rebuilt solids by 1.7e-6 and 4.0e-6, the shapes being the same to 1e-12
it.each<{ name: string; cup: MultiCup }>([
  { name: 'three windows', cup: { r: 17.972, wall: 1.543, height: 19.132, windows: [
      {kind: 'drafted', at: 270, top: [[-2.438, 3.461], [-0.813, 10.744], [0.813, 7.093], [2.438, 3.461]], draft: 0},
      {kind: 'drafted', at: 0, top: [[-2.342, 2.778], [-1.171, 10.42], [0, 10.036], [1.171, 6.981], [2.342, 2.778]], draft: 0.318},
      {kind: 'loft', at: 180, first: [[-2.659, 4.117], [-1.329, 11.427], [0, 9.852], [1.33, 8.706], [2.659, 4.117]], second: [[-2.209, 4.117], [-1.104, 8.761], [0, 7.424], [1.105, 6.339], [2.209, 4.117]], chord: 4.117, near: 14.613, far: 21.861, tilt: -12.541},
    ] } },
  { name: 'four windows', cup: { r: 21.481, wall: 0.834, height: 18.81, windows: [
      {kind: 'loft', at: 0, first: [[-2.279, 3.039], [0, 9.243], [2.279, 3.039]], second: [[-2.103, 3.039], [-1.051, 6.934], [0, 8.369], [1.052, 6.69], [2.103, 3.039]], chord: 3.039, near: 18.584, far: 24.47, tilt: -20.927},
      {kind: 'drafted', at: 270, top: [[-3.837, 3.001], [-1.279, 8.997], [1.279, 8.697], [3.837, 3.001]], draft: 0},
      {kind: 'loft', at: 90, first: [[-2.359, 2.767], [-1.179, 6.437], [0, 7.978], [1.18, 7.999], [2.359, 2.767]], second: [[-2.972, 2.767], [0, 9.814], [2.972, 2.767]], chord: 2.767, near: 18.832, far: 25.321, tilt: 17.821},
      {kind: 'loft', at: 180, first: [[-2.18, 3.482], [0, 10.022], [2.18, 3.482]], second: [[-2.552, 3.482], [-1.276, 11.418], [0, 8.303], [1.276, 9.924], [2.552, 3.482]], chord: 3.482, near: 17.702, far: 23.569, tilt: 8.52},
    ] } },
])('the volume of the same solid is the same to well within the tolerance ($name)', async ({ cup }) => {
  const shape = cupWithWindows(kernel, cup);
  try {
    const { report } = await recognizeStep(kernel, solver, shape);
    expect(report.difference).toBeLessThan(1e-9);
    expect(report.volumeError).toBeLessThan(RECOGNIZE_TOLERANCE / 5);
  } finally {
    kernel.release(shape);
  }
}, 300_000);
