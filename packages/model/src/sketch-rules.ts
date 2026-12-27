import { t } from '@3db/i18n';
import type { Id } from './ids';
import { isSketchAxis, SKETCH_ORIGIN, type PartDoc, type Ref, type SketchConstraint, type SketchEntity, type SketchFeature, type SketchPatternGroup, type SketchPatternSlot, type SketchPatternSpec } from './schema';

/**
 * Structural rules of a sketch (B1.2): which entities a relation or dimension may reference, and
 * what disappears together when something is deleted. Commands use these rules so an invalid
 * sketch can never enter the document; the solver only has to map a valid one.
 */

export type EntityKind = SketchEntity['type'];
/** `axis`: one of the sketch's two axes (ADR 0170), an infinite line through the origin that never moves. */
type RefKind = EntityKind | 'origin' | 'axis';

const POINT: RefKind[] = ['point', 'origin'];
const LINE: RefKind[] = ['line'];
/** A line, or a sketch axis where a fixed infinite line means something. */
const LINE_OR_AXIS: RefKind[] = ['line', 'axis'];
const RADIAL: RefKind[] = ['circle', 'arc'];
const CURVE: RefKind[] = ['line', 'circle', 'arc'];
const CURVE_OR_AXIS: RefKind[] = ['line', 'circle', 'arc', 'axis'];
/** Points, or circles/arcs measured from their centers (as SolidWorks does). */
const ANCHOR: RefKind[] = ['point', 'origin', 'circle', 'arc'];
const ANY: RefKind[] = ['point', 'origin', 'line', 'circle', 'arc', 'axis'];
/** Measured on their own, with no second reference: a line's length, how far an offset lies from its spline (ADR 0315). */
const ALONE: RefKind[] = ['line', 'offsetCurve'];

const REF_FIELDS = ['a', 'b', 'point', 'line', 'curve', 'axis', 'circle', 'entity'] as const;
type RefField = (typeof REF_FIELDS)[number];

/** Constraint types whose second reference is optional (one entity, or a pair). */
const OPTIONAL_B = new Set<SketchConstraint['type']>(['distance', 'horizontal', 'vertical']);

const RULES: { [T in SketchConstraint['type']]: Partial<Record<RefField, RefKind[]>> } = {
  coincident: { a: POINT, b: POINT },
  horizontal: { a: ['line', 'point', 'origin'], b: POINT },
  vertical: { a: ['line', 'point', 'origin'], b: POINT },
  collinear: { a: LINE_OR_AXIS, b: LINE_OR_AXIS },
  parallel: { a: LINE_OR_AXIS, b: LINE_OR_AXIS },
  perpendicular: { a: LINE_OR_AXIS, b: LINE_OR_AXIS },
  tangent: { a: [...CURVE_OR_AXIS,'ellipse'], b: [...CURVE_OR_AXIS,'ellipse'] },
  tangentExternal:{a:RADIAL,b:RADIAL},
  tangentInternal:{a:RADIAL,b:RADIAL},
  endpointTangent:{a:['line','arc','spline'],b:['line','arc','spline']},
  endpointCurvature:{a:['line','arc','spline'],b:['line','arc','spline']},
  concentric: { a: RADIAL, b: RADIAL },
  coradial: { a: RADIAL, b: RADIAL },
  intersection: { point: POINT, a: CURVE_OR_AXIS, b: CURVE_OR_AXIS },
  patternPoint: {a:POINT,b:POINT},
  equalCurvature: { a: RADIAL, b: RADIAL },
  symmetricEntity: {a:CURVE,b:CURVE,axis:LINE_OR_AXIS},
  symmetricEntityPoint: {a:CURVE,b:CURVE,point:POINT},
  symmetricPoint: { a: POINT, b: POINT, point: POINT },
  equal: { a: CURVE, b: CURVE },
  lengthRatio: {a:LINE,b:LINE},
  equalSpacing: {},
  ellipseAxes:{entity:['ellipse']},
  midpoint: { point: POINT, line: ['line', 'arc'] },
  pointOnCurve: { point: POINT, curve: [...CURVE_OR_AXIS,'ellipse'] },
  symmetric: { a: POINT, b: POINT, axis: LINE_OR_AXIS },
  fix: { point: ['point'] },
  block: { entity: CURVE },
  distance: { a: [...ANY, 'offsetCurve'], b: ANY },
  distanceX: { a: ANCHOR, b: ANCHOR },
  distanceY: { a: ANCHOR, b: ANCHOR },
  radius: { circle: RADIAL },
  diameter: { circle: RADIAL },
  arcLength: { circle: ['arc'] },
  angle: { a: LINE_OR_AXIS, b: LINE_OR_AXIS },
};

