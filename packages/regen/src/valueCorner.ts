import type { EdgeCorner, Kernel, Vec3 } from '@3db/kernel';
import type { ChamferFeature, FilletFeature, Ref } from '@3db/model';
import { resolveRef } from '@3db/naming';
import type { BodyState } from './bodies';

/** The corner a fillet or a chamfer is dragged on (ADR 0312). */
export interface ValueCorner {
  at: Vec3;
  /** Into the two faces, square to the edge. The first is the one a chamfer's first distance is measured on when it is not turned round. */
  into: [Vec3, Vec3];
  /** The angle between them, 0 to pi. */
  angle: number;
}

/** Everything a fillet or a chamfer is dragged on: its one value, and each control point of a variable fillet (in the order of `variable`, ADR 0323). */
export interface ValueCorners {
  corner: ValueCorner | null;
  points: (ValueCorner | null)[];
}

/** Closer to flat than this (1 degree) a round of any radius begins practically on the edge: there is nothing to pull on. */
const FLAT = Math.PI / 180;
const valueCornerOf = (c: EdgeCorner, first: number): ValueCorner => {
  const into: [Vec3, Vec3] = first === c.faces[0] ? c.into : [c.into[1], c.into[0]];
  return { at: c.at, into, angle: Math.acos(Math.max(-1, Math.min(1, into[0][0] * into[1][0] + into[0][1] * into[1][1] + into[0][2] * into[1][2]))) };
};

/**
 * The first edge a feature works on that has a corner, on the model before it. By the rules of the rebuild (`chamfer`, `faceFillet` in the engine): picked edges
 * come first and count from the face whose name sorts first, an edge of a picked face counts from that face, and a face fillet takes only the edges between its
 * two groups. Null when there is none: nothing picked yet, everything picked is lost, or it has no single radius to show.
 */
export function valueCorner(kernel: Kernel, body: BodyState | null, feature: FilletFeature | ChamferFeature): ValueCorner | null {
  if (!body || (feature.type === 'fillet' && feature.kind === 'full')) return null;
  const { topology, names } = body;
  const find = (refs: readonly Ref[] | undefined): number[] => (refs ?? []).flatMap((r) => { const x = resolveRef(r, names, topology); return x.ok ? [x.index] : []; });
  const byName = (a: number, b: number) => (names.faces[a]! < names.faces[b]! ? -1 : 1);
  const corner = (edge: number, from: (sides: [number, number]) => number): ValueCorner | null => {
    const c = kernel.edgeCorner(body.shape, edge);
    return c && valueCornerOf(c, from(c.faces));
  };
  const between = feature.type === 'fillet' && feature.kind === 'face';
  if (!between) {
    // an edge with radii of its own along it (C5.2) does not have the radius that is dragged
    const own = new Set(feature.type === 'fillet' ? (feature.variable ?? []).map((p) => p.edge) : []);
    for (const edge of find(feature.edges.filter((r) => !own.has(r.name)))) {
      const c = corner(edge, (sides) => [...sides].sort(byName)[0]!);
      if (c) return c;
    }
  }
  const two = between ? new Set(find((feature as FilletFeature).faces2)) : null;
  const one = [...new Set(find(feature.faces))].filter((f) => !two?.has(f)).sort(byName);
  for (const face of one) for (let edge = 0; edge < topology.edges.length; edge++) {
    const sides = topology.edges[edge]!.faces;
    if (!sides.includes(face) || (two && !sides.some((s) => two.has(s)))) continue;
    const c = corner(edge, () => face);
    if (c) return c;
  }
  return null;
}

/**
 * The corner at each control point of a variable fillet, on the model before it, in the order the feature keeps them (ADR 0323). A point is null when its
 * edge is lost or not picked, or has no corner there. Every point of an edge is on the same face, the one whose name sorts first.
 */
export function variableCorners(kernel: Kernel, body: BodyState | null, feature: FilletFeature): (ValueCorner | null)[] {
  const points = feature.variable ?? [], out = points.map((): ValueCorner | null => null);
  if (!body || feature.kind) return out;
  const { topology, names } = body;
  for (const ref of feature.edges) {
    const mine = points.flatMap((p, i) => (p.edge === ref.name && p.t >= 0 && p.t <= 1 ? [i] : []));
    const found = mine.length > 0 ? resolveRef(ref, names, topology) : null;
    if (!found?.ok) continue;
    kernel.edgeCorners(body.shape, found.index, mine.map((i) => points[i]!.t)).forEach((c, k) => {
      if (!c) return;
      const corner = valueCornerOf(c, names.faces[c.faces[0]]! < names.faces[c.faces[1]]! ? c.faces[0] : c.faces[1]);
      if (corner.angle < Math.PI - FLAT) out[mine[k]!] = corner;
    });
  }
  return out;
}
