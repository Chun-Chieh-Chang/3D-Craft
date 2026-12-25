/**
 * ADR 1008 §17: a view along a screw thread is drawn from hidden-line removal on the mesh, for the exact one takes minutes there and draws hidden lines as visible. These hold
 * which views it is used for, that its lines are the right ones, and that short pieces become the lines of the edges they lie on.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { projectionEntities } from '@3db/drawing';
import { Kernel, type Frame, type ProjectedView, type Region, type ShapeId, type ViewDirection } from '@3db/kernel';
import { alongThread, joinPieces, ontoEdges, type SeenEdge, type SheetEdge } from '../../packages/kernel/src/threadView';
import { shuffled } from '../support/shuffle';

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One edge a turn, as a thread has them: `turns` of them, one above the other, seen from a direction that leans `lean` radians from the axis. */
const coils = (turns: number, lean = 0, pitch = 1.5, r = 5): SeenEdge[] =>
  Array.from({ length: turns }, (_, k) => ({
    points: Array.from({ length: 65 }, (_, i) => {
      const a = (i / 64) * 2 * Math.PI;
      const z = pitch * (k + i / 64);
      const y = r * Math.sin(a);
      return [r * Math.cos(a), y * Math.cos(lean) + z * Math.sin(lean), z * Math.cos(lean) - y * Math.sin(lean)];
    }).flat(),
  }));

const lengthOf = (l: readonly number[]) => {
  let s = 0;
  for (let i = 2; i < l.length; i += 2) s += Math.hypot(l[i]! - l[i - 2]!, l[i + 1]! - l[i - 1]!);
  return s;
};
const radii = (l: readonly number[]) => l.flatMap((x, i) => (i % 2 ? [] : [Math.hypot(x, l[i + 1]!)]));
const arc = (r: number, from: number, to: number, n: number, x = 0, y = 0) => Array.from({ length: n + 1 }, (_, i) => [x + r * Math.cos(from + ((to - from) * i) / n), y + r * Math.sin(from + ((to - from) * i) / n)]).flat();

describe('whether a view is along a thread', () => {
  it('turns that fall on one another count from 20 pairs on: 5 turns are 20 pairs, 4 are 12', () => {
    expect(alongThread(coils(5))).toBe(true);
    expect(alongThread(coils(4))).toBe(false);
    expect(alongThread([])).toBe(false);
  });

  it('seen from the side, or leaning by a degree, they do not', () => {
    expect(alongThread(coils(12, Math.PI / 2))).toBe(false);
    expect(alongThread(coils(12, Math.PI / 180))).toBe(false);
  });

  it('the same edge met twice at one place is no pair, and spline edges that lie on nothing hold the answer back', () => {
    const same = coils(1)[0]!;
    expect(alongThread(Array.from({ length: 12 }, () => same))).toBe(false);
    const apart = (k: number): SeenEdge => ({ points: same.points.map((v, i) => (i % 3 === 0 ? v + 20 * (k + 1) : v)) });
    expect(alongThread([...coils(5), ...Array.from({ length: 15 }, (_, k) => apart(k))])).toBe(true);
    expect(alongThread([...coils(5), ...Array.from({ length: 16 }, (_, k) => apart(k))])).toBe(false);
  });

  it('edges seen as a point do not count, however many', () => {
    const upright: SeenEdge = { points: [1, 1, 0, 1, 1, 5, 1, 1, 9] };
    expect(alongThread([...coils(4), ...Array.from({ length: 40 }, () => upright)])).toBe(false);
    expect(alongThread([...coils(5), ...Array.from({ length: 40 }, () => upright)])).toBe(true);
  });
});

