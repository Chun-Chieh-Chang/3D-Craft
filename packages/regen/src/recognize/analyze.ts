/**
 * Feature recognition (F2.4, docs/design/feature-recognition/plan.md), the geometric half: an imported solid taken apart, outside in. First its rounds
 * and chamfers come off (Delete Face), then its holes, and what is left must be one turned body or a stack of extrusions along one direction. What
 * comes off is written down as plain numbers (where the sharp edge it left lies, the radius, the distances), what is left as the sketches and features
 * that build it. Nothing here touches a document: `reconstruct.ts` turns this into features and checks the result against the original.
 */
import { t } from '@3db/i18n';
import { KernelError, nurbsAt, rethrowTrap, type FaceInfo, type NurbsSectionEdge, type Frame, type Kernel, type SectionEdge, type ShapeId, type SurfaceGeometry, type Topology, type Vec3 } from '@3db/kernel';
import type { Budget } from '../budget';
import { biarcEnvelope } from '../section/envelope';
import { chainLoops, LoopError, type Loop, type P2, type Seg } from '../section/loops';

/**
 * The user's choice to have a spline outline made of biarcs (ADR 0243): off unless asked for, since the result is then close to the original rather than the same. Filled in as it is used.
 */
export interface SplineApproximation {
  /** What each biarc is built to keep within (mm). */
  tolerance: number;
  /** The largest bound actually proved for a piece (mm); 0 when no spline was met. */
  bound: number;
  /** Whether a spline was met at all: without one the body is held to the exact check. */
  used: boolean;
}

export class RecognizeError extends Error {
  override readonly name = 'RecognizeError';
  constructor(
    message: string,
    /** Refused because faces with no simple surface are not all walls along one direction (the freeform-face check before anything is taken apart). */
    readonly freeform = false,
  ) {
    super(message);
  }
}

// ------------------------------------------------------------------ vectors
export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const addv = (a: Vec3, b: Vec3, k = 1): Vec3 => [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k];
export const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const len = (a: Vec3) => Math.hypot(a[0], a[1], a[2]);
export const unit = (a: Vec3): Vec3 => {
  const l = len(a) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
};
const parallel = (a: Vec3, b: Vec3, tol = 1e-9) => Math.abs(Math.abs(dot(unit(a), unit(b))) - 1) <= tol;
const square = (a: Vec3, b: Vec3, tol = 1e-9) => Math.abs(dot(unit(a), unit(b))) <= tol;
/** Distance from `p` to the line through `o` along unit `d`. */
const lineDistance = (p: Vec3, o: Vec3, d: Vec3) => {
  const v = sub(p, o);
  return len(sub(v, [d[0] * dot(v, d), d[1] * dot(v, d), d[2] * dot(v, d)]));
};

/** Length tolerance (mm) for "the same place" in the geometry the kernel reports. */
export const TOL = 1e-6;

// ------------------------------------------------------------------ records

/** The sharp edge a round or a chamfer was taken off, as it lies in the body without it: what the rebuilt body's edge must lie on. */
export type SharpEdge =
  | { kind: 'line'; origin: Vec3; dir: Vec3; ends: [Vec3, Vec3] }
  | { kind: 'circle'; center: Vec3; normal: Vec3; radius: number }
  /**
   * Any other curve (C2.9): points on it, from where the two supports' surfaces meet (C2.8), inside the stretch the round ran along; `closed` when the
   * round went all the way round. The rebuilt body's edge is found by these points lying on it (C2.10), not by the kind of its curve.
   */
  | { kind: 'sampled'; points: Vec3[]; closed: boolean };

/**
 * How far a round that is no simple surface may be off a rolling ball (mm) to be read as one (C2). Measured: exact rolling balls this program makes 4e-13
 * to 1.5e-8; the real part-4's rounds at most 1.45e-6; OCCT's own constant-radius rounds on tilted or spline supports 1.3e-5 and more. Whether the
 * rebuilt solid is the same is decided by the comparison at the end, not by this.
 */
export const ROLLING_BALL_TOLERANCE = 1e-5;

/**
 * A face whose sections are arcs of one radius r is nominated as a round when the ball is within this fraction of r of both supports (ADR 0249). Measured
 * on part-4 of the real assembly: rounds exported 1e-4 off a ball, 2.8e-4·r to 5.6e-4·r (r 0.381 to 1.524); some meet their supports to 3e-6 at a slight
 * angle rather than tangent, and moving them onto the exact ball changes the volume by 3.8e-7 of the part. Nomination only: the rebuild is compared after.
 */
export const NOMINATE_BALL_RELATIVE = 1e-3;

/**
 * How far a face stored as a B-spline (or a surface of revolution or extrusion) may be off a plane, cylinder, cone, sphere or torus (mm) to be read as
 * one (C4): this, or how far apart the face and its neighbours are in the file (ADR 0249), the larger. Measured on part-4 of the real assembly: 20 such
 * faces within 3.3e-7 (tori and cylinders the exporting system wrote as splines), 6 more within their own file gaps (1.8e-5 to 2.1e-4 against gaps of
 * 1.7e-4 to 6e-4). Nomination only: the rebuilt solid is compared after, and a part refused with faces read this way is asked again without.
 */
export const ANALYTIC_FACE_TOLERANCE = 1e-6;

export interface FilletRecord {
  type: 'fillet';
  radius: number;
  edges: SharpEdge[];
  convex?: boolean;
}

export interface ChamferRecord {
  type: 'chamfer';
  /** Per sharp edge: the distance measured on each support face, and the surface of that face (to tell them apart on the rebuilt body). */
  edges: { edge: SharpEdge; distances: [number, number]; supports: [SurfaceGeometry, SurfaceGeometry] }[];
}

export type BlendRecord = FilletRecord | ChamferRecord;

export interface HoleRecord {
  kind: 'straight' | 'counterbore' | 'countersink';
  /** The centre of the hole where it enters, on the entrance face. */
  entrance: Vec3;
  /** The way the hole is drilled (into the material), a unit vector. */
  down: Vec3;
  radius: number;
  /** null: through. */
  depth: number | null;
  cbRadius?: number;
  cbDepth?: number;
  csRadius?: number;
  /** The included angle of a countersink (radians). */
  csAngle?: number;
  /**
   * A blind hole whose bottom is the point of a drill (a cone to a point) instead of a flat floor: its included angle (radians). `depth` is then where
   * the full diameter ends (the shoulder), and the point goes on below it.
   */
  tip?: number;
}

/** A profile in a plane: the plane (a point and its normal) and the loops in the plane's sketch frame. */
export interface PlanarProfile {
  frame: Frame;
  loops: Loop[];
  /** Override operation for this profile within a multi-profile layer (e.g. an inner cavity cut drafted differently from the outer boss). */
  op?: 'boss' | 'cut';
  /** Drafted walls (an extrusion layer only): the angle (radians) they lean by, and whether the profile narrows along the extrusion. */
  draft?: { angle: number; inward: boolean };
}

/** The steepest wall taken for draft (radians): a face leaning more than this from the extrusion direction is not a drafted wall of it. */
export const MAX_DRAFT = (30 * Math.PI) / 180;

export type BaseRecord =
  | { type: 'revolve'; axis: { origin: Vec3; dir: Vec3 }; profile: PlanarProfile }
  | { type: 'loft'; dir: Vec3; levels: number[]; sections: PlanarProfile[] }
  /** Profiles per layer, bottom up: layer i is extruded from `levels[i]` to `levels[i + 1]` along `dir`. */
  | { type: 'extrude'; dir: Vec3; levels: number[]; layers: PlanarProfile[][] }
  /**
   * A body extruded along one direction with features along others (a boss on its side, a pocket cut into it): `base` is the body with those taken
   * off (Delete Face), each extra is what was taken off, a boss (material added back) or a cut (material taken away), extruded along its own direction.
   */
  | { type: 'composite'; base: BaseRecord; extras: { op: 'boss' | 'cut'; rec: Extract<BaseRecord, { type: 'extrude' }> | SectionsRecord }[] };

/** A loft through sections on planes of their own (ADR 0259: a window's ruled wall), each on the plane of its frame. Only an extra of a composite. */
export type SectionsRecord = { type: 'sections'; sections: PlanarProfile[] };

export interface Recognition {
  base: BaseRecord;
  holes: HoleRecord[];
  blends: BlendRecord[];
  /** Faces of the original body and how they were explained. */
  counts: { faces: number; blendFaces: number; holeFaces: number; baseFaces: number };
}

/** How a plane frame is chosen for a sketch: the caller decides (it knows the planes the document can make). */
export type FrameFor = (normal: Vec3, point: Vec3) => Frame;

const ANALYTIC = new Set(['plane', 'cylinder', 'cone', 'torus', 'sphere']);

function describe(topo: Topology, faces: number[]): string {
  return faces
    .slice(0, 6)
    .map((i) => `#${i + 1} ${topo.faces[i]!.surface} (${topo.faces[i]!.center.map((v) => v.toFixed(2)).join(', ')})`)
    .join('; ');
}

/** Neighbour faces of each face, and the edges between them. */
function adjacency(topo: Topology): Map<number, number[]>[] {
  const adj: Map<number, number[]>[] = topo.faces.map(() => new Map());
  topo.edges.forEach((e, ei) => {
    const fs = [...new Set(e.faces)];
    if (fs.length !== 2) return;
    const [a, b] = fs as [number, number];
    adj[a]!.set(b, [...(adj[a]!.get(b) ?? []), ei]);
    adj[b]!.set(a, [...(adj[b]!.get(a) ?? []), ei]);
  });
  return adj;
}

const coaxial = (o1: Vec3, d1: Vec3, o2: Vec3, d2: Vec3, tol = TOL) => parallel(d1, d2) && lineDistance(o2, o1, unit(d1)) <= tol;

/** Axis of a surface of revolution (cylinder, cone, torus), or null. */
function axisOf(g: SurfaceGeometry | undefined): { origin: Vec3; dir: Vec3 } | null {
  if (!g) return null;
  if (g.type === 'cylinder') return { origin: g.origin, dir: unit(g.axis) };
  if (g.type === 'cone') return { origin: g.apex, dir: unit(g.axis) };
  if (g.type === 'torus') return { origin: g.center, dir: unit(g.axis) };
  return null;
}

// ------------------------------------------------------------------ blends

interface BlendCandidate {
  face: number;
  type: 'fillet' | 'chamfer';
  /** The two faces it joins. */
  supports: [number, number];
  radius?: number;
  convex?: boolean;
  /** For a chamfer: its boundary edges on each support. */
  rims?: [number[], number[]];
  /** For a round: the faces it is tangent to. */
  tangent?: number[];
  /** A round with no simple surface, read as a rolling ball (C2): never taken off, its sharp edge sampled (C2.8, C2.9). */
  free?: boolean;
}

function blendCandidates(topo: Topology, smooth: boolean[], adj: Map<number, number[]>[]): BlendCandidate[] {
  const out: BlendCandidate[] = [];
  topo.faces.forEach((f, i) => {
    const g = f.geometry;
    const across = [...adj[i]!.entries()];
    if (g && (g.type === 'cylinder' || g.type === 'torus' || g.type === 'sphere')) {
      // a round touches what it joins along its length: a cylinder along lines parallel to its axis, a torus along circles about its axis
      // (the end of a shaft's cylinder tangent to the round at its shoulder is not a round)
      const along = (e: number) => {
        const c = topo.edges[e]!.geometry;
        if (g.type === 'cylinder') return c?.type === 'line' && parallel(c.dir, g.axis);
        if (g.type === 'torus') return c?.type === 'circle' && coaxial(c.center, c.normal, g.center, g.axis);
        return true;
      };
      const tangent = across.filter(([, edges]) => edges.some((e) => smooth[e] && along(e))).map(([n]) => n);
      if (tangent.length < 2) return;
      const radius = g.type === 'torus' ? g.minor : g.radius;
      out.push({ face: i, type: 'fillet', supports: [-1, -1], radius, convex: g.convex, tangent });
      return;
    }
    if (g?.type === 'cone' && g.convex) {
      // a chamfer on a round edge: the cone between a plane square to its axis and a cylinder about it (may meet adjacent chamfers along smooth straight generator lines)
      const planes = across.filter(([n, edges]) => {
        const h = topo.faces[n]!.geometry;
        return h?.type === 'plane' && parallel(h.normal, g.axis) && !edges.some((e) => smooth[e]);
      });
      const cyls = across.filter(([n, edges]) => {
        const h = topo.faces[n]!.geometry;
        return h?.type === 'cylinder' && h.convex && coaxial(h.origin, h.axis, g.apex, g.axis) && !edges.some((e) => smooth[e]);
      });
      const others = across.filter(([n]) => n !== planes[0]?.[0] && n !== cyls[0]?.[0]);
      if (planes.length === 1 && cyls.length === 1 && others.every(([, edges]) => edges.every((e) => smooth[e] && topo.edges[e]!.curve === 'line'))) {
        out.push({ face: i, type: 'chamfer', supports: [planes[0]![0], cyls[0]![0]], rims: [planes[0]![1], cyls[0]![1]] });
      }
      return;
    }
    if (g?.type !== 'plane') return;
    // A small cap at the narrow end of a drafted profile can also look like a strip between two walls.
    // If the whole rim is surrounded by walls of the same draft, keep the cap for layer detection.
    if (across.length >= 3) {
      const leans = across.map(([n]) => wallLean(topo.faces[n]!, g.normal));
      const lean = leans[0];
      if (lean !== null && lean !== undefined && lean > 0 && leans.every((x) => x !== null && Math.abs(x - lean) <= 1e-7)) return;
    }
    // a chamfer on a straight edge: a strip whose two longest edges are parallel lines between two planes that would meet outside it
    const own = topo.edges.map((e, ei) => ({ e, ei })).filter(({ e }) => e.faces.includes(i));
    const lines = own.filter(({ e }) => e.curve === 'line' && e.dir).sort((a, b) => b.e.length - a.e.length);
    if (lines.length < 2) return;
    const [l1, l2] = [lines[0]!, lines[1]!];
    if (!parallel(l1.e.dir!, l2.e.dir!)) return;
    if (own.some(({ e, ei }) => ei !== l1.ei && ei !== l2.ei && e.length > l2.e.length - 1e-9)) return;
    const s1 = l1.e.faces.find((n) => n !== i);
    const s2 = l2.e.faces.find((n) => n !== i);
    if (s1 === undefined || s2 === undefined || s1 === s2) return;
    const g1 = topo.faces[s1]!.geometry;
    const g2 = topo.faces[s2]!.geometry;
    if (g1?.type !== 'plane' || g2?.type !== 'plane' || parallel(g1.normal, g2.normal) || parallel(g1.normal, g.normal) || parallel(g2.normal, g.normal)) return;
    if (Math.abs(dot(g1.normal, g2.normal)) > Math.cos(MAX_DRAFT)) return;
    // where the two support planes meet: must be on the outside of the strip (a convex chamfer)
    const dir = unit(cross(g1.normal, g2.normal));
    const corner = planesMeet(g1, g2, dir);
    if (dot(sub(corner, g.origin), g.normal) <= TOL) return;
    // both supports must keep some of themselves beyond the chamfer
    const keeps = (s: number, rim: number[]) => {
      const rimDist = Math.max(...rim.map((e) => lineDistance(topo.edges[e]!.mid, corner, dir)));
      const far = Math.max(...topo.vertices.filter((v) => v.faces.includes(s)).map((v) => lineDistance(v.point, corner, dir)));
      return far > rimDist + 1e-6;
    };
    const rim1 = adj[i]!.get(s1)!;
    const rim2 = adj[i]!.get(s2)!;
    if (rim1.some((e) => smooth[e]) || rim2.some((e) => smooth[e])) return;
    if (across.some(([n, edges]) => n !== s1 && n !== s2 && edges.some((e) => smooth[e] && topo.edges[e]!.curve !== 'line'))) return;
    if (!keeps(s1, rim1) || !keeps(s2, rim2)) return;
    // a chamfer is narrower than either face it joins (every face of a box is a strip between two others: only the narrow one is a chamfer)
    const lineOf = (ei: number) => ({ o: topo.edges[ei]!.mid, d: unit(topo.edges[ei]!.dir!) });
    const widthFrom = (face: number, ei: number) => {
      const { o, d } = lineOf(ei);
      return Math.max(...topo.vertices.filter((v) => v.faces.includes(face)).map((v) => lineDistance(v.point, o, d)));
    };
    const strip = lineDistance(l2.e.mid, l1.e.mid, unit(l1.e.dir!));
    if (!(strip < widthFrom(s1, l1.ei) - 1e-6 && strip < widthFrom(s2, l2.ei) - 1e-6)) return;
    out.push({ face: i, type: 'chamfer', supports: [s1, s2], rims: [rim1, rim2] });
  });
  // a triangle where three chamfers meet is a corner piece, as a ball is where rounds meet: taken off with them, with no edge of its own
  const chamfers = new Set(out.filter((c) => c.type === 'chamfer').map((c) => c.face));
  topo.faces.forEach((f, i) => {
    const around = [...adj[i]!.keys()];
    if (f.geometry?.type === 'plane' && !chamfers.has(i) && around.length === 3 && around.every((n) => chamfers.has(n))) out.push({ face: i, type: 'chamfer', supports: [-1, -1] });
  });
  // a round's supports are the faces it is tangent to that are not rounds themselves (a chain of rounds runs on into the next one);
  // with other than two, it is a corner piece: taken off with the rest, with no edge of its own
  // a ball is only ever a corner piece, where rounds meet: it stays when anything it touches is not a round
  const roundFaces = new Set(out.filter((c) => c.type === 'fillet' && topo.faces[c.face]!.geometry!.type !== 'sphere').map((c) => c.face));
  for (let k = out.length - 1; k >= 0; k--) {
    const c = out[k]!;
    if (c.type === 'fillet' && topo.faces[c.face]!.geometry!.type === 'sphere' && !c.tangent!.every((n) => roundFaces.has(n))) out.splice(k, 1);
  }
  const rounds = new Set(out.filter((c) => c.type === 'fillet').map((c) => c.face));
  for (const c of out) {
    if (c.type !== 'fillet') continue;
    const s = c.tangent!.filter((n) => !rounds.has(n));
    c.supports = s.length === 2 ? [s[0]!, s[1]!] : [-1, -1];
  }
  // a round joins two faces that would meet at the edge it took off: between two parallel planes (the round end of a slot) there is no such edge, so
  // it is part of the profile, not a round
  return out.filter((c) => {
    if (c.type !== 'fillet' || c.supports[0] < 0) return true;
    const [a, b] = c.supports.map((k) => topo.faces[k]!.geometry);
    return !(a?.type === 'plane' && b?.type === 'plane' && parallel(a.normal, b.normal));
  });
}

