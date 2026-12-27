import { t } from '@3db/i18n';
import { constraintRefs, entityPoints, isDimension, isPlain, modelRefOf, SKETCH_AXIS_H, SKETCH_AXIS_V, SKETCH_ORIGIN, type DimensionConstraint, type Id, type PlaneFrame, type SketchConstraint, type SketchFeature } from '@3db/model';
import { add, arcMidpoint, dimensionText, geometryOf, layoutSketchDimensions, measuredText, mid, polar, sample, type Geometry } from '@3db/sketch/interact';
import { visibleGridSpacing } from '@3db/sketch/snaps';
import { textContours } from '@3db/sketch/font';
import { bends, combScale, combsOf, tightest, type Bent } from '@3db/sketch/comb';
import type { EntityStatus, P2, SolvedGeometry } from '@3db/sketch';
import type { OverlayCurve, OverlayLabel, OverlayPoint, SketchOverlay } from '@3db/render';
import { RELATION_LABEL } from '../strings';
import type { SketchSolvePayload } from '../worker/protocol';
import type { CombView, ControllerView, OpRole, PreviewShape } from './controller';

/** SolidWorks sketch colours: black = fully defined, blue = under-defined, red = over-defined. */
/**
 * What the sketcher draws with. The application's stylesheet is the one that says what these are
 * (the `--sketch-*` custom properties); `theme.ts` resolves them and calls `setSketchColors` before
 * the first overlay is built. The numbers here are what an overlay gets if nobody asks.
 */
export const SKETCH_COLORS = {
  /** a fully defined entity: the sketch's own ink */
  fully: 0x1d232b,
  /** under-defined: blue, the way SolidWorks colours what still has degrees of freedom */
  under: 0x1c7ed6,
  over: 0xe03131,
  selected: 0x0ca678,
  hover: 0xf08c00,
  preview: 0x74b0e8,
  /** what a G06 operation plan previews: the piece it adds, the one it changes, and the one it deletes */
  opAdd: 0x74b0e8,
  opChange: 0x7048e8,
  opRemove: 0xe03131,
  guide: 0x868e96,
  grid: 0xe9ecef,
  gridMajor: 0xced4da,
  dimension: 0x3d4650,
  origin: 0xe03131,
  reference: 0x7048e8,
} as Record<'fully' | 'under' | 'over' | 'selected' | 'hover' | 'preview' | 'opAdd' | 'opChange' | 'opRemove' | 'guide' | 'grid' | 'gridMajor' | 'dimension' | 'origin' | 'reference', number>;

export type SketchColors = typeof SKETCH_COLORS;

export const setSketchColors = (next: Partial<SketchColors>): void => {
  Object.assign(SKETCH_COLORS, next);
};

const RELATION_SYMBOL: Record<Exclude<SketchConstraint['type'], 'distance' | 'distanceX' | 'distanceY' | 'radius' | 'diameter' | 'arcLength' | 'angle'>, string> = {
  coincident: '⊙',
  horizontal: '―',
  vertical: '│',
  collinear: '≡',
  parallel: '∥',
  perpendicular: '⊥',
  tangent: '◠',
  tangentExternal:'◯◯',
  tangentInternal:'◉◠',
  endpointTangent:'⊙◠',
  endpointCurvature:'⊙κ',
  concentric: '◎',
  coradial: '◉',
  intersection: '✕',
  equal: '=',
  midpoint: '◇',
  pointOnCurve: '⊙',
  symmetric: '⇋',
  symmetricPoint: '⊞',
  equalCurvature: 'κ=',
  patternPoint:'▦',
  lengthRatio:'a:b',
  equalSpacing:'↔=',
  ellipseAxes:'a,b',
  symmetricEntity:'⇋',
  symmetricEntityPoint:'⊞',
  fix: '⚓',
  block: '⚓',
};

