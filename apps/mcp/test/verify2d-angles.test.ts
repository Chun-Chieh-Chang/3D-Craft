/**
 * part_verify_against_2d: the included angle a drawing writes between two flanks, and where each measured value comes from. Origin: in the R1-9035
 * rehearsal (2026-12-12) the 35° needle point was checked as `angle`, which is one line against the view's axes: each flank is 17.5°, so the check could
 * never pass, and it reported 45° — a different face in the same view (the hook's lead-in) — before and after the point was fixed, naming no face.
 *
 * Every part here is built from a profile whose angles are set by hand: a rod with a cone of 35° (17.5° a side) and a block with a 45° chamfer; a wedge
 * of two flat flanks at 35°; a plate with a 60° V-groove 5 mm deep. Each is checked by its volume against the formula first, so the part is the one meant.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import type { Verify2dReport } from '../src/verify2d';

let s: CadSession;
let root: string;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), '3db-v2a-'));
  s = await CadSession.create({ root });
});
afterAll(() => {
  s.dispose();
  rmSync(root, { recursive: true, force: true });
});

const RAD = Math.PI / 180;
const json = (r: CallToolResult) => JSON.parse((r.content[0] as { text: string }).text);

type P = [string, number, number];
/** A sketch on the front plane: a closed polygon driven by real engineering coordinates (distanceX/distanceY/coincident) and an optional construction axis (`ax`). */
function polygon(id: string, name: string, pts: P[], axis?: [P, P]) {
  const all = axis ? [...axis, ...pts] : pts;
  const entities: object[] = all.map(([pid, x, y]) => ({ id: id + pid, type: 'point', x, y }));
  if (axis) entities.push({ id: id + 'ax', type: 'line', p1: id + axis[0][0], p2: id + axis[1][0], construction: true });
  pts.forEach(([pid], i) => entities.push({ id: `${id}l${i}`, type: 'line', p1: id + pid, p2: id + pts[(i + 1) % pts.length]![0] }));
  const constraints: object[] = [];
  for (const [pid, x, y] of all) {
    const ref = id + pid;
    if (x === 0 && y === 0) {
      constraints.push({ id: `${id}o${pid}`, type: 'coincident', a: ref, b: '@origin' });
    } else {
      if (x === 0) constraints.push({ id: `${id}vx${pid}`, type: 'vertical', a: ref, b: '@origin' });
      else constraints.push({ id: `${id}dx${pid}`, type: 'distanceX', a: x > 0 ? '@origin' : ref, b: x > 0 ? ref : '@origin', value: String(Math.abs(x)) });
      if (y === 0) constraints.push({ id: `${id}hy${pid}`, type: 'horizontal', a: ref, b: '@origin' });
      else constraints.push({ id: `${id}dy${pid}`, type: 'distanceY', a: y > 0 ? '@origin' : ref, b: y > 0 ? ref : '@origin', value: String(Math.abs(y)) });
    }
  }
  return { id, type: 'sketch', name, suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities, constraints };
}
const insert = (index: number, feature: object) => ({ type: 'insertFeature', index, feature: { suppressed: false, ...feature } });

async function build(commands: object[], volume?: number) {
  expect(json(await callTool(s, 'part_new', {})).features).toBeDefined;
  const r = json(await callTool(s, 'apply_commands', { commands }));
  expect(r.committed, JSON.stringify(r.error ?? r.broken)).toBe(true);
  if (volume !== undefined) expect(r.after.mass.volume).toBeCloseTo(volume, 3);
  return r;
}
async function verify(checks: object[]): Promise<Verify2dReport> {
  const r = await callTool(s, 'part_verify_against_2d', { checks });
  expect(r.isError, (r.content[0] as { text: string }).text).toBeFalsy();
  return json(r);
}
const near = (at: number[] | undefined, x: number, y: number, eps = 1e-3) => {
  expect(at).toBeDefined();
  expect(Math.abs(at![0]! - x), `x of ${at}`).toBeLessThan(eps);
  expect(Math.abs(at![1]! - y), `y of ${at}`).toBeLessThan(eps);
};

