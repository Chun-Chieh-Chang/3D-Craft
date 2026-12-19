import { t } from '@3db/i18n';
import { edgeFingerprint, faceFingerprint, resolveRef, vertexFingerprint, type ElementNames } from '@3db/naming';
import type { Kernel, ShapeId, Topology } from '@3db/kernel';
import type { CosmeticThreadInfo, SourceProvider, RebuildResult } from './engine';
import { lookupThread, normalizedViewAxes, rightOf, sheetUp, type DrawingRef, type DrawingSketchCircle, type ElementFacts, type HoleInfo, type ThreadCallout, type PartDoc, type Ref, type ViewAxes, type ViewFeature } from '@3db/model';

/**
 * What a drawing's dimensions need to know of the part a view shows (C16.4): the elements a dimension points at, by persistent name, as numbers; and the
 * elements a view can be dimensioned from. Worked out from the part as built, in its own frame (a part is drawn alone, so that is the view's).
 */

type V3 = [number, number, number];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const PARALLEL = 1 - 1e-6;
const parallel = (a: readonly number[], b: readonly number[]) => Math.abs(dot(a, b)) >= PARALLEL;

/** The solved circle in its original sketch plane, including circles removed by later features.
 * This describes theoretical sketch geometry, not an edge of the finished solid. */
export function sketchCircleFacts(sketches: RebuildResult['sketches'], sketchId: string, entityId: string): ElementFacts | null {
  const sketch = sketches.get(sketchId);
  const circle = sketch?.solved.geometry.get(entityId);
  if (!sketch || sketch.solved.status === 'failed' || circle?.type !== 'circle' || !Number.isFinite(circle.r) || circle.r <= 0) return null;
  const { origin, xDir, yDir, normal } = sketch.frame;
  const point: V3 = [0, 1, 2].map(i => origin[i]! + circle.c[0] * xDir[i]! + circle.c[1] * yDir[i]!) as V3;
  if (!point.every(Number.isFinite) || !normal.every(Number.isFinite)) return null;
  return { kind: 'edge', type: 'circle', point, dir: normal, radius: circle.r };
}

/** The circles a user can explicitly choose, including those removed by later operations. */
export function drawingSketchCircles(sketches: RebuildResult['sketches']): DrawingSketchCircle[] {
  const out: DrawingSketchCircle[] = [];
  for (const [id, value] of sketches) for (const entity of value.sketch.entities) {
    if (entity.type !== 'circle') continue;
    const facts = sketchCircleFacts(sketches, id, entity.id);
    if (facts) out.push({ ref: { kind: 'sketch', name: `${id}:${entity.id}` }, sketchName: value.sketch.name, facts });
  }
  return out;
}

/**
 * A solved sketch arc (ADR 0279): a circle's facts with the arc's start, middle and end. What a radius dimension needs
 * of the centre line of a swept path, which the model has no edge for.
 */
export function sketchArcFacts(sketches: RebuildResult['sketches'], sketchId: string, entityId: string): ElementFacts | null {
  const sketch = sketches.get(sketchId);
  const arc = sketch?.solved.geometry.get(entityId);
  if (!sketch || sketch.solved.status === 'failed' || arc?.type !== 'arc' || !Number.isFinite(arc.r) || arc.r <= 0) return null;
  const { origin, xDir, yDir, normal } = sketch.frame;
  const at = (u: number, v: number): V3 => [0, 1, 2].map(i => origin[i]! + u * xDir[i]! + v * yDir[i]!) as V3;
  const point = at(arc.c[0], arc.c[1]);
  const start = at(arc.c[0] + arc.r * Math.cos(arc.a0), arc.c[1] + arc.r * Math.sin(arc.a0));
  const end = at(arc.c[0] + arc.r * Math.cos(arc.a1), arc.c[1] + arc.r * Math.sin(arc.a1));
  // counter-clockwise from a0 to a1: the middle is half the sweep past a0, the sweep taken in (0, 2π]
  let sweep = arc.a1 - arc.a0;
  while (sweep <= 0) sweep += 2 * Math.PI;
  while (sweep > 2 * Math.PI) sweep -= 2 * Math.PI;
  const mid = at(arc.c[0] + arc.r * Math.cos(arc.a0 + sweep / 2), arc.c[1] + arc.r * Math.sin(arc.a0 + sweep / 2));
  if (![...point, ...start, ...mid, ...end, ...normal].every(Number.isFinite)) return null;
  return { kind: 'edge', type: 'circle', point, dir: normal, radius: arc.r, arc: [start, mid, end] };
}

/**
 * The arcs a drawing must give a radius for because a swept body follows them (ADR 0279): every arc of the sketch a sweep's path is, or of the one or two sketches a
 * projected curve used as a path is made from, as sketch references ("sk1:a1"). Construction arcs are not part of the path; suppressed sweeps make no body.
 */
export function sweptPathArcs(doc: Pick<PartDoc, 'features'>): string[] {
  return sweptPaths(doc).pathArcs;
}

/** The sweeps of a part and the arcs of their paths (ADR 0279): what `dimensionCoverage` asks of a drawing of it beyond its views. */
export function sweptPaths(doc: Pick<PartDoc, 'features'>): { pathArcs: string[]; sweeps: string[] } {
  const sweeps = doc.features.filter((f) => f.type === 'sweep' && !f.suppressed).map((f) => f.id);
  return { pathArcs: sweptArcs(doc), sweeps };
}

/**
 * Where a swept path goes from one piece to the next (ADR 0279), as places a view sees edge-on: the circular edge between two side faces cut from the same profile
 * entity of a sweep, whose plane is square to the view's x or y. A path is fixed by its arcs and these places (the 30 up to the bend), so the dimension graph must
 * tie them; a seam on a slanted plane follows from the arcs and the tangency and is not asked for. They are planes for the graph, with no area, so never a datum.
 */
export function sweepSeamFeatures(topology: Topology, names: ElementNames, viewAxes: ViewAxes, sweeps: readonly string[]): ViewFeature[] {
  if (sweeps.length === 0) return [];
  const own = new Set(sweeps);
  const profile = (face: number): string | null => {
    const m = /^([^:{}|]+):side:([^@{}|]+)@(.+)$/.exec(names.faces[face] ?? '');
    return m && own.has(m[1]!) ? `${m[1]}:side:${m[2]}` : null;
  };
  const axes = normalizedViewAxes(viewAxes);
  const r = rightOf(axes), up = sheetUp(axes);
  const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const out: ViewFeature[] = [];
  topology.edges.forEach((e, i) => {
    const g = e.geometry;
    if (!g || e.faces.length !== 2 || e.faces[0] === e.faces[1]) return;
    const [a, b] = e.faces.map(profile);
    if (!a || a !== b) return;
    const name = names.edges[i];
    if (!name) return;
    // a circle by its plane; any other curve (OCCT often makes the seam a B-spline) by its points, all of which must be on one plane square to the way
    const points = g.type === 'circle' ? null : 'samples' in g && Array.isArray(g.samples) && g.samples.length >= 3 ? (g.samples as readonly (readonly number[])[]) : null;
    if (g.type !== 'circle' && !points) return;
    for (const [axis, w] of [['x', r], ['y', up]] as const) {
      if (g.type === 'circle') {
        if (Math.abs(Math.abs(dot(g.normal, w)) - 1) > 1e-6) continue;
        out.push({ type: 'plane', ref: { kind: 'edge', name }, axis, coord: dot(g.center, w), area: 0 });
        continue;
      }
      // the same test the dimension's own facts make of it (`planarRing`), so the place the graph asks for is one a dimension can be put on
      const ring = planarRing(points!);
      if (!ring || Math.abs(Math.abs(dot(ring.normal, w)) - 1) > 1e-6) continue;
      out.push({ type: 'plane', ref: { kind: 'edge', name }, axis, coord: dot(ring.point, w), area: 0 });
    }
  });
  return out;
}

