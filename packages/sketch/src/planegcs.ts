import { t } from '@3db/i18n';
import { Algorithm, GcsWrapper, init_planegcs_module, SolveStatus, type SketchPrimitive } from '@salusoft89/planegcs';
import { relationCrossings } from './ops';
import { brokenJoin, HANDLE_TRIES, poleEnd, turnedBack } from './curvatureJoin';
import {
  constraintRefs,
  entityPoints,
  evalAngle,
  evalLength,
  evalQuantity,
  isSketchAxis,
  modelRefOf,
  sketchAxisDir,
  SKETCH_ORIGIN,
  type Id,
  type SketchConstraint,
  type SketchEntity,
  type SketchFeature,
} from '@3db/model';
import { offsetProblemText, offsetSpline, type OffsetProblem } from './splineOffset';
import type { EntityFreedom, EntityStatus, SketchSolver, SketchStatus, SolvedGeometry, SolvedSketch, SolveOptions } from './types';

type Prim = SketchPrimitive;

class MappingError extends Error {}

type OffsetEntity = Extract<SketchEntity, { type: 'offsetCurve' }>;
type SplineEntity = Extract<SketchEntity, { type: 'spline' }>;

/** The ends of an offset curve (ADR 0315): each its point, the point of the spline it is off, and the two whose line is the way the spline runs there. */
function offsetEnds(e: OffsetEntity, source: SplineEntity): { at: Id; off: Id; from: Id; to: Id }[] {
  const p = source.points, n = p.length;
  if (source.closed) return [{ at: e.start, off: p[0]!, from: p[n - 1]!, to: p[1]! }];
  return [{ at: e.start, off: p[0]!, from: p[0]!, to: p[1]! }, ...(e.end === undefined ? [] : [{ at: e.end, off: p[n - 1]!, from: p[n - 2]!, to: p[n - 1]! }])];
}

/** How far an offset's end is from its spline, along the normal on the curve's own side: negative on the other side. */
function offsetAt(end: ReturnType<typeof offsetEnds>[number], side: 1 | -1, at: (id: Id) => [number, number]): { d: number; normal: [number, number] } | null {
  const [p, o, a, b] = [at(end.at), at(end.off), at(end.from), at(end.to)], [x, y] = [b[0] - a[0], b[1] - a[1]], l = Math.hypot(x, y);
  if (!(l > 1e-9)) return null;
  const normal: [number, number] = [(-y / l) * side, (x / l) * side];
  return { d: (p[0] - o[0]) * normal[0] + (p[1] - o[1]) * normal[1], normal };
}

/** The curve of an offset as solved, or why there is none. */
function offsetGeometry(e: OffsetEntity, sketch: Pick<SketchFeature, 'entities'>, geometry: ReadonlyMap<Id, SolvedGeometry>): SolvedGeometry | { problem: OffsetProblem } {
  const source = sketch.entities.find((x) => x.id === e.source), g = geometry.get(e.source);
  if (source?.type !== 'spline' || g?.type !== 'spline') return { problem: 'degenerate' };
  const at = (id: Id): [number, number] => { const q = geometry.get(id); return q?.type === 'point' ? q.p : [0, 0]; };
  const ends = offsetEnds(e, source), away = ends.map((q) => offsetAt(q, e.side, at)?.d ?? 0);
  if (!away.every((d) => d > 1e-6)) return { problem: 'degenerate' };
  const o = offsetSpline(g, away[0]! * e.side);
  if ('problem' in o) return o;
  // its ends are the sketch's own points, which the solver put there to the last digit or so
  const poles = o.poles.map((p, i): [number, number] => (i === 0 ? at(e.start) : i === o.poles.length - 1 ? at(e.end ?? e.start) : p));
  return { type: 'spline', points: poles, nurbs: o.nurbs, closed: g.closed, pointIds: ends.map((q) => q.at), construction: e.construction ?? false, offsetOf: e.source };
}

/** End points of an open curve (none for points and circles). */
function endpoints(e: SketchEntity): Id[] {
  return e.type === 'line' ? [e.p1, e.p2] : e.type === 'arc' ? [e.start, e.end] : e.type==='spline'&&(e.bezier||e.nurbs)?[e.points[0]!,e.points[e.points.length-1]!]:[];
}

/** Values the solver starts from: stored positions unless overridden (drag frames, analysis). */
interface Start {
  points: Map<Id, [number, number]>;
  radii: Map<Id, number>;
  /** Where the dragged points are being taken: only equal-curvature joins look at it, to let the curve that is not dragged follow. */
  dragged?: Map<Id, [number, number]>;
}

function startValues(initial: SolveOptions['initial']): Start {
  return {
    points: new Map((initial?.points ?? []).map((p) => [p.id, [p.x, p.y]])),
    radii: new Map((initial?.radii ?? []).map((r) => [r.id, r.radius])),
  };
}

/**
 * What a relation may not do (ADR 0211): parallel, perpendicular, collinear, a midpoint and the like are met just as well by a line of no length, and the
 * solver, taking the shortest way, shrank a line to a point and called the sketch solved. A line that had a length and has none at the end was lost.
 */
const HAD_LENGTH = 1e-2;
const NO_LENGTH = 1e-4;
/** How far the first held line is turned off where it is, in radians (about a degree); the next more, to start the held solve away from a singular direction. */
const NUDGE = 0.02;

/** The length of each line at the start of a solve: where it is stored, or where `initial` puts it. */
function lineLengths(sketch: SketchFeature, start: Start): Map<Id, number> {
  const points = new Map(sketch.entities.flatMap((e): [Id, [number, number]][] => (e.type === 'point' ? [[e.id, start.points.get(e.id) ?? [e.x, e.y]]] : [])));
  const out = new Map<Id, number>();
  for (const e of sketch.entities) {
    if (e.type !== 'line') continue;
    const [a, b] = [points.get(e.p1), points.get(e.p2)];
    if (a && b) out.set(e.id, Math.hypot(b[0] - a[0], b[1] - a[1]));
  }
  return out;
}

/** The lines that had a length at the start and have none now. */
function lostLines(geometry: Map<Id, SolvedGeometry>, before: Map<Id, number>): Id[] {
  const lost: Id[] = [];
  for (const [id, was] of before) {
    const g = geometry.get(id);
    if (g?.type === 'line' && was > HAD_LENGTH && Math.hypot(g.b[0] - g.a[0], g.b[1] - g.a[1]) < NO_LENGTH) lost.push(id);
  }
  return lost;
}

/** The radius of each arc and circle at the start of a solve. */
function startRadii(sketch: SketchFeature, start: Start): Map<Id, number> {
  const points = new Map(sketch.entities.flatMap((e): [Id, [number, number]][] => (e.type === 'point' ? [[e.id, start.points.get(e.id) ?? [e.x, e.y]]] : [])));
  return new Map(sketch.entities.flatMap((e): [Id, number][] => {
    if (e.type === 'circle') return [[e.id, start.radii.get(e.id) ?? e.radius]];
    if (e.type !== 'arc') return [];
    const [c, p] = [points.get(e.center), points.get(e.start)];
    return c && p ? [[e.id, Math.hypot(p[0] - c[0], p[1] - c[1])]] : [];
  }));
}

/** The arcs and circles that had a radius at the start and have none now: a point is tangent to everything through it (ADR 0211 §7). */
function lostRounds(geometry: Map<Id, SolvedGeometry>, before: Map<Id, number>): Id[] {
  return [...before].flatMap(([id, was]) => { const g = geometry.get(id); return (g?.type === 'arc' || g?.type === 'circle') && was > HAD_LENGTH && Math.abs(g.r) < NO_LENGTH ? [id] : []; });
}

/** The radii a lost arc is held at in turn, in shares of the one it had. */
const RADIUS_TRIES = [1, 0.5, 2, 0.25, 4];

/** Where a solution put the points and the circles, as the start of the next solve. */
function startOf(geometry: Map<Id, SolvedGeometry>): Start {
  const out: Start = { points: new Map(), radii: new Map() };
  for (const [id, g] of geometry) {
    if (g.type === 'point') out.points.set(id, g.p);
    else if (g.type === 'circle') out.radii.set(id, g.r);
  }
  return out;
}

/**
 * The same system with every smooth tangency (ADR 0318) said with its direction: the angle from the one tangent line or radius to the other instead of
 * "parallel" or "square", which a curve that turns back meets as well. As many equations, so the freedoms are the same.
 */
function directed(sketch: SketchFeature, prims: Prim[]): Prim[] {
  const smooth = new Map(sketch.constraints.flatMap((c): [Id, Extract<SketchConstraint, { type: 'endpointTangent' }>][] => (c.type === 'endpointTangent' && c.smooth ? [[c.id, c]] : [])));
  const kind = new Map(sketch.entities.map((e) => [e.id, e.type]));
  // how far the line that stands for an end is turned from the way into its curve there: a tangent as it is drawn, or the radius to an end of an arc
  const turned = (id: Id, end: 'start' | 'end') => (kind.get(id) === 'arc' ? (end === 'start' ? -1 : 1) * (Math.PI / 2) : end === 'start' ? 0 : Math.PI);
  return prims.map((p) => {
    if (p.type !== 'parallel' && p.type !== 'perpendicular_ll') return p;
    const c = smooth.get(p.id.split('#')[0]!);
    if (!c) return p;
    const angle = Math.PI + turned(c.b, c.bEnd) - turned(c.a, c.aEnd);
    return { id: p.id, type: 'l2l_angle_ll', l1_id: p.l1_id, l2_id: p.l2_id, angle: Math.atan2(Math.sin(angle), Math.cos(angle)) };
  });
}

/** Other places to start from: the handles of every spline with an equal-curvature join at both ends at the lengths of `HANDLE_TRIES`. */
function otherHandles(sketch: SketchFeature, begin: Start): Start[] {
  const joined = (id: Id, end: 'start' | 'end') => sketch.constraints.some((c) => c.type === 'endpointCurvature' && ((c.a === id && c.aEnd === end) || (c.b === id && c.bEnd === end)));
  const both = sketch.entities.flatMap((e) => (e.type === 'spline' && e.points.length > 3 && joined(e.id, 'start') && joined(e.id, 'end') ? [e.points] : []));
  if (both.length === 0) return [];
  const stored = new Map(sketch.entities.flatMap((e): [Id, [number, number]][] => (e.type === 'point' ? [[e.id, begin.points.get(e.id) ?? [e.x, e.y]]] : [])));
  return HANDLE_TRIES.map((tries) => {
    const points = new Map(begin.points);
    for (const p of both) {
      const chord = Math.hypot(stored.get(p.at(-1)!)![0] - stored.get(p[0]!)![0], stored.get(p.at(-1)!)![1] - stored.get(p[0]!)![1]);
      for (const [o, h, k] of [[p[0]!, p[1]!, tries[0]], [p.at(-1)!, p.at(-2)!, tries[1]]] as const) {
        const [a, b] = [stored.get(o)!, stored.get(h)!], l = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (l > 0 && chord > 0) points.set(h, [a[0] + ((b[0] - a[0]) / l) * k * chord, a[1] + ((b[1] - a[1]) / l) * k * chord]);
      }
    }
    return { ...begin, points };
  });
}

type CurveShape = Extract<SolvedGeometry, { type: 'line' | 'circle' | 'arc' }>;

/**
 * Where a 「交錯」 point starts: the crossing of the two curves that define it (C6.2). Seeded here, in the
 * mapping, so every solve does it. Without it the point starts where it was drawn, and in an under-defined
 * sketch the solver pulls the whole sketch onto that point instead of leaving the two curves where they are.
 */
function intersectionSeeds(sketch: SketchFeature, pointXY: (id: Id) => [number, number], radiusAt: (id: Id) => number): Map<Id, [number, number]> {
  const byId = new Map<Id, SketchEntity>(sketch.entities.map((e) => [e.id, e]));
  const curve = (id: Id): CurveShape | undefined => {
    const axis = sketchAxisDir(id);
    if (axis) return { type: 'line', a: [0, 0], b: axis, p1: SKETCH_ORIGIN, p2: `${id}.end`, construction: true };
    const e = byId.get(id);
    if (e?.type === 'line') return { type: 'line', a: pointXY(e.p1), b: pointXY(e.p2), p1: e.p1, p2: e.p2, construction: false };
    if (e?.type === 'circle') return { type: 'circle', c: pointXY(e.center), r: radiusAt(e.id), center: e.center, construction: false };
    if (e?.type !== 'arc') return undefined;
    const c = pointXY(e.center);
    const [sx, sy] = pointXY(e.start);
    const [ex, ey] = pointXY(e.end);
    const r = radiusAt(e.id);
    return { type: 'arc', c, r, a0: Math.atan2(sy - c[1], sx - c[0]), a1: Math.atan2(ey - c[1], ex - c[0]), center: e.center, start: e.start, end: e.end, construction: false };
  };
  const out = new Map<Id, [number, number]>();
  for (const c of sketch.constraints) {
    if (c.type !== 'intersection') continue;
    const [ga, gb] = [curve(c.a), curve(c.b)];
    if (!ga || !gb || byId.get(c.point)?.type !== 'point') continue;
    const meets = relationCrossings(ga, gb);
    if (meets.length === 0) continue;
    const here = pointXY(c.point);
    // two circles meet twice: the branch nearest where the point is keeps the seed on the side it was drawn
    out.set(c.point, meets.reduce((u, v) => (Math.hypot(v[0] - here[0], v[1] - here[1]) < Math.hypot(u[0] - here[0], u[1] - here[1]) ? v : u)));
  }
  return out;
}

