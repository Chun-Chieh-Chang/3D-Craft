/**
 * What a view along a screw thread needs besides OCCT (ADR 1008 §17): whether the view is one, and lines made from the short pieces the hidden-line removal on the mesh gives.
 * Seen along the axis the turns of a thread fall on one another; the exact hidden-line removal then compares every pair of them, takes minutes and draws hidden lines as visible.
 */

/** An edge of the shape in the view: x and y on the sheet, z along the view, point after point. */
export interface SeenEdge {
  points: readonly number[];
}

/** An edge a line may be lying on: its own points on the sheet (x, y, x, y …), and the circle when it is one there. */
export interface SheetEdge {
  points: readonly number[];
  circle?: { x: number; y: number; r: number };
}

/** Edges closer than this on the sheet fall on one another (mm). */
const SAME = 0.002;
/** Edges apart by more than this along the view are two edges, not one met twice (mm). */
const APART = 0.01;
/** From here on a view is along a thread; its spline edges must also be no more than the pairs. Settled on 10 views and held on 912 (ADR 1008 §15). */
export const THREAD_PAIRS = 20;

const boxOf = (l: readonly number[], step: number): [number, number, number, number] => {
  const b: [number, number, number, number] = [Infinity, Infinity, -Infinity, -Infinity];
  for (let i = 0; i + 1 < l.length; i += step) {
    b[0] = Math.min(b[0], l[i]!);
    b[1] = Math.min(b[1], l[i + 1]!);
    b[2] = Math.max(b[2], l[i]!);
    b[3] = Math.max(b[3], l[i + 1]!);
  }
  return b;
};

/** Whether so many of the spline edges fall on one another, while apart in space, that the view is along a thread. Edges seen as a point do not count. */
export function alongThread(edges: readonly SeenEdge[]): boolean {
  const seen = edges.flatMap(({ points }) => {
    const box = boxOf(points, 3);
    return Math.hypot(box[2] - box[0], box[3] - box[1]) < 0.01 ? [] : [{ l: points, box }];
  });
  const enough = Math.max(THREAD_PAIRS, seen.length);
  if (seen.length * (seen.length - 1) < enough) return false;
  let pairs = 0;
  for (const a of seen) {
    // about twelve middles of its pieces stand for the edge
    const pieces = a.l.length / 3 - 1;
    const every = Math.max(1, Math.floor((pieces + 1) / 12));
    const at: number[] = [];
    for (let i = 0; i < pieces; i += every) for (let e = 0; e < 3; e++) at.push((a.l[i * 3 + e]! + a.l[i * 3 + 3 + e]!) / 2);
    for (const b of seen) {
      if (a === b || a.box[0] > b.box[2] + SAME || b.box[0] > a.box[2] + SAME || a.box[1] > b.box[3] + SAME || b.box[1] > a.box[3] + SAME) continue;
      let on = 0;
      for (let p = 0; p < at.length && on < 3; p += 3) {
        const [x, y, z] = [at[p]!, at[p + 1]!, at[p + 2]!];
        if (x < b.box[0] - SAME || x > b.box[2] + SAME || y < b.box[1] - SAME || y > b.box[3] + SAME) continue;
        for (let q = 0; q + 5 < b.l.length; q += 3) {
          const [u, v, w] = [b.l[q]!, b.l[q + 1]!, b.l[q + 2]!];
          const dx = b.l[q + 3]! - u;
          const dy = b.l[q + 4]! - v;
          const len2 = dx * dx + dy * dy;
          const s = len2 > 0 ? ((x - u) * dx + (y - v) * dy) / len2 : 0;
          if (s < -0.001 || s > 1.001) continue;
          if (Math.hypot(x - u - s * dx, y - v - s * dy) <= SAME && Math.abs(z - w - s * (b.l[q + 5]! - w)) > APART) {
            on++;
            break;
          }
        }
      }
      if (on >= 3 && ++pairs >= enough) return true;
    }
  }
  return false;
}

/** Points nearer than this are the same end of two pieces (mm). */
const END = 1e-4;
const endKey = (x: number, y: number) => `${Math.round(x / END)},${Math.round(y / END)}`;

/**
 * Lines from pieces (each x, y, x, y): a piece given more than once is kept once, and two that meet become one line where only they meet. Lines end at `corners`
 * (the vertices of the shape on the sheet), as an edge does: a dimension or a hidden edge is about one edge, not about a line round a corner.
 */
