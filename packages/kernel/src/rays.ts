/**
 * Rays against a triangle mesh (Phase 6-2, E3.3): a bounding-volume tree over the triangles and an "is anything in the way" test. The brute-force test of the 6-0 validation is
 * O(N²) over a mesh and does for a few hundred triangles; a real part has 10⁴ to 10⁵, so the triangles are put in a tree (split at the median of their centres along the
 * longest side, four to a leaf) and a ray visits only the boxes it crosses.
 */

export interface Bvh {
  /** xyz of the three corners of triangle i at 9 i. */
  readonly corners: Float64Array;
  /** The triangles in the order the leaves hold them (their numbers in the mesh). */
  readonly order: Int32Array;
  /** Per node: min xyz then max xyz. */
  readonly bounds: Float64Array;
  /** Per node: the left and the right child of an inner node, −1 for a leaf. */
  readonly left: Int32Array;
  readonly right: Int32Array;
  /** Per node: for a leaf the first position in `order` and how many triangles. */
  readonly start: Int32Array;
  readonly count: Int32Array;
  readonly nodes: number;
}

const LEAF = 4;

/** The tree of the triangles `indices` (three vertex numbers each) of `positions` (xyz per vertex). */
export function buildBvh(positions: ArrayLike<number>, indices: ArrayLike<number>): Bvh {
  const n = Math.floor(indices.length / 3);
  const corners = new Float64Array(9 * n);
  const centre = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 3; k++) {
      const v = indices[3 * i + k]!;
      for (let a = 0; a < 3; a++) {
        const x = positions[3 * v + a]!;
        corners[9 * i + 3 * k + a] = x;
        centre[3 * i + a] = centre[3 * i + a]! + x / 3;
      }
    }
  }
  const order = new Int32Array(n);
  for (let i = 0; i < n; i++) order[i] = i;
  // a leaf holds at least one triangle and an inner node splits at the middle, so there are fewer than 2 n nodes
  const cap = Math.max(1, 2 * n);
  const bounds = new Float64Array(6 * cap);
  const left = new Int32Array(cap).fill(-1);
  const right = new Int32Array(cap).fill(-1);
  const start = new Int32Array(cap);
  const count = new Int32Array(cap);
  let nodes = 0;

  const build = (from: number, to: number): number => {
    const node = nodes++;
    const lo = [Infinity, Infinity, Infinity];
    const hi = [-Infinity, -Infinity, -Infinity];
    const clo = [Infinity, Infinity, Infinity];
    const chi = [-Infinity, -Infinity, -Infinity];
    for (let p = from; p < to; p++) {
      const t = order[p]!;
      for (let a = 0; a < 3; a++) {
        for (let k = 0; k < 3; k++) {
          const x = corners[9 * t + 3 * k + a]!;
          if (x < lo[a]!) lo[a] = x;
          if (x > hi[a]!) hi[a] = x;
        }
        const c = centre[3 * t + a]!;
        if (c < clo[a]!) clo[a] = c;
        if (c > chi[a]!) chi[a] = c;
      }
    }
    bounds.set([...lo, ...hi], 6 * node);
    if (to - from <= LEAF) {
      start[node] = from;
      count[node] = to - from;
      return node;
    }
    const sides = [chi[0]! - clo[0]!, chi[1]! - clo[1]!, chi[2]! - clo[2]!];
    const axis = sides[0]! >= sides[1]! && sides[0]! >= sides[2]! ? 0 : sides[1]! >= sides[2]! ? 1 : 2;
    const sorted = Array.from(order.subarray(from, to)).sort((a, b) => centre[3 * a + axis]! - centre[3 * b + axis]!);
    order.set(sorted, from);
    const mid = (from + to) >> 1;
    left[node] = build(from, mid);
    right[node] = build(mid, to);
    return node;
  };
  if (n > 0) build(0, n);
  return { corners, order, bounds, left, right, start, count, nodes };
}

/**
 * Whether the ray from `o` along the unit vector `d` meets a triangle other than `skip` (a triangle's number in the mesh, or −1): the first hit is enough.
 * The boxes the ray crosses are visited (a stack, the nearer child last so it comes first); in a leaf, Möller–Trumbore against each triangle. A hit has to be
 * farther than `tmin` along the ray.
 */
