import { sameDrawingRef, rightOf, sheetUp, type DrawingRef, type ElementFacts, type DrawingPoint, type ViewAxes, type ViewFeature } from '@3db/model';
import { t } from '@3db/i18n';
import { projectedAt, projectionEntities, projectionPoint } from './projectionRefs';
import type { DimensionDraft } from './autoDimension';
import { arcAt, drawingEdgeIntersection, insideAt, leaderAt, offsetAt, type DimensionHandle } from './dimension';
import { itemsBounds } from './fit';
import { fromSheet, toSheet, type PlacedView, type ViewLines } from './layout';
import type { SceneItem } from './scene';
import { EDGE_TOLERANCE, type EdgePick, type VertexPick, type VisibleElements } from './viewEdges';

/**
 * Pointing at a drawing (the mouse, in sheet mm): which element of a view is under the pointer, which dimension, and what a dimension that the user makes from elements
 * they pointed at, and puts where they pointed, is. All of it pure: the views and the dimensions are drawn by the other files, this reads what they drew.
 */

export type P2 = [number, number];

/**
 * What a dimension can be attached to: everything the worker found except the sides of cylinders, and (D-I2) the straight edges and the vertices of the model the
 * view shows, by name.
 */
type PickFeature = { [K in ViewFeature['type']]: Omit<Extract<ViewFeature, { type: K }>, 'ref'> & { ref: DrawingRef } }[ViewFeature['type']];
export type Pickable = Exclude<PickFeature, { type: 'axis' | 'centre' }> | LinePick | EdgePick | VertexPick | OutlinePick | SnapPointPick;
export type SnapPointPick = VertexPick & { source: EdgePick | OutlinePick | Extract<PickFeature, { type: 'circle' }>; snap: 'midpoint' | 'quadrant' | 'endpoint' };
export const sourceOfPick = (p: Pickable): Pickable => p.type === 'vertex' && 'source' in p ? (p as SnapPointPick).source : p;

/**
 * A line of a view that is a plane seen edge-on (or a slanted face), with the straight edge of the model drawn on it where it was pointed at, when there is one: what
 * a line pointed at alone is measured by — its length, between the edge's two ends, as SolidWorks's Smart Dimension does.
 */
export type LinePick = Extract<PickFeature, { type: 'plane' | 'slant' }> & { along?: EdgePick };

/**
 * What kind of dimension the tool makes: `smart` works it out from what was pointed at (SolidWorks's Smart Dimension); the others are the kinds asked for by name,
 * as SolidWorks's Horizontal, Vertical, ... dimension tools. One that cannot be made from what was pointed at is refused with the reason, never turned into another.
 */
export type DimensionMode = 'smart' | 'horizontal' | 'vertical' | 'aligned' | 'radius' | 'diameter' | 'angle' | 'chamfer';
export const DIMENSION_MODES: readonly DimensionMode[] = ['smart', 'horizontal', 'vertical', 'aligned', 'radius', 'diameter', 'angle', 'chamfer'];

/** What an element pointed at is, as the right-click menu tells them apart (ADR 0177). */
export type PickKind = 'line' | 'vertex' | 'circle' | 'arc' | 'fillet' | 'outline';
export const pickKind = (f: Pickable): PickKind =>
  f.type === 'vertex' ? 'vertex' : f.type === 'circle' ? (f.full ? 'circle' : 'arc') : f.type === 'torus' ? 'fillet' : f.type === 'outline' ? 'outline' : 'line';

/**
 * The kinds of dimension that can be started from an element (ADR 0177), the one it makes alone first: what the right-click menu of the element offers. Each can be
 * made from it — alone (a line's length, a circle's diameter) or with a second element pointed at next; none is offered that `planDimension` would refuse for it
 * whatever the second one is.
 */
export function dimensionModesFor(f: Pickable): DimensionMode[] {
  if (f.ref.kind === 'projection' && f.type === 'edge') return ['smart', 'horizontal', 'vertical', 'aligned', 'angle'];
  if (f.type === 'slant' && f.cone) return ['chamfer'];
  switch (pickKind(f)) {
    case 'line':
      return ['smart', 'horizontal', 'vertical', 'aligned', 'angle', 'chamfer'];
    case 'vertex':
      return ['smart', 'horizontal', 'vertical', 'aligned'];
    case 'circle':
      return ['diameter', 'radius', 'smart', 'horizontal', 'vertical', 'aligned'];
    case 'arc':
      return ['radius', 'diameter', 'smart', 'horizontal', 'vertical', 'aligned'];
    case 'fillet':
      return ['radius'];
    case 'outline':
      return ['diameter', 'smart', 'horizontal', 'vertical'];
  }
}

/**
 * One of the two outlines of a whole cylinder seen from the side (D-I2, ADR 0138): the line drawn `radius` off its axis, left (1) or right (-1) of it. It is the
 * cylinder's face, measured from that side; the axis's point and direction are kept so that the facts can be made without asking the model.
 */
export type OutlinePick = { type: 'outline'; ref: DrawingRef; from: P2; to: P2; side: 1 | -1; axisAt: P2; axisDir: P2; radius: number };

/** The two outlines of the whole cylinders of a view seen from the side. */
export function outlinesOf(features: readonly PickFeature[]): OutlinePick[] {
  const out: OutlinePick[] = [];
  for (const f of features) {
    if (f.type !== 'axis') continue;
    const d: P2 = [f.to[0] - f.from[0], f.to[1] - f.from[1]];
    const l = hyp(d[0], d[1]);
    if (l < 1e-9) continue;
    const u: P2 = [d[0] / l, d[1] / l];
    const n: P2 = [-u[1], u[0]];
    for (const side of [1, -1] as const) {
      const off: P2 = [n[0] * side * f.radius, n[1] * side * f.radius];
      out.push({ type: 'outline', ref: f.ref, from: [f.from[0] + off[0], f.from[1] + off[1]], to: [f.to[0] + off[0], f.to[1] + off[1]], side, axisAt: [(f.from[0] + f.to[0]) / 2, (f.from[1] + f.to[1]) / 2], axisDir: u, radius: f.radius });
    }
  }
  return out;
}

const hyp = Math.hypot;

/** A point of the sheet in a view's own coordinates (full size): the other way round from `toSheet`. */
export const toView = (placed: PlacedView, p: P2): P2 => fromSheet(placed, p[0], p[1]);

/** The distance from `p` to the segment from `a` to `b`. */
export function segmentDistance(p: P2, a: P2, b: P2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const k = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return hyp(p[0] - (a[0] + k * dx), p[1] - (a[1] + k * dy));
}

/** How big what a feature is drawn as is, for telling two apart that are the same distance from the pointer: the area of the circle an arc or a fillet is part of. */
const areaOf = (f: Pickable) => (f.type === 'circle' || f.type === 'torus' ? Math.PI * f.radius * f.radius : f.type === 'edge' || f.type === 'vertex' || f.type === 'outline' ? 0 : f.area);

/** Distance from pointer `p` (view coordinates) to the drawn geometry of `f`. */
function pickDistance(f: Pickable, p: P2): number {
  if (f.type === 'vertex') return hyp(p[0] - f.at[0], p[1] - f.at[1]);
  if (f.type === 'edge') return segmentDistance(p, f.a, f.b);
  if (f.type === 'outline') return segmentDistance(p, f.from, f.to);
  if (f.type === 'plane') return Math.abs(p[f.axis === 'x' ? 0 : 1] - f.coord);
  if (f.type === 'slant') return Math.abs((p[0] - f.at[0]) * f.dir[1] - (p[1] - f.at[1]) * f.dir[0]);
  const at = f.type === 'circle' ? f.centre : f.at;
  return Math.abs(hyp(p[0] - at[0], p[1] - at[1]) - f.radius);
}

/** Dimension tools also acquire the exact centre of a visible circle/arc. Keep its persistent circular reference: never invent a vertex at the centre. */
export function dimensionReferenceAt(lines: ViewLines | null | undefined, features: readonly PickFeature[], p: P2, tol: number, seen?: VisibleElements, pointSnaps = true, extendEdges = false): Pickable | null {
  const hit = featureAt(lines, features, p, tol, seen);
  if (!lines) return hit;
  const crossing = pointSnaps ? crossingAt(seen?.edges ?? [], p, tol, extendEdges) : null;
  if (hit?.type === 'vertex') return extendEdges && crossing?.ref.crossing?.extended && hyp(p[0] - crossing.at[0], p[1] - crossing.at[1]) < hyp(p[0] - hit.at[0], p[1] - hit.at[1]) ? crossing : hit;
  const onDrawing = (q: P2) => lines.visible.some(poly => {
    for (let i = 0; i + 3 < poly.length; i += 2) if (segmentDistance(q, [poly[i]!, poly[i + 1]!], [poly[i + 2]!, poly[i + 3]!]) <= EDGE_TOLERANCE) return true;
    return false;
  });
  let best: { f: Pickable; d: number } | null = null;
  const offer = (f: Pickable, q: P2) => {
    const d = hyp(p[0] - q[0], p[1] - q[1]);
    if (d <= tol && (!best || d < best.d - 1e-9 || (Math.abs(d - best.d) <= 1e-9 && areaOf(f) > areaOf(best.f)))) best = { f, d };
  };
  const point = (source: SnapPointPick['source'], at: P2, selector: DrawingPoint, snap: SnapPointPick['snap']) => {
    if (source.ref.kind === 'projection') return;
    if (onDrawing(at)) offer({ type: 'vertex', ref: { ...source.ref, point: selector }, at, depth: source.type === 'edge' ? source.depth : 0, source, snap }, at);
  };
  if (pointSnaps) {
    if (crossing) offer(crossing, crossing.at);
    for (const e of seen?.edges ?? []) point(e, [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2], 'midpoint', 'midpoint');
    for (const o of outlinesOf(features)) {
      const side = o.side === 1 ? 'Positive' : 'Negative';
      point(o, o.from, `outlineStart${side}`, 'endpoint');
      point(o, o.to, `outlineEnd${side}`, 'endpoint');
      point(o, [(o.from[0] + o.to[0]) / 2, (o.from[1] + o.to[1]) / 2], `outlineMid${side}`, 'midpoint');
    }
  }
  for (const f of [...features, ...(seen?.circles ?? [])]) {
    if (f.type !== 'circle') continue;
    if (pointSnaps) for (let q = 0; q < 4; q++) {
      const at: P2 = [f.centre[0] + (q === 0 ? f.radius : q === 2 ? -f.radius : 0), f.centre[1] + (q === 1 ? f.radius : q === 3 ? -f.radius : 0)];
      point(f, at, `quadrant${q}` as DrawingPoint, 'quadrant');
    }
    if (hyp(p[0] - f.centre[0], p[1] - f.centre[1]) > tol) continue;
    const visible = lines.visible.some(poly => {
      for (let i = 0; i + 3 < poly.length; i += 2) {
        const radial = (x: number, y: number) => Math.abs(hyp(x - f.centre[0], y - f.centre[1]) - f.radius) <= EDGE_TOLERANCE;
        if (radial(poly[i]!, poly[i + 1]!) && radial(poly[i + 2]!, poly[i + 3]!) && radial((poly[i]! + poly[i + 2]!) / 2, (poly[i + 1]! + poly[i + 3]!) / 2)) return true;
      }
      return false;
    });
    if (visible) offer(f, f.centre);
  }
  const snap = best as { f: Pickable; d: number } | null;
  if (snap?.f.type === 'circle' && hit && pickDistance(hit, p) < snap.d - 1e-9) return hit;
  return snap?.f ?? hit;
}