/**
 * Maps the SSOT sketch onto PlaneGCS primitives. One model constraint may expand to several
 * (suffix "#k"). `pinned` points are fixed in place (used by the definition analysis).
 */
function toPrimitives(sketch: SketchFeature, start: Start, pinned: ReadonlySet<Id> = new Set()): Prim[] {
  const byId = new Map<Id, SketchEntity>(sketch.entities.map((e) => [e.id, e]));
  // the sketch's axes (ADR 0170), only when a relation refers to one: a sketch without them gives the solver exactly what it did before (B3.1)
  const axes = [...new Set(sketch.constraints.flatMap(constraintRefs).filter(isSketchAxis))];
  for (const axis of axes) byId.set(axis, { id: axis, type: 'line', p1: SKETCH_ORIGIN, p2: `${axis}.end`, construction: true });
  const kind = (id: Id) => (id === SKETCH_ORIGIN ? 'point' : byId.get(id)?.type);
  const point = (id: Id) => {
    if (kind(id) !== 'point') throw new MappingError(t('map.notPoint', { id }));
    return id;
  };
  const line = (id: Id) => {
    const e = byId.get(id);
    if (e?.type !== 'line') throw new MappingError(t('map.notLine', { id }));
    return e;
  };
  const stored = (id: Id): [number, number] => {
    if (id === SKETCH_ORIGIN) return [0, 0];
    const e = byId.get(id);
    if (e?.type !== 'point') throw new MappingError(t('map.notPoint', { id }));
    return [e.x, e.y];
  };
  const pointXY = (id: Id): [number, number] => start.points.get(id) ?? stored(id);
  /** A point, or the center of a circle/arc (SW measures circles from their center). */
  const anchor = (id: Id): Id => {
    const e = byId.get(id);
    if (e?.type === 'circle' || e?.type === 'arc') return e.center;
    return point(id);
  };
  const radial = (id: Id) => {
    const e = byId.get(id);
    if (e?.type === 'circle' || e?.type === 'arc') return e;
    throw new MappingError(t('map.notCircleOrArc', { id }));
  };
  const radiusAt = (id: Id): number => {
    const e = byId.get(id);
    if (e?.type === 'circle') return start.radii.get(id) ?? e.radius;
    if (e?.type === 'arc') {
      const [cx, cy] = pointXY(e.center);
      const [sx, sy] = pointXY(e.start);
      return Math.hypot(sx - cx, sy - cy);
    }
    return 0;
  };
  const seeds = intersectionSeeds(sketch, pointXY, radiusAt);
  const offsets = new Map<Id, number>();
  // Seed an axis dimension on the intended ellipse. Inside the focal segment the native
  // point-on-ellipse residual has zero derivative in the major-point direction; starting
  // there can prevent a valid size increase from converging. These are guesses, not edits.
  for(const c of sketch.constraints)if(c.type==='ellipseAxes'){
    const e=byId.get(c.entity);if(e?.type!=='ellipse')continue;
    const center=pointXY(e.center),major=pointXY(e.major),dx=major[0]-center[0],dy=major[1]-center[1],length=Math.hypot(dx,dy),r=evalLength(c.majorRadius);
    seeds.set(e.major,[center[0]+r*(length>1e-9?dx/length:1),center[1]+r*(length>1e-9?dy/length:0)]);
  }

  // A curve joined with equal curvature starts out joined that way: its first two poles past the join are put where the other curve asks for them, keeping how
  // far they are along it. The one moved is the spline whose poles fewer relations hold; of two alike the one not being dragged, else the second named.
  // Were it left to the solver, a pole dragged through the place where its curve is straight would take the other curve's handle down to nothing. A guess like the others.
  const handles = new Set(sketch.constraints.flatMap((c) => (c.type === 'endpointCurvature' ? ([[c.a, c.aEnd], [c.b, c.bEnd]] as const).flatMap(([id, end]) => { const e = byId.get(id); return e?.type === 'spline' ? poleEnd(e.points, end, e.nurbs)?.poles[1] ?? [] : []; }) : [])));
  for (const c of sketch.constraints) {
    if (c.type !== 'endpointCurvature') continue;
    type P2 = [number, number];
    const xy = (id: Id): P2 => seeds.get(id) ?? pointXY(id), pulled = (e?: SketchEntity) => e?.type === 'spline' && e.points.some((q) => start.dragged?.has(q)), ends = ([[c.a, c.aEnd], [c.b, c.bEnd]] as const).map(([id, end]) => {
      const e = byId.get(id), p = e?.type === 'spline' ? poleEnd(e.points, end, e.nurbs) : null;
      const held = p ? sketch.constraints.filter((k) => k.id !== c.id && constraintRefs(k).some((q) => q === p.poles[1] || q === p.poles[2])).length + p.poles.slice(1).filter((q) => pinned.has(q)).length + (pulled(e) ? 0.5 : 0) : Infinity;
      return { e, end, p, held };
    });
    const [still, moved] = ends[0]!.held < ends[1]!.held ? [ends[1]!, ends[0]!] : [ends[0]!, ends[1]!];
    if (!moved.p || !still.e) continue;
    if (!pulled(moved.e) && still.p) for (const q of still.p.poles) { const to = start.dragged?.get(q); if (to) seeds.set(q, to); }
    // where the still curve ends, the unit way into it, and its curvature vector there
    let at: P2, into: P2, bend: P2 = [0, 0];
    if (still.p) {
      const [o, h, q] = still.p.poles.map(xy) as [P2, P2, P2], l = Math.hypot(h[0] - o[0], h[1] - o[1]);
      at = o; into = [(h[0] - o[0]) / l, (h[1] - o[1]) / l];
      const off = ((into[0] * (q[1] - o[1]) - into[1] * (q[0] - o[0])) * still.p.c) / (l * l);
      bend = [-into[1] * off, into[0] * off];
    } else if (still.e.type === 'line') {
      const [o, h] = (still.end === 'start' ? [still.e.p1, still.e.p2] : [still.e.p2, still.e.p1]).map(xy) as [P2, P2], l = Math.hypot(h[0] - o[0], h[1] - o[1]);
      at = o; into = [(h[0] - o[0]) / l, (h[1] - o[1]) / l];
    } else if (still.e.type === 'arc') {
      const o = xy(still.end === 'start' ? still.e.start : still.e.end), m = xy(still.e.center), l = Math.hypot(o[0] - m[0], o[1] - m[1]), n: P2 = [(o[0] - m[0]) / l, (o[1] - m[1]) / l], s = still.end === 'start' ? 1 : -1;
      at = o; into = [-n[1] * s, n[0] * s]; bend = [-n[0] / l, -n[1] / l];
    } else continue;
    const [p0, p1, p2] = moved.p.poles, [o, h, q] = [xy(p0), xy(p1), xy(p2)], l = Math.hypot(h[0] - o[0], h[1] - o[1]), far = ((q[0] - o[0]) * (h[0] - o[0]) + (q[1] - o[1]) * (h[1] - o[1])) / l;
    if (![...at, ...into, ...bend, far].every(Number.isFinite)) continue; // a curve with no length has no direction: the solve says so
    seeds.set(p0, at);
    seeds.set(p1, [at[0] - into[0] * l, at[1] - into[1] * l]);
    if (!handles.has(p2)) seeds.set(p2, [at[0] - into[0] * far + (bend[0] * l * l) / moved.p.c, at[1] - into[1] * far + (bend[1] * l * l) / moved.p.c]);
  }

  // An offset's ends start square off its spline, on its side and as far as its dimension says (or as they are, without one): from there the solver keeps the side.
  for (const e of sketch.entities) {
    if (e.type !== 'offsetCurve') continue;
    const source = byId.get(e.source);
    if (source?.type !== 'spline') throw new MappingError(t('rules.offsetSource', { id: e.id }));
    const k = sketch.constraints.find((c) => c.type === 'distance' && c.a === e.id && c.driving !== false);
    const asked = k?.type === 'distance' ? evalLength(k.value) : null;
    if (asked !== null && !(asked > 1e-6)) throw new MappingError(t('sketch.offsetDistance'));
    const ends = offsetEnds(e, source), far = asked ?? Math.max(1e-3, offsetAt(ends[0]!, e.side, pointXY)?.d ?? 0);
    offsets.set(e.id, far);
    for (const q of ends) {
      const n = offsetAt(q, e.side, pointXY)?.normal, o = pointXY(q.off);
      if (n) seeds.set(q.at, [o[0] + n[0] * far, o[1] + n[1] * far]);
    }
  }

  // Rigidly linked arc points already preserve the source arc's radial consistency. Adding the
  // fourth arc rule again would be redundant. Keep radius and both angle parameters connected.
  const links=new Map<Id,Extract<SketchFeature['constraints'][number],{type:'patternPoint'}>[]>();
  for(const c of sketch.constraints)if(c.type==='patternPoint')links.set(c.b,[...(links.get(c.b)??[]),c]);
  const linkedArcs=new Map<Id,Id>();
  for(const e of sketch.entities)if(e.type==='arc') {
    const all=[e.center,e.start,e.end].map(p=>links.get(p));
    if(all.some(a=>a?.length!==1))continue;
    const [c,s,t]=all.map(a=>a![0]!);
    if(![s!,t!].every(v=>v.dx===c!.dx&&v.dy===c!.dy&&v.angle===c!.angle&&v.center[0]===c!.center[0]&&v.center[1]===c!.center[1]))continue;
    const source=sketch.entities.find(a=>a.type==='arc'&&a.center===c!.a&&a.start===s!.a&&a.end===t!.a);
    if(source)linkedArcs.set(e.id,source.id);
  }
  for(const c of sketch.constraints)if(c.type==='symmetricEntity'||c.type==='symmetricEntityPoint'){
    if(byId.get(c.a)?.type==='arc'&&byId.get(c.b)?.type==='arc'&&!linkedArcs.has(c.b))linkedArcs.set(c.b,c.a);
  }
  for(const id of [...linkedArcs.keys()]) {const seen=new Set<Id>();let at=id;while(linkedArcs.has(at)&&!seen.has(at)){seen.add(at);at=linkedArcs.get(at)!;}if(seen.has(at))linkedArcs.delete(id);}
  // An arc that follows a model edge with its center, start and end all fixed (followReferences): the points already lie on the circle (they are the
  // edge's), so the arc's own rule would repeat one equation. Its radius and two angles are taken from the points instead. Only such arcs: a drawn arc
  // whose three points are fixed by hand may not have them on one circle, and that must still be reported.
  const fixedPoints=new Set(sketch.constraints.flatMap((c)=>(c.type==='fix'?[c.point]:[])));
  const heldArcs=new Set(sketch.entities.flatMap((e)=>(e.type==='arc'&&e.ref&&!linkedArcs.has(e.id)&&[e.center,e.start,e.end].every((p)=>fixedPoints.has(p))?[e.id]:[])));
  // Complementary arcs from a split circle use the same center and two endpoint IDs.
  // One arc enforces equal endpoint radii. The other still needs its own radius and angles.
  const arcTriples = new Set<string>();
  const prims: Prim[] = [{ id: SKETCH_ORIGIN, type: 'point', x: 0, y: 0, fixed: true }];
  for (const axis of axes) {
    const [x, y] = sketchAxisDir(axis)!;
    prims.push({ id: `${axis}.end`, type: 'point', x, y, fixed: true }, { id: axis, type: 'line', p1_id: SKETCH_ORIGIN, p2_id: `${axis}.end` });
  }
  // Points first: PlaneGCS needs what a curve refers to defined before it, and an edit can make a line point at a later point.
  for (const e of sketch.entities) {
    if (e.type !== 'point') continue;
    const [x, y] = seeds.get(e.id) ?? pointXY(e.id);
    prims.push({ id: e.id, type: 'point', x, y, fixed: pinned.has(e.id) });
  }
  for (const e of sketch.entities) {
    switch (e.type) {
      case 'point':
        break;
      case 'line':
        prims.push({ id: e.id, type: 'line', p1_id: e.p1, p2_id: e.p2 });
        break;
      case 'circle':
        prims.push({ id: e.id, type: 'circle', c_id: e.center, radius: start.radii.get(e.id) ?? e.radius });
        break;
      case 'arc': {
        const [cx, cy] = pointXY(e.center);
        const [sx, sy] = pointXY(e.start);
        const [ex, ey] = pointXY(e.end);
        prims.push({
          id: e.id,
          type: 'arc',
          c_id: e.center,
          start_id: e.start,
          end_id: e.end,
          start_angle: Math.atan2(sy - cy, sx - cx),
          end_angle: Math.atan2(ey - cy, ex - cx),
          radius: Math.hypot(sx - cx, sy - cy),
        });
        const triple = JSON.stringify([e.center, ...[e.start, e.end].sort()]);
        const sharedRadialRule = !linkedArcs.has(e.id) && arcTriples.has(triple);
        if (!linkedArcs.has(e.id)) arcTriples.add(triple);
        if(heldArcs.has(e.id) || sharedRadialRule)prims.push(
          { id: `${e.id}#radius`, type: 'p2p_distance', p1_id: e.center, p2_id: e.start, distance: { o_id: e.id, prop: 'radius' } },
          { id: `${e.id}#start`, type: 'p2p_angle', p1_id: e.center, p2_id: e.start, angle: { o_id: e.id, prop: 'start_angle' } },
          { id: `${e.id}#end`, type: 'p2p_angle', p1_id: e.center, p2_id: e.end, angle: { o_id: e.id, prop: 'end_angle' } });
        else if(!linkedArcs.has(e.id))prims.push({ id: `${e.id}#rules`, type: 'arc_rules', a_id: e.id });
        break;
      }
      case 'ellipse': {
        const center=pointXY(e.center),major=pointXY(e.major),dx=major[0]-center[0],dy=major[1]-center[1],seedLength=Math.hypot(dx,dy),axes=sketch.constraints.find(c=>c.type==='ellipseAxes'&&c.entity===e.id),b=axes?.type==='ellipseAxes'?evalLength(axes.minorRadius):e.minorRadius,a=axes?.type==='ellipseAxes'?evalLength(axes.majorRadius):seedLength;
        // Old files may use the endpoint on the shorter axis. Preserve their representation until converted explicitly.
        if(a<=b+1e-6){if(sketch.constraints.some(c=>constraintRefs(c).includes(e.id)))throw new MappingError(t('sketch.ellipseAxesInvalid'));break;}
        const focus=`${e.id}:focus`,f=Math.sqrt(a*a-b*b);
        prims.push({id:focus,type:'point',x:center[0]+(seedLength>1e-9?dx/seedLength:1)*f,y:center[1]+(seedLength>1e-9?dy/seedLength:0)*f,fixed:false},{id:e.id,type:'ellipse',c_id:e.center,focus1_id:focus,radmin:b},
          {id:`${e.id}:axis`,type:'line',p1_id:e.center,p2_id:focus},
          {id:`${e.id}#majorOn`,type:'point_on_ellipse',p_id:e.major,e_id:e.id},
          {id:`${e.id}#majorAxis`,type:'point_on_line_pl',p_id:e.major,l_id:`${e.id}:axis`});
        if(!axes)prims.push({id:`${e.id}#minor`,type:'equal',param1:{o_id:e.id,prop:'radmin'},param2:b});break;
      }
      case 'spline':
        if(e.bezier)prims.push({id:e.id,type:'bspline',pole_ids:e.points,weights:e.points.map(()=>1),knots:[0,1],mult:[e.points.length,e.points.length],degree:e.points.length-1,periodic:false});
        else if(e.nurbs)prims.push({id:e.id,type:'bspline',pole_ids:e.points,weights:e.nurbs.weights??e.points.map(()=>1),knots:e.nurbs.knots,mult:e.nurbs.mults,degree:e.nurbs.degree,periodic:false});
        break;
    }
  }

  // An offset is its two ends to the solver: each square off the spline, both the radius of one hidden circle away. The curve between is worked out after.
  for (const e of sketch.entities) {
    if (e.type !== 'offsetCurve') continue;
    const ends = offsetEnds(e, byId.get(e.source) as SplineEntity);
    prims.push({ id: `${e.id}#far`, type: 'circle', c_id: ends[0]!.off, radius: offsets.get(e.id)! });
    ends.forEach((q, i) => prims.push(
      { id: `${e.id}#square${i}`, type: 'perpendicular_pppp', l1p1_id: q.off, l1p2_id: q.at, l2p1_id: q.from, l2p2_id: q.to },
      { id: `${e.id}#away${i}`, type: 'p2p_distance', p1_id: q.off, p2_id: q.at, distance: { o_id: `${e.id}#far`, prop: 'radius' } }));
  }

  for(const [copy,source] of linkedArcs) {
    const arc=byId.get(copy) as Extract<SketchEntity,{type:'arc'}>;
    prims.push({id:`${copy}#radius`,type:'equal_radius_aa',a1_id:source,a2_id:copy},
      {id:`${copy}#start`,type:'p2p_angle',p1_id:arc.center,p2_id:arc.start,angle:{o_id:copy,prop:'start_angle'}},
      {id:`${copy}#end`,type:'p2p_angle',p1_id:arc.center,p2_id:arc.end,angle:{o_id:copy,prop:'end_angle'}});
  }
  /** "The point lies on this line, circle or arc". */
  const onCurve = (p: Id, curveId: Id, id: Id): Prim => {
    const curve = byId.get(curveId);
    if (curve?.type === 'line') return { id, type: 'point_on_line_pl', p_id: p, l_id: curve.id };
    if (curve?.type === 'circle') return { id, type: 'point_on_circle', p_id: p, c_id: curve.id };
    if(curve?.type==='ellipse')return {id,type:'point_on_ellipse',p_id:p,e_id:curve.id};
    if (curve?.type === 'arc') return { id, type: 'point_on_arc', p_id: p, a_id: curve.id };
    throw new MappingError(t('map.notCurve', { id: curveId }));
  };
  const equalRadius = (a: Extract<SketchEntity, { type: 'circle' | 'arc' }>, b: Extract<SketchEntity, { type: 'circle' | 'arc' }>, id: Id): Prim => {
    if (a.type === 'circle' && b.type === 'circle') return { id, type: 'equal_radius_cc', c1_id: a.id, c2_id: b.id };
    if (a.type === 'arc' && b.type === 'arc') return { id, type: 'equal_radius_aa', a1_id: a.id, a2_id: b.id };
    const [circle, arc] = a.type === 'circle' ? [a, b] : [b, a];
    return { id, type: 'equal_radius_ca', c1_id: circle.id, a2_id: arc.id };
  };

  const add = (id: Id, list: Prim[]) => list.forEach((p, k) => prims.push({ ...p, id: list.length === 1 ? id : `${id}#${k}` } as Prim));

  /**
   * A distance measured to the nearest or farthest points (ADR 0183): `a` and `b` are a circle or an arc and a point, a line, or another circle or arc.
   * The nearest the solver has its own relation for (circle to circle, point to circle, circle to line), with the radii as unknowns like everything else.
   * The farthest it has none: it is made of a helper point on the circle at the far side (on the line through the centers, or through the center and the
   * point, or on the perpendicular from the center to the line), and the distance of that point. Each helper point has exactly the freedoms its two
   * relations take away, so none is added; it starts where the circle is farthest now, and the solver keeps it near there.
   */
  const conditioned = (id: Id, aId: Id, bId: Id, condition: 'min' | 'max', value: number) => {
    const isRadial = (e: SketchEntity | undefined): e is Extract<SketchEntity, { type: 'circle' | 'arc' }> => e?.type === 'circle' || e?.type === 'arc';
    const [a, b] = [byId.get(aId), byId.get(bId)];
    const [r, otherId] = isRadial(a) ? [a, bId] : [b as Extract<SketchEntity, { type: 'circle' | 'arc' }>, aId];
    if (!isRadial(r)) throw new MappingError(t('map.notCircleOrArc', { id: aId }));
    const other = byId.get(otherId);
    if (condition === 'min') {
      if (isRadial(other)) add(id, [{ id, type: 'c2cdistance', c1_id: r.id, c2_id: other.id, dist: value }]);
      else if (other?.type === 'line') add(id, [{ id, type: 'c2ldistance', c_id: r.id, l_id: other.id, dist: value }]);
      else add(id, [{ id, type: 'p2cdistance', p_id: point(otherId), c_id: r.id, distance: value }]);
      return;
    }
    const centerOf = (e: Extract<SketchEntity, { type: 'circle' | 'arc' }>) => pointXY(e.center);
    /** The helper point on `e`'s circle, `from` the center in the direction `u`, with the two relations that keep it there. */
    const helper = (name: string, e: Extract<SketchEntity, { type: 'circle' | 'arc' }>, u: [number, number], along: Prim[]): Id => {
      const hid = `${id}.${name}`;
      const [cx, cy] = centerOf(e);
      const rad = radiusAt(e.id);
      prims.push({ id: hid, type: 'point', x: cx + u[0] * rad, y: cy + u[1] * rad, fixed: false });
      along.push(onCurve(hid, e.id, id));
      return hid;
    };
    const unitOf = (from: [number, number], to: [number, number]): [number, number] => {
      const d = Math.hypot(to[0] - from[0], to[1] - from[1]);
      if (d < 1e-9) throw new MappingError(t('map.conditionNoDirection', { id }));
      return [(to[0] - from[0]) / d, (to[1] - from[1]) / d];
    };
    const cons: Prim[] = [];
    if (isRadial(other)) {
      const [c1, c2] = [centerOf(r), centerOf(other)];
      const u = unitOf(c1, c2);
      const q1 = helper('q1', r, [-u[0], -u[1]], cons);
      const q2 = helper('q2', other, u, cons);
      cons.push({ id, type: 'point_on_line_ppp', p_id: q1, lp1_id: r.center, lp2_id: other.center }, { id, type: 'point_on_line_ppp', p_id: q2, lp1_id: r.center, lp2_id: other.center }, { id, type: 'p2p_distance', p1_id: q1, p2_id: q2, distance: value });
    } else if (other?.type === 'line') {
      const [p1, p2] = [pointXY(other.p1), pointXY(other.p2)];
      const dir = unitOf(p1, p2);
      const n: [number, number] = [-dir[1], dir[0]];
      const [cx, cy] = centerOf(r);
      // the far side of the circle is the side of the center away from the line (the center on the line: either)
      const side = (cx - p1[0]) * n[0] + (cy - p1[1]) * n[1] >= 0 ? 1 : -1;
      const q = helper('q', r, [n[0] * side, n[1] * side], cons);
      cons.push({ id, type: 'perpendicular_pppp', l1p1_id: r.center, l1p2_id: q, l2p1_id: other.p1, l2p2_id: other.p2 }, { id, type: 'p2l_distance', p_id: q, l_id: other.id, distance: value });
    } else {
      const p = point(otherId);
      const u = unitOf(pointXY(otherId), centerOf(r));
      const q = helper('q', r, u, cons);
      cons.push({ id, type: 'point_on_line_ppp', p_id: q, lp1_id: r.center, lp2_id: p }, { id, type: 'p2p_distance', p1_id: p, p2_id: q, distance: value });
    }
    add(id, cons);
  };

  /**
   * The rows of equal curvature at a join whose tangents are in line (`curvatureJoin.ts`). In the frame of the join, x along the tangent into the second curve
   * and N across it through the join: every helper point has the two rows that place it, so the relation takes one freedom. Each line of a row has a
   * length whatever the curvature, zero too: heights are carried by lines from a handle to N, never by a line from the foot to the point.
   */
  const sameCurvature = (id: Id, ...sides: [e: SketchEntity, end: 'start' | 'end', at: Id][]): Prim[] => {
    const rows: Prim[] = [];
    type P2 = [number, number];
    const where = new Map<string, P2>(), xy = (p: string): P2 => where.get(p) ?? seeds.get(p) ?? pointXY(p);
    const helper = (name: string, p: P2): string => { const h = `${id}:${name}`; where.set(h, p); prims.push({ id: h, type: 'point', x: p[0], y: p[1], fixed: false }); return h; };
    const param = (o_id: string, prop: 'x' | 'y') => ({ o_id, prop });
    const minus = (a: string, pa: 'x' | 'y', b: string, pb: 'x' | 'y', d: string, pd: 'x' | 'y') => rows.push({ id, type: 'difference', param1: param(b, pb), param2: param(a, pa), difference: param(d, pd) }); // a − b = d
    const on = (p: string, a: string, b: string) => rows.push({ id, type: 'point_on_line_ppp', p_id: p, lp1_id: a, lp2_id: b });
    const seg = (a: string, b: string): string => { const l = `${id}:${a}-${b}`; if (!prims.some((q) => q.id === l)) prims.push({ id: l, type: 'line', p1_id: a, p2_id: b }); return l; };
    const parallel = (a: string, b: string, c: string, d: string) => rows.push({ id, type: 'parallel', l1_id: seg(a, b), l2_id: seg(c, d) });
    /** o + k (p − o): each coordinate and its original on a fixed line through nought. */
    const scaled = (o: string, p: string, k: number): string => {
      if (k === 1) return p;
      const [a, b] = [xy(o), xy(p)], q = helper('q', [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])]), n = Math.hypot(k, 1);
      prims.push({ id: `${id}:o`, type: 'point', x: 0, y: 0, fixed: true }, { id: `${id}:k`, type: 'point', x: k / n, y: 1 / n, fixed: true });
      for (const [i, v] of (['x', 'y'] as const).entries()) {
        const u = helper(`q${v}`, [k * (b[i]! - a[i]!), b[i]! - a[i]!]);
        minus(q, v, o, v, u, 'x'); minus(p, v, o, v, u, 'y'); on(u, `${id}:o`, `${id}:k`);
      }
      return q;
    };
    const ends = sides.map(([e, end]) => (e.type === 'spline' ? poleEnd(e.points, end, e.nurbs) : null));
    if (sides.some(([e], i) => e.type === 'spline' && !ends[i]) || !ends.some(Boolean)) throw new MappingError(t('sketch.curvatureNeedsPoles'));
    const [i, j] = ends[1] ? [0, 1] : [1, 0], other = sides[i]![0], far = ends[i], { poles: [p0, p1, p2], c } = ends[j]!;
    if (other.type === 'line') { on(p2, p0, p1); return rows; }
    const o = xy(p0), h = xy(p1), len = Math.hypot(h[0] - o[0], h[1] - o[1]);
    if (!(len > 1e-9)) throw new MappingError(t('sketch.curvatureNeedsPoles'));
    const d: P2 = [h[0] - o[0], h[1] - o[1]], n: P2 = [-d[1] / len, d[0] / len], up = (v: number): P2 => [o[0] + n[0] * v, o[1] + n[1] * v];
    const height = (p: string) => { const q = xy(p); return (q[0] - o[0]) * n[0] + (q[1] - o[1]) * n[1]; };
    const along = helper('u', d);
    minus(p1, 'x', p0, 'x', along, 'x'); minus(p1, 'y', p0, 'y', along, 'y');
    const past = (p: string, name: string): string => { const q = xy(p), m = helper(name, [q[0] + d[0], q[1] + d[1]]); minus(m, 'x', p, 'x', along, 'x'); minus(m, 'y', p, 'y', along, 'y'); return m; };
    if (other.type === 'arc') {
      // with the center C at height r: P1–D square to P1–C puts D at −L²/r; from Q at −L/c the parallel to P1–D meets N at L²/(c·r), the height P2 has to have
      const r = height(other.center) || radiusAt(other.id), at = sides[i]![2], foot = helper('d', up((-len * len) / r)), q = scaled(p0, p1, -1 / c), m = helper('h', up((len * len) / (c * r)));
      on(foot, at, other.center);
      rows.push({ id, type: 'perpendicular_ll', l1_id: seg(p1, foot), l2_id: seg(p1, other.center) });
      on(m, at, other.center);
      parallel(q, m, p1, foot);
      on(p2, m, past(m, 'm'));
      return rows;
    }
    // two sets of poles: the height of the second's P2, carried twice from handle to handle through N, comes to (La/Lb)² times itself on the first's side
    const [, a1, a2] = far!.poles, across = helper('e', [o[0] - d[1], o[1] + d[0]]);
    minus(p0, 'x', across, 'x', along, 'y'); minus(across, 'y', p0, 'y', along, 'x');
    const level = (p: string, k: string): string => { const m = helper(`h${k}`, up(height(p))); on(m, p0, across); on(m, p, past(p, `m${k}`)); return m; };
    const ha = level(a2, 'a'), hb = level(p2, 'b'), a = xy(a1), la = Math.hypot(a[0] - xy(far!.poles[0])[0], a[1] - xy(far!.poles[0])[1]);
    const s = helper('s', up((-height(p2) * la) / len));
    on(s, p0, across);
    parallel(a1, s, p1, hb);
    parallel(scaled(p0, a1, c / far!.c), ha, p1, s);
    return rows;
  };

  for (const c of sketch.constraints) {
    if ('driving' in c && c.driving === false) continue; // driven (reference) dimensions are outputs
    const id = c.id;
    switch (c.type) {
      case 'coincident':
        add(id, [{ id, type: 'p2p_coincident', p1_id: point(c.a), p2_id: point(c.b) }]);
        break;
      case 'horizontal':
        add(id, [c.b === undefined ? { id, type: 'horizontal_l', l_id: line(c.a).id } : { id, type: 'horizontal_pp', p1_id: point(c.a), p2_id: point(c.b) }]);
        break;
      case 'vertical':
        add(id, [c.b === undefined ? { id, type: 'vertical_l', l_id: line(c.a).id } : { id, type: 'vertical_pp', p1_id: point(c.a), p2_id: point(c.b) }]);
        break;
      case 'parallel':
        add(id, [{ id, type: 'parallel', l1_id: line(c.a).id, l2_id: line(c.b).id }]);
        break;
      case 'perpendicular':
        add(id, [{ id, type: 'perpendicular_ll', l1_id: line(c.a).id, l2_id: line(c.b).id }]);
        break;
      case 'collinear': {
        const a = line(c.a);
        const b = line(c.b);
        // Parallel and one end on the other line. Lines that share an end are collinear by being parallel: asking an end to lie on the line as well would be redundant.
        const shares = a.p1 === b.p1 || a.p1 === b.p2 || a.p2 === b.p1 || a.p2 === b.p2;
        add(id, [{ id, type: 'parallel', l1_id: a.id, l2_id: b.id }, ...(shares ? [] : [{ id, type: 'point_on_line_pl' as const, p_id: a.p1, l_id: b.id }])]);
        break;
      }
      case 'tangentExternal':
      case 'tangentInternal': {
        const a=radial(c.a),b=radial(c.b);
        add(id,[{id,type:'tangent_circumf',p1_id:a.center,p2_id:b.center,rd1:{o_id:a.id,prop:'radius'},rd2:{o_id:b.id,prop:'radius'},internal:c.type==='tangentInternal'}]);break;
      }
      case 'endpointTangent':
      case 'endpointCurvature': {
        // equal curvature where the tangency is a relation of its own adds only itself to it
        const tangency=c.type==='endpointTangent'||!sketch.constraints.some(k=>k.type==='endpointTangent'&&((k.a===c.a&&k.b===c.b&&k.aEnd===c.aEnd&&k.bEnd===c.bEnd)||(k.a===c.b&&k.b===c.a&&k.aEnd===c.bEnd&&k.bEnd===c.aEnd)));
        const a=byId.get(c.a)!,b=byId.get(c.b)!,pa=endpoints(a)[c.aEnd==='start'?0:1]!,pb=endpoints(b)[c.bEnd==='start'?0:1]!;
        const connected=new Set([pa]);for(let changed=true;changed;){changed=false;for(const k of sketch.constraints)if(k.type==='coincident'&&(connected.has(k.a)||connected.has(k.b)))for(const p of [k.a,k.b])if(!connected.has(p)){connected.add(p);changed=true;}}
        const rows:Prim[]=[];
        if(tangency&&!connected.has(pb))rows.push({id,type:'p2p_coincident',p1_id:pa,p2_id:pb});
        if(!tangency){/* said already */}else if(a.type==='spline'||b.type==='spline'){
          // A Bezier endpoint derivative is degree * (P1-P0), or degree * (Pn-Pn-1).
          const direction=(e:SketchEntity,end:'start'|'end',at:string):string=>{
            if(e.type==='line')return e.id;
            const l=`${id}:${e.id}:tangent`;
            if(e.type==='spline'){const pts=e.points;prims.push({id:l,type:'line',p1_id:end==='start'?pts[0]!:pts[pts.length-2]!,p2_id:end==='start'?pts[1]!:pts[pts.length-1]!});}
            else if(e.type==='arc'){prims.push({id:l,type:'line',p1_id:e.center,p2_id:at});}
            else throw new MappingError(t('sketch.curvatureNeedsPoles'));return l;
          };
          const la=direction(a,c.aEnd,pa),lb=direction(b,c.bEnd,pb),arc=a.type==='arc'||b.type==='arc';
          rows.push(arc?{id,type:'perpendicular_ll',l1_id:la,l2_id:lb}:{id,type:'parallel',l1_id:la,l2_id:lb});
        }else rows.push({id,type:'angle_via_point',crv1_id:a.id,crv2_id:b.id,p_id:pa,angle:c.type==='endpointTangent'&&c.opposed?Math.PI:0});
        if(c.type==='endpointCurvature')rows.push(...sameCurvature(id,[a,c.aEnd,pa],[b,c.bEnd,pb]));
        add(id,rows);break;
      }
      case 'ellipseAxes': {
        const e=byId.get(c.entity);if(e?.type!=='ellipse')throw new MappingError(t('sketch.ellipseAxesInvalid'));
        add(id,[{id,type:'p2p_distance',p1_id:e.center,p2_id:e.major,distance:evalLength(c.majorRadius)},{id,type:'equal',param1:{o_id:e.id,prop:'radmin'},param2:evalLength(c.minorRadius)}]);break;
      }
      case 'tangent': {
        const a = byId.get(c.a);
        const b = byId.get(c.b);
        if(a?.type==='ellipse'||b?.type==='ellipse'){const e=a?.type==='ellipse'?a:b,l=a?.type==='line'?a:b;if(e?.type!=='ellipse'||l?.type!=='line')throw new MappingError(t('sketch.ellipseTangentLine'));add(id,[{id,type:'tangent_le',l_id:l.id,e_id:e.id}]);break;}
        const shared = a && b ? endpoints(a).find((p) => endpoints(b).includes(p)) : undefined;
        if (a && b && shared) {
          // Tangent where the curves meet (e.g. a tangent arc): the curves' normals at the shared end
          // are parallel. "Center at distance r from the line" would be redundant with "the end lies on
          // the circle" exactly at tangency, and the solver would report the sketch over-defined.
          const at = pointXY(shared);
          const normal = (e: SketchEntity): [number, number] => {
            if (e.type === 'line') {
              const [ax, ay] = pointXY(e.p1);
              const [bx, by] = pointXY(e.p2);
              return [-(by - ay), bx - ax]; // PlaneGCS line normal: direction rotated counter-clockwise
            }
            const [cx, cy] = pointXY((e as Extract<SketchEntity, { center: Id }>).center);
            return [cx - at[0], cy - at[1]]; // PlaneGCS circle/arc normal: toward the center
          };
          const [n1, n2] = [normal(a), normal(b)];
          const theta = Math.atan2(n2[1], n2[0]) - Math.atan2(n1[1], n1[0]);
          const angle = Math.abs(Math.atan2(Math.sin(theta), Math.cos(theta))) < Math.PI / 2 ? 0 : Math.PI;
          add(id, [{ id, type: 'angle_via_point', crv1_id: a.id, crv2_id: b.id, p_id: shared, angle }]);
        } else if (a?.type === 'line' || b?.type === 'line') {
          const [l, r] = a?.type === 'line' ? [c.a, c.b] : [c.b, c.a];
          const rad = radial(r);
          line(l);
          add(id, [rad.type === 'circle' ? { id, type: 'tangent_lc', l_id: l, c_id: r } : { id, type: 'tangent_la', l_id: l, a_id: r }]);
        } else {
          const ra = radial(c.a);
          const rb = radial(c.b);
          if (ra.type === 'circle' && rb.type === 'circle') add(id, [{ id, type: 'tangent_cc', c1_id: ra.id, c2_id: rb.id }]);
          else if (ra.type === 'arc' && rb.type === 'arc') add(id, [{ id, type: 'tangent_aa', a1_id: ra.id, a2_id: rb.id }]);
          else {
            const [circle, arc] = ra.type === 'circle' ? [ra, rb] : [rb, ra];
            add(id, [{ id, type: 'tangent_ca', c_id: circle.id, a_id: arc.id }]);
          }
        }
        break;
      }
      case 'concentric':
        add(id, [{ id, type: 'p2p_coincident', p1_id: radial(c.a).center, p2_id: radial(c.b).center }]);
        break;
      case 'coradial': {
        // the same center and the same radius: concentric plus equal
        const [ra, rb] = [radial(c.a), radial(c.b)];
        add(id, [{ id, type: 'p2p_coincident', p1_id: ra.center, p2_id: rb.center }, equalRadius(ra, rb, id)]);
        break;
      }
      case 'patternPoint': {
        const a=point(c.a),b=point(c.b),angle=evalAngle(c.angle),dx=evalLength(c.dx),dy=evalLength(c.dy);
        const param=(o_id:string,prop:'x'|'y')=>({o_id,prop});
        if(angle===0) {
          add(id,[{id,type:'difference',param1:param(a,'x'),param2:param(b,'x'),difference:dx},{id,type:'difference',param1:param(a,'y'),param2:param(b,'y'),difference:dy}]);break;
        }
        // Bounded half-angle equations avoid proportional-constraint reduction and zero-radius
        // singularities. U=(ay+by,bx-ax), V=(ax+bx,by-ay), each on a fixed line.
        const half=angle/2,ch=Math.cos(half),sh=Math.sin(half),co=Math.cos(angle),si=Math.sin(angle),[cx,cy]=c.center,[ax,ay]=pointXY(a);
        const bx=cx+co*(ax-cx)-si*(ay-cy)+dx,by=cy+si*(ax-cx)+co*(ay-cy)+dy;
        const u=`${id}:u`,v=`${id}:v`,u0=`${id}:u0`,u1=`${id}:u1`,v0=`${id}:v0`,v1=`${id}:v1`,lu=`${id}:lu`,lv=`${id}:lv`;
        prims.push({id:u0,type:'point',x:2*cy+dy,y:dx,fixed:true},{id:u1,type:'point',x:2*cy+dy+ch,y:dx-sh,fixed:true},
          {id:v0,type:'point',x:2*cx+dx,y:dy,fixed:true},{id:v1,type:'point',x:2*cx+dx+ch,y:dy+sh,fixed:true},
          {id:lu,type:'line',p1_id:u0,p2_id:u1},{id:lv,type:'line',p1_id:v0,p2_id:v1},
          {id:u,type:'point',x:ay+by,y:bx-ax,fixed:false},{id:v,type:'point',x:ax+bx,y:by-ay,fixed:false});
        add(id,[
          {id,type:'difference',param1:param(a,'y'),param2:param(u,'x'),difference:param(b,'y')},
          {id,type:'difference',param1:param(a,'x'),param2:param(b,'x'),difference:param(u,'y')},
          {id,type:'difference',param1:param(a,'x'),param2:param(v,'x'),difference:param(b,'x')},
          {id,type:'difference',param1:param(a,'y'),param2:param(b,'y'),difference:param(v,'y')},
          {id,type:'point_on_line_pl',p_id:u,l_id:lu},{id,type:'point_on_line_pl',p_id:v,l_id:lv},
        ]);break;
      }
      case 'lengthRatio': {
        const a=line(c.a),b=line(c.b),q=evalQuantity(c.ratio),ratio=q.v;
        if(q.L!==0||q.A!==0||!Number.isFinite(ratio)||ratio<0.001||ratio>1000)throw new MappingError(t('sketch.ratioInvalid'));
        const u=`${id}:ratio`,o=`${id}:o`,e=`${id}:e`,l=`${id}:ratioLine`,norm=Math.hypot(1,ratio);
        const length=(a:ReturnType<typeof line>)=>Math.hypot(...pointXY(a.p2).map((v,i)=>v-pointXY(a.p1)[i]!) as [number,number]);
        prims.push({id:u,type:'point',x:length(b),y:length(a),fixed:false},{id:o,type:'point',x:0,y:0,fixed:true},{id:e,type:'point',x:1/norm,y:ratio/norm,fixed:true},{id:l,type:'line',p1_id:o,p2_id:e});
        add(id,[{id,type:'p2p_distance',p1_id:a.p1,p2_id:a.p2,distance:{o_id:u,prop:'y'}},{id,type:'p2p_distance',p1_id:b.p1,p2_id:b.p2,distance:{o_id:u,prop:'x'}},{id,type:'point_on_line_pl',p_id:u,l_id:l}]);break;
      }
      case 'equalSpacing': {
        const ids=c.points.map(anchor),a=ids[0]!,b=ids[ids.length-1]!,rows:Prim[]=[];
        for(let i=1;i<ids.length-1;i++)for(const prop of ['x','y'] as const){
          const at=prop==='x'?0:1,t=i/(ids.length-1),u=`${id}:${i}:${prop}`,o=`${u}:o`,e=`${u}:e`,l=`${u}:line`,param=(o_id:string,prop:'x'|'y')=>({o_id,prop});
          prims.push({id:u,type:'point',x:pointXY(ids[i]!)[at]-pointXY(a)[at],y:pointXY(b)[at]-pointXY(a)[at],fixed:false},{id:o,type:'point',x:0,y:0,fixed:true},{id:e,type:'point',x:t,y:1,fixed:true},{id:l,type:'line',p1_id:o,p2_id:e});
          rows.push({id,type:'difference',param1:param(a,prop),param2:param(ids[i]!,prop),difference:param(u,'x')},{id,type:'difference',param1:param(a,prop),param2:param(b,prop),difference:param(u,'y')},{id,type:'point_on_line_pl',p_id:u,l_id:l});
        }
        add(id,rows);break;
      }
      case 'equalCurvature':
        add(id, [equalRadius(radial(c.a), radial(c.b), id)]);
        break;
      case 'symmetricEntity':
      case 'symmetricEntityPoint': {
        const a=byId.get(c.a)!,b=byId.get(c.b)!,rows:Prim[]=[];
        const mirror=(a:string,b:string):Prim=>c.type==='symmetricEntity'?{id,type:'p2p_symmetric_ppl',p1_id:a,p2_id:b,l_id:c.axis}:{id,type:'p2p_symmetric_ppp',p1_id:a,p2_id:b,p_id:c.point};
        if(a.type==='line'&&b.type==='line')rows.push(mirror(a.p1,c.reverse?b.p2:b.p1),mirror(a.p2,c.reverse?b.p1:b.p2));
        else if(a.type==='circle'&&b.type==='circle')rows.push(mirror(a.center,b.center),equalRadius(a,b,id));
        else if(a.type==='arc'&&b.type==='arc')rows.push(mirror(a.center,b.center),mirror(a.start,c.type==='symmetricEntity'?b.end:b.start),mirror(a.end,c.type==='symmetricEntity'?b.start:b.end));
        else throw new MappingError(t('sketch.symmetryKinds'));
        add(id,rows);break;
      }
      case 'symmetricPoint':
        add(id, [{ id, type: 'p2p_symmetric_ppp', p1_id: point(c.a), p2_id: point(c.b), p_id: point(c.point) }]);
        break;
      case 'equal': {
        const a = byId.get(c.a);
        const b = byId.get(c.b);
        if (a?.type === 'line' && b?.type === 'line') add(id, [{ id, type: 'equal_length', l1_id: a.id, l2_id: b.id }]);
        else if ((a?.type === 'circle' || a?.type === 'arc') && (b?.type === 'circle' || b?.type === 'arc')) add(id, [equalRadius(a, b, id)]);
        else throw new MappingError(t('rules.equalKinds'));
        break;
      }
      case 'intersection': {
        const p = point(c.point);
        add(id, [onCurve(p, c.a, id), onCurve(p, c.b, id)]);
        break;
      }
      case 'midpoint': {
        const host = byId.get(c.line);
        if (host?.type === 'arc') {
          // the middle of the sweep: on the arc's circle, where the arc runs (counterclockwise) the way of its chord, start to end: the direction from the
          // center to the point, turned a quarter counterclockwise, is the chord's. As far from both ends is not enough: that place has a twin across the
          // circle (the middle of the rest of it), and a fuzz of large changes to the arc took the point there 3 times in 200; the signed angle has none
          const p = point(c.point);
          add(id, [onCurve(p, c.line, id), { id, type: 'l2l_angle_pppp', l1p1_id: host.center, l1p2_id: p, l2p1_id: host.start, l2p2_id: host.end, angle: Math.PI / 2 }]);
          break;
        }
        const l = line(c.line);
        add(id, [{ id, type: 'p2p_symmetric_ppp', p1_id: l.p1, p2_id: l.p2, p_id: point(c.point) }]);
        break;
      }
      case 'pointOnCurve':
        add(id, [onCurve(point(c.point), c.curve, id)]);
        break;
      case 'symmetric':
        add(id, [{ id, type: 'p2p_symmetric_ppl', p1_id: point(c.a), p2_id: point(c.b), l_id: line(c.axis).id }]);
        break;
      case 'fix': {
        // Fixed at the stored position: that is the intent, whatever the solver starts from.
        const [x, y] = stored(c.point);
        add(id, [
          { id, type: 'coordinate_x', p_id: point(c.point), x },
          { id, type: 'coordinate_y', p_id: point(c.point), y },
        ]);
        break;
      }
      case 'block': {
        // every freedom of the entity, no more (a constraint too many would be called redundant): a line's two ends; a circle's center and radius; an arc's
        // center, its start, and the direction of its end from the center (the end is on the circle already, the arc's own rule)
        const e = byId.get(c.entity);
        const hold = (pid: Id): Prim[] => {
          const [x, y] = stored(pid);
          return [
            { id, type: 'coordinate_x', p_id: point(pid), x },
            { id, type: 'coordinate_y', p_id: point(pid), y },
          ];
        };
        if (e?.type === 'line') add(id, [...hold(e.p1), ...hold(e.p2)]);
        else if (e?.type === 'circle') add(id, [...hold(e.center), { id, type: 'circle_radius', c_id: e.id, radius: radiusAt(e.id) }]);
        else if (e?.type === 'arc') {
          const [cx, cy] = stored(e.center);
          const [ex, ey] = stored(e.end);
          add(id, [...hold(e.center), ...hold(e.start), { id, type: 'p2p_angle', p1_id: point(e.center), p2_id: point(e.end), angle: Math.atan2(ey - cy, ex - cx) }]);
        } else throw new MappingError(t('map.notCurve', { id: c.entity }));
        break;
      }
      case 'distance': {
        const value = evalLength(c.value);
        const a = byId.get(c.a);
        const b = c.b === undefined ? undefined : byId.get(c.b);
        if (c.condition !== undefined && c.b !== undefined) {
          conditioned(id, c.a, c.b, c.condition, value);
          break;
        }
        if (c.b === undefined && a?.type === 'offsetCurve') {
          add(id, [{ id, type: 'circle_radius', c_id: `${a.id}#far`, radius: value }]);
        } else if (c.b === undefined) {
          const l = line(c.a);
          add(id, [{ id, type: 'p2p_distance', p1_id: l.p1, p2_id: l.p2, distance: value }]);
        } else if (a?.type === 'line' && b?.type === 'line') {
          add(id, [{ id, type: 'p2l_distance', p_id: a.p1, l_id: b.id, distance: value }]);
        } else if (a?.type === 'line') {
          add(id, [{ id, type: 'p2l_distance', p_id: anchor(c.b), l_id: a.id, distance: value }]);
        } else if (b?.type === 'line') {
          add(id, [{ id, type: 'p2l_distance', p_id: anchor(c.a), l_id: b.id, distance: value }]);
        } else {
          add(id, [{ id, type: 'p2p_distance', p1_id: anchor(c.a), p2_id: anchor(c.b), distance: value }]);
        }
        break;
      }
      case 'distanceX':
      case 'distanceY': {
        const prop = c.type === 'distanceX' ? 'x' : 'y';
        const pa = anchor(c.a);
        const pb = anchor(c.b);
        const axis = prop === 'x' ? 0 : 1;
        const sign = pointXY(pb)[axis] - pointXY(pa)[axis] >= 0 ? 1 : -1;
        add(id, [{ id, type: 'difference', param1: { o_id: pa, prop }, param2: { o_id: pb, prop }, difference: sign * evalLength(c.value) }]);
        break;
      }
      case 'arcLength': {
        const arc = radial(c.circle);
        if (arc.type !== 'arc') throw new MappingError(t('sketch.notArc', { id: c.circle }));
        add(id, [{ id, type: 'arc_length', a_id: arc.id, dist: evalLength(c.value) }]);
        break;
      }
      case 'radius':
      case 'diameter': {
        const r = radial(c.circle);
        const v = evalLength(c.value);
        if (c.type === 'radius') {
          add(id, [r.type === 'circle' ? { id, type: 'circle_radius', c_id: r.id, radius: v } : { id, type: 'arc_radius', a_id: r.id, radius: v }]);
        } else {
          add(id, [r.type === 'circle' ? { id, type: 'circle_diameter', c_id: r.id, diameter: v } : { id, type: 'arc_diameter', a_id: r.id, diameter: v }]);
        }
        break;
      }
      case 'angle': {
        // l2l_angle_ll turns a's direction (as drawn) onto b's. With one ray reversed the dimension's
        // sector lies half a turn round, so the lines' own angle is the value less 180°.
        const oneFlipped = c.flip === 'a' || c.flip === 'b';
        add(id, [{ id, type: 'l2l_angle_ll', l1_id: line(c.a).id, l2_id: line(c.b).id, angle: evalAngle(c.value) - (oneFlipped ? Math.PI : 0) }]);
        break;
      }
    }
  }
  return prims;
}

