// The areas between crossing curves of a sketch (ADR 0316). The truth is a flood fill of the curves drawn by their own formulas, and areas worked out by hand;
// for an area remembered through an edit it is the area followed in 40 small steps.
import { describe, expect, it } from 'vitest';
import { findProfiles, type P2 } from '../src';
import { areasOf, Arrangement, pickArea, selectCells } from '../src/cells';
import type { SolvedGeometry } from '../src/types';
import { geometryOf, randomShapes, rng, sketchOf, trace, within, type Shape, type Sketchy } from '../../../tests/support/randomCurves';

const cellsAt = (a: Arrangement, p: P2) => a.cells.flatMap((c, i) => (within(c.lines[0]!, p) && !c.lines.slice(1).some((h) => within(h, p)) ? [i] : []));
const of = (...s: Shape[]) => { const g = geometryOf(s); return new Arrangement(sketchOf(g), g); };
const areas = (a: Arrangement) => a.cells.map((c) => c.area).sort((x, y) => x - y);
const line = (a: number, b: number, c: number, d: number): Shape => ['line', [a, b, c, d]], circle = (x: number, y: number, r: number): Shape => ['circle', [x, y, r]];
const box = (x: number, y: number, w: number, h: number): Shape[] => [line(x, y, x + w, y), line(x + w, y, x + w, y + h), line(x + w, y + h, x, y + h), line(x, y + h, x, y)];
const close = (a: number[], b: number[], tol = 1e-9) => { expect(a.length).toBe(b.length); a.forEach((x, i) => expect(Math.abs(x - b[i]!), `${a} / ${b}`).toBeLessThan(tol * Math.max(1, b[i]!))); };

function floodProblems(g: Sketchy, a: Arrangement, N: number): string[] {
  const L = 220, wall = new Uint8Array(N * N), at = (v: number) => Math.floor(((v + 60) / L) * N), back = (k: number): P2 => [((k % N) + 0.5) * (L / N) - 60, (Math.floor(k / N) + 0.5) * (L / N) - 60];
  for (const c of g.values()) for (const p of trace(c, 9 * N)) for (const dx of [0, 1]) wall[at(p[1]) * N + at(p[0]) + dx] = 1;
  const seen = new Uint8Array(N * N), out: string[] = [];
  for (let s = 0, first = true; s < N * N; s++) {
    if (wall[s] || seen[s]) continue;
    const px = [s]; seen[s] = 1;
    for (let i = 0; i < px.length; i++) { const k = px[i]!, x = k % N; for (const m of [x > 0 ? k - 1 : -1, x < N - 1 ? k + 1 : -1, k - N, k + N]) if (m >= 0 && m < N * N && !wall[m] && !seen[m]) { seen[m] = 1; px.push(m); } }
    const outside = first; first = false;
    if (px.length * (L / N) ** 2 < 3) continue;
    const got = [...new Set(Array.from({ length: 25 }, (_, i) => cellsAt(a, back(px[Math.floor((i * px.length) / 25)]!)).join('+')))];
    if (got.length !== 1 || (outside ? got[0] !== '' : !/^\d+$/.test(got[0]!))) out.push(`a fill at ${back(s)} is in cells ${got.join('|')}`);
    else if (!outside && px.length * (L / N) ** 2 > a.cells[Number(got[0])]!.area * 1.001) out.push('a fill larger than its cell');
  }
  return out;
}