function sweptArcs(doc: Pick<PartDoc, 'features'>): string[] {
  const byId = new Map(doc.features.map((f) => [f.id, f]));
  const out: string[] = [];
  for (const f of doc.features) {
    if (f.type !== 'sweep' || f.suppressed) continue;
    const path = byId.get(f.path);
    const sketches = path?.type === 'sketch' ? [path.id] : path?.type === 'projectedCurve' && path.mode === 'sketchOnSketch' ? [path.sketch, ...(path.secondSketch ? [path.secondSketch] : [])] : [];
    for (const id of sketches) {
      const sk = byId.get(id);
      if (sk?.type !== 'sketch') continue;
      for (const e of sk.entities) if (e.type === 'arc' && !e.construction) out.push(`${id}:${e.id}`);
    }
  }
  return [...new Set(out)];
}

/**
 * Whether sampled points make a closed curve lying in one plane (ADR 0279): its mean point and the plane's normal (Newell's method), or null when it is open, too
 * small, or leaves the plane by more than 1e-6 of its size.
 */
export function planarRing(samples: readonly (readonly number[])[]): { point: V3; normal: V3 } | null {
  const n = samples.length;
  if (n < 4) return null;
  const first = samples[0]!, last = samples[n - 1]!;
  const size = Math.max(...samples.map((p) => Math.hypot(p[0]! - first[0]!, p[1]! - first[1]!, p[2]! - first[2]!)));
  if (!(size > 1e-3) || Math.hypot(last[0]! - first[0]!, last[1]! - first[1]!, last[2]! - first[2]!) > 1e-6 * size) return null;
  const pts = samples.slice(0, n - 1);
  const point = [0, 1, 2].map((i) => pts.reduce((s, p) => s + p[i]!, 0) / pts.length) as V3;
  const normal: V3 = [0, 0, 0];
  pts.forEach((p, i) => {
    const q = pts[(i + 1) % pts.length]!;
    normal[0] += (p[1]! - q[1]!) * (p[2]! + q[2]!);
    normal[1] += (p[2]! - q[2]!) * (p[0]! + q[0]!);
    normal[2] += (p[0]! - q[0]!) * (p[1]! + q[1]!);
  });
  const l = Math.hypot(...normal);
  if (!(l > 1e-12)) return null;
  const u = normal.map((x) => x / l) as V3;
  const off = Math.max(...pts.map((p) => Math.abs((p[0]! - point[0]) * u[0] + (p[1]! - point[1]) * u[1] + (p[2]! - point[2]) * u[2])));
  return off <= 1e-6 * size ? { point, normal: u } : null;
}

/** Resolve a persisted sketch reference against the latest solved model, never cached coordinates: a whole circle, or (ADR 0279) an arc. */
export function drawingSketchFacts(sketches: RebuildResult['sketches'], ref: Ref): ElementFacts | { error: string } {
  const match = ref.kind === 'sketch' ? /^([^:]+):([^:]+)$/.exec(ref.name) : null;
  return (match && (sketchCircleFacts(sketches, match[1]!, match[2]!) ?? sketchArcFacts(sketches, match[1]!, match[2]!))) || { error: t('drawing.refMissing', { name: ref.name }) };
}

/**
 * Where a slanted plane seen edge-on ends on a face square to the view (ADR 0298): at each end of the line it is seen as, the corner the part has there — a
 * vertex of the slant shared with a plane whose normal is the view's x or y. `on` is the way that plane lies square to ('y': seen as a horizontal line), so
 * the corner's place is along the other way. An end that meets an arc, another slant or nothing square has none.
 */
function slantEnds(topology: Topology, names: ElementNames, face: number, at: [number, number], dir: [number, number], right: V3, up: V3, view: V3) {
  const seen = topology.vertices.flatMap((v, index) => {
    if (!v.faces.includes(face)) return [];
    const p: [number, number] = [dot(v.point, right), dot(v.point, up)];
    return [{ index, p, t: (p[0] - at[0]) * dir[0] + (p[1] - at[1]) * dir[1] }];
  });
  if (seen.length < 2) return [];
  const lo = Math.min(...seen.map((s) => s.t));
  const hi = Math.max(...seen.map((s) => s.t));
  const tol = 1e-6 * Math.max(1, hi - lo);
  const ends: { at: [number, number]; on: 'x' | 'y'; vertex: Ref }[] = [];
  for (const t of [lo, hi]) {
    let found: (typeof ends)[number] | null = null;
    for (const s of seen) {
      if (found || Math.abs(s.t - t) > tol) continue;
      for (const j of topology.vertices[s.index]!.faces) {
        const pg = topology.faces[j]!.geometry;
        if (j === face || pg?.type !== 'plane' || Math.abs(dot(pg.normal, view)) > 1e-6) continue;
        const on = parallel(pg.normal, up) ? 'y' : parallel(pg.normal, right) ? 'x' : null;
        if (!on) continue;
        found = { at: s.p, on, vertex: { kind: 'vertex', name: names.vertices[s.index]!, fingerprint: vertexFingerprint(topology, s.index) } };
        break;
      }
    }
    if (found) ends.push(found);
  }
  return ends;
}

/** A straight edge of a slanted plane square to the view, seen in true length (its longest): what a chamfer dimension on the slant measures (ADR 0298). */
function slantEdge(topology: Topology, names: ElementNames, face: number, view: V3): Ref | null {
  let best = -1;
  topology.edges.forEach((e, index) => {
    if (e.curve !== 'line' || !e.dir || !e.faces.includes(face) || Math.abs(dot(e.dir, view)) > 1e-6) return;
    if (best < 0 || e.length > topology.edges[best]!.length) best = index;
  });
  return best < 0 ? null : refOf(topology, names, 'edge', best);
}

/** The two circular edges where a cylinder face ends, whole circles of its radius about its axis, the nearer to the axis' origin first; fewer than two when it does not end that way. */
function cylinderEnds(topology: Topology, face: number) {
  const g = topology.faces[face]!.geometry;
  if (g?.type !== 'cylinder') return [];
  const along = (p: readonly number[]) => (p[0]! - g.origin[0]) * g.axis[0] + (p[1]! - g.origin[1]) * g.axis[1] + (p[2]! - g.origin[2]) * g.axis[2];
  const tol = 1e-6 * Math.max(1, g.radius);
  const ends = topology.edges.flatMap((e) => {
    const c = e.geometry;
    if (c?.type !== 'circle' || !e.faces.includes(face) || Math.abs(c.radius - g.radius) > tol || !parallel(c.normal, g.axis)) return [];
    const t = along(c.center);
    const off = Math.hypot(c.center[0] - g.origin[0] - t * g.axis[0], c.center[1] - g.origin[1] - t * g.axis[1], c.center[2] - g.origin[2] - t * g.axis[2]);
    return off <= tol ? [{ edge: e, t, center: c.center }] : [];
  });
  // the same circle can appear once per side of a seam; one end for each place along the axis
  const distinct = ends.filter((x, i) => ends.findIndex((y) => Math.abs(y.t - x.t) <= tol) === i).sort((a, b) => a.t - b.t);
  return distinct;
}

/**
 * The concentric cylinder on the other side of the plane at a cylinder's end, when that plane is an annulus: the plane's other circular edge is about the same
 * axis and bigger (`bigger`) or smaller than the cylinder, and a concave cylinder of that radius is on its far side. Its face number, or null.
 */