/** Temporary (soft) constraints pulling dragged points and radii toward the cursor (A2.6). */
function dragPrimitives(sketch: SketchFeature, drag: SolveOptions['drag']): Prim[] {
  const prims: Prim[] = [];
  for (const p of drag?.points ?? []) {
    prims.push({ id: `@drag.x.${p.id}`, type: 'coordinate_x', p_id: p.id, x: p.x, temporary: true });
    prims.push({ id: `@drag.y.${p.id}`, type: 'coordinate_y', p_id: p.id, y: p.y, temporary: true });
  }
  for (const r of drag?.radii ?? []) {
    const e = sketch.entities.find((x) => x.id === r.id);
    if (e?.type === 'circle') prims.push({ id: `@drag.r.${r.id}`, type: 'circle_radius', c_id: r.id, radius: r.radius, temporary: true });
    else if (e?.type === 'arc') prims.push({ id: `@drag.r.${r.id}`, type: 'arc_radius', a_id: r.id, radius: r.radius, temporary: true });
  }
  return prims;
}

/**
 * How much of the solver's memory a system takes, in unknowns plus equations (2026-10-30). planegcs is built with a fixed heap of 16 MiB that cannot grow
 * (`emscripten_resize_heap` aborts) and solves a system with dense matrices, so what it needs grows with the square of the system: one sketch of 150
 * dimensioned rectangles (1200 unknowns, 900 equations) aborted with `Aborted(OOM)` and left the module dead. Measured on one connected chain of points, the
 * largest that solved was 1046 + 522 (horizontal only) and 602 + 600 (with a distance on each link), both above 1200 in this measure.
 */