/** Ids a relation or dimension refers to. */
export function constraintRefs(c: SketchConstraint): Id[] {
  const out: Id[] = c.type==='equalSpacing' && Array.isArray(c.points) ? [...c.points] : [];
  for (const f of REF_FIELDS) {
    const v = (c as Partial<Record<RefField, Id>>)[f];
    if (v !== undefined) out.push(v);
  }
  return out;
}

/** The model element an entity follows (C1.18, ADR 0171): a point's pierce edge or vertex, a curve's edge; undefined for one of the sketch's own. */
export function modelRefOf(e: SketchEntity): Ref | undefined {
  if (e.type === 'point') return e.pierce ?? e.ref;
  return 'ref' in e ? e.ref : undefined;
}

/** Point ids an entity is built on. */
export function entityPoints(e: SketchEntity): Id[] {
  switch (e.type) {
    case 'point':
      return [];
    case 'line':
      return [e.p1, e.p2];
    case 'circle':
      return [e.center];
    case 'arc':
      return [e.center, e.start, e.end];
    case 'ellipse':
      return [e.center, e.major];
    case 'spline':
      return e.points;
    case 'offsetCurve':
      return e.end === undefined ? [e.start] : [e.start, e.end];
    case 'text':
      return [e.at];
  }
}

/** Every id in use in the document: features, and the entities and constraints inside sketches. */
export function idsInUse(doc: PartDoc): Id[] {
  const out: Id[] = [];
  for (const f of doc.features) {
    out.push(f.id);
    if (f.type === 'sketch') {
      for (const e of f.entities) out.push(e.id);
      for (const c of f.constraints) out.push(c.id);
      for (const p of f.pictures ?? []) out.push(p.id);
      for (const p of f.patterns ?? []) out.push(p.id);
    }
  }
  for (const b of doc.blobs) out.push(b.id);
  for (const v of doc.variables) out.push(v.id);
  return out;
}

const finite = (...xs: number[]) => xs.every(Number.isFinite);

/**
 * Checks a whole sketch: unique ids, entities built on existing points, every relation and
 * dimension referencing entities of an allowed kind. Returns the first problem, or null.
 */