export interface OverlayOptions {
  showRelations: boolean;
  /** What each dimension's expression comes to (mm, radians); shown in place of the expression, with a Σ (SolidWorks' mark for a dimension driven by an equation). */
  values?: ReadonlyMap<Id, number>;
  /** Dimension label next to the cursor while the smart-dimension tool is placing one. */
  dimensionPreview: { text: string; at: P2 } | null;
  /** Decimals a dimension worked out from an expression shows (B8.4). */
  precision?: number;
  /** The part of the sketch plane on the screen, for the grid (drawn only there). */
  visible?: { min: P2; max: P2 };
  /** The feasible motions the solver probed for the selected point, drawn as arrows by the point (G13). */
  dofMotion?: { at: P2; probes: { axis: 'x' | 'y'; delta: P2 }[] } | null;
  /** What a hovered fix of an over-defined sketch would make of the geometry, dashed, before it is applied (G13). */
  fixPreview?: { shapes: SolvedGeometry[]; at: P2; moved: boolean } | null;
}

/** More lines than this across the screen and the grid is not drawn (it would be a gray wash; the stepping keeps it far below this). */
const GRID_MAX_LINES = 600;

/** How long (pixels) a motion arrow of the DOF analysis is drawn (G13). */
export const MOTION_ARROW_PX = 26;

/**
 * The strokes of one motion arrow: a shaft from `from` along `dir` and a head at its tip, all sized in pixels (G13).
 * A direction with no length draws nothing.
 */
export function arrowPoints(from: P2, dir: P2, px: number): P2[][] {
  const n = Math.hypot(dir[0], dir[1]);
  if (!(n > 1e-12)) return [];
  const [ux, uy] = [dir[0] / n, dir[1] / n];
  const len = MOTION_ARROW_PX * px;
  const head = 8 * px;
  const tip: P2 = [from[0] + ux * len, from[1] + uy * len];
  const wing = (s: number): P2 => [tip[0] - ux * head - uy * s * head * 0.7, tip[1] - uy * head + ux * s * head * 0.7];
  return [
    [from, tip],
    [wing(-1), tip, wing(1)],
  ];
}

/** Where an arrow's tip lands (the label of the axis sits beside it). */
export function arrowTip(from: P2, dir: P2, px: number): P2 {
  const n = Math.hypot(dir[0], dir[1]) || 1;
  return [from[0] + (dir[0] / n) * MOTION_ARROW_PX * px, from[1] + (dir[1] / n) * MOTION_ARROW_PX * px];
}

/**
 * The sketch grid over `visible` (SolidWorks and FreeCAD draw it under the sketch): lines at the spacing the grid snap uses at this zoom, every fifth
 * a little darker. Empty when it would be more lines than can be seen.
 */
export function gridCurves(visible: { min: P2; max: P2 }, spacing: number, px: number): OverlayCurve[] {
  const step = visibleGridSpacing(spacing, px);
  if (!(step > 0)) return [];
  const [i0, i1] = [Math.ceil(visible.min[0] / step), Math.floor(visible.max[0] / step)];
  const [j0, j1] = [Math.ceil(visible.min[1] / step), Math.floor(visible.max[1] / step)];
  if (!(Number.isFinite(i0) && Number.isFinite(i1) && Number.isFinite(j0) && Number.isFinite(j1)) || i1 - i0 + (j1 - j0) > GRID_MAX_LINES) return [];
  const curves: OverlayCurve[] = [];
  const color = (k: number) => (k % 5 === 0 ? SKETCH_COLORS.gridMajor : SKETCH_COLORS.grid);
  // as large as the view: left out of 「全部顯示」 (OverlayCurve.fit)
  for (let i = i0; i <= i1; i++) curves.push({ points: [[i * step, visible.min[1]], [i * step, visible.max[1]]], color: color(i), fit: false });
  for (let j = j0; j <= j1; j++) curves.push({ points: [[visible.min[0], j * step], [visible.max[0], j * step]], color: color(j), fit: false });
  return curves;
}

const shown = (v: number, decimals = 4) => String(Math.round(v * 10 ** decimals) / 10 ** decimals);

/** What a role-marked preview shape means (G06, P2): a new piece in the preview family, a modified one in the child purple, a removed one dashed in the error red. */
function roleColor(role: OpRole | undefined): number {
  return role === 'remove' ? SKETCH_COLORS.opRemove : role === 'change' ? SKETCH_COLORS.opChange : role === 'add' ? SKETCH_COLORS.opAdd : SKETCH_COLORS.preview;
}