const UNKNOWNS: Partial<Record<Prim['type'], number>> = { point: 2, circle: 1, arc: 3, ellipse: 1 };
/**
 * Independent parts of a sketch are solved together only up to this size, under half the smallest system measured to abort; a sketch smaller than it is
 * solved in one system, exactly as before. One connected part larger than it is still solved whole: what the solver cannot hold it refuses (`SolverOverflow`).
 */
const BATCH_SIZE = 512;

/** The objects a primitive refers to: its points and curves, and those whose parameters it uses ({ o_id }). */
function refsOf(p: Prim): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(p)) {
    if (k === 'id') continue;
    if (k.endsWith('_id') && typeof v === 'string') out.push(v);
    else if (k.endsWith('_ids') && Array.isArray(v)) out.push(...(v as string[]));
    else if (v !== null && typeof v === 'object' && typeof (v as { o_id?: unknown }).o_id === 'string') out.push((v as { o_id: string }).o_id);
  }
  return out;
}

const GEOMETRY = new Set<Prim['type']>(['point', 'line', 'circle', 'arc', 'ellipse', 'bspline']);

interface Batch {
  prims: Prim[];
  /** Unknowns plus equations (see `UNKNOWNS`). */
  size: number;
}

/**
 * The system split into parts that share no unknown (2026-10-30). Fixed geometry (the origin, the axes, a pinned point, the helpers of a pattern) has no
 * unknown and joins nothing; `close` adds it to the ids of a part that refers to it, so that the part can be solved on its own.
 */