/** A point on the line where two planes meet (the line runs along `dir`). */
function planesMeet(a: Extract<SurfaceGeometry, { type: 'plane' }>, b: Extract<SurfaceGeometry, { type: 'plane' }>, dir: Vec3): Vec3 {
  const da = dot(a.normal, a.origin);
  const db = dot(b.normal, b.origin);
  // p = (da (nb × d) + db (d × na)) / (d · (na × nb))
  const den = dot(dir, cross(a.normal, b.normal));
  const p = addv(cross(b.normal, dir).map((v) => v * da) as Vec3, cross(dir, a.normal), db);
  return [p[0] / den, p[1] / den, p[2] / den];
}

/** Where `p` is from a sharp edge's curve (a line: to the line; a circle: to the circle). */
function distanceToSharp(p: Vec3, s: SharpEdge): number {
  if (s.kind === 'line') return lineDistance(p, s.origin, s.dir);
  if (s.kind === 'sampled') {
    // to the polyline through the points: off the curve itself by at most the chords' sag, so only for telling near from far
    let best = Infinity;
    const n = s.points.length;
    for (let k = 0; k + 1 < n + (s.closed ? 1 : 0); k++) {
      const a = s.points[k]!;
      const b = s.points[(k + 1) % n]!;
      const ab = sub(b, a);
      const l2 = dot(ab, ab);
      const w = l2 > 0 ? Math.min(1, Math.max(0, dot(sub(p, a), ab) / l2)) : 0;
      best = Math.min(best, len(sub(p, addv(a, ab, w))));
    }
    return best;
  }
  const v = sub(p, s.center);
  const z = dot(v, s.normal);
  const rho = len(sub(v, [s.normal[0] * z, s.normal[1] * z, s.normal[2] * z]));
  return Math.hypot(rho - s.radius, z);
}

export { distanceToSharp };

function sharpOf(topo: Topology, ei: number): SharpEdge | null {
  const e = topo.edges[ei]!;
  const g = e.geometry;
  if (g?.type === 'line') {
    const ends = e.vertices.map((v) => topo.vertices[v]!.point);
    if (ends.length !== 2) return null;
    return { kind: 'line', origin: g.origin, dir: unit(g.dir), ends: [ends[0]!, ends[1]!] };
  }
  if (g?.type === 'circle') return { kind: 'circle', center: g.center, normal: unit(g.normal), radius: g.radius };
  return null;
}

/** Output faces of `deleteFaces` that come from input face `i`. */
function imagesOf(origins: { rel: string; kind?: string; index?: number }[][], i: number): number[] {
  return origins.flatMap((list, j) => (list.some((o) => (o.rel === 'same' || o.rel === 'modified') && o.kind === 'face' && o.index === i) ? [j] : []));
}

function analyticSharpOf(topo: Topology, c: BlendCandidate): SharpEdge | null {
  if (c.supports[0] < 0 || c.supports[1] < 0) return null;
  const g1 = topo.faces[c.supports[0]]!.geometry;
  const g2 = topo.faces[c.supports[1]]!.geometry;
  const gf = topo.faces[c.face]!.geometry;
  if (g1?.type === 'plane' && g2?.type === 'plane' && !parallel(g1.normal, g2.normal) && (gf?.type === 'cylinder' || gf?.type === 'plane')) {
    const dir = unit(cross(g1.normal, g2.normal));
    const origin = planesMeet(g1, g2, dir);
    const vs = topo.vertices.filter((v) => v.faces.includes(c.face)).map((v) => dot(sub(v.point, origin), dir));
    if (vs.length < 2) return null;
    const t0 = Math.min(...vs);
    const t1 = Math.max(...vs);
    if (t1 <= t0 + TOL) return null;
    return { kind: 'line', origin, dir, ends: [addv(origin, dir, t0), addv(origin, dir, t1)] };
  }
  if (gf?.type === 'torus') {
    const plane = g1?.type === 'plane' ? g1 : g2?.type === 'plane' ? g2 : null;
    const cyl = g1?.type === 'cylinder' ? g1 : g2?.type === 'cylinder' ? g2 : null;
    if (plane && cyl && parallel(plane.normal, cyl.axis)) {
      const n = unit(plane.normal);
      const center = addv(cyl.origin, n, dot(sub(plane.origin, cyl.origin), n));
      return { kind: 'circle', center, normal: n, radius: cyl.radius };
    }
  }
  return null;
}

/**
 * C2: the faces with no simple surface that are rolling-ball rounds of one radius between two faces (`Kernel.rollingBall`), as round candidates. Their
 * supports are two of the faces they are tangent to that are not themselves such faces: the pair the ball rolls on best, when more than two are tangent
 * (a round that runs into an analytic round at its end is tangent to that too). How far off a ball may be is the largest of `ROLLING_BALL_TOLERANCE`,
 * `NOMINATE_BALL_RELATIVE` of its radius, and twice how far apart the face and its neighbours are in the file (ADR 0249: a round exported 1e-4 off its
 * supports): this only nominates, the comparison after the rebuild decides (a face nominated wrongly gets the whole part refused, never accepted).
 */
function freeRounds(kernel: Kernel, shape: ShapeId, topo: Topology, odd: number[], smooth: boolean[], adj: Map<number, number[]>[]): BlendCandidate[] {
  const tangent = (i: number) => [...adj[i]!.entries()].filter(([, edges]) => edges.some((e) => smooth[e])).map(([n]) => n);
  const maybe = new Set(odd.filter((i) => tangent(i).length >= 2));
  if (maybe.size === 0) return [];
  const gap = kernel.fileTolerance(shape).faces;
  type Ball = NonNullable<ReturnType<Kernel['rollingBall']>>;
  type Best = { pair: [number, number]; ball: Ball };
  // each face and pair asked of the kernel once: the same pair is wanted again below
  const asked = new Map<string, Ball | null>();
  const ballOf = (i: number, pair: [number, number]): Ball | null => {
    const key = `${i}:${pair[0]},${pair[1]}`;
    if (!asked.has(key)) {
      // asked with no limit, the limit is applied here, where the radius is known
      const ball = kernel.rollingBall(shape, i, pair, Infinity);
      asked.set(key, ball && ball.deviation <= Math.max(ROLLING_BALL_TOLERANCE, NOMINATE_BALL_RELATIVE * ball.radius, 2 * (gap[i] ?? 0)) ? ball : null);
    }
    return asked.get(key)!;
  };
  const pairsOf = (supports: number[]): [number, number][] => supports.flatMap((a, k) => supports.slice(k + 1).map((b): [number, number] => [a, b]));
  const bestOf = (i: number, supports: number[]): Best | null => {
    let best: Best | null = null;
    for (const pair of pairsOf(supports)) {
      const ball = ballOf(i, pair);
      if (ball && (!best || ball.deviation < best.ball.deviation)) best = { pair, ball };
    }
    return best;
  };
  // Every tangent neighbour may be a support, freeform ones too (ADR 0255): a spline wall rounded along two of its edges is tangent to both rounds, so it
  // is among `maybe` itself, and taking `maybe` out of the supports left both rounds with none. A face found a round is no support, though: each round
  // takes its best pair among the faces that are not rounds. (Before 2026-12-01 every pair of every face was asked first, and a round whose best pair
  // took a round was asked again without them: the same answer, since a best pair that takes no round is also the best among those that do not.)
  //
  // Whether a face is a round wants only one pair that holds, so the likelier pairs are asked first: supports whose own sections are not arcs of one
  // circle size before those whose are (such a support is usually the next piece of the same round, or another round). Asking every pair first was most
  // of recognition's time: a round cut at its spline wall's joints (ADR 0265) is tangent to the next piece of itself, and a piece asked as a support of
  // its neighbour takes 2–4.8 s a pair, the ball's centres nearly all past that piece's end (rolling-ball fuzz seed 42: 18 of 24 pairs, 43 of 44 s of
  // recognition, 2026-12-01).
  const arcs = new Map<number, boolean>();
  const arcLike = (n: number): boolean => {
    if (!arcs.has(n)) arcs.set(n, kernel.arcSections(shape, n) !== null);
    return arcs.get(n)!;
  };
  const isRound = (i: number): boolean => {
    const pairs = pairsOf(tangent(i));
    const rank = (p: [number, number]) => p.filter(arcLike).length;
    return pairs.sort((x, y) => rank(x) - rank(y)).some((pair) => ballOf(i, pair) !== null);
  };
  const rounds = new Set([...maybe].filter(isRound));
  return [...rounds].flatMap((i): BlendCandidate[] => {
    const best = bestOf(i, tangent(i).filter((n) => !rounds.has(n)));
    return best ? [{ face: i, type: 'fillet', supports: best.pair, radius: best.ball.radius, convex: best.ball.convex, tangent: tangent(i), free: true }] : [];
  });
}

function removeBlends(
  kernel: Kernel,
  shape: ShapeId,
  topo: Topology,
  cands: BlendCandidate[],
  skipDeleteFaces = false,
): { shape: ShapeId; records: BlendRecord[]; removed: number; analyticOnly?: boolean } | null {
  if (cands.length === 0) return null;
  // a round with no simple surface is never taken off (C2.8): its sharp edge is where its supports' surfaces meet, and the base is read around it
  const free = cands.some((c) => c.free);
  if (skipDeleteFaces || free) {
    const sharpOfCand = (c: BlendCandidate): SharpEdge | null => {
      // a round on two planes, or a ring on a plane and a cylinder about its axis, has its edge in closed form; any other (C4: a drafted part's cones
      // and tilted planes) is where its supports' surfaces meet, as a round with no simple surface's is
      const closedForm = c.free ? null : analyticSharpOf(topo, c);
      if (closedForm || (!c.free && c.type !== 'fillet')) return closedForm;
      const s = kernel.sharpEdge(shape, c.face, c.supports);
      return s ? { kind: 'sampled', points: s.points, closed: s.closed } : null;
    };
    const analyticSh = cands.filter((c) => c.supports[0] >= 0).map((c) => ({ c, s: sharpOfCand(c) }));
    if (free) {
      const lost = analyticSh.filter((x) => x.s === null).map((x) => x.c.face);
      if (lost.length) throw new RecognizeError(t('recognize.blendNoEdge', { faces: describe(topo, lost) }));
    }
    if (analyticSh.length > 0 && analyticSh.every((x) => x.s !== null)) {
      const fillets = new Map<string, FilletRecord>();
      const chamfer: ChamferRecord = { type: 'chamfer', edges: [] };
      // one round that OCCT made as several faces on the same two supports (ADR 0259 slice 4b: a round along a loft wall, split where the wall's spline
      // is, fitted r 0.29999998 and 0.29999979): one record, else the first fillet takes the whole edge on the rebuilt body and the next finds none
      const bySupports = new Map<string, string>();
      for (const { c, s } of analyticSh) {
        if (c.type === 'fillet') {
          const pair = `${c.convex === false ? '0' : '1'}:${[...c.supports].sort((a, b) => a - b).join(',')}`;
          const same = bySupports.get(pair);
          const key = same && Math.abs(fillets.get(same)!.radius - c.radius!) <= ROLLING_BALL_TOLERANCE ? same : `${c.convex === false ? '0' : '1'}:${c.radius!.toPrecision(12)}`;
          if (!same) bySupports.set(pair, key);
          const rec = fillets.get(key) ?? { type: 'fillet' as const, radius: c.radius!, edges: [], convex: c.convex };
          rec.edges.push(s!);
          fillets.set(key, rec);
        } else {
          const g1 = topo.faces[c.supports[0]]!.geometry!;
          const g2 = topo.faces[c.supports[1]]!.geometry!;
          const d1 = Math.max(...c.rims![0].map((e) => distanceToSharp(topo.edges[e]!.mid, s!)));
          const d2 = Math.max(...c.rims![1].map((e) => distanceToSharp(topo.edges[e]!.mid, s!)));
          chamfer.edges.push({ edge: s!, distances: [d1, d2], supports: [g1, g2] });
        }
      }
      const records: BlendRecord[] = [
        ...(chamfer.edges.length ? [chamfer] : []),
        ...[...fillets.values()].sort((x, y) => (x.convex === false ? 0 : 1) - (y.convex === false ? 0 : 1) || y.radius - x.radius),
      ];
      return { shape, records, removed: cands.length, analyticOnly: true };
    }
  }
  let kept = cands;
  let r: ReturnType<Kernel['deleteFaces']> | null = null;
  try {
    r = kernel.deleteFaces(shape, kept.map((c) => c.face));
  } catch (e) {
    if (!(e instanceof KernelError)) throw e;
    // some of them cannot come off (a slot's round end has no corner to go back to), and some can alone but not together: add them one at a time, keep what still comes off, and leave the rest in the body
    kept = [];
    for (const c of cands) {
      try {
        const next = kernel.deleteFaces(shape, [...kept, c].map((x) => x.face));
        if (r) kernel.release(r.shape);
        r = next;
        kept = [...kept, c];
      } catch (err) {
        if (!(err instanceof KernelError)) throw err;
      }
    }
    if (!r) return null;
  }
  const after = readTopology(kernel, r.shape);
  const oldMids = topo.edges.map((e) => e.mid);
  const isNew = (ei: number) => !oldMids.some((m) => len(sub(m, after.edges[ei]!.mid)) <= TOL);
  const fillets = new Map<string, FilletRecord>();
  const chamfer: ChamferRecord = { type: 'chamfer', edges: [] };
  for (const c of kept) {
    if (c.supports[0] < 0) continue;
    const [a, b] = c.supports.map((s) => new Set(imagesOf(r!.faceOrigins as never, s))) as [Set<number>, Set<number>];
    const edges = after.edges.flatMap((e, ei) => {
      const fs = [...new Set(e.faces)];
      return fs.length === 2 && ((a.has(fs[0]!) && b.has(fs[1]!)) || (a.has(fs[1]!) && b.has(fs[0]!))) && isNew(ei) ? [ei] : [];
    });
    const sharp = edges.map((ei) => sharpOf(after, ei));
    if (sharp.length === 0 && c.type === 'chamfer') {
      // The support planes still define the edge when the removal history does not identify it.
      // Reconstruction must find that edge on the rebuilt base and pass the solid comparison.
      const analytic = analyticSharpOf(topo, c);
      if (analytic) sharp.push(analytic);
    }
    if (sharp.length === 0 || sharp.some((s) => !s)) {
      kernel.release(r.shape);
      throw new RecognizeError(t('recognize.blendNoEdge', { faces: describe(topo, [c.face]) }));
    }
    if (c.type === 'fillet') {
      const key = `${c.convex === false ? '0' : '1'}:${c.radius!.toPrecision(12)}`;
      const rec = fillets.get(key) ?? { type: 'fillet' as const, radius: c.radius!, edges: [], convex: c.convex };
      rec.edges.push(...(sharp as SharpEdge[]));
      fillets.set(key, rec);
    } else {
      const g1 = topo.faces[c.supports[0]]!.geometry!;
      const g2 = topo.faces[c.supports[1]]!.geometry!;
      for (const s of sharp as SharpEdge[]) {
        const d1 = Math.max(...c.rims![0].map((e) => distanceToSharp(topo.edges[e]!.mid, s)));
        const d2 = Math.max(...c.rims![1].map((e) => distanceToSharp(topo.edges[e]!.mid, s)));
        chamfer.edges.push({ edge: s, distances: [d1, d2], supports: [g1, g2] });
      }
    }
  }
  const records: BlendRecord[] = [
    ...(chamfer.edges.length ? [chamfer] : []),
    ...[...fillets.values()].sort((x, y) => (x.convex === false ? 0 : 1) - (y.convex === false ? 0 : 1) || y.radius - x.radius),
  ];
  return { shape: r.shape, records, removed: kept.length };
}

// ------------------------------------------------------------------ holes