function crossingAt(edges: readonly EdgePick[], p: P2, tolerance: number, extendEdges: boolean): VertexPick | null {
  const near = edges.filter(e => {
    if (e.ref.kind !== 'edge') return false;
    if (!extendEdges) return segmentDistance(p, e.a, e.b) <= tolerance;
    const x = e.b[0] - e.a[0], y = e.b[1] - e.a[1];
    return Math.abs((p[0] - e.a[0]) * y - (p[1] - e.a[1]) * x) <= tolerance * hyp(x, y);
  });
  let best: { pick: VertexPick; gap: number; reach: number } | null = null;
  for (const [i, a] of near.entries()) {
    if (a.ref.kind !== 'edge') continue;
    for (let j = i + 1; j < near.length; j++) {
      const b = near[j]!;
      if (b.ref.kind !== 'edge' || a.ref.name === b.ref.name || a.ref.in !== b.ref.in) continue;
      const real = drawingEdgeIntersection(a.a, a.b, b.a, b.b, false);
      const at = real ?? (extendEdges ? drawingEdgeIntersection(a.a, a.b, b.a, b.b, true) : null);
      if (!at) continue;
      const gap = hyp(p[0] - at[0], p[1] - at[1]);
      if (gap > tolerance) continue;
      const reach = segmentDistance(at, a.a, a.b) + segmentDistance(at, b.a, b.b);
      if (best && (gap > best.gap + 1e-9 || (Math.abs(gap - best.gap) <= 1e-9 && reach >= best.reach))) continue;
      const edge = { kind: 'edge' as const, name: b.ref.name, ...(b.ref.fingerprint ? { fingerprint: b.ref.fingerprint } : {}) };
      best = { pick: { type: 'vertex', at, depth: Math.max(a.depth, b.depth), ref: { ...a.ref, point: 'intersection', crossing: { edge, extended: real === null } } }, gap, reach };
    }
  }
  return best?.pick ?? null;
}

/** Keep exact native references and explicit point snaps; a nearby unrelated analytic feature must not steal a generated contour. */
export function withProjectedReference(native: Pickable | null, lines: ViewLines | null | undefined, p: P2, tol: number, snaps = true): Pickable | null {
  const projected = projectedAt(lines, p, tol, snaps);
  if (!native) return projected;
  if (!projected || native.type === 'vertex') return native;
  if (native.type === 'circle' && hyp(p[0] - native.centre[0], p[1] - native.centre[1]) <= tol) return native;
  return pickDistance(native, p) - pickDistance(projected, p) > EDGE_TOLERANCE ? projected : native;
}

/** Diameter/radius modes target round rims/outlines directly without vertices, seam edges, adjacent planes or concentric centre snaps stealing the pick. */
export function roundReferenceAt(
  lines: ViewLines | null | undefined,
  features: readonly PickFeature[],
  p: P2,
  tol: number,
  seen?: VisibleElements,
  mode: 'diameter' | 'radius' = 'diameter',
): Pickable | null {
  const roundFeatures = features.filter((f) => f.type === 'circle' || (mode === 'diameter' ? f.type === 'axis' : f.type === 'torus'));
  const roundSeen = seen ? { edges: [], vertices: [], circles: seen.circles } : undefined;
  const round = featureAt(lines, roundFeatures, p, tol, roundSeen);
  if (round) return round;
  const projected = projectedAt(lines, p, tol, false);
  if (projected?.type === 'circle') return projected;
  return featureAt(lines, features, p, tol, seen ? { ...seen, vertices: [] } : undefined);
}

/** Chamfer mode targets a line, even when a short chamfer lies inside both endpoint hit areas. */
export function chamferReferenceAt(lines: ViewLines | null | undefined, features: readonly PickFeature[], p: P2, tol: number, seen?: VisibleElements): Pickable | null {
  return featureAt(lines, features, p, tol, seen ? { ...seen, vertices: [] } : undefined);
}

/**
 * The element of a view under the pointer, or null: a straight line of the view that is where a plane seen edge-on is (a vertical one for a plane across x, a horizontal one
 * for y, a slanted one for a slanted face) or a circle or an arc of the view that is where a cylinder seen along its axis is, or where a fillet's tube is cut through. Only
 * what is drawn counts: a plane at an x that has no line there is not picked by pointing at the empty place. `p` and `tol` are in the view's coordinates.
 */
export function featureAt(lines: ViewLines | null | undefined, features: readonly PickFeature[], p: P2, tol: number, seen?: VisibleElements): Pickable | null {
  if (!lines) return null;
  // a vertex near the pointer is what is meant there, before the lines that meet at it (SolidWorks picks the end point)
  if (seen) {
    let v: { f: VertexPick; d: number } | null = null;
    for (const x of seen.vertices) {
      const d = hyp(p[0] - x.at[0], p[1] - x.at[1]);
      if (d <= tol && (!v || d < v.d - 1e-9 || (Math.abs(d - v.d) <= 1e-9 && x.depth > v.f.depth))) v = { f: x, d };
    }
    if (v) return v.f;
  }
  const pickable: Pickable[] = [...features.filter((f): f is Exclude<PickFeature, { type: 'axis' | 'centre' }> => f.type !== 'axis' && f.type !== 'centre'), ...(seen?.circles ?? [])];
  let best: { f: Pickable; d: number } | null = null;
  const offer = (f: Pickable, d: number) => {
    if (d > tol) return;
    if (!best || d < best.d - 1e-9 || (Math.abs(d - best.d) <= 1e-9 && areaOf(f) > areaOf(best.f))) best = { f, d };
  };
  let nearest = Infinity; // the nearest line of the view of any kind: a circle has to be drawn where it is pointed at
  for (const poly of lines.visible) {
    for (let i = 0; i + 3 < poly.length; i += 2) {
      const a: P2 = [poly[i]!, poly[i + 1]!];
      const b: P2 = [poly[i + 2]!, poly[i + 3]!];
      const d = segmentDistance(p, a, b);
      nearest = Math.min(nearest, d);
      if (d > tol) continue;
      const l = hyp(b[0] - a[0], b[1] - a[1]);
      if (l < 1e-9) continue;
      const u: P2 = [(b[0] - a[0]) / l, (b[1] - a[1]) / l];
      for (const f of pickable) {
        if (f.type === 'plane') {
          if (f.axis === 'x' && Math.abs(u[0]) < 1e-6 && Math.abs(f.coord - a[0]) < 1e-3) offer(f, d);
          if (f.axis === 'y' && Math.abs(u[1]) < 1e-6 && Math.abs(f.coord - a[1]) < 1e-3) offer(f, d);
        } else if (f.type === 'slant') {
          const across = Math.abs(u[0] * f.dir[1] - u[1] * f.dir[0]);
          const off = Math.abs((f.at[0] - a[0]) * u[1] - (f.at[1] - a[1]) * u[0]);
          if (across < 1e-3 && off < 1e-2 && (!f.cone || segmentDistance(p, f.cone.from, f.cone.to) <= tol)) offer(f, d);
        }
      }
    }
  }
  // a straight edge of the model: a plane seen edge-on along the same line is there too and wins (its area), so an edge is what is picked where no plane is
  for (const e of seen?.edges ?? []) offer(e, segmentDistance(p, e.a, e.b));
  // the outline of a cylinder seen from the side: where a line of the view is drawn there
  if (nearest <= tol) for (const o of outlinesOf(features)) offer(o, segmentDistance(p, o.from, o.to));
  if (nearest <= tol) {
    // a circle is drawn about its own middle; a fillet's arc about `at`, which is `major` off the torus's centre, and of the tube's radius and not the torus's
    for (const f of pickable) {
      if (f.type === 'circle') offer(f, Math.abs(hyp(p[0] - f.centre[0], p[1] - f.centre[1]) - f.radius));
      else if (f.type === 'torus') offer(f, Math.abs(hyp(p[0] - f.at[0], p[1] - f.at[1]) - f.radius));
    }
  }
  const found = (best as { f: Pickable } | null)?.f ?? null;
  // a line that is a plane or a slanted face: the model's straight edge drawn on it where the pointer is, which is what the line alone is measured by
  if (found && (found.type === 'plane' || found.type === 'slant')) {
    let along: { e: EdgePick; d: number } | null = null;
    for (const e of seen?.edges ?? []) {
      const d = segmentDistance(p, e.a, e.b);
      if (d <= tol && onLine(e, found) && (!along || d < along.d)) along = { e, d };
    }
    if (along) return { ...found, along: along.e };
  }
  return found;
}