/** A dimension's text: as typed when it is a plain number, else its value marked with Σ. */
export function dimensionLabel(c: DimensionConstraint, value: number | undefined, measured: string | undefined, precision = 4): string {
  if (c.driving === false) return dimensionText(c, measured); // a reference: what is measured now, in parentheses
  if (value === undefined || isPlain(c.value)) return dimensionText(c);
  return 'Σ' + dimensionText({ ...c, value: c.type === 'angle' ? shown((value * 180) / Math.PI, precision) : shown(value, precision) });
}

function statusColor(s: EntityStatus | undefined): number {
  return s === 'fully' ? SKETCH_COLORS.fully : s === 'over' ? SKETCH_COLORS.over : SKETCH_COLORS.under;
}

/** Where a relation symbol is shown: near the first entity it refers to. */
function anchorOf(geometry: Geometry, id: Id): P2 | null {
  if (id === SKETCH_ORIGIN) return [0, 0];
  const g = geometryOf(geometry, id);
  if (!g) return null;
  switch (g.type) {
    case 'point':
      return g.p;
    case 'line':
      return mid(g.a, g.b);
    case 'circle':
      return polar(g.c, g.r, -Math.PI / 4);
    case 'arc':
      return arcMidpoint(g);
    case 'ellipse': {
      const u = -Math.PI / 4;
      const cosA = Math.cos(g.angle);
      const sinA = Math.sin(g.angle);
      const x = g.majorRadius * Math.cos(u);
      const y = g.minorRadius * Math.sin(u);
      return [g.c[0] + x * cosA - y * sinA, g.c[1] + x * sinA + y * cosA];
    }
    case 'spline':
      return g.points[Math.floor(g.points.length / 2)] ?? null;
    case 'text':
      return g.at;
  }
}

// ---------------------------------------------------------------- relation symbols on clear ground (G12, P4)

/**
 * A relation symbol's box on the screen, in pixels — a shade larger than the stylesheet draws `.overlay-label.relation`
 * (11 px text, 1 px padding, 1 px border), so a layout kept clear of these boxes is clear of the real ones too.
 * The width grows with the symbol's characters (`∥` is one, `a:b` three).
 */
export function relationLabelSize(text: string): { w: number; h: number } {
  return { w: 12 + 8 * [...text].length, h: 20 };
}

/** One relation symbol to place: its label key, its text, the anchor it belongs to, and whether the selection is about it. */
export interface RelationLabelRequest {
  key: string;
  text: string;
  anchor: P2;
  /** 0 for a relation the selection is about — it takes the spot beside its anchor; 1 for one that has nothing to do with it. */
  rank: number;
}

/** How far (pixels) a symbol is put from its anchor to begin with, and the step between the rings of places it can move to. */
const RELATION_OFFSET_PX = 12;
const RELATION_RING_PX = 17;
/** Six rings of eight directions: a symbol never wanders further than 12 + 6·17 = 114 px from its anchor. */
const RELATION_MAX_RING = 6;
/** The directions round an anchor, the spot up and to the right first (the plane's +y is up on the screen). */
const RELATION_DIRECTIONS: P2[] = [
  [1, 1],
  [0, 1],
  [1, 0],
  [1, -1],
  [0, -1],
  [-1, 0],
  [-1, 1],
  [-1, -1],
];

/** Two boxes centred on `a` and `b` share no ground (labels are centred on their point, `translate(-50%, -50%)`). */
const clearOf = (a: { w: number; h: number }, pa: P2, px: number, b: { w: number; h: number }, pb: P2): boolean =>
  Math.abs(pa[0] - pb[0]) >= (((a.w + b.w) / 2 + 1) * px) || Math.abs(pa[1] - pb[1]) >= (((a.h + b.h) / 2 + 1) * px);

/**
 * Where each relation symbol goes (G12): the ones the selection is about (rank 0) take the spots beside their anchors; one that would
 * lie on a symbol already placed moves out to the next free place on a ring round its anchor, so no symbol is ever on another and every
 * one stays clickable. Pure and deterministic: the same requests always lay out the same way, in plane units (one pixel is `px`).
 */