function curvedRimHole(
  topo: Topology,
  adj: Map<number, number[]>[],
  group: Set<number>,
  faces: number[],
  axis: { origin: Vec3; dir: Vec3 },
  radius: number,
  unremovedBlends?: Set<number>,
): HoleRecord | null {
  for (const k of faces) {
    const fg = topo.faces[k]!.geometry;
    if (fg?.type !== 'cylinder' || fg.convex || Math.abs(fg.radius - radius) > TOL) return null;
  }
  const pts: Vec3[] = [];
  for (const e of topo.edges) {
    if (!e.faces.some((fi) => group.has(fi))) continue;
    if (e.faces.some((fi) => !group.has(fi)) && e.curve === 'line' && e.dir && parallel(e.dir, axis.dir)) return null;
    pts.push(e.mid);
    for (const vi of e.vertices) pts.push(topo.vertices[vi]!.point);
  }
  if (pts.length < 2) return null;
  const zs = pts.map((p) => dot(sub(p, axis.origin), axis.dir));
  const zMin = Math.min(...zs);
  const zMax = Math.max(...zs);
  if (zMax - zMin <= TOL) return null;

  for (const k of faces) {
    for (const [n, edges] of adj[k]!) {
      if (group.has(n) || unremovedBlends?.has(n)) continue;
      const nf = topo.faces[n]!.geometry;
      if (nf?.type !== 'plane' || !parallel(nf.normal, axis.dir)) continue;
      if (!edges.every((ei) => topo.edges[ei]!.geometry?.type === 'circle')) continue;
      const zEnter = dot(sub(nf.origin, axis.origin), axis.dir);
      const sign = Math.sign((zMin + zMax) / 2 - zEnter);
      if (sign === 0) continue;
      const down: Vec3 = [axis.dir[0] * sign, axis.dir[1] * sign, axis.dir[2] * sign];
      if (dot(nf.normal, down) > -0.5) continue;
      const otherFaces = [...new Set(faces.flatMap((fi) => [...adj[fi]!.keys()]).filter((fi) => !group.has(fi) && !unremovedBlends?.has(fi) && fi !== n))];
      const exitsExterior = otherFaces.some((fi) => {
        const og = topo.faces[fi]!.geometry;
        if (!og) return false;
        if (og.type === 'plane' && dot(og.normal, down) > 0.5) return true;
        if ('convex' in og && og.convex) return true;
        return false;
      });
      const entrance = addv(axis.origin, axis.dir, zEnter);
      if (exitsExterior) return { kind: 'straight', entrance, down, radius, depth: null };
      const farDepth = Math.max(...zs.map((zz) => (zz - zEnter) * sign));
      const maxBodyDepth = Math.max(...topo.vertices.map((v) => dot(sub(v.point, entrance), down)));
      if (farDepth > TOL && farDepth < maxBodyDepth - TOL) {
        return { kind: 'straight', entrance, down, radius, depth: farDepth + Math.min(radius, (maxBodyDepth - farDepth) * 0.5) };
      }
    }
  }

  const zMid = (zMin + zMax) / 2;
  const sideAdj = (loSide: boolean) => {
    const faceSet = new Set<number>();
    for (const k of faces) {
      for (const [n, edges] of adj[k]!) {
        if (group.has(n) || unremovedBlends?.has(n)) continue;
        const onSide = edges.some((ei) => {
          const e = topo.edges[ei]!;
          const ez = dot(sub(e.mid, axis.origin), axis.dir);
          return loSide ? ez <= zMid : ez >= zMid;
        });
        if (onSide) faceSet.add(n);
      }
    }
    return [...faceSet];
  };
  const adjLo = sideAdj(true);
  const adjHi = sideAdj(false);
  const isExterior = (fi: number) => {
    const og = topo.faces[fi]!.geometry;
    return !!og && ((og.type === 'plane') || ('convex' in og && og.convex));
  };
  const loExt = adjLo.some(isExterior);
  const hiExt = adjHi.some(isExterior);
  if (loExt && !hiExt) {
    const down: Vec3 = unit(axis.dir);
    return { kind: 'straight', entrance: addv(axis.origin, axis.dir, zMin), down, radius, depth: (zMax - zMin) + radius };
  }
  if (hiExt && !loExt) {
    const d = unit(axis.dir);
    const down: Vec3 = [-d[0], -d[1], -d[2]];
    return { kind: 'straight', entrance: addv(axis.origin, axis.dir, zMax), down, radius, depth: (zMax - zMin) + radius };
  }

  return { kind: 'straight', entrance: addv(axis.origin, axis.dir, zMin), down: unit(axis.dir), radius, depth: null };
}

function findHoles(topo: Topology, adj: Map<number, number[]>[], unremovedBlends?: Set<number>): { record: HoleRecord; faces: number[] }[] {
  const out: { record: HoleRecord; faces: number[] }[] = [];
  const taken = new Set<number>();
  topo.faces.forEach((f, i) => {
    const g = f.geometry;
    if (taken.has(i) || g?.type !== 'cylinder' || g.convex) return;
    const axis = { origin: g.origin, dir: unit(g.axis) };
    // the faces of the hole: concave cylinders and cones about the axis, and planes square to it bounded only by circles about it
    const member = (n: number) => {
      const h = topo.faces[n]!.geometry;
      if (!h) return false;
      if (h.type === 'cylinder') return !h.convex && coaxial(h.origin, h.axis, axis.origin, axis.dir);
      if (h.type === 'cone') return !h.convex && coaxial(h.apex, h.axis, axis.origin, axis.dir);
      if (h.type === 'plane') {
        if (!parallel(h.normal, axis.dir)) return false;
        // a floor of the hole (its bottom, the step of a counterbore): bounded only by circles about the axis, each against a wall of the hole.
        // The end of a boss the hole is drilled into is bounded by the boss's own (convex) wall, so it is where the hole enters, not part of it.
        return topo.edges.every((e, ei) => {
          if (!e.faces.includes(n)) return true;
          if (e.geometry?.type !== 'circle' || !coaxial(e.geometry.center, e.geometry.normal, axis.origin, axis.dir, TOL)) return false;
          const other = e.faces.find((k) => k !== n);
          const g = other === undefined ? undefined : topo.faces[other]!.geometry;
          return ei >= 0 && !!g && ((g.type === 'cylinder' && !g.convex && coaxial(g.origin, g.axis, axis.origin, axis.dir)) || (g.type === 'cone' && !g.convex && coaxial(g.apex, g.axis, axis.origin, axis.dir)));
        });
      }
      return false;
    };
    const group = new Set([i]);
    const queue = [i];
    while (queue.length) {
      const k = queue.pop()!;
      for (const n of adj[k]!.keys()) if (!group.has(n) && member(n)) (group.add(n), queue.push(n));
    }
    const faces = [...group];
    // the rims: circles where the hole meets the rest of the body
    const rims: { z: number; r: number; face: number; center: Vec3 }[] = [];
    const z = (p: Vec3) => dot(sub(p, axis.origin), axis.dir);
    for (const k of faces) for (const [n, edges] of adj[k]!) {
      if (group.has(n) || unremovedBlends?.has(n)) continue;
      for (const e of edges) {
        const c = topo.edges[e]!.geometry;
        if (c?.type !== 'circle') {
          const rec = curvedRimHole(topo, adj, group, faces, axis, g.radius, unremovedBlends);
          if (rec) {
            for (const fi of faces) taken.add(fi);
            out.push({ record: rec, faces });
          }
          return;
        }
        const nGeom = topo.faces[n]!.geometry;
        const rimZ = nGeom?.type === 'plane' && parallel(nGeom.normal, axis.dir) ? z(nGeom.origin) : z(c.center);
        const rimCenter = nGeom?.type === 'plane' && parallel(nGeom.normal, axis.dir) ? addv(axis.origin, axis.dir, rimZ) : c.center;
        rims.push({ z: rimZ, r: c.radius, face: n, center: rimCenter });
      }
    }
    const levels = [...new Map(rims.map((r) => [r.z.toFixed(6), r])).values()];
    if (levels.length < 1 || levels.length > 2) return;
    // the profile of the hole in (radius, depth), from each face
    type Piece = { z0: number; z1: number; r0: number; r1: number; plane: boolean };
    const pieces: Piece[] = [];
    for (const k of faces) {
      const circles = topo.edges.filter((e) => e.faces.includes(k) && e.geometry?.type === 'circle').map((e) => e.geometry as Extract<typeof e.geometry, { type: 'circle' }>);
      const zs = circles.map((c) => ({ z: z(c.center), r: c.radius }));
      if (unremovedBlends?.size && topo.faces[k]!.geometry?.type === 'cylinder') {
        for (const [n, edges] of adj[k]!) {
          if (group.has(n) || unremovedBlends.has(n)) continue;
          const nGeom = topo.faces[n]!.geometry;
          if (nGeom?.type === 'plane' && parallel(nGeom.normal, axis.dir)) {
            for (const e of edges) {
              const c = topo.edges[e]!.geometry;
              if (c?.type === 'circle') zs.push({ z: z(nGeom.origin), r: c.radius });
            }
          }
        }
      }
      // the point of a drill: a cone with one circle, its other end its apex (on the axis, radius 0)
      const g = topo.faces[k]!.geometry!;
      if (g.type === 'cone' && zs.length === 1 && lineDistance(g.apex, axis.origin, axis.dir) <= TOL) zs.push({ z: z(g.apex), r: 0 });
      if (zs.length === 0) return;
      const lo = zs.reduce((a, b) => (b.z < a.z ? b : a));
      const hi = zs.reduce((a, b) => (b.z > a.z ? b : a));
      const plane = topo.faces[k]!.geometry!.type === 'plane';
      pieces.push({ z0: lo.z, z1: hi.z, r0: plane ? Math.min(...zs.map((q) => q.r)) : lo.r, r1: plane ? Math.max(...zs.map((q) => q.r)) : hi.r, plane });
    }
    for (const entranceAt of levels) {
      const other = levels.find((l) => l !== entranceAt);
      const ef = topo.faces[entranceAt.face]!.geometry;
      if (ef?.type !== 'plane' || !parallel(ef.normal, axis.dir)) continue;
      // depth runs from the entrance into the material
      const sign = levels.length === 2 ? Math.sign(other!.z - entranceAt.z) : Math.sign(pieces.reduce((a, p) => a + (p.z0 + p.z1) / 2, 0) / pieces.length - entranceAt.z);
      if (sign === 0) continue;
      const down: Vec3 = [axis.dir[0] * sign, axis.dir[1] * sign, axis.dir[2] * sign];
      // the hole enters through a face that faces out against the way it is drilled (the material is behind it)
      if (dot(ef.normal, down) > -0.5) continue;
      const depthOf = (zz: number) => (zz - entranceAt.z) * sign;
      const wallsRaw = pieces.filter((p) => !p.plane).map((p) => {
        const a = { d: depthOf(p.z0), r: p.r0 };
        const b = { d: depthOf(p.z1), r: p.r1 };
        return a.d < b.d ? { d0: a.d, d1: b.d, r0: a.r, r1: b.r } : { d0: b.d, d1: a.d, r0: b.r, r1: a.r };
      }).sort((p, q) => p.d0 - q.d0);
      const walls: typeof wallsRaw = [];
      for (const w of wallsRaw) {
        const prev = walls[walls.length - 1];
        if (prev && Math.abs(prev.d0 - w.d0) <= TOL && Math.abs(prev.d1 - w.d1) <= TOL && Math.abs(prev.r0 - w.r0) <= TOL && Math.abs(prev.r1 - w.r1) <= TOL) continue;
        walls.push(w);
      }
      const floors = pieces.filter((p) => p.plane).map((p) => ({ d: depthOf(p.z0), rIn: p.r0, rOut: p.r1 }));
      // the walls follow one another from the entrance down
      if (walls.length === 0 || Math.abs(walls[0]!.d0) > TOL) continue;
      let ok = true;
      for (let k = 1; k < walls.length; k++) if (Math.abs(walls[k]!.d0 - walls[k - 1]!.d1) > TOL) ok = false;
      if (!ok) continue;
      const through = levels.length === 2;
      // a drill point at the bottom of a blind hole: the last wall narrows to the axis, from where the wall before it ends
      let tip: number | undefined;
      const point = walls[walls.length - 1]!;
      const before = walls[walls.length - 2];
      if (!through && before && Math.abs(point.r0 - point.r1) > TOL && point.r1 <= TOL && Math.abs(point.r0 - before.r1) <= TOL && point.d1 > point.d0 + TOL) {
        tip = 2 * Math.atan2(point.r0, point.d1 - point.d0);
        walls.pop();
      }
      const bottom = through || tip !== undefined ? 0 : 1;
      const last = walls[walls.length - 1]!;
      if (through && Math.abs(last.d1 - depthOf(other!.z)) > TOL) continue;
      // through: the far rim is where the hole leaves the body, so a plane there faces on along the hole; a floor facing back up it (with a pin
      // standing on it) is the bottom of a bore, not an exit
      const exit = through ? topo.faces[other!.face]!.geometry : undefined;
      if (exit?.type === 'plane' && dot(exit.normal, down) < 0.5) continue;
      // a blind hole's bottom needs no check of its own: with the hole's every rim at the entrance, the last wall ends on a floor of the group (a
      // disc), and anything standing in it (a pin) is a second rim, which makes the group not a blind hole (mutation-checked, DEV_LOG 2026-11-06)
      const cyl = (w: (typeof walls)[number]) => Math.abs(w.r0 - w.r1) <= TOL;
      const center = addv(axis.origin, axis.dir, entranceAt.z);
      const maxAlongDown = Math.max(...topo.vertices.map((v) => dot(sub(v.point, center), down)));
      const depth = through && maxAlongDown <= last.d1 + TOL ? null : last.d1;
      let record: HoleRecord | null = null;
      if (walls.length === 1 && cyl(walls[0]!) && floors.length === bottom) {
        record = { kind: 'straight', entrance: center, down, radius: walls[0]!.r0, depth };
      } else if (walls.length === 2 && cyl(walls[0]!) && cyl(walls[1]!) && walls[0]!.r0 > walls[1]!.r0 + TOL) {
        const step = floors.find((fl) => Math.abs(fl.d - walls[0]!.d1) <= TOL && Math.abs(fl.rIn - walls[1]!.r0) <= TOL && Math.abs(fl.rOut - walls[0]!.r0) <= TOL);
        if (step && floors.length === bottom + 1) record = { kind: 'counterbore', entrance: center, down, radius: walls[1]!.r0, depth, cbRadius: walls[0]!.r0, cbDepth: walls[0]!.d1 };
      } else if (walls.length === 2 && !cyl(walls[0]!) && cyl(walls[1]!) && walls[0]!.r0 > walls[0]!.r1 + TOL && Math.abs(walls[0]!.r1 - walls[1]!.r0) <= TOL && floors.length === bottom) {
        const half = Math.atan2(walls[0]!.r0 - walls[0]!.r1, walls[0]!.d1 - walls[0]!.d0);
        record = { kind: 'countersink', entrance: center, down, radius: walls[1]!.r0, depth, csRadius: walls[0]!.r0, csAngle: 2 * half };
      }
      if (record) {
        if (tip !== undefined) record.tip = tip;
        for (const k of faces) taken.add(k);
        out.push({ record, faces });
        break;
      }
    }
  });
  return out;
}

// ------------------------------------------------------------------ base body

/** The centre of the circle through three points, or null when they lie on a line. */
function circleThrough(a: readonly number[], m: readonly number[], b: readonly number[]): [number, number] | null {
  const [ax, ay, bx, by, cx, cy] = [a[0]!, a[1]!, m[0]!, m[1]!, b[0]!, b[1]!];
  const det = 2 * (ax * (by - cy) + bx * (cy - ay) + cx * (ay - by));
  if (Math.abs(det) < 1e-14) return null;
  const [s1, s2, s3] = [ax * ax + ay * ay, bx * bx + by * by, cx * cx + cy * cy];
  return [(s1 * (by - cy) + s2 * (cy - ay) + s3 * (ay - by)) / det, (s1 * (cx - bx) + s2 * (ax - cx) + s3 * (bx - ax)) / det];
}

/** A section's splines as biarcs, with the bound that was proved kept in `approx`. */
function asBiarcs(edges: (SectionEdge | NurbsSectionEdge)[], approx: SplineApproximation): (SectionEdge | NurbsSectionEdge)[] {
  return edges.flatMap((e): (SectionEdge | NurbsSectionEdge)[] => {
    if (e.kind !== 'bezier') return [e];
    approx.used = true;
    const pieces = e.spans.flatMap((span) => biarcEnvelope(span, approx.tolerance).pieces);
    return pieces.map((p): SectionEdge => {
      approx.bound = Math.max(approx.bound, p.bound);
      const [a, b]: [P2, P2] = [[p.from[0], p.from[1]], [p.to[0], p.to[1]]];
      const c = p.kind === 'arc' ? circleThrough(p.from, p.mid, p.to) : null;
      return c ? { kind: 'arc', c, r: Math.hypot(a[0] - c[0], a[1] - c[1]), a, b, mid: [p.mid[0], p.mid[1]] } : { kind: 'line', a, b };
    });
  });
}

/**
 * C4: a section through a face stored as a spline comes back as a spline curve even where the face is a plane or a cylinder. Each such curve that is a
 * straight line, an arc or a whole circle to within `tol` (every one of 9 points on each of its spans) is given as that; the rest are left as they
 * are. Only asked when some face of the body was read as a simple surface, with the largest allowance one of them was given.
 */
function asSimple(edges: (SectionEdge | NurbsSectionEdge)[], tol: number): (SectionEdge | NurbsSectionEdge)[] {
  return edges.map((e): SectionEdge | NurbsSectionEdge => {
    // a wall read exactly that is flat (a plane stored as a spline) gives a spline of degree 1 between two poles: a line
    if (e.kind === 'nurbs' && e.degree === 1 && e.poles.length === 2) return { kind: 'line', a: e.a, b: e.b };
    if (e.kind !== 'bezier') return e;
    const pts: P2[] = [];
    for (const span of e.spans) {
      for (let k = 0; k <= 8; k++) {
        if (k === 0 && pts.length) continue;
        // de Casteljau on the homogeneous poles
        let row = span.map((q) => [...q]);
        const u = k / 8;
        while (row.length > 1) row = row.slice(1).map((q, i) => q.map((x, c) => row[i]![c]! * (1 - u) + x * u));
        const [x, y, , w] = row[0]!;
        pts.push([x! / w!, y! / w!]);
      }
    }
    if (pts.length < 3 || pts.some((q) => !Number.isFinite(q[0]) || !Number.isFinite(q[1]))) return e;
    const a = pts[0]!;
    const b = pts[pts.length - 1]!;
    const chord = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const closed = chord <= tol;
    if (!closed && pts.every((q) => Math.abs((q[0] - a[0]) * (b[1] - a[1]) - (q[1] - a[1]) * (b[0] - a[0])) / chord <= tol)) {
      // in order along it, or it is a curve that doubles back on a line
      const along = pts.map((q) => ((q[0] - a[0]) * (b[0] - a[0]) + (q[1] - a[1]) * (b[1] - a[1])) / chord);
      return along.every((x, i) => i === 0 || x > along[i - 1]!) ? { kind: 'line', a, b } : e;
    }
    const n = pts.length;
    const three: [P2, P2, P2] = closed ? [a, pts[Math.floor(n / 3)]!, pts[Math.floor((2 * n) / 3)]!] : [a, pts[Math.floor(n / 2)]!, b];
    const c = circleThrough(three[0], three[1], three[2]);
    if (!c) return e;
    const r = Math.hypot(a[0] - c[0], a[1] - c[1]);
    if (!(r > tol) || !pts.every((q) => Math.abs(Math.hypot(q[0] - c[0], q[1] - c[1]) - r) <= tol)) return e;
    // going one way round, less than a full turn between neighbours (so the arc is the curve's own stretch of the circle)
    const ang = pts.map((q) => Math.atan2(q[1] - c[1], q[0] - c[0]));
    let total = 0;
    let sign = 0;
    for (let i = 1; i < n; i++) {
      let d = ang[i]! - ang[i - 1]!;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      if (d === 0 || (sign !== 0 && Math.sign(d) !== sign)) return e;
      sign = Math.sign(d);
      total += Math.abs(d);
    }
    if (closed) return Math.abs(total - 2 * Math.PI) <= 1e-6 ? { kind: 'circle', c, r } : e;
    return total < 2 * Math.PI - 1e-9 ? { kind: 'arc', c, r, a, b, mid: three[1] } : e;
  });
}

