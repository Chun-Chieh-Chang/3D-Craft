/**
 * The dimensions the part's designer gave (ADR 0290), as SolidWorks' "model items" brings them: a feature's depth and a sketch's distances, each as the faces of the
 * part it lies between. Only those the faces can say are taken: a distance from the sketch's origin or from a point has no face, a round's size is dimensioned from
 * the part as it is, and a thread's profile is said by the thread's callout. Each one left out says why.
 *
 * A face made from a sketch line is named `<feature>:side:<sketch>.<line>`, an extrusion's ends `<feature>:cap:start` and `<feature>:cap:end`; a face cut into pieces
 * is `<name>#k`. Whether two faces really are the model's value apart is not trusted to the names: the planner measures them on the view (`planDrawingDimensions`).
 */
import { evalLength, type PartDoc } from '@3db/model';
import { rethrowTrap } from '@3db/kernel';
import type { IntentDimension } from '@3db/drawing';

export interface ModelDimension extends IntentDimension {
  /** What the designer gave, as the part's tree names it: 「伸長2 depth 30」, 「草圖4 d21 = 5」. */
  what: string;
  /** Which model value it is (ADR 0293): the extrusion, or the sketch and its dimension. */
  source: { feature: string; constraint?: string };
}

export interface ModelDimensionsResult {
  intents: ModelDimension[];
  skipped: { what: string; reason: string }[];
}

type AnyFeature = PartDoc['features'][number] & { id: string; name: string; type: string; suppressed?: boolean };
type Entity = { id: string; type: string; p1?: string; p2?: string; construction?: boolean };
type Constraint = { id: string; type: string; a?: string; b?: string; circle?: string; value?: string; label?: string; condition?: string; driving?: boolean };

