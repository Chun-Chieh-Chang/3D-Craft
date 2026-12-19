import type { Frame, Region, Segment } from './kernel';

/**
 * How little a sweep may hold before it is said to have folded over itself. OCCT calls a profile swept round a very sharp turn "valid" although the solid overlaps
 * itself (6 × 4 along 20 and then back 158°: 240 mm³ where the length of the path says about 738), so the kernel measures the result as it does for an offset surface.
 *
 * Pappus: a profile swept without overlap holds its area times the length its centroid travels. The centroid is `d` from where the path starts, so on a path that turns
 * through `turn` radians in all it travels at least `length − d · turn`; below `FLOOR` of that the solid has been folded over.
 */
const FLOOR = 0.7;
type P2 = [number, number];

const angleOf = (c: P2, p: P2) => Math.atan2(p[1] - c[1], p[0] - c[0]);
const TAU = 2 * Math.PI;
/** The way round an arc, in radians (0, 2π]. */
function sweepAngle(g: Extract<Segment, { kind: 'arc' }>): number {
  const a = angleOf(g.c, g.from);
  const b = angleOf(g.c, g.to);
  const d = g.ccw ? b - a : a - b;
  return ((d % TAU) + TAU) % TAU || TAU;
}

/** The points of a loop of segments, in order round it (a segment stored the other way round is turned). */
export function loopPoints(loop: readonly Segment[]): P2[] {
  const pts: P2[] = [];
  for (const g of loop) {
    let run: P2[];
    if (g.kind === 'line') run = [g.a, g.b];
    else if (g.kind === 'circle') run = Array.from({ length: 64 }, (_, i) => [g.c[0] + g.r * Math.cos((i * TAU) / 64), g.c[1] + g.r * Math.sin((i * TAU) / 64)] as P2);
    else if (g.kind === 'ellipse') {
      const cosA = Math.cos(g.angle);
      const sinA = Math.sin(g.angle);
      run = Array.from({ length: 64 }, (_, i) => {
        const u = (i * TAU) / 64;
        const x = g.rx * Math.cos(u);
        const y = g.ry * Math.sin(u);
        return [g.c[0] + x * cosA - y * sinA, g.c[1] + x * sinA + y * cosA] as P2;
      });
    } else if (g.kind === 'spline') {
      run = g.points;
    } else {
      const a0 = angleOf(g.c, g.from);
      const sweep = sweepAngle(g) * (g.ccw ? 1 : -1);
      run = Array.from({ length: 33 }, (_, i) => [g.c[0] + g.r * Math.cos(a0 + (sweep * i) / 32), g.c[1] + g.r * Math.sin(a0 + (sweep * i) / 32)] as P2);
    }
    const end = pts[pts.length - 1];
    if (end && Math.hypot(run[0]![0] - end[0], run[0]![1] - end[1]) > Math.hypot(run[run.length - 1]![0] - end[0], run[run.length - 1]![1] - end[1])) run.reverse();
    pts.push(...(end ? run.slice(1) : run));
  }
  return pts;
}

/** Signed area and centroid (times the area) of a polygon. */
function polygon(pts: readonly P2[]): { area: number; cx: number; cy: number } {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    const cross = p[0] * q[1] - q[0] * p[1];
    area += cross / 2;
    cx += ((p[0] + q[0]) * cross) / 6;
    cy += ((p[1] + q[1]) * cross) / 6;
  }
  return { area, cx, cy };
}

const lengthOf = (g: Segment): number =>
  g.kind === 'line'
    ? Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1])
    : g.kind === 'arc'
      ? g.r * sweepAngle(g)
      : g.kind === 'circle'
        ? TAU * g.r
        : g.kind === 'ellipse'
          ? Math.PI * (3 * (g.rx + g.ry) - Math.sqrt((3 * g.rx + g.ry) * (g.rx + 3 * g.ry)))
          : g.points.reduce((acc, p, i, arr) => (i === 0 ? 0 : acc + Math.hypot(p[0] - arr[i - 1]![0], p[1] - arr[i - 1]![1])), 0);

