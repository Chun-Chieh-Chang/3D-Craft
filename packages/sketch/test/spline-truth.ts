import type { P2, SolvedGeometry } from '../src/types';

type Spline = Extract<SolvedGeometry, { type: 'spline' }>;

/** The curve worked out apart from the product: Cox–de Boor basis functions; a curve through its points by its Hermite form. */
function basis(U: number[], i: number, p: number, u: number): number {
  if (p === 0) return (U[i]! <= u && u < U[i + 1]!) || (u === U.at(-1) && U[i]! < u && U[i + 1] === u) ? 1 : 0;
  const a = U[i + p]! - U[i]!, b = U[i + p + 1]! - U[i + 1]!;
  return (a > 0 ? ((u - U[i]!) / a) * basis(U, i, p - 1, u) : 0) + (b > 0 ? ((U[i + p + 1]! - u) / b) * basis(U, i + 1, p - 1, u) : 0);
}
/** `t` from 0 to 1 over the whole curve. */
export function truth(g: Spline, t: number): P2 {
  const n = g.points.length;
  if (g.bezier || g.nurbs) {
    const p = g.nurbs?.degree ?? n - 1, U = g.nurbs ? g.nurbs.knots.flatMap((k, i) => Array<number>(g.nurbs!.mults[i]!).fill(k)) : [...Array<number>(n).fill(0), ...Array<number>(n).fill(1)];
    const u = t >= 1 ? U.at(-1)! : U[0]! + t * (U.at(-1)! - U[0]!);
    let [x, y, w] = [0, 0, 0];
    g.points.forEach((q, i) => { const b = basis(U, i, p, u) * (g.nurbs?.weights?.[i] ?? 1); x += b * q[0]; y += b * q[1]; w += b; });
    return [x / w, y / w];
  }
  const spans = g.closed ? n : n - 1, s = Math.min(spans - 1, Math.floor(t * spans)), v = t * spans - s;
  const P = (i: number): P2 => (g.closed ? g.points[(i + n) % n]! : i < 0 ? [2 * g.points[0]![0] - g.points[1]![0], 2 * g.points[0]![1] - g.points[1]![1]] : i >= n ? [2 * g.points[n - 1]![0] - g.points[n - 2]![0], 2 * g.points[n - 1]![1] - g.points[n - 2]![1]] : g.points[i]!);
  const h = (c: 0 | 1) => { const [a, b, d, e] = [P(s - 1)[c], P(s)[c], P(s + 1)[c], P(s + 2)[c]]; const [m, k] = [(d - a) / 2, (e - b) / 2]; return (2 * v ** 3 - 3 * v ** 2 + 1) * b + (v ** 3 - 2 * v ** 2 + v) * m + (-2 * v ** 3 + 3 * v ** 2) * d + (v ** 3 - v ** 2) * k; };
  return [h(0), h(1)];
}
