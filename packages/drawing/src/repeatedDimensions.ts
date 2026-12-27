import { drawingRefKey, isSideDiameter, normalizedViewAxes, rightOf, sheetUp, type Dimension, type DrawingRef, type ElementFacts, type ViewAxes, type ViewFeature } from '@3db/model';
import type { DimensionDraft } from './autoDimension';
import type { ElementsResult } from './dimension';

/**
 * Which of the dimensions a view is about to be given are written in another view already (ADR 0310; ISO 129-1: a size is written once). A dimension is a
 * repeat when it gives the same distance between the same two places along the same way of the model, or the size of the same round surface. What is not
 * certain to be the same is not a repeat: a size written twice is seen on the sheet, one left out by mistake is not.
 */

/** A view of the same model: how it looks, and what it sees. */
export interface ViewOfModel {
  viewId: string;
  axes: ViewAxes;
  features: readonly ViewFeature[];
}

type V3 = readonly [number, number, number];
interface Line { p: V3; d: V3 }
/** Where a dimension ends along the way it measures: on something straight across it (`flat`), at a point, or on the axis of something round. */
type End = { at: number } & ({ kind: 'flat' } | { kind: 'point'; p: V3 } | { kind: 'round'; surface: string; line: Line | null });
/** A distance along a way of the model (a unit vector), from end to end. */
interface Span { way: V3; a: End; b: End }
/** A round surface whose size is written. `callout`: with what the model says of the hole. */
interface Size { surface: string; line: Line | null; radius: number; callout: boolean }

const TOL = 1e-4;
const SQUARE = 1e-6;
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const near = (a: number, b: number) => Math.abs(a - b) < TOL;
const parallel = (a: V3, b: V3) => Math.abs(dot(a, b)) > 1 - SQUARE;

function onLine(l: Line, p: V3): boolean {
  const v: V3 = [p[0] - l.p[0], p[1] - l.p[1], p[2] - l.p[2]];
  const s = dot(v, l.d);
  return Math.hypot(v[0] - s * l.d[0], v[1] - s * l.d[1], v[2] - s * l.d[2]) < TOL;
}
const sameLine = (a: Line | null, b: Line | null) => !!a && !!b && parallel(a.d, b.d) && onLine(a, b.p);

interface Frame { right: V3; up: V3; dir: V3 }
const frameOf = (axes: ViewAxes): Frame => {
  const n = normalizedViewAxes(axes);
  return { right: rightOf(n) as V3, up: sheetUp(n) as V3, dir: n.dir as V3 };
};
const lift = (f: Frame, x: number, y: number): V3 => [0, 1, 2].map((i) => f.right[i]! * x + f.up[i]! * y) as unknown as V3;

/** The name of a surface: the faces cut from one cylinder or one fillet are one; the same part put twice in an assembly is two. */
const surfaceKey = (ref: DrawingRef, surface?: string) => JSON.stringify([ref.in ?? null, surface ?? ref.name]);
type Round = Extract<ViewFeature, { type: 'circle' | 'torus' | 'axis' }>;
const isRound = (f: ViewFeature): f is Round => f.type === 'circle' || f.type === 'torus' || (f.type === 'axis' && !f.cone);
const circleLine = (f: ViewFeature, frame: Frame): Line | null => (f.type === 'circle' ? { p: lift(frame, f.centre[0], f.centre[1]), d: frame.dir } : null);

function endFromFeatures(ref: DrawingRef, k: 'x' | 'y', view: ViewOfModel, frame: Frame): End | null {
  const key = drawingRefKey(ref);
  const i = k === 'x' ? 0 : 1;
  for (const f of view.features) {
    if (drawingRefKey(f.ref) !== key) continue;
    if (f.type === 'plane' && f.axis === k) return { kind: 'flat', at: f.coord };
    if (f.type === 'circle') return { kind: 'round', at: f.centre[i]!, surface: surfaceKey(f.ref, f.surface), line: circleLine(f, frame) };
    if (f.type === 'axis' && near(f.from[i]!, f.to[i]!)) return { kind: 'round', at: f.from[i]!, surface: surfaceKey(f.ref, f.surface), line: null };
  }
  return null;
}

/** The same, from what the model says of the element: a dimension put by hand points at edges and vertices, which are not among the view's features. */
function endFromFacts(ref: DrawingRef, e: ElementFacts | null | undefined, way: V3): End | null {
  // a point of an edge or a face (its middle, a quadrant) is not where the element itself is
  if (!e || ref.point) return null;
  const at = dot(e.point, way);
  if (e.type === 'plane') return e.dir && parallel(e.dir, way) ? { kind: 'flat', at } : null;
  if (e.type === 'line') return e.dir && Math.abs(dot(e.dir, way)) < SQUARE ? { kind: 'flat', at } : null;
  if (e.type === 'point') return { kind: 'point', at, p: e.point };
  if ((e.type === 'cylinder' || e.type === 'circle') && e.dir && Math.abs(dot(e.dir, way)) < SQUARE) return { kind: 'round', at, surface: surfaceKey(ref), line: { p: e.point, d: e.dir } };
  return null;
}