export function modelDimensions(doc: PartDoc, faceNames: readonly string[]): ModelDimensionsResult {
  const intents: ModelDimension[] = [];
  const skipped: { what: string; reason: string }[] = [];
  const pieces = (name: string) => faceNames.filter((f) => f === name || f.startsWith(`${name}#`));
  const length = (expr: string | undefined): number | null => {
    if (expr === undefined) return null;
    try {
      const v = evalLength(expr);
      return Number.isFinite(v) && v > 0 ? v : null;
    } catch (e) {
      rethrowTrap(e);
      return null;
    }
  };
  const features = doc.features as unknown as AnyFeature[];

  // the features' own sizes: the depth of an extrusion (a boss or a cut), between its two ends
  for (const f of features) {
    if (f.suppressed || f.type !== 'extrude') continue;
    const dir1 = (f as unknown as { dir1?: { type?: string; depth?: string } }).dir1;
    if (!dir1 || (dir1.type !== 'blind' && dir1.type !== 'midPlane')) continue;
    const what = `${f.name} depth ${dir1.depth ?? ''}`.trim();
    const value = length(dir1.depth);
    if (value === null) {
      skipped.push({ what, reason: 'the depth is an expression with names, or not a length' });
      continue;
    }
    const start = pieces(`${f.id}:cap:start`);
    const end = pieces(`${f.id}:cap:end`);
    // a cut starts on the face it cuts into, and a boss's end can merge with the next feature's: then the other end is found by the depth (IntentDimension)
    if (start.length === 0 && end.length === 0) {
      skipped.push({ what, reason: 'neither end of the extrusion is a face of the part' });
      continue;
    }
    const source = { feature: f.id };
    intents.push(start.length ? { what, source, a: start, b: end, value } : { what, source, a: end, b: [], value });
  }

  // the sketches' distances
  for (const sk of features) {
    if (sk.suppressed || sk.type !== 'sketch') continue;
    const sketch = sk as unknown as { entities: Entity[]; constraints: Constraint[] };
    const users = features.filter((f) => !f.suppressed && (f as unknown as { sketch?: string }).sketch === sk.id);
    const thread = users.some((f) => f.type === 'thread');
    const entities = new Map(sketch.entities.map((e) => [e.id, e]));
    // the points of the sketch that are one: the same id, or joined by a coincident relation
    const parent = new Map<string, string>();
    const root = (p: string): string => {
      let r = p;
      while (parent.has(r) && parent.get(r) !== r) r = parent.get(r)!;
      return r;
    };
    for (const c of sketch.constraints) {
      if (c.type !== 'coincident' || !c.a || !c.b) continue;
      if (entities.get(c.a)?.type !== 'point' || entities.get(c.b)?.type !== 'point') continue;
      const ra = root(c.a);
      const rb = root(c.b);
      if (ra !== rb) parent.set(ra, rb);
    }
    const facesOf = (line: string) => users.flatMap((f) => pieces(`${f.id}:side:${sk.id}.${line}`));
    // the points on the axis a profile of this sketch is revolved about: a length from one of them is a radius, which the part's diameter says
    // — its ends, and the points held on it by a relation (point on curve, midpoint): 零件2's top line starts on the axis that way
    const axisLines = new Set(users.filter((f) => f.type === 'revolve').map((f) => (f as unknown as { axis?: string }).axis ?? ''));
    const axisPoints = new Set([
      ...[...axisLines].flatMap((id) => {
        const axis = entities.get(id);
        return axis?.p1 && axis.p2 ? [root(axis.p1), root(axis.p2)] : [];
      }),
      ...sketch.constraints.flatMap((c) => {
        const on = c as unknown as { type: string; point?: string; curve?: string; line?: string };
        if (on.type === 'pointOnCurve' && on.point && axisLines.has(on.curve ?? '')) return [root(on.point)];
        if (on.type === 'midpoint' && on.point && axisLines.has(on.line ?? '')) return [root(on.point)];
        return [];
      }),
    ]);
    const onAxis = (p: string | undefined) => p !== undefined && axisPoints.has(root(p));
    // the faces of the lines that meet `line` at its end `p`
    const facesAt = (line: string, p: string) =>
      sketch.entities
        .filter((e) => e.type === 'line' && e.id !== line && !e.construction && ((e.p1 && root(e.p1) === root(p)) || (e.p2 && root(e.p2) === root(p))))
        .flatMap((e) => facesOf(e.id));

    for (const c of sketch.constraints) {
      if (!['distance', 'distanceX', 'distanceY', 'radius', 'diameter', 'angle'].includes(c.type)) continue;
      if (c.driving === false) continue;
      const what = `${sk.name} ${c.label ?? c.id} = ${c.value ?? ''}`;
      if (thread) {
        skipped.push({ what, reason: 'a thread profile: the thread callout says it' });
        continue;
      }
      if (c.type === 'radius' || c.type === 'diameter') {
        skipped.push({ what, reason: 'a round: its size is dimensioned from the part' });
        continue;
      }
      if (c.type === 'angle') {
        skipped.push({ what, reason: 'an angle: slants are dimensioned from the part' });
        continue;
      }
      if (c.type !== 'distance' || c.condition) {
        skipped.push({ what, reason: 'from a point or the sketch origin, which the drawing does not show' });
        continue;
      }
      const value = length(c.value);
      if (value === null) {
        skipped.push({ what, reason: 'the value is an expression with names, or not a length' });
        continue;
      }
      const ea = c.a ? entities.get(c.a) : undefined;
      const eb = c.b ? entities.get(c.b) : undefined;
      if (ea?.type === 'line' && eb?.type === 'line') {
        // between two lines: the faces they make
        const a = facesOf(ea.id);
        const b = facesOf(eb.id);
        if (a.length === 0 && b.length === 0) {
          skipped.push({ what, reason: 'neither line makes a face of the part' });
          continue;
        }
        const source = { feature: sk.id, constraint: c.id };
        intents.push(a.length ? { what, source, a, b, value } : { what, source, a: b, b: [], value });
      } else if (ea?.type === 'line' && !eb && ea.p1 && ea.p2) {
        // a line's length: between the faces of the lines that meet its two ends
        if (onAxis(ea.p1) || onAxis(ea.p2)) {
          skipped.push({ what, reason: 'a radius of a revolved profile: the diameter of the part says it' });
          continue;
        }
        const a = facesAt(ea.id, ea.p1);
        const b = facesAt(ea.id, ea.p2);
        if (a.length === 0 && b.length === 0) {
          skipped.push({ what, reason: 'neither end of the line meets a line that makes a face of the part' });
          continue;
        }
        const source = { feature: sk.id, constraint: c.id };
        intents.push(a.length ? { what, source, a, b, value } : { what, source, a: b, b: [], value });
      } else {
        skipped.push({ what, reason: 'from a point or the sketch origin, which the drawing does not show' });
      }
    }
  }
  return { intents, skipped };
}