/** The direction the path leaves a segment (end = true) or enters it (end = false). */
function tangent(g: Segment, end: boolean): P2 {
  if (g.kind === 'line') return [g.b[0] - g.a[0], g.b[1] - g.a[1]];
  if (g.kind === 'circle' || g.kind === 'ellipse') return [1, 0];
  if (g.kind === 'spline') {
    if (g.points.length < 2) return [1, 0];
    const pA = end ? g.points[g.points.length - 2]! : g.points[0]!;
    const pB = end ? g.points[g.points.length - 1]! : g.points[1]!;
    return [pB[0] - pA[0], pB[1] - pA[1]];
  }
  const p = end ? g.to : g.from;
  const r: P2 = [p[0] - g.c[0], p[1] - g.c[1]];
  return g.ccw ? [-r[1], r[0]] : [r[1], -r[0]];
}

const start3 = (f: Frame, p: P2): [number, number, number] => [f.origin[0] + f.xDir[0] * p[0] + f.yDir[0] * p[1], f.origin[1] + f.xDir[1] * p[0] + f.yDir[1] * p[1], f.origin[2] + f.xDir[2] * p[0] + f.yDir[2] * p[1]];

/**
 * The least volume (mm³) the sweep of these regions along this path (first segment first) may hold, and the profile area it comes from: 0.7 × area ×
 * cos θ × (length − centroid distance × turning), θ being the angle between the profile's normal and the path where it starts.
 */
export function sweepVolumeFloor(profile: Frame, regions: readonly Region[], pathFrame: Frame, path: readonly Segment[]): { floor: number; area: number } {
  const { area, centroid } = profileArea(profile, regions);
  if (!(area > 1e-12)) return { floor: 0, area: 0 };
  const first = path[0]!;
  const from = start3(pathFrame, first.kind === 'line' ? first.a : first.kind === 'arc' ? first.from : first.kind === 'spline' ? first.points[0]! : first.c);
  const d = Math.hypot(centroid[0] - from[0], centroid[1] - from[1], centroid[2] - from[2]);
  let length = 0;
  let turn = 0;
  path.forEach((g, i) => {
    length += lengthOf(g);
    if (g.kind === 'arc') turn += sweepAngle(g);
    const next = path[i + 1];
    if (next) {
      const a = tangent(g, true);
      const b = tangent(next, false);
      turn += Math.abs(Math.atan2(a[0] * b[1] - a[1] * b[0], a[0] * b[0] + a[1] * b[1]));
    }
  });
  // a profile not square to the path where it starts keeps its angle θ and sweeps cos θ of a square one (a slanted prism): the floor takes the same cos θ
  const t2 = tangent(first, false);
  const t3: P3 = [pathFrame.xDir[0] * t2[0] + pathFrame.yDir[0] * t2[1], pathFrame.xDir[1] * t2[0] + pathFrame.yDir[1] * t2[1], pathFrame.xDir[2] * t2[0] + pathFrame.yDir[2] * t2[1]];
  const n = profile.normal;
  const lt = Math.hypot(t3[0], t3[1], t3[2]) * Math.hypot(n[0], n[1], n[2]);
  const cos = lt > 0 ? Math.abs(n[0] * t3[0] + n[1] * t3[1] + n[2] * t3[2]) / lt : 1;
  return { floor: FLOOR * area * cos * Math.max(0, length - d * turn), area };
}

type P3 = [number, number, number];

/**
 * The same floor along a curve in space given as points along it, first to last (ADR 0269): its length and how far it turns in all are those of the line
 * through the points. A line through points on a curve is no longer than the curve and turns no further (Fenchel), so the length is a little short and the
 * floor a little low there, while the turning is a little short and the floor a little high: with enough points both are far inside the 0.7.
 * A profile that is not square to the curve where it starts keeps its angle θ to it, and sweeps cos θ of what a square one would (a slanted cylinder):
 * the floor is taken down by the same cos θ.
 */