/** Both ends across the way measured, seen in the view: only then is an aligned distance the one along that way. */
const levelWith = (a: End, b: End, cross: V3) => a.kind !== 'point' || b.kind !== 'point' || near(dot(a.p, cross), dot(b.p, cross));

/** The distances a dimension writes; none for one that is not what the part is made to (a reference), or whose words are the user's own. */
function spansOf(d: DimensionDraft, view: ViewOfModel, facts?: readonly (ElementFacts | null)[]): Span[] {
  if (d.reference || d.text !== undefined) return [];
  const frame = frameOf(view.axes);
  const end = (ref: DrawingRef, k: 'x' | 'y', i: number) => endFromFeatures(ref, k, view, frame) ?? endFromFacts(ref, facts?.[i], k === 'x' ? frame.right : frame.up);
  const wayOf = (k: 'x' | 'y') => (k === 'x' ? frame.right : frame.up);
  if (d.kind === 'ordinate') {
    const origin = end(d.origin, d.axis, 0);
    return origin ? d.refs.flatMap((r, i) => { const b = end(r, d.axis, i + 1); return b ? [{ way: wayOf(d.axis), a: origin, b }] : []; }) : [];
  }
  if (d.kind !== 'linear' || d.aSide !== undefined || d.bSide !== undefined) return [];
  if (d.orientation === 'aligned') {
    // along x or y after all: a straight edge's own length, or the distance between two faces
    return (['x', 'y'] as const).flatMap((k) => {
      const a = end(d.a, k, 0), b = end(d.b, k, 1);
      if (!a || !b || a.kind === 'round' || b.kind === 'round' || near(a.at, b.at)) return [];
      return levelWith(a, b, wayOf(k === 'x' ? 'y' : 'x')) ? [{ way: wayOf(k), a, b }] : [];
    });
  }
  const k = d.orientation === 'horizontal' ? 'x' : 'y';
  const a = end(d.a, k, 0), b = end(d.b, k, 1);
  return a && b ? [{ way: wayOf(k), a, b }] : [];
}

function sameEnd(a: End, b: End, sign: number): boolean {
  if (!near(a.at, sign * b.at)) return false;
  if (a.kind === 'round' && b.kind === 'round') return a.surface === b.surface || sameLine(a.line, b.line);
  if (a.kind === 'round' || b.kind === 'round') {
    const [round, other] = a.kind === 'round' ? [a, b] : [b as Extract<End, { kind: 'round' }>, a];
    return other.kind === 'point' && !!round.line && onLine(round.line, other.p);
  }
  return true; // the same place along the way: a face, an edge of it or its corner
}

function sameSpan(a: Span, b: Span): boolean {
  if (!parallel(a.way, b.way)) return false;
  const sign = Math.sign(dot(a.way, b.way));
  return (sameEnd(a.a, b.a, sign) && sameEnd(a.b, b.b, sign)) || (sameEnd(a.a, b.b, sign) && sameEnd(a.b, b.a, sign));
}

/** The round surfaces of the view equal to `own`, one of each, when there are exactly `count`; null when it cannot be told which the count stands for. */
function countedWith(own: Round, view: ViewOfModel, count: number): Round[] | null {
  const alike = (f: Round) => f.type === own.type && near(f.radius, own.radius) && (f.type === 'axis' || (own.type !== 'axis' && f.convex === own.convex)) && (f.type !== 'circle' || (own.type === 'circle' && f.full === own.full));
  const detail = (f: Round) => (f.type === 'torus' ? '' : JSON.stringify([f.hole ?? null, f.thread ?? null]));
  for (const same of [alike, (f: Round) => alike(f) && detail(f) === detail(own)]) {
    const found = new Map(view.features.filter(isRound).filter(same).map((f) => [surfaceKey(f.ref, f.surface), f]));
    if (found.size === count) return [...found.values()];
  }
  return null;
}

