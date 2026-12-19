export type Point2 = [number, number];

export const MAX_OUTLINE_SEGMENTS = 50_000;
export const MAX_OUTLINE_INTERSECTION_WORK = 10_000_000;

interface Node {
  p: Point2;
  edges: number[];
}

interface Segment {
  a: number;
  b: number;
}

interface Cycle {
  nodes: number[];
  area: number;
  root: number;
}

const keyOf = (p: Point2, tolerance: number): string => `${Math.round(p[0] / tolerance)},${Math.round(p[1] / tolerance)}`;

function canonicalCoordinates(points: readonly Point2[], tolerance: number): string {
  const values = points.map((p) => keyOf(p, tolerance));
  let first = 0;
  for (let i = 1; i < values.length; i++) if (values[i]! < values[first]!) first = i;
  const forward = [...values.slice(first), ...values.slice(0, first)].join(';');
  const reversed = [...values].reverse();
  let reverseFirst = 0;
  for (let i = 1; i < reversed.length; i++) if (reversed[i]! < reversed[reverseFirst]!) reverseFirst = i;
  const reverse = [...reversed.slice(reverseFirst), ...reversed.slice(0, reverseFirst)].join(';');
  return forward < reverse ? forward : reverse;
}

function signedArea(points: readonly Point2[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    area += a[0] * b[1] - b[0] * a[1];
  }
  return area / 2;
}