function neighbour(topology: Topology, g: { origin: readonly number[]; axis: readonly number[]; radius: number }, end: { edge: Topology['edges'][number] }, own: number, bigger: boolean): number | null {
  const f = end.edge.faces.find((x) => x !== own);
  const plane = f === undefined ? undefined : topology.faces[f]!.geometry;
  if (f === undefined || plane?.type !== 'plane' || !parallel(plane.normal, g.axis)) return null;
  const tol = 1e-6 * Math.max(1, g.radius);
  for (const e2 of topology.edges) {
    const c = e2.geometry;
    if (c?.type !== 'circle' || e2 === end.edge || !e2.faces.includes(f) || !parallel(c.normal, g.axis)) continue;
    if (bigger ? c.radius <= g.radius + tol : c.radius >= g.radius - tol) continue;
    const rel = [c.center[0] - g.origin[0]!, c.center[1] - g.origin[1]!, c.center[2] - g.origin[2]!];
    const t = rel[0]! * g.axis[0]! + rel[1]! * g.axis[1]! + rel[2]! * g.axis[2]!;
    if (Math.hypot(rel[0]! - t * g.axis[0]!, rel[1]! - t * g.axis[1]!, rel[2]! - t * g.axis[2]!) > tol) continue;
    const wall = e2.faces.find((x) => x !== f);
    const wg = wall === undefined ? undefined : topology.faces[wall]!.geometry;
    if (wall !== undefined && wg?.type === 'cylinder' && !wg.convex && Math.abs(wg.radius - c.radius) <= 1e-6 * Math.max(1, c.radius)) return wall;
  }
  return null;
}

/** Full coaxial circular ends of a native conical frustum; trimmed cones and drill tips are not chamfer profiles. */
export function coneEnds(topology: Topology, face: number) {
  const g = topology.faces[face]!.geometry;
  if (g?.type !== 'cone') return [];
  const ends = topology.edges.flatMap(e => {
    const c = e.geometry;
    if (c?.type !== 'circle' || !e.faces.includes(face) || !parallel(c.normal, g.axis) || Math.abs(e.length - 2 * Math.PI * c.radius) > 1e-5 * Math.max(1, c.radius)) return [];
    const rel = c.center.map((v, i) => v - g.apex[i]!);
    const t = dot(rel, g.axis);
    if (Math.hypot(...rel.map((v, i) => v - t * g.axis[i]!)) > 1e-6 * Math.max(1, c.radius)) return [];
    return [{ center: c.center, radius: c.radius, t, edge: e }];
  });
  return ends.filter((e, i) => ends.findIndex(o => Math.abs(o.t - e.t) < 1e-7) === i).sort((a, b) => a.t - b.t);
}

/** Setback on the end plane, measured from its intersection with the adjoining cone.
 * Only use an unambiguous full circular planar end and coaxial cone; otherwise
 * the actual axial/radial span remains the dimension's existing ground truth. */
function taperedChamferSetback(topology: Topology, face: number): number | undefined {
  const g = topology.faces[face]?.geometry;
  if (g?.type !== 'cone') return undefined;
  const ends = coneEnds(topology, face);
  if (ends.length !== 2) return undefined;
  for (const [planar, wall] of [[ends[0]!, ends[1]!], [ends[1]!, ends[0]!]] as const) {
    const p = planar.edge.faces.filter(i => i !== face).map(i => topology.faces[i]?.geometry);
    const w = wall.edge.faces.filter(i => i !== face).map(i => topology.faces[i]?.geometry);
    if (p.length !== 1 || p[0]?.type !== 'plane' || !parallel(p[0].normal, g.axis) || w.length !== 1 || w[0]?.type !== 'cone' || !parallel(w[0].axis, g.axis)) continue;
    const cone = w[0];
    const relative = wall.center.map((v, i) => v - cone.apex[i]!);
    const z = dot(relative, g.axis);
    const off = Math.hypot(...relative.map((v, i) => v - z * g.axis[i]!));
    if (off > 1e-6 * Math.max(1, wall.radius) || Math.abs(z) < 1e-9) continue;
    const slope = Math.sign(z) * Math.abs(Math.tan(cone.halfAngle));
    const intersection = wall.radius + slope * (planar.t - wall.t);
    const setback = Math.abs(intersection - planar.radius);
    if (intersection > 0 && Number.isFinite(setback) && setback > 1e-9) return setback;
  }
  return undefined;
}

/** The countersink at a cylinder's end, when the face beyond it is a cone whose other circular edge is bigger and about the same axis: its diameter and included angle (degrees). */
function countersinkAt(topology: Topology, g: { origin: readonly number[]; axis: readonly number[]; radius: number }, end: { edge: Topology['edges'][number]; t: number }, own: number): { callout: NonNullable<HoleInfo['countersink']>; depth: number } | null {
  const f = end.edge.faces.find((x) => x !== own);
  const cone = f === undefined ? undefined : topology.faces[f]!.geometry;
  if (f === undefined || cone?.type !== 'cone' || !parallel(cone.axis, g.axis)) return null;
  const tol = 1e-6 * Math.max(1, g.radius);
  for (const e2 of topology.edges) {
    const c = e2.geometry;
    if (c?.type !== 'circle' || e2 === end.edge || !e2.faces.includes(f) || !parallel(c.normal, g.axis) || c.radius <= g.radius + tol) continue;
    const rel = [c.center[0] - g.origin[0]!, c.center[1] - g.origin[1]!, c.center[2] - g.origin[2]!];
    const t = rel[0]! * g.axis[0]! + rel[1]! * g.axis[1]! + rel[2]! * g.axis[2]!;
    if (Math.hypot(rel[0]! - t * g.axis[0]!, rel[1]! - t * g.axis[1]!, rel[2]! - t * g.axis[2]!) > tol) continue;
    return { callout: { diameter: 2 * c.radius, angle: (2 * Math.abs(cone.halfAngle) * 180) / Math.PI }, depth: Math.abs(t - end.t) };
  }
  return null;
}

/**
 * What the model says of a hole (C16.5): a whole concave cylinder, how deep, through or blind (an end closed by a disc or a cone is blind), and a counterbore (the
 * annular plane at the mouth, with a bigger concentric cylinder beyond it) or a countersink (a cone with a circular edge on each side, the smaller the hole's: its
 * diameter at the mouth and its included angle). Null for what is not a hole: a convex cylinder, an arc, one closed at both ends, the wall of a counterbore (it is part
 * of the hole below it). The thread of a tapped hole is not in the shape: see `holeFeatures`.
 */
export function holeInfo(topology: Topology, face: number): HoleInfo | null {
  const g = topology.faces[face]?.geometry;
  if (g?.type !== 'cylinder' || g.convex) return null;
  const ends = cylinderEnds(topology, face);
  if (ends.length !== 2) return null;
  if (ends.some((e) => neighbour(topology, g, e, face, false) !== null)) return null;
  const depth = ends[1]!.t - ends[0]!.t;
  const disc = Math.PI * g.radius * g.radius;
  const closed = ends.map((e) => {
    const f = e.edge.faces.find((x) => x !== face);
    const o = f === undefined ? undefined : topology.faces[f]!;
    if (!o?.geometry) return false;
    // a cone that comes to a point (one circular edge: the hole's) is a drill point; a cone that narrows or leads to another internal step is not an open exit
    if (o.geometry.type === 'cone') {
      const circles = topology.edges.filter((x) => x.geometry?.type === 'circle' && x.faces.includes(f!));
      if (circles.length <= 1) return true;
      return circles.every((x) => x === e.edge || (x.geometry?.type === 'circle' && x.geometry.radius <= g.radius + 1e-6 * Math.max(1, g.radius)));
    }
    if (o.geometry.type === 'torus') {
      const circles = topology.edges.filter((x) => x.geometry?.type === 'circle' && x.faces.includes(f!));
      return circles.every((x) => x === e.edge || (x.geometry?.type === 'circle' && x.geometry.radius <= g.radius + 1e-6 * Math.max(1, g.radius)));
    }
    return o.geometry.type === 'plane' && parallel(o.geometry.normal, g.axis) && Math.abs(o.area - disc) <= 1e-3 * disc;
  });
  if (closed[0] && closed[1]) return null;
  const info: HoleInfo = { through: !closed[0] && !closed[1], depth };
  ends.forEach((e, i) => {
    if (closed[i] || info.counterbore || info.countersink) return;
    const cone = countersinkAt(topology, g, e, face);
    if (cone) {
      info.countersink = cone.callout;
      // The depth is measured from the mouth, not from the end of its cone.
      info.depth += cone.depth;
      return;
    }
    const wall = neighbour(topology, g, e, face, true);
    if (wall === null) return;
    const wg = topology.faces[wall]!.geometry;
    const wallEnds = cylinderEnds(topology, wall);
    if (wg?.type === 'cylinder' && wallEnds.length === 2) {
      info.counterbore = { diameter: 2 * wg.radius, depth: wallEnds[1]!.t - wallEnds[0]!.t };
      // Include the larger cylinder between the shoulder and the mouth.
      info.depth += info.counterbore.depth;
    }
  });
  return info;
}