export function anyHit(bvh: Bvh, o: readonly [number, number, number], d: readonly [number, number, number], skip = -1, tmin = 1e-9): boolean {
  if (bvh.nodes === 0) return false;
  const inv = [d[0] === 0 ? Infinity : 1 / d[0], d[1] === 0 ? Infinity : 1 / d[1], d[2] === 0 ? Infinity : 1 / d[2]];
  const c = bvh.corners;
  const stack = [0];
  while (stack.length > 0) {
    const node = stack.pop()!;
    // the slab test: the ray's parameter range inside the box
    let t0 = tmin;
    let t1 = Infinity;
    let miss = false;
    for (let a = 0; a < 3; a++) {
      const lo = bvh.bounds[6 * node + a]!;
      const hi = bvh.bounds[6 * node + 3 + a]!;
      const da = d[a]!;
      const oa = o[a]!;
      if (da === 0) {
        if (oa < lo - 1e-9 || oa > hi + 1e-9) {
          miss = true;
          break;
        }
        continue;
      }
      let ta = (lo - oa) * inv[a]!;
      let tb = (hi - oa) * inv[a]!;
      if (ta > tb) [ta, tb] = [tb, ta];
      if (ta > t0) t0 = ta;
      if (tb < t1) t1 = tb;
      if (t0 > t1 + 1e-9) {
        miss = true;
        break;
      }
    }
    if (miss) continue;
    if (bvh.left[node]! >= 0) {
      stack.push(bvh.right[node]!, bvh.left[node]!);
      continue;
    }
    for (let p = bvh.start[node]!; p < bvh.start[node]! + bvh.count[node]!; p++) {
      const t = bvh.order[p]!;
      if (t === skip) continue;
      const b = 9 * t;
      const e1x = c[b + 3]! - c[b]!, e1y = c[b + 4]! - c[b + 1]!, e1z = c[b + 5]! - c[b + 2]!;
      const e2x = c[b + 6]! - c[b]!, e2y = c[b + 7]! - c[b + 1]!, e2z = c[b + 8]! - c[b + 2]!;
      const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-14) continue;
      const idet = 1 / det;
      const sx = o[0] - c[b]!, sy = o[1] - c[b + 1]!, sz = o[2] - c[b + 2]!;
      const u = (sx * px + sy * py + sz * pz) * idet;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (d[0] * qx + d[1] * qy + d[2] * qz) * idet;
      if (v < -1e-9 || u + v > 1 + 1e-9) continue;
      if ((e2x * qx + e2y * qy + e2z * qz) * idet > tmin) return true;
    }
  }
  return false;
}

/** Where the ray enters the box of `node` (its parameter, at least `tmin`), or Infinity when it misses the box or leaves it before `tmax`. */
function entry(bvh: Bvh, node: number, o: readonly number[], d: readonly number[], inv: readonly number[], tmin: number, tmax: number): number {
  let t0 = tmin;
  let t1 = tmax;
  for (let a = 0; a < 3; a++) {
    const lo = bvh.bounds[6 * node + a]!;
    const hi = bvh.bounds[6 * node + 3 + a]!;
    const da = d[a]!;
    const oa = o[a]!;
    if (da === 0) {
      if (oa < lo - 1e-9 || oa > hi + 1e-9) return Infinity;
      continue;
    }
    let ta = (lo - oa) * inv[a]!;
    let tb = (hi - oa) * inv[a]!;
    if (ta > tb) [ta, tb] = [tb, ta];
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1 + 1e-9) return Infinity;
  }
  return t0;
}

/**
 * The nearest triangle other than `skip` that the ray from `o` along the unit vector `d` meets (thickness analysis, E3.5: the surface on the other side of the wall): how
 * far along the ray it is, and its number in the mesh; Infinity and −1 when it meets none. A box is visited only if the ray enters it before the nearest hit found so far,
 * the nearer child first.
 */