describe('an included angle, and the place of every measured value', () => {
  // the rod: Ø4 from y = 1 down to y = −10, then a 35° cone to its point; the block above it, 20 × 6 × 4, its upper right corner chamfered 3 × 3 (45°)
  const tipY = -10 - 2 / Math.tan(17.5 * RAD);
  const rodVolume = Math.PI * 4 * 11 + (Math.PI * 4 * (-10 - tipY)) / 3;
  const rodInBlock = Math.PI * 4 * 1 / 2; // the rod's top millimetre, its half on the block's side of the front plane (the block is z 0…4)
  const blockVolume = (20 * 6 - 4.5) * 4;

  it('measures a cone point as an included angle, at its apex; as an angle it finds only a flank or the chamfer, and says which', async () => {
    await build([
      insert(0, polygon('r', 'Rod profile', [['p0', 0, 1], ['p1', 2, 1], ['p2', 2, -10], ['p3', 0, tipY]], [['a0', 0, 5], ['a1', 0, 8]])),
      insert(1, { id: 'rod', type: 'revolve', name: 'Rod', sketch: 'r', axis: 'rax', op: 'boss', dir1: { type: 'blind', angle: '360' } }),
      insert(2, polygon('b', 'Block profile', [['q0', -10, 0], ['q1', 10, 0], ['q2', 10, 3], ['q3', 7, 6], ['q4', -10, 6]])),
      insert(3, { id: 'blk', type: 'extrude', name: 'Block', sketch: 'b', op: 'boss', dir1: { type: 'blind', depth: '4' } }),
    ], rodVolume + blockVolume - rodInBlock);
    const [included, flank, chamfer, wrong] = (await verify([
      { label: 'point 35°', view: 'front', kind: 'includedAngle', nominal: 35 },
      { label: 'flank 17.5°', view: 'front', kind: 'angle', nominal: 17.5 },
      { label: 'chamfer 45°', view: 'front', kind: 'angle', nominal: 45 },
      { label: 'point 35° as an angle', view: 'front', kind: 'angle', nominal: 35 },
    ])).results;
    expect(included).toMatchObject({ pass: true, measured: 35, matchedCount: 1 });
    expect(included!.measuredOn!.features).toHaveLength(1);
    // the place of an included angle is its vertex: the cone's apex, the needle's point
    near(included!.measuredOn!.at, 0, tipY);
    expect(flank).toMatchObject({ pass: true, measured: 17.5 });
    expect(flank!.measuredOn!.features).toEqual(included!.measuredOn!.features);
    // the chamfer is the line from (±10, 3) to (±7, 6): its middle is 8.5 mm off the rod's axis, 4.5 up
    expect(chamfer).toMatchObject({ pass: true, measured: 45 });
    near([Math.abs(chamfer!.measuredOn!.at![0]), chamfer!.measuredOn!.at![1]], 8.5, 4.5);
    // what the rehearsal saw: 35 as `angle` is the chamfer's 45, and the report now says it is the chamfer
    expect(wrong).toMatchObject({ pass: false, measured: 45 });
    expect(wrong!.measuredOn).toEqual(chamfer!.measuredOn);
  });

  it('looks only near the point given: the chamfer is not found at the tip, the point is not found at the chamfer', async () => {
    const [atTip, atChamfer, pointAtChamfer] = (await verify([
      { label: '45° at the tip', view: 'front', kind: 'angle', nominal: 45, near: [0, tipY], within: 5 },
      { label: '45° at the chamfer', view: 'front', kind: 'angle', nominal: 45, near: [0, 4.5], within: 9 },
      { label: '35° at the chamfer', view: 'front', kind: 'includedAngle', nominal: 35, near: [0, 4.5], within: 9 },
    ])).results;
    // only the cone is there: 17.5° and its complement 72.5° are equally far from 45°, so either may be the nearest; the face is the cone's either way
    expect(atTip!.pass).toBe(false);
    expect([17.5, 72.5]).toContain(atTip!.measured);
    near([Math.abs(atTip!.measuredOn!.at![0]), atTip!.measuredOn!.at![1]], 1, (-10 + tipY) / 2);
    expect(atTip!.reason).toMatch(/within 5 mm of \(0, -?\d/);
    expect(atChamfer).toMatchObject({ pass: true, measured: 45 });
    expect(pointAtChamfer).toMatchObject({ pass: false, measured: null });
    expect(pointAtChamfer!.reason).toMatch(/no pair of flanks or cone found in front view within 9 mm/);
  });

  it('measures two flat flanks as the angle through the material of a point, at the point where they meet', async () => {
    // a wedge: 4 wide, flat from y = 0 to −10, then two flanks at 17.5° to the axis meeting at the point, 4 deep
    const h = 2 / Math.tan(17.5 * RAD);
    await build([
      insert(0, polygon('w', 'Wedge profile', [['p0', -2, 0], ['p1', 2, 0], ['p2', 2, -10], ['p3', 0, -10 - h], ['p4', -2, -10]])),
      insert(1, { id: 'wdg', type: 'extrude', name: 'Wedge', sketch: 'w', op: 'boss', dir1: { type: 'blind', depth: '4' } }),
    ], (40 + 2 * h) * 4);
    const [point, outside] = (await verify([
      { label: 'point 35°', view: 'front', kind: 'includedAngle', nominal: 35 },
      { label: 'the outside, 145°', view: 'front', kind: 'includedAngle', nominal: 145 },
    ])).results;
    expect(point).toMatchObject({ pass: true, measured: 35, matchedCount: 1 });
    expect(point!.measuredOn!.features).toHaveLength(2);
    near(point!.measuredOn!.at, 0, -10 - h);
    expect(outside).toMatchObject({ pass: false, measured: 35 });
  });

  it('measures a V-groove as the angle through the air, at the bottom of the V', async () => {
    // a 20 × 8 plate, 4 deep, with a 60° V-groove 5 mm deep in its top face: the flanks are 30° from the vertical, the bottom at (0, 3)
    const half = 5 * Math.tan(30 * RAD);
    await build([
      insert(0, polygon('g', 'Grooved plate profile', [['p0', -10, 0], ['p1', 10, 0], ['p2', 10, 8], ['p3', half, 8], ['p4', 0, 3], ['p5', -half, 8], ['p6', -10, 8]])),
      insert(1, { id: 'plt', type: 'extrude', name: 'Grooved plate', sketch: 'g', op: 'boss', dir1: { type: 'blind', depth: '4' } }),
    ], (160 - half * 5) * 4);
    const [groove, material] = (await verify([
      { label: 'groove 60°', view: 'front', kind: 'includedAngle', nominal: 60 },
      { label: 'through the material, 120°', view: 'front', kind: 'includedAngle', nominal: 120 },
    ])).results;
    expect(groove).toMatchObject({ pass: true, measured: 60, matchedCount: 1 });
    near(groove!.measuredOn!.at, 0, 3);
    expect(material).toMatchObject({ pass: false, measured: 60 });
  });

  it('measures a cone cut by a later feature, with no whole circle left: the R1-9035 needle point', async () => {
    // the rod and its 35° point, then everything at x > −0.5 below y = −9 cut away, both ways through: the cone keeps less than half its round
    const r = await build([
      insert(0, polygon('r', 'Rod profile', [['p0', 0, 1], ['p1', 2, 1], ['p2', 2, -10], ['p3', 0, tipY]], [['a0', 0, 5], ['a1', 0, 8]])),
      insert(1, { id: 'rod', type: 'revolve', name: 'Rod', sketch: 'r', axis: 'rax', op: 'boss', dir1: { type: 'blind', angle: '360' } }),
      insert(2, polygon('c', 'Cut profile', [['q0', -0.5, -9], ['q1', 5, -9], ['q2', 5, -25], ['q3', -0.5, -25]])),
      insert(3, { id: 'cut', type: 'extrude', name: 'Side cut', sketch: 'c', op: 'cut', dir1: { type: 'throughAll' }, dir2: { type: 'throughAll' } }),
    ]);
    expect(r.after.mass.volume).toBeLessThan(rodVolume - 10);
    const [point] = (await verify([{ label: 'point 35°', view: 'front', kind: 'includedAngle', nominal: 35, near: [0, tipY], within: 1 }])).results;
    expect(point).toMatchObject({ pass: true, measured: 35 });
    near(point!.measuredOn!.at, 0, tipY);
  });

  it('refuses a place for a check that has none, and half a place', async () => {
    const refused = async (check: object, pattern: RegExp) => {
      const r = await callTool(s, 'part_verify_against_2d', { checks: [{ label: 'x', view: 'front', ...check }] });
      expect(r.isError).toBe(true);
      expect((r.content[0] as { text: string }).text).toMatch(pattern);
    };
    await refused({ kind: 'width', nominal: 4, near: [0, 0], within: 2 }, /a width has no place in the view/);
    await refused({ kind: 'distance', axis: 'x', nominal: 4, near: [0, 0], within: 2 }, /a distance has no place in the view/);
    await refused({ kind: 'includedAngle', nominal: 60, near: [0, 0] }, /within must be a finite positive number/);
    await refused({ kind: 'includedAngle', nominal: 60, within: 3 }, /near must be two finite numbers/);
    await refused({ kind: 'includedAngle', nominal: 60, near: [0, 0], within: 0 }, /within must be a finite positive number/);
    await refused({ kind: 'includedAngle', nominal: 180 }, /must be in \(0, 180\)/);
  });

  it('measures a distance across an extreme vertex, not only between parallel planes', async () => {
    // the V-grooved plate again: its V bottom (0, 3) is a vertex, not a plane, so a 5 mm distance from it to the top face (y = 8)
    // was unreachable before — the nearest parallel pair was 8 (the plate's bottom to its top) — and the callout then measured
    // something unrelated (the R1-9035 rehearsal's 1.323 and .742 both measured the hook walls, 17.78, whatever the nominal).
    const half = 5 * Math.tan(30 * RAD);
    await build([
      insert(0, polygon('g', 'Grooved plate profile', [['p0', -10, 0], ['p1', 10, 0], ['p2', 10, 8], ['p3', half, 8], ['p4', 0, 3], ['p5', -half, 8], ['p6', -10, 8]])),
      insert(1, { id: 'plt', type: 'extrude', name: 'Grooved plate', sketch: 'g', op: 'boss', dir1: { type: 'blind', depth: '4' } }),
    ]);
    const [toTop, toBottom, width] = (await verify([
      { label: 'V bottom to top, 5', view: 'front', kind: 'distance', nominal: 5, axis: 'y' },
      { label: 'V bottom to bottom, 3', view: 'front', kind: 'distance', nominal: 3, axis: 'y' },
      { label: 'plate width, 20', view: 'front', kind: 'distance', nominal: 20, axis: 'x' },
    ])).results;
    // the vertex joins the pool, so both spans from it are found; measuredOn says the place of the extreme end (the V bottom) and the faces of both coordinates
    expect(toTop).toMatchObject({ pass: true, measured: 5 });
    expect(toTop!.measuredOn!.features.some((f) => f.includes('gl4') || f.includes('gl3'))).toBe(true);
    near(toTop!.measuredOn!.at, 0, 3);
    expect(toBottom).toMatchObject({ pass: true, measured: 3 });
    expect(width).toMatchObject({ pass: true, measured: 20 });
  });
});