/**
 * C4: where the pieces of a section do not quite meet (faces of a file that meet only to a tolerance, each read as its own simple surface), each corner
 * between two lines or arcs is put where their own line or circle cross, when that is within `tol` of both ends; the pieces stay on their curves.
 * A corner with a spline piece, or whose curves do not cross that near (parallel lines, circles apart), is left as it is.
 */
function healCorners(loops: Loop[], tol: number): Loop[] {
  type Curve = { kind: 'line'; o: P2; d: P2 } | { kind: 'circle'; c: P2; r: number };
  const curveOf = (g: Loop['segs'][number]): Curve | null => {
    if (g.kind === 'line') {
      const l = Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]);
      return l > 0 ? { kind: 'line', o: g.a, d: [(g.b[0] - g.a[0]) / l, (g.b[1] - g.a[1]) / l] } : null;
    }
    return g.kind === 'arc' ? { kind: 'circle', c: g.c, r: g.r } : null;
  };
  const near = (cands: P2[], q: P2): P2 | null => cands.reduce<P2 | null>((best, x) => (!best || Math.hypot(x[0] - q[0], x[1] - q[1]) < Math.hypot(best[0] - q[0], best[1] - q[1]) ? x : best), null);
  const lineCircle = (l: Extract<Curve, { kind: 'line' }>, k: Extract<Curve, { kind: 'circle' }>): P2[] => {
    const w: P2 = [k.c[0] - l.o[0], k.c[1] - l.o[1]];
    const along = w[0] * l.d[0] + w[1] * l.d[1];
    const foot: P2 = [l.o[0] + l.d[0] * along, l.o[1] + l.d[1] * along];
    const h2 = k.r * k.r - ((foot[0] - k.c[0]) ** 2 + (foot[1] - k.c[1]) ** 2);
    // touching to within the tolerance: the one point
    if (h2 < 0) return Math.sqrt(-h2) <= Math.sqrt(2 * k.r * tol) ? [foot] : [];
    const h = Math.sqrt(h2);
    return [[foot[0] + l.d[0] * h, foot[1] + l.d[1] * h], [foot[0] - l.d[0] * h, foot[1] - l.d[1] * h]];
  };
  const cross = (x: Curve, y: Curve): P2[] => {
    if (x.kind === 'line' && y.kind === 'line') {
      const den = x.d[0] * y.d[1] - x.d[1] * y.d[0];
      if (Math.abs(den) < 1e-9) return [];
      const k = ((y.o[0] - x.o[0]) * y.d[1] - (y.o[1] - x.o[1]) * y.d[0]) / den;
      return [[x.o[0] + x.d[0] * k, x.o[1] + x.d[1] * k]];
    }
    if (x.kind === 'line' && y.kind === 'circle') return lineCircle(x, y);
    if (x.kind === 'circle' && y.kind === 'line') return lineCircle(y, x);
    const [a, b] = [x, y] as [Extract<Curve, { kind: 'circle' }>, Extract<Curve, { kind: 'circle' }>];
    const dx = b.c[0] - a.c[0];
    const dy = b.c[1] - a.c[1];
    const dist = Math.hypot(dx, dy);
    if (!(dist > 1e-12)) return [];
    // the line through the two crossings, then that line with the first circle
    const m = (dist * dist + a.r * a.r - b.r * b.r) / (2 * dist);
    return lineCircle({ kind: 'line', o: [a.c[0] + (dx / dist) * m, a.c[1] + (dy / dist) * m], d: [-dy / dist, dx / dist] }, a);
  };
  return loops.map((loop) => {
    const segs = loop.segs.map((g) => ({ ...g }));
    const n = segs.length;
    if (n < 2) return loop;
    let moved = false;
    for (let i = 0; i < n; i++) {
      const g = segs[i]!;
      const h = segs[(i + 1) % n]!;
      if (g.kind === 'circle' || h.kind === 'circle') continue;
      const gap = Math.hypot(g.b[0] - h.a[0], g.b[1] - h.a[1]);
      if (gap <= 1e-13) continue;
      const [cg, ch] = [curveOf(g), curveOf(h)];
      if (!cg || !ch) continue;
      const mid: P2 = [(g.b[0] + h.a[0]) / 2, (g.b[1] + h.a[1]) / 2];
      const x = near(cross(cg, ch), mid);
      if (!x || Math.hypot(x[0] - g.b[0], x[1] - g.b[1]) > 2 * tol || Math.hypot(x[0] - h.a[0], x[1] - h.a[1]) > 2 * tol) continue;
      g.b = x;
      h.a = x;
      moved = true;
    }
    return moved ? { ...loop, segs } : loop;
  });
}

function sectionRect(frame: Frame, box: { min: Vec3; max: Vec3 }, half: boolean) {
  const corners: Vec3[] = [];
  for (const x of [box.min[0], box.max[0]]) for (const y of [box.min[1], box.max[1]]) for (const z of [box.min[2], box.max[2]]) corners.push([x, y, z]);
  const us = corners.map((c) => dot(sub(c, frame.origin), frame.xDir));
  const vs = corners.map((c) => dot(sub(c, frame.origin), frame.yDir));
  const pad = 1 + 0.01 * Math.hypot(...sub(box.max, box.min));
  return { u0: half ? 0 : Math.min(...us) - pad, u1: Math.max(...us) + pad, v0: Math.min(...vs) - pad, v1: Math.max(...vs) + pad };
}

function section(kernel: Kernel, shape: ShapeId, frame: Frame, box: { min: Vec3; max: Vec3 }, half = false, budget?: Budget, approx?: SplineApproximation): Loop[] {
  budget?.check();
  let edges: (SectionEdge | NurbsSectionEdge)[];
  try {
    edges = kernel.sectionCurves(shape, frame, sectionRect(frame, box, half));
  } catch (e) {
    if (e instanceof KernelError) throw new RecognizeError(t('recognize.sectionFailed', { why: e.message }));
    throw e;
  }
  const reading = analyticRef.get(kernel);
  const simple = !!reading?.on && reading.count > 0;
  // twice the allowance: the curve is within it of the face's simple surface, and the line or circle fitted through the curve's own points is within
  // it of that surface's section too
  if (simple) edges = asSimple(edges, 2 * reading!.tol);
  try {
    const loops = chainLoops(approx ? asBiarcs(edges, approx) : edges, simple ? Math.max(TOL * 10, 2 * reading!.tol) : TOL * 10);
    return simple ? healCorners(loops, reading!.tol) : loops;
  } catch (e) {
    if (e instanceof LoopError) throw new RecognizeError(e.curve ? t('recognize.unsupportedCurve', { curve: e.curve }) : t('recognize.sectionOpen'));
    throw e;
  }
}

/** Every face is a surface of revolution about one axis (planes square to it): the axis, else null. */
function revolveAxis(topo: Topology, skip?: ReadonlySet<number>): { origin: Vec3; dir: Vec3 } | null {
  let axis: { origin: Vec3; dir: Vec3 } | null = null;
  for (const [i, f] of topo.faces.entries()) {
    if (skip?.has(i)) continue;
    const a = axisOf(f.geometry);
    if (a) {
      if (!axis) axis = a;
      else if (!coaxial(axis.origin, axis.dir, a.origin, a.dir)) return null;
    }
  }
  if (!axis) return null;
  for (const [i, f] of topo.faces.entries()) {
    if (skip?.has(i)) continue;
    const g = f.geometry;
    if (!g) return null;
    if (g.type === 'plane' && !parallel(g.normal, axis.dir)) return null;
    if (g.type === 'sphere' && lineDistance(g.center, axis.origin, axis.dir) > TOL) return null;
  }
  return axis;
}

/** Signed lean in radians: positive where material narrows along `d`, zero for a straight wall, null for caps and non-walls. */
function wallLean(f: FaceInfo, d: Vec3): number | null {
  const g = f.geometry;
  if (g?.type === 'plane') {
    if (parallel(g.normal, d)) return null;
    const axial = dot(unit(g.normal), unit(d));
    const lean = Math.asin(Math.min(1, Math.abs(axial)));
    return lean <= 1e-9 ? 0 : lean <= MAX_DRAFT + 1e-12 ? Math.sign(axial) * lean : null;
  }
  if (g?.type === 'cylinder') return parallel(g.axis, d) ? 0 : null;
  if (g?.type === 'cone') {
    const lean = Math.abs(g.halfAngle);
    if (!parallel(g.axis, d) || lean > MAX_DRAFT + 1e-12) return null;
    // Radius grows away from the apex. A concave wall reverses the material side.
    return lean * Math.sign(dot(sub(f.center, g.apex), d)) * (g.convex ? -1 : 1);
  }
  return null;
}

/**
 * A face with no simple surface that is a wall along a direction: its lean (radians, signed as `wallLean` signs a plane's), else null.
 * - Straight (lean 0): its section square to that direction is read exactly (`Kernel.sectionCurves`) when the wall is a B-spline curve carried straight
 *   (C1); otherwise the section has a curve chaining refuses, unless splines are to be approximated (ADR 0243).
 * - Drafted (ADR 0255): a ruled B-spline every point of which is where the exact draft of its rail puts it, to within `TOL` (`Kernel.faceDraftedAlong`),
 *   leaning no more than `MAX_DRAFT`. Its section at any height is read exactly too, and carried to the layer's bottom by `extrapolate`.
 */
type FreeWall = (face: number, d: Vec3) => number | null;

function freeWalls(kernel: Kernel, shape: ShapeId, approx?: SplineApproximation): FreeWall | undefined {
  // without the approximation, only a wall whose section is read exactly (C1); with it, any wall straight to within what is asked of its normal
  const wall = approx ? kernel.faceRuledAlong.bind(kernel) : kernel.faceExtrudedAlong.bind(kernel);
  const cache = new Map<string, number | null>();
  return (face, d) => {
    const u = canonical(d);
    const key = `${face}:${u[0].toFixed(6)},${u[1].toFixed(6)},${u[2].toFixed(6)}`;
    let v = cache.get(key);
    if (v === undefined) {
      if (wall(shape, face, u)) v = 0;
      else {
        const drafted = kernel.faceDraftedAlong(shape, face, u, TOL);
        v = drafted && Math.abs(drafted.lean) <= MAX_DRAFT + 1e-12 ? drafted.lean : null;
      }
      cache.set(key, v);
    }
    // the lean is signed against the direction asked (canonical may have turned it round)
    return v === null || v === 0 ? v : v * Math.sign(dot(d, u));
  };
}

/** Whether faces with no simple surface are being read as the simple surface they are within tolerance (C4), and how many were, for the recognition running on a kernel. */
const analyticRef = new WeakMap<Kernel, { on: boolean; count: number; tol: number }>();

/**
 * `topo` with each of `faces` that is a plane, cylinder, cone, sphere or torus to within `ANALYTIC_FACE_TOLERANCE` or its own gap in the file
 * (`Kernel.analyticFace`) described as that surface. The shape keeps its surfaces: only what is read of them changes.
 */
function withAnalytic(kernel: Kernel, shape: ShapeId, topo: Topology, faces: number[]): Topology {
  const ctx = analyticRef.get(kernel);
  if (!ctx?.on || faces.length === 0) return topo;
  const gap = kernel.fileTolerance(shape).faces;
  const found = new Map<number, SurfaceGeometry>();
  for (const i of faces) {
    const tol = Math.max(ANALYTIC_FACE_TOLERANCE, gap[i] ?? 0);
    const a = kernel.analyticFace(shape, i, tol);
    if (!a) continue;
    found.set(i, a.geometry);
    ctx.tol = Math.max(ctx.tol, tol);
  }
  if (found.size === 0) return topo;
  ctx.count += found.size;
  return {
    ...topo,
    faces: topo.faces.map((f, i) => {
      const g = found.get(i);
      return g ? { ...f, surface: g.type, geometry: g, normal: g.type === 'plane' ? g.normal : f.normal } : f;
    }),
  };
}

/** The topology of a shape made on the way, its faces with no simple surface read as simple ones where they are (C4). */
function readTopology(kernel: Kernel, shape: ShapeId): Topology {
  const topo = kernel.topology(shape);
  return withAnalytic(kernel, shape, topo, topo.faces.flatMap((f, i) => (f.geometry ? [] : [i])));
}

const unremovedFacesRef = new WeakMap<Topology, Set<number>>();
const unremovedHolesRef = new WeakMap<Topology, HoleRecord[]>();
const unremovedChamfersRef = new WeakMap<Topology, ChamferRecord['edges']>();

/** Faces that keep a direction from being an extrusion direction. */
function blockers(topo: Topology, d: Vec3, free?: FreeWall): number[] {
  const skip = unremovedFacesRef.get(topo);
  return topo.faces.flatMap((f, i) => {
    if (skip?.has(i)) return [];
    const g = f.geometry;
    if (g?.type === 'plane' && parallel(g.normal, d)) return [];
    if (wallLean(f, d) !== null) return [];
    return !g && (free?.(i, d) ?? null) !== null ? [] : [i];
  });
}

/** Where along `d` each face reaches (its vertices'): what layers it is a wall of. */
function extentAlong(topo: Topology, d: Vec3): [number, number][] {
  const out: [number, number][] = topo.faces.map(() => [Infinity, -Infinity]);
  for (const v of topo.vertices) {
    const h = dot(v.point, d);
    for (const i of v.faces) {
      out[i]![0] = Math.min(out[i]![0], h);
      out[i]![1] = Math.max(out[i]![1], h);
    }
  }
  return out;
}

/** Each piece of `b` moved on along the change from `a` to it by `k` times that change (a drafted layer's profile, linear in the height). */
/**
 * The loops of a drafted layer's bottom, carried on from two sections of it: `b` (nearer the bottom) and `a`, each corner moved on by `k` times
 * what separates the two. Lines, arcs and circles move so exactly. A drafted spline wall's curve (ADR 0255) is read off the wall at the bottom (`wall`:
 * `Kernel.wallCurveBetween`, near where its middle is carried on to), but where it meets another wall the corner does not move on a straight line (measured: 5e-4 mm off for a 3° draft 10 mm high), so its ends, and its
 * neighbours' with them, are put on the nearest of `corners` (the body's vertices on the bottom plane, in the frame) no farther than the step itself.
 */