/**
 * The hole features of a part, by id: what the shape cannot say of a hole (a tapped one has no thread in the model; a 45° chamfer at the mouth of a dowel hole is the
 * same cone as a countersink), for `elementFacts` and `viewFeatures`. A hole whose feature is not here (an imported shape) is read from its shape alone.
 */
export type HoleFeatures = ReadonlyMap<string, { kind: HoleKindName; size?: string; toleranceClass?: string }>;
type HoleKindName = Extract<PartDoc['features'][number], { type: 'hole' }>['kind'];

/**
 * The hole features of a part's document, and of the master models its derived bodies are taken from (`sources` finds them): a derived body keeps the names of
 * its master's faces, so the holes the master made are the holes of the part. A feature of the document itself is the one a clashing id means.
 */
export function holeFeatures(doc: Pick<PartDoc, 'features'>, sources?: SourceProvider): HoleFeatures {
  const out = new Map<string, { kind: HoleKindName; size?: string; toleranceClass?: string }>();
  for (const f of doc.features) {
    if (f.type !== 'derivedBody') continue;
    const master = sources?.get(f.source);
    if (master) for (const [id, h] of holeFeatures(master.doc, master.sources)) out.set(id, h);
  }
  for (const f of doc.features) if (f.type === 'hole') out.set(f.id, { kind: f.kind, ...(f.size ? { size: f.size } : {}), ...(f.toleranceClass ? { toleranceClass: f.toleranceClass } : {}) });
  return out;
}

/**
 * Persistent name prefixes (`<sketchId>.<textEntityId>#`) of sketch text entities in `doc` (and derived master models).
 * Side walls extruded/cut from font strokes are engraved text geometry, not functional slanted surfaces to auto-dimension.
 */
export function sketchTextPrefixes(doc: Pick<PartDoc, 'features'>, sources?: SourceProvider): Set<string> {
  const out = new Set<string>();
  for (const f of doc.features) {
    if (f.type === 'derivedBody') {
      const master = sources?.get(f.source);
      if (master) for (const p of sketchTextPrefixes(master.doc, master.sources)) out.add(p);
    } else if (f.type === 'sketch') {
      for (const e of f.entities) if (e.type === 'text') out.add(`${f.id}.${e.id}#`);
    }
  }
  return out;
}

export function sketchesTextPrefixes(sketches: RebuildResult['sketches']): Set<string> {
  const out = new Set<string>();
  for (const [id, value] of sketches) {
    for (const e of value.sketch.entities) if (e.type === 'text') out.add(`${id}.${e.id}#`);
  }
  return out;
}

function isSketchTextFace(name: string, textPrefixes: ReadonlySet<string> | undefined): boolean {
  if (!textPrefixes || textPrefixes.size === 0) return false;
  const m = /:side:(.+)$/.exec(name);
  if (!m) return false;
  for (const p of textPrefixes) if (m[1]!.startsWith(p)) return true;
  return false;
}

/**
 * What the feature that made a hole adds to what the shape says (`<feature>:side:<sketch>.<point>.wall` is the wall of one of its holes): the thread of a tapped
 * hole, and no countersink for the cone of anything but a countersunk hole (it is the chamfer of a dowel hole).
 */
function withFeature(hole: HoleInfo, name: string, features: HoleFeatures | undefined): HoleInfo {
  const m = /^([^:]+):side:.*\.wall$/.exec(name);
  const f = m ? features?.get(m[1]!) : undefined;
  if (!f) return hole;
  const { countersink, ...rest } = hole;
  const out: HoleInfo = f.kind === 'countersink' && countersink ? { ...rest, countersink } : rest;
  return f.kind === 'tapped' ? { ...out, thread: f.size ? { size: f.size, ...(f.toleranceClass ? { toleranceClass: f.toleranceClass } : {}), ...(lookupThread(f.size) ? { pitch: lookupThread(f.size)!.pitch } : {}) } : {} } : out;
}

/** Resolve through the same persistent-name/fingerprint path as dimensions; ambiguous annotations stay unlabelled. */
function threadOnFace(topology: Topology, names: ElementNames, face: number, threads: readonly CosmeticThreadInfo[] = []): ThreadCallout | undefined {
  const matches = threads.filter((ct) => {
    const resolved = resolveRef(ct.targetFace, names, topology);
    return resolved.ok && resolved.index === face;
  });
  if (matches.length !== 1) return undefined;
  const ct = matches[0]!;
  return { majorDiameter: ct.majorDiameter, minorDiameter: ct.minorDiameter, pitch: ct.pitch, depth: ct.depth, threadType: ct.threadType, endCondition: ct.endCondition,
    origin: ct.origin, axis: ct.axis, ...(ct.toleranceClass ? { toleranceClass: ct.toleranceClass } : {}),
    ...(ct.standardMode === 'standard' && ct.standardDesignation && lookupThread(ct.standardDesignation) ? { designation: ct.standardDesignation } : {}) };
}