export function nearestHitAt(bvh: Bvh, o: readonly [number, number, number], d: readonly [number, number, number], skip = -1, tmin = 1e-9): { distance: number; triangle: number } {
  if (bvh.nodes === 0) return { distance: Infinity, triangle: -1 };
  const inv = [d[0] === 0 ? Infinity : 1 / d[0], d[1] === 0 ? Infinity : 1 / d[1], d[2] === 0 ? Infinity : 1 / d[2]];
  const c = bvh.corners;
  let best = Infinity;
  let at = -1;
  const stack = [0];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (entry(bvh, node, o, d, inv, tmin, best) === Infinity) continue;
    if (bvh.left[node]! >= 0) {
      const l = bvh.left[node]!;
      const r = bvh.right[node]!;
      // the farther child goes in first, so the nearer one comes out first
      if (entry(bvh, l, o, d, inv, tmin, best) <= entry(bvh, r, o, d, inv, tmin, best)) stack.push(r, l);
      else stack.push(l, r);
      continue;
    }
    for (let p = bvh.start[node]!; p < bvh.start[node]! + bvh.count[node]!; p++) {
      const t = bvh.order[p]!;
      if (t === skip) continue;
      const b = 9 * t;
      const e1x = c[b + 3]! - c[b]!, e1y = c[b + 4]! - c[b + 1]!, e1z = c[b + 5]! - c[b + 2]!;
      const e2x = c[b + 6]! - c[b]!, e2y = c[b + 7]! - c[b + 1]!, e2z = c[b + 8]! - c[b + 2]!;
      const px = d[1] * e2z - d[2] * e2y, py = d[2] * e2x - d[0] * e2z, pz = d[0] * e2y - d[1] * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-14) continue;
      const idet = 1 / det;
      const sx = o[0] - c[b]!, sy = o[1] - c[b + 1]!, sz = o[2] - c[b + 2]!;
      const u = (sx * px + sy * py + sz * pz) * idet;
      if (u < -1e-9 || u > 1 + 1e-9) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (d[0] * qx + d[1] * qy + d[2] * qz) * idet;
      if (v < -1e-9 || u + v > 1 + 1e-9) continue;
      const dist = (e2x * qx + e2y * qy + e2z * qz) * idet;
      if (dist > tmin && dist < best) {
        best = dist;
        at = t;
      }
    }
  }
  return { distance: best, triangle: at };
}

/** How far along the ray the nearest triangle other than `skip` is, or Infinity when it meets none (see `nearestHitAt`). */
export function nearestHit(bvh: Bvh, o: readonly [number, number, number], d: readonly [number, number, number], skip = -1, tmin = 1e-9): number {
  return nearestHitAt(bvh, o, d, skip, tmin).distance;
}

/** The outward unit normal of triangle `t` of the mesh (the winding of the mesh is outward). */
export function triangleNormal(bvh: Bvh, t: number): [number, number, number] {
  const c = bvh.corners;
  const b = 9 * t;
  const e1 = [c[b + 3]! - c[b]!, c[b + 4]! - c[b + 1]!, c[b + 5]! - c[b + 2]!];
  const e2 = [c[b + 6]! - c[b]!, c[b + 7]! - c[b + 1]!, c[b + 8]! - c[b + 2]!];
  const n = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
  const len = Math.hypot(n[0]!, n[1]!, n[2]!) || 1;
  return [n[0]! / len, n[1]! / len, n[2]! / len];
}

/**
 * Watertight-mesh BVH augmented with a per-triangle surface safety margin (ADR 0267).
 * Points closer than `triMargin[t]` to any triangle `t`, or whose skewed rays graze edges/vertices
 * or disagree on parity, return `'uncertain'` so callers fall back to exact B-Rep classification.
 */
export interface SolidMeshBvh {
  readonly bvh: Bvh;
  readonly triMargin: Float64Array;
  readonly nodeMaxMargin: Float64Array;
}

/** Builds a certified point-in-solid BVH with per-triangle safety margins. */
export function buildSolidMeshBvh(
  positions: ArrayLike<number>,
  indices: ArrayLike<number>,
  triMargin: ArrayLike<number>,
): SolidMeshBvh {
  const bvh = buildBvh(positions, indices);
  const margins = Float64Array.from(triMargin);
  const nodeMaxMargin = new Float64Array(bvh.nodes);
  // Pre-order indices in `buildBvh` guarantee children always have higher node indices than parents.
  for (let node = bvh.nodes - 1; node >= 0; node--) {
    const l = bvh.left[node]!;
    if (l < 0) {
      let max = 0;
      const end = bvh.start[node]! + bvh.count[node]!;
      for (let p = bvh.start[node]!; p < end; p++) {
        const m = margins[bvh.order[p]!] ?? 0;
        if (m > max) max = m;
      }
      nodeMaxMargin[node] = max;
    } else {
      const ml = nodeMaxMargin[l]!;
      const mr = nodeMaxMargin[bvh.right[node]!]!;
      nodeMaxMargin[node] = ml > mr ? ml : mr;
    }
  }
  return { bvh, triMargin: margins, nodeMaxMargin };
}

function pointBoxDistSq(px: number, py: number, pz: number, bounds: Float64Array, node: number): number {
  const o = 6 * node;
  let d2 = 0;
  const x0 = bounds[o]!, x1 = bounds[o + 3]!;
  if (px < x0) d2 += (x0 - px) * (x0 - px);
  else if (px > x1) d2 += (px - x1) * (px - x1);
  const y0 = bounds[o + 1]!, y1 = bounds[o + 4]!;
  if (py < y0) d2 += (y0 - py) * (y0 - py);
  else if (py > y1) d2 += (py - y1) * (py - y1);
  const z0 = bounds[o + 2]!, z1 = bounds[o + 5]!;
  if (pz < z0) d2 += (z0 - pz) * (z0 - pz);
  else if (pz > z1) d2 += (pz - z1) * (pz - z1);
  return d2;
}