export function sketchError(sketch: Pick<SketchFeature, 'entities' | 'constraints' | 'patterns'>): string | null {
  const kinds = new Map<Id, EntityKind>();
  for (const e of sketch.entities) {
    if (e.id === SKETCH_ORIGIN || isSketchAxis(e.id) || kinds.has(e.id)) return t('rules.dupEntity', { id: e.id });
    kinds.set(e.id, e.type);
  }
  const kindOf = (id: Id): RefKind | undefined => (id === SKETCH_ORIGIN ? 'origin' : isSketchAxis(id) ? 'axis' : kinds.get(id));
  const byId = new Map(sketch.entities.map((e) => [e.id, e]));

  for (const e of sketch.entities) {
    const pts = entityPoints(e);
    if (pts.some((p) => kinds.get(p) !== 'point')) return t('rules.missingPoint', { id: e.id });
    if (new Set(pts).size !== pts.length) return t('rules.dupEnd', { id: e.id });
    if (e.type === 'point' && !finite(e.x, e.y)) return t('cmd.pointCoordinateInvalid', { id: e.id });
    if (e.type === 'circle' && !(finite(e.radius) && e.radius > 0)) return t('cmd.radiusMustBePositive', { id: e.id });
    if (e.type === 'ellipse' && !(finite(e.minorRadius) && e.minorRadius > 0)) return t('cmd.radiusMustBePositive', { id: e.id });
    if (e.type === 'spline') {
      if(e.bezier!==undefined&&(typeof e.bezier!=='boolean'||e.bezier&&(e.closed||e.points.length<2||e.points.length>4)))return t('sketch.bezierInvalid');
      if(e.bezier){const pts=e.points.map(id=>byId.get(id));const distance=(a:SketchEntity|undefined,b:SketchEntity|undefined)=>a?.type==='point'&&b?.type==='point'?Math.hypot(a.x-b.x,a.y-b.y):0;if(!(distance(pts[0],pts[1])>1e-8&&distance(pts[pts.length-1],pts[pts.length-2])>1e-8))return t('sketch.bezierInvalid');}
      if (e.nurbs !== undefined && !nurbsValid(e.nurbs, e.points.length, e.bezier, e.closed)) return t('sketch.nurbsInvalid', { id: e.id });
      if (e.points.length < 2) return t('rules.splinePointsMin', { id: e.id });
      if (e.closed && e.points.length < 3) return t('rules.splineClosedMin', { id: e.id });
    }
    if (e.type === 'offsetCurve') {
      const source = byId.get(e.source);
      if (source?.type !== 'spline' || (e.side !== 1 && e.side !== -1) || (e.end === undefined) !== !!source.closed || pts.some((p) => source.points.includes(p))) return t('rules.offsetSource', { id: e.id });
    }
    if (e.type === 'text') {
      if (!e.text || typeof e.text !== 'string' || e.text.trim().length === 0) return t('rules.textEmpty', { id: e.id });
      if (!(finite(e.size) && e.size > 0)) return t('rules.textSizeInvalid', { id: e.id });
      if (e.angle !== undefined && !Number.isFinite(e.angle)) return t('rules.textAngleInvalid', { id: e.id });
    }
    // what an entity follows on the model (C1.18, ADR 0171): a point pierces an edge or is a vertex, never both; a curve follows an edge
    if (e.type === 'point') {
      if (e.pierce && e.ref) return t('rules.pointFollowsTwo', { id: e.id });
      if (e.pierce && e.pierce.kind !== 'edge' && e.pierce.kind !== 'sketch') return t('cmd.sketchRefMustBeEdge', { id: e.id });
      if (e.ref && e.ref.kind !== 'vertex' && e.ref.kind !== 'datum' && e.ref.kind !== 'sketch') return t('cmd.sketchPointRefMustBeVertex', { id: e.id });
    } else if ('ref' in e && e.ref) {
      // a line follows an edge, reference geometry or a line of an earlier sketch; a circle or an arc an edge or one of an earlier sketch (ADR 0172, 0175)
      if(e.ref.silhouette!==undefined && (e.ref.kind!=='face'||!Number.isInteger(e.ref.silhouette)||e.ref.silhouette<0))return t('cmd.sketchRefMustBeEdge',{id:e.id});
      const silhouette = e.ref.kind === 'face' && Number.isInteger(e.ref.silhouette) && e.ref.silhouette! >= 0;
      const ok = silhouette || e.ref.kind === 'edge' || (e.type === 'line' && e.ref.kind === 'datum') || (e.ref.kind === 'sketch' && (e.type === 'line' || e.type === 'circle' || e.type === 'arc'));
      if (!ok) return t('cmd.sketchRefMustBeEdge', { id: e.id });
    }
  }

  const auxiliary=sketch.constraints.reduce((n,c)=>n+(c.type==='equalSpacing'?4*Math.max(0,(c.points?.length??0)-2):c.type==='lengthRatio'?2:0),0);
  if(auxiliary>128)return t('sketch.constraintBudget');
  const seen = new Set<Id>(kinds.keys());
  for (const c of sketch.constraints) {
    if (c.id === SKETCH_ORIGIN || isSketchAxis(c.id) || seen.has(c.id)) return t('rules.dupId', { id: c.id });
    seen.add(c.id);
    const rule = RULES[c.type];
    if (!rule) return t('rules.unsupported', { type: (c as { type: string }).type });
    for (const field of REF_FIELDS) {
      const ref = (c as Partial<Record<RefField, Id>>)[field];
      const allowed = rule[field];
      if (ref === undefined) {
        if (allowed && !(field === 'b' && OPTIONAL_B.has(c.type))) return t('rules.missingRef', { id: c.id });
        continue;
      }
      if (!allowed) return t('rules.extraRef', { id: c.id });
      const k = kindOf(ref);
      if (!k || !allowed.includes(k)) return t('rules.badRef', { id: c.id, ref });
    }
    if(c.type==='patternPoint' && (!Array.isArray(c.center)||c.center.length!==2||!c.center.every(Number.isFinite)))return t('sketch.xformPointInvalid');
    if(c.type==='equalSpacing') {
      if(!Array.isArray(c.points)||c.points.length<3||c.points.length>32||Array.from(c.points).some(p=>!ANCHOR.includes(kindOf(p)!)))return t('sketch.spacingInvalid');
      const centers=c.points.map(p=>{const e=byId.get(p);return e?.type==='circle'||e?.type==='arc'?e.center:p;});
      if(new Set(centers).size!==centers.length)return t('sketch.spacingInvalid');
    }
    const refs = constraintRefs(c);
    if (new Set(refs).size !== refs.length) return t('rules.sameTwice', { id: c.id });
    const ks = refs.map(kindOf);
    // the two axes are always square to each other through the origin: any relation between them is redundant or conflicting
    if (ks.filter((k) => k === 'axis').length > 1) return t('rules.axisPair', { id: c.id });
    const straight = (k: RefKind | undefined) => k === 'line' || k === 'axis';
    if (c.type === 'tangent' && straight(ks[0]) && straight(ks[1])) return t('rules.tangentNeedsCurve');
    if(c.type==='tangent'&&(ks[0]==='ellipse'||ks[1]==='ellipse')&&!(ks.includes('line')||ks.includes('axis')))return t('sketch.ellipseTangentLine');
    if((c.type==='endpointTangent'||c.type==='endpointCurvature')&&[c.a,c.b].some(id=>{const e=byId.get(id);return e?.type==='spline'&&!e.bezier&&!e.nurbs;}))return t('sketch.bezierRequired');
    if (c.type === 'endpointCurvature') {
      if (!['start', 'end'].includes(c.aEnd) || !['start', 'end'].includes(c.bEnd)) return t('sketch.endpointInvalid');
      // a spline of two poles or of straight pieces has no curvature to match; and one of the two has to be a spline
      const splines = [c.a, c.b].flatMap((id) => { const e = byId.get(id); return e?.type === 'spline' ? [e] : []; });
      if (splines.length === 0 || splines.some((e) => e.points.length < 3 || (e.nurbs?.degree ?? 2) < 2)) return t('sketch.curvatureNeedsPoles');
    }
    if(c.type==='endpointTangent'&&(!['start','end'].includes(c.aEnd)||!['start','end'].includes(c.bEnd)||typeof c.opposed!=='boolean'||(c.smooth!==undefined&&c.smooth!==true)))return t('sketch.endpointInvalid');
    if(c.type==='symmetricEntity'||c.type==='symmetricEntityPoint'){
      if(ks[0]!==ks[1]||(c.reverse!==undefined&&typeof c.reverse!=='boolean'))return t('sketch.symmetryKinds');
      const a=byId.get(c.a)!,b=byId.get(c.b)!;
      if(entityPoints(a).some(p=>entityPoints(b).includes(p)))return t('sketch.symmetryShared');
      if(c.type==='symmetricEntity'&&[...entityPoints(a),...entityPoints(b)].some(p=>entityPoints(byId.get(c.axis)??{id:'',type:'point',x:0,y:0}).includes(p)))return t('sketch.symmetryShared');
      if(c.type==='symmetricEntityPoint'&&[...entityPoints(a),...entityPoints(b)].includes(c.point))return t('sketch.symmetryShared');
    }
    if (c.type === 'equal' && (ks[0] === 'line') !== (ks[1] === 'line')) return t('rules.equalKinds');
    if (c.type === 'distance' && (c.b === undefined ? !ALONE.includes(ks[0]!) : ks[0] === 'offsetCurve')) return t('rules.distanceLine');
    // the nearest or the farthest points (ADR 0183) are between a circle or an arc and a point, a line, or another circle or arc
    if (c.type === 'distance' && c.condition !== undefined) {
      const radial = (k: RefKind | undefined) => k === 'circle' || k === 'arc';
      const other = (k: RefKind | undefined) => k === 'point' || k === 'origin' || k === 'line' || radial(k);
      const fits = (radial(ks[0]) && other(ks[1])) || (radial(ks[1]) && other(ks[0]));
      if (c.b === undefined || (c.condition !== 'min' && c.condition !== 'max') || !fits) return t('rules.distanceCondition', { id: c.id });
    }
    // the middle of an arc cannot be one of its own points (an end, or its center): no arc would satisfy it. Only arcs (schema 56): a line's own end was
    // never refused, and every edit checks the whole sketch, so refusing it now could leave an old sketch that cannot be changed
    if (c.type === 'midpoint') {
      const host = byId.get(c.line);
      if (host?.type === 'arc' && entityPoints(host).includes(c.point)) return t('rules.midpointOwnPoint', { id: c.id });
    }
    if ((c.type === 'horizontal' || c.type === 'vertical') && (c.b === undefined) !== (ks[0] === 'line')) {
      return t('rules.horizontalVertical');
    }
  }
  if (sketch.patterns !== undefined) {
    const constraintById = new Map(sketch.constraints.map((c) => [c.id, c]));
    const perr = validateSketchPatterns(sketch.patterns, byId, constraintById);
    if (perr) return perr;
  }
  return null;
}