describe('lines from pieces', () => {
  const cut = (l: readonly number[]) => Array.from({ length: l.length / 2 - 1 }, (_, i) => l.slice(2 * i, 2 * i + 4));

  it('pieces in any order and either way round become the line again; one given twice is kept once', () => {
    const next = random(7);
    for (let c = 0; c < 200; c++) {
      const line = arc(1 + next() * 50, next() * 6, 7 + next() * 5, 3 + Math.floor(next() * 60), next() * 100 - 50, next() * 100 - 50);
      const pieces = cut(line).flatMap((p) => (next() < 0.3 ? [p, [p[2]!, p[3]!, p[0]!, p[1]!]] : next() < 0.5 ? [[p[2]!, p[3]!, p[0]!, p[1]!]] : [p]));
      const got = joinPieces(shuffled(pieces, next), []);
      expect(got, `case ${c}`).toHaveLength(1);
      expect(got[0]).toHaveLength(line.length);
      expect(lengthOf(got[0]!)).toBeCloseTo(lengthOf(line), 9);
    }
  });

  it('a line ends at a corner of the shape and where three pieces meet, and a closed one is closed', () => {
    const across = [0, 0, 5, 0, 10, 0];
    expect(joinPieces(cut(across), [])).toHaveLength(1);
    expect(joinPieces(cut(across), [[5, 0]])).toHaveLength(2);
    expect(joinPieces([...cut(across), [5, 0, 5, 9]], [])).toHaveLength(3);
    const ring = joinPieces(cut(arc(4, 0, 2 * Math.PI, 40)), []);
    expect(ring).toHaveLength(1);
    expect(Math.hypot(ring[0]![0]! - ring[0]!.at(-2)!, ring[0]![1]! - ring[0]!.at(-1)!)).toBeLessThan(1e-9);
  });
});

describe('lines drawn on their edges', () => {
  const circle = (r: number): SheetEdge => ({ points: arc(r, 0, 2 * Math.PI, 64), circle: { x: 0, y: 0, r } });

  it('bits of a circle from many turns are one line, across the seam too, and with the points of the edge', () => {
    const next = random(11);
    for (let c = 0; c < 200; c++) {
      const from = next() * 2 * Math.PI;
      const sweep = 0.3 + next() * 5.5;
      const count = 12 + Math.floor(next() * 20);
      const bits = shuffled(Array.from({ length: count }, (_, i) => arc(5, from + (sweep * i) / (count + 1), from + (sweep * (i + 2)) / (count + 1), 6)), next);
      const got = ontoEdges([circle(5)], 0.05)(bits);
      expect(got, `case ${c}: from ${from}, sweep ${sweep}`).toHaveLength(1);
      expect(Math.abs(lengthOf(got[0]!) - 5 * sweep)).toBeLessThan(0.03);
      for (const r of radii(got[0]!)) expect(Math.abs(r - 5)).toBeLessThan(1e-9);
    }
    expect(ontoEdges([circle(5)], 0.05)([arc(5, 1, 4.5, 20), arc(5, 4.4, 7.4, 20)])).toEqual([circle(5).points]);
  });

  it('two circles closer than the tolerance stay two', () => {
    const got = ontoEdges([circle(3.079), circle(3.0717)], 0.05)([arc(3.0717, 0.2, 0.2 + 2 * Math.PI, 50), arc(3.079, 0.4, 0.4 + 2 * Math.PI, 50)]);
    expect(got.map((l) => radii(l)[0]!.toFixed(4)).sort()).toEqual(['3.0717', '3.0790']);
  });

  it('a chord whose ends lie on an arc is not that arc', () => {
    const chord = [5 * Math.cos(0.5), 5 * Math.sin(0.5), 5 * Math.cos(1.1), 5 * Math.sin(1.1)];
    expect(ontoEdges([circle(5)], 0.05)([chord])).toEqual([chord]);
  });

  it('a gap wider than the tolerance stays open, and what lies on no edge is left alone', () => {
    expect(ontoEdges([circle(5)], 0.05)([arc(5, 0.5, 1, 6), arc(5, 1.03, 1.5, 6)])).toHaveLength(2);
    const outline = [9, 9, 12, 13];
    expect(ontoEdges([circle(5)], 0.05)([outline])).toEqual([outline]);
  });
});

