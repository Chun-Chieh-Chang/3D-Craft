/**
 * ADR 1008 §11: two steps of a drawing view were made faster, and must answer exactly as before. The shading is compared, pixel by pixel, with the way it was
 * (support/shadeReference), on meshes made at random with the triangles that are hard for it and on real parts; the lines that lie on others with the plain
 * question asked of every line.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { rasterizeShade, type ShadeMesh } from '@3db/drawing';
import { readPartFile } from '@3db/io';
import { Kernel } from '@3db/kernel';
import type { Vec3 } from '@3db/model';
import { Regenerator } from '@3db/regen';
import { PlaneGcsSolver } from '@3db/sketch';
import { lyingOn } from '../../packages/kernel/src/overlap';
import { build, circle, extrude, front, rectangle, sketch, statuses } from '../phase1/builders';
import { referenceShade } from '../support/shadeReference';

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** How many numbers differ, and how many pixels are drawn. The arrays are compared by hand: `toEqual` on millions of numbers takes seconds. */
function differences(mesh: ShadeMesh, px: number): { differ: number; drawn: number } {
  const a = rasterizeShade(mesh, px);
  const b = referenceShade(mesh, px);
  if (!a || !b) return { differ: a === b ? 0 : 1, drawn: 0 };
  expect([a.width, a.height, a.px, a.box]).toEqual([b.width, b.height, b.px, b.box]);
  let differ = 0;
  let drawn = 0;
  for (let i = 0; i < a.depth.length; i++) {
    if (!Object.is(a.depth[i], b.depth[i])) differ++;
    if (b.depth[i]! > -Infinity) drawn++;
  }
  for (let i = 0; i < a.rgba.length; i++) if (a.rgba[i] !== b.rgba[i]) differ++;
  return { differ, drawn };
}

describe('the shading, against the way it was', () => {
  const kinds = ['any', 'long and thin', 'level and upright edges', 'nearly edge-on', 'smaller than a pixel', 'at the same depth'] as const;
  it.each(kinds)('fuzz: 60 meshes, %s', (kind) => {
    const next = random(1000 + kinds.indexOf(kind));
    let drawn = 0;
    for (let c = 0; c < 60; c++) {
      const positions: number[] = [];
      const normals: number[] = [];
      const count = 1 + Math.floor(next() * 30);
      const size = 5 + next() * 60;
      for (let t = 0; t < count; t++) {
        const at = [next() * size, next() * size];
        const turn = next() * Math.PI;
        for (let k = 0; k < 3; k++) {
          let x = next() * size;
          let y = next() * size;
          if (kind === 'long and thin' || kind === 'nearly edge-on') {
            const along = (next() - 0.5) * 2 * size;
            const across = (next() - 0.5) * (kind === 'long and thin' ? 0.3 : 1e-9);
            x = at[0]! + along * Math.cos(turn) - across * Math.sin(turn);
            y = at[1]! + along * Math.sin(turn) + across * Math.cos(turn);
          } else if (kind === 'level and upright edges') {
            x = k === 1 ? at[0]! : x;
            y = k === 2 ? y : at[1]!;
          } else if (kind === 'smaller than a pixel') {
            x = at[0]! + next() * 0.2;
            y = at[1]! + next() * 0.2;
          }
          positions.push(x, y, kind === 'at the same depth' ? 1 : next() * size);
          normals.push(next() - 0.5, next() - 0.5, next() - 0.5);
        }
      }
      // corners shared at random, as in a real mesh
      const indices = Array.from({ length: count * 3 }, (_, i) => (next() < 0.2 ? Math.floor(next() * count * 3) : i));
      const r = differences({ positions, normals, indices }, 1 + next() * 7);
      expect(r.differ, `${kind}, mesh ${c}`).toBe(0);
      drawn += r.drawn;
    }
    // the comparison is not of empty images
    expect(drawn).toBeGreaterThan(kind === 'nearly edge-on' ? 0 : 1000);
  });

  it('a very wide image, whose triangles rise by a millionth of their length a pixel', () => {
    const mesh = { positions: [0, 0, 0, 1_000_000, 0.4, 1, 0, 1, 2, 1_000_000, 1, 3], normals: Array.from({ length: 4 }, () => [0.1, 0.2, 1]).flat(), indices: [0, 1, 2, 1, 3, 2] };
    const r = differences(mesh, 1);
    expect(r.differ).toBe(0);
    expect(r.drawn).toBeGreaterThan(100_000);
  });
});