/** Whether a straight edge of the view lies on the line a plane seen edge-on (or a slanted face) is drawn as. */
function onLine(e: EdgePick, f: Extract<PickFeature, { type: 'plane' | 'slant' }>): boolean {
  // an edge seen end-on is a point on the line, with no length to measure
  if (hyp(e.b[0] - e.a[0], e.b[1] - e.a[1]) < 1e-6) return false;
  if (f.type === 'plane') {
    const k = f.axis === 'x' ? 0 : 1;
    return Math.abs(e.a[k] - f.coord) < 1e-3 && Math.abs(e.b[k] - f.coord) < 1e-3;
  }
  const off = (q: P2) => Math.abs((q[0] - f.at[0]) * f.dir[1] - (q[1] - f.at[1]) * f.dir[0]);
  return off(e.a) < 1e-2 && off(e.b) < 1e-2;
}

/** What the model would say of an element, made from what a view knows of it: enough for a dimension to be drawn before the worker has been asked (the part's frame is the view's: x right, y up, the rest along the view). */
export function factsOf(f: Pickable, axes: ViewAxes): ElementFacts {
  const r = rightOf(axes);
  const u = sheetUp(axes);
  const at = (x: number, y: number): [number, number, number] => [r[0] * x + u[0] * y, r[1] * x + u[1] * y, r[2] * x + u[2] * y];
  if (f.type === 'vertex') return { kind: 'vertex', type: 'point', point: at(f.at[0], f.at[1]) };
  if (f.type === 'outline') {
    const d = at(f.axisDir[0], f.axisDir[1]);
    return { kind: 'face', type: 'cylinder', point: at(f.axisAt[0], f.axisAt[1]), dir: d, radius: f.radius };
  }
  if (f.type === 'edge') {
    const l = hyp(f.b[0] - f.a[0], f.b[1] - f.a[1]);
    return { kind: 'edge', type: 'line', point: at((f.a[0] + f.b[0]) / 2, (f.a[1] + f.b[1]) / 2), dir: at((f.b[0] - f.a[0]) / l, (f.b[1] - f.a[1]) / l), ends: [at(...f.a), at(...f.b)] };
  }
  if (f.type === 'plane') return f.axis === 'x' ? { kind: 'face', type: 'plane', point: at(f.coord, 0), dir: at(1, 0) } : { kind: 'face', type: 'plane', point: at(0, f.coord), dir: at(0, 1) };
  if (f.type === 'slant' && f.cone) return { kind: 'face', type: 'conePreview', point: at(f.at[0], f.at[1]) };
  if (f.type === 'slant') return { kind: 'face', type: 'plane', point: at(f.at[0], f.at[1]), dir: at(-f.dir[1], f.dir[0]) };
  // a fillet: the point is the torus's own centre and the direction its axis, both in the part's frame; `major` is what lets the dimension find the arc (its own axis
  // lies in the sheet, which is the case this is offered in)
  if (f.type === 'torus') return { kind: 'face', type: 'torus', point: at(f.centre[0], f.centre[1]), dir: at(f.axis[0], f.axis[1]), radius: f.radius, major: f.major };
  return { kind: 'face', type: 'cylinder', point: at(f.centre[0], f.centre[1]), dir: [axes.dir[0], axes.dir[1], axes.dir[2]], radius: f.radius };
}

// ---------------------------------------------------------------- dimensions

/** The distance from `p` to a dimension (the nearest of the lines and texts it is drawn with), and whether it is the text that is nearest. Null for none within `tol`. */
export function dimensionAt(items: readonly SceneItem[], p: P2, tol: number): { id: string; text: boolean } | null {
  let best: { id: string; text: boolean; d: number } | null = null;
  const offer = (id: string, text: boolean, d: number) => {
    if (d > tol) return;
    // a text under the pointer wins over a line of the same dimension (that is how it is told apart: the text slides, the line moves away)
    if (!best || d < best.d - 1e-9 || (text && !best.text && d <= best.d + 1e-9)) best = { id, text, d };
  };
  for (const it of items) {
    if (!it.group) continue;
    if (it.kind === 'polyline') {
      for (let i = 0; i + 3 < it.points.length; i += 2) offer(it.group, false, segmentDistance(p, [it.points[i]!, it.points[i + 1]!], [it.points[i + 2]!, it.points[i + 3]!]));
      if (it.closed && it.points.length >= 4) offer(it.group, false, segmentDistance(p, [it.points[it.points.length - 2]!, it.points[it.points.length - 1]!], [it.points[0]!, it.points[1]!]));
    } else {
      // Test rotated text in its own coordinates. Its axis-aligned fit box is
      // deliberately generous and can cover distant adjacent annotations.
      const a = (it.angle ?? 0) * Math.PI / 180;
      const dx = p[0] - it.at[0], dy = p[1] - it.at[1];
      const local: P2 = [it.at[0] + dx * Math.cos(a) + dy * Math.sin(a), it.at[1] - dx * Math.sin(a) + dy * Math.cos(a)];
      const b = itemsBounds([{ ...it, angle: 0 }]);
      if (!b) continue;
      const inside = local[0] >= b.x0 - 0.5 && local[0] <= b.x1 + 0.5 && local[1] >= b.y0 - 0.5 && local[1] <= b.y1 + 0.5;
      if (inside) offer(it.group, true, 0);
    }
  }
  const found = best as { id: string; text: boolean } | null;
  return found && { id: found.id, text: found.text };
}

/** What the pointer does to a dimension that is dragged: the changes to make, from where the pointer is (sheet mm). */
export function dragDimension(handle: DimensionHandle, onText: boolean, p: P2): { offset?: number; slide?: number; angle?: number; leader?: number; arc?: number; insideAt?: number } {
  if (handle.kind === 'linear') {
    if (onText) return { slide: Math.round((handle.u[0] * (p[0] - handle.mid[0]) + handle.u[1] * (p[1] - handle.mid[1])) * 100) / 100 };
    // over the view, the line is drawn on it (ADR 0227); off it, outside the view as it was
    const on = insideAt(handle, p);
    if (on !== null) return { insideAt: on };
    return { offset: Math.round(offsetAt(handle, p) * 100) / 100 };
  }
  if (handle.kind === 'ordinate') return { offset: Math.round(offsetAt(handle, p) * 100) / 100 };
  if (handle.kind === 'round') {
    const g = leaderAt(handle, p);
    return { angle: Math.round(g.angle * 10) / 10, leader: Math.round(g.leader * 100) / 100 };
  }
  if (onText) {
    let turn = Math.atan2(p[1] - handle.centre[1], p[0] - handle.centre[0]) - handle.mid;
    while (turn > Math.PI) turn -= 2 * Math.PI;
    while (turn <= -Math.PI) turn += 2 * Math.PI;
    return { slide: Math.round(turn * handle.radius * 100) / 100 };
  }
  return { arc: Math.round(arcAt(handle, p) * 100) / 100 };
}

/** Align an axis-parallel dimension line with the nearest compatible line, in sheet millimetres. */
export function snapDimensionLine(
  handle: DimensionHandle,
  patch: ReturnType<typeof dragDimension>,
  candidates: Iterable<DimensionHandle>,
  tolerance: number,
): ReturnType<typeof dragDimension> {
  if (handle.kind !== 'linear' || handle.orientation === 'aligned') return patch;
  const onView = patch.insideAt !== undefined;
  if (!onView && patch.offset === undefined) return patch;
  const axis = handle.orientation === 'horizontal' ? 1 : 0;
  const { box, placed } = handle;
  const [lo, hi] = axis === 1 ? [box.bottom, box.top] : [box.left, box.right];
  const edge = (patch.offset ?? 0) < 0 ? lo : hi;
  const proposed = onView ? placed.at[axis] + (patch.insideAt! - placed.centre[axis]) * placed.scale : edge + patch.offset!;
  let best: number | undefined;
  let distance = tolerance;
  for (const candidate of candidates) {
    if (candidate.kind !== 'linear' || candidate.orientation !== handle.orientation) continue;
    const coord = candidate.mid[axis];
    // Keep a line already on the view on it, and keep an outside line on its current side.
    const compatible = onView ? coord >= lo && coord <= hi : edge === lo ? coord < lo : coord > hi;
    const gap = Math.abs(coord - proposed);
    if (!compatible || gap > distance || (gap === distance && best !== undefined && coord >= best)) continue;
    best = coord;
    distance = gap;
  }
  if (best === undefined) return patch;
  if (!onView) return { ...patch, offset: best - edge };
  return { ...patch, insideAt: placed.centre[axis] + (best - placed.at[axis]) / placed.scale };
}

/**
 * The dimension that is made from the elements the user pointed at (one or two, in the order they were pointed at) and the place they pointed at to put it (sheet mm): its
 * kind from the elements (a circle alone is a diameter, an arc a radius; two planes or a plane and a circle are a distance; two lines that are not parallel are an angle),
 * and where it goes from the pointer: which way a distance runs and how far its line is from the view, the direction of a leader, the radius of an arc. The elements are
 * given as facts as well, so that it can be drawn at once. `need` says what is missing; `error` why this cannot be.
 */
export type Plan = { draft: DimensionDraft; refs: Pickable[]; facts: ElementFacts[] } | { need: 'second' } | { error: string };