const SKETCH_PATTERN_MAX = 200;
const PATTERN_TINY = 1e-9;

function slotKey(slot: SketchPatternSlot): string {
  return slot.join(',');
}

function validPatternSpec(spec: unknown): string | null {
  if (!spec || typeof spec !== 'object') return t('sketch.patternGroupInvalid', { reason: 'spec' });
  const s = spec as SketchPatternSpec;
  if (!Number.isInteger(s.count) || s.count < 1 || s.count > SKETCH_PATTERN_MAX) return t('sketch.patternCount', { max: SKETCH_PATTERN_MAX });
  if (s.kind === 'linear') {
    if (!Array.isArray(s.step) || s.step.length !== 2 || !s.step.every(Number.isFinite)) return t('sketch.xformDistanceInvalid');
    const len1 = Math.hypot(s.step[0], s.step[1]);
    if (!(len1 >= PATTERN_TINY)) return t('sketch.patternNoStep');
    if (s.second !== undefined) {
      if (!s.second || typeof s.second !== 'object') return t('sketch.patternGroupInvalid', { reason: 'second' });
      const { step, count } = s.second;
      if (!Number.isInteger(count) || count < 1 || (s.count + 1) * (count + 1) - 1 > SKETCH_PATTERN_MAX) return t('sketch.patternCount', { max: SKETCH_PATTERN_MAX });
      if (!Array.isArray(step) || step.length !== 2 || !step.every(Number.isFinite)) return t('sketch.xformDistanceInvalid');
      const scale = len1 * Math.hypot(step[0], step[1]);
      const cross = s.step[0] * step[1] - s.step[1] * step[0];
      if (!(scale > PATTERN_TINY) || Math.abs(cross) < PATTERN_TINY * scale) return t('sketch.patternSecondDirection');
    }
    return null;
  }
  if (s.kind === 'circular') {
    if (!Array.isArray(s.center) || s.center.length !== 2 || !s.center.every(Number.isFinite)) return t('sketch.xformPointInvalid');
    if (!Number.isFinite(s.angle) || s.angle === 0 || Math.abs(s.angle) > 360) return t('sketch.patternAngle');
    return null;
  }
  return t('sketch.patternGroupInvalid', { reason: 'kind' });
}