function pointInPolygon(p: Point2, polygon: readonly Point2[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const a = polygon[i]!;
    const b = polygon[j]!;
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

function canonical(nodes: readonly number[]): string {
  let first = 0;
  for (let i = 1; i < nodes.length; i++) if (nodes[i]! < nodes[first]!) first = i;
  const forward = [...nodes.slice(first), ...nodes.slice(0, first)].join(',');
  const reverseNodes = [...nodes].reverse();
  let reverseFirst = 0;
  for (let i = 1; i < reverseNodes.length; i++) if (reverseNodes[i]! < reverseNodes[reverseFirst]!) reverseFirst = i;
  const reverse = [...reverseNodes.slice(reverseFirst), ...reverseNodes.slice(0, reverseFirst)].join(',');
  return forward < reverse ? forward : reverse;
}

interface InputSegment {
  a: Point2;
  b: Point2;
}

const cross = (a: Point2, b: Point2): number => a[0] * b[1] - a[1] * b[0];
const subtract = (a: Point2, b: Point2): Point2 => [a[0] - b[0], a[1] - b[1]];

function splitSegments(lines: readonly number[][], tolerance: number): InputSegment[] {
  const input: InputSegment[] = [];
  for (const line of lines) {
    if (line.length < 4 || line.length % 2 !== 0) continue;
    for (let i = 0; i + 3 < line.length; i += 2) {
      const a: Point2 = [line[i]!, line[i + 1]!];
      const b: Point2 = [line[i + 2]!, line[i + 3]!];
      if ([...a, ...b].every(Number.isFinite) && (a[0] !== b[0] || a[1] !== b[1])) {
        if (input.length >= MAX_OUTLINE_SEGMENTS) throw new Error(`outline segment budget exceeded; at most ${MAX_OUTLINE_SEGMENTS} segments are supported`);
        input.push({ a, b });
      }
    }
  }
  const cuts = input.map(() => [0, 1]);
  let intersectionWork = 0;
  for (let i = 0; i < input.length; i++) {
    const p = input[i]!.a;
    const r = subtract(input[i]!.b, p);
    const length = Math.hypot(r[0], r[1]);
    for (let j = i + 1; j < input.length; j++) {
      if (++intersectionWork > MAX_OUTLINE_INTERSECTION_WORK) throw new Error('outline intersection budget exceeded; reduce projected edge detail');
      const q = input[j]!.a;
      const s = subtract(input[j]!.b, q);
      const otherLength = Math.hypot(s[0], s[1]);
      if (Math.max(p[0], input[i]!.b[0]) + tolerance < Math.min(q[0], input[j]!.b[0]) || Math.max(q[0], input[j]!.b[0]) + tolerance < Math.min(p[0], input[i]!.b[0])) continue;
      if (Math.max(p[1], input[i]!.b[1]) + tolerance < Math.min(q[1], input[j]!.b[1]) || Math.max(q[1], input[j]!.b[1]) + tolerance < Math.min(p[1], input[i]!.b[1])) continue;
      const denominator = cross(r, s);
      const qp = subtract(q, p);
      if (Math.abs(denominator) > 1e-12 * length * otherLength) {
        const t = cross(qp, s) / denominator;
        const u = cross(qp, r) / denominator;
        const epsilon = tolerance / Math.max(length, otherLength, tolerance);
        if (t >= -epsilon && t <= 1 + epsilon && u >= -epsilon && u <= 1 + epsilon) {
          cuts[i]!.push(Math.min(1, Math.max(0, t)));
          cuts[j]!.push(Math.min(1, Math.max(0, u)));
        }
      } else if (Math.abs(cross(qp, r)) <= tolerance * length) {
        const addEndpoint = (point: Point2, target: number[]) => {
          const t = ((point[0] - p[0]) * r[0] + (point[1] - p[1]) * r[1]) / (length * length);
          if (t < -tolerance / length || t > 1 + tolerance / length) return;
          const projected: Point2 = [p[0] + t * r[0], p[1] + t * r[1]];
          if (Math.hypot(projected[0] - point[0], projected[1] - point[1]) <= tolerance) target.push(Math.min(1, Math.max(0, t)));
        };
        addEndpoint(input[j]!.a, cuts[i]!);
        addEndpoint(input[j]!.b, cuts[i]!);
        const otherP = input[j]!.a;
        const otherR = subtract(input[j]!.b, otherP);
        for (const point of [input[i]!.a, input[i]!.b]) {
          const u = ((point[0] - otherP[0]) * otherR[0] + (point[1] - otherP[1]) * otherR[1]) / (otherLength * otherLength);
          if (u < -tolerance / otherLength || u > 1 + tolerance / otherLength) continue;
          const projected: Point2 = [otherP[0] + u * otherR[0], otherP[1] + u * otherR[1]];
          if (Math.hypot(projected[0] - point[0], projected[1] - point[1]) <= tolerance) cuts[j]!.push(Math.min(1, Math.max(0, u)));
        }
      }
    }
  }
  const out: InputSegment[] = [];
  for (let i = 0; i < input.length; i++) {
    const segment = input[i]!;
    const r = subtract(segment.b, segment.a);
    const values = [...new Set(cuts[i]!.map((t) => Math.round(t * 1e12) / 1e12))].sort((a, b) => a - b);
    for (let k = 1; k < values.length; k++) {
      const t0 = values[k - 1]!;
      const t1 = values[k]!;
      if (t1 - t0 <= 1e-12) continue;
      out.push({ a: [segment.a[0] + r[0] * t0, segment.a[1] + r[1] * t0], b: [segment.a[0] + r[0] * t1, segment.a[1] + r[1] * t1] });
    }
  }
  return out;
}

/** Outer cycles of a visible-edge graph; an exact material classifier retains islands inside holes. */
export function outerContoursFromLines(lines: readonly number[][], joinTolerance: number, isMaterial?: (point: Point2) => boolean): number[][] {
  if (!(Number.isFinite(joinTolerance) && joinTolerance > 0)) throw new Error('joinTolerance must be a finite positive number');
  const nodes: Node[] = [];
  const nodeKeys = new Map<string, number[]>();
  const segments: Segment[] = [];
  const segmentKeys = new Set<string>();
  const nodeFor = (p: Point2): number => {
    const key = keyOf(p, joinTolerance);
    const binX = Math.round(p[0] / joinTolerance);
    const binY = Math.round(p[1] / joinTolerance);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const id of nodeKeys.get(`${binX + dx},${binY + dy}`) ?? []) {
        const old = nodes[id]!.p;
        if (Math.hypot(old[0] - p[0], old[1] - p[1]) <= joinTolerance) return id;
      }
    }
    const id = nodes.length;
    const bucket = nodeKeys.get(key);
    if (bucket) bucket.push(id);
    else nodeKeys.set(key, [id]);
    nodes.push({ p, edges: [] });
    return id;
  };
  for (const segment of splitSegments(lines, joinTolerance)) {
    const u = nodeFor(segment.a);
    const v = nodeFor(segment.b);
    if (u === v) continue;
    const key = u < v ? `${u}-${v}` : `${v}-${u}`;
    if (segmentKeys.has(key)) continue;
    segmentKeys.add(key);
    segments.push({ a: u, b: v });
    nodes[u]!.edges.push(v);
    nodes[v]!.edges.push(u);
  }
  for (const node of nodes) node.edges.sort((a, b) => {
    const pa = nodes[a]!.p;
    const pb = nodes[b]!.p;
    return Math.atan2(pa[1] - node.p[1], pa[0] - node.p[0]) - Math.atan2(pb[1] - node.p[1], pb[0] - node.p[0]);
  });

  const roots = new Int32Array(nodes.length).fill(-1);
  let root = 0;
  for (let start = 0; start < nodes.length; start++) {
    if (roots[start] !== -1) continue;
    const stack = [start];
    roots[start] = root;
    while (stack.length) {
      const u = stack.pop()!;
      for (const v of nodes[u]!.edges) if (roots[v] === -1) {
        roots[v] = root;
        stack.push(v);
      }
    }
    root++;
  }

  const visited = new Set<string>();
  const cycles: Cycle[] = [];
  const cycleKeys = new Set<string>();
  for (const segment of segments) {
    for (const [startU, startV] of [[segment.a, segment.b], [segment.b, segment.a]] as const) {
      if (visited.has(`${startU}>${startV}`)) continue;
      let u = startU;
      let v = startV;
      const walk: number[] = [];
      let closed = false;
      for (let steps = 0; steps <= segments.length * 2; steps++) {
        visited.add(`${u}>${v}`);
        walk.push(u);
        const previous = u;
        u = v;
        const edges = nodes[u]!.edges;
        const reverse = edges.indexOf(previous);
        if (reverse < 0) break;
        v = edges[(reverse - 1 + edges.length) % edges.length]!;
        if (u === startU && v === startV) {
          closed = true;
          break;
        }
      }
      if (!closed) continue;
      const simple: number[] = [];
      const positions = new Map<number, number>();
      for (const node of walk) {
        const at = positions.get(node);
        if (at !== undefined) {
          for (const removed of simple.splice(at + 1)) positions.delete(removed);
        } else {
          positions.set(node, simple.length);
          simple.push(node);
        }
      }
      if (simple.length < 3) continue;
      const key = canonical(simple);
      if (cycleKeys.has(key)) continue;
      cycleKeys.add(key);
      const points = simple.map((id) => nodes[id]!.p);
      const area = signedArea(points);
      if (Math.abs(area) <= joinTolerance * joinTolerance) continue;
      cycles.push({ nodes: simple, area, root: roots[simple[0]!]! });
    }
  }

  const outer = new Map<number, Cycle>();
  for (const cycle of cycles) {
    const old = outer.get(cycle.root);
    if (!old || Math.abs(cycle.area) > Math.abs(old.area)) outer.set(cycle.root, cycle);
  }
  const unique = new Map<string, Cycle>();
  for (const cycle of isMaterial ? cycles : outer.values()) {
    const key = canonicalCoordinates(cycle.nodes.map((id) => nodes[id]!.p), joinTolerance);
    if (!unique.has(key)) unique.set(key, cycle);
  }
  const candidates = [...unique.values()].sort((a, b) => Math.abs(b.area) - Math.abs(a.area));
  const kept: Cycle[] = [];
  for (const cycle of candidates) {
    const polygon = cycle.nodes.map((id) => nodes[id]!.p);
    if (!isMaterial) {
      const depth = candidates.filter((other) => other !== cycle && Math.abs(other.area) > Math.abs(cycle.area) && pointInPolygon(polygon[0]!, other.nodes.map((id) => nodes[id]!.p))).length;
      if (depth === 0) kept.push(cycle);
      continue;
    }
    const xs = polygon.map((p) => p[0]);
    const ys = polygon.map((p) => p[1]);
    const minX = xs.reduce((min, x) => Math.min(min, x), Infinity);
    const maxX = xs.reduce((max, x) => Math.max(max, x), -Infinity);
    const minY = ys.reduce((min, y) => Math.min(min, y), Infinity);
    const maxY = ys.reduce((max, y) => Math.max(max, y), -Infinity);
    const diagonal = Math.hypot(maxX - minX, maxY - minY);
    const epsilon = Math.max(joinTolerance * 4, diagonal * 1e-9, 1e-7);
    const samples = Math.min(8, polygon.length);
    let insideMaterial = 0;
    let outsideMaterial = 0;
    let interiorPoint: Point2 | null = null;
    for (let sample = 0; sample < samples; sample++) {
      const index = Math.floor(sample * polygon.length / samples);
      const a = polygon[index]!;
      const b = polygon[(index + 1) % polygon.length]!;
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const length = Math.hypot(dx, dy);
      if (length === 0) continue;
      const orientation = cycle.area > 0 ? 1 : -1;
      const nx = -dy / length * orientation * epsilon;
      const ny = dx / length * orientation * epsilon;
      const x = (a[0] + b[0]) / 2;
      const y = (a[1] + b[1]) / 2;
      if (interiorPoint === null) interiorPoint = [x + nx, y + ny];
      if (isMaterial([x + nx, y + ny])) insideMaterial++;
      if (isMaterial([x - nx, y - ny])) outsideMaterial++;
    }
    if (insideMaterial * 2 > samples && outsideMaterial * 2 <= samples) {
      const nestedInKept = kept.some((other) => Math.abs(other.area) > Math.abs(cycle.area) && pointInPolygon(interiorPoint ?? polygon[0]!, other.nodes.map((id) => nodes[id]!.p)));
      if (!nestedInKept || outsideMaterial === 0) kept.push(cycle);
    }
  }
  return kept.map((cycle) => {
    const flat: number[] = [];
    for (const id of cycle.nodes) flat.push(nodes[id]!.p[0], nodes[id]!.p[1]);
    const first = cycle.nodes[0]!;
    flat.push(nodes[first]!.p[0], nodes[first]!.p[1]);
    return flat;
  });
}