export function planDimension(picks: readonly Pickable[], p: P2, placed: PlacedView, axes: ViewAxes, mode: DimensionMode = 'smart'): Plan {
  if (picks.length === 1 && sourceOfPick(picks[0]!) !== picks[0]) return planDimension([sourceOfPick(picks[0]!)], p, placed, axes, mode);
  if (!DIMENSION_MODES.includes(mode)) return { error: t('drawing.dimBadMode', { mode: String(mode) }) };
  if (!p.every(Number.isFinite)) return { error: t('drawing.badPosition') };
  if (mode === 'chamfer') return planChamfer(picks, p, placed, axes);
  if (mode === 'radius' || mode === 'diameter') return planRound(picks, p, placed, axes, mode);
  if (mode === 'angle') {
    if (picks.length < 2) return { need: 'second' };
    const plan = planSmart(picks, p, placed, axes);
    return 'draft' in plan && plan.draft.kind !== 'angle' ? { error: t('drawing.dimNeedsAngle') } : plan;
  }
  const force = mode === 'smart' ? undefined : mode;
  // a circle or an arc alone is a diameter or a radius: asked for as a distance along a way, it is said what it is measured by instead
  if (force && picks.length === 1 && (picks[0]!.type === 'circle' || picks[0]!.type === 'torus')) return { error: t('drawing.dimModeRound') };
  const plan = planSmart(picks, p, placed, axes, force);
  if (!force || !('draft' in plan)) return plan;
  if (plan.draft.kind !== 'linear') return { error: t('drawing.dimModeDirection', { mode: t(`drawingUi.dimMode.${force}`) }) };
  // the way asked for is the way it runs; an aligned one between two parallel lines square to x or y is the same distance as the one across them, and is that one
  const across = force === 'aligned' && plan.refs.some((f) => f.type === 'plane');
  if (plan.draft.orientation !== force && !across) return { error: t('drawing.dimModeDirection', { mode: t(`drawingUi.dimMode.${force}`) }) };
  return plan;
}

/** A chamfer dimension asked for by name: of a chamfer edge or slanted line seen in the view. */
function planChamfer(picks: readonly Pickable[], p: P2, placed: PlacedView, axes: ViewAxes): Plan {
  if (picks.length === 0) return { need: 'second' };
  if (picks.length > 1) return { error: t('drawing.dimModeChamferSingle') };
  const f = picks[0]!;
  if (f.ref.kind === 'projection') return { error: t('drawing.dimNeedsChamfer') };
  let a: P2 | undefined;
  let b: P2 | undefined;
  const along = 'along' in f ? (f as LinePick).along : undefined;
  if (f.type === 'edge' && f.inPlane) {
    a = f.a;
    b = f.b;
  } else if (f.type === 'slant') {
    if (f.cone) { a = f.cone.from; b = f.cone.to; }
    else if (along) {
      a = along.a;
      b = along.b;
    }
  } else if (f.type === 'plane' && along) {
    a = along.a;
    b = along.b;
  }
  if (!a || !b || (along && !along.inPlane)) return { error: t('drawing.dimNeedsChamfer') };
  const dx = Math.abs(b[0] - a[0]);
  const dy = Math.abs(b[1] - a[1]);
  const cone = f.type === 'slant' ? f.cone : undefined;
  const profile = cone ? f : f.type === 'edge' ? f : along!;
  if (!Number.isFinite(dx + dy) || (!cone && (dx <= 1e-9 || dy <= 1e-9))) return { error: t('drawing.dimNeedsChamfer') };
  const equalLegs = Math.abs(dx - dy) <= 1e-7;
  const c = cone ? (cone.setback ?? cone.axial) : Math.max(dx, dy);
  const chamferAngle = Math.atan2(cone ? cone.radial : Math.min(dx, dy), cone ? cone.axial : c) * 180 / Math.PI;
  const midPoint: P2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const sheetMid = toSheet(placed, midPoint[0], midPoint[1]);
  const g = leaderAt({ kind: 'round', centre: sheetMid, radius: 0 }, p);
  const angle = Math.round(g.angle * 10) / 10;
  const leader = Math.round(g.leader * 100) / 100;
  const size = c;
  return {
    draft: {
      kind: 'chamfer',
      ref: profile.ref,
      angle,
      size,
      chamferAngle,
      chamferFormat: (cone ? Math.abs(cone.axial - cone.radial) <= 1e-7 : equalLegs) ? 'c' : 'distanceAngle',
      ...(cone ? { coneSide: cone.side } : { straightEdge: true }),
      leader,
    },
    refs: [profile],
    facts: [factsOf(profile, axes)],
  };
}

/** A diameter or a radius asked for by name: of a circle or an arc seen in its true shape; a fillet has only its radius; a cylinder seen from the side its diameter. */
function planRound(picks: readonly Pickable[], p: P2, placed: PlacedView, axes: ViewAxes, kind: 'radius' | 'diameter'): Plan {
  if (picks.length === 0) return { need: 'second' };
  if (picks.length > 1) return { error: t('drawing.dimModeNotRound') };
  const f = picks[0]!;
  if (f.type === 'outline') return kind === 'diameter' ? planSmart(picks, p, placed, axes) : { error: t('drawing.dimModeNotRound') };
  if (f.type === 'torus') return kind === 'radius' ? planSmart(picks, p, placed, axes) : { error: t('drawing.dimFilletRadius') };
  if (f.type !== 'circle') return { error: t('drawing.dimModeNotRound') };
  const plan = planSmart(picks, p, placed, axes);
  if (!('draft' in plan) || plan.draft.kind === kind) return plan;
  return { ...plan, draft: { ...(plan.draft as Extract<DimensionDraft, { kind: 'radius' | 'diameter' }>), kind } };
}

function planSmart(picks: readonly Pickable[], p: P2, placed: PlacedView, axes: ViewAxes, force?: Orientation): Plan {
  if (!picks.some((f) => f.type === 'outline')) return planPlain(picks, p, placed, axes, force);
  // an outline (D-I2): the cylinder's face, measured from its side
  const box = { left: placed.at[0] - placed.w / 2, right: placed.at[0] + placed.w / 2, bottom: placed.at[1] - placed.h / 2, top: placed.at[1] + placed.h / 2 };
  const sheetOf = (x: number, y: number): P2 => toSheet(placed, x, y);
  const facts = picks.map((f) => factsOf(f, axes));
  if (picks.length === 1) {
    // one outline: the cylinder's diameter seen from the side, between its two outlines, with the Ø it is written with (ISO 129-1)
    const o = picks[0] as OutlinePick;
    const other: OutlinePick = { ...o, side: o.side === 1 ? -1 : 1, from: [o.from[0] - 2 * o.side * o.radius * -o.axisDir[1], o.from[1] - 2 * o.side * o.radius * o.axisDir[0]], to: [o.to[0] - 2 * o.side * o.radius * -o.axisDir[1], o.to[1] - 2 * o.side * o.radius * o.axisDir[0]] };
    const orientation = Math.abs(o.axisDir[1]) < 1e-6 ? 'vertical' : Math.abs(o.axisDir[0]) < 1e-6 ? 'horizontal' : 'aligned';
    const ends: Pickable[] = [{ type: 'vertex', ref: o.ref, at: mid(o.from, o.to), depth: 0 }, { type: 'vertex', ref: o.ref, at: mid(other.from, other.to), depth: 0 }];
    const plan = linearDraft(ends[0]!, ends[1]!, orientation, p, placed, box, sheetOf);
    if ('error' in plan) return plan;
    return { draft: { ...(plan.draft as Extract<DimensionDraft, { kind: 'linear' }>), aSide: o.side, bSide: other.side, prefix: 'Ø' }, refs: [o, other], facts: [facts[0]!, facts[0]!] };
  }
  const [a, b] = picks as [Pickable, Pickable];
  if (a.type === 'outline' && b.type === 'outline' && sameDrawingRef(a.ref, b.ref) && a.side === b.side) return { error: t('drawing.dimZero') };
  // measured with something else, an outline is the line it is drawn as: square to x or y like a plane seen edge-on, else a slanted line
  const asLine = (f: Pickable): Pickable => {
    if (f.type !== 'outline') return f;
    if (Math.abs(f.axisDir[0]) < 1e-6) return { type: 'plane', ref: f.ref, axis: 'x', coord: f.from[0], area: 0 };
    if (Math.abs(f.axisDir[1]) < 1e-6) return { type: 'plane', ref: f.ref, axis: 'y', coord: f.from[1], area: 0 };
    return { type: 'slant', ref: f.ref, at: mid(f.from, f.to), dir: f.axisDir, area: 0 };
  };
  const plan = planPlain([asLine(a), asLine(b)], p, placed, axes, force);
  if (!('draft' in plan)) return plan;
  if (plan.draft.kind !== 'linear') return { error: t('drawing.dimNoOutline') };
  return {
    draft: { ...plan.draft, ...(a.type === 'outline' ? { aSide: a.side } : {}), ...(b.type === 'outline' ? { bSide: b.side } : {}) },
    refs: [a, b],
    facts,
  };
}

const mid = (a: P2, b: P2): P2 => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

type Orientation = 'horizontal' | 'vertical' | 'aligned';