/** What the element a reference points at is (a face, edge or vertex of the part), or why it cannot be told: it is gone, or the name fits more than one. */
export function elementFacts(topology: Topology, names: ElementNames, ref: DrawingRef, features?: HoleFeatures, cosmeticThreads?: readonly CosmeticThreadInfo[]): ElementFacts | { error: string } {
  if (ref.kind === 'projection') return { error: t('drawing.projectedRefLost') };
  const r = resolveRef(ref, names, topology);
  if (!r.ok) return { error: t(r.reason === 'missing' ? 'drawing.refMissing' : 'drawing.refAmbiguous', { name: ref.name }) };
  if (ref.kind === 'vertex') return { kind: 'vertex', type: 'point', point: topology.vertices[r.index]!.point };
  if (ref.kind === 'edge') {
    const e = topology.edges[r.index]!;
    const g = e.geometry;
    if (g?.type === 'circle') {
      const holes = e.faces.flatMap((face) => { const h = holeInfo(topology, face); return h ? [withFeature(h, names.faces[face]!, features)] : []; });
      const threads = e.faces.flatMap((face) => { const ct = threadOnFace(topology, names, face, cosmeticThreads); return ct ? [ct] : []; });
      return { kind: 'edge', type: 'circle', point: g.center, dir: g.normal, radius: g.radius, ...(threads.length === 1 ? { thread: threads[0] } : {}), ...(holes.length === 1 ? { hole: holes[0] } : {}) };
    }
    if (e.curve === 'line' && e.dir) {
      const first = topology.vertices[e.vertices[0]!]?.point;
      const last = topology.vertices[e.vertices[1]!]?.point;
      if (ref.crossing) {
        const { name, fingerprint } = ref.crossing.edge;
        const other = elementFacts(topology, names, { kind: 'edge', name, ...(fingerprint ? { fingerprint } : {}) });
        if ('error' in other) return other;
        if (!first || !last || other.type !== 'line' || !other.ends) return { error: t('drawing.dimPointLost') };
        return { kind: 'edge', type: 'line', point: e.mid, dir: e.dir, ends: [first, last], crossingEnds: other.ends };
      }
      return { kind: 'edge', type: 'line', point: e.mid, dir: e.dir, ...(first && last ? { ends: [first, last] } : {}) };
    }
    // a closed edge lying in one plane (ADR 0279: the seam where a swept tube goes from straight to bent, which OCCT often makes a B-spline): a place along its
    // plane's normal, as a plane seen edge-on is; its middle is the mean of its points
    const ring = g?.type === 'bspline' ? planarRing(g.samples) : null;
    if (ring) return { kind: 'edge', type: 'ring', point: ring.point, dir: ring.normal };
    return { error: t('drawing.refKind', { name: ref.name }) };
  }
  if (ref.kind === 'face') {
    const f = topology.faces[r.index]!;
    const g = f.geometry;
    if (g?.type === 'plane') return { kind: 'face', type: 'plane', point: g.origin, dir: g.normal, center: f.center };
    if (g?.type === 'cylinder') {
      const hole = holeInfo(topology, r.index);
      const thread = threadOnFace(topology, names, r.index, cosmeticThreads);
      const ends = cylinderEnds(topology, r.index);
      return { kind: 'face', type: 'cylinder', point: g.origin, center: f.center, ...(ends.length === 2 ? { ends: ends.map(e => e.center) as [[number, number, number], [number, number, number]] } : {}), dir: g.axis, radius: g.radius, ...(thread ? { thread } : {}), ...(hole ? { hole: withFeature(hole, names.faces[r.index]!, features) } : {}) };
    }
    if (g?.type === 'cone') {
      const ends = coneEnds(topology, r.index);
      if (ends.length === 2) {
        const chamferSetback = taperedChamferSetback(topology, r.index);
        return { kind: 'face', type: 'cone', point: f.center, dir: g.axis, ends: [ends[0]!.center, ends[1]!.center], endRadii: [ends[0]!.radius, ends[1]!.radius], ...(chamferSetback !== undefined ? { chamferSetback } : {}) };
      }
      let tMin = Infinity;
      let tMax = -Infinity;
      for (const e of topology.edges) {
        if (!e.faces.includes(r.index)) continue;
        for (const vi of e.vertices) {
          const vp = topology.vertices[vi]?.point;
          if (!vp) continue;
          const t = dot([vp[0] - g.apex[0], vp[1] - g.apex[1], vp[2] - g.apex[2]], g.axis);
          if (t < tMin) tMin = t;
          if (t > tMax) tMax = t;
        }
      }
      if (tMax - tMin > 1e-6) {
        const tanA = Math.abs(Math.tan(g.halfAngle));
        const p0: V3 = [g.apex[0] + tMin * g.axis[0], g.apex[1] + tMin * g.axis[1], g.apex[2] + tMin * g.axis[2]];
        const p1: V3 = [g.apex[0] + tMax * g.axis[0], g.apex[1] + tMax * g.axis[1], g.apex[2] + tMax * g.axis[2]];
        return { kind: 'face', type: 'cone', point: f.center, dir: g.axis, ends: [p0, p1], endRadii: [Math.abs(tMin) * tanA, Math.abs(tMax) * tanA] };
      }
    }
    if (g?.type === 'sphere') return { kind: 'face', type: 'sphere', point: g.center, radius: g.radius };
    // a fillet or a round: its radius is the tube's, and its axis and the circle the tube's middle runs on are what say where the arc is
    if (g?.type === 'torus') return { kind: 'face', type: 'torus', point: g.center, dir: g.axis, radius: g.minor, major: g.major };
    return { error: t('drawing.refKind', { name: ref.name }) };
  }
  return { error: t('drawing.refKind', { name: ref.name }) };
}

/** The smallest face area (mm²) a drawing offers for dimensioning (ADR 0262, drawing rule C4): a sliver below this is left out. */
export const MIN_DIMENSION_FACE_AREA = 0.01;

/**
 * A signature for a cylinder or a torus surface so that several faces cut from the one coaxial cylinder or fillet ring share one identity (ADR 0262,
 * drawing rules C1 and C2): a cylinder turned on the part and then cut by slots or flats into two, four or six pieces is still one cylindrical feature of
 * that diameter, not six radii.
 */
function coaxialCylinderKey(g: Extract<NonNullable<Topology['faces'][number]['geometry']>, { type: 'cylinder' }>): string {
  const len = Math.hypot(g.axis[0], g.axis[1], g.axis[2]) || 1;
  let ax: V3 = [g.axis[0] / len, g.axis[1] / len, g.axis[2] / len];
  for (const c of ax) {
    if (Math.abs(c) > 1e-4) {
      if (c < 0) ax = [-ax[0], -ax[1], -ax[2]];
      break;
    }
  }
  const t = dot(g.origin, ax);
  const foot: V3 = [g.origin[0] - t * ax[0], g.origin[1] - t * ax[1], g.origin[2] - t * ax[2]];
  const q = (v: number, s = 1e3) => Math.round(v * s);
  return `cyl|${g.convex ? 1 : 0}|${q(g.radius, 1e4)}|${ax.map((c) => q(c)).join(',')}|${foot.map((c) => q(c, 100)).join(',')}`;
}

function coaxialConeKey(g: Extract<NonNullable<Topology['faces'][number]['geometry']>, { type: 'cone' }>): string {
  const len = Math.hypot(g.axis[0], g.axis[1], g.axis[2]) || 1;
  let ax: V3 = [g.axis[0] / len, g.axis[1] / len, g.axis[2] / len];
  for (const c of ax) {
    if (Math.abs(c) > 1e-4) {
      if (c < 0) ax = [-ax[0], -ax[1], -ax[2]];
      break;
    }
  }
  const t = dot(g.apex, ax);
  const foot: V3 = [g.apex[0] - t * ax[0], g.apex[1] - t * ax[1], g.apex[2] - t * ax[2]];
  const q = (v: number, s = 1e3) => Math.round(v * s);
  return `cone|${g.convex ? 1 : 0}|${q(Math.abs(g.halfAngle), 1e4)}|${ax.map((c) => q(c)).join(',')}|${foot.map((c) => q(c, 100)).join(',')}`;
}

function coaxialTorusKey(g: Extract<NonNullable<Topology['faces'][number]['geometry']>, { type: 'torus' }>): string {
  const len = Math.hypot(g.axis[0], g.axis[1], g.axis[2]) || 1;
  let ax: V3 = [g.axis[0] / len, g.axis[1] / len, g.axis[2] / len];
  for (const c of ax) {
    if (Math.abs(c) > 1e-4) {
      if (c < 0) ax = [-ax[0], -ax[1], -ax[2]];
      break;
    }
  }
  const q = (v: number, s = 1e3) => Math.round(v * s);
  return `tor|${g.convex ? 1 : 0}|${q(g.minor, 1e4)}|${q(g.major, 1e3)}|${ax.map((c) => q(c)).join(',')}|${g.center.map((c) => q(c, 100)).join(',')}`;
}

/**
 * The elements of the part that a view looking from `axes` sees edge-on or as a circle, in the view's coordinates (x to its right, y up): the planes square to the
 * view's x or y, and the cylinders along its direction. `faceAllowed` leaves out faces (those of a workpiece that is only there for reference).
 */