function pointTriangleDistSq(px: number, py: number, pz: number, c: Float64Array, b: number): number {
  const ax = c[b]!, ay = c[b + 1]!, az = c[b + 2]!;
  const bx = c[b + 3]!, by = c[b + 4]!, bz = c[b + 5]!;
  const cx = c[b + 6]!, cy = c[b + 7]!, cz = c[b + 8]!;
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const denom = d1 - d3;
    const v = denom > 0 ? d1 / denom : 0;
    const dx = px - (ax + v * abx), dy = py - (ay + v * aby), dz = pz - (az + v * abz);
    return dx * dx + dy * dy + dz * dz;
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const denom = d2 - d6;
    const w = denom > 0 ? d2 / denom : 0;
    const dx = px - (ax + w * acx), dy = py - (ay + w * acy), dz = pz - (az + w * acz);
    return dx * dx + dy * dy + dz * dz;
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const denom = (d4 - d3) + (d5 - d6);
    const w = denom > 0 ? (d4 - d3) / denom : 0;
    const dx = px - (bx + w * (cx - bx)), dy = py - (by + w * (cy - by)), dz = pz - (bz + w * (cz - bz));
    return dx * dx + dy * dy + dz * dz;
  }

  const sum = va + vb + vc;
  if (!(sum > 0)) return apx * apx + apy * apy + apz * apz;
  const invSum = 1 / sum;
  const v = vb * invSum;
  const w = vc * invSum;
  const dx = px - (ax + abx * v + acx * w);
  const dy = py - (ay + aby * v + acy * w);
  const dz = pz - (az + abz * v + acz * w);
  return dx * dx + dy * dy + dz * dz;
}

function pointWithinMargin(solid: SolidMeshBvh, p: readonly [number, number, number]): boolean {
  const { bvh, triMargin, nodeMaxMargin } = solid;
  const px = p[0], py = p[1], pz = p[2];
  const c = bvh.corners;
  const stack = [0];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const maxM = nodeMaxMargin[node]!;
    if (pointBoxDistSq(px, py, pz, bvh.bounds, node) > maxM * maxM) continue;
    const l = bvh.left[node]!;
    if (l >= 0) {
      stack.push(bvh.right[node]!, l);
      continue;
    }
    const end = bvh.start[node]! + bvh.count[node]!;
    for (let k = bvh.start[node]!; k < end; k++) {
      const t = bvh.order[k]!;
      const m = triMargin[t]!;
      if (pointTriangleDistSq(px, py, pz, c, 9 * t) <= m * m) return true;
    }
  }
  return false;
}

function rayHitsAabb(
  ox: number, oy: number, oz: number,
  dx: number, dy: number, dz: number,
  ix: number, iy: number, iz: number,
  x0: number, y0: number, z0: number,
  x1: number, y1: number, z1: number,
): boolean {
  let t0 = 1e-9;
  let t1 = Infinity;
  if (dx === 0) {
    if (ox < x0 - 1e-9 || ox > x1 + 1e-9) return false;
  } else {
    let ta = (x0 - ox) * ix, tb = (x1 - ox) * ix;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1 + 1e-9) return false;
  }
  if (dy === 0) {
    if (oy < y0 - 1e-9 || oy > y1 + 1e-9) return false;
  } else {
    let ta = (y0 - oy) * iy, tb = (y1 - oy) * iy;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1 + 1e-9) return false;
  }
  if (dz === 0) {
    if (oz < z0 - 1e-9 || oz > z1 + 1e-9) return false;
  } else {
    let ta = (z0 - oz) * iz, tb = (z1 - oz) * iz;
    if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; }
    if (ta > t0) t0 = ta;
    if (tb < t1) t1 = tb;
    if (t0 > t1 + 1e-9) return false;
  }
  return true;
}