function split(prims: Prim[]): { parts: Map<string, { ids: string[]; size: number }>; close: (ids: Set<string>) => Set<string> } {
  const byId = new Map(prims.map((p) => [p.id, p]));
  const fixed = (id: string): boolean => {
    const p = byId.get(id);
    if (!p) return true;
    if (p.type === 'point') return p.fixed === true;
    if (p.type === 'line') return fixed(p.p1_id) && fixed(p.p2_id);
    return false;
  };
  const parent = new Map<string, string>();
  const find = (id: string): string => {
    let root = id;
    while (parent.get(root) !== root) root = parent.get(root)!;
    while (id !== root) {
      const next = parent.get(id)!;
      parent.set(id, root);
      id = next;
    }
    return root;
  };
  /** The free objects a primitive ties together: a curve with its points, a relation with what it relates. */
  const free = (p: Prim): string[] => [...(GEOMETRY.has(p.type) ? [p.id] : []), ...refsOf(p)].filter((id) => !fixed(id));
  for (const p of prims) if (GEOMETRY.has(p.type) && !fixed(p.id)) parent.set(p.id, p.id);
  for (const p of prims) {
    const ids = free(p).filter((id) => parent.has(id));
    for (const id of ids.slice(1)) {
      const [a, b] = [find(ids[0]!), find(id)];
      if (a !== b) parent.set(b, a);
    }
  }
  // each part: its size and its primitives; the relations on fixed geometry only (they have no unknown) make a part of their own
  const parts = new Map<string, { ids: string[]; size: number }>();
  const LOOSE = '';
  for (const p of prims) {
    if (GEOMETRY.has(p.type) && fixed(p.id)) continue;
    const first = free(p).find((id) => parent.has(id));
    const key = first === undefined ? LOOSE : find(first);
    let part = parts.get(key);
    if (!part) parts.set(key, (part = { ids: [], size: 0 }));
    part.ids.push(p.id);
    part.size += GEOMETRY.has(p.type) ? (UNKNOWNS[p.type] ?? 0) : 1;
  }
  const close = (ids: Set<string>): Set<string> => {
    // with the fixed geometry the part refers to, and what that refers to (an axis and its two points)
    const need = [...ids];
    for (let i = 0; i < need.length; i++) {
      for (const id of refsOf(byId.get(need[i]!)!)) {
        if (!ids.has(id) && byId.has(id)) {
          ids.add(id);
          need.push(id);
        }
      }
    }
    return ids;
  };
  return { parts, close };
}