function planPlain(picks: readonly Pickable[], p: P2, placed: PlacedView, axes: ViewAxes, force?: Orientation): Plan {
  const facts = picks.map((f) => factsOf(f, axes));
  const box = { left: placed.at[0] - placed.w / 2, right: placed.at[0] + placed.w / 2, bottom: placed.at[1] - placed.h / 2, top: placed.at[1] + placed.h / 2 };
  const sheetOf = (x: number, y: number): P2 => toSheet(placed, x, y);
  if (picks.length === 0) return { need: 'second' };
  // a line pointed at alone is the model's edge drawn on it there: its length
  const alone = picks.length === 1 ? picks[0]! : null;
  const edge: EdgePick | undefined = alone?.type === 'edge' ? alone : alone && (alone.type === 'plane' || alone.type === 'slant') ? (alone as LinePick).along : undefined;
  if (edge) {
    // a straight edge alone: its length, between its two ends (SolidWorks): along x or y when it lies so on the sheet, else along itself — or the way asked for
    const e = edge;
    if (!e.ends[0] || !e.ends[1]) return { need: 'second' };
    const ends: Pickable[] = [{ type: 'vertex', ref: e.ends[0], at: e.a, depth: e.depth }, { type: 'vertex', ref: e.ends[1], at: e.b, depth: e.depth }];
    const dx = Math.abs(e.b[0] - e.a[0]);
    const dy = Math.abs(e.b[1] - e.a[1]);
    const orientation = force ?? (dy < 1e-6 ? 'horizontal' : dx < 1e-6 ? 'vertical' : 'aligned');
    const plan = linearDraft(ends[0]!, ends[1]!, orientation, p, placed, box, sheetOf);
    return 'error' in plan ? plan : { draft: plan.draft, refs: ends, facts: ends.map((f) => factsOf(f, axes)) };
  }
  if (picks.length === 1) {
    const f = picks[0]!;
    // a fillet is measured from its arc and always as a radius: the R of a torus is the tube's, and there is no diameter to write for it
    if (f.type === 'torus') {
      const c = sheetOf(f.at[0], f.at[1]);
      const g = leaderAt({ kind: 'round', centre: c, radius: f.radius * placed.scale }, p);
      return { draft: { kind: 'radius', ref: f.ref, angle: Math.round(g.angle * 10) / 10, leader: Math.round(g.leader * 100) / 100 }, refs: [f], facts };
    }
    if (f.type !== 'circle') return { need: 'second' };
    const c = sheetOf(f.centre[0], f.centre[1]);
    const g = leaderAt({ kind: 'round', centre: c, radius: f.radius * placed.scale }, p);
    const angle = Math.round(g.angle * 10) / 10;
    const leader = Math.round(g.leader * 100) / 100;
    return { draft: f.full ? { kind: 'diameter', ref: f.ref, angle, leader } : { kind: 'radius', ref: f.ref, angle, leader }, refs: [f], facts };
  }
  // a straight edge measured with something else is the line it lies on: square to x or y, it is as a plane seen edge-on there; otherwise a slanted line
  const asLine = (f: Pickable): Pickable => {
    if (f.type !== 'edge') return f;
    const dx = f.b[0] - f.a[0];
    const dy = f.b[1] - f.a[1];
    if (Math.abs(dx) < 1e-6) return { type: 'plane', ref: f.ref, axis: 'x', coord: f.a[0], area: 0 };
    if (Math.abs(dy) < 1e-6) return { type: 'plane', ref: f.ref, axis: 'y', coord: f.a[1], area: 0 };
    const l = hyp(dx, dy);
    return { type: 'slant', ref: f.ref, at: [(f.a[0] + f.b[0]) / 2, (f.a[1] + f.b[1]) / 2], dir: [dx / l, dy / l], area: 0 };
  };
  const original = picks as [Pickable, Pickable];
  // an angle is measured truly only between edges that lie in the sheet's plane; one that does not is seen foreshortened, and its angle would be a false number
  if (original.some((f) => f.type === 'edge' && !f.inPlane) && original.every((f) => f.type === 'edge' || f.type === 'plane' || f.type === 'slant')) {
    const la = asLine(original[0]);
    const lb = asLine(original[1]);
    if (!(la.type === 'plane' && lb.type === 'plane' && la.axis === lb.axis)) return { error: t('drawing.dimNotEdgeOn') };
  }
  const [a, b] = original.map(asLine) as [Pickable, Pickable];
  // a fillet is only ever measured on its own. An arc has no place to measure a distance from or an angle to — its own `at` is a drawing position, not a feature of
  // the model — and inventing one would put a number on the sheet that nothing in the part stands behind
  if (a.type === 'torus' || b.type === 'torus') return { error: t('drawing.dimTorusAlone') };
  const isLine = (f: Pickable) => f.type === 'plane' || f.type === 'slant';
  const planesOnly = a.type === 'plane' && b.type === 'plane';
  const sameAxis = planesOnly && a.axis === b.axis;
  // an angle: two lines that are not parallel (a slanted one, or a plane across x and one across y)
  if (isLine(a) && isLine(b) && !sameAxis) {
    const line = (f: Pickable): { at: P2; dir: P2 } => (f.type === 'plane' ? (f.axis === 'x' ? { at: [f.coord, 0], dir: [0, 1] } : { at: [0, f.coord], dir: [1, 0] }) : f.type === 'slant' ? { at: f.at, dir: f.dir } : { at: [0, 0], dir: [1, 0] });
    const la = line(a);
    const lb = line(b);
    const den = la.dir[0] * lb.dir[1] - la.dir[1] * lb.dir[0];
    if (Math.abs(den) < 1e-9) {
      // parallel slanted lines (D-I2): the distance between them, square to both
      const plan = linearDraft(a, b, 'aligned', p, placed, box, sheetOf);
      return 'error' in plan ? plan : { draft: plan.draft, refs: original, facts: original.map((f) => factsOf(f, axes)) };
    }
    const w: P2 = [lb.at[0] - la.at[0], lb.at[1] - la.at[1]];
    const s = (w[0] * lb.dir[1] - w[1] * lb.dir[0]) / den;
    const meet = sheetOf(la.at[0] + la.dir[0] * s, la.at[1] + la.dir[1] * s);
    return { draft: { kind: 'angle', a: a.ref, b: b.ref, arc: Math.round(Math.max(3, hyp(p[0] - meet[0], p[1] - meet[1])) * 100) / 100 }, refs: [a, b], facts };
  }
  if (isLine(a) && isLine(b) && sameAxis) {
    // two planes square to the same axis: the distance across
  } else if (a.type === 'slant' || b.type === 'slant') {
    // a point (a vertex, a circle's middle) and a slanted line: the distance from the point to the line, square to it (D-I2)
    const other = a.type === 'slant' ? b : a;
    if (other.type !== 'vertex' && other.type !== 'circle') return { error: t('drawing.dimSlantCircle') };
    const plan = linearDraft(a, b, 'aligned', p, placed, box, sheetOf);
    return 'error' in plan ? plan : { draft: plan.draft, refs: original, facts: original.map((f) => factsOf(f, axes)) };
  }
  // two points (a vertex and a vertex, or a vertex and a circle's middle): along x, along y, or the true distance between them, by where the pointer is
  if (a.type === 'vertex' || b.type === 'vertex') {
    const planeA = a.type === 'plane' ? a.axis : null;
    const planeB = b.type === 'plane' ? b.axis : null;
    let orientation: 'horizontal' | 'vertical' | 'aligned';
    if (planeA ?? planeB) orientation = (planeA ?? planeB) === 'x' ? 'horizontal' : 'vertical';
    else if (force) orientation = force;
    else {
      const above = p[1] > box.top || p[1] < box.bottom;
      const beside = p[0] > box.right || p[0] < box.left;
      orientation = above && !beside ? 'horizontal' : beside && !above ? 'vertical' : 'aligned';
    }
    const plan = linearDraft(a, b, orientation, p, placed, box, sheetOf);
    return 'error' in plan ? plan : { draft: plan.draft, refs: original, facts: original.map((f) => factsOf(f, axes)) };
  }
  // a distance: along x between things across x, along y between things across y; between two circles, the way the pointer is out of the view
  let orientation: 'horizontal' | 'vertical';
  const planeAxis = (f: Pickable) => (f.type === 'plane' ? f.axis : null);
  const axisA = planeAxis(a);
  const axisB = planeAxis(b);
  if (axisA && axisB && axisA !== axisB) return { error: t('drawing.dimNotAcross') };
  if (axisA ?? axisB) orientation = (axisA ?? axisB) === 'x' ? 'horizontal' : 'vertical';
  else if (force === 'aligned') {
    // two circles' middles, the true distance between them
    const plan = linearDraft(a, b, 'aligned', p, placed, box, sheetOf);
    return 'error' in plan ? plan : { draft: plan.draft, refs: original, facts };
  } else if (force) orientation = force;
  else {
    const above = p[1] > box.top || p[1] < box.bottom;
    const beside = p[0] > box.right || p[0] < box.left;
    orientation = above && !beside ? 'horizontal' : beside && !above ? 'vertical' : Math.abs(coordOf(a, 0) - coordOf(b, 0)) >= Math.abs(coordOf(a, 1) - coordOf(b, 1)) ? 'horizontal' : 'vertical';
  }
  const k = orientation === 'horizontal' ? 0 : 1;
  if (Math.abs(coordOf(a, k) - coordOf(b, k)) < 1e-6) return { error: t('drawing.dimZero') };
  const pa = orientation === 'horizontal' ? sheetOf(coordOf(a, 0), 0) : sheetOf(0, coordOf(a, 1));
  const pb = orientation === 'horizontal' ? sheetOf(coordOf(b, 0), 0) : sheetOf(0, coordOf(b, 1));
  const handle: Extract<DimensionHandle, { kind: 'linear' }> = { kind: 'linear', orientation, mid: [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2], u: orientation === 'horizontal' ? [1, 0] : [0, 1], box, a: pa, b: pb, placed };
  const offset = Math.round(offsetAt(handle, p) * 100) / 100;
  return { draft: { kind: 'linear', a: a.ref, b: b.ref, orientation, offset }, refs: [a, b], facts };
}

/** The point an element stands for in a distance measured to it: a vertex itself, a circle's middle, a plane's coordinate on its axis (the other one 0). */
const pointOf = (f: Pickable): P2 =>
  f.type === 'vertex' ? f.at : f.type === 'circle' ? f.centre : f.type === 'plane' ? (f.axis === 'x' ? [f.coord, 0] : [0, f.coord]) : f.type === 'slant' ? f.at : f.type === 'torus' ? f.at : f.type === 'outline' ? mid(f.from, f.to) : [(f.a[0] + f.b[0]) / 2, (f.a[1] + f.b[1]) / 2];