describe('the areas between crossing curves', () => {
  it('known figures, by their areas', () => {
    const lens = 2 * 100 * Math.acos(0.5) - 5 * Math.sqrt(400 - 100), whole = Math.PI * 100;
    close(areas(of(circle(0, 0, 10), circle(10, 0, 10))), [lens, whole - lens, whole - lens].sort((x, y) => x - y));
    close(areas(of(...box(0, 0, 40, 20), line(0, 0, 40, 20))), [400, 400]); // a branch at each corner
    close(areas(of(line(-5, 0, 45, 0), line(40, -5, 40, 25), line(45, 20, -5, 20), line(0, 25, 0, -5))), [800]); // ends run past the corners
    close(areas(of(line(-5, 0, 35, 0), line(-5, 10, 35, 10), line(-5, 20, 35, 20), line(0, -5, 0, 25), line(10, -5, 10, 25), line(30, -5, 30, 25))), [100, 100, 200, 200]);
    close(areas(of(...box(0, 0, 40, 20), circle(20, 10, 5))), [25 * Math.PI, 800 - 25 * Math.PI]); // the inside of a hole is an area too
    close(areas(of(...box(0, 0, 20, 20), circle(10, 10, 10))), [...Array<number>(4).fill(100 - 25 * Math.PI), 100 * Math.PI]); // touching the sides
    close(areas(of(['ellipse', [0, 0, 20, 10, 0.3]], line(-30 * Math.cos(1), -30 * Math.sin(1), 30 * Math.cos(1), 30 * Math.sin(1)))), [100 * Math.PI, 100 * Math.PI]);
    close(areas(of(...box(0, 0, 20, 10), line(5, 0, 30, 0), line(20, 10, 20, -7))), [200]); // lines on lines, and loose ends
    close(areas(of(...box(0, 0, 20, 10), line(20, 3, 30, 3), ...box(30, 0, 10, 10))), [100, 200]); // a line that only joins two outlines
    expect(of(line(0, 0, 10, 10), line(0, 10, 10, 0)).cells).toHaveLength(0);
    expect(new Arrangement({ entities: [] }, new Map()).crossed).toBe(false);
  });

  it('curves that only touch, or cross and come back at once, wherever along them it is', () => {
    for (let k = 0; k < 40; k++) {
      const r = rng(k + 1), a = 6.283 * r(), n = [Math.cos(a), Math.sin(a)], shift = 8 * r() - 4;
      // a chord of a circle of radius 10 at distance h, and half a circle resting on that line: h = 10 only touches
      const chord = (h: number): Shape => line(n[0]! * h - n[1]! * (30 + shift), n[1]! * h + n[0]! * (30 + shift), n[0]! * h + n[1]! * (30 - shift), n[1]! * h - n[0]! * (30 - shift));
      const cap = (h: number) => 100 * Math.acos(h / 10) - h * Math.sqrt(100 - h * h), whole = 100 * Math.PI;
      close(areas(of(circle(0, 0, 10), chord(9.9995))), [cap(9.9995), whole - cap(9.9995)], 1e-6);
      expect(of(circle(0, 0, 10), chord(10.001)).cells).toHaveLength(1);
      expect(of(circle(0, 0, 10), chord(9.99999)).cells).toHaveLength(2); // 0.03 mm between the two crossings
      // two circles that touch from outside, and one inside the other: the ring between comes back to the point of touch
      const out = of(circle(0, 0, 10), circle(15 * n[0]!, 15 * n[1]!, 5)), inn = of(circle(0, 0, 10), circle(5 * n[0]!, 5 * n[1]!, 5));
      close(areas(out), [25 * Math.PI, whole]);
      close(areas(inn), [25 * Math.PI, 75 * Math.PI]);
      expect(out.crossed && inn.crossed).toBe(true);
      expect(inn.regionsOf([inn.cells.findIndex((c) => c.area > 80)])).toEqual({ problem: 'pinch' });
    }
  });

  it('an end that lies on another line as near as the sketch tells is on it, however flat the two meet', () => {
    // the slope comes down on the base at (30, 0) and stops 4e-7 above it: along the slope it is 4e-5 short
    const a = of(line(0, 0, 40, 0), line(0, 0, 0, 0.3), line(0, 0.3, 30, 4e-7));
    close(areas(a), [4.5], 1e-6);
    expect(of(line(0, 0, 40, 0), line(0, 0, 0, 0.3), line(0, 0.3, 30, 4e-5)).cells).toHaveLength(0);
  });

  it('says whether the contours of the sketch say all there is', () => {
    expect(of(...box(0, 0, 40, 20), circle(20, 10, 5)).crossed).toBe(false);
    expect(of(...box(0, 0, 40, 20), circle(40, 10, 5)).crossed).toBe(true);
    expect(of(...box(0, 0, 40, 20), line(0, 0, 40, 20)).crossed).toBe(true);
    expect(of(...box(0, 0, 40, 20), line(50, 0, 60, 20)).crossed).toBe(true);
    expect(of(...box(0, 0, 40, 20), line(40, 5, 60, 5)).crossed).toBe(true);
  });

  it('cuts 120 random sketches of lines, arcs, circles, ellipses and splines as a flood fill does', () => {
    let [cells, skipped, pinched, unions] = [0, 0, 0, 0];
    for (let seed = 1; seed <= 120; seed++) {
      const g = geometryOf(randomShapes(seed, 3 + (seed % 8))), lines = [...g].map(([id, c]) => ({ id, t: trace(c, 20000), closed: c.type === 'circle' || c.type === 'ellipse' || (c.type === 'spline' && c.closed) }));
      // an end that stops less than a pixel short of a curve is closed by the pixels and open in fact
      if (lines.some((l) => !l.closed && [l.t[0]!, l.t.at(-1)!].some((e) => lines.some((o) => o.id !== l.id && o.t.some((p) => Math.hypot(p[0] - e[0], p[1] - e[1]) < 0.1))))) { skipped++; continue; }
      const a = new Arrangement(sketchOf(g), g);
      let bad = floodProblems(g, a, 700);
      for (const N of [2800, 8000]) if (bad.length) bad = floodProblems(g, a, N); // a gap narrower than a pixel is no wall
      expect(bad, `seed ${seed}`).toEqual([]);
      cells += a.cells.length;
      // every area as a region to sweep: the same area by its segments, holes the other way round, end to end; and some of them together
      const r = rng(seed), some = Array.from({ length: 5 }, () => { const k = 0.15 + 0.8 * r(); return a.cells.flatMap((_, i) => (r() < k ? [i] : [])); });
      for (const list of [...a.cells.map((_, i) => [i]), ...some]) {
        if (list.length === 0) continue;
        const got = a.regionsOf(list);
        if ('problem' in got) { if (list.length === 1) pinched++; continue; }
        if (list.length > 1) unions++;
        let sum = 0;
        for (const region of got.regions) for (const [k, loop] of [region.outer, ...region.holes].entries()) {
          const pts = loop.flatMap((s): P2[] => {
            if (s.kind === 'line') return [s.a, s.b];
            if (s.kind === 'circle') return trace({ type: 'circle', c: s.c, r: s.r } as SolvedGeometry);
            if (s.kind === 'ellipse') return trace({ type: 'ellipse', c: s.c, majorRadius: s.rx, minorRadius: s.ry, angle: s.angle } as SolvedGeometry);
            if (s.kind === 'arc') { const [f, e] = [Math.atan2(s.from[1] - s.c[1], s.from[0] - s.c[0]), Math.atan2(s.to[1] - s.c[1], s.to[0] - s.c[0])], w = ((((s.ccw ? e - f : f - e) % 6.283185307179586) + 6.283185307179586) % 6.283185307179586) || 6.283185307179586; return Array.from({ length: 2001 }, (_, i) => [s.c[0] + s.r * Math.cos(f + ((s.ccw ? w : -w) * i) / 2000), s.c[1] + s.r * Math.sin(f + ((s.ccw ? w : -w) * i) / 2000)]); }
            return s.nurbs ? trace({ type: 'spline', points: s.nurbs.poles, nurbs: s.nurbs, closed: false } as unknown as SolvedGeometry) : trace({ type: 'spline', points: s.bezierPoles ?? s.points, closed: s.closed, ...(s.bezierPoles ? { bezier: true } : {}) } as unknown as SolvedGeometry);
          });
          for (let i = 1; i < pts.length; i++) expect(Math.hypot(pts[i]![0] - pts[i - 1]![0], pts[i]![1] - pts[i - 1]![1]) < 0.5 || loop.some((s) => s.kind === 'line' && ((s.a === pts[i - 1] && s.b === pts[i]))), `seed ${seed}: a jump in a loop`).toBe(true);
          const area = pts.reduce((x, p, i) => { const q = pts[(i + 1) % pts.length]!; return x + (p[0] * q[1] - q[0] * p[1]) / 2; }, 0);
          if (!(loop.length === 1 && ['circle', 'ellipse'].includes(loop[0]!.kind))) expect(Math.sign(area)).toBe(k === 0 ? 1 : -1);
          sum += k === 0 ? Math.abs(area) : -Math.abs(area);
        }
        const want = list.reduce((x, i) => x + a.cells[i]!.area, 0);
        expect(Math.abs(sum - want), `seed ${seed} areas ${list}`).toBeLessThan(2e-5 * want + 1e-3);
      }
    }
    expect([cells > 1000, skipped < 20, pinched > 0, pinched < 20, unions > 60]).toEqual([true, true, true, true, true]);
  }, 300_000);

  it('areas that meet at one point only make no region', () => {
    const a = of(line(-5, 0, 25, 0), line(-5, 10, 25, 10), line(-5, 20, 25, 20), line(0, -5, 0, 25), line(10, -5, 10, 25), line(20, -5, 20, 25)), at = (x: number, y: number) => cellsAt(a, [x, y])[0]!;
    expect(a.regionsOf([at(5, 5), at(15, 15)])).toEqual({ problem: 'pinch' });
    const three = a.regionsOf([at(5, 5), at(15, 15), at(15, 5)]);
    // one region of six straight sides: the lines between the areas are gone, and a line that goes on is one side
    expect('regions' in three && three.regions.map((r) => [r.outer.length, r.holes.length])).toEqual([[6, 0]]);
  });

  it('a circle cut and put together again is the circle, and an area round another keeps its hole', () => {
    const g = geometryOf([circle(0, 0, 10), line(-20, 1, 20, 1)]), a = new Arrangement(sketchOf(g), g), r = a.regionsOf([0, 1]);
    expect('regions' in r && r.regions[0]!.outer.map((s) => s.kind)).toEqual(['circle']);
    const b = of(...box(0, 0, 40, 40), circle(20, 20, 10), line(5, 20, 35, 20)), ring = b.cells.findIndex((c) => c.lines.length === 2), s = b.regionsOf([ring]);
    expect('regions' in s && s.regions[0]!.holes[0]!.map((x) => x.kind)).toEqual(['circle']);
  });
});