/**
 * The parts of `split` put back together into batches of up to `BATCH_SIZE`. Parts that share no unknown do not change each other's answer, so solving them
 * apart is the same sketch; planegcs itself splits a system the same way, but only after it has built the dense matrices of the whole of it. The order of
 * the primitives is kept, and a system that fits in one batch is returned as it is.
 */
function batches(prims: Prim[]): Batch[] {
  const { parts, close } = split(prims);
  const total = [...parts.values()].reduce((n, part) => n + part.size, 0);
  if (total <= BATCH_SIZE) return [{ prims, size: total }];
  const groups: { ids: Set<string>; size: number }[] = [];
  for (const part of parts.values()) {
    const last = groups[groups.length - 1];
    if (last && last.size + part.size <= BATCH_SIZE) {
      part.ids.forEach((id) => last.ids.add(id));
      last.size += part.size;
    } else groups.push({ ids: new Set(part.ids), size: part.size });
  }
  return groups.map(({ ids, size }) => {
    close(ids);
    return { prims: prims.filter((p) => ids.has(p.id)), size };
  });
}

/**
 * A planegcs module, as `make_gcs_wrapper` makes it, except that its out-of-memory abort is not printed (2026-10-30): the module prints `Aborted(OOM)` with
 * `console.error` and then throws a `RuntimeError` with the same text, which `runBatch` turns into the refusal the user sees. Anything else it prints is
 * printed as before.
 */
/**
 * The solver's fixed heap, in 64 KiB pages (2026-11-13). planegcs 1.2.0 is built with a memory of 256 pages (16 MiB) as both its initial and its maximum
 * size, and its `emscripten_resize_heap` aborts; but its allocator takes the heap up to the memory's actual size, so a memory declared larger is a larger
 * heap with no rebuild. Measured on a closed chain of arcs, fully defined (7 unknowns and 7 equations an arc), each on a fresh module: 16 MiB held 94
 * arcs, 24 MiB 126, 32 MiB 151, 64 MiB 225. At 16 MiB a spline outline recognized as 82 arcs (ADR 0243) did not fit once defined (nightly #189/#194/#198).
 * 32 MiB is the size taken: twice the arcs of the shipped heap for 16 MiB more a module (a worker keeps two, `PlaneGcsSolver.spare`).
 */
export const SOLVER_HEAP_PAGES = 512;
const SHIPPED_PAGES = 256;

/**
 * The largest system, in `sketchSystemSize`'s measure, a caller that makes sketches of its own (feature recognition) sends the solver at `SOLVER_HEAP_PAGES`
 * (2026-11-13). The measure counts a relation as one whatever its equations, so what aborts depends on the shape as well: recognized closed splines of
 * 82–158 arcs, each on a fresh solver, solved their base sketch up to 1422 and failed from 1143 (127 arcs) up, both ways in between; fully defined
 * they held up to 1056 (96 arcs). 1100 is under the smallest failure seen.
 */
export const SOLVER_SAFE_SIZE = 1100;

/**
 * The largest connected part of a sketch in the solver's own measure (unknowns plus equations, `UNKNOWNS`, the one `batches` and the overflow refusal use),
 * worked out without solving: for a caller to refuse a sketch of its own making before it is tried (each abort uses up a module).
 */
export function sketchSystemSize(sketch: SketchFeature): number {
  const { parts } = split(toPrimitives(sketch, startValues(undefined)));
  return Math.max(0, ...[...parts.values()].map((p) => p.size));
}

/** The module's bytes with its memory declared `SOLVER_HEAP_PAGES` pages, both initial and maximum. Refuses a module not laid out as the one measured. */
export function withHeap(bytes: Uint8Array, pages = SOLVER_HEAP_PAGES): Uint8Array<ArrayBuffer> {
  if (!(Number.isInteger(pages) && pages >= SHIPPED_PAGES && pages % 128 === 0 && pages < 128 * 128)) throw new Error(`solver heap of ${pages} pages: a multiple of 128 from ${SHIPPED_PAGES}`);
  const out = new Uint8Array(bytes);
  const leb = (at: number): [number, number] => {
    let n = 0;
    let shift = 0;
    let i = at;
    for (;;) {
      const c = out[i++]!;
      n |= (c & 127) << shift;
      shift += 7;
      if (!(c & 128)) return [n, i];
    }
  };
  let i = 8;
  while (i < out.length) {
    const id = out[i++]!;
    const [size, body] = leb(i);
    if (id === 5) {
      // one memory, with a maximum, of 256 pages both (two bytes each as LEB128); a page count that is a multiple of 128 is two bytes as well
      const shipped = [1, 1, 0x80, SHIPPED_PAGES >> 7];
      if (size !== 6 || shipped.some((b, k) => out[body + k] !== b) || out[body + 4] !== 0x80 || out[body + 5] !== SHIPPED_PAGES >> 7) throw new Error('planegcs.wasm: its memory is not the one measured (256 pages)');
      out[body + 3] = pages >> 7;
      out[body + 5] = pages >> 7;
      return out;
    }
    i = body + size;
  }
  throw new Error('planegcs.wasm: no memory section');
}

/** The module's bytes: from `wasmUrl` when given (the app's workers), else the package's own file (Node, as planegcs itself finds it). */
async function wasmBytes(wasmUrl?: string): Promise<Uint8Array> {
  if (wasmUrl) return new Uint8Array(await (await fetch(wasmUrl)).arrayBuffer());
  const { createRequire } = await import('node:module');
  const { readFile } = await import('node:fs/promises');
  return new Uint8Array(await readFile(createRequire(import.meta.url).resolve('@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm')));
}

let heapBytes: Promise<Uint8Array> | null = null;
const heapUrl = { url: undefined as string | undefined };