/** The round surfaces a dimension writes the size of; null when it cannot be told which those are. */
function sizesOf(d: DimensionDraft, view: ViewOfModel, facts?: readonly (ElementFacts | null)[]): { sizes: Size[]; certain: boolean } | null {
  if (d.reference || d.text !== undefined) return null;
  const side = d.kind === 'linear' && isSideDiameter({ ...d, id: '', view: '' });
  if (!side && d.kind !== 'radius' && !(d.kind === 'diameter' && !d.pitch)) return null;
  const ref = d.kind === 'linear' ? d.a : (d as { ref: DrawingRef }).ref;
  const callout = d.kind === 'diameter' && d.callout === true;
  const count = (d as { count?: number }).count ?? 1;
  const frame = frameOf(view.axes);
  const key = drawingRefKey(ref);
  const own = view.features.filter(isRound).find((f) => drawingRefKey(f.ref) === key);
  const sizeOf = (f: Round): Size => ({ surface: surfaceKey(f.ref, f.surface), line: circleLine(f, frame), radius: f.radius, callout });
  if (own) {
    const all = count > 1 ? countedWith(own, view, count) : [own];
    return { sizes: (all ?? [own]).map(sizeOf), certain: all !== null };
  }
  const e = facts?.[0];
  // a circle of a sketch is a construction, not a surface of the part
  if (!e || ref.kind === 'sketch' || ref.point || e.radius === undefined || !e.dir || (e.type !== 'cylinder' && e.type !== 'circle')) return null;
  return { sizes: [{ surface: surfaceKey(ref), line: { p: e.point, d: e.dir }, radius: e.radius, callout }], certain: count === 1 };
}

const sameSize = (a: Size, b: Size) => near(a.radius, b.radius) && (a.surface === b.surface || sameLine(a.line, b.line));

/**
 * `drafts` for view `target` without what a dimension of another view writes already, and how many that were. `others` are the other views of the same model;
 * `written` the dimensions of the drawing, on any page, with what the model says of their elements where that is known. An ordinate dimension loses the places
 * that are written, and goes when none is left. What is left of the linear ones moves up to the view, into the lines of those taken out.
 */
export function withoutRepeats(
  drafts: readonly DimensionDraft[],
  target: ViewOfModel,
  others: readonly ViewOfModel[],
  written: readonly Dimension[],
  elements: ReadonlyMap<string, ElementsResult> = new Map(),
): { drafts: DimensionDraft[]; repeats: number } {
  const byId = new Map(others.filter((v) => v.viewId !== target.viewId).map((v) => [v.viewId, v]));
  const spans: Span[] = [];
  const sizes: Size[] = [];
  for (const d of written) {
    const view = byId.get(d.view);
    if (!view) continue;
    const found = elements.get(d.id);
    const facts = found && 'elements' in found ? found.elements : undefined;
    spans.push(...spansOf(d, view, facts));
    sizes.push(...(sizesOf(d, view, facts)?.sizes ?? []));
  }
  let repeats = 0;
  const isWritten = (d: DimensionDraft): boolean => {
    const own = spansOf(d, target);
    if (own.length > 0) return own.every((s) => spans.some((x) => sameSpan(s, x)));
    const round = sizesOf(d, target);
    // what the model says of a hole is only written where its dimension has the callout
    return !!round?.certain && round.sizes.every((s) => sizes.some((x) => sameSize(s, x) && (!s.callout || x.callout)));
  };
  const kept: DimensionDraft[] = [];
  for (const d of drafts) {
    if (d.kind === 'ordinate') {
      const refs = d.refs.filter((r) => !isWritten({ ...d, refs: [r] }));
      repeats += d.refs.length - refs.length;
      if (refs.length > 0) kept.push(refs.length === d.refs.length ? d : { ...d, refs });
    } else if (isWritten(d)) repeats++;
    else kept.push(d);
  }
  for (const orientation of ['horizontal', 'vertical'] as const) {
    const lines = (list: readonly DimensionDraft[]) => list.filter((d): d is Extract<DimensionDraft, { kind: 'linear' }> => d.kind === 'linear' && d.orientation === orientation && d.insideAt === undefined);
    const offsets = lines(drafts).map((d) => d.offset);
    lines(kept).forEach((d, i) => { kept[kept.indexOf(d)] = { ...d, offset: offsets[i]! }; });
  }
  return { drafts: kept, repeats };
}

/** A dimension of a group: `repeat` when the others write all it says, `keep` when it is the one (or one of those) to keep. */
export interface RepeatMember { id: string; repeat: boolean; keep: boolean }
/** Dimensions that say the same. `differ`: what is written with the size is not the same on all of them (a tolerance, words before or after it). */
export interface RepeatGroup { members: RepeatMember[]; differ: boolean }

/** A dimension as this file compares it. `items`: one test per thing it says, of whether another dimension writes it. */
interface Said { id: string; items: ((x: Said) => boolean)[]; spans: Span[]; sizes: Size[]; model: number; details: Set<string> }

