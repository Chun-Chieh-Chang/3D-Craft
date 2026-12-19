import type { Vec3 } from './schema';

/**
 * What can be measured on a reference mesh (an STL, ADR 0221) without a kernel: its flat regions (a plane), the outlines of those regions (the only edges a mesh
 * has), and the outlines that are circles (a hole, a boss). The page picks with it and the worker measures with it, from the same positions and triangles, so
 * both find the same regions in the same order (ADR 0268).
 */

/**
 * How far a corner may be from the plane of a region and still be in it: this part of the mesh's diagonal, and never less than float32 can tell apart where
 * the corners are (`MESH_FLOAT_STEPS` steps of the largest coordinate). A triangle is in a region by where its corners are, not by its normal: a sliver's normal,
 * from float32 corners, can be off by degrees while the sliver lies in the plane, and one sliver left out would cut a fan of triangles into two regions.
 */
export const MESH_PLANE_DISTANCE = 1e-5;
export const MESH_FLOAT_STEPS = 4;
/** The fewest points an outline needs to be called a circle: a square or a hexagon also has all its corners on one. */
export const MESH_CIRCLE_POINTS = 8;
/** How far the points of an outline may be from the fitted circle: this part of the mesh's diagonal, plus this part of the radius. */
export const MESH_CIRCLE_DISTANCE = 1e-5;
export const MESH_CIRCLE_RADIUS = 1e-4;
/** How far the edges of a straight run may turn from each other (degrees). */
export const MESH_RUN_DEGREES = 0.5;

/** A circle fitted to the points of a closed outline. */
export interface MeshCircle {
  centre: Vec3;
  /** The normal of the region the outline bounds. */
  axis: Vec3;
  radius: number;
  /** How many points it was fitted to. */
  points: number;
  /** The farthest any of them is from the circle (mm). */
  deviation: number;
}

/** An outline of a region: the corners in order, closed or not (a mesh with a hole or a fold can leave an outline open), what it is if it is a circle, and its straight runs. */
export interface MeshLoop {
  vertices: number[];
  closed: boolean;
  circle: MeshCircle | null;
  /** Straight stretches of it (not of a circle): where each starts and ends. */
  runs: { a: Vec3; b: Vec3 }[];
}

/** A flat region: the triangles in it, its normal and middle (area weighted), its area, how far its corners are from its plane at most, and its outlines. */
export interface MeshRegion {
  triangles: number[];
  normal: Vec3;
  point: Vec3;
  area: number;
  flatness: number;
  corners: number;
  loops: MeshLoop[];
}

export interface MeshRegions {
  /** The region of each triangle; −1 for one with no area. */
  regionOf: Int32Array;
  regions: MeshRegion[];
  /** The length of the diagonal of the mesh's box (what the tolerances are parts of). */
  diagonal: number;
}