describe('an area remembered', () => {
  it('100 random sketches changed: the same area or none, never another', () => {
    const total = { right: 0, none: 0 }, small = { right: 0, none: 0 };
    for (let seed = 1; seed <= 100; seed++) {
      const from = randomShapes(seed, 3 + (seed % 6)), r = rng(seed + 999), size = [0.5, 3, 10][seed % 3]!;
      const move = from.map(([, v]) => v.map((_, i) => (r() - 0.5) * size * (v.length === 5 && i >= 3 ? 0.03 : 1)));
      const make = (k: number) => of(...from.map(([kind, v], i): Shape => [kind, v.map((x, j) => x + move[i]![j]! * k)]));
      const first = make(0);
      let track = first.cells.map((_, i): number | null => i), last = first;
      for (let s = 1; s <= 40; s++) {
        const next = make(s / 40);
        track = track.map((i) => {
          if (i === null) return null;
          const hit = cellsAt(next, last.cells[i]!.key.at);
          if (hit.length !== 1) return null;
          const back = cellsAt(last, next.cells[hit[0]!]!.key.at);
          return back.length === 1 && back[0] === i && Math.abs(next.cells[hit[0]!]!.area - last.cells[i]!.area) < 0.3 * last.cells[i]!.area + 0.5 ? hit[0]! : null;
        });
        last = next;
      }
      first.cells.forEach((c, i) => {
        expect(first.find(c.key), `seed ${seed}: an area of the sketch as it is`).toBe(i);
        const want = track[i], got = last.find(JSON.parse(JSON.stringify(c.key)));
        if (want === null || want === undefined) return;
        if (got !== null) expect(got, `seed ${seed} area ${i}`).toBe(want);
        for (const t of size === 0.5 ? [total, small] : [total]) t[got === null ? 'none' : 'right']++;
      });
    }
    console.log(`remembered areas: ${total.right} found, ${total.none} not told; of small changes ${small.right} and ${small.none}`);
    expect(small.none).toBeLessThan(0.05 * small.right);
    expect(total.right).toBeGreaterThan(500);
  }, 300_000);

  it('a rounded corner keeps it, a new line through it does not', () => {
    const square = [...box(0, 0, 40, 20), line(10, -5, 10, 25)], a = of(...square), left = a.cells[cellsAt(a, [5, 10])[0]!]!.key;
    // the corner at the origin rounded by 3: the two sides start later and an arc joins them
    const rounded = of(line(3, 0, 40, 0), square[1]!, square[2]!, line(0, 20, 0, 3), square[4]!, ['arc', [3, 3, 3, Math.PI, Math.PI / 2]]);
    expect(rounded.find(left)).toBe(cellsAt(rounded, [5, 10])[0]);
    const cut = of(...square, line(-5, 10, 45, 10));
    expect(cut.find(left)).toBeNull();
    expect(of(...box(0, 0, 40, 20)).find(left)).toBeNull(); // the line that bounded it is gone
  });

  it('lines that bound nothing are no part of what is remembered: a loose one in it, one to an outline inside it', () => {
    const plain = [...box(0, 0, 40, 40), line(20, -5, 20, 45), circle(8, 20, 4)], a = of(...plain), key = a.cells[cellsAt(a, [15, 5])[0]!]!.key;
    const b = of(...plain, line(2, 3, 12, 6), line(0, 20, 4, 20)), i = cellsAt(b, [15, 5])[0]!;
    expect(b.cells[i]!.key.edges).toEqual(key.edges);
    expect(b.find(key)).toBe(i);
    // the area beside it divided by a line that ends on their border
    const e = of(...plain, line(20, 10, 40, 10));
    expect(e.cells[cellsAt(e, [15, 5])[0]!]!.key.edges).toEqual(key.edges);
    // the loose line ends where the walk round the area begins
    const half = [circle(0, 0, 10), line(0, -15, 0, 15)], c = of(...half), d = of(...half, line(10 * Math.SQRT1_2, 10 * Math.SQRT1_2, 20, 20));
    expect(d.cells[cellsAt(d, [5, 0])[0]!]!.key.edges).toEqual(c.cells[cellsAt(c, [5, 0])[0]!]!.key.edges);
  });

  it('the areas of a row are told apart by their order, wherever the lines go', () => {
    const row = (xs: number[]) => of(line(-5, 0, 105, 0), line(-5, 10, 105, 10), ...xs.map((x) => line(x, -5, x, 15))), a = row([0, 20, 40, 60]), b = row([30, 50, 90, 100]);
    [10, 30, 50].forEach((x, i) => expect(b.find(a.cells[cellsAt(a, [x, 5])[0]!]!.key)).toBe(cellsAt(b, [[40, 70, 95][i]!, 5])[0]));
    // a circle across two parallel lines: three pieces, the caps bounded by the same two kinds of curve
    const c = (y: number) => of(circle(0, 0, 20), line(-30, y, 30, y)), d = c(3), up = d.cells[cellsAt(d, [0, 15])[0]!]!.key;
    expect(c(-15).find(up)).toBe(cellsAt(c(-15), [0, 15])[0]);
  });
});