async function loadModule(wasmUrl?: string): Promise<GcsWrapper> {
  if (!heapBytes || heapUrl.url !== wasmUrl) {
    heapUrl.url = wasmUrl;
    heapBytes = wasmBytes(wasmUrl).then((b) => {
      try {
        return withHeap(b);
      } catch (e) {
        // a planegcs other than the one measured (a user's own build, which the LGPL lets them put in) keeps the memory it declares; said once
        console.warn(`planegcs: solver heap left as the module declares it (${(e as Error).message})`);
        return b;
      }
    });
    // a fetch that failed is asked again next time, not kept
    heapBytes.catch(() => {
      heapBytes = null;
    });
  }
  const bytes = await heapBytes;
  const module = await init_planegcs_module({
    wasmBinary: bytes,
    printErr: (text: string) => {
      if (text !== 'Aborted(OOM)') console.error(text);
    },
  } as Parameters<typeof init_planegcs_module>[0]);
  return new GcsWrapper(new module.GcsSystem(), module);
}

/** For each primitive of a part of `split`: the ids of its whole part, with the fixed geometry it refers to (one set shared by the part). */
function partsOf(prims: Prim[]): Map<string, ReadonlySet<string>> {
  const { parts, close } = split(prims);
  const out = new Map<string, ReadonlySet<string>>();
  for (const part of parts.values()) {
    const ids = close(new Set(part.ids));
    for (const id of part.ids) out.set(id, ids);
  }
  return out;
}

const baseId = (gcsId: string) => gcsId.split('#')[0]!;
const unique = (ids: (string | undefined)[]) =>
  [...new Set(ids.filter((id): id is string => typeof id === 'string').map(baseId))].filter((id) => id !== SKETCH_ORIGIN && !id.startsWith('@'));

/**
 * The solver's numbers put on a fine binary grid (B3.1): planegcs orders its parameters by where they are in memory, so the same sketch comes out
 * differing in the last digits from one solve to the next — enough to change whether OCCT takes two faces for one, and so their names (B1 of
 * 2026-10-14); a rebuild also starts from a fresh solver (`PlaneGcsSolver.fresh`). On the grid what is equal is equal: lengths to 1e-10 mm (a thousandth of the kernel's tolerance), angles to 1e-12 rad; a decimal grid,
 * so what was typed (12.4) comes back as typed, and −0 is 0. A value near a grid line can still fall either side.
 */
const LENGTH_GRID = 1e10;
const ANGLE_GRID = 1e12;
const canon = (v: number, grid: number) => Math.round(v * grid) / grid + 0;

/** The primitives as a solve left them, by id: solved, or where they started when it did not get there. */
type Values = Map<string, Prim>;

/** Where the primitives start: planegcs keeps what it is given and copies what it solves, so these are untouched by a solve. */
const startValuesOf = (prims: Prim[]): Values => new Map(prims.map((p) => [p.id, p]));

function readGeometry(values: Values, sketch: SketchFeature): Map<Id, SolvedGeometry> {
  const out = new Map<Id, SolvedGeometry>();
  const get = <T extends Prim['type']>(id: Id, type: T): Extract<Prim, { type: T }> => {
    const p = values.get(id);
    if (p?.type !== type) throw new Error(`sketch object ${id} is not a sketch ${type}`);
    return p as Extract<Prim, { type: T }>;
  };
  const pt = (id: Id): [number, number] => {
    const p = get(id, 'point');
    return [canon(p.x, LENGTH_GRID), canon(p.y, LENGTH_GRID)];
  };
  for (const e of sketch.entities) {
    const construction = e.construction ?? false;
    switch (e.type) {
      case 'point':
        out.set(e.id, { type: 'point', p: pt(e.id) });
        break;
      case 'line':
        out.set(e.id, { type: 'line', a: pt(e.p1), b: pt(e.p2), p1: e.p1, p2: e.p2, construction });
        break;
      case 'circle': {
        const c = get(e.id, 'circle');
        out.set(e.id, { type: 'circle', c: pt(e.center), r: canon(c.radius, LENGTH_GRID), center: e.center, construction });
        break;
      }
      case 'arc': {
        const a = get(e.id, 'arc');
        out.set(e.id, { type: 'arc', c: pt(e.center), r: canon(a.radius, LENGTH_GRID), a0: canon(a.start_angle, ANGLE_GRID), a1: canon(a.end_angle, ANGLE_GRID), center: e.center, start: e.start, end: e.end, construction });
        break;
      }
      case 'ellipse': {
        const c = pt(e.center);
        const major = pt(e.major);
        const dx = major[0] - c[0];
        const dy = major[1] - c[1];
        const a = Math.hypot(dx, dy);
        const primitive=values.get(e.id);
        const b = canon(primitive?.type==='ellipse'?primitive.radmin:e.minorRadius, LENGTH_GRID);
        const angle = canon(Math.atan2(dy, dx), ANGLE_GRID);
        out.set(e.id, {
          type: 'ellipse',
          c,
          major,
          majorRadius: canon(a, LENGTH_GRID),
          minorRadius: b,
          angle,
          center: e.center,
          majorId: e.major,
          construction,
        });
        break;
      }
      case 'spline': {
        const pts = e.points.map((pid) => pt(pid));
        out.set(e.id, {
          type: 'spline',
          ...(e.bezier?{bezier:true}:{}),
          ...(e.nurbs?{nurbs:e.nurbs}:{}),
          points: pts,
          closed: e.closed ?? false,
          pointIds: e.points,
          construction,
        });
        break;
      }
      case 'offsetCurve':
        break; // below, once its spline is there
      case 'text': {
        const at = pt(e.at);
        out.set(e.id, {
          type: 'text',
          at,
          atId: e.at,
          text: e.text,
          size: canon(e.size, LENGTH_GRID),
          angle: canon(e.angle ?? 0, ANGLE_GRID),
          align: e.align ?? 'left',
          bold: e.bold ?? false,
          italic: e.italic ?? false,
          font: e.font,
          construction,
        });
        break;
      }
    }
  }
  for (const e of sketch.entities) {
    if (e.type !== 'offsetCurve') continue;
    const g = offsetGeometry(e, sketch, out);
    if (!('problem' in g)) out.set(e.id, g);
  }
  return out;
}

/** A connected part of a sketch larger than the solver's fixed heap holds (see `UNKNOWNS`): refused with this, not left to abort. */
class SolverOverflow extends Error {}
/** No solver module to solve with: the one in use aborted and the one loading in its place is not there yet (`PlaneGcsSolver.ready`). */
class SolverUnavailable extends Error {}

/** What a solve of a system gave, over all of its batches. */
interface Run {
  ok: boolean;
  conflicting: string[];
  redundant: string[];
  dof: number;
  values: Values;
}

/** Sketch solver backed by FreeCAD's PlaneGCS (LGPL) compiled to WASM. */
export class PlaneGcsSolver implements SketchSolver {
  /**
   * A module loaded ahead (2026-10-30). A module that aborts is dead: its memory is left as it was at the abort, and a call into it can do anything. A
   * solve is synchronous and loading a module is not, so the spare is put in its place at once, and another is loaded behind it.
   */
  private spare: GcsWrapper | null = null;
  private loading: Promise<void> | null = null;
  private loadError: unknown = null;
  /** The smallest batch the solver aborted on: one as large is refused before it is tried, so that a second one, in the same rebuild, does not use up the spare. */
  private overflow = Infinity;

  private constructor(
    private w: GcsWrapper | null,
    private readonly wasmUrl?: string,
  ) {}

  static async create(wasmUrl?: string): Promise<PlaneGcsSolver> {
    const [w, spare] = await Promise.all([loadModule(wasmUrl), loadModule(wasmUrl)]);
    const solver = new PlaneGcsSolver(w, wasmUrl);
    solver.spare = spare;
    return solver;
  }

  /**
   * Starts again from a solver just loaded (B3.1). planegcs orders its parameters by where they are in its memory, so what it has solved before
   * moves the last digits of the next answer by up to its convergence threshold (1e-10) — more than the grid of `canon` can hide. A rebuild that
   * begins with this solves every sketch from the same memory, and so gets the same numbers for the same document every time. About 4 ms.
   */
  async fresh(): Promise<void> {
    const next = await loadModule(this.wasmUrl);
    const old = this.w;
    this.w = next;
    old?.destroy_gcs_module();
    await this.ready();
  }

  /** Waits until a module and a spare are loaded again after an abort; at once when nothing aborted. */
  async ready(): Promise<void> {
    while (!this.w || !this.spare) {
      this.reload();
      await this.loading;
      const failed = this.loadError;
      this.loadError = null;
      if (failed) throw failed;
    }
  }

  /** True while the solver has a module to solve with (false only between an abort with no spare and `ready`). */
  get available(): boolean {
    return this.w !== null;
  }

  /** Loads a module for what is missing: the one in use, else the spare. A failure is kept for `ready` to throw (no one may be waiting). */
  private reload(): void {
    this.loading ??= loadModule(this.wasmUrl).then(
      (next) => {
        this.loading = null;
        if (!this.w) this.w = next;
        else if (!this.spare) this.spare = next;
        else next.destroy_gcs_module();
      },
      (e: unknown) => {
        this.loading = null;
        this.loadError = e;
      },
    );
  }

  /** Loads one batch and solves it, adding what it gives to `into`. A module that aborts is replaced (see `spare`) and never called again. */
  private runBatch(batch: Batch, into: Run): void {
    if (batch.size >= this.overflow) throw new SolverOverflow(t('regen.sketchTooLarge', { size: batch.size }));
    const w = this.w;
    if (!w) throw new SolverUnavailable(t('regen.solverReloading'));
    try {
      w.clear_data();
      w.push_primitives_and_params(batch.prims);
      let result = w.solve(Algorithm.DogLeg);
      if (result !== SolveStatus.Success && result !== SolveStatus.Converged) {
        result = w.solve(Algorithm.LevenbergMarquardt);
      }
      const ok = result === SolveStatus.Success || result === SolveStatus.Converged;
      if (ok) w.apply_solution();
      into.ok &&= ok;
      into.conflicting.push(...w.get_gcs_conflicting_constraints());
      into.redundant.push(...w.get_gcs_redundant_constraints());
      into.dof += w.gcs.dof();
      for (const p of w.sketch_index.get_primitives()) into.values.set(p.id, p);
    } catch (e) {
      if (!(e instanceof WebAssembly.RuntimeError)) throw e;
      this.w = this.spare;
      this.spare = null;
      this.reload();
      if (!/\bOOM\b/.test(e.message)) throw e;
      this.overflow = Math.min(this.overflow, batch.size);
      throw new SolverOverflow(t('regen.sketchTooLarge', { size: batch.size }));
    }
  }

  /**
   * Solves a system batch by batch (see `batches`); `ok` when every batch converged (each solution is then applied). When one did not, every value is where
   * it started, as for a system solved whole.
   */
  private run(prims: Prim[]): Run {
    const out: Run = { ok: true, conflicting: [], redundant: [], dof: 0, values: new Map() };
    for (const batch of batches(prims)) this.runBatch(batch, out);
    if (!out.ok) out.values = startValuesOf(prims);
    return out;
  }

  solve(sketch: SketchFeature, options: SolveOptions = {}): SolvedSketch {
    const begin: Start = { ...startValues(options.initial), dragged: new Map((options.drag?.points ?? []).map((p) => [p.id, [p.x, p.y]])) };
    let prims: Prim[];
    try {
      prims = toPrimitives(sketch, begin);
    } catch (e) {
      return { geometry: new Map(), status: 'failed', dof: 0, conflicting: [], redundant: [], message: (e as Error).message };
    }
    try {
      return this.solveMapped(sketch, options, begin, prims);
    } catch (e) {
      // too large for the solver, or no solver while one loads: refused, where it was stored (as for any solve that does not get there)
      if (!(e instanceof SolverOverflow || e instanceof SolverUnavailable)) throw e;
      return { geometry: readGeometry(startValuesOf(prims), sketch), status: 'failed', dof: 0, conflicting: [], redundant: [], message: e.message, tooLarge: true };
    }
  }