export function joinPieces(pieces: readonly (readonly number[])[], corners: readonly (readonly [number, number])[]): number[][] {
  const stop = new Set(corners.map(([x, y]) => endKey(x, y)));
  const once = new Map<string, { l: readonly number[]; a: string; b: string }>();
  for (const l of pieces) {
    const a = endKey(l[0]!, l[1]!);
    const b = endKey(l[l.length - 2]!, l[l.length - 1]!);
    if (a === b && l.length <= 4) continue;
    once.set(a < b ? `${a}|${b}` : `${b}|${a}`, { l, a, b });
  }
  const list = [...once.values()];
  const at = new Map<string, number[]>();
  list.forEach((p, i) => {
    for (const k of [p.a, p.b]) {
      const here = at.get(k);
      if (here) here.push(i);
      else at.set(k, [i]);
    }
  });
  const used = new Uint8Array(list.length);
  /** The points beyond `end` of piece `from`, as far as the line goes on. */
  const onward = (from: number, end: string): number[] => {
    const out: number[] = [];
    let last = from;
    let k = end;
    for (;;) {
      const here = at.get(k)!;
      if (stop.has(k) || here.length !== 2) return out;
      const next = here[0] === last ? here[1]! : here[0]!;
      if (used[next]) return out;
      used[next] = 1;
      const p = list[next]!;
      if (p.a === k) for (let i = 2; i < p.l.length; i++) out.push(p.l[i]!);
      else for (let i = p.l.length - 4; i >= 0; i -= 2) out.push(p.l[i]!, p.l[i + 1]!);
      k = p.a === k ? p.b : p.a;
      last = next;
    }
  };
  const lines: number[][] = [];
  list.forEach((p, i) => {
    if (used[i]) return;
    used[i] = 1;
    const after = onward(i, p.b);
    const before = onward(i, p.a);
    const line: number[] = [];
    for (let j = before.length - 2; j >= 0; j -= 2) line.push(before[j]!, before[j + 1]!);
    lines.push([...line, ...p.l, ...after]);
  });
  return lines;
}

/**
 * Lines drawn on the edges they lie on, with the edges' own points: the pieces come from the mesh, whose chords cut a curve short by up to its tolerance, and what the exact
 * removal gives for a whole edge is that edge's points. The turns of a thread lie on one another and each gives bits of the same line: what overlaps on an edge, or is no
 * further than `eps` apart, is drawn once. A line on none of the edges (an outline) is left as it is.
 */