function extrapolate(a: Loop[], b: Loop[], k: number, wall?: (a: P2, b: P2, mid: P2, midTol: number) => NurbsSectionEdge | null, corners: P2[] = []): Loop[] | null {
  if (a.length !== b.length) return null;
  const lerp = (p: P2, q: P2): P2 => [q[0] + (q[0] - p[0]) * k, q[1] + (q[1] - p[1]) * k];
  const mid = (g: Loop['segs'][number]): P2 => (g.kind === 'circle' ? g.c : g.kind === 'arc' ? g.c : [(g.a[0] + g.b[0]) / 2, (g.a[1] + g.b[1]) / 2]);
  const used = new Set<Loop>();
  const out: Loop[] = [];
  for (const lb of b) {
    // the loop of the other section it continues: the same pieces, nearest
    const la = a.filter((x) => !used.has(x) && x.segs.length === lb.segs.length).sort((x, y) => Math.hypot(...sub2(mid(x.segs[0]!), mid(lb.segs[0]!))) - Math.hypot(...sub2(mid(y.segs[0]!), mid(lb.segs[0]!))))[0];
    if (!la) return null;
    used.add(la);
    const segs: Loop['segs'] = [];
    for (const g of lb.segs) {
      const f = la.segs.filter((h) => h.kind === g.kind).sort((x, y) => Math.hypot(...sub2(mid(x), mid(g))) - Math.hypot(...sub2(mid(y), mid(g))))[0];
      if (!f) return null;
      if (g.kind === 'line' && f.kind === 'line') {
        // the two ends, each to the nearer end of the other section's piece
        const [fa, fb] = Math.hypot(...sub2(f.a, g.a)) <= Math.hypot(...sub2(f.b, g.a)) ? [f.a, f.b] : [f.b, f.a];
        segs.push({ kind: 'line', a: lerp(fa, g.a), b: lerp(fb, g.b) });
      } else if (g.kind === 'arc' && f.kind === 'arc') {
        const [fa, fb] = Math.hypot(...sub2(f.a, g.a)) <= Math.hypot(...sub2(f.b, g.a)) ? [f.a, f.b] : [f.b, f.a];
        segs.push({ kind: 'arc', c: lerp(f.c, g.c), r: g.r + (g.r - f.r) * k, a: lerp(fa, g.a), b: lerp(fb, g.b), ccw: g.ccw });
      } else if (g.kind === 'circle' && f.kind === 'circle') {
        segs.push({ kind: 'circle', c: lerp(f.c, g.c), r: g.r + (g.r - f.r) * k });
      } else if (g.kind === 'nurbs' && f.kind === 'nurbs' && wall) {
        // a drafted wall's exact curve (ADR 0255): offset on by k times what separates the two sections, between the ends carried on as above
        const [fa, fb] = Math.hypot(...sub2(f.a, g.a)) <= Math.hypot(...sub2(f.b, g.a)) ? [f.a, f.b] : [f.b, f.a];
        const snap = (end: P2, from: P2): P2 => {
          const step = Math.hypot(...sub2(end, from));
          const near = corners.map((c) => ({ c, d: Math.hypot(...sub2(c, end)) })).filter((x) => x.d <= step).sort((x, y) => x.d - y.d)[0];
          return near ? near.c : end;
        };
        // which stretch of the wall's curve: the one passing near this section's own middle, as near as the wall moves on from it, which is no more than its
        // corners move (a lerp of the two sections' middles is not on the wall: they are at different places along it, 0.33 mm apart on a wavy spline)
        const A = snap(lerp(fa, g.a), g.a);
        const B = snap(lerp(fb, g.b), g.b);
        const step = Math.max(Math.hypot(...sub2(A, g.a)), Math.hypot(...sub2(B, g.b)));
        const on = wall(A, B, nurbsAt(g, 0.5), 1.5 * step + 1e-6);
        if (!on) return null;
        segs.push(on);
      } else return null;
    }
    // a spline piece's ends are where its neighbours end too
    segs.forEach((g, i) => {
      if (g.kind !== 'nurbs') return;
      const fix = (h: Loop['segs'][number], to: P2) => {
        if (h.kind !== 'line' && h.kind !== 'arc' && h.kind !== 'nurbs') return;
        if (h.kind === 'nurbs') return;
        if (Math.hypot(...sub2(h.a, to)) <= Math.hypot(...sub2(h.b, to))) h.a = to;
        else h.b = to;
      };
      if (segs.length > 1) {
        fix(segs[(i - 1 + segs.length) % segs.length]!, g.a);
        fix(segs[(i + 1) % segs.length]!, g.b);
      }
    });
    out.push({ ...lb, segs });
  }
  return out;
}

const sub2 = (p: P2, q: P2): [number, number] => [p[0] - q[0], p[1] - q[1]];
const regionArea = (loops: Loop[]) => loops.reduce((a, l) => a + (l.depth % 2 === 0 ? Math.abs(l.area) : -Math.abs(l.area)), 0);

function uniformLean(leans: number[]): number | undefined {
  const angle = leans[0] ?? 0;
  return leans.every((x) => Math.abs(x - angle) <= 1e-7) ? angle : undefined;
}

function unchopSegmentLoops(loops: Loop[], frame: Frame, chamfers: ChamferRecord['edges'] | undefined, holes: HoleRecord[] | undefined, zLo: number, zHi: number, d: Vec3): Loop[] {
  let out = loops;
  if (holes?.length) {
    const holeCenters2D: { c: P2; r: number }[] = [];
    for (const h of holes) {
      if (!parallel(h.down, d)) continue;
      const zEnt = dot(h.entrance, d);
      const sign = dot(h.down, d) > 0 ? 1 : -1;
      const zEnd = h.depth === null ? sign * Infinity : zEnt + sign * h.depth;
      const [h0, h1] = zEnt < zEnd ? [zEnt, zEnd] : [zEnd, zEnt];
      if (h0 < zHi - TOL && h1 > zLo + TOL) {
        const v = sub(h.entrance, frame.origin);
        holeCenters2D.push({ c: [dot(v, frame.xDir), dot(v, frame.yDir)], r: h.radius });
      }
    }
    if (holeCenters2D.length) {
      out = out.filter((l) => {
        if (l.segs.length !== 1 || l.segs[0]!.kind !== 'circle') return true;
        const cSeg = l.segs[0]!;
        return !holeCenters2D.some((hc) => Math.hypot(cSeg.c[0] - hc.c[0], cSeg.c[1] - hc.c[1]) <= TOL * 10 && Math.abs(cSeg.r - hc.r) <= TOL * 10);
      });
    }
  }
  if (chamfers?.length) {
    const corners2D: P2[] = [];
    for (const ch of chamfers) {
      if (ch.edge.kind !== 'line' || !parallel(ch.edge.dir, d)) continue;
      const z0 = dot(ch.edge.ends[0], d);
      const z1 = dot(ch.edge.ends[1], d);
      if (Math.min(z0, z1) < zHi - TOL && Math.max(z0, z1) > zLo + TOL) {
        const v = sub(ch.edge.origin, frame.origin);
        corners2D.push([dot(v, frame.xDir), dot(v, frame.yDir)]);
      }
    }
    if (corners2D.length) {
      out = out.map((l) => {
        if (l.segs.length < 4 || l.segs.some((s) => s.kind !== 'line')) return l;
        const segs = l.segs.map((s) => ({ ...(s as Extract<Loop['segs'][number], { kind: 'line' }>) }));
        for (const corner of corners2D) {
          const idx = segs.findIndex((s, i) => {
            const prev = segs[(i + segs.length - 1) % segs.length]!;
            const next = segs[(i + 1) % segs.length]!;
            // check if prev and next lines meet at `corner`
            const dPrev = Math.hypot(prev.b[0] - prev.a[0], prev.b[1] - prev.a[1]);
            const dNext = Math.hypot(next.b[0] - next.a[0], next.b[1] - next.a[1]);
            if (dPrev <= TOL || dNext <= TOL) return false;
            const distPrev = Math.abs((corner[0] - prev.a[0]) * (-(prev.b[1] - prev.a[1]) / dPrev) + (corner[1] - prev.a[1]) * ((prev.b[0] - prev.a[0]) / dPrev));
            const distNext = Math.abs((corner[0] - next.a[0]) * (-(next.b[1] - next.a[1]) / dNext) + (corner[1] - next.a[1]) * ((next.b[0] - next.a[0]) / dNext));
            return distPrev <= TOL * 10 && distNext <= TOL * 10 && Math.hypot(s.a[0] - corner[0], s.a[1] - corner[1]) < 20;
          });
          if (idx >= 0) {
            const prev = segs[(idx + segs.length - 1) % segs.length]!;
            const next = segs[(idx + 1) % segs.length]!;
            prev.b = corner;
            next.a = corner;
            segs.splice(idx, 1);
          }
        }
        return { ...l, segs };
      });
    }
  }
  return out;
}

function layerProfile(
  kernel: Kernel,
  shape: ShapeId,
  frame: Frame,
  d: Vec3,
  height: number,
  lean: number,
  budget?: Budget,
  approx?: SplineApproximation,
  fOverride?: number,
  topo?: Topology,
  zLo = 0,
  zHi = 0,
  band: [number, number] = [0, 1],
): PlanarProfile | null {
  const box = kernel.bounds(shape);
  const cut = (f: number) => section(kernel, shape, { ...frame, origin: addv(frame.origin, d, height * f) }, box, false, budget, approx);
  if (lean === 0) {
    let loops = cut(fOverride ?? 0.5);
    if (topo) {
      loops = unchopSegmentLoops(loops, frame, unremovedChamfersRef.get(topo), unremovedHolesRef.get(topo), zLo, zHi, d);
    }
    return loops.length ? { frame, loops } : null;
  }
  // Drafted walls change linearly with the height. Extrapolate the two interior sections to the bottom cap.
  // two sections inside the band no kept face reaches into (ADR 0255: at a quarter of the height, a round at the foot was cut and could not be read),
  // carried down to the bottom by as much more as the first is above it
  const [f1, f3] = [band[0] + 0.25 * (band[1] - band[0]), band[0] + 0.75 * (band[1] - band[0])];
  const [q1, q3] = [cut(f1), cut(f3)];
  if (!q1.length) return null;
  // the body's vertices on the bottom plane, where a drafted spline wall's corners are (`extrapolate`)
  const corners: P2[] = (topo?.vertices ?? []).flatMap((v) => (Math.abs(dot(sub(v.point, frame.origin), frame.normal)) <= 1e-7 ? [[dot(sub(v.point, frame.origin), frame.xDir), dot(sub(v.point, frame.origin), frame.yDir)] as P2] : []));
  const loops = extrapolate(q3, q1, f1 / (f3 - f1), (pa, pb, pm, mt) => kernel.wallCurveBetween(shape, frame, pa, pb, pm, mt), corners);
  if (!loops) throw new RecognizeError(t('recognize.draftSection'));
  return { frame, loops, draft: { angle: Math.abs(lean), inward: regionArea(q3) < regionArea(q1) } };
}

/** The slab already made the bottom section. Use its analytic boundary without another boolean. */
function bottomLoops(topo: Topology, frame: Frame, d: Vec3): Loop[] | null {
  const caps = new Set(topo.faces.flatMap((f, i) => {
    const g = f.geometry;
    return g?.type === 'plane' && parallel(g.normal, d) && Math.abs(dot(sub(g.origin, frame.origin), d)) <= 1e-7 ? [i] : [];
  }));
  const local = (p: Vec3): P2 => {
    const v = sub(p, frame.origin);
    return [dot(v, frame.xDir), dot(v, frame.yDir)];
  };
  const edges: SectionEdge[] = [];
  for (const e of topo.edges) {
    // Edges between two coplanar cap faces are internal to the section.
    if ([...new Set(e.faces)].filter((i) => caps.has(i)).length !== 1) continue;
    const g = e.geometry;
    if (g?.type === 'circle' && Math.abs(e.length - 2 * Math.PI * g.radius) <= TOL) {
      edges.push({ kind: 'circle', c: local(g.center), r: g.radius });
      continue;
    }
    const [a, b] = e.vertices.map((i) => local(topo.vertices[i]!.point));
    if (!a || !b) return null;
    if (g?.type === 'line') edges.push({ kind: 'line', a, b });
    else if (g?.type === 'circle') edges.push({ kind: 'arc', a, b, c: local(g.center), r: g.radius, mid: local(e.mid) });
    else return null;
  }
  try {
    return chainLoops(edges, TOL * 10);
  } catch (e) {
    if (e instanceof LoopError) return null;
    throw e;
  }
}

/** Decompose a single solid piece whose outer and inner loops have different uniform draft angles into ordered boss/cut profiles. */
function decomposeNestedDraftPiece(
  kernel: Kernel,
  pieceShape: ShapeId,
  frame: Frame,
  d: Vec3,
  height: number,
  pieceLeans: number[],
  refusal: RecognizeError,
  budget?: Budget,
  approx?: SplineApproximation,
): PlanarProfile[] {
  const box = kernel.bounds(pieceShape);
  const cut = (f: number) => section(kernel, pieceShape, { ...frame, origin: addv(frame.origin, d, height * f) }, box, false, budget, approx);
  const [q1, q3] = [cut(0.25), cut(0.75)];
  if (q1.length < 2 || q1.length !== q3.length) throw refusal;
  const mid = (g: Loop['segs'][number]): P2 => (g.kind === 'circle' ? g.c : g.kind === 'arc' ? g.c : [(g.a[0] + g.b[0]) / 2, (g.a[1] + g.b[1]) / 2]);
  const used = new Set<Loop>();
  const items: { depth: number; profile: PlanarProfile }[] = [];
  for (const l1 of q1) {
    const l3 = q3
      .filter((x) => !used.has(x) && x.depth === l1.depth && x.segs.length === l1.segs.length)
      .sort((x, y) => Math.hypot(...sub2(mid(x.segs[0]!), mid(l1.segs[0]!))) - Math.hypot(...sub2(mid(y.segs[0]!), mid(l1.segs[0]!))))[0];
    if (!l3) throw refusal;
    used.add(l3);
    const deltas: number[] = [];
    for (const s1 of l1.segs) {
      const s3 = l3.segs
        .filter((h) => h.kind === s1.kind)
        .sort((x, y) => Math.hypot(...sub2(mid(x), mid(s1))) - Math.hypot(...sub2(mid(y), mid(s1))))[0];
      if (!s3) throw refusal;
      if (s1.kind === 'line' && s3.kind === 'line') {
        const dx = s3.b[0] - s3.a[0];
        const dy = s3.b[1] - s3.a[1];
        const l = Math.hypot(dx, dy);
        if (l <= TOL) throw refusal;
        const m1 = mid(s1);
        deltas.push(Math.abs((m1[0] - s3.a[0]) * (-dy / l) + (m1[1] - s3.a[1]) * (dx / l)));
      } else if ((s1.kind === 'arc' && s3.kind === 'arc') || (s1.kind === 'circle' && s3.kind === 'circle')) {
        if (Math.hypot(...sub2(s1.c, s3.c)) > 1e-4) throw refusal;
        deltas.push(Math.abs(s3.r - s1.r));
      } else {
        throw refusal;
      }
    }
    if (!deltas.length || Math.max(...deltas) - Math.min(...deltas) > 1e-4) throw refusal;
    const avgDelta = deltas.reduce((a, b) => a + b, 0) / deltas.length;
    const rawAngle = Math.atan(avgDelta / (0.5 * height));
    const matchedLean = pieceLeans.find((pl) => Math.abs(Math.abs(pl) - rawAngle) <= 1e-4);
    if (matchedLean === undefined) throw refusal;
    const angle = Math.abs(matchedLean);
    const bottom = angle <= 1e-9 ? [l1] : extrapolate([l3], [l1], 0.5, (pa, pb, pm, mt) => kernel.wallCurveBetween(pieceShape, frame, pa, pb, pm, mt));
    if (!bottom?.length) throw refusal;
    const op: 'boss' | 'cut' = l1.depth % 2 === 0 ? 'boss' : 'cut';
    items.push({
      depth: l1.depth,
      profile: {
        frame,
        loops: bottom.map((b) => ({ ...b, depth: 0 })),
        op,
        ...(angle > 1e-9 ? { draft: { angle, inward: Math.abs(l3.area) < Math.abs(l1.area) } } : {}),
      },
    });
  }
  items.sort((a, b) => a.depth - b.depth);
  return items.map((x) => x.profile);
}

/** The slab removes connections through other layers. Each remaining solid must have its own uniform draft (or nested loops with uniform drafts). */
function mixedLayer(kernel: Kernel, shape: ShapeId, frame: Frame, d: Vec3, height: number, leans: number[], budget?: Budget, approx?: SplineApproximation): PlanarProfile[] {
  const deg = [...new Set(leans.map((x) => ((x * 180) / Math.PI).toFixed(2)))].join('°, ');
  const refusal = new RecognizeError(t('recognize.mixedDraft', { angles: `${deg}°` }));
  const made: ShapeId[] = [];
  try {
    budget?.check();
    const { u0, u1, v0, v1 } = sectionRect(frame, kernel.bounds(shape), false);
    const points: P2[] = [[u0, v0], [u1, v0], [u1, v1], [u0, v1]];
    const outer = points.map((a, i) => ({ kind: 'line' as const, a, b: points[(i + 1) % 4]!, source: `slab${i}` }));
    const slab = kernel.extrude(frame, [{ outer, holes: [] }], addv([0, 0, 0], d, height));
    made.push(slab.shape);
    const clipped = kernel.common(shape, slab.shape, 0).shape;
    if (clipped === null) throw refusal;
    made.push(clipped);
    const pieces = kernel.splitSolids({ shape: clipped, faceOrigins: [] });
    made.push(...pieces.map((p) => p.shape));
    if (pieces.length === 0) throw refusal;
    return pieces.flatMap((p) => {
      budget?.check();
      const topo = readTopology(kernel, p.shape);
      const free = freeWalls(kernel, p.shape, approx);
      if (blockers(topo, d, free).length) throw refusal;
      const pieceLeans = topo.faces.flatMap((f, i) => {
        const lean = wallLean(f, d);
        if (lean !== null) return [lean];
        const fl = f.geometry ? null : (free?.(i, d) ?? null);
        return fl === null ? [] : [fl];
      });
      const lean = uniformLean(pieceLeans);
      if (lean === undefined) {
        return decomposeNestedDraftPiece(kernel, p.shape, frame, d, height, pieceLeans, refusal, budget, approx);
      }
      const loops = bottomLoops(topo, frame, d);
      if (loops?.length) return [{ frame, loops, ...(lean !== 0 ? { draft: { angle: Math.abs(lean), inward: lean > 0 } } : {}) }];
      if (free) {
        // with the piece's topology, for the corners a drafted spline wall's curve ends at on the bottom (`extrapolate`)
        const profile = layerProfile(kernel, p.shape, frame, d, height, lean, budget, approx, undefined, topo);
        if (profile) return [profile];
      }
      throw refusal;
    });
  } catch (e) {
    if (e instanceof KernelError) throw refusal;
    throw e;
  } finally {
    for (const id of made.reverse()) kernel.release(id);
  }
}

const CANONICAL: Vec3[] = [[0, 1, 0], [0, 0, 1], [1, 0, 0]];

function canonical(d: Vec3): Vec3 {
  const u = unit(d);
  const k = Math.abs(u[0]) > 1e-12 ? 0 : Math.abs(u[1]) > 1e-12 ? 1 : 2;
  return u[k]! < 0 ? [-u[0], -u[1], -u[2]] : u;
}

/** How far down a body taken apart along several directions may go: a feature on a feature on the base. */
const MAX_SIDE_DEPTH = 3;

/**
 * The base of a body: one extrusion direction if there is one, else (side bosses and pockets) the best direction with the faces in the way taken off by
 * Delete Face, and each piece that made or took away recognized as an extrusion along its own direction.
 */