describe('needles across a large image', () => {
  it('rounding moves their edges by many pixels, and nothing is lost', () => {
    const next = random(99);
    const positions: number[] = [0, 0, -1, 1900, 0, -1, 0, 1900, -1];
    const tiny = () => (next() - 0.5) * 10 ** (-6 - 4 * next());
    for (let t = 0; t < 3000; t++) {
      // through the middles of the pixels, level, upright or slanted, with two corners almost at one place
      const [dx, dy] = [[1, 0], [0, 1], [1, 1], [1, -1]][t % 4]!;
      const x = Math.floor(next() * 900) + 0.5;
      const y = Math.floor(next() * 900) + (dy! < 0 ? 900.5 : 0.5);
      const long = Math.floor(next() * 900);
      positions.push(x, y, next(), x + dx! * long + tiny(), y + dy! * long + tiny(), next(), x + dx! * long + tiny(), y + dy! * long + tiny(), next());
    }
    const r = differences({ positions, normals: positions.map((_, i) => (i % 3 === 2 ? 1 : 0.1)), indices: positions.slice(0, positions.length / 3).map((_, i) => i) }, 1);
    expect(r.differ).toBe(0);
    expect(r.drawn).toBeGreaterThan(1_000_000);
  });
});

/** The question as it was asked: every point of the line (and the middle of each piece) of every one of the others. */
const plain = (line: readonly number[], others: readonly (readonly number[])[], eps: number): boolean => {
  const near = (x: number, y: number) =>
    others.some((o) => {
      let best = Infinity;
      for (let i = 0; i + 3 < o.length; i += 2) {
        const dx = o[i + 2]! - o[i]!;
        const dy = o[i + 3]! - o[i + 1]!;
        const len2 = dx * dx + dy * dy;
        const s = len2 > 0 ? Math.max(0, Math.min(1, ((x - o[i]!) * dx + (y - o[i + 1]!) * dy) / len2)) : 0;
        best = Math.min(best, Math.hypot(x - (o[i]! + s * dx), y - (o[i + 1]! + s * dy)));
      }
      return best <= eps;
    });
  for (let i = 0; i < line.length; i += 2) {
    if (!near(line[i]!, line[i + 1]!)) return false;
    if (i + 3 < line.length && !near((line[i]! + line[i + 2]!) / 2, (line[i + 1]! + line[i + 3]!) / 2)) return false;
  }
  return true;
};

describe('lines that lie wholly on others', () => {
  it('fuzz: 200 sets of lines, answered as by the plain question', () => {
    const next = random(7);
    const said = { on: 0, off: 0 };
    for (let c = 0; c < 200; c++) {
      const eps = [1e-4, 2e-3, 0.1][c % 3]!;
      const others = Array.from({ length: 1 + Math.floor(next() * 12) }, () => Array.from({ length: 2 * (1 + Math.floor(next() * 5)) }, () => Math.round(next() * 40) / 2));
      const on = lyingOn(others, eps);
      for (let q = 0; q < 10; q++) {
        // a piece of one of the others, moved sideways by about `eps`: just on it, or just off it
        const o = others[Math.floor(next() * others.length)]!;
        const i = 2 * Math.floor(next() * Math.max(1, o.length / 2 - 1));
        const [ax, ay, bx, by] = [o[i]!, o[i + 1]!, o[i + 2] ?? 3, o[i + 3] ?? 3];
        const off = eps * [0, 0.999999, 1.000001, 1.9, 30][q % 5]!;
        const len = Math.hypot(bx - ax, by - ay) || 1;
        const [nx, ny] = [(-(by - ay) / len) * off, ((bx - ax) / len) * off];
        const [s, e] = [next(), next()];
        const line = [ax + s * (bx - ax) + nx, ay + s * (by - ay) + ny, ax + e * (bx - ax) + nx, ay + e * (by - ay) + ny];
        const answer = plain(line, others, eps);
        expect(on(line), `set ${c}, line ${q}`).toBe(answer);
        said[answer ? 'on' : 'off']++;
      }
    }
    expect(said.on).toBeGreaterThan(300);
    expect(said.off).toBeGreaterThan(300);
  });

  it('level and upright lines, and a line of one point', () => {
    const on = lyingOn([[0, 5, 10, 5], [3, 0, 3, 9], [7, 7]], 1e-3);
    expect(on([1, 5.0009, 9, 5.0009])).toBe(true);
    expect(on([1, 5.0011, 9, 5.0011])).toBe(false);
    expect(on([3, 1, 3, 5, 8, 5])).toBe(true); // on one, then on the other
    expect(on([-0.0009, 5, 10.0009, 5])).toBe(true);
    expect(on([7, 7])).toBe(false);
    expect(lyingOn([], 1e-3)([1, 1])).toBe(false);
  });

  it('does not read lines that are far away again for each question', () => {
    let reads = 0;
    const far = Array.from({ length: 500 }, (_, k) => new Proxy([k * 10, 100, k * 10 + 5, 100], { get: (o, p, r) => (reads++, Reflect.get(o, p, r)) }));
    const on = lyingOn(far, 1e-3);
    reads = 0;
    expect(on([0, 0, 4000, 0])).toBe(false);
    expect(reads).toBe(0);
    expect(on([1, 100, 4, 100])).toBe(true);
    expect(reads).toBeGreaterThan(0);
  });
});