export function sweepCurveVolumeFloor(profile: Frame, regions: readonly Region[], points: readonly P3[]): { floor: number; area: number; length: number; turn: number } {
  const { area, centroid } = profileArea(profile, regions);
  let length = 0;
  let turn = 0;
  let prev: P3 | null = null;
  let cos = 1;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const v: P3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(v[0], v[1], v[2]);
    if (!(l > 0)) continue;
    length += l;
    if (prev) {
      const c = (prev[0] * v[0] + prev[1] * v[1] + prev[2] * v[2]) / l;
      turn += Math.acos(Math.max(-1, Math.min(1, c)));
    } else {
      const n = profile.normal;
      cos = Math.abs(n[0] * v[0] + n[1] * v[1] + n[2] * v[2]) / (l * Math.hypot(n[0], n[1], n[2]));
    }
    prev = [v[0] / l, v[1] / l, v[2] / l];
  }
  if (!(area > 1e-12) || points.length === 0) return { floor: 0, area: 0, length, turn };
  const from = points[0]!;
  const d = Math.hypot(centroid[0] - from[0], centroid[1] - from[1], centroid[2] - from[2]);
  return { floor: FLOOR * area * cos * Math.max(0, length - d * turn), area, length, turn };
}

/**
 * Edges given by their two ends, joined where ends are within `tol` of each other (ADR 0269). `runs`: how many separate runs there are; `closed`: the one
 * run comes back to where it starts; `order`: the edges of the first run from one free end to the other, and which are walked last end first. A point where
 * three or more edges meet is a fork, not a run: it counts as a run more than one, so a fork is refused as a second run would be.
 */
export function chainEnds(ends: readonly (readonly [P3, P3])[], tol: number): { runs: number; closed: boolean; order: { edge: number; flip: boolean }[] } {
  // the points the ends are, each end given the first point it is within tol of
  const points: P3[] = [];
  const pointOf = (p: P3) => {
    const at = points.findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) <= tol);
    if (at >= 0) return at;
    points.push(p);
    return points.length - 1;
  };
  const edges = ends.map(([a, b]) => [pointOf(a), pointOf(b)] as [number, number]);
  const at = points.map(() => [] as number[]);
  // how many edge ends each point is (an edge that comes back to where it starts is two ends of one point)
  const degree = points.map(() => 0);
  edges.forEach(([a, b], i) => {
    at[a]!.push(i);
    if (b !== a) at[b]!.push(i);
    degree[a]!++;
    degree[b]!++;
  });
  // runs: the pieces the edges fall into, joined through shared points
  const piece = edges.map(() => -1);
  let runs = 0;
  for (let i = 0; i < edges.length; i++) {
    if (piece[i]! >= 0) continue;
    const stack = [i];
    piece[i] = runs;
    while (stack.length) {
      const e = stack.pop()!;
      for (const p of edges[e]!) for (const n of at[p]!) if (piece[n]! < 0) (piece[n] = runs), stack.push(n);
    }
    runs++;
  }
  const forks = degree.filter((n) => n > 2).length;
  if (runs !== 1 || forks > 0) return { runs: runs + forks, closed: false, order: [] };
  const free = degree.findIndex((n) => n === 1);
  const closed = free < 0;
  const order: { edge: number; flip: boolean }[] = [];
  const used = new Set<number>();
  let p = closed ? edges[0]![0] : free;
  for (;;) {
    const e = at[p]!.find((n) => !used.has(n));
    if (e === undefined) break;
    used.add(e);
    const flip = edges[e]![0] !== p;
    order.push({ edge: e, flip });
    p = flip ? edges[e]![0] : edges[e]![1];
  }
  return { runs: 1, closed, order };
}

/** The area of the regions (holes taken off) and where its centroid is in space. */
function profileArea(profile: Frame, regions: readonly Region[]): { area: number; centroid: P3 } {
  let area = 0;
  let cx = 0;
  let cy = 0;
  for (const r of regions) {
    const outer = polygon(loopPoints(r.outer));
    const sign = Math.sign(outer.area) || 1;
    area += Math.abs(outer.area);
    cx += outer.cx * sign;
    cy += outer.cy * sign;
    for (const h of r.holes) {
      const hole = polygon(loopPoints(h));
      const hs = Math.sign(hole.area) || 1;
      area -= Math.abs(hole.area);
      cx -= hole.cx * hs;
      cy -= hole.cy * hs;
    }
  }
  if (!(area > 1e-12)) return { area: 0, centroid: [0, 0, 0] };
  return { area, centroid: start3(profile, [cx / area, cy / area]) };
}