export function ontoEdges(edges: readonly SheetEdge[], eps: number): (lines: readonly number[][]) => number[][] {
  const all = edges.map((e) => {
    const p = e.points;
    const along = [0];
    for (let i = 2; i < p.length; i += 2) along.push(along.at(-1)! + Math.hypot(p[i]! - p[i - 2]!, p[i + 1]! - p[i - 1]!));
    return { ...e, box: boxOf(p, 2), along, length: along.at(-1)!, closed: Math.hypot(p[0]! - p.at(-2)!, p[1]! - p.at(-1)!) < END };
  });
  // of edges on one another the same one is taken each time: a circle, for it can be measured, and then the longest
  all.sort((a, b) => Number(!!b.circle) - Number(!!a.circle) || b.length - a.length);
  type Known = (typeof all)[number];
  /** How far the point last asked about is from its edge. */
  let off = 0;
  /** How far along the edge the point is, or −1 when it is not on it. */
  const place = (e: Known, x: number, y: number): number => {
    if (x < e.box[0] - eps || x > e.box[2] + eps || y < e.box[1] - eps || y > e.box[3] + eps) return -1;
    let best = eps;
    let found = -1;
    for (let i = 0; i + 3 < e.points.length; i += 2) {
      const ax = e.points[i]!;
      const ay = e.points[i + 1]!;
      const dx = e.points[i + 2]! - ax;
      const dy = e.points[i + 3]! - ay;
      const len2 = dx * dx + dy * dy;
      const s = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
      const far = Math.hypot(x - ax - s * dx, y - ay - s * dy);
      if (far <= best && (found < 0 || far < best)) {
        best = far;
        found = e.along[i / 2]! + s * Math.sqrt(len2);
      }
    }
    off = found >= 0 && e.circle ? Math.abs(Math.hypot(x - e.circle.x, y - e.circle.y) - e.circle.r) : best;
    return found;
  };
  /**
   * Where on the edge the line runs, from and to (past the edge's length on a closed one that is crossed at its seam), and how far its points are from the edge, or null
   * when it does not lie on it. A chord has its ends on an arc: long pieces are looked at between their points too.
   */
  const span = (e: Known, line: readonly number[], length: number): { from: number; to: number; off: number } | null => {
    if (length > e.length + 4 * eps) return null;
    let from = -1;
    let last = 0;
    let run = 0;
    let low = 0;
    let high = 0;
    let far = 0;
    for (let i = 0; i < line.length; i += 2) {
      const s = place(e, line[i]!, line[i + 1]!);
      if (s < 0) return null;
      far += off;
      if (i === 0) from = s;
      else run += e.closed ? ((s - last + 1.5 * e.length) % e.length) - e.length / 2 : s - last;
      last = s;
      low = Math.min(low, run);
      high = Math.max(high, run);
    }
    // a line that leaves the edge between two of its points is longer, or shorter, than the edge is there
    if (Math.abs(high - low - length) > 0.02 * length + 4 * eps) return null;
    for (let i = 0; i + 3 < line.length; i += 2) {
      const dx = line[i + 2]! - line[i]!;
      const dy = line[i + 3]! - line[i + 1]!;
      const parts = Math.max(2, Math.min(8, Math.ceil(Math.hypot(dx, dy))));
      for (let j = 1; j < parts; j++) if (place(e, line[i]! + (j / parts) * dx, line[i + 1]! + (j / parts) * dy) < 0) return null;
    }
    return { from: from + low, to: from + high, off: (2 * far) / line.length };
  };
  // the turns of a thread are hundreds of edges in one place: the first stands for them, and the lines need not be held against each
  const known: Known[] = [];
  for (const e of all) if (!known.some((k) => !e.circle === !k.circle && (span(k, e.points, e.length)?.off ?? Infinity) <= SAME)) known.push(e);
  /** The point of the edge at a length from its start. */
  const pointAt = (e: Known, s: number): [number, number] => {
    let i = 1;
    while (i < e.along.length - 1 && e.along[i]! < s) i++;
    const piece = e.along[i]! - e.along[i - 1]!;
    const f = piece > 0 ? (s - e.along[i - 1]!) / piece : 0;
    const x = e.points[2 * i - 2]! + f * (e.points[2 * i]! - e.points[2 * i - 2]!);
    const y = e.points[2 * i - 1]! + f * (e.points[2 * i + 1]! - e.points[2 * i - 1]!);
    if (!e.circle) return [x, y];
    const r = Math.hypot(x - e.circle.x, y - e.circle.y);
    return [e.circle.x + ((x - e.circle.x) * e.circle.r) / r, e.circle.y + ((y - e.circle.y) * e.circle.r) / r];
  };
  /** The edge from one length to another, with its own points between. */
  const part = (e: Known, from: number, to: number): number[] => {
    const out: number[] = [];
    const turns = e.closed ? [0, e.length] : [0];
    out.push(...pointAt(e, from >= e.length && e.closed ? from - e.length : from));
    for (const turn of turns)
      for (let i = turn > 0 ? 1 : 0; i < e.along.length; i++) {
        const s = e.along[i]! + turn;
        if (s > from + END && s < to - END) out.push(e.points[2 * i]!, e.points[2 * i + 1]!);
      }
    out.push(...pointAt(e, to > e.length && e.closed ? to - e.length : to));
    return out;
  };
  return (lines) => {
    const out: number[][] = [];
    const spans = new Map<Known, [number, number][]>();
    for (const line of lines) {
      let length = 0;
      for (let i = 2; i < line.length; i += 2) length += Math.hypot(line[i]! - line[i - 2]!, line[i + 1]! - line[i - 1]!);
      // the edge it fits best, for two real circles may be closer than `eps`; of those it fits as well, the first. How far it is from an edge that is no circle is
      // known only as well as that edge's points follow it
      let on: { e: Known; from: number; to: number; off: number } | null = null;
      for (const e of known) {
        const s = span(e, line, length);
        if (s && (!on || s.off < on.off - (e.circle && on.e.circle ? SAME : eps / 2))) on = { e, ...s };
      }
      if (!on) {
        out.push(line);
        continue;
      }
      const { e, from, to } = on;
      const here = spans.get(e) ?? [];
      spans.set(e, here);
      // on a closed edge a span starts within its length; one over the seam is given on both sides of it
      const shift = e.closed ? Math.floor(from / e.length) * e.length : 0;
      const a = from - shift;
      const b = to - shift;
      if (e.closed && b > e.length) here.push([a, e.length], [0, Math.min(b - e.length, e.length)]);
      else here.push([a, b]);
    }
    for (const [e, here] of spans) {
      here.sort((a, b) => a[0] - b[0]);
      const merged: [number, number][] = [];
      for (const [a, b] of here) {
        const last = merged.at(-1);
        if (last && a <= last[1] + eps) last[1] = Math.max(last[1], b);
        else merged.push([a, b]);
      }
      const first = merged[0]!;
      const last = merged.at(-1)!;
      if (merged.length === 1 && first[0] <= eps && first[1] >= e.length - eps) {
        out.push([...e.points]);
        continue;
      }
      // what ends at the seam and what starts there are one line
      if (e.closed && merged.length > 1 && first[0] <= eps && last[1] >= e.length - eps) {
        merged.shift();
        last[1] = e.length + first[1];
      }
      for (const [a, b] of merged) if (b - a > END) out.push(part(e, a, b));
    }
    return out;
  };
}
