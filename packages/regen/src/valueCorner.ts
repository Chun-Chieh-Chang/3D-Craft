import type { Kernel, Vec3 } from '@3db/kernel';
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
    if (!c) return null;
    const into: [Vec3, Vec3] = from(c.faces) === c.faces[0] ? c.into : [c.into[1], c.into[0]];
    return { at: c.at, into, angle: Math.acos(Math.max(-1, Math.min(1, into[0][0] * into[1][0] + into[0][1] * into[1][1] + into[0][2] * into[1][2]))) };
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