export function layoutRelationLabels(requests: readonly RelationLabelRequest[], px: number): Map<string, P2> {
  const placed: { box: { w: number; h: number }; p: P2 }[] = [];
  const out = new Map<string, P2>();
  // stable sort: rank first, the sketch's own order within a rank
  const ordered = [...requests].sort((a, b) => a.rank - b.rank);
  for (const r of ordered) {
    const box = relationLabelSize(r.text);
    let best: { p: P2; hits: number } | null = null;
    for (let ring = 0; ring <= RELATION_MAX_RING && (!best || best.hits > 0); ring++) {
      const step = RELATION_OFFSET_PX + ring * RELATION_RING_PX;
      for (const [dx, dy] of RELATION_DIRECTIONS) {
        const p: P2 = [r.anchor[0] + dx * step * px, r.anchor[1] + dy * step * px];
        const hits = placed.reduce((n, q) => n + (clearOf(box, p, px, q.box, q.p) ? 0 : 1), 0);
        if (!best || hits < best.hits) best = { p, hits };
        if (hits === 0) break;
      }
    }
    const p = best!.p;
    placed.push({ box, p });
    out.set(r.key, p);
  }
  return out;
}

/**
 * The curvature combs that are on (ADR 0320), under the curves they are of. They are left out of 「全部顯示」: a tooth at a sharp place is far longer than the sketch.
 * The place where a curve is bent most is marked with its radius, except on an arc or a circle, which is bent the same all along.
 */
function drawCombs(comb: CombView, geometry: Geometry, px: number, curves: OverlayCurve[], points: OverlayPoint[], labels: OverlayLabel[]): void {
  const shown = comb.ids.flatMap((id) => { const g = geometry.get(id); return bends(g) ? [[id, g] as [Id, Bent]] : []; });
  const { scale, limit } = comb.scale > 0 ? comb : combScale(shown.map(([, g]) => g)) ?? { scale: 0, limit: 0 };
  const drawn = combsOf(shown.map(([, g]) => g), { scale: scale * comb.factor, limit: limit * comb.factor, teeth: comb.teeth });
  shown.forEach(([id, g], i) => {
    for (const line of drawn[i]!.lines) curves.push({ points: line, color: SKETCH_COLORS.opChange, fit: false });
    for (const line of drawn[i]!.cut) curves.push({ points: line, color: SKETCH_COLORS.over, fit: false });
    if (g.type === 'arc' || g.type === 'circle') return;
    const at = tightest(g);
    if (!at) return;
    const inward = (at.left ? 18 : -18) * px;
    points.push({ p: at.p, color: SKETCH_COLORS.opChange, size: 7 });
    labels.push({ key: `comb:${id}`, p: [at.p[0] + at.n[0] * inward, at.p[1] + at.n[1] * inward], text: radiusText(at.radius), className: 'comb' });
  });
}

/** The smallest radius of a curve in words; none is left where the curve turns back on itself. */
export const radiusText = (radius: number): string => (radius < 5e-5 ? t('sketch.comb.cusp') : `R ${shown(radius)}`);

function previewCurves(shapes: PreviewShape[], px: number): OverlayCurve[] {
  return shapes.map((s): OverlayCurve => {
    switch (s.kind) {
      case 'line':
        return { points: [s.a, s.b], color: roleColor(s.role), dashed: (s.construction ?? false) || s.role === 'remove' };
      case 'box':
        return { points: [s.a, [s.b[0], s.a[1]], s.b, [s.a[0], s.b[1]], s.a], color: SKETCH_COLORS.dimension, dashed: true };
      case 'circle':
        return { points: sample({ type: 'circle', c: s.c, r: s.r, center: '', construction: false }, px), color: roleColor(s.role) };
      case 'arc':
        return { points: sample({ type: 'arc', c: s.c, r: s.r, a0: s.a0, a1: s.a1, center: '', start: '', end: '', construction: false }, px), color: roleColor(s.role) };
    }
  });
}

/**
 * The sketch being edited as a 2D overlay (C1.31 colours, C1.27 relation symbols, D6.2 dimensions,
 * D5.2 highlights and the tool's preview). Pure: the same inputs always draw the same picture.
 */