function baseOf(kernel: Kernel, shape: ShapeId, topo: Topology, frameFor: FrameFor, depth = 0, budget?: Budget, approx?: SplineApproximation): BaseRecord {
  try {
    return extrudeBase(kernel, shape, topo, frameFor, budget, approx);
  } catch (first) {
    rethrowTrap(first);
    if (!(first instanceof RecognizeError) || depth >= MAX_SIDE_DEPTH) throw first;
    const best = bestDirection(topo, freeWalls(kernel, shape, approx));
    if (!best) throw first;
    const adj = adjacency(topo);
    let initialBlocking = best.blocking;
    if (initialBlocking.length === 0) {
      // Check for a side-extruded overhang wedge (e.g. a snap-hook nose): an intermediate planar cap along `best.d`
      // that borders a single sloped ramp face (`|wallLean| > 1e-7`) while all other neighboring walls of both are straight (`wallLean === 0`).
      const hs = topo.vertices.map((v) => dot(v.point, best.d));
      const minH = Math.min(...hs);
      const maxH = Math.max(...hs);
      const wedgeFaces: number[] = [];
      topo.faces.forEach((f, capIdx) => {
        if (f.geometry?.type !== 'plane' || !parallel(f.geometry.normal, best.d)) return;
        const h = dot(f.center, best.d);
        if (h <= minH + TOL || h >= maxH - TOL) return;
        const neighbors = [...adj[capIdx]!.keys()];
        const sloped = neighbors.filter((n) => {
          const wl = wallLean(topo.faces[n]!, best.d);
          return wl !== null && Math.abs(wl) > 1e-7;
        });
        if (sloped.length !== 1) return;
        const rampIdx = sloped[0]!;
        if (!neighbors.every((n) => n === rampIdx || wallLean(topo.faces[n]!, best.d) === 0)) return;
        const rampNeighbors = [...adj[rampIdx]!.keys()];
        if (
          rampNeighbors.every((n) => {
            const nf = topo.faces[n]!;
            return (nf.geometry?.type === 'plane' && parallel(nf.geometry.normal, best.d)) || wallLean(nf, best.d) === 0;
          })
        ) {
          wedgeFaces.push(capIdx, rampIdx);
        }
      });
      initialBlocking = [...new Set(wedgeFaces)];
    }
    if (initialBlocking.length === 0) throw first;
    // the faces in the way, and every face that only they (and faces already taken) surround: the end of a boss, the floor of a pocket
    const group = new Set(initialBlocking);
    for (let grown = true; grown; ) {
      grown = false;
      topo.faces.forEach((_, i) => {
        if (group.has(i)) return;
        const around = [...adj[i]!.keys()];
        if (around.length > 0 && around.every((n) => group.has(n))) {
          group.add(i);
          grown = true;
        }
      });
    }
    const made: ShapeId[] = [];
    try {
      let rest: ShapeId;
      try {
        rest = kernel.deleteFaces(shape, [...group]).shape;
      } catch (e) {
        if (e instanceof KernelError) throw first;
        throw e;
      }
      made.push(rest);
      const base = baseOf(kernel, rest, readTopology(kernel, rest), frameFor, depth + 1, budget, approx);
      const extras: Extract<BaseRecord, { type: 'composite' }>['extras'] = [];
      const size = kernel.massProps(shape).volume;
      for (const [op, a, b] of [['boss', shape, rest], ['cut', rest, shape]] as const) {
        const diff = kernel.boolean('cut', a, b);
        made.push(diff.shape);
        for (const piece of kernel.splitSolids(diff)) {
          made.push(piece.shape);
          if (kernel.massProps(piece.shape).volume <= 1e-9 * size) continue;
          let rec: BaseRecord;
          try {
            rec = extrudeBase(kernel, piece.shape, readTopology(kernel, piece.shape), frameFor, budget, approx);
          } catch (e) {
            if (e instanceof RecognizeError) throw first;
            throw e;
          }
          extras.push({ op, rec: rec as Extract<BaseRecord, { type: 'extrude' }> });
        }
      }
      if (extras.length === 0) throw first;
      return { type: 'composite', base, extras };
    } finally {
      for (const id of made) kernel.release(id);
    }
  }
}

/** The extrusion direction most faces fit, with the faces that do not (null when there are no planes or cylinders at all). */
function bestDirection(topo: Topology, free?: FreeWall): { d: Vec3; blocking: number[] } | null {
  const candidates: Vec3[] = [];
  const add = (d: Vec3) => {
    const c = canonical(d);
    if (!candidates.some((x) => parallel(x, c))) candidates.push(c);
  };
  for (const c of CANONICAL) add(c);
  for (const f of topo.faces) {
    if (f.geometry?.type === 'plane') add(f.geometry.normal);
    if (f.geometry?.type === 'cylinder') add(f.geometry.axis);
  }
  // fewest faces in the way, then the most area along it (the main body), then the default directions first
  let best: { d: Vec3; blocking: number[]; area: number } | null = null;
  for (const d of candidates) {
    const blocking = blockers(topo, d, free);
    const a = topo.faces.reduce((sum, f, i) => (blocking.includes(i) ? sum : sum + f.area), 0);
    if (!best || blocking.length < best.blocking.length || (blocking.length === best.blocking.length && a > best.area + 1e-9)) best = { d, blocking, area: a };
  }
  return best && { d: best.d, blocking: best.blocking };
}

function extrudeBase(kernel: Kernel, shape: ShapeId, topo: Topology, frameFor: FrameFor, budget?: Budget, approx?: SplineApproximation): BaseRecord {
  const free = freeWalls(kernel, shape, approx);
  const skip = unremovedFacesRef.get(topo);
  const candidates: Vec3[] = [];
  const addCandidate = (d: Vec3) => {
    const c = canonical(d);
    if (!candidates.some((x) => parallel(x, c))) candidates.push(c);
  };
  for (const c of CANONICAL) addCandidate(c);
  for (const f of topo.faces) {
    if (f.geometry?.type === 'plane') addCandidate(f.geometry.normal);
    if (f.geometry?.type === 'cylinder') addCandidate(f.geometry.axis);
  }
  type Option = { d: Vec3; levels: number[]; cap: number; blocking: number[]; rank: number };
  const analyticBlockers = (d: Vec3): number[] =>
    topo.faces.flatMap((f, i) => {
      if (skip?.has(i)) return [];
      const g = f.geometry;
      if (!g) return [];
      if (g.type === 'plane' && parallel(g.normal, d)) return [];
      if (wallLean(f, d) !== null) return [];
      return [i];
    });
  const preOptions = candidates.map((d) => {
    const caps = topo.faces.filter((f, i) => !skip?.has(i) && f.geometry?.type === 'plane' && parallel(f.geometry.normal, d));
    // grouped by height to 1e-7: rounded first and +0, as (-1.5e-33).toFixed(7) is "-0.0000000", another key than "0.0000000" (measured, ADR 0255: two caps
    // at one height, one a hair below 0, made a layer of no height whose section was cut through the plate's top)
    const levels = [...new Set(caps.map((f) => (Math.round(dot(f.center, d) * 1e7) / 1e7 + 0).toFixed(7)))].map(Number).sort((a, b) => a - b);
    const rank = CANONICAL.findIndex((c) => parallel(c, d));
    return { d, levels, cap: caps.reduce((a, f) => a + f.area, 0), analyticBlocking: analyticBlockers(d), rank: rank < 0 ? 9 : rank };
  });
  const zeroAnalytic = preOptions.filter((o) => o.analyticBlocking.length === 0 && o.levels.length >= 2);
  let valid: Option[] = [];
  for (const o of zeroAnalytic) {
    const blocking = blockers(topo, o.d, free);
    if (blocking.length === 0) valid.push({ d: o.d, levels: o.levels, cap: o.cap, blocking, rank: o.rank });
  }
  if (valid.length === 0) {
    const options: Option[] = preOptions.map((o) => ({ d: o.d, levels: o.levels, cap: o.cap, blocking: blockers(topo, o.d, free), rank: o.rank }));
    valid = options.filter((o) => o.blocking.length === 0 && o.levels.length >= 2);
    if (valid.length === 0) {
      const best = options.reduce((a, b) => (b.blocking.length < a.blocking.length ? b : a));
      throw new RecognizeError(t('recognize.noBase', { n: best.blocking.length, faces: describe(topo, best.blocking) }));
    }
  }
  valid.sort((a, b) => a.levels.length - b.levels.length || b.cap - a.cap || a.rank - b.rank);
  const { d, levels } = valid[0]!;
  // exact heights of the caps (the rounding above only grouped them)
  const exact = levels.map((l) => {
    const hs = topo.faces.filter((f, i) => !skip?.has(i) && f.geometry?.type === 'plane' && parallel(f.geometry.normal, d)).map((f) => dot(f.center, d)).filter((h) => Math.abs(h - l) <= 1e-6);
    return hs.reduce((a, b) => a + b, 0) / hs.length;
  });
  const extent = extentAlong(topo, d);
  const layers = exact.slice(0, -1).map((h, i) => {
    const top = exact[i + 1]!;
    const frame = frameFor(d, [d[0] * h, d[1] * h, d[2] * h]);
    // The walls of this layer, and how they lean.
    const leans = topo.faces.flatMap((f, k) => {
      if (skip?.has(k)) return [];
      const [lo, hi] = extent[k]!;
      if (!(lo < top - 1e-7 && hi > h + 1e-7)) return [];
      const lean = wallLean(f, d);
      if (lean === null) {
        const fl = f.geometry ? null : (free?.(k, d) ?? null);
        return fl === null ? [] : [fl];
      }
      return [lean];
    });
    const angle = uniformLean(leans);
    if (angle === undefined) return mixedLayer(kernel, shape, frame, d, top - h, leans, budget, approx);
    let fOverride: number | undefined;
    // the part of the layer no kept face reaches into (a round left in the body at its foot or top), as fractions of its height
    let band: [number, number] | undefined;
    if (skip?.size) {
      let loValid = h;
      let hiValid = top;
      for (const fi of skip) {
        const gf = topo.faces[fi]!.geometry;
        if (gf?.type === 'plane' || (gf?.type === 'cylinder' && !gf.convex)) continue;
        const [z0, z1] = extent[fi]!;
        if (z1 <= h + TOL || z0 >= top - TOL) continue;
        if (Math.abs(z0 - h) <= TOL && z1 < hiValid) loValid = Math.max(loValid, z1);
        else if (Math.abs(z1 - top) <= TOL && z0 > loValid) hiValid = Math.min(hiValid, z0);
      }
      if (hiValid > loValid + TOL && (loValid > h + TOL || hiValid < top - TOL)) {
        fOverride = ((loValid + hiValid) / 2 - h) / (top - h);
        band = [(loValid - h) / (top - h), (hiValid - h) / (top - h)];
      }
    }
    const profile = layerProfile(kernel, shape, frame, d, top - h, angle, budget, approx, fOverride, topo, h, top, band);
    return profile ? [profile] : [];
  });
  return { type: 'extrude', dir: d, levels: exact, layers };
}

function revolveBase(kernel: Kernel, shape: ShapeId, axis: { origin: Vec3; dir: Vec3 }, planeNormal: Vec3, frameFor: FrameFor, budget?: Budget): BaseRecord {
  const frame = frameFor(planeNormal, axis.origin);
  // the half of the plane on one side of the axis: x across the axis in the plane, y along it
  const across = unit(cross(frame.normal, axis.dir));
  const half: Frame = { origin: axis.origin, xDir: across, yDir: axis.dir, normal: cross(across, axis.dir) };
  const loops = section(kernel, shape, half, kernel.bounds(shape), true, budget);
  // the loops in the sketch frame
  const to = (p: P2): P2 => {
    const q = addv(addv(half.origin, half.xDir, p[0]), half.yDir, p[1]);
    const v = sub(q, frame.origin);
    return [dot(v, frame.xDir), dot(v, frame.yDir)];
  };
  const mirror = dot(cross(frame.xDir, frame.yDir), half.normal) < 0;
  const moved = loops.map((l) => ({
    ...l,
    segs: l.segs.map((s) => (s.kind === 'line' ? { ...s, a: to(s.a), b: to(s.b) } : s.kind === 'arc' ? { ...s, c: to(s.c), a: to(s.a), b: to(s.b), ccw: mirror ? !s.ccw : s.ccw } : s.kind === 'nurbs' ? { ...s, a: to(s.a), b: to(s.b), poles: s.poles.map(to) } : { ...s, c: to(s.c) })),
  }));
  return { type: 'revolve', axis, profile: { frame, loops: moved } };
}

/**
 * ADR 0259: a body of revolution with windows whose walls have no simple surface (slice 4a: any number, each wall its own window). The base is the
 * revolve of the half-plane section clearest of the windows. Each window is a cut, by one of two tools:
 * - slice 1, a wall drafted or straight along a default direction square to the axis: an extrusion of the curve the wall is drawn from
 *   (`Kernel.wallRail`, the file's own curve) closed by the chord between its ends, drafted as the wall is, up and down from the curve's plane as far as
 *   the wall reaches;
 * - slice 2, a ruled wall whose rails lie on two planes of their own in any directions (part-3's A walls): a loft between the rails
 *   (`Kernel.ruledRails`), each closed by the chord between its ends. The wall must be within a sixth of the file's own precision there of the ruled
 *   surface between the rails moved onto their planes (the limit the user accepted for part-3's A walls, design doc 6o-A).
 * The window's other faces: planes, or B-spline faces that are flat (a loft between two chords on one plane makes one). Null when the body is not that
 * (the caller then refuses as before); the rebuilt solid is checked against the original by the caller as for any recognition.
 */