function rayParity(bvh: Bvh, o: readonly [number, number, number], d: readonly [number, number, number]): 0 | 1 | -1 {
  const ox = o[0], oy = o[1], oz = o[2];
  const dx = d[0], dy = d[1], dz = d[2];
  const ix = dx === 0 ? Infinity : 1 / dx;
  const iy = dy === 0 ? Infinity : 1 / dy;
  const iz = dz === 0 ? Infinity : 1 / dz;
  const c = bvh.corners;
  const bounds = bvh.bounds;
  let hits = 0;
  const stack = [0];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const n6 = 6 * node;
    if (!rayHitsAabb(ox, oy, oz, dx, dy, dz, ix, iy, iz, bounds[n6]!, bounds[n6 + 1]!, bounds[n6 + 2]!, bounds[n6 + 3]!, bounds[n6 + 4]!, bounds[n6 + 5]!)) {
      continue;
    }
    const l = bvh.left[node]!;
    if (l >= 0) {
      stack.push(bvh.right[node]!, l);
      continue;
    }
    const end = bvh.start[node]! + bvh.count[node]!;
    for (let p = bvh.start[node]!; p < end; p++) {
      const b = 9 * bvh.order[p]!;
      const ax = c[b]!, ay = c[b + 1]!, az = c[b + 2]!;
      const bx = c[b + 3]!, by = c[b + 4]!, bz = c[b + 5]!;
      const cx = c[b + 6]!, cy = c[b + 7]!, cz = c[b + 8]!;
      const e1x = bx - ax, e1y = by - ay, e1z = bz - az;
      const e2x = cx - ax, e2y = cy - ay, e2z = cz - az;
      const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
      const det = e1x * px + e1y * py + e1z * pz;
      if (Math.abs(det) < 1e-10) {
        const tX0 = ax < bx ? (ax < cx ? ax : cx) : (bx < cx ? bx : cx);
        const tY0 = ay < by ? (ay < cy ? ay : cy) : (by < cy ? by : cy);
        const tZ0 = az < bz ? (az < cz ? az : cz) : (bz < cz ? bz : cz);
        const tX1 = ax > bx ? (ax > cx ? ax : cx) : (bx > cx ? bx : cx);
        const tY1 = ay > by ? (ay > cy ? ay : cy) : (by > cy ? by : cy);
        const tZ1 = az > bz ? (az > cz ? az : cz) : (bz > cz ? bz : cz);
        if (rayHitsAabb(ox, oy, oz, dx, dy, dz, ix, iy, iz, tX0, tY0, tZ0, tX1, tY1, tZ1)) return -1;
        continue;
      }
      const idet = 1 / det;
      const sx = ox - ax, sy = oy - ay, sz = oz - az;
      const u = (sx * px + sy * py + sz * pz) * idet;
      if (u < -1e-5 || u > 1 + 1e-5) continue;
      const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
      const v = (dx * qx + dy * qy + dz * qz) * idet;
      if (v < -1e-5 || u + v > 1 + 1e-5) continue;
      const dist = (e2x * qx + e2y * qy + e2z * qz) * idet;
      if (dist <= 1e-9) continue;
      if (u < 1e-5 || v < 1e-5 || u + v > 1 - 1e-5) return -1;
      hits++;
    }
  }
  return (hits & 1) as 0 | 1;
}

const normDir = (x: number, y: number, z: number): readonly [number, number, number] => {
  const l = Math.hypot(x, y, z);
  return [x / l, y / l, z / l];
};
const CLASSIFY_DIRS: readonly (readonly [number, number, number])[] = [
  normDir(0.731055, 0.483192, 0.481755),
  normDir(-0.371923, 0.819451, -0.436102),
  normDir(-0.591284, -0.294173, 0.750918),
];

/**
 * Classifies a point against a watertight triangle mesh with per-triangle safety margins.
 * Returns `'in'` or `'out'` only when outside every triangle's safety envelope AND at least two
 * non-grazing skewed rays agree on parity; otherwise returns `'uncertain'`.
 */
export function classifyPointMesh(solid: SolidMeshBvh, p: readonly [number, number, number]): 'in' | 'out' | 'uncertain' {
  const { bvh, nodeMaxMargin } = solid;
  if (bvh.nodes === 0) return 'uncertain';
  const m0 = nodeMaxMargin[0]!;
  const bounds = bvh.bounds;
  if (
    p[0] < bounds[0]! - m0 || p[0] > bounds[3]! + m0 ||
    p[1] < bounds[1]! - m0 || p[1] > bounds[4]! + m0 ||
    p[2] < bounds[2]! - m0 || p[2] > bounds[5]! + m0
  ) {
    return 'out';
  }
  if (pointWithinMargin(solid, p)) return 'uncertain';
  let first: 0 | 1 | null = null;
  for (const dir of CLASSIFY_DIRS) {
    const parity = rayParity(bvh, p, dir);
    if (parity === -1) continue;
    if (first === null) first = parity;
    else return first === parity ? (parity === 1 ? 'in' : 'out') : 'uncertain';
  }
  return 'uncertain';
}