describe('real parts', () => {
  it('a plate with holes and a round boss: the shading as it was, seen from three sides', async () => {
    const kernel = await Kernel.load();
    const regen = new Regenerator(kernel, await PlaneGcsSolver.create());
    const depth = (d: string) => ({ type: 'blind' as const, depth: d });
    const part = regen.rebuild(
      build(
        sketch('s1', front, rectangle('r', 0, 0, 60, 40)),
        extrude('plate', 's1', 'boss', depth('4')),
        sketch('s2', front, circle('c', 15, 12, 5), circle('d', 45, 28, 3)),
        extrude('holes', 's2', 'cut', { type: 'throughAll', reverse: true }),
        sketch('s3', front, circle('e', 40, 12, 7)),
        extrude('boss', 's3', 'boss', depth('20')),
      ),
    );
    expect(statuses(part)).toEqual(part.features.map((x) => `${x.id}=ok`));
    for (const [dir, up] of [[[0, 0, -1], [0, 1, 0]], [[-1, -1, -1], [0, 1, 0]], [[-0.3, -1, 0.2], [0, 0, 1]]] as [Vec3, Vec3][]) {
      const view = kernel.projectView(part.body!.shape, { dir, up }, { mesh: true });
      const r = differences(view.mesh!, 6);
      expect(r.differ).toBe(0);
      expect(r.drawn).toBeGreaterThan(10_000);
    }
  });

  it('no hidden line of the locating plate that lies wholly on a seen one is kept, tangent lines among them', async () => {
    const kernel = await Kernel.load();
    const regen = new Regenerator(kernel, await PlaneGcsSolver.create());
    const file = await readPartFile(new Uint8Array(readFileSync(new URL('../golden/locating-plate.3dbx', import.meta.url))));
    const shape = regen.rebuild(file.doc).body!.shape;
    const kept = { hidden: 0, tangentHidden: 0 };
    for (const [dir, up] of [[[0, 0, -1], [0, 1, 0]], [[0, 0, 1], [0, 1, 0]], [[0, -1, 0], [0, 0, -1]], [[-1, 0, 0], [0, 1, 0]], [[-1, -1, -1], [0, 1, 0]]] as [Vec3, Vec3][]) {
      const view = kernel.projectView(shape, { dir, up }, { tolerance: 0.01 }); // lines within 0.02 mm are one
      for (const line of view.hidden) expect(plain(line, view.visible, 0.02)).toBe(false);
      for (const line of view.tangentHidden ?? []) expect(plain(line, [...view.visible, ...(view.tangent ?? [])], 0.02)).toBe(false);
      kept.hidden += view.hidden.length;
      kept.tangentHidden += view.tangentHidden?.length ?? 0;
    }
    expect(kept.hidden).toBeGreaterThan(0);
    expect(kept.tangentHidden).toBeGreaterThan(0);
  });
});