function revolvedWindow(
  kernel: Kernel,
  shape: ShapeId,
  topo: Topology,
  odd: number[],
  frameFor: FrameFor,
  budget?: Budget,
  approx?: SplineApproximation,
  rounds: Set<number> = new Set(),
  layoutOnly = false,
): Recognition | null {
  const flat = new Map<number, { point: Vec3; normal: Vec3 }>();
  for (const i of odd) {
    const f = kernel.flatFace(shape, i, TOL);
    if (f) flat.set(i, f);
  }
  // the windows' walls (slice 4a: any number, each its own window)
  const walls = odd.filter((i) => !flat.has(i));
  if (walls.length === 0 || flat.size > 2 * walls.length) return null;
  const planeOf = (i: number): { point: Vec3; normal: Vec3 } | null => {
    const g = topo.faces[i]!.geometry;
    if (g?.type === 'plane') return { point: g.origin, normal: unit(g.normal) };
    return flat.get(i) ?? null;
  };
  // the axis the body turns about: of the surfaces of revolution, those about one axis with the most area (a cut along the axis has cylinders parallel
  // to it but off it, ADR 0259 slice 3)
  const turns: { axis: { origin: Vec3; dir: Vec3 }; area: number }[] = [];
  for (const [i, f] of topo.faces.entries()) {
    const a = odd.includes(i) || rounds.has(i) ? null : axisOf(f.geometry);
    if (!a) continue;
    const g = turns.find((x) => coaxial(x.axis.origin, x.axis.dir, a.origin, a.dir));
    if (g) g.area += f.area;
    else turns.push({ axis: a, area: f.area });
  }
  if (turns.length === 0) return null;
  const major = turns.reduce((m, g) => (g.area > m.area ? g : m)).axis;
  // the faces of the windows: the walls, the flat faces with no simple surface, and the planes meeting a wall that lean (a drafted window's chord side)
  const besideWall = new Set(topo.edges.filter((e) => e.faces.some((f) => walls.includes(f))).flatMap((e) => e.faces));
  const leaning = topo.faces.flatMap((f, i) => (besideWall.has(i) && f.geometry?.type === 'plane' && !parallel(f.geometry.normal, major.dir) && !square(f.geometry.normal, major.dir) ? [i] : []));
  const windowFaces = new Set([...odd, ...leaning]);
  if (windowFaces.size > 3 * walls.length) return null;
  // the walls of cuts along the axis: planes holding its direction, cylinders along it but off it
  const axial = topo.faces.flatMap((f, i) => {
    if (windowFaces.has(i) || rounds.has(i)) return [];
    const g = f.geometry;
    if (g?.type === 'plane' && square(g.normal, major.dir)) return [i];
    if (g?.type === 'cylinder' && parallel(g.axis, major.dir) && !coaxial(major.origin, major.dir, g.origin, g.axis)) return [i];
    return [];
  });
  const axis = revolveAxis(topo, new Set([...windowFaces, ...axial, ...rounds]));
  if (!axis || !coaxial(axis.origin, axis.dir, major.origin, major.dir)) return null;
  // the base: the half-plane section farthest round the axis from where the window is
  const around = (p: Vec3): Vec3 | null => {
    const v = sub(p, axis.origin);
    const k = dot(v, axis.dir);
    const r: Vec3 = [v[0] - axis.dir[0] * k, v[1] - axis.dir[1] * k, v[2] - axis.dir[2] * k];
    const l = Math.hypot(...r);
    return l < 1e-9 ? null : unit(r);
  };
  // the section must cross neither the window's wall nor a cut along the axis: each such face covers a range of angles round the axis (its vertices,
  // edge middles and centre; the range is the circle less its widest gap), and the half-plane must keep 2° clear of every range (ADR 0259 slice 3:
  // a notch's plane runs on near a default direction, so its centre alone, as first measured, said nothing of where it reaches)
  const e1 = unit(cross(axis.dir, Math.abs(axis.dir[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
  const e2 = cross(axis.dir, e1);
  const angleOf = (u: Vec3) => Math.atan2(dot(u, e2), dot(u, e1));
  const TAU = 2 * Math.PI;
  const ranges: [number, number][] = [];
  for (const i of [...walls, ...axial]) {
    const pts = [topo.faces[i]!.center, ...topo.edges.filter((e) => e.faces.includes(i)).map((e) => e.mid), ...topo.vertices.filter((v) => v.faces.includes(i)).map((v) => v.point)];
    const as = pts.map(around).filter((u): u is Vec3 => u !== null).map(angleOf).sort((a, b) => a - b);
    if (as.length === 0) return null;
    let gap = TAU - (as[as.length - 1]! - as[0]!);
    let start = as[0]!;
    for (let k = 1; k < as.length; k++) {
      if (as[k]! - as[k - 1]! > gap) [gap, start] = [as[k]! - as[k - 1]!, as[k]!];
    }
    ranges.push([start, TAU - gap]);
  }
  const clearance = (phi: number) =>
    Math.min(
      ...ranges.map(([s0, len]) => {
        const off = (((phi - s0) % TAU) + TAU) % TAU;
        return off <= len ? -1 : Math.min(off - len, TAU - off);
      }),
    );
  // a half-plane along a default direction when one is clear; else (slice 4a: part-3 has windows at ±x and ±z) the clearest of every degree round
  const pick = (normals: Vec3[]) => {
    let best: { n: Vec3; clear: number } | null = null;
    for (const n of normals) {
      const across = unit(cross(frameFor(n, axis.origin).normal, axis.dir));
      const clear = clearance(angleOf(across));
      if (!best || clear > best.clear + 1e-9) best = { n, clear };
    }
    return best;
  };
  const CLEAR = (2 * Math.PI) / 180;
  const defaults = pick(CANONICAL.filter((x) => square(x, axis.dir)).flatMap((c): Vec3[] => [c, [-c[0], -c[1], -c[2]]]));
  const chosen =
    defaults && defaults.clear >= CLEAR
      ? defaults
      : pick(Array.from({ length: 360 }, (_, k): Vec3 => {
          const a = (k * Math.PI) / 180;
          return [e1[0] * Math.cos(a) + e2[0] * Math.sin(a), e1[1] * Math.cos(a) + e2[1] * Math.sin(a), e1[2] * Math.cos(a) + e2[2] * Math.sin(a)];
        }));
  if (!chosen || chosen.clear < CLEAR) return null;
  const planeNormal = chosen.n;
  // asked only whether the body is laid out so (no section or tool made yet): `recognize` asks it before it reads the rounds
  if (layoutOnly) return LAYOUT_OK;
  const free = freeWalls(kernel, shape, approx);
  const extras: Extras = [];
  for (const wallFace of walls) {
    const d = free ? CANONICAL.find((c) => square(c, axis.dir) && free(wallFace, c) !== null) : undefined;
    const one = d ? draftedWindow(kernel, shape, topo, wallFace, d, free!(wallFace, d)!, planeOf, frameFor) : ruledWindow(kernel, shape, wallFace, frameFor);
    if (!one || one.length === 0) return null;
    extras.push(...one);
  }
  if (axial.length) {
    const cuts = axialCuts(kernel, shape, topo, axis, axial, frameFor);
    if (!cuts) return null;
    extras.push(...cuts);
  }
  budget?.check();
  const base = revolveBase(kernel, shape, axis, planeNormal, frameFor, budget);
  return {
    base: { type: 'composite', base, extras },
    holes: [],
    blends: [],
    counts: { faces: topo.faces.length, blendFaces: 0, holeFaces: 0, baseFaces: topo.faces.length },
  };
}

type Extras = Extract<BaseRecord, { type: 'composite' }>['extras'];

/** What `revolvedWindow` gives when asked only for the layout: not a recognition to use. */
const LAYOUT_OK = { base: { type: 'composite', base: { type: 'extrude', dir: [0, 0, 1], levels: [], layers: [] }, extras: [] }, holes: [], blends: [], counts: { faces: 0, blendFaces: 0, holeFaces: 0, baseFaces: 0 } } as unknown as Recognition;

/** A B-spline curve given by its poles in space, in the (x, y) of `frame`, run backwards when `rev`. */
function nurbsIn(c: { degree: number; poles: Vec3[]; weights?: number[]; knots: number[]; mults: number[] }, frame: Frame, rev: boolean) {
  const poles = c.poles.map((p): P2 => {
    const v = sub(p, frame.origin);
    return [dot(v, frame.xDir), dot(v, frame.yDir)];
  });
  const ordered = rev ? [...poles].reverse() : poles;
  return {
    kind: 'nurbs' as const,
    degree: c.degree,
    poles: ordered,
    ...(c.weights ? { weights: rev ? [...c.weights].reverse() : c.weights } : {}),
    knots: rev ? c.knots.map((x) => c.knots[0]! + c.knots[c.knots.length - 1]! - x).reverse() : c.knots,
    mults: rev ? [...c.mults].reverse() : c.mults,
    a: ordered[0]!,
    b: ordered[ordered.length - 1]!,
  };
}

/** Twice the signed area of the polygon of the points closed back to the first (+ counter-clockwise). */
function area2Of(pts: P2[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const q = pts[(i + 1) % pts.length]!;
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a;
}

/** Slice 1: the drafted or straight wall along `d` (`lean` as `freeWalls` reads it) as extrusions up and down from the curve it is drawn from. */
function draftedWindow(kernel: Kernel, shape: ShapeId, topo: Topology, wallFace: number, d: Vec3, lean: number, planeOf: (i: number) => { point: Vec3; normal: Vec3 } | null, frameFor: FrameFor): Extras | null {
  const [lo, hi] = extentAlong(topo, d)[wallFace]!;
  if (!(hi > lo)) return null;
  const margin = 1;
  // the planes that close the wall's ends: those it meets along an edge (a straight wall's may be square to the axis, so not among the window's faces)
  const beside = new Set(topo.edges.filter((e) => e.faces.includes(wallFace)).flatMap((e) => e.faces.filter((f) => f !== wallFace)));
  const ends = [...beside].map(planeOf).filter((p): p is { point: Vec3; normal: Vec3 } => p !== null);
  if (ends.length === 0) return null;
  // the curve the wall is drawn from, on its own plane (a straight wall's anywhere: put below the wall)
  const drawn = kernel.wallRail(shape, wallFace, d, TOL, lo - margin, ends);
  if (!drawn || drawn.poles.length < 2) return null;
  const level = drawn.level;
  // the tool narrows along d where the material beside it widens: `lean` is + where the material narrows (ADR 0259, measured on the fuzz seeds)
  const narrowsUp = lean < 0;
  const angle = Math.abs(lean);
  const piece = (dir: Vec3, from: number, to: number, inward: boolean) => {
    const frame = frameFor(dir, [dir[0] * from, dir[1] * from, dir[2] * from]);
    const area2 = area2Of(nurbsIn(drawn, frame, false).poles);
    // counter-clockwise: the pole polygon closed by the chord says which way the curve runs
    const nurbs = nurbsIn(drawn, frame, area2 < 0);
    const loop: Loop = { segs: [nurbs, { kind: 'line', a: nurbs.b, b: nurbs.a }], area: Math.abs(area2) / 2, depth: 0 };
    const profile: PlanarProfile = { frame, loops: [loop], ...(angle > 1e-9 ? { draft: { angle, inward } } : {}) };
    return { op: 'cut' as const, rec: { type: 'extrude' as const, dir, levels: [from, to], layers: [[profile]] } };
  };
  const neg: Vec3 = [-d[0], -d[1], -d[2]];
  const extras: Extras = [];
  // up from the curve's plane to past the wall's top, and down from it to past the wall's foot (the tool leans the other way going down)
  if (hi + margin > level) extras.push(piece(d, level, hi + margin, narrowsUp));
  if (lo - margin < level) extras.push(piece(neg, -level, -(lo - margin), !narrowsUp));
  return extras;
}

/**
 * ADR 0259 slice 3: the cuts along the revolve axis (part-3's lid notches): each group of walls that hold the axis direction (planes square to the
 * axis's cross directions, cylinders along it but off it), joined by edges, is one cut. Its outline is the chain of the body's section, at the middle
 * of the height all of them share, that lies on those walls (lines and arcs, exactly), its two end lines carried on outward past twice the body's reach from the axis and
 * joined round the outside the shorter way. The section of the whole is not used as the outline: where it meets a window it runs along the window's
 * free walls, which a draft or a loft makes change with the height (measured on part-3, c17c), so it would be no prism. Extruded over the group's span
 * along the axis, 1 mm on past an end unless a floor of the cut is there. Null when any group is not that (one open chain, ending in lines).
 */
function axialCuts(kernel: Kernel, shape: ShapeId, topo: Topology, axis: { origin: Vec3; dir: Vec3 }, axial: number[], frameFor: FrameFor): Extras | null {
  const dir = unit(axis.dir);
  const inGroup = new Set(axial);
  const span = extentAlong(topo, dir);
  const box = kernel.bounds(shape);
  const corners: Vec3[] = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [k & 1 ? box.max[0] : box.min[0], k & 2 ? box.max[1] : box.min[1], k & 4 ? box.max[2] : box.min[2]]);
  const reach = Math.max(...corners.map((p) => lineDistance(p, axis.origin, dir)));
  const far = 2 * reach + 2;
  const margin = 1;
  // the groups: walls joined by an edge
  const seen = new Set<number>();
  const groups: number[][] = [];
  for (const i of axial) {
    if (seen.has(i)) continue;
    const g: number[] = [];
    const stack = [i];
    seen.add(i);
    while (stack.length) {
      const f = stack.pop()!;
      g.push(f);
      for (const e of topo.edges) {
        if (!e.faces.includes(f)) continue;
        for (const n of e.faces) if (inGroup.has(n) && !seen.has(n)) (seen.add(n), stack.push(n));
      }
    }
    groups.push(g);
  }
  const extras: Extras = [];
  for (const group of groups) {
    const lo = Math.min(...group.map((i) => span[i]![0]));
    const hi = Math.max(...group.map((i) => span[i]![1]));
    if (!(hi - lo > TOL)) return null;
    // sectioned where every wall of the group is: below that some may stand alone (a notch through a lid and on down a wall shows only the two
    // planes' stubs across the wall, its corner falling in the hollow)
    const shared = [Math.max(...group.map((i) => span[i]![0])), Math.min(...group.map((i) => span[i]![1]))];
    if (!(shared[1]! - shared[0]! > TOL)) return null;
    const mid = (shared[0]! + shared[1]!) / 2;
    const frame = frameFor(dir, [dir[0] * mid, dir[1] * mid, dir[2] * mid]);
    const to3 = (p: P2): Vec3 => [frame.origin[0] + frame.xDir[0] * p[0] + frame.yDir[0] * p[1], frame.origin[1] + frame.xDir[1] * p[0] + frame.yDir[1] * p[1], frame.origin[2] + frame.xDir[2] * p[0] + frame.yDir[2] * p[1]];
    // on a wall of the group: on its surface and inside the box of its vertices and edge middles (two notches may share one plane)
    const boxes = new Map(
      group.map((i) => {
        const pts = [...topo.vertices.filter((v) => v.faces.includes(i)).map((v) => v.point), ...topo.edges.filter((e) => e.faces.includes(i)).map((e) => e.mid)];
        return [i, [0, 1, 2].map((k) => [Math.min(...pts.map((q) => q[k]!)) - TOL, Math.max(...pts.map((q) => q[k]!)) + TOL])] as const;
      }),
    );
    const on = (p: Vec3) =>
      group.some((i) => {
        if (!boxes.get(i)!.every(([a, b], k) => p[k]! >= a! && p[k]! <= b!)) return false;
        const g = topo.faces[i]!.geometry;
        if (g?.type === 'plane') return Math.abs(dot(sub(p, g.origin), unit(g.normal))) <= TOL;
        if (g?.type === 'cylinder') return Math.abs(lineDistance(p, g.origin, unit(g.axis)) - g.radius) <= TOL;
        return false;
      });
    const ax = ((): P2 => {
      const v = sub(axis.origin, frame.origin);
      return [dot(v, frame.xDir), dot(v, frame.yDir)];
    })();
    const rect2 = { u0: ax[0] - far, u1: ax[0] + far, v0: ax[1] - far, v1: ax[1] + far };
    const pieces: Seg[] = [];
    for (const e of kernel.sectionEdges(shape, frame, rect2)) {
      if (e.kind === 'line' && on(to3(e.a)) && on(to3(e.b)) && on(to3([(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2]))) pieces.push({ kind: 'line', a: e.a, b: e.b });
      else if (e.kind === 'arc' && on(to3(e.a)) && on(to3(e.b)) && on(to3(e.mid))) {
        const turn = (e.mid[0] - e.a[0]) * (e.b[1] - e.mid[1]) - (e.mid[1] - e.a[1]) * (e.b[0] - e.mid[0]);
        pieces.push({ kind: 'arc', c: e.c, r: e.r, a: e.a, b: e.b, ccw: turn > 0 });
      }
    }
    // one open chain: each piece's end the next one's start (a piece turned round when it runs the other way)
    const close = (p: P2, q: P2) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= 1e-6;
    const flip = (s: Seg): Seg => (s.kind === 'line' ? { kind: 'line', a: s.b, b: s.a } : s.kind === 'arc' ? { ...s, a: s.b, b: s.a, ccw: !s.ccw } : s);
    if (pieces.length === 0) return null;
    const chain: Seg[] = [pieces.shift()!];
    const endOf = (s: Seg) => (s as { b: P2 }).b;
    const startOf = (s: Seg) => (s as { a: P2 }).a;
    for (let grown = true; grown && pieces.length; ) {
      grown = false;
      for (let k = 0; k < pieces.length; k++) {
        const s = pieces[k]!;
        const [h, t] = [startOf(chain[0]!), endOf(chain[chain.length - 1]!)];
        const add = close(startOf(s), t) ? (chain.push(s), true) : close(endOf(s), t) ? (chain.push(flip(s)), true) : close(endOf(s), h) ? (chain.unshift(s), true) : close(startOf(s), h) ? (chain.unshift(flip(s)), true) : false;
        if (add) {
          pieces.splice(k, 1);
          grown = true;
          break;
        }
      }
    }
    if (pieces.length) return null;
    const first = chain[0]!;
    const last = chain[chain.length - 1]!;
    if (first.kind !== 'line' || last.kind !== 'line' || close(first.a, last.b)) return null;
    // the end lines carried on outward to `far` from the axis
    const out = (p: P2, from: P2): P2 | null => {
      const u: P2 = [p[0] - from[0], p[1] - from[1]];
      const l = Math.hypot(...u);
      if (l <= 1e-12) return null;
      const d2: P2 = [u[0] / l, u[1] / l];
      const w: P2 = [p[0] - ax[0], p[1] - ax[1]];
      const b = w[0] * d2[0] + w[1] * d2[1];
      const c = w[0] * w[0] + w[1] * w[1] - far * far;
      const t = -b + Math.sqrt(b * b - c);
      return t > 0 ? [p[0] + d2[0] * t, p[1] + d2[1] * t] : null;
    };
    const s0 = out(first.a, first.b);
    const e0 = out(last.b, last.a);
    if (!s0 || !e0) return null;
    chain[0] = { kind: 'line', a: s0, b: first.b };
    chain[chain.length - 1] = { kind: 'line', a: last.a, b: e0 };
    // round the outside from the end back to the start, the shorter way, in steps of at most 30°
    const ang = (p: P2) => Math.atan2(p[1] - ax[1], p[0] - ax[0]);
    let sweep = ang(s0) - ang(e0);
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    const steps = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 6)));
    let prev = e0;
    for (let k = 1; k <= steps; k++) {
      const a = ang(e0) + (sweep * k) / steps;
      const p: P2 = k === steps ? s0 : [ax[0] + far * Math.cos(a), ax[1] + far * Math.sin(a)];
      chain.push({ kind: 'line', a: prev, b: p });
      prev = p;
    }
    // counter-clockwise: the signed area, arcs counted exactly
    const areaOf = (segs: Seg[]) =>
      segs.reduce((s, g) => {
        if (g.kind === 'line') return s + (g.a[0] * g.b[1] - g.b[0] * g.a[1]) / 2;
        if (g.kind !== 'arc') return s;
        const chord = (g.a[0] * g.b[1] - g.b[0] * g.a[1]) / 2;
        let th = Math.atan2(g.b[1] - g.c[1], g.b[0] - g.c[0]) - Math.atan2(g.a[1] - g.c[1], g.a[0] - g.c[0]);
        if (g.ccw) while (th <= 0) th += 2 * Math.PI;
        else while (th >= 0) th -= 2 * Math.PI;
        return s + chord + (g.r * g.r * (th - Math.sin(th))) / 2;
      }, 0);
    let segs = chain;
    if (areaOf(segs) < 0) segs = [...segs].reverse().map(flip);
    const area = areaOf(segs);
    // a floor of the cut at an end: a plane square to the axis there, meeting the group, its centre inside the outline (else the cut goes on through)
    const polygon = segs.flatMap((g) => [(g as { a: P2 }).a]);
    const inside = (p: P2) => {
      let c = false;
      for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
        const [a, b] = [polygon[i]!, polygon[j]!];
        if (a[1] > p[1] !== b[1] > p[1] && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) c = !c;
      }
      return c;
    };
    const floorAt = (h: number) =>
      topo.edges.some((e) =>
        e.faces.some((f) => {
          if (!group.some((g) => e.faces.includes(g)) || group.includes(f)) return false;
          const g = topo.faces[f]!.geometry;
          if (g?.type !== 'plane' || !parallel(g.normal, dir) || Math.abs(dot(g.origin, dir) - h) > TOL) return false;
          const v = sub(topo.faces[f]!.center, frame.origin);
          return inside([dot(v, frame.xDir), dot(v, frame.yDir)]);
        }),
      );
    const from = floorAt(lo) ? lo : lo - margin;
    const to = floorAt(hi) ? hi : hi + margin;
    const at = frameFor(dir, [dir[0] * from, dir[1] * from, dir[2] * from]);
    const move = (p: P2): P2 => {
      const v = sub(to3(p), at.origin);
      return [dot(v, at.xDir), dot(v, at.yDir)];
    };
    const moved = segs.map((g): Seg => (g.kind === 'line' ? { kind: 'line', a: move(g.a), b: move(g.b) } : g.kind === 'arc' ? { ...g, c: move(g.c), a: move(g.a), b: move(g.b) } : g));
    const loop: Loop = { segs: moved, area: Math.abs(area), depth: 0 };
    extras.push({ op: 'cut', rec: { type: 'extrude', dir, levels: [from, to], layers: [[{ frame: at, loops: [loop] }]] } });
  }
  return extras;
}

/** The floor under a file's measured precision: `Kernel.fileTolerance` reads gaps within 1e-7 mm as 0 (its FILE_TOLERANCE_FLOOR). */
const FILE_PRECISION_FLOOR = 1e-7;

/** Slice 2: the ruled wall as one loft between its rails, each on its own plane and closed by its chord. */
function ruledWindow(kernel: Kernel, shape: ShapeId, wallFace: number, frameFor: FrameFor): Extras | null {
  const ruled = kernel.ruledRails(shape, wallFace);
  if (!ruled) return null;
  const precision = Math.max(kernel.fileTolerance(shape).faces[wallFace] ?? 0, FILE_PRECISION_FLOOR);
  if (!(ruled.deviation <= precision / 6)) return null;
  // each section counter-clockwise on its own plane: the loft lines the sections up itself (`Kernel.loft`: the corner they start at, the way round;
  // measured, a second rail run backwards rebuilds the same solid)
  const sections = ruled.rails.map((r): PlanarProfile => {
    const frame = frameFor(r.normal, r.point);
    const nurbs = nurbsIn(r, frame, area2Of(nurbsIn(r, frame, false).poles) < 0);
    const loop: Loop = { segs: [nurbs, { kind: 'line', a: nurbs.b, b: nurbs.a }], area: Math.abs(area2Of(nurbs.poles)) / 2, depth: 0 };
    return { frame, loops: [loop] };
  });
  return [{ op: 'cut', rec: { type: 'sections', sections } }];
}

/** A plane through the axis: square to one of the default planes' normals when it can be, else to any direction across it. */
export function planeThroughAxis(dir: Vec3): Vec3 {
  for (const n of [[0, 0, 1], [0, 1, 0], [1, 0, 0]] as Vec3[]) if (square(n, dir, 1e-12)) return n;
  const helper: Vec3 = Math.abs(dir[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  return unit(cross(dir, helper));
}

// ------------------------------------------------------------------ the whole

/** Coaxial circular loft between two parallel planar circular caps with a circular mid-section. */
function loftBase(kernel: Kernel, shape: ShapeId, topo: Topology, odd: number[], frameFor: FrameFor, budget?: Budget): BaseRecord | null {
  if (odd.length !== 1 || topo.faces.length !== 3) return null;
  const caps = topo.faces.flatMap((f, i) => (i !== odd[0] && f.geometry?.type === 'plane' ? [{ i, normal: f.geometry.normal, center: f.center, area: f.area }] : []));
  if (caps.length !== 2 || !parallel(caps[0]!.normal, caps[1]!.normal)) return null;
  const d = canonical(caps[0]!.normal);
  if (!coaxial(caps[0]!.center, d, caps[1]!.center, d)) return null;
  const capRadii = caps.map((c) => {
    const r = Math.sqrt(c.area / Math.PI);
    const perim = topo.edges.filter((e) => e.faces.includes(c.i)).reduce((s, e) => s + e.length, 0);
    return Math.abs(perim - 2 * Math.PI * r) <= 1e-3 * r ? r : null;
  });
  if (capRadii[0] === null || capRadii[1] === null) return null;
  const axisOrigin = caps[0]!.center;
  const h0 = dot(caps[0]!.center, d);
  const h1 = dot(caps[1]!.center, d);
  const [lo, hi] = h0 < h1 ? [{ h: h0, r: capRadii[0] }, { h: h1, r: capRadii[1] }] : [{ h: h1, r: capRadii[1] }, { h: h0, r: capRadii[0] }];
  const hMid = (lo.h + hi.h) / 2;
  const midFrame = frameFor(d, [d[0] * hMid, d[1] * hMid, d[2] * hMid]);
  budget?.check();
  const box = kernel.bounds(shape);
  let edges: SectionEdge[];
  try {
    edges = kernel.sectionEdges(shape, midFrame, sectionRect(midFrame, box, false));
  } catch (e) {
    if (!(e instanceof KernelError)) throw e;
    return null;
  }
  if (edges.length === 0) return null;
  const v = sub(axisOrigin, midFrame.origin);
  const center2D: P2 = [dot(v, midFrame.xDir), dot(v, midFrame.yDir)];
  const samplePts: P2[] = [];
  for (const e of edges) {
    if (e.kind === 'circle') samplePts.push([e.c[0] + e.r, e.c[1]]);
    else if (e.kind === 'arc') samplePts.push(e.a, e.b, e.mid);
    else if (e.kind === 'line') samplePts.push(e.a, e.b);
    else if (e.kind === 'bezier') {
      for (const s of e.spans) {
        for (const pole of [s[0], s[s.length - 1]]) {
          if (pole) samplePts.push([pole[0] / pole[3], pole[1] / pole[3]]);
        }
      }
    }
  }
  if (samplePts.length === 0) return null;
  const dists = samplePts.map((p) => Math.hypot(p[0] - center2D[0], p[1] - center2D[1]));
  const rMid = dists.reduce((a, b) => a + b, 0) / dists.length;
  if (dists.some((dist) => Math.abs(dist - rMid) > 1e-3)) return null;
  const levels = [lo.h, hMid, hi.h];
  const radii = [lo.r, rMid, hi.r];
  const sections: PlanarProfile[] = levels.map((h, idx) => {
    const frame = frameFor(d, [d[0] * h, d[1] * h, d[2] * h]);
    const dv = sub(axisOrigin, frame.origin);
    const c: P2 = [dot(dv, frame.xDir), dot(dv, frame.yDir)];
    const r = radii[idx]!;
    return {
      frame,
      loops: [{ segs: [{ kind: 'circle', c, r }], area: Math.PI * r * r, depth: 0 }],
    };
  });
  return { type: 'loft', dir: d, levels, sections };
}

/**
 * Whether to read faces with no simple surface as rolling-ball rounds (C2.8; on unless `free` is false), and how many were (`nominated`, set by
 * `recognize`). A nomination is only a proposal: a face near a ball may be something else that is recognized without it (an elliptical corner of an
 * extrusion), so a caller whose rebuild with the rounds is refused asks again without them (ADR 0249).
 */
export interface FreeRoundsOption {
  free?: boolean;
  nominated?: number;
  /** C4: whether faces with no simple surface are read as the simple surface they are within tolerance (on unless false). Nomination, as the rounds are. */
  analytic?: boolean;
  /** How many faces were read so (set by `recognize`). */
  substituted?: number;
}

/**
 * Takes `shape` apart. The shapes made on the way are released; `shape` is not. Throws `RecognizeError` with a message for the user when some part of
 * the body is none of the features this recognizes.
 */
export function recognize(kernel: Kernel, shape: ShapeId, frameFor: FrameFor, budget?: Budget, approx?: SplineApproximation, rounds: FreeRoundsOption = {}): Recognition {
  if (kernel.solidCount(shape) !== 1) throw new RecognizeError(t('recognize.oneSolid', { n: kernel.solidCount(shape) }));
  const made: ShapeId[] = [];
  const reading = { on: rounds.analytic !== false, count: 0, tol: 0 };
  analyticRef.set(kernel, reading);
  // windows read after the rounds (slice 4b), and the refusal to give if that fails on the way: the free faces, as when they are not deferred
  let windowsAfterRounds: { odd: number[]; freeform: RecognizeError | null } | null = null;
  try {
    const raw = kernel.topology(shape);
    const odd0 = raw.faces.flatMap((f, i) => (ANALYTIC.has(f.surface) && f.geometry ? [] : [i]));
    // C2: those that are rolling-ball rounds are rounds, not freeform faces
    const rounds0 =
      odd0.length && rounds.free !== false ? freeRounds(kernel, shape, raw, odd0, kernel.smoothEdges(shape, raw.edges.map((_, i) => i)), adjacency(raw)) : [];
    rounds.nominated = rounds0.length;
    const roundSet = new Set(rounds0.map((c) => c.face));
    // C4: of the rest, those that are a simple surface the file wrote as a spline are read as that surface
    const topo0 = withAnalytic(kernel, shape, raw, odd0.filter((i) => !roundSet.has(i)));
    const odd = odd0.filter((i) => !roundSet.has(i) && !topo0.faces[i]!.geometry);
    if (odd.length) {
      const loft = loftBase(kernel, shape, topo0, odd, frameFor, budget);
      if (loft) {
        return {
          base: loft,
          holes: [],
          blends: [],
          counts: { faces: topo0.faces.length, blendFaces: 0, holeFaces: 0, baseFaces: topo0.faces.length },
        };
      }
      // asked to, faces like these may be the walls of an extrusion; they must all be walls along one direction, the direction some plane of the body faces
      const free = freeWalls(kernel, shape, approx);
      const along = (d: Vec3) => odd.every((i) => (free?.(i, d) ?? null) !== null);
      const planeDirs: Vec3[] = [];
      for (const c of CANONICAL) {
        if (topo0.faces.some((f) => f.geometry?.type === 'plane' && parallel(f.geometry.normal, c))) planeDirs.push(c);
      }
      for (const f of topo0.faces) {
        if (f.geometry?.type === 'plane') {
          const c = canonical(f.geometry.normal);
          if (!planeDirs.some((x) => parallel(x, c))) planeDirs.push(c);
        }
      }
      const oddSet = new Set(odd);
      const zeroAnalyticDirs = planeDirs.filter((d) =>
        topo0.faces.every((f, i) => oddSet.has(i) || !f.geometry || (f.geometry.type === 'plane' && parallel(f.geometry.normal, d)) || wallLean(f, d) !== null),
      );
      const checkDirs = zeroAnalyticDirs.length > 0 ? [...zeroAnalyticDirs, ...planeDirs.filter((d) => !zeroAnalyticDirs.includes(d))] : planeDirs;
      const walls = free && checkDirs.some((d) => along(d));
      // a body of revolution with windows (ADR 0259): tried even when the faces are walls along some direction, since a cut along the axis gives the
      // body planes facing across it (slice 3); it takes only a body of revolution with windows and returns null for any other
      // with rounds, the windows are read after the rounds are (slice 4b: the rounds stay in the body and are rebuilt as blends on the windows' edges)
      const windowed = rounds0.length ? null : revolvedWindow(kernel, shape, topo0, odd, frameFor, budget, approx);
      if (windowed) return windowed;
      const freeform = new RecognizeError(`${t('recognize.freeform', { n: odd.length, faces: describe(topo0, odd) })}${approx ? '' : ` ${t('recognize.freeformHint')}`}`, true);
      // deferred only when the body is laid out as one (its rounds, free and analytic, set aside): else reading the rounds first only costs time and
      // gives another reason for the same refusal (measured on the real parts: part-4 8.0 → 20.2 s, its message no longer the free faces)
      const blendFaces = rounds0.length ? blendCandidates(topo0, kernel.smoothEdges(shape, topo0.edges.map((_, i) => i)), adjacency(topo0)).map((c) => c.face) : [];
      if (rounds0.length && revolvedWindow(kernel, shape, topo0, odd, frameFor, budget, approx, new Set([...roundSet, ...blendFaces]), true)) windowsAfterRounds = { odd, freeform: walls ? null : freeform };
      else if (!walls) throw freeform;
    }
    let current = shape;
    const allBlends: BlendRecord[] = [];
    let totalBlendFaces = 0;
    const analyticUnremoved = new Set<number>();
    // rounds with no simple surface are left in the body (C2.8), and with them every other blend, read off where it is
    const skipDeleteFaces = topo0.faces.length > 500 || rounds0.length > 0;
    for (let pass = 0; pass < 4; pass++) {
      const topoPass = pass === 0 ? topo0 : readTopology(kernel, current);
      const smooth = kernel.smoothEdges(current, topoPass.edges.map((_, i) => i));
      const allCands = [...blendCandidates(topoPass, smooth, adjacency(topoPass)), ...(pass === 0 ? rounds0 : [])];
      if (allCands.length === 0) break;
      const supportedByOther = new Set(allCands.flatMap((c) => c.supports.filter((s) => s >= 0)));
      const outerCands = allCands.filter((c) => !supportedByOther.has(c.face));
      const cands = outerCands.length > 0 ? outerCands : allCands;
      const res = removeBlends(kernel, current, topoPass, cands, skipDeleteFaces);
      if (!res) break;
      if (res.analyticOnly) {
        for (const c of allCands) analyticUnremoved.add(c.face);
      } else {
        made.push((current = res.shape));
      }
      allBlends.unshift(...res.records);
      totalBlendFaces += res.removed;
      // A failed batch can leave some candidates on the new body. Reclassify those against its restored faces.
      if (res.analyticOnly || res.removed === allCands.length) break;
    }
    const topo1 = current === shape ? topo0 : readTopology(kernel, current);
    const adj1 = adjacency(topo1);
    if (analyticUnremoved.size) {
      // Connect support faces across analytically unremoved blends so findHoles sees through-hole entrance/exit rims.
      const smooth1 = kernel.smoothEdges(current, topo1.edges.map((_, i) => i));
      const cands1 = blendCandidates(topo1, smooth1, adj1);
      for (const c of cands1) {
        if (c.supports[0] >= 0 && c.supports[1] >= 0) {
          const [s0, s1] = c.supports;
          const e0 = adj1[c.face]!.get(s0) ?? [];
          const e1 = adj1[c.face]!.get(s1) ?? [];
          // Pick the rim edges on the cylinder side (smaller radius or shared with cylinder)
          const cylSide = topo1.faces[s0]!.geometry?.type === 'cylinder' ? s0 : s1;
          const planeSide = cylSide === s0 ? s1 : s0;
          const rimEdges = adj1[c.face]!.get(cylSide) ?? [...e0, ...e1];
          adj1[cylSide]!.set(planeSide, [...(adj1[cylSide]!.get(planeSide) ?? []), ...rimEdges]);
          adj1[planeSide]!.set(cylSide, [...(adj1[planeSide]!.get(cylSide) ?? []), ...rimEdges]);
        }
      }
    }
    let holes = findHoles(topo1, adj1, analyticUnremoved.size ? analyticUnremoved : undefined);
    let holeFaces = 0;
    if (holes.length) {
      if (analyticUnremoved.size) {
        for (const h of holes) for (const fi of h.faces) analyticUnremoved.add(fi);
        holeFaces = holes.reduce((a, h) => a + h.faces.length, 0);
        // Straight holes parallel to Z are kept directly as circular loops in the extruded layer sketch! So is a hole drafted with the layer (ADR 0255): its
        // wall a cone along Z within the draft a layer takes (`wallLean`), its circle carried to the layer's bottom like any other (measured: such a hole,
        // once recorded as a hole beside free rounds, left the drafted wall and a round blocking every extrusion direction)
        holes = holes.filter((h) => !(parallel(h.record.down, [0, 0, 1]) && (h.record.kind === 'straight' || h.faces.every((f) => wallLean(topo1.faces[f]!, [0, 0, 1]) !== null))));
      } else {
        let r: ReturnType<Kernel['deleteFaces']> | null = null;
        try {
          r = kernel.deleteFaces(current, holes.flatMap((h) => h.faces));
        } catch (e) {
          if (!(e instanceof KernelError)) throw e;
          holes = holes.filter((h) => {
            try {
              kernel.release(kernel.deleteFaces(current, h.faces).shape);
              return true;
            } catch (err) {
              if (err instanceof KernelError) return false;
              throw err;
            }
          });
          if (holes.length) r = kernel.deleteFaces(current, holes.flatMap((h) => h.faces));
        }
        if (r) {
          made.push((current = r.shape));
          holeFaces = holes.reduce((a, h) => a + h.faces.length, 0);
        }
      }
    }
    const topo2 = current === shape ? topo0 : readTopology(kernel, current);
    if (analyticUnremoved.size) {
      unremovedFacesRef.set(topo2, analyticUnremoved);
      unremovedHolesRef.set(topo2, holes.map((h) => h.record));
      const chRec = allBlends.find((b): b is ChamferRecord => b.type === 'chamfer');
      if (chRec) unremovedChamfersRef.set(topo2, chRec.edges);
    }
    if (windowsAfterRounds) {
      // the body as read: the rounds were left in it (`skipDeleteFaces`), so its faces are numbered as at the start
      const windowed = current === shape ? revolvedWindow(kernel, shape, topo0, windowsAfterRounds.odd, frameFor, budget, approx, new Set([...roundSet, ...analyticUnremoved])) : null;
      if (windowed) {
        return { ...windowed, holes: holes.map((h) => h.record), blends: allBlends, counts: { faces: topo0.faces.length, blendFaces: totalBlendFaces, holeFaces, baseFaces: topo2.faces.length - analyticUnremoved.size } };
      }
      if (windowsAfterRounds.freeform) throw windowsAfterRounds.freeform;
    }
    const axis = revolveAxis(topo2);
    const base = axis ? revolveBase(kernel, current, axis, planeThroughAxis(axis.dir), frameFor, budget) : baseOf(kernel, current, topo2, frameFor, 0, budget, approx);
    return {
      base,
      holes: holes.map((h) => h.record),
      blends: allBlends,
      counts: { faces: topo0.faces.length, blendFaces: totalBlendFaces, holeFaces, baseFaces: topo2.faces.length - analyticUnremoved.size },
    };
  } catch (e) {
    if (e instanceof RecognizeError && windowsAfterRounds?.freeform) throw windowsAfterRounds.freeform;
    throw e;
  } finally {
    rounds.substituted = reading.count;
    analyticRef.delete(kernel);
    for (const id of made) kernel.release(id);
  }
}

export type { FaceInfo };
