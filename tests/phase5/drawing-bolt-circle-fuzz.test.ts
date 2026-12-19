/**
 * Bolt circles found in a view's features (ADR 0279), fuzzed: 200 random patterns of equal holes round a bore, alone or beside a second pattern, rotated or on a
 * centre line, with the controls a bolt circle must not be taken from (holes not equally spaced, holes of two sizes, four corner holes of a plain plate).
 * The truth is the pattern the generator placed, not anything the finder reports.
 */
import { describe, expect, it } from 'vitest';
import type { ViewFeature } from '@3db/model';
import { boltCircleOf, boltCircles } from '../../packages/drawing/src/boltCircle';

/** A small seeded generator (mulberry32), so a failure names its seed. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hole = (name: string, x: number, y: number, r: number): ViewFeature => ({ type: 'circle', ref: { kind: 'face', name }, centre: [x, y], radius: r, convex: false, full: true, outward: 0 });
const bore = (name: string, x: number, y: number, r: number): ViewFeature => ({ type: 'circle', ref: { kind: 'face', name }, centre: [x, y], radius: r, convex: false, full: true, outward: 0 });

interface Placed { prefix: string; cx: number; cy: number; R: number; n: number; start: number; r: number }

function pattern(p: Placed): ViewFeature[] {
  const out: ViewFeature[] = [bore(`${p.prefix}bore`, p.cx, p.cy, p.R * 0.5)];
  for (let i = 0; i < p.n; i++) {
    const a = p.start + (2 * Math.PI * i) / p.n;
    out.push(hole(`${p.prefix}h${i}`, p.cx + p.R * Math.cos(a), p.cy + p.R * Math.sin(a), p.r));
  }
  return out;
}

describe('bolt circles, 200 random patterns', () => {
  it('finds each pattern placed, with its centre, PCD, count and whether a hole is on a centre line', () => {
    let twin = 0, rotated = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const r = rng(seed);
      const n = 3 + Math.floor(r() * 22);
      const onLine = r() < 0.5;
      const start = onLine ? (Math.PI / 2) * Math.floor(r() * 4) : 0.05 + r() * ((2 * Math.PI) / n - 0.1);
      const a: Placed = { prefix: 'a', cx: -200 + 400 * r(), cy: -200 + 400 * r(), R: 5 + 100 * r(), n, start, r: 0.5 + r() };
      a.r = Math.min(a.r, (a.R * Math.sin(Math.PI / n)) * 0.9);
      const features = pattern(a);
      // half the time a second, equal pattern beside it (two flanges seen end-on): found one by one
      const pair = r() < 0.5;
      if (pair) {
        twin++;
        features.push(...pattern({ ...a, prefix: 'b', cx: a.cx + 3 * a.R + 10, start: a.start }));
      }
      if (!onLine) rotated++;
      const found = boltCircleOf(features, 'ah0');
      expect(found, `seed ${seed}`).not.toBeNull();
      expect(found!.members.length, `seed ${seed}`).toBe(n);
      expect(found!.radius, `seed ${seed}`).toBeCloseTo(a.R, 6);
      expect(found!.centre[0], `seed ${seed}`).toBeCloseTo(a.cx, 6);
      expect(found!.centre[1], `seed ${seed}`).toBeCloseTo(a.cy, 6);
      expect(found!.hole, `seed ${seed}`).toBeCloseTo(Math.round(a.r * 1e3) / 1e3, 6);
      // one of the holes on a centre line exactly when the generator put it there (rotated patterns start 0.05 rad off it at least)
      expect(found!.onCentreLine, `seed ${seed}`).toBe(onLine);
      expect(found!.members.every((m) => m.names[0]!.startsWith('a')), `seed ${seed}`).toBe(true);
      if (pair) expect(boltCircleOf(features, 'bh0')!.members.every((m) => m.names[0]!.startsWith('b')), `seed ${seed}`).toBe(true);
    }
    // the generator really made both kinds (a test that only ever drew one would pass vacuously)
    expect(twin).toBeGreaterThan(50);
    expect(rotated).toBeGreaterThan(50);
  });

  it('takes no bolt circle from holes unequally spaced, of two sizes, or the four corners of a plain plate', () => {
    for (let seed = 1; seed <= 100; seed++) {
      const r = rng(1000 + seed);
      const n = 5 + Math.floor(r() * 10);
      const R = 10 + 50 * r();
      // one hole moved 0.1 rad off its place
      const skew = pattern({ prefix: 'a', cx: 0, cy: 0, R, n, start: 0, r: 0.5 }).map((f, i) => (i === 2 && f.type === 'circle' ? { ...f, centre: [R * Math.cos(2 * Math.PI / n + 0.1), R * Math.sin(2 * Math.PI / n + 0.1)] as [number, number] } : f));
      expect(boltCircleOf(skew, 'ah0'), `skew ${seed}`).toBeNull();
      // every other hole bigger: two groups of n/2 would each be a pattern of their own only when they are equally spaced, so use an odd n
      const odd = n % 2 ? n : n + 1;
      const sizes = pattern({ prefix: 'a', cx: 0, cy: 0, R, n: odd, start: 0, r: 0.5 }).map((f, i) => (i > 0 && i % 2 === 0 && f.type === 'circle' ? { ...f, radius: 0.8 } : f));
      expect(boltCircleOf(sizes, 'ah0'), `sizes ${seed}`).toBeNull();
    }
    const plate = [hole('c1', 10, 10, 2), hole('c2', -10, 10, 2), hole('c3', -10, -10, 2), hole('c4', 10, -10, 2)];
    expect(boltCircles(plate)).toEqual([]);
    // the same four round a bore are a bolt circle
    expect(boltCircleOf([...plate, bore('bore', 0, 0, 6)], 'c1')?.members.length).toBe(4);
  });
});