/** A linear dimension between two elements along x, y or (two points) the line between them, its line where the pointer is. */
function linearDraft(a: Pickable, b: Pickable, orientation: 'horizontal' | 'vertical' | 'aligned', p: P2, placed: PlacedView, box: { left: number; right: number; bottom: number; top: number }, sheetOf: (x: number, y: number) => P2): { draft: DimensionDraft } | { error: string } {
  let A = pointOf(a);
  let B = pointOf(b);
  if (orientation === 'aligned' && (a.type === 'plane' || b.type === 'plane')) return { error: t('drawing.dimNotAcross') };
  if (orientation === 'aligned') {
    // to a slanted line the distance runs square to it: from the point (or from the first line) to the foot of the perpendicular on the line
    const foot = (q: P2, s: Extract<Pickable, { type: 'slant' }>): P2 => {
      const t = (q[0] - s.at[0]) * s.dir[0] + (q[1] - s.at[1]) * s.dir[1];
      return [s.at[0] + s.dir[0] * t, s.at[1] + s.dir[1] * t];
    };
    if (b.type === 'slant') B = foot(A, b);
    else if (a.type === 'slant') A = foot(B, a);
  }
  const k = orientation === 'horizontal' ? 0 : 1;
  if (orientation === 'aligned' ? hyp(B[0] - A[0], B[1] - A[1]) < 1e-6 : Math.abs(A[k] - B[k]) < 1e-6) return { error: t('drawing.dimZero') };
  const pa = orientation === 'horizontal' ? sheetOf(A[0], a.type === 'plane' ? 0 : A[1]) : orientation === 'vertical' ? sheetOf(a.type === 'plane' ? 0 : A[0], A[1]) : sheetOf(A[0], A[1]);
  const pb = orientation === 'horizontal' ? sheetOf(B[0], b.type === 'plane' ? 0 : B[1]) : orientation === 'vertical' ? sheetOf(b.type === 'plane' ? 0 : B[0], B[1]) : sheetOf(B[0], B[1]);
  const d: P2 = [pb[0] - pa[0], pb[1] - pa[1]];
  const l = hyp(d[0], d[1]) || 1;
  const u: P2 = orientation === 'horizontal' ? [1, 0] : orientation === 'vertical' ? [0, 1] : [d[0] / l, d[1] / l];
  const handle: Extract<DimensionHandle, { kind: 'linear' }> = { kind: 'linear', orientation, mid: [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2], u, box, a: pa, b: pb, placed };
  return { draft: { kind: 'linear', a: a.ref, b: b.ref, orientation, offset: Math.round(offsetAt(handle, p) * 100) / 100 } };
}

/** Where an element is along x (k = 0) or y (k = 1) of its view: a plane at its coordinate, a circle at its middle, a slanted face at its middle. */
const coordOf = (f: Pickable, k: 0 | 1): number => (f.type === 'plane' ? (f.axis === (k === 0 ? 'x' : 'y') ? f.coord : 0) : f.type === 'circle' ? f.centre[k] : f.type === 'edge' ? (f.a[k] + f.b[k]) / 2 : f.type === 'outline' ? (f.from[k] + f.to[k]) / 2 : f.at[k]);

// ---------------------------------------------------------------- choosing several at once (D-I1a, ADR 0130)

/** A rectangle of the sheet (mm), its corners in any order. */
export interface SheetRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/**
 * The box dragged from `from` to `to` on the sheet, and how it chooses, as SolidWorks does: dragged to the right it is a window (what lies wholly inside is
 * chosen), dragged to the left a crossing (what it touches is chosen too). A point that is not a finite number is refused: a box made of it would choose
 * nothing or everything, and neither is what the pointer did.
 */
export function selectionBox(from: P2, to: P2): { rect: SheetRect; crossing: boolean } {
  if (![...from, ...to].every(Number.isFinite)) throw new Error(t('drawing.badPosition'));
  return { rect: { x0: Math.min(from[0], to[0]), y0: Math.min(from[1], to[1]), x1: Math.max(from[0], to[0]), y1: Math.max(from[1], to[1]) }, crossing: to[0] < from[0] };
}

const inside = (r: SheetRect, x: number, y: number) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;

/** Whether the segment from a to b has a point in the rectangle (Liang–Barsky clipping). */
export function segmentTouches(r: SheetRect, a: P2, b: P2): boolean {
  if (inside(r, a[0], a[1]) || inside(r, b[0], b[1])) return true;
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  let t0 = 0;
  let t1 = 1;
  for (const [p, q] of [[-dx, a[0] - r.x0], [dx, r.x1 - a[0]], [-dy, a[1] - r.y0], [dy, r.y1 - a[1]]] as const) {
    if (p === 0) {
      if (q < 0) return false;
      continue;
    }
    const k = q / p;
    if (p < 0) t0 = Math.max(t0, k);
    else t1 = Math.min(t1, k);
    if (t0 > t1) return false;
  }
  return true;
}

/** Whether what a set of scene items draws lies wholly in the rectangle (`crossing` false) or touches it (`crossing` true). Texts count by their boxes. */
export function itemsInBox(items: readonly SceneItem[], r: SheetRect, crossing: boolean): boolean {
  if (items.length === 0) return false;
  for (const it of items) {
    if (it.kind === 'polyline') {
      const n = it.points.length / 2;
      const pt = (i: number): P2 => [it.points[2 * (i % n)]!, it.points[2 * (i % n) + 1]!];
      if (crossing) {
        if (n === 1 && inside(r, ...pt(0))) return true;
        for (let i = 0; i + 1 < n + (it.closed ? 1 : 0); i++) if (segmentTouches(r, pt(i), pt(i + 1))) return true;
      } else for (let i = 0; i < n; i++) if (!inside(r, ...pt(i))) return false;
    } else {
      const b = itemsBounds([it]);
      if (!b) continue;
      if (crossing) {
        if (b.x0 <= r.x1 && b.x1 >= r.x0 && b.y0 <= r.y1 && b.y1 >= r.y0) return true;
      } else if (!(inside(r, b.x0, b.y0) && inside(r, b.x1, b.y1))) return false;
    }
  }
  return !crossing;
}

/** The ids of the dimensions (scene items grouped by `group`) a box chooses, in the order they are first drawn. */
export function dimensionsInBox(items: readonly SceneItem[], r: SheetRect, crossing: boolean): string[] {
  const groups = new Map<string, SceneItem[]>();
  for (const it of items) if (it.group) groups.set(it.group, [...(groups.get(it.group) ?? []), it]);
  return [...groups].filter(([, g]) => itemsInBox(g, r, crossing)).map(([id]) => id);
}

/** Whether a box of the sheet (a table's, a symbol's) is chosen by the rectangle: wholly inside it, or (crossing) overlapping it. */
export function rectInBox(b: { x: number; y: number; w: number; h: number }, r: SheetRect, crossing: boolean): boolean {
  return crossing ? b.x <= r.x1 && b.x + b.w >= r.x0 && b.y <= r.y1 && b.y + b.h >= r.y0 : inside(r, b.x, b.y) && inside(r, b.x + b.w, b.y + b.h);
}

/**
 * Where a cutting line drawn at `coord` (along the view's x for a vertical line, its y for a horizontal one, in view coordinates at full size) snaps to (D-V), as
 * SolidWorks infers it: the middle of a circle, an edge-on plane, or the middle of the view's box, whichever is nearest within `tol`; else `coord` itself.
 */
export function snapCut(features: readonly PickFeature[], box: { min: [number, number]; max: [number, number] } | null, coord: number, vertical: boolean, tol: number): { coord: number; snapped: boolean } {
  if (!Number.isFinite(coord)) throw new Error(t('drawing.badPosition'));
  const k = vertical ? 0 : 1;
  const candidates: number[] = [];
  for (const f of features) {
    if (f.type === 'circle' || f.type === 'centre') candidates.push(f.centre[k]);
    else if (f.type === 'axis' && (vertical ? Math.abs(f.to[0] - f.from[0]) < 1e-4 : Math.abs(f.to[1] - f.from[1]) < 1e-4)) candidates.push((f.from[k] + f.to[k]) / 2);
    else if (f.type === 'plane' && f.axis === (vertical ? 'x' : 'y')) candidates.push(f.coord);
  }
  if (box) candidates.push((box.min[k] + box.max[k]) / 2);
  let best: number | null = null;
  for (const c of candidates) if (Math.abs(c - coord) <= tol && (best === null || Math.abs(c - coord) < Math.abs(best - coord))) best = c;
  return best === null ? { coord, snapped: false } : { coord: best, snapped: true };
}

export type SnapKind = 'vertex' | 'midpoint' | 'centre' | 'quadrant' | 'axis' | 'edge';

export interface DrawingSnap {
  kind: SnapKind;
  /** The snapped point in the view's own coordinates (full size). */
  at: P2;
  /** Optional persistent model attachment for annotations (datum, note, fcf, centreMark). */
  attach?: { ref: DrawingRef; u: number };
  /** Circle radius when snapped to a circle/centre. */
  radius?: number;
  /** Circle contour in view coordinates when snapped to a circle or its centre/quadrant/rim. */
  circle?: { centre: P2; radius: number };
  /** Straight segment [a, b] in view coordinates when snapped to a straight edge, outline, axis, or projected straight contour. */
  edge?: [P2, P2];
  /** Curved contour polyline in view coordinates when snapped to a freeform/curved contour line. */
  contour?: readonly number[];
  /** Orthogonal alignment direction when snapped to horizontal/vertical alignment with `orthoFrom`. */
  ortho?: 'horizontal' | 'vertical';
}

export interface SnapOptions {
  /** Project directly onto the closest visible outline, for symbols placed on a surface. */
  contourOnly?: boolean;
  /** Whether pointing near a circle's rim also snaps to its centre (true for centreLine and centreMark). */
  circleRimToCentre?: boolean;
  /** Only snap to circles (for centreMark). */
  circleOnly?: boolean;
  /** Optional origin point in view coordinates for horizontal/vertical orthogonal alignment. */
  orthoFrom?: P2;
  /** Capture radius for nearest contour line attraction (defaults to `2.5 * tol`). */
  contourTol?: number;
}

/** Closest point on segment `[a, b]` to `p`, with parametric position `u in [0, 1]` and distance `d`. */
function projectOnSegment(p: P2, a: P2, b: P2): { q: P2; u: number; d: number } {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const u = l2 <= 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  const q: P2 = [a[0] + u * dx, a[1] + u * dy];
  return { q, u, d: hyp(p[0] - q[0], p[1] - q[1]) };
}