export function buildOverlay(frame: PlaneFrame, sketch: SketchFeature, solve: SketchSolvePayload | null, view: ControllerView, px: number, options: OverlayOptions): SketchOverlay {
  const geometry: Geometry = solve?.geometry ?? new Map<Id, SolvedGeometry>();
  const selected = new Set(view.selection);
  const highlighted = new Set([...(view.hover ? [view.hover] : []), ...view.picks]);
  const over = new Set([...(solve?.conflicting ?? []), ...(solve?.redundant ?? [])]);
  // What the selection is about, at both ends (G12): the relations naming a picked entity or one of its points, and the geometry a picked
  // relation names (with its points). Dimensions keep the selection display they already have; the axes and the origin can be picked and named too.
  const relationIds = new Set<Id>(view.selection.filter((id) => sketch.constraints.some((c) => c.id === id && !isDimension(c))));
  const about = new Set<Id>(view.selection.filter((id) => geometry.has(id) || id === SKETCH_ORIGIN || id === SKETCH_AXIS_H || id === SKETCH_AXIS_V));
  for (const e of sketch.entities) if (about.has(e.id)) for (const p of entityPoints(e)) about.add(p);
  const related = new Set<Id>(relationIds);
  for (const c of sketch.constraints) if (!related.has(c.id) && constraintRefs(c).some((r) => about.has(r))) related.add(c.id);
  const lit = new Set<Id>(about);
  for (const id of relationIds) {
    const c = sketch.constraints.find((x) => x.id === id);
    if (!c) continue;
    for (const r of constraintRefs(c)) {
      lit.add(r);
      const e = sketch.entities.find((x) => x.id === r);
      if (e) for (const p of entityPoints(e)) lit.add(p);
    }
  }
  const fallback: EntityStatus | undefined = solve?.status === 'fully' ? 'fully' : undefined;
  // what follows the model (C1.18) is drawn in its own colour: it is the model's, not the sketch's, to change
  const followed = new Set(sketch.entities.filter((e) => modelRefOf(e)).map((e) => e.id));
  const colorOf = (id: Id) =>
    selected.has(id) ? SKETCH_COLORS.selected : highlighted.has(id) || lit.has(id) ? SKETCH_COLORS.hover : followed.has(id) ? SKETCH_COLORS.reference : statusColor(solve?.entityStatus?.get(id) ?? fallback);

  const curves: OverlayCurve[] = [];
  const points: OverlayPoint[] = [];
  const labels: OverlayLabel[] = [];

  // the grid first, under everything else
  if (view.grid !== null && options.visible) curves.push(...gridCurves(options.visible, view.grid, px));
  // origin (C3.1): short red axes
  curves.push({ points: [[0, 0], [14 * px, 0]], color: SKETCH_COLORS.origin }, { points: [[0, 0], [0, 14 * px]], color: SKETCH_COLORS.origin });
  // the sketch's axes (ADR 0170, FreeCAD's H_Axis and V_Axis): across what is on the screen, dashed, lit like anything else under the cursor or selected
  const span = options.visible ?? { min: [-2000 * px, -2000 * px] as P2, max: [2000 * px, 2000 * px] as P2 };
  const axisColor = (id: Id) => (selected.has(id) ? SKETCH_COLORS.selected : highlighted.has(id) || lit.has(id) ? SKETCH_COLORS.hover : SKETCH_COLORS.origin);
  curves.push(
    { points: [[span.min[0], 0], [span.max[0], 0]], color: axisColor(SKETCH_AXIS_H), dashed: true, fit: false },
    { points: [[0, span.min[1]], [0, span.max[1]]], color: axisColor(SKETCH_AXIS_V), dashed: true, fit: false },
  );
  points.push({ p: [0, 0], color: highlighted.has(SKETCH_ORIGIN) || lit.has(SKETCH_ORIGIN) ? SKETCH_COLORS.hover : SKETCH_COLORS.origin, size: 6 });

  if (view.comb) drawCombs(view.comb, geometry, px, curves, points, labels);
  for (const [id, g] of geometry) {
    if (g.type === 'point') points.push({ p: g.p, color: colorOf(id), size: selected.has(id) || highlighted.has(id) ? 8 : 5 });
    else if (g.type === 'text') {
      const loops = textContours(g.text, {
        size: g.size,
        at: g.at,
        angle: g.angle,
        align: g.align,
        bold: g.bold,
        italic: g.italic,
      });
      for (const loop of loops) {
        const pts: P2[] = loop.map((seg) => (seg.kind === 'line' ? seg.a : seg.kind === 'arc' ? seg.from : seg.kind === 'spline' ? seg.points[0]! : seg.c));
        if (pts.length > 0) {
          pts.push(pts[0]!);
          curves.push({ points: pts, color: colorOf(id), dashed: g.construction });
        }
      }
    } else curves.push({ points: sample(g, px), color: colorOf(id), dashed: g.construction });
  }

  curves.push(...previewCurves(view.preview, px));
  // a crossing the dimension tool has picked is not a point of the sketch yet (ADR 0212)
  for (const p of view.pickedCrossings) points.push({ p, color: SKETCH_COLORS.hover, size: 8 });
  if (view.snap && view.snap.kind !== 'free') points.push({ p: view.snap.p, color: SKETCH_COLORS.hover, size: 9 });
  // the model edge the cursor is on (D5.3b), lit like a sketch element under the cursor; dashed when it is projected from outside the plane (C1 2026-10-14).
  // A pierce point is only the point drawn above.
  if (view.snap?.kind === 'model' && 'projected' in view.snap.item) {
    const q = view.snap.item.projected;
    if (q.kind === 'spline') {
      curves.push({ points: q.points, color: SKETCH_COLORS.hover, dashed: view.snap.item.off !== undefined });
    } else {
      const shape: SolvedGeometry =
        q.kind === 'line'
          ? { type: 'line', a: q.a, b: q.b, p1: '', p2: '', construction: false }
          : q.kind === 'circle'
            ? { type: 'circle', c: q.c, r: q.r, center: '', construction: false }
            : { type: 'arc', c: q.c, r: q.r, a0: Math.atan2(q.start[1] - q.c[1], q.start[0] - q.c[0]), a1: Math.atan2(q.end[1] - q.c[1], q.end[0] - q.c[0]), center: '', start: '', end: '', construction: false };
      curves.push({ points: sample(shape, px), color: SKETCH_COLORS.hover, dashed: view.snap.item.off !== undefined });
    }
  }
  // the dotted lines to the points the cursor lines up with (D5.3a)
  if (view.snap?.kind === 'free' && view.snap.align) {
    for (const target of [view.snap.align.h, view.snap.align.v]) {
      if (!target) continue;
      curves.push({ points: [target.p, view.snap.p], color: SKETCH_COLORS.guide, dashed: true });
      points.push({ p: target.p, color: SKETCH_COLORS.guide, size: 7 });
    }
  }
  // on the extension of a line: the dotted extension from its end to the point
  if (view.snap?.kind === 'extension') curves.push({ points: [view.snap.from, view.snap.p], color: SKETCH_COLORS.guide, dashed: true });
  // a collinear line is shown as the dotted extension of the line it continues
  if (view.snap && view.inferLine?.kind === 'collinear') {
    const ref = geometry.get(view.inferLine.line);
    if (ref?.type === 'line') {
      const far = Math.hypot(ref.a[0] - view.snap.p[0], ref.a[1] - view.snap.p[1]) > Math.hypot(ref.b[0] - view.snap.p[0], ref.b[1] - view.snap.p[1]) ? ref.a : ref.b;
      curves.push({ points: [far, view.snap.p], color: SKETCH_COLORS.guide, dashed: true });
    }
  }
  if (view.cursor && view.inference) {
    labels.push({ key: 'inference', p: add(view.cursor, [14 * px, -14 * px]), text: view.inference, className: 'hint' });
  }
  if (options.dimensionPreview) {
    labels.push({ key: 'dimension-preview', p: add(options.dimensionPreview.at, [16 * px, 16 * px]), text: options.dimensionPreview.text, className: 'dimension preview' });
  }
  // what the solver probed as still movable for the selected point (G13): one arrow per probed axis, along the displacement the solver
  // actually made — a probe result, not a guess from a colour; the panel's hint says the probed axes are not independent degrees of freedom
  if (options.dofMotion) {
    for (const probe of options.dofMotion.probes) {
      for (const poly of arrowPoints(options.dofMotion.at, probe.delta, px)) curves.push({ points: poly, color: SKETCH_COLORS.under });
      labels.push({ key: `motion:${probe.axis}`, p: add(arrowTip(options.dofMotion.at, probe.delta, px), [10 * px, 10 * px]), text: t('overlay.motionProbe', { axis: probe.axis.toUpperCase() }), className: 'motion' });
    }
  }
  // what a hovered fix of an over-defined sketch would make of the geometry (G13): the entities that move, dashed, before anything is applied
  if (options.fixPreview) {
    for (const shape of options.fixPreview.shapes) curves.push({ points: sample(shape, px), color: SKETCH_COLORS.opChange, dashed: true });
    labels.push({ key: 'fix-preview', p: add(options.fixPreview.at, [14 * px, -14 * px]), text: t(options.fixPreview.moved ? 'sketch.diagnose.preview' : 'sketch.diagnose.previewStatic'), className: 'hint' });
  }

  // dimensions (D6.2) laid out outside the geometry with staggered non-overlapping tiers
  const pts = [...geometry.values()].flatMap((g) => (g.type === 'point' ? [g.p] : []));
  const center: P2 = pts.length ? [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length] : [0, 0];
  const proposed = new Map(view.autoDimensions?.filter(row => row.checked || !row.accepted).map(row => [row.dimension.id, row]));
  const allConstraints = [...sketch.constraints, ...[...proposed.values()].map(row => row.dimension)].map((c) =>
    isDimension(c) && view.dimensionDrag?.id === c.id ? { ...c, labelPosition: view.dimensionDrag.position } : c,
  );
  const layouts = layoutSketchDimensions(allConstraints, geometry, px, center);
  for (const c of allConstraints) {
    if (!isDimension(c)) continue;
    const layout = layouts.get(c.id);
    if (!layout) continue;
    const preview = proposed.get(c.id);
    const state = selected.has(c.id) ? 'selected' : over.has(c.id) || preview?.accepted === false ? 'over' : '';
    const color = state === 'selected' ? SKETCH_COLORS.selected : state === 'over' ? SKETCH_COLORS.over : SKETCH_COLORS.dimension;
    const text = layout.text;
    for (const [a, b] of layout.segments) curves.push({ points: [a, b], color, dashed: !!preview });
    labels.push({ key: `${preview ? 'auto-preview' : 'dim'}:${c.id}`, p: text, text: dimensionLabel(c, options.values?.get(c.id), measuredText(c, geometry), options.precision), className: `dimension ${state}${preview ? ' preview' : ''}${c.driving === false ? ' driven' : ''}`, interactive: !preview, title: preview ? undefined : c.label ?? t('overlay.editDimension') });
  }

  // relation symbols (C1.27, G12): the ones the selection is about are lit at both ends and take the spots beside their anchors; the ones
  // that have nothing to do with it fold back while something is picked (a conflicting one never folds); and no symbol is placed on another,
  // so every one stays on clear ground and clickable. The panel's list keeps every relation regardless.
  if (options.showRelations) {
    const symbols: { request: RelationLabelRequest; c: SketchConstraint }[] = [];
    for (const c of sketch.constraints) {
      if (isDimension(c)) continue;
      const first = constraintRefs(c)[0];
      const anchor = first === undefined ? null : anchorOf(geometry, first);
      if (!anchor) continue;
      symbols.push({ request: { key: `rel:${c.id}`, text: RELATION_SYMBOL[c.type], anchor, rank: related.has(c.id) ? 0 : 1 }, c });
    }
    const where = layoutRelationLabels(symbols.map((s) => s.request), px);
    for (const { request: r, c } of symbols) {
      const state = selected.has(c.id) ? 'selected' : over.has(c.id) ? 'over' : related.has(c.id) ? 'related' : '';
      const fold = view.selection.length > 0 && state === '' && !over.has(c.id);
      labels.push({
        key: r.key,
        p: where.get(r.key) ?? r.anchor,
        text: r.text,
        className: `relation ${state}${fold ? ' dim' : ''}`,
        interactive: true,
        title: t('overlay.relationTip', { name: RELATION_LABEL[c.type] }),
      });
    }
  }

  return { frame, curves, points, labels };
}