/** What is written with the size that another dimension of the same size need not have. The Ø of a diameter seen from the side is part of the size. */
function detailsOf(d: Dimension): Set<string> {
  const details = new Set<string>();
  if (d.tolerance) details.add(`tolerance ${JSON.stringify(Object.entries(d.tolerance).sort(([a], [b]) => (a < b ? -1 : 1)))}`);
  if (d.kind === 'diameter' && d.callout) details.add('callout');
  for (const w of d.modelWords ?? []) details.add(`words ${w.key}`);
  const prefix = d.prefix?.trim();
  if (prefix && prefix !== 'Ø') details.add(`prefix ${prefix}`);
  if (d.suffix?.trim()) details.add(`suffix ${d.suffix.trim()}`);
  return details;
}

/** What a dimension on the sheet says, or null when it is not one that can be compared, or not all of it is known. */
function saidBy(d: Dimension, view: ViewOfModel, model: number, found: ElementsResult | undefined): Said | null {
  const facts = found && 'elements' in found ? found.elements : undefined;
  const spans = spansOf(d, view, facts);
  const round = spans.length > 0 ? null : sizesOf(d, view, facts);
  const sizes = round?.sizes ?? [];
  if (spans.length === 0 && sizes.length === 0) return null;
  // one that says more than is known here is never a repeat, but others may repeat what is known of it
  const whole = d.kind === 'ordinate' ? spans.length === d.refs.length : spans.length > 0 || round!.certain;
  return {
    id: d.id, spans, sizes, model, details: detailsOf(d),
    items: [
      ...spans.map((s) => (x: Said) => x.spans.some((o) => sameSpan(s, o))),
      ...sizes.map((s) => (x: Said) => x.sizes.some((o) => sameSize(s, o) && (!s.callout || o.callout))),
      ...(whole ? [] : [() => false]),
    ],
  };
}

/**
 * The dimensions of a drawing that say what another one says already (ADR 0322), on any page: the same comparison as `withoutRepeats`, for what is on the sheets.
 * `models` are the views of the drawing, those of one model together; `written` its dimensions, in the order of the pages. `lost` answers which of the dimensions
 * about to be deleted say something that no dimension left says.
 */
export function repeatedDimensions(
  models: readonly (readonly ViewOfModel[])[],
  written: readonly Dimension[],
  elements: ReadonlyMap<string, ElementsResult> = new Map(),
): { groups: RepeatGroup[]; lost: (deleted: readonly string[]) => string[] } {
  const viewOf = new Map(models.flatMap((views, model) => views.map((view) => [view.viewId, { view, model }] as const)));
  const all = written.flatMap((d) => {
    const at = viewOf.get(d.view);
    const said = at && saidBy(d, at.view, at.model, elements.get(d.id));
    return said ? [said] : [];
  });
  // who writes each thing a dimension says, itself left out: worked out once, asked for many times
  const writers = new Map(all.map((d) => [d, d.items.map((item) => all.filter((x) => x !== d && x.model === d.model && item(x)))]));
  const covered = (d: Said, gone: ReadonlySet<Said>) => writers.get(d)!.every((by) => by.some((x) => !gone.has(x)));
  const none = new Set<Said>();

  // a repeat and those that write what it says are one group
  const group = new Map<Said, Said[]>();
  for (const d of all) {
    if (!covered(d, none)) continue;
    const joined = new Set([d, ...writers.get(d)!.flat()].flatMap((x) => group.get(x) ?? [x]));
    const list = [...joined];
    for (const x of list) group.set(x, list);
  }
  const order = new Map(all.map((d, i) => [d, i]));
  const groups = [...new Set(group.values())].map((list): RepeatGroup => {
    list.sort((a, b) => order.get(a)! - order.get(b)!);
    const gone = new Set<Said>();
    // the one that gives fewest places goes first, then the later one; one with something written that those left do not have stays
    for (const d of [...list].sort((a, b) => a.items.length - b.items.length || order.get(b)! - order.get(a)!)) {
      gone.add(d);
      // asked of all that went before too: what one of them was a repeat of may be this one
      const kept = [...gone].every((g) => writers.get(g)!.every((by) => by.some((x) => !gone.has(x) && [...g.details].every((key) => x.details.has(key)))));
      if (!kept) gone.delete(d);
    }
    const extra = (d: Said) => JSON.stringify([...d.details].sort());
    return { members: list.map((d) => ({ id: d.id, repeat: covered(d, none), keep: !gone.has(d) })), differ: new Set(list.map(extra)).size > 1 };
  });
  const lost = (deleted: readonly string[]) => {
    const ids = new Set(deleted);
    const gone = new Set(all.filter((d) => ids.has(d.id)));
    return [...gone].filter((d) => !covered(d, gone)).map((d) => d.id);
  };
  return { groups, lost };
}