  private solveMapped(sketch: SketchFeature, options: SolveOptions, begin: Start, plain: Prim[], held = false): SolvedSketch {
    // `held`: smooth tangencies are solved with their direction
    const as = (list: Prim[]) => (held ? directed(sketch, list) : list), prims = as(plain);
    const pull = dragPrimitives(sketch, options.drag);
    let run = this.run([...prims, ...pull]);
    let ok = run.ok;
    // curves that meet with equal curvature only because they turn back on each other, or because one shrank to a point, are no answer; the handles of splines joined at both ends are tried at other lengths
    let broken = ok ? brokenJoin(sketch.constraints, readGeometry(run.values, sketch)) : null;
    if ((!ok || broken) && run.conflicting.length + run.redundant.length === 0) for (const start of otherHandles(sketch, begin)) {
      const again = this.run([...as(toPrimitives(sketch, start)), ...pull]);
      if (!again.ok || brokenJoin(sketch.constraints, readGeometry(again.values, sketch))) continue;
      [run, ok, broken] = [again, true, null];
      break;
    }
    if (broken) return { geometry: readGeometry(startValuesOf(prims), sketch), status: 'failed', dof: 0, conflicting: [], redundant: [], message: t(broken === 'gone' ? 'sketch.curvatureGone' : 'sketch.curvatureFolded') };
    let answer: Map<Id, SolvedGeometry> | null = null;
    // nor is an arc or a circle shrunk to a point: it is held at the radius it had, or one near it; the freedoms are then those of the sketch without the hold
    const radii = startRadii(sketch, begin), rounds = ok ? lostRounds(readGeometry(run.values, sketch), radii) : [];
    if (rounds.length > 0) {
      for (const share of RADIUS_TRIES) {
        const held = this.run([...prims, ...pull, ...rounds.map((id): Prim => ({ id: `@keep:${id}`, type: 'equal', param1: { o_id: id, prop: 'radius' }, param2: radii.get(id)! * share }))]);
        if (!held.ok || held.conflicting.length + held.redundant.length > 0) continue;
        const placed = readGeometry(held.values, sketch);
        if (lostRounds(placed, radii).length > 0 || brokenJoin(sketch.constraints, placed) || lostLines(placed, lineLengths(sketch, begin)).length > 0) continue;
        run = this.run(as(toPrimitives(sketch, startOf(placed))));
        answer = placed;
        break;
      }
      if (!answer) return { geometry: readGeometry(startValuesOf(prims), sketch), status: 'failed', dof: 0, conflicting: [], redundant: [], message: t('regen.roundCollapsed', { names: rounds.join(', ') }), collapsed: rounds };
    }
    // a line the relations shrank to a point is not a solution (ADR 0211): the solve is made again with each such line held at the length it had, which
    // makes the relations turn it or move it; then the sketch is solved once more as it is, from where that left it, for its own freedoms and conflicts
    const before = lineLengths(sketch, begin);
    let lost = ok && !answer ? lostLines(readGeometry(run.values, sketch), before) : [];
    if (lost.length > 0) {
      const lines = new Map(sketch.entities.flatMap((e): [Id, Extract<SketchEntity, { type: 'line' }>][] => (e.type === 'line' ? [[e.id, e]] : [])));
      // every line that has a length is held at it: held only the lost one, the relation is met by shrinking another instead. A line whose length the
      // sketch itself decides (a dimension) refuses the hold, and the hold is let go of for that one
      let holds = [...before].filter(([, length]) => length > HAD_LENGTH).map(([id]) => id);
      // a line that is horizontal and is to be made vertical, or two that are parallel and are to be made perpendicular, have, where they are, one direction
      // for the held length and for the relation: the solver takes the two for a conflict. Each held line is turned a little about its first end (its length
      // is the same) so that the start is not that point
      const nudged: Start = { points: new Map(begin.points), radii: new Map(begin.radii) };
      const stored = new Map(sketch.entities.flatMap((e): [Id, [number, number]][] => (e.type === 'point' ? [[e.id, begin.points.get(e.id) ?? [e.x, e.y]]] : [])));
      holds.forEach((id, i) => {
        const line = lines.get(id)!;
        const a = nudged.points.get(line.p1) ?? stored.get(line.p1)!;
        const b = nudged.points.get(line.p2) ?? stored.get(line.p2)!;
        // not by the same angle for every line: two that were parallel would still be
        const turn = NUDGE * (1 + (i % 7));
        const [c, s] = [Math.cos(turn), Math.sin(turn)];
        nudged.points.set(line.p2, [a[0] + (b[0] - a[0]) * c - (b[1] - a[1]) * s, a[1] + (b[0] - a[0]) * s + (b[1] - a[1]) * c]);
      });
      const start = as(toPrimitives(sketch, nudged));
      let placed: Map<Id, SolvedGeometry> | null = null;
      for (let round = 0, rounds = holds.length + 1; round < rounds && holds.length > 0 && !placed; round++) {
        const keep: Prim[] = holds.map((id) => ({ id: `@keep:${id}`, type: 'p2p_distance', p1_id: lines.get(id)!.p1, p2_id: lines.get(id)!.p2, distance: before.get(id)! }));
        const held = this.run([...start, ...pull, ...keep]);
        const refused = [...held.conflicting, ...held.redundant].filter((id) => id.startsWith('@keep:')).map((id) => id.slice('@keep:'.length));
        if (held.ok && refused.length === 0) placed = readGeometry(held.values, sketch);
        else if (refused.length === 0) break; // not the holds: the solver did not get there
        else {
          // one at a time: the solver names every hold that is in the conflict, and letting go of all of them leaves nothing held. The line that was lost is
          // the last to be let go of
          const let_go = refused.find((id) => !lost.includes(id)) ?? refused[0]!;
          holds = holds.filter((id) => id !== let_go);
        }
      }
      if (placed && lostLines(placed, before).length === 0) {
        // the freedoms and conflicts are those of the sketch as it is, without the holds; the answer is the held one, which meets all of it: solved again
        // from there, a sketch that leaves the length free (two lines made one) slides along it
        run = this.run(as(toPrimitives(sketch, startOf(placed))));
        ok = true;
        answer = placed;
        lost = [];
      }
      if (lost.length > 0) {
        // refused: the sketch is shown where it was stored (as for any solve that does not get there), not as solved and not as nothing
        const names = lost.join(', ');
        return { geometry: readGeometry(startValuesOf(prims), sketch), status: 'failed', dof: 0, conflicting: [], redundant: [], message: t('regen.sketchCollapsed', { names }), collapsed: lost };
      }
    }
    const conflicting = unique(run.conflicting);
    const redundant = unique(run.redundant);
    const dof = run.dof;
    let status: SketchStatus;
    if (conflicting.length > 0 || redundant.length > 0) status = 'over';
    else if (!ok) status = 'failed';
    else status = dof === 0 ? 'fully' : 'under';
    const result: SolvedSketch = {
      geometry: answer ?? readGeometry(run.values, sketch),
      status,
      dof,
      conflicting,
      redundant,
      ...(ok ? {} : { message: t('regen.sketchUnsolved') }),
    };
    for(const g of result.geometry.values())if(g.type==='spline'&&g.bezier&&(!(Math.hypot(g.points[1]![0]-g.points[0]![0],g.points[1]![1]-g.points[0]![1])>1e-8)||!(Math.hypot(g.points[g.points.length-1]![0]-g.points[g.points.length-2]![0],g.points[g.points.length-1]![1]-g.points[g.points.length-2]![1])>1e-8))){result.status='failed';result.message=t('sketch.bezierInvalid');}
    for (const e of sketch.entities) {
      if (e.type !== 'offsetCurve' || result.geometry.has(e.id) || !ok) continue;
      const g = offsetGeometry(e, sketch, result.geometry);
      if ('problem' in g) { result.status = 'failed'; result.message = offsetProblemText(g.problem); }
    }
    // curves that ran on into each other and now turn back at the join: solved again with the direction said; kept as it is when that leads nowhere (ADR 0318)
    if (!held && (status === 'fully' || status === 'under') && turnedBack(sketch.constraints, result.geometry)) {
      const again = this.solveMapped(sketch, options, begin, plain, true);
      if (again.status === 'fully' || again.status === 'under') return again;
    }
    if (options.analyze) Object.assign(result, this.analyzeApart(sketch, result, ok));
    return result;
  }

  /**
   * `analyze` on the spare module, not on the one the sketch is solved with (2026-10-30). planegcs's answer to an under-defined sketch depends on what its
   * module solved before (see `fresh`), so probes run on that module moved the next answer: when the probes became one part each instead of the whole
   * sketch, two lines made one by a parallel came out 0.55 shorter than before. What the analysis solves now leaves the solves of the sketch as they were.
   * A probe that aborts takes the spare only; the module in use is untouched, and a spare is loaded again.
   */
  private analyzeApart(sketch: SketchFeature, base: SolvedSketch, ok: boolean): ReturnType<PlaneGcsSolver['analyze']> {
    const main = this.w;
    const spare = this.spare;
    if (!spare) return this.analyze(sketch, base, ok); // none while one loads after an abort: on the module in use, as before
    this.w = spare;
    this.spare = null;
    try {
      return this.analyze(sketch, base, ok);
    } finally {
      // the spare back in its place, or, if a probe aborted it, the one `runBatch` began to load
      const used = this.w;
      this.w = main;
      this.spare = used;
      if (!used) this.reload();
    }
  }

  /**
   * Per-entity definition (C1.31). A point is fully defined when pinning it where it is does not
   * change the sketch's degrees of freedom: then no remaining freedom can move it. This is an exact
   * rank computation by the solver, one extra solve per point, not a heuristic. How many it takes away is how many directions the
   * point can still move in (EntityFreedom).
   */
  private analyze(sketch: SketchFeature, base: SolvedSketch, ok: boolean): { entityStatus: Map<Id, EntityStatus>; entityFreedom: Map<Id, EntityFreedom> } {
    const over = new Set<Id>();
    for (const c of sketch.constraints) {
      if (base.conflicting.includes(c.id) || base.redundant.includes(c.id)) for (const r of constraintRefs(c)) over.add(r);
    }

    const solved: Start = { points: new Map(), radii: new Map() };
    for (const [id, g] of base.geometry) {
      if (g.type === 'point') solved.points.set(id, g.p);
      else if (g.type === 'circle') solved.radii.set(id, g.r);
    }
    const allFixed = ok && base.dof === 0;
    const pointCount = sketch.entities.filter((e) => e.type === 'point').length;
    const circleCount = sketch.entities.filter((e) => e.type === 'circle').length;
    const allFree =
      ok &&
      base.conflicting.length === 0 &&
      base.redundant.length === 0 &&
      sketch.constraints.every((c) => 'driving' in c && c.driving === false) &&
      sketch.entities.every((e) => (e.type === 'point' || e.type === 'line' || e.type === 'circle') && !modelRefOf(e)) &&
      base.dof === 2 * pointCount + circleCount;
    // a pin takes freedoms only from its own part (parts share no unknown, see `split`): each probe solves that part alone, not the whole sketch again, which
    // made the analysis grow with the square of the sketch (2026-10-30: 150 rectangles, 600 probes of the whole, took 31 s)
    const unpinned = toPrimitives(sketch, solved);
    const known = new Set(unpinned.map((p) => p.id));
    const partOf = partsOf(unpinned);
    const partDof = new Map<ReadonlySet<string>, number | null>();
    /** Degrees of freedom the pin of `at` takes away; null when the pinned system did not converge. */
    const probe = (prims: Prim[], at: Id): number | null => {
      const part = partOf.get(at);
      if (!part) {
        const r = this.run(prims);
        return r.ok ? base.dof - r.dof : null;
      }
      let before = partDof.get(part);
      if (before === undefined) {
        const r = this.run(unpinned.filter((p) => part.has(p.id)));
        partDof.set(part, (before = r.ok ? r.dof : null));
      }
      // the part, pinned, and what the probe adds to it
      const r = this.run(prims.filter((p) => part.has(p.id) || !known.has(p.id)));
      return r.ok && before !== null ? before - r.dof : null;
    };
    const points = new Map<Id, number | null>();
    const pointFreedom = (id: Id): number | null => {
      if (allFixed) return 0;
      if (allFree) return 2;
      if (!ok) return null;
      let v = points.get(id);
      if (v === undefined) {
        v = probe(toPrimitives(sketch, solved, new Set([id])), id);
        points.set(id, v);
      }
      return v;
    };
    const radiusFixed = (id: Id): boolean => {
      if (allFixed) return true;
      if (allFree) return false;
      if (!ok) return false;
      return probe([...toPrimitives(sketch, solved), { id: '@probe.r', type: 'circle_radius', c_id: id, radius: solved.radii.get(id) ?? 1 }], id) === 0;
    };

    const status = new Map<Id, EntityStatus>();
    const freedom = new Map<Id, EntityFreedom>();
    for (const e of sketch.entities) {
      const pts = e.type === 'point' ? [e.id] : entityPoints(e);
      if (over.has(e.id) || pts.some((p) => over.has(p))) {
        status.set(e.id, 'over');
        continue;
      }
      const free = pts.map((id) => ({ id, dof: pointFreedom(id) })).filter((p) => p.dof !== 0);
      const radius = e.type === 'circle' && !radiusFixed(e.id);
      const fully = free.length === 0 && !radius;
      status.set(e.id, fully ? 'fully' : 'under');
      if (!fully) freedom.set(e.id, { points: free, radius });
    }
    return { entityStatus: status, entityFreedom: freedom };
  }
}