export function viewFeatures(topology: Topology, names: ElementNames, axes: ViewAxes, faceAllowed: (face: number) => boolean = () => true, features?: HoleFeatures, cosmeticThreads?: readonly CosmeticThreadInfo[], textPrefixes?: ReadonlySet<string>): ViewFeature[] {
  axes = normalizedViewAxes(axes);
  const right = rightOf(axes);
  const up = sheetUp(axes);
  const out: ViewFeature[] = [];
  // the longest circular edge of each face tells whether a cylinder is whole or an arc; faces cut from the same coaxial cylinder are also grouped (rules C1, C2)
  const longest = new Map<number, number>();
  for (const e of topology.edges) if (e.geometry?.type === 'circle') for (const f of e.faces) longest.set(f, Math.max(longest.get(f) ?? 0, e.length));
  const cylSpans = new Map<number, [number, number]>();
  const cylGroups = new Map<string, { face: number; tMin: number; tMax: number }[]>();
  topology.faces.forEach((f, i) => {
    const g = f.geometry;
    if (!g || !faceAllowed(i) || !(f.area >= MIN_DIMENSION_FACE_AREA) || g.type !== 'cylinder') return;
    let tMin = Infinity;
    let tMax = -Infinity;
    for (const e of topology.edges) {
      if (!e.faces.includes(i)) continue;
      for (const vi of e.vertices) {
        const vp = topology.vertices[vi]?.point;
        if (!vp) continue;
        const t = dot([vp[0] - g.origin[0], vp[1] - g.origin[1], vp[2] - g.origin[2]], g.axis);
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
    }
    if (!(tMax > tMin)) {
      const t = dot([f.center[0] - g.origin[0], f.center[1] - g.origin[1], f.center[2] - g.origin[2]], g.axis);
      tMin = t;
      tMax = t;
    }
    cylSpans.set(i, [tMin, tMax]);
    const k = coaxialCylinderKey(g);
    cylGroups.set(k, [...(cylGroups.get(k) ?? []), { face: i, tMin, tMax }]);
  });
  // Coaxial cones (e.g. drafted bosses/ports or chamfered shafts split by slots/ribs) share one surface key and axial extent.
  const coneSpans = new Map<number, { tMin: number; tMax: number; rAvg: number; rMax: number; wrap: number }>();
  const coneGroups = new Map<string, { face: number; tMin: number; tMax: number; wrap: number }[]>();
  topology.faces.forEach((f, i) => {
    const g = f.geometry;
    if (!g || !faceAllowed(i) || !(f.area >= MIN_DIMENSION_FACE_AREA) || g.type !== 'cone') return;
    let tMin = Infinity;
    let tMax = -Infinity;
    for (const e of topology.edges) {
      if (!e.faces.includes(i)) continue;
      for (const vi of e.vertices) {
        const vp = topology.vertices[vi]?.point;
        if (!vp) continue;
        const t = dot([vp[0] - g.apex[0], vp[1] - g.apex[1], vp[2] - g.apex[2]], g.axis);
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
    }
    if (!(tMax > tMin)) {
      const t = dot([f.center[0] - g.apex[0], f.center[1] - g.apex[1], f.center[2] - g.apex[2]], g.axis);
      tMin = t;
      tMax = t;
    }
    const tanA = Math.abs(Math.tan(g.halfAngle));
    const cosA = Math.abs(Math.cos(g.halfAngle));
    const r0 = Math.abs(tMin) * tanA;
    const r1 = Math.abs(tMax) * tanA;
    const rMax = Math.max(r0, r1);
    const rAvg = (r0 + r1) / 2;
    const axial = tMax - tMin;
    const wrap = axial > 1e-6 && rAvg > 1e-6 ? (f.area * cosA) / (rAvg * axial) : 0;
    coneSpans.set(i, { tMin, tMax, rAvg, rMax, wrap });
    const k = coaxialConeKey(g);
    coneGroups.set(k, [...(coneGroups.get(k) ?? []), { face: i, tMin, tMax, wrap }]);
  });
  const splitConeSurface = new Map<number, string>();
  for (const [k, members] of coneGroups) {
    if (members.length < 2) continue;
    const clusters: { tMin: number; tMax: number; wrap: number; faces: number[] }[] = [];
    for (const m of [...members].sort((a, b) => a.tMin - b.tMin)) {
      const hit = clusters.find((c) => Math.min(c.tMax, m.tMax) > Math.max(c.tMin, m.tMin) + 1e-3);
      if (hit) {
        hit.tMin = Math.min(hit.tMin, m.tMin);
        hit.tMax = Math.max(hit.tMax, m.tMax);
        hit.wrap += m.wrap;
        hit.faces.push(m.face);
      } else clusters.push({ tMin: m.tMin, tMax: m.tMax, wrap: m.wrap, faces: [m.face] });
    }
    clusters.forEach((c, ci) => {
      if (c.faces.length >= 2 && c.wrap >= Math.PI - 1e-2) for (const fi of c.faces) splitConeSurface.set(fi, `${k}#${ci}`);
    });
  }
  // Faces on the same torus ring (same convexity, minor/major radii, axis, and center within 1e-2 mm) share one surface key (rule C1).
  const torusSurface = new Map<number, string>();
  const torusClusters: { convex: boolean; minor: number; major: number; ax: V3; center: V3; key: string }[] = [];
  topology.faces.forEach((f, i) => {
    const g = f.geometry;
    if (!g || !faceAllowed(i) || !(f.area >= MIN_DIMENSION_FACE_AREA) || g.type !== 'torus') return;
    const len = Math.hypot(g.axis[0], g.axis[1], g.axis[2]) || 1;
    let ax: V3 = [g.axis[0] / len, g.axis[1] / len, g.axis[2] / len];
    for (const c of ax) {
      if (Math.abs(c) > 1e-4) {
        if (c < 0) ax = [-ax[0], -ax[1], -ax[2]];
        break;
      }
    }
    let hit = torusClusters.find(
      (c) =>
        c.convex === g.convex &&
        Math.abs(c.minor - g.minor) <= 1e-4 &&
        Math.abs(c.major - g.major) <= 1e-3 &&
        Math.abs(c.ax[0] * ax[0] + c.ax[1] * ax[1] + c.ax[2] * ax[2]) >= 1 - 1e-4 &&
        Math.hypot(c.center[0] - g.center[0], c.center[1] - g.center[1], c.center[2] - g.center[2]) <= 1e-2,
    );
    if (!hit) {
      hit = { convex: g.convex, minor: g.minor, major: g.major, ax, center: [...g.center] as V3, key: `tor#${torusClusters.length}` };
      torusClusters.push(hit);
    }
    torusSurface.set(i, hit.key);
  });
  const splitCylinderSurface = new Map<number, string>();
  for (const [k, members] of cylGroups) {
    if (members.length < 2) continue;
    const clusters: { tMin: number; tMax: number; faces: number[] }[] = [];
    for (const m of [...members].sort((a, b) => a.tMin - b.tMin)) {
      const hit = clusters.find((c) => Math.min(c.tMax, m.tMax) > Math.max(c.tMin, m.tMin) + 1e-3);
      if (hit) {
        hit.tMin = Math.min(hit.tMin, m.tMin);
        hit.tMax = Math.max(hit.tMax, m.tMax);
        hit.faces.push(m.face);
      } else clusters.push({ tMin: m.tMin, tMax: m.tMax, faces: [m.face] });
    }
    clusters.forEach((c, ci) => {
      if (c.faces.length >= 2) for (const fi of c.faces) splitCylinderSurface.set(fi, `${k}#${ci}`);
    });
  }
  // Faces on the same torus ring (same convexity, minor/major radii, axis, and center within 1e-2 mm) share one surface key (rule C1).
  const emittedSplitConeSlant = new Set<string>();
  topology.faces.forEach((f, i) => {
    const g = f.geometry;
    if (!g || !faceAllowed(i) || !(f.area >= MIN_DIMENSION_FACE_AREA) || isSketchTextFace(names.faces[i]!, textPrefixes)) return;
    const ref = (): Ref => ({ kind: 'face', name: names.faces[i]!, fingerprint: faceFingerprint(topology, i) });
    if (g.type === 'plane' && Math.abs(dot(g.normal, axes.dir)) < 1e-6) {
      if (parallel(g.normal, right)) out.push({ type: 'plane', ref: ref(), axis: 'x', coord: dot(g.origin, right), area: f.area });
      else if (parallel(g.normal, up)) out.push({ type: 'plane', ref: ref(), axis: 'y', coord: dot(g.origin, up), area: f.area });
      else {
        // edge-on but slanted: the line it is seen as runs square to its normal as seen in the view
        const n: [number, number] = [dot(g.normal, right), dot(g.normal, up)];
        const l = Math.hypot(n[0], n[1]);
        const at: [number, number] = [dot(f.center, right), dot(f.center, up)];
        const dir: [number, number] = [-n[1] / l, n[0] / l];
        const ends = slantEnds(topology, names, i, at, dir, right, up, axes.dir);
        const edge = slantEdge(topology, names, i, axes.dir);
        out.push({ type: 'slant', ref: ref(), at, dir, area: f.area, ...(ends.length ? { ends } : {}), ...(edge ? { edge } : {}) });
      }
    } else if (g.type === 'cylinder' && parallel(g.axis, axes.dir)) {
      const centre: [number, number] = [dot(g.origin, right), dot(g.origin, up)];
      const to: V3 = [f.center[0] - g.origin[0], f.center[1] - g.origin[1], f.center[2] - g.origin[2]];
      const splitSurf = splitCylinderSurface.get(i);
      const singleFull = (longest.get(i) ?? 0) >= 2 * Math.PI * g.radius * (1 - 1e-3);
      const splitCylinder = splitSurf !== undefined;
      const cSpan = cylSpans.get(i);
      const cylWrap = cSpan && cSpan[1] - cSpan[0] > 1e-3 && g.radius > 1e-6 ? f.area / (g.radius * (cSpan[1] - cSpan[0])) : 0;
      const full = singleFull || splitCylinder || cylWrap >= 1.5 * Math.PI;
      const hole = singleFull ? holeInfo(topology, i) : null;
      const faceName = names.faces[i];
      const ct = threadOnFace(topology, names, i, cosmeticThreads);
      const arcAngle = (Math.atan2(dot(to, up), dot(to, right)) * 180) / Math.PI;
      out.push({
        type: 'circle',
        ref: ref(),
        centre,
        radius: g.radius,
        convex: g.convex,
        full,
        ...(splitSurf ? { surface: splitSurf } : {}),
        ...(hole ? { hole: withFeature(hole, faceName!, features) } : {}),
        ...(ct ? { thread: ct } : {}),
        // a whole circle has no middle of its arc: its leader goes up and to the right; a split cylinder's leader aims at this face's own arc
        outward: singleFull ? 45 : arcAngle,
      });
    } else if (g.type === 'cylinder' && Math.abs(dot(g.axis, axes.dir)) < 1e-6) {
      // a whole cylinder (including one with trimmed/oblique ends or split by slots into coaxial pieces) seen from the side: its axis from end to end (rule L1)
      const singleFull = (longest.get(i) ?? 0) >= 2 * Math.PI * g.radius * (1 - 1e-3);
      const splitCylinder = splitCylinderSurface.has(i);
      const cSpan = cylSpans.get(i);
      const cylWrap = cSpan && cSpan[1] - cSpan[0] > 1e-3 && g.radius > 1e-6 ? f.area / (g.radius * (cSpan[1] - cSpan[0])) : 0;
      if (singleFull || splitCylinder || cylWrap >= Math.PI - 1e-2) {
        const ends = cylinderEnds(topology, i);
        const at = (p: readonly [number, number, number]): [number, number] => [dot(p, right), dot(p, up)];
        let span: [[number, number], [number, number]] | null = ends.length === 2 ? [at(ends[0]!.center), at(ends[1]!.center)] : null;
        if (!span && cSpan && cSpan[1] - cSpan[0] > 1e-3) {
          const [t0, t1] = cSpan;
          const p0: V3 = [g.origin[0] + t0 * g.axis[0], g.origin[1] + t0 * g.axis[1], g.origin[2] + t0 * g.axis[2]];
          const p1: V3 = [g.origin[0] + t1 * g.axis[0], g.origin[1] + t1 * g.axis[1], g.origin[2] + t1 * g.axis[2]];
          span = [at(p0), at(p1)];
        }
        if (span) {
          const thread = threadOnFace(topology, names, i, cosmeticThreads);
          const hole = singleFull ? holeInfo(topology, i) : null;
          const splitSurf = splitCylinderSurface.get(i);
          out.push({ type: 'axis', ref: ref(), from: span[0], to: span[1], radius: g.radius,
            ...(splitSurf ? { surface: splitSurf } : {}),
            ...(thread ? { thread } : {}), ...(hole ? { hole: withFeature(hole, names.faces[i]!, features) } : {}) });
        }
      }
    } else if (g.type === 'cone' && Math.abs(dot(g.axis, axes.dir)) < 1e-6) {
      const ends = coneEnds(topology, i);
      if (ends.length === 2) {
        const dx = dot(g.axis, right), dy = dot(g.axis, up), len = Math.hypot(dx, dy);
        const axial = Math.abs(ends[1]!.t - ends[0]!.t), radial = Math.abs(ends[1]!.radius - ends[0]!.radius);
        if (axial > 1e-9 && radial > 1e-9) {
          const atAxis = (e: (typeof ends)[number]): [number, number] => [dot(e.center, right), dot(e.center, up)];
          out.push({ type: 'axis', ref: ref(), from: atAxis(ends[0]!), to: atAxis(ends[1]!), radius: (ends[0]!.radius + ends[1]!.radius) / 2, cone: true });
          for (const side of [1, -1] as const) {
            const at = (e: (typeof ends)[number]): [number, number] => [dot(e.center, right) - side * e.radius * dy / len, dot(e.center, up) + side * e.radius * dx / len];
            const from = at(ends[0]!), to = at(ends[1]!), l = Math.hypot(to[0] - from[0], to[1] - from[1]);
            const setback = taperedChamferSetback(topology, i);
            out.push({ type: 'slant', ref: ref(), at: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], dir: [(to[0] - from[0]) / l, (to[1] - from[1]) / l], area: f.area, cone: { side, from, to, axial, radial, ...(setback !== undefined ? { setback } : {}) } });
          }
        }
      } else {
        // Pointed cones (drill tips), drafted bosses/ports, or coaxial cones split by slots/ribs still need their centreline (ISO 128-24)
        const cs = coneSpans.get(i);
        const splitConeKey = splitConeSurface.get(i);
        if (cs && cs.tMax - cs.tMin > 1e-3 && (ends.length === 1 || splitConeKey !== undefined || cs.wrap >= Math.PI - 1e-2)) {
          const at = (p: readonly [number, number, number]): [number, number] => [dot(p, right), dot(p, up)];
          const p0: V3 = [g.apex[0] + cs.tMin * g.axis[0], g.apex[1] + cs.tMin * g.axis[1], g.apex[2] + cs.tMin * g.axis[2]];
          const p1: V3 = [g.apex[0] + cs.tMax * g.axis[0], g.apex[1] + cs.tMax * g.axis[1], g.apex[2] + cs.tMax * g.axis[2]];
          out.push({ type: 'axis', ref: ref(), from: at(p0), to: at(p1), radius: cs.rAvg, cone: true });
          // Structural tapers (> 5° half-angle: drill tips, split chamfers, tapers) also emit a slant for auto-dimensioning, once per split cone surface
          if (Math.abs(g.halfAngle) > (5 * Math.PI) / 180 && (!splitConeKey || !emittedSplitConeSlant.has(splitConeKey))) {
            const dx = dot(g.axis, right), dy = dot(g.axis, up), len = Math.hypot(dx, dy);
            const tanA = Math.abs(Math.tan(g.halfAngle));
            const r0 = Math.abs(cs.tMin) * tanA, r1 = Math.abs(cs.tMax) * tanA;
            const axial = cs.tMax - cs.tMin, radial = Math.abs(r1 - r0);
            if (len > 1e-9 && axial > 1e-6 && radial > 1e-6) {
              if (splitConeKey) emittedSplitConeSlant.add(splitConeKey);
              const c0 = at(p0), c1 = at(p1);
              for (const side of [1, -1] as const) {
                const from: [number, number] = [c0[0] - side * r0 * dy / len, c0[1] + side * r0 * dx / len];
                const to: [number, number] = [c1[0] - side * r1 * dy / len, c1[1] + side * r1 * dx / len];
                const l = Math.hypot(to[0] - from[0], to[1] - from[1]);
                if (l > 1e-6) {
                  out.push({ type: 'slant', ref: ref(), at: [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2], dir: [(to[0] - from[0]) / l, (to[1] - from[1]) / l], area: f.area, cone: { side, from, to, axial, radial } });
                }
              }
            }
          }
        }
      }
    } else if (g.type === 'cone' && parallel(g.axis, axes.dir)) {
      const cs = coneSpans.get(i);
      const ends = coneEnds(topology, i);
      if (cs && cs.rMax > 1e-3 && (ends.length >= 1 || splitConeSurface.has(i) || cs.wrap >= 1.5 * Math.PI)) {
        out.push({ type: 'centre', ref: ref(), centre: [dot(g.apex, right), dot(g.apex, up)], radius: cs.rMax });
      }
    } else if (g.type === 'sphere' && g.radius > 1e-3 && f.area >= Math.PI * g.radius * g.radius) {
      const centre: [number, number] = [dot(g.center, right), dot(g.center, up)];
      const fullSphere = f.area >= 3.5 * Math.PI * g.radius * g.radius;
      out.push({ type: 'circle', ref: ref(), centre, radius: g.radius, convex: g.convex, full: fullSphere, outward: 45, sphere: true });
      if (!fullSphere) out.push({ type: 'centre', ref: ref(), centre, radius: g.radius });
    } else if (g.type === 'torus' && Math.abs(dot(g.axis, axes.dir)) < 1e-6 && g.major > 1e-9) {
      // a fillet or a round seen in its true shape (E1a): its axis lies in the sheet, so the view cuts its tube and the cut is the arc. The same condition
      // `circleCentre` uses to accept one — the two have to agree or a feature would be offered and then refused.
      const centre: [number, number] = [dot(g.center, right), dot(g.center, up)];
      const ax: [number, number] = [dot(g.axis, right), dot(g.axis, up)];
      const l = Math.hypot(ax[0], ax[1]);
      if (l > 1e-9) {
        const across: [number, number] = [ax[1] / l, -ax[0] / l];
        // the tube is cut twice, once either side of the axis; a fillet at a hole mouth is a whole ring, so the view really does see two arcs. Both are of the
        // same face, so they are given the one reference rather than two that happen to agree.
        const face = ref();
        const surface = torusSurface.get(i) ?? coaxialTorusKey(g);
        for (const side of [1, -1] as const) {
          out.push({
            type: 'torus',
            ref: face,
            centre,
            at: [centre[0] + side * across[0] * g.major, centre[1] + side * across[1] * g.major],
            radius: g.minor,
            major: g.major,
            axis: [ax[0] / l, ax[1] / l],
            convex: g.convex,
            surface,
            // the leader leans away from the axis, which is the outside of the fillet — the way the kit's two `R… MAX` callouts ask for it
            outward: (Math.atan2(side * across[1], side * across[0]) * 180) / Math.PI,
          });
        }
      }
    }
  });
  return out;
}

/**
 * Unit axes of cylindrical holes with near-full wrap that are NOT aligned with any of the 3 principal world axes
 * (`X`, `Y`, `Z`), deduplicated by axis direction. Used by auto-drawing to decide whether an auxiliary view is needed to show oblique holes true-shape.
 */
export function obliqueHoleAxes(topology: Topology): [number, number, number][] {
  const out: [number, number, number][] = [];
  for (let i = 0; i < topology.faces.length; i++) {
    const f = topology.faces[i]!;
    const g = f.geometry;
    if (!g || g.type !== 'cylinder' || g.convex || !(f.area >= MIN_DIMENSION_FACE_AREA) || g.radius <= 1e-6) continue;
    const l = Math.hypot(g.axis[0], g.axis[1], g.axis[2]);
    if (l < 1e-9) continue;
    let ax: [number, number, number] = [g.axis[0] / l, g.axis[1] / l, g.axis[2] / l];
    // Skip principal-axis or slightly drafted cylinders (< 5° from X/Y/Z, already seen in orthogonal views)
    const cos5 = Math.cos((5 * Math.PI) / 180);
    if (Math.abs(ax[0]) >= cos5 || Math.abs(ax[1]) >= cos5 || Math.abs(ax[2]) >= cos5) continue;
    // Require nearly full cylindrical wrap (>= 325°) so partial relief arcs or drafted blend fillets do not spawn auxiliary views
    let tMin = Infinity, tMax = -Infinity;
    for (const e of topology.edges) {
      if (!e.faces.includes(i)) continue;
      for (const vi of e.vertices) {
        const vp = topology.vertices[vi]?.point;
        if (!vp) continue;
        const t = dot([vp[0] - g.origin[0], vp[1] - g.origin[1], vp[2] - g.origin[2]], ax);
        if (t < tMin) tMin = t;
        if (t > tMax) tMax = t;
      }
    }
    const span = tMax - tMin;
    if (!(span > 1e-3) || f.area / (g.radius * span) < 1.8 * Math.PI) continue;
    for (const c of ax) {
      if (Math.abs(c) > 1e-4) {
        if (c < 0) ax = [-ax[0], -ax[1], -ax[2]];
        break;
      }
    }
    if (!out.some((u) => Math.abs(dot(u, ax)) >= 1 - 1e-3)) out.push(ax);
  }
  return out;
}

/** A reference to an element by its place in the topology (what a picked or listed element is made into). */
export function refOf(topology: Topology, names: ElementNames, kind: 'face' | 'edge' | 'vertex', index: number): Ref {
  return kind === 'face'
    ? { kind, name: names.faces[index]!, fingerprint: faceFingerprint(topology, index) }
    : kind === 'edge'
      ? { kind, name: names.edges[index]!, fingerprint: edgeFingerprint(topology, index) }
      : { kind, name: names.vertices[index]!, fingerprint: vertexFingerprint(topology, index) };
}


/** Exact placed analytic features for an assembly, with references retained in each source part's coordinates. */
export function placedViewFeatures(kernel: Kernel, shape: ShapeId, topology: Topology, names: ElementNames, axes: ViewAxes, place: { rows: readonly number[]; in: string }, allowed: (face: number) => boolean = () => true, holes?: HoleFeatures): ViewFeature[] {
  const moved = kernel.transformed(shape, place.rows);
  try {
    const world = kernel.topology(moved);
    if (world.faces.length !== topology.faces.length) throw new Error('Placed view topology changed');
    const indices = new Map(names.faces.map((name, i) => [name, i]));
    return viewFeatures(world, names, axes, allowed, holes).map(f => {
      const i = indices.get(f.ref.name);
      if (i === undefined) throw new Error('Placed view face has no source reference');
      const ref = { ...refOf(topology, names, 'face', i), in: place.in };
      if (f.type === 'slant' && f.cone) {
        const local = topology.faces[i]!.geometry, worldGeometry = world.faces[i]!.geometry;
        if (local?.type === 'cone' && worldGeometry?.type === 'cone') {
          const R = place.rows, a = local.axis;
          const axis = [R[0]! * a[0] + R[1]! * a[1] + R[2]! * a[2], R[4]! * a[0] + R[5]! * a[1] + R[6]! * a[2], R[8]! * a[0] + R[9]! * a[1] + R[10]! * a[2]];
          return { ...f, ref, cone: { ...f.cone, side: dot(axis, worldGeometry.axis) < 0 ? (f.cone.side === 1 ? -1 : 1) : f.cone.side } };
        }
      }
      if (f.type === 'axis') {
        const ends = cylinderEnds(topology, i);
        const R = place.rows;
        const project = (p: readonly number[]): [number, number] => {
          const q = [R[0]! * p[0]! + R[1]! * p[1]! + R[2]! * p[2]! + R[3]!, R[4]! * p[0]! + R[5]! * p[1]! + R[6]! * p[2]! + R[7]!, R[8]! * p[0]! + R[9]! * p[1]! + R[10]! * p[2]! + R[11]!];
          return [dot(q, rightOf(axes)), dot(q, sheetUp(axes))];
        };
        if (ends.length === 2) return { ...f, ref, from: project(ends[0]!.center), to: project(ends[1]!.center) };
      }
      return { ...f, ref };
    });
  } finally { kernel.release(moved); }
}