describe('a threaded part', () => {
  let kernel: Kernel;
  const kept: ShapeId[] = [];
  let threaded: ShapeId;
  const END: ViewDirection = { dir: [0, 0, 1], up: [0, 1, 0] };
  const FAR: ViewDirection = { dir: [0, 0, -1], up: [0, 1, 0] };
  /** The lines the exact way gives: asking for the outline always takes it. */
  const exact = (view: ViewDirection) => {
    const { outline: _, ...lines } = kernel.projectView(threaded, view, { outline: true });
    return lines;
  };
  const wrong = (v: ProjectedView) => v.visible.reduce((s, l) => s + (radii(l).some((r) => r > 3.61 && r < 6.99) ? lengthOf(l) : 0), 0);

  beforeAll(async () => {
    kernel = await Kernel.load();
    // a tube, bore 3.6 and outside 7, 12 long, with a thread cut in the bore from its near end to 8: from the far end nothing of the thread is to be seen
    const frame: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
    const axis = { origin: [0, 0, 0] as [number, number, number], dir: [0, 0, 1] as [number, number, number] };
    const region = (points: [number, number][]): Region => ({ outer: points.map((a, i) => ({ kind: 'line', a, b: points[(i + 1) % points.length]!, source: `p:${i}` })), holes: [] });
    const tube = kernel.revolve(frame, [region([[3.6, 0], [7, 0], [7, 12], [3.6, 12]])], axis, 2 * Math.PI).shape;
    const tool = kernel.thread(frame, [region([[3.5, -0.75], [4.3, -0.35], [4.3, 0.35], [3.5, 0.75]])], { axis, pitch: 2.5, starts: 1, hand: 'right', from: 0, to: 8 }).shape;
    threaded = kernel.boolean('cut', tube, tool).shape;
    kept.push(tube, tool, threaded);
  });
  afterAll(() => kept.forEach((s) => kernel.release(s)));

  it('from the far end shows its two circles and nothing else, each one line that can be measured', () => {
    const v = kernel.projectView(threaded, FAR);
    expect(v.visible).toHaveLength(2);
    expect(wrong(v)).toBe(0);
    const circles = projectionEntities({ ...v, hidden: [] }).map((e) => e.circle!);
    expect(circles.map((c) => [c.full, c.radius.toFixed(6), Math.hypot(...c.centre) < 1e-9]).sort()).toEqual([[true, '3.600000', true], [true, '7.000000', true]]);
    // the thread is there, behind the material
    expect(v.hidden.some((l) => radii(l).some((r) => Math.abs(r - 4.3) < 0.01))).toBe(true);
    expect(v.box!.max[0]).toBeCloseTo(7, 6);
  });

  it('from the near end shows the root of the thread where the groove is open at the face, and nowhere else', () => {
    // the root is 0.7 wide and rises 2.5 a turn, so it crosses the near face over 0.7 / 2.5 of a turn; further in it lies behind the turns
    const root = kernel.projectView(threaded, END).visible.reduce((s, l) => s + (radii(l).every((r) => r > 4.2 && r < 4.31) ? lengthOf(l) : 0), 0);
    expect(Math.abs(root - (0.7 / 2.5) * 2 * Math.PI * 4.3)).toBeLessThan(0.05);
  });

  it('any other view is the exact one, line for line', () => {
    for (const view of [{ dir: [0, -1, 0], up: [0, 0, 1] }, { dir: [-1, -1, -1], up: [0, 0, 1] }, { dir: [1, 0, 0], up: [0, 1, 0] }] as ViewDirection[]) expect(kernel.projectView(threaded, view)).toEqual(exact(view));
  });

  it('nothing it makes is left, and shading the view gives the mesh too', () => {
    const live = kernel.liveShapes;
    for (let i = 0; i < 5; i++) expect(kernel.projectView(threaded, FAR, { mesh: true }).mesh!.indices.length).toBeGreaterThan(100);
    expect(kernel.liveShapes).toBe(live);
  });
});