/**
 * Universal magnetic snap for drawing tools (centreLine, centreMark, note, datum, fcf, surfaceFinish, detail, section, auxiliary):
 * acquires key geometric points (`centre`, `vertex`, `midpoint`, `quadrant`, `axis` endpoints/midpoints) within `tol`,
 * or locks onto the single nearest visible contour line (`edge` / `contour` / `circle` / `axis`) within `contourTol`,
 * plus optional horizontal/vertical orthogonal alignment with `orthoFrom`.
 */
export function snapAt(
  lines: ViewLines | null | undefined,
  features: readonly ViewFeature[],
  seen: VisibleElements | undefined,
  p: P2,
  tol: number,
  options: SnapOptions = {},
): DrawingSnap | null {
  if (!p.every(Number.isFinite) || !Number.isFinite(tol) || tol <= 0) return null;
  const hasVisible = !!lines && lines.visible.length > 0;
  const onDrawing = (q: P2) => {
    if (!hasVisible) return true;
    return lines!.visible.some((poly) => {
      for (let i = 0; i + 3 < poly.length; i += 2) {
        if (segmentDistance(q, [poly[i]!, poly[i + 1]!], [poly[i + 2]!, poly[i + 3]!]) <= EDGE_TOLERANCE) return true;
      }
      return false;
    });
  };
  const isModelRef = (ref: DrawingRef) => (ref.kind as string) !== 'projection';
  const allCircles = [...features, ...(seen?.circles ?? [])].filter((f): f is Extract<ViewFeature, { type: 'circle' }> => f.type === 'circle');
  if (options.circleOnly) {
    let bestC: { snap: DrawingSnap; d: number } | null = null;
    for (const f of allCircles) {
      const toC = hyp(p[0] - f.centre[0], p[1] - f.centre[1]);
      const d = Math.min(toC, Math.abs(toC - f.radius));
      if (d <= tol && (!bestC || d < bestC.d)) {
        bestC = {
          d,
          snap: {
            kind: 'centre',
            at: [f.centre[0], f.centre[1]],
            radius: f.radius,
            circle: { centre: [f.centre[0], f.centre[1]], radius: f.radius },
            ...(isModelRef(f.ref) ? { attach: { ref: f.ref, u: 0 } } : {}),
          },
        };
      }
    }
    return bestC ? bestC.snap : null;
  }

  if (!options.contourOnly) {
    // Find the nearest contour segment to associate with a point snap if the point itself doesn't carry one
    const nearestEdgeNear = (q: P2, maxD: number): [P2, P2] | undefined => {
      let best: { seg: [P2, P2]; d: number } | null = null;
      for (const e of seen?.edges ?? []) {
        const d = segmentDistance(q, e.a, e.b);
        if (d <= maxD && (!best || d < best.d)) best = { seg: [e.a, e.b], d };
      }
      if (hasVisible) {
        for (const poly of lines!.visible) {
          for (let i = 0; i + 3 < poly.length; i += 2) {
            const a: P2 = [poly[i]!, poly[i + 1]!];
            const b: P2 = [poly[i + 2]!, poly[i + 3]!];
            const d = segmentDistance(q, a, b);
            if (d <= maxD && (!best || d < best.d)) best = { seg: [a, b], d };
          }
        }
      }
      return best?.seg;
    };

    // Tier 1: Discrete key points (centre, vertex, midpoint, axis endpoint/midpoint, quadrant) within `tol`
    let bestPoint: { snap: DrawingSnap; d: number; prio: number } | null = null;
    const offerPoint = (snap: DrawingSnap, d: number, prio: number) => {
      if (d > tol) return;
      if (!bestPoint || d < bestPoint.d - 1e-6 || (Math.abs(d - bestPoint.d) <= 1e-6 && prio < bestPoint.prio)) {
        bestPoint = { snap, d, prio };
      }
    };

    for (const f of features) {
      if (f.type === 'circle' || f.type === 'centre') {
        const d = hyp(p[0] - f.centre[0], p[1] - f.centre[1]);
        offerPoint(
          {
            kind: 'centre',
            at: [f.centre[0], f.centre[1]],
            radius: f.radius,
            circle: { centre: [f.centre[0], f.centre[1]], radius: f.radius },
            ...(f.type === 'circle' && isModelRef(f.ref) ? { attach: { ref: f.ref, u: 0 } } : {}),
          },
          d,
          0,
        );
      } else if (f.type === 'axis') {
        const seg: [P2, P2] = [[f.from[0], f.from[1]], [f.to[0], f.to[1]]];
        offerPoint({ kind: 'axis', at: [f.from[0], f.from[1]], edge: nearestEdgeNear(f.from, EDGE_TOLERANCE * 2) ?? seg }, hyp(p[0] - f.from[0], p[1] - f.from[1]), 2);
        offerPoint({ kind: 'axis', at: [f.to[0], f.to[1]], edge: nearestEdgeNear(f.to, EDGE_TOLERANCE * 2) ?? seg }, hyp(p[0] - f.to[0], p[1] - f.to[1]), 2);
        const mid: P2 = [(f.from[0] + f.to[0]) / 2, (f.from[1] + f.to[1]) / 2];
        offerPoint({ kind: 'axis', at: mid, edge: seg }, hyp(p[0] - mid[0], p[1] - mid[1]), 3);
      }
    }
    for (const c of seen?.circles ?? []) {
      const d = hyp(p[0] - c.centre[0], p[1] - c.centre[1]);
      offerPoint(
        {
          kind: 'centre',
          at: [c.centre[0], c.centre[1]],
          radius: c.radius,
          circle: { centre: [c.centre[0], c.centre[1]], radius: c.radius },
          ...(isModelRef(c.ref) ? { attach: { ref: c.ref, u: 0 } } : {}),
        },
        d,
        0,
      );
    }
    for (const v of seen?.vertices ?? []) {
      const d = hyp(p[0] - v.at[0], p[1] - v.at[1]);
      if (d <= tol) {
        offerPoint(
          {
            kind: 'vertex',
            at: [v.at[0], v.at[1]],
            edge: nearestEdgeNear(v.at, EDGE_TOLERANCE * 2),
            ...(isModelRef(v.ref) ? { attach: { ref: v.ref, u: 0 } } : {}),
          },
          d,
          1,
        );
      }
    }
    for (const e of seen?.edges ?? []) {
      const mid: P2 = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2];
      offerPoint(
        {
          kind: 'midpoint',
          at: mid,
          edge: [e.a, e.b],
          ...(isModelRef(e.ref) ? { attach: { ref: e.ref, u: 0.5 } } : {}),
        },
        hyp(p[0] - mid[0], p[1] - mid[1]),
        1,
      );
    }
    for (const o of outlinesOf(features as PickFeature[])) {
      const seg: [P2, P2] = [o.from, o.to];
      if (onDrawing(o.from)) offerPoint({ kind: 'vertex', at: o.from, edge: seg }, hyp(p[0] - o.from[0], p[1] - o.from[1]), 2);
      if (onDrawing(o.to)) offerPoint({ kind: 'vertex', at: o.to, edge: seg }, hyp(p[0] - o.to[0], p[1] - o.to[1]), 2);
      const mid: P2 = [(o.from[0] + o.to[0]) / 2, (o.from[1] + o.to[1]) / 2];
      if (onDrawing(mid)) offerPoint({ kind: 'midpoint', at: mid, edge: seg }, hyp(p[0] - mid[0], p[1] - mid[1]), 2);
    }
    for (const f of allCircles) {
      for (let q = 0; q < 4; q++) {
        const at: P2 = [f.centre[0] + (q === 0 ? f.radius : q === 2 ? -f.radius : 0), f.centre[1] + (q === 1 ? f.radius : q === 3 ? -f.radius : 0)];
        if (onDrawing(at)) {
          offerPoint(
            {
              kind: 'quadrant',
              at,
              radius: f.radius,
              circle: { centre: [f.centre[0], f.centre[1]], radius: f.radius },
              ...(isModelRef(f.ref) ? { attach: { ref: f.ref, u: 0 } } : {}),
            },
            hyp(p[0] - at[0], p[1] - at[1]),
            2,
          );
        }
      }
    }
    if (hasVisible) {
      for (const entity of projectionEntities({ visible: lines!.visible, hidden: [], box: lines!.box })) {
        const p0 = projectionPoint(entity, 0);
        const p1 = projectionPoint(entity, 1);
        const seg: [P2, P2] | undefined = entity.straight ? [p0, p1] : undefined;
        offerPoint({ kind: 'vertex', at: p0, ...(seg ? { edge: seg } : { contour: entity.points }) }, hyp(p[0] - p0[0], p[1] - p0[1]), 3);
        offerPoint({ kind: 'vertex', at: p1, ...(seg ? { edge: seg } : { contour: entity.points }) }, hyp(p[0] - p1[0], p[1] - p1[1]), 3);
        if (entity.straight) {
          const pm = projectionPoint(entity, 0.5);
          offerPoint({ kind: 'midpoint', at: pm, edge: [p0, p1] }, hyp(p[0] - pm[0], p[1] - pm[1]), 2);
        }
      }
    }
    if (bestPoint) return (bestPoint as { snap: DrawingSnap }).snap;

    // Tier 2: Circle rim -> centre snap when requested (centreLine, centreMark)
    if (options.circleRimToCentre) {
      let bestRim: { snap: DrawingSnap; d: number } | null = null;
      for (const f of allCircles) {
        const dRim = Math.abs(hyp(p[0] - f.centre[0], p[1] - f.centre[1]) - f.radius);
        if (dRim <= tol && (!bestRim || dRim < bestRim.d)) {
          bestRim = {
            d: dRim,
            snap: {
              kind: 'centre',
              at: [f.centre[0], f.centre[1]],
              radius: f.radius,
              circle: { centre: [f.centre[0], f.centre[1]], radius: f.radius },
              ...(isModelRef(f.ref) ? { attach: { ref: f.ref, u: 0 } } : {}),
            },
          };
        }
      }
      if (bestRim) return bestRim.snap;
    }
  }

  // Tier 3: Nearest visible contour line / edge / outline / circle rim / axis within `contourTol`
  const contourTol = options.contourTol ?? 2.5 * tol;
  let bestLine: { snap: DrawingSnap; d: number; prio: number } | null = null;
  const offerLine = (snap: DrawingSnap, d: number, prio: number) => {
    if (d > contourTol) return;
    if (!bestLine || d < bestLine.d - 1e-6 || (Math.abs(d - bestLine.d) <= 1e-6 && prio < bestLine.prio)) {
      bestLine = { snap, d, prio };
    }
  };

  for (const e of seen?.edges ?? []) {
    const { q, u, d } = projectOnSegment(p, e.a, e.b);
    if (options.contourOnly && !onDrawing(q)) continue;
    offerLine(
      {
        kind: 'edge',
        at: q,
        edge: [e.a, e.b],
        ...(isModelRef(e.ref) ? { attach: { ref: e.ref, u: Math.round(u * 1e4) / 1e4 } } : {}),
      },
      d,
      0,
    );
  }
  for (const o of outlinesOf(features as PickFeature[])) {
    const { q, d } = projectOnSegment(p, o.from, o.to);
    if (onDrawing(q)) offerLine({ kind: 'edge', at: q, edge: [o.from, o.to] }, d, 1);
  }
  if (hasVisible) {
    for (const entity of projectionEntities({ visible: lines!.visible, hidden: [], box: lines!.box })) {
      if (entity.straight) {
        const a = projectionPoint(entity, 0);
        const b = projectionPoint(entity, 1);
        const { q, d } = projectOnSegment(p, a, b);
        offerLine({ kind: 'edge', at: q, edge: [a, b] }, d, 2);
      } else {
        const poly = entity.points;
        let bestSeg: { q: P2; d: number } | null = null;
        for (let i = 0; i + 3 < poly.length; i += 2) {
          const s = projectOnSegment(p, [poly[i]!, poly[i + 1]!], [poly[i + 2]!, poly[i + 3]!]);
          if (!bestSeg || s.d < bestSeg.d) bestSeg = { q: s.q, d: s.d };
        }
        if (bestSeg) offerLine({ kind: 'edge', at: bestSeg.q, contour: poly }, bestSeg.d, 2);
      }
    }
  }
  for (const f of allCircles) {
    const rDist = hyp(p[0] - f.centre[0], p[1] - f.centre[1]);
    const d = Math.abs(rDist - f.radius);
    if (d <= contourTol && rDist > 1e-9) {
      const q: P2 = [f.centre[0] + ((p[0] - f.centre[0]) / rDist) * f.radius, f.centre[1] + ((p[1] - f.centre[1]) / rDist) * f.radius];
      if (onDrawing(q)) {
        offerLine(
          {
            kind: 'edge',
            at: q,
            radius: f.radius,
            circle: { centre: [f.centre[0], f.centre[1]], radius: f.radius },
            ...(isModelRef(f.ref) ? { attach: { ref: f.ref, u: 0 } } : {}),
          },
          d,
          1,
        );
      }
    }
  }
  for (const f of options.contourOnly ? [] : features) {
    if (f.type === 'axis') {
      const { q, d } = projectOnSegment(p, f.from, f.to);
      if (d <= tol) offerLine({ kind: 'axis', at: q, edge: [f.from, f.to] }, d, 3);
    }
  }

  // Tier 4: Horizontal / vertical orthogonal alignment (`options.orthoFrom`)
  if (options.orthoFrom) {
    const [ox, oy] = options.orthoFrom;
    const dx = Math.abs(p[0] - ox);
    const dy = Math.abs(p[1] - oy);
    if (bestLine) {
      const found = (bestLine as { snap: DrawingSnap }).snap;
      if (found.edge) {
        const [a, b] = found.edge;
        if (dx <= tol && Math.abs(b[0] - a[0]) > 1e-6) {
          const t = (ox - a[0]) / (b[0] - a[0]);
          if (t >= 0 && t <= 1) return { ...found, at: [ox, a[1] + t * (b[1] - a[1])], ortho: 'vertical' };
        }
        if (dy <= tol && Math.abs(b[1] - a[1]) > 1e-6) {
          const t = (oy - a[1]) / (b[1] - a[1]);
          if (t >= 0 && t <= 1) return { ...found, at: [a[0] + t * (b[0] - a[0]), oy], ortho: 'horizontal' };
        }
      }
      return found;
    }
    if (hyp(p[0] - ox, p[1] - oy) > tol) {
      if (dx <= tol && dx <= dy) return { kind: 'axis', at: [ox, p[1]], ortho: 'vertical' };
      if (dy <= tol && dy < dx) return { kind: 'axis', at: [p[0], oy], ortho: 'horizontal' };
    }
  }

  return bestLine ? (bestLine as { snap: DrawingSnap }).snap : null;
}