function validPatternSlot(spec: SketchPatternSpec, slot: unknown): slot is SketchPatternSlot {
  if (!Array.isArray(slot) || !slot.every((n) => typeof n === 'number' && Number.isInteger(n))) return false;
  if (spec.kind === 'linear') {
    if (slot.length !== 2) return false;
    const [i, j] = slot as [number, number];
    return i >= 0 && i <= spec.count && j >= 0 && j <= (spec.second?.count ?? 0) && (i > 0 || j > 0);
  }
  return slot.length === 1 && (slot[0] as number) >= 1 && (slot[0] as number) <= spec.count;
}

function validateSketchPatterns(
  patterns: unknown,
  entityById: ReadonlyMap<Id, SketchEntity>,
  constraintById: ReadonlyMap<Id, SketchConstraint>,
): string | null {
  if (!Array.isArray(patterns)) return t('sketch.patternGroupInvalid', { reason: 'patterns' });
  const groupIds = new Set<Id>();
  const ownedEntities = new Set<Id>();
  const ownedConstraints = new Set<Id>();
  for (const g of patterns) {
    if (!g || typeof g !== 'object' || typeof g.id !== 'string' || !g.id) return t('sketch.patternGroupInvalid', { reason: 'id' });
    if (g.id === SKETCH_ORIGIN || isSketchAxis(g.id) || entityById.has(g.id) || constraintById.has(g.id) || groupIds.has(g.id)) {
      return t('rules.dupId', { id: g.id });
    }
    groupIds.add(g.id);
    if (!Array.isArray(g.seeds) || g.seeds.length === 0) return t('sketch.patternGroupInvalid', { reason: 'seeds' });
    const seedSet = new Set<Id>();
    for (const sid of g.seeds) {
      const e = typeof sid === 'string' ? entityById.get(sid) : undefined;
      if (!e || seedSet.has(sid) || e.type === 'ellipse' || e.type === 'offsetCurve' || e.type === 'text') return t('sketch.patternGroupInvalid', { reason: 'seeds' });
      seedSet.add(sid);
    }
    const specErr = validPatternSpec(g.spec);
    if (specErr) return specErr;
    if (!Array.isArray(g.instances) || g.instances.length === 0) return t('sketch.patternNoActiveInstances');
    const activeSlots = new Set<string>();
    for (const inst of g.instances) {
      if (!inst || typeof inst !== 'object' || !validPatternSlot(g.spec, inst.slot)) return t('sketch.patternGroupInvalid', { reason: 'slot' });
      const key = slotKey(inst.slot);
      if (activeSlots.has(key)) return t('sketch.patternGroupInvalid', { reason: 'slot' });
      activeSlots.add(key);
      if (!Array.isArray(inst.entities) || inst.entities.length === 0 || !Array.isArray(inst.constraints)) {
        return t('sketch.patternGroupInvalid', { reason: 'instance' });
      }
      for (const eid of inst.entities) {
        if (typeof eid !== 'string' || !entityById.has(eid) || seedSet.has(eid) || ownedEntities.has(eid)) {
          return t('sketch.patternGroupInvalid', { reason: 'entities' });
        }
        ownedEntities.add(eid);
      }
      let hasPatternLink = false;
      for (const cid of inst.constraints) {
        const c = typeof cid === 'string' ? constraintById.get(cid) : undefined;
        if (!c || ownedConstraints.has(cid)) return t('sketch.patternGroupInvalid', { reason: 'constraints' });
        if (c.type === 'patternPoint') hasPatternLink = true;
        ownedConstraints.add(cid);
      }
      if (!hasPatternLink) return t('sketch.patternGroupInvalid', { reason: 'patternPoint' });
    }
    if (g.skipped !== undefined) {
      if (!Array.isArray(g.skipped)) return t('sketch.patternGroupInvalid', { reason: 'skipped' });
      const skippedKeys = new Set<string>();
      for (const slot of g.skipped) {
        if (!validPatternSlot(g.spec, slot)) return t('sketch.patternGroupInvalid', { reason: 'skipped' });
        const key = slotKey(slot);
        if (activeSlots.has(key) || skippedKeys.has(key)) return t('sketch.patternGroupInvalid', { reason: 'skipped' });
        skippedKeys.add(key);
      }
    }
  }
  return null;
}