type V = Vec3;
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: V) => Math.hypot(a[0], a[1], a[2]);
const unit = (a: V): V => {
  const l = norm(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

const cache = new WeakMap<object, MeshRegions>();

/** The regions of a mesh, worked out once for each array of triangles (the same array gives the same answer). */
export function meshRegions(positions: ArrayLike<number>, indices: ArrayLike<number> & object): MeshRegions {
  let found = cache.get(indices);
  if (!found) {
    found = regionsOf(positions, indices);
    cache.set(indices, found);
  }
  return found;
}

function regionsOf(positions: ArrayLike<number>, indices: ArrayLike<number>): MeshRegions {
  const count = Math.floor(indices.length / 3);
  const vertexCount = Math.floor(positions.length / 3);
  const at = (i: number): V => [positions[3 * i]!, positions[3 * i + 1]!, positions[3 * i + 2]!];
  let lo: V = [Infinity, Infinity, Infinity];
  let hi: V = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < vertexCount; i++) {
    const p = at(i);
    lo = [Math.min(lo[0], p[0]), Math.min(lo[1], p[1]), Math.min(lo[2], p[2])];
    hi = [Math.max(hi[0], p[0]), Math.max(hi[1], p[1]), Math.max(hi[2], p[2])];
  }
  const diagonal = vertexCount > 0 ? norm(sub(hi, lo)) : 0;
  const normals: V[] = [];
  const areas = new Float64Array(count);
  for (let t = 0; t < count; t++) {
    const [a, b, c] = [at(indices[3 * t]!), at(indices[3 * t + 1]!), at(indices[3 * t + 2]!)];
    const n = cross(sub(b, a), sub(c, a));
    areas[t] = norm(n) / 2;
    normals.push(unit(n));
  }
  // the triangles on each edge (an edge is its two corners, the smaller first)
  const edgeKey = (a: number, b: number) => (a < b ? a * vertexCount + b : b * vertexCount + a);
  const onEdge = new Map<number, number[]>();
  for (let t = 0; t < count; t++) {
    for (let k = 0; k < 3; k++) {
      const key = edgeKey(indices[3 * t + k]!, indices[3 * t + ((k + 1) % 3)]!);
      const list = onEdge.get(key);
      if (list) list.push(t);
      else onEdge.set(key, [t]);
    }
  }
  const regionOf = new Int32Array(count).fill(-1);
  const largest = Math.max(...lo.map(Math.abs), ...hi.map(Math.abs), 0);
  const distance = Math.max(MESH_PLANE_DISTANCE * diagonal, MESH_FLOAT_STEPS * largest * 2 ** -23);
  const regions: MeshRegion[] = [];
  // the largest triangles first: a region's plane is its first triangle's, and a large one's normal is known well (a sliver's is not)
  const order = Array.from({ length: count }, (_, t) => t).sort((a, b) => areas[b]! - areas[a]! || a - b);
  for (const seed of order) {
    if (regionOf[seed] !== -1 || !(areas[seed]! > 0)) continue;
    const id = regions.length;
    const n0 = normals[seed]!;
    const d0 = dot(n0, at(indices[3 * seed]!));
    const members: number[] = [seed];
    regionOf[seed] = id;
    for (let i = 0; i < members.length; i++) {
      const t = members[i]!;
      for (let k = 0; k < 3; k++) {
        for (const u of onEdge.get(edgeKey(indices[3 * t + k]!, indices[3 * t + ((k + 1) % 3)]!))!) {
          if (regionOf[u] !== -1 || !(areas[u]! > 0)) continue;
          let near = true;
          for (let j = 0; j < 3 && near; j++) near = Math.abs(dot(n0, at(indices[3 * u + j]!)) - d0) <= distance;
          if (!near) continue;
          regionOf[u] = id;
          members.push(u);
        }
      }
    }
    regions.push(regionFrom(members, id));
  }
  return { regionOf, regions, diagonal };

  function regionFrom(members: number[], id: number): MeshRegion {
    let area = 0;
    let n: V = [0, 0, 0];
    let middle: V = [0, 0, 0];
    const first = normals[members[0]!]!;
    for (const t of members) {
      // a triangle turned the other way (a flipped one in the plane) counts the same way as the first
      const w = areas[t]!;
      const s = dot(normals[t]!, first) < 0 ? -w : w;
      area += w;
      n = [n[0] + normals[t]![0] * s, n[1] + normals[t]![1] * s, n[2] + normals[t]![2] * s];
      const [a, b, c] = [at(indices[3 * t]!), at(indices[3 * t + 1]!), at(indices[3 * t + 2]!)];
      middle = [middle[0] + ((a[0] + b[0] + c[0]) / 3) * w, middle[1] + ((a[1] + b[1] + c[1]) / 3) * w, middle[2] + ((a[2] + b[2] + c[2]) / 3) * w];
    }
    const normal = unit(n);
    const point: V = [middle[0] / area, middle[1] / area, middle[2] / area];
    const corners = new Set<number>();
    for (const t of members) for (let k = 0; k < 3; k++) corners.add(indices[3 * t + k]!);
    let flatness = 0;
    for (const v of corners) flatness = Math.max(flatness, Math.abs(dot(normal, sub(at(v), point))));
    // the edges of it that only one of its triangles has: its outlines
    const boundary: [number, number][] = [];
    for (const t of members) {
      for (let k = 0; k < 3; k++) {
        const [a, b] = [indices[3 * t + k]!, indices[3 * t + ((k + 1) % 3)]!];
        const inside = onEdge.get(edgeKey(a, b))!.filter((u) => regionOf[u] === id).length;
        if (inside === 1) boundary.push([a, b]);
      }
    }
    const loops = chain(boundary).map((l) => loopOf(l, normal));
    return { triangles: members, normal, point, area, flatness, corners: corners.size, loops };
  }

  function loopOf(l: { vertices: number[]; closed: boolean }, normal: V): MeshLoop {
    const pts = l.vertices.map(at);
    const circle = l.closed && pts.length >= MESH_CIRCLE_POINTS ? fitCircle(pts, normal, diagonal) : null;
    return { ...l, circle, runs: circle ? [] : runsOf(pts, l.closed) };
  }
}

/**
 * The outlines the boundary edges make, each in order: from the smallest corner not yet used, along an unused edge, until it comes back (closed) or stops
 * (open). Where more than two edges meet at a corner (two outlines touching), the unused one with the smallest far corner is taken: the same every time.
 */
function chain(edges: [number, number][]): { vertices: number[]; closed: boolean }[] {
  const next = new Map<number, { to: number; edge: number }[]>();
  edges.forEach(([a, b], i) => {
    for (const [p, q] of [
      [a, b],
      [b, a],
    ] as const) {
      const list = next.get(p) ?? [];
      list.push({ to: q, edge: i });
      next.set(p, list);
    }
  });
  for (const list of next.values()) list.sort((x, y) => x.to - y.to || x.edge - y.edge);
  const used = new Uint8Array(edges.length);
  const out: { vertices: number[]; closed: boolean }[] = [];
  // open chains first start at an end (a corner with an odd number of edges), so that one is not cut in two
  const odd = (v: number) => next.get(v)!.length % 2;
  const starts = [...next.keys()].sort((a, b) => odd(b) - odd(a) || a - b);
  for (const start of starts) {
    for (;;) {
      const first = next.get(start)!.find((x) => !used[x.edge]);
      if (!first) break;
      const vertices = [start];
      let here = start;
      let step: { to: number; edge: number } | undefined = first;
      while (step) {
        used[step.edge] = 1;
        here = step.to;
        if (here === start) break;
        vertices.push(here);
        step = next.get(here)!.find((x) => !used[x.edge]);
      }
      out.push({ vertices, closed: here === start });
    }
  }
  return out;
}

/** The straight stretches of an outline: consecutive edges that turn less than `MESH_RUN_DEGREES` from the first of them. */
function runsOf(pts: V[], closed: boolean): { a: V; b: V }[] {
  const n = pts.length;
  const edges = closed ? n : n - 1;
  if (edges < 1) return [];
  const dir = (i: number) => unit(sub(pts[(i + 1) % n]!, pts[i % n]!));
  const cosLimit = Math.cos((MESH_RUN_DEGREES * Math.PI) / 180);
  // on a closed outline, begin where a run begins (a turn), so that no run is cut by the start
  let begin = 0;
  if (closed) {
    for (let i = 0; i < n; i++) {
      if (dot(dir((i + n - 1) % n), dir(i)) < cosLimit) {
        begin = i;
        break;
      }
    }
  }
  const runs: { a: V; b: V }[] = [];
  let first = begin;
  let d0 = dir(begin);
  for (let k = 1; k <= edges; k++) {
    const i = (begin + k) % n;
    const end = k === edges;
    if (end || dot(dir(i), d0) < cosLimit) {
      runs.push({ a: pts[first % n]!, b: pts[(begin + k) % n]! });
      first = i;
      d0 = dir(i);
    }
  }
  return runs;
}

/**
 * The circle through points that lie on a plane with normal `normal`: the least-squares circle of their places in the plane (Kåsa), from the points less their
 * middle so that it stays well conditioned. Null when they are not on one circle within MESH_CIRCLE_DISTANCE of the diagonal plus MESH_CIRCLE_RADIUS of the radius.
 */
export function fitCircle(pts: readonly V[], normal: V, diagonal: number): MeshCircle | null {
  const n = unit(normal);
  const helper: V = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = unit(cross(n, helper));
  const w = cross(n, u);
  const mid: V = [0, 0, 0];
  for (const p of pts) for (let k = 0; k < 3; k++) mid[k]! += p[k]! / pts.length;
  const xy = pts.map((p) => {
    const d = sub(p, mid);
    return [dot(d, u), dot(d, w)] as const;
  });
  // minimise Σ (x² + y² + D x + E y + F)²: the normal equations, 3 × 3
  let [sxx, sxy, syy, sx, sy, sxz, syz, sz] = [0, 0, 0, 0, 0, 0, 0, 0];
  for (const [x, y] of xy) {
    const z = x * x + y * y;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sx += x;
    sy += y;
    sxz += x * z;
    syz += y * z;
    sz += z;
  }
  const m = xy.length;
  const solved = solve3(
    [
      [sxx, sxy, sx],
      [sxy, syy, sy],
      [sx, sy, m],
    ],
    [-sxz, -syz, -sz],
  );
  if (!solved) return null;
  const [D, E, F] = solved;
  const cx = -D / 2;
  const cy = -E / 2;
  const r2 = cx * cx + cy * cy - F;
  if (!(r2 > 0)) return null;
  const radius = Math.sqrt(r2);
  let deviation = 0;
  for (const [x, y] of xy) deviation = Math.max(deviation, Math.abs(Math.hypot(x - cx, y - cy) - radius));
  if (!(deviation <= MESH_CIRCLE_DISTANCE * diagonal + MESH_CIRCLE_RADIUS * radius)) return null;
  const centre: V = [mid[0] + u[0] * cx + w[0] * cy, mid[1] + u[1] * cx + w[1] * cy, mid[2] + u[2] * cx + w[2] * cy];
  return { centre, axis: n, radius, points: pts.length, deviation };
}

/** Gaussian elimination with partial pivoting; null for a singular system. */
function solve3(a: number[][], b: number[]): [number, number, number] | null {
  const m = a.map((row, i) => [...row, b[i]!]);
  for (let c = 0; c < 3; c++) {
    let p = c;
    for (let r = c + 1; r < 3; r++) if (Math.abs(m[r]![c]!) > Math.abs(m[p]![c]!)) p = r;
    if (!(Math.abs(m[p]![c]!) > 1e-300)) return null;
    [m[c], m[p]] = [m[p]!, m[c]!];
    for (let r = 0; r < 3; r++) {
      if (r === c) continue;
      const f = m[r]![c]! / m[c]![c]!;
      for (let k = c; k < 4; k++) m[r]![k]! -= f * m[c]![k]!;
    }
  }
  const x = [m[0]![3]! / m[0]![0]!, m[1]![3]! / m[1]![1]!, m[2]![3]! / m[2]![2]!] as [number, number, number];
  return x.every(Number.isFinite) ? x : null;
}

/** What is picked on a mesh: a flat region (by one of its triangles), or a circle (by a triangle of the region and the place of the outline among its loops). */
export type MeshElementRef = { kind: 'plane'; triangle: number } | { kind: 'circle'; triangle: number; loop: number };

/** The plane or circle a reference names, or null when the mesh has no such one (it changed, or the outline is no circle). */
export function meshElement(regions: MeshRegions, ref: MeshElementRef): { region: MeshRegion; circle: MeshCircle | null } | null {
  if (!Number.isInteger(ref.triangle) || ref.triangle < 0 || ref.triangle >= regions.regionOf.length) return null;
  const id = regions.regionOf[ref.triangle]!;
  const region = id >= 0 ? regions.regions[id] : undefined;
  if (!region) return null;
  if (ref.kind === 'plane') return { region, circle: null };
  const circle = region.loops[ref.loop]?.circle ?? null;
  return circle ? { region, circle } : null;
}

/**
 * What the view needs to pick on a mesh (ADR 0268), in the mesh's own frame: the places worth taking (the ends and middles of straight runs of the
 * outlines, except the points of circles and the runs between two of them, the centres of circles), the outlines as segments with the circle each is part of (−1: none), and for each circle what names it.
 */
export interface MeshPicks {
  corners: Float32Array;
  centres: Float32Array;
  middles: Float32Array;
  outline: Float32Array;
  outlineCircle: Int32Array;
  circles: { triangle: number; loop: number }[];
}

export function meshPicks(positions: ArrayLike<number>, indices: ArrayLike<number> & object): MeshPicks {
  const found = meshRegions(positions, indices);
  const corners: number[] = [];
  const centres: number[] = [];
  const middles: number[] = [];
  const outline: number[] = [];
  const outlineCircle: number[] = [];
  const circles: { triangle: number; loop: number }[] = [];
  const at = (v: number) => [positions[3 * v]!, positions[3 * v + 1]!, positions[3 * v + 2]!];
  // the points of a circle are no corners: a hole's wall is facets whose outlines end on the rim, a few pixels apart, and would hide the circle
  const key = (p: ArrayLike<number>) => `${p[0]} ${p[1]} ${p[2]}`;
  const onCircle = new Set<string>();
  for (const region of found.regions) for (const loop of region.loops) if (loop.circle) for (const v of loop.vertices) onCircle.add(key(at(v)));
  found.regions.forEach((region) => {
    const triangle = region.triangles[0];
    if (triangle === undefined) return;
    region.loops.forEach((loop, l) => {
      let circle = -1;
      if (loop.circle) {
        circle = circles.length;
        circles.push({ triangle, loop: l });
        centres.push(...loop.circle.centre);
      }
      for (const run of loop.runs) {
        const [ca, cb] = [onCircle.has(key(run.a)), onCircle.has(key(run.b))];
        if (!ca) corners.push(...run.a);
        if (!cb) corners.push(...run.b);
        if (!(ca && cb)) middles.push((run.a[0] + run.b[0]) / 2, (run.a[1] + run.b[1]) / 2, (run.a[2] + run.b[2]) / 2);
      }
      const n = loop.vertices.length;
      for (let i = 0; i + 1 < n + (loop.closed ? 1 : 0); i++) {
        outline.push(...at(loop.vertices[i]!), ...at(loop.vertices[(i + 1) % n]!));
        outlineCircle.push(circle);
      }
    });
  });
  return { corners: Float32Array.from(corners), centres: Float32Array.from(centres), middles: Float32Array.from(middles), outline: Float32Array.from(outline), outlineCircle: Int32Array.from(outlineCircle), circles };
}