/**
 * Given two straight segments in view coordinates, returns the endpoints `[from, to]` of their symmetric bisector centreline
 * when the two segments are parallel (within 1°) and distinct (perpendicular separation > 1e-3 mm) with overlapping
 * longitudinal spans; returns null otherwise.
 */
export function bisectorCentreLine(edgeA: readonly [P2, P2], edgeB: readonly [P2, P2]): [P2, P2] | null {
  const [a0, a1] = edgeA;
  const [b0, b1] = edgeB;
  const dax = a1[0] - a0[0], day = a1[1] - a0[1];
  const dbx = b1[0] - b0[0], dby = b1[1] - b0[1];
  const la = hyp(dax, day), lb = hyp(dbx, dby);
  if (!(la > 1e-6 && lb > 1e-6)) return null;
  const ux = dax / la, uy = day / la;
  const vx = dbx / lb, vy = dby / lb;
  const dot = ux * vx + uy * vy;
  if (Math.abs(dot) < Math.cos(Math.PI / 180)) return null;
  const nx = -uy, ny = ux;
  const dA = ((a0[0] + a1[0]) / 2) * nx + ((a0[1] + a1[1]) / 2) * ny;
  const dB = ((b0[0] + b1[0]) / 2) * nx + ((b0[1] + b1[1]) / 2) * ny;
  if (Math.abs(dA - dB) <= 1e-3) return null;
  const dMid = (dA + dB) / 2;
  const proj = (q: P2) => q[0] * ux + q[1] * uy;
  const ta0 = proj(a0), ta1 = proj(a1);
  const tb0 = proj(b0), tb1 = proj(b1);
  const minA = Math.min(ta0, ta1), maxA = Math.max(ta0, ta1);
  const minB = Math.min(tb0, tb1), maxB = Math.max(tb0, tb1);
  const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
  if (overlap <= 1e-3) return null;
  const tMin = Math.min(minA, minB);
  const tMax = Math.max(maxA, maxB);
  if (tMax - tMin <= 1e-3) return null;
  const atT = (t: number): P2 => [
    Math.round((ux * t + nx * dMid) * 100) / 100,
    Math.round((uy * t + ny * dMid) * 100) / 100,
  ];
  return [atT(tMin), atT(tMax)];
}

/**
 * The ordinate dimension made from the elements pointed at, the first being the origin, and the place pointed at for its row (D-I4, ADR 0139): along x when
 * the pointer is above or below the view, along y beside it, else along the way the elements spread most. A plane (or a straight edge) has to be seen as a line
 * across the way it measures; a cylinder's outline is refused (its side cannot be carried by an ordinate dimension, which would measure to its axis).
 */
export function planOrdinate(picks: readonly Pickable[], p: P2, placed: PlacedView): { draft: DimensionDraft } | { need: 'more' } | { error: string } {
  if (picks.length < 2) return { need: 'more' };
  if (![p[0], p[1]].every(Number.isFinite)) return { error: t('drawing.badPosition') };
  if (picks.some((f) => f.type === 'outline')) return { error: t('drawing.dimNoOutline') };
  const box = { left: placed.at[0] - placed.w / 2, right: placed.at[0] + placed.w / 2, bottom: placed.at[1] - placed.h / 2, top: placed.at[1] + placed.h / 2 };
  /** A line-like element as the coordinate it stands at, with the axis it is square to; null for a slanted one. */
  const lineAxis = (f: Pickable): 'x' | 'y' | 'slant' | null => {
    if (f.type === 'plane') return f.axis;
    if (f.type === 'slant') return 'slant';
    if (f.type === 'edge') return Math.abs(f.a[0] - f.b[0]) < 1e-6 ? 'x' : Math.abs(f.a[1] - f.b[1]) < 1e-6 ? 'y' : 'slant';
    return null;
  };
  const above = p[1] > box.top || p[1] < box.bottom;
  const beside = p[0] > box.right || p[0] < box.left;
  const spread = (k: 0 | 1) => {
    const cs = picks.map((f) => coordOf(f, k));
    return Math.max(...cs) - Math.min(...cs);
  };
  const axis: 'x' | 'y' = above && !beside ? 'x' : beside && !above ? 'y' : spread(0) >= spread(1) ? 'x' : 'y';
  for (const f of picks) {
    const la = lineAxis(f);
    if (la !== null && la !== axis) return { error: t('drawing.ordinateNotAcross') };
  }
  const k = axis === 'x' ? 0 : 1;
  const sheetPoint = (f: Pickable): P2 => toSheet(placed, ...(k === 0 ? ([coordOf(f, 0), placed.centre[1]] as const) : ([placed.centre[0], coordOf(f, 1)] as const)));
  const a = sheetPoint(picks[0]!);
  const b = sheetPoint(picks[picks.length - 1]!);
  const handle: Extract<DimensionHandle, { kind: 'ordinate' }> = { kind: 'ordinate', orientation: axis === 'x' ? 'horizontal' : 'vertical', mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], u: axis === 'x' ? [1, 0] : [0, 1], box, a, b, placed };
  const offset = Math.round(offsetAt(handle, p) * 100) / 100;
  return { draft: { kind: 'ordinate', axis, origin: picks[0]!.ref, refs: picks.slice(1).map((f) => f.ref), offset } };
}