/**
 * Prunes deleted entities/constraints from linked sketch pattern groups, dropping unlinked/empty instances
 * (recording them as `skipped` when the group survives) and dropping empty groups so `sketchError` holds.
 */
export function pruneSketchPatterns(sketch: SketchFeature, removed: ReadonlySet<Id>): void {
  if (!sketch.patterns || sketch.patterns.length === 0 || removed.size === 0) return;
  const remainingConstraints = new Map(sketch.constraints.map((c) => [c.id, c]));
  const nextGroups: SketchPatternGroup[] = [];
  for (const g of sketch.patterns) {
    const seeds = g.seeds.filter((id) => !removed.has(id));
    if (seeds.length === 0) continue;
    const skipped: SketchPatternSlot[] = [...(g.skipped ?? [])];
    const skippedKeys = new Set(skipped.map(slotKey));
    const instances = [];
    for (const inst of g.instances) {
      const entities = inst.entities.filter((id) => !removed.has(id));
      const constraints = inst.constraints.filter((id) => !removed.has(id));
      const hasLink = constraints.some((cid) => remainingConstraints.get(cid)?.type === 'patternPoint');
      if (entities.length > 0 && hasLink) {
        instances.push({ slot: inst.slot, entities, constraints });
      } else {
        const key = slotKey(inst.slot);
        if (!skippedKeys.has(key)) {
          skipped.push(inst.slot);
          skippedKeys.add(key);
        }
      }
    }
    if (instances.length === 0) continue;
    nextGroups.push({
      id: g.id,
      seeds,
      spec: g.spec,
      instances,
      ...(skipped.length > 0 ? { skipped } : {}),
    });
  }
  if (nextGroups.length === 0) delete sketch.patterns;
  else sketch.patterns = nextGroups;
}

