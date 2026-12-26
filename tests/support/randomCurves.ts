import type { SolvedGeometry, P2 } from '../../packages/sketch/src/types';
import { splinePoint } from '../../packages/sketch/src/interact';

export function rng(seed: number): () => number {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => { s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0; return s / 4294967296; };
}
export type Sketchy = Map<string, SolvedGeometry>;
export const sketchOf = (g: Sketchy) => ({ entities: [...g.keys()].map((id) => ({ id })) });
type Kind = 'line' | 'arc' | 'circle' | 'ellipse' | 'spline' | 'closed';

/** Curves thrown over a 100 mm square, as numbers a test can move: [kind, numbers]. */
export type Shape = [Kind, number[]];
export function randomShapes(seed: number, n: number, kinds: Kind[] = ['line', 'arc', 'circle', 'ellipse', 'spline', 'closed']): Shape[] {
  const r = rng(seed), at = () => 10 + 80 * r();
  return Array.from({ length: n }, (): Shape => {
    const kind = kinds[Math.floor(r() * kinds.length)]!;
    switch (kind) {
      case 'line': return [kind, [at(), at(), at(), at()]];
      case 'arc': return [kind, [at(), at(), 8 + 25 * r(), 6.28 * r(), 1.5 + 4 * r()]];
      case 'circle': return [kind, [at(), at(), 5 + 25 * r()]];
      case 'ellipse': return [kind, [at(), at(), 15 + 20 * r(), 5 + 9 * r(), 3.14 * r()]];
      case 'spline': return [kind, Array.from({ length: 2 * (3 + Math.floor(3 * r())) }, at)];
      case 'closed': { const [x, y, m] = [at(), at(), 4 + Math.floor(3 * r())]; return [kind, Array.from({ length: m }, (_, i) => { const a = (6.2832 * i) / m, d = 10 + 15 * r(); return [x + d * Math.cos(a), y + d * Math.sin(a)]; }).flat()]; }
    }
  });
}
export function geometryOf(shapes: Shape[]): Sketchy {
  const out: Sketchy = new Map();
  shapes.forEach(([kind, v], i) => {
    const id = `c${i}`, base = { construction: false }, pts = (): P2[] => Array.from({ length: v.length / 2 }, (_, k) => [v[2 * k]!, v[2 * k + 1]!]);
    if (kind === 'line') out.set(id, { ...base, type: 'line', p1: `${id}a`, p2: `${id}b`, a: [v[0]!, v[1]!], b: [v[2]!, v[3]!] } as SolvedGeometry);
    else if (kind === 'arc') out.set(id, { ...base, type: 'arc', center: `${id}c`, start: `${id}a`, end: `${id}b`, c: [v[0]!, v[1]!], r: v[2]!, a0: v[3]!, a1: v[3]! + v[4]! } as SolvedGeometry);
    else if (kind === 'circle') out.set(id, { ...base, type: 'circle', center: `${id}c`, c: [v[0]!, v[1]!], r: v[2]! } as SolvedGeometry);
    else if (kind === 'ellipse') out.set(id, { ...base, type: 'ellipse', center: `${id}c`, c: [v[0]!, v[1]!], majorRadius: v[2]!, minorRadius: v[3]!, angle: v[4]! } as SolvedGeometry);
    else out.set(id, { ...base, type: 'spline', points: pts(), pointIds: pts().map((_, k) => `${id}p${k}`), closed: kind === 'closed' } as SolvedGeometry);
  });
  return out;
}
/** Points along a curve by its own definition, not by the code under test. */
export function trace(g: SolvedGeometry, n = 2000): P2[] {
  const at = (f: (k: number) => P2) => Array.from({ length: n + 1 }, (_, i) => f(i / n));
  switch (g.type) {
    case 'line': return at((k) => [g.a[0] + (g.b[0] - g.a[0]) * k, g.a[1] + (g.b[1] - g.a[1]) * k]);
    case 'arc': return at((k) => { const a = g.a0 + (g.a1 - g.a0) * k; return [g.c[0] + g.r * Math.cos(a), g.c[1] + g.r * Math.sin(a)]; });
    case 'circle': return at((k) => [g.c[0] + g.r * Math.cos(6.283185307179586 * k), g.c[1] + g.r * Math.sin(6.283185307179586 * k)]);
    case 'ellipse': return at((k) => { const t = 6.283185307179586 * k, [x, y] = [g.majorRadius * Math.cos(t), g.minorRadius * Math.sin(t)]; return [g.c[0] + x * Math.cos(g.angle) - y * Math.sin(g.angle), g.c[1] + x * Math.sin(g.angle) + y * Math.cos(g.angle)]; });
    case 'spline': { const end = g.bezier || g.nurbs ? 1 : g.closed ? g.points.length : g.points.length - 1; return at((k) => splinePoint(g, end * k)); }
    default: return [];
  }
}
export const within = (ps: P2[], p: P2): boolean => {
  let w = false;
  for (let i = 0, j = ps.length - 1; i < ps.length; j = i++) { const [a, b] = [ps[i]!, ps[j]!]; if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) w = !w; }
  return w;
};