describe('choosing', () => {
  const sketch = (g: Sketchy, extra: object[] = []) => ({ entities: [...[...g].map(([id, x]) => ({ id, type: x.type })), ...extra], constraints: [] }) as never;
  it('a sketch without crossings keeps to its contours; with them each area is one, and what is used without a choice is lit', () => {
    const plain = geometryOf([circle(0, 0, 5), circle(20, 0, 5), circle(40, 0, 5)]), p = areasOf(sketch(plain), plain, {});
    expect([p.cells, p.choices.length, p.on({})]).toEqual([null, 3, [true, true, true]]);
    const i = (id: string) => p.choices.findIndex((c) => c.ids[0] === id);
    expect(pickArea(p, {}, i('c1'), false)).toEqual({ contours: [['c1']] });
    expect(pickArea(p, { contours: [['c1']] }, i('c1'), true)).toEqual({ contours: [['c1']] }); // one stays
    expect(pickArea(p, { contours: [['c1'], ['c0']] }, i('c2'), true)).toEqual({}); // all of them is no choice
    const two = geometryOf([circle(0, 0, 10), circle(10, 0, 10)]), q = areasOf(sketch(two), two, {});
    expect([q.choices.length, q.on({}), q.outlines.length]).toEqual([3, [true, true, true], 3]);
    const one = pickArea(q, {}, 1, false);
    expect(one.cells).toEqual([q.cells!.cells[1]!.key]);
    expect(q.on(one)).toEqual([false, true, false]);
    expect(pickArea(q, one, 1, true)).toEqual(one); // one stays
    expect(pickArea(q, pickArea(q, one, 0, true), 2, true)).toEqual({});
    expect(q.on(pickArea(q, {}, 0, true))).toEqual([false, true, true]);
    // a contour chosen before the curves crossed: the areas in it are the ones in use
    expect(q.on({ contours: [['c0']] }).filter(Boolean)).toHaveLength(2);
    // cells chosen before the curves came apart are still cells
    expect(areasOf(sketch(plain), plain, one).cells).not.toBeNull();
  });
  it('a sketch that makes no contours starts with none in use, and all of them is a choice', () => {
    const g = geometryOf([...box(0, 0, 40, 20), line(0, 0, 40, 20)]);
    [...g.values()].forEach((x) => { if (x.type === 'line') { x.p1 = String(x.a); x.p2 = String(x.b); } });
    for (const [id, x] of [...g]) if (x.type === 'line') { g.set(`${id}s`, { type: 'point', p: x.a }); g.set(`${id}e`, { type: 'point', p: x.b }); x.p1 = `${id}s`; x.p2 = `${id}e`; }
    expect(findProfiles(sketch(g), { geometry: g }).regions).toHaveLength(0);
    const p = areasOf(sketch(g), g, {}), first = pickArea(p, {}, 0, true);
    expect([p.on({}), first.cells?.length, pickArea(p, first, 1, true).cells?.length]).toEqual([[false, false], 1, 2]);
  });
  it('text keeps the contours; cells that are gone are counted', () => {
    const g = geometryOf([circle(0, 0, 10), circle(10, 0, 10)]);
    expect(areasOf(sketch(g, [{ id: 't', type: 'text' }]), g, {}).cells).toBeNull();
    const a = new Arrangement(sketchOf(g), g), far = geometryOf([circle(0, 0, 10), circle(50, 0, 10)]);
    expect(selectCells(sketchOf(far), far, a.cells.map((c) => c.key))).toEqual({ missing: 3 });
    expect('regions' in selectCells(sketchOf(g), g, a.cells.map((c) => c.key))).toBe(true);
  });
});