/**
 * Everything deleted together with `ids`: curves built on a deleted point, the endpoints only a
 * deleted curve used, and every relation or dimension referring to something deleted.
 */
export function removalSet(sketch: SketchFeature, ids: Iterable<Id>): Set<Id> {
  const removed = new Set(ids);
  for (let changed = true; changed; ) {
    changed = false;
    const add = (id: Id) => {
      if (!removed.has(id)) {
        removed.add(id);
        changed = true;
      }
    };
    for (const e of sketch.entities) {
      if (!removed.has(e.id) && (entityPoints(e).some((p) => removed.has(p)) || (e.type === 'offsetCurve' && removed.has(e.source)))) add(e.id);
    }
    const usedByKept = new Set(sketch.entities.filter((e) => !removed.has(e.id)).flatMap(entityPoints));
    for (const e of sketch.entities) {
      if (!removed.has(e.id)) continue;
      for (const p of entityPoints(e)) if (!usedByKept.has(p)) add(p);
    }
    for (const c of sketch.constraints) {
      if (!removed.has(c.id) && constraintRefs(c).some((r) => removed.has(r))) add(c.id);
    }
  }
  return removed;
}

/**
 * A clamped B-spline the poles can draw: a whole degree from 1 to 25 with more poles than that; knots finite and strictly rising; each end knot `degree + 1`
 * times and every inner one 1 to `degree` times, `poles + degree + 1` in all; weights, when given, one per pole, finite and positive. Never with `bezier`, never closed.
 */
export function nurbsValid(n: { degree: unknown; knots: unknown; mults: unknown; weights?: unknown }, poles: number, bezier?: boolean, closed?: boolean): boolean {
  if (bezier || closed) return false;
  const { degree, knots, mults, weights } = n;
  if (typeof degree !== 'number' || !Number.isInteger(degree) || degree < 1 || degree > 25 || poles < degree + 1) return false;
  if (!Array.isArray(knots) || !Array.isArray(mults) || knots.length < 2 || knots.length !== mults.length) return false;
  if (!knots.every((k, i) => typeof k === 'number' && Number.isFinite(k) && (i === 0 || k > (knots[i - 1] as number)))) return false;
  const last = mults.length - 1;
  if (!mults.every((m, i) => typeof m === 'number' && Number.isInteger(m) && (i === 0 || i === last ? m === degree + 1 : m >= 1 && m <= degree))) return false;
  if ((mults as number[]).reduce((a, b) => a + b, 0) !== poles + degree + 1) return false;
  if (weights !== undefined && !(Array.isArray(weights) && weights.length === poles && weights.every((w) => typeof w === 'number' && Number.isFinite(w) && w > 0))) return false;
  return true;
}
