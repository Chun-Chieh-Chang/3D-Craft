import { projectionReferenceLines } from './projectionRefs';
import { cadScene } from './cadScene';
import type { CadDrawing, CadLayer } from '@3db/model';
import { bendTableItems } from './bendTable';
import { getLocale, t, withLocale } from '@3db/i18n';
import { autoHatchStyle, axesOf, baseDimStyle, DIM_STYLE_DEFAULT, docViews, hatchPartsOf, hatchStyleOf, displayOf, isCorner, isDerived, isShaded, lineGroupOf, page, profileOf, DRAWING_PROFILES, type DrawingProfile, type LineGroup, resolveDimStyle, resolveTitleStyle, sectionEndDirections, sheetTemplateOf, standardOf, type HatchStyle, type CropDrawingView, type DetailDrawingView, type DimStyle, type DrawingDoc, type DrawingSheet, type DrawingView, type Id, type Scale, type LocalSectionDrawingView, type SectionDrawingView, type TitleField, type ViewFeature, normalizedViewAxes, rightOf, sheetUp, type ViewAxes } from '@3db/model';
import type { ShadeImage } from './shade';
import { boltCircleOf } from './boltCircle';
import { centreItems, holeRows, holeTableBox, holeTableItems, threadItems, type HoleRow } from './annotation';
import { annotationItems } from './gdt';
import { balloonSpots, bomTableBox, bomTableItems, spotItems, type BalloonSpot, type ViewBom } from './bomTable';
import { evaluateDimension, type DimensionOutcome, type DimensionTextPart, type ElementsResult } from './dimension';
import { circlePolyline, clipToOutline, clipToBand, hatch, outlinePoints, type Polyline } from './geometry';
import { layoutViews, ratio, resolveLines, scaleOf, toSheet, type PlacedView, type ViewLines } from './layout';
import { fittedTitleHeight, INDUSTRIAL_TITLE_BLOCK, sheetMetrics, textWidthMm, TITLE_FIT_MIN, titleCells, wrapPaperText, type Rect, type SheetMetrics } from './sheet';
import { surfaceFinishItems } from './surfaceFinish';
import { generalToleranceItems } from './generalToleranceTable';
import { currentDrawingRevision, DRAWING_TEXT_WIDTH, generalToleranceName, viewCaptionShown } from '@3db/model';
import { drawingSheetMetrics, revisionTableItems } from './revisionTable';

/**
 * What a drawing is as lines and text on the sheet (C16, F3.1, F3.2): one list of polylines and texts in sheet millimetres (origin at the lower left corner,
 * y up), each line with the style it is drawn in. The SVG of the screen, the DXF and the PDF are all written from it, so they cannot disagree.
 */

export type LineStyle = 'visible' | 'hidden' | 'center' | 'thin' | 'frame' | 'dimension';

/** How a style is drawn: the width of the line in mm, its dashes (on, off, … in mm), and the layer and linetype of the DXF. */
export interface LineLook {
  width: number;
  dash: number[] | null;
  layer: string;
  linetype: string;
}
export type LineStyles = Record<LineStyle, LineLook>;

/** How a profile's line group draws each style (ADR 0260): visible lines thick, hidden lines medium, the others thin, with the profile's dashes and frame line. */
function stylesOf(p: DrawingProfile, g: LineGroup): LineStyles {
  return {
    visible: { width: g.thick, dash: null, layer: 'VISIBLE', linetype: 'CONTINUOUS' },
    hidden: { width: g.medium, dash: [...p.hiddenDash], layer: 'HIDDEN', linetype: 'DASHED' },
    center: { width: g.thin, dash: [...p.centerDash], layer: 'CENTER', linetype: p.centerLinetype },
    thin: { width: g.thin, dash: null, layer: 'THIN', linetype: 'CONTINUOUS' },
    frame: { width: p.frameLine, dash: null, layer: 'FRAME', linetype: 'CONTINUOUS' },
    dimension: { width: g.thin, dash: null, layer: 'DIMENSION', linetype: 'CONTINUOUS' },
  };
}

/** How each style is drawn to ISO (a sheet that names no standard, or ISO): the same on every size, from `DRAWING_PROFILES.ISO`. */
export const LINE_STYLES: LineStyles = stylesOf(DRAWING_PROFILES.ISO, DRAWING_PROFILES.ISO.lines.A3);

/** How each style is drawn on a sheet (ADR 0260): its standard's profile and its size's line group. An ISO sheet's is `LINE_STYLES` itself. */
export function lineStylesFor(sheet: Pick<DrawingSheet, 'size' | 'standard'>): LineStyles {
  return standardOf(sheet) === 'ISO' ? LINE_STYLES : stylesOf(profileOf(sheet), lineGroupOf(sheet));
}

export interface ScenePolyline {
  layer?: string;
  byLayer?: boolean;
  kind: 'polyline';
  /** What on the sheet drew it, when it is not a dimension (`group`): 「view:<id>」 for a view's own lines, an annotation's or a finish's id (ADR 0256). Only checks read it. */
  owner?: string;
  /** The dimension (by id) this line is drawn for: a DXF writes it into the dimension's block, the other outputs draw it as it is. */
  group?: string;
  /** Optional `#RRGGBB` ink color; absent draws black (`#000000`). */
  color?: string;
  /** x, y, x, y … */
  points: number[];
  style: LineStyle;
  closed?: boolean;
  /** A closed polyline filled in (an arrowhead). */
  filled?: boolean;
  /** Its own line width (mm) instead of its style's (a dimension drawn in a style of its own, ADR 0146). */
  width?: number;
}

/**
 * The shading of a view (ADR 0146): its image put on the sheet, `at` its lower left corner and `w` × `h` its size (mm), under every line; a detail's is cut to
 * its circle (`clip`, on the sheet).
 */
export interface SceneImage {
  view: string;
  at: [number, number];
  w: number;
  h: number;
  image: ShadeImage;
  clip?: { centre: [number, number]; radius: number };
}

export interface SceneText {
  layer?: string;
  byLayer?: boolean;
  viewCaption?: Id;
  detailLabel?: Id;
  stackedTolerance?: boolean;
  kind: 'text';
  /** As a polyline's `owner`. */
  owner?: string;
  /** Optional `#RRGGBB` ink color; absent draws black (`#000000`). */
  color?: string;
  /** The dimension (by id) this text is drawn for. */
  group?: string;
  /** The left end of the text's baseline (or its middle or right end, by `anchor`). */
  at: [number, number];
  text: string;
  /** Height of the capital letters, mm. */
  height: number;
  anchor?: 'left' | 'center' | 'right';
  /** Degrees counter-clockwise. */
  angle?: number;
}

export type SceneItem = ScenePolyline | SceneText;

type P2 = [number, number];

/**
 * What a CAD program needs to know of a dimension to keep it a dimension (D-2, ADR 0102): its kind and the definition points of a DXF DIMENSION, in sheet millimetres.
 * The lines and text it is drawn with are the scene's items of the same `group`; the text is the one the model's number made, written over what the CAD would measure.
 */
export type SceneDimensionGeometry =
  /** Linear: where the two extension lines start, a point on the dimension line, and for a horizontal or vertical one the angle of the dimension line (0 or 90). */
  | { kind: 'linear'; a: P2; b: P2; line: P2; rotation?: number }
  /** Diameter: the two ends of the dimension line on the circle, and the length of the leader. */
  | { kind: 'diameter'; far: P2; near: P2; leader: number }
  /** Radius: the centre, a point on the circle and the length of the leader. */
  | { kind: 'radius'; centre: P2; near: P2; leader: number }
  /** Angle between two lines: each as the two points it runs through (from the vertex out), and a point on the arc. */
  | { kind: 'angular'; first: [P2, P2]; second: [P2, P2]; arc: P2 };

export interface SceneDimension {
  layer?: string;
  color?: string;
  byLayer?: boolean;
  id: string;
  text: string;
  /** The text's parts when it stacks deviations (`DimensionOutcome.parts`): a DXF writes them stacked. */
  parts?: DimensionTextPart[];
  /** Where the middle of the text is. */
  textAt: P2;
  geometry: SceneDimensionGeometry;
}

export interface Scene {
  cadSource?: CadDrawing;
  cadLayers?: CadLayer[];
  cadOrigin?: [number, number];
  width: number;
  height: number;
  items: SceneItem[];
  /** The dimensions of the drawing as dimensions, for a DXF (the items of each are marked with its id as `group`). */
  dimensions?: SceneDimension[];
  /** The shaded views' images, drawn first, under the items (ADR 0146). A DXF has no images and leaves them out. */
  images?: SceneImage[];
  /** The drawing's dimension style, which a DXF writes as its dimension style. */
  dimStyle?: Required<DimStyle>;
  /** How each line style is drawn on this sheet (ADR 0260); absent: `LINE_STYLES` (ISO). Every output reads it, so the PDF, SVG, DXF and picture agree. */
  lines?: LineStyles;
}

/** How a scene draws each line style: its sheet's, or ISO's for a scene that says nothing. */
export const sceneLines = (scene: Pick<Scene, 'lines'>): LineStyles => scene.lines ?? LINE_STYLES;


const rect = (r: Rect, style: LineStyle): ScenePolyline => ({ kind: 'polyline', points: [r.x, r.y, r.x + r.w, r.y, r.x + r.w, r.y + r.h, r.x, r.y + r.h], style, closed: true });

/** The text of a scale: 「1:2」, 「5:1」. */
export const scaleText = (s: readonly [number, number]) => `${s[0]}:${s[1]}`;

/** Generic bilingual industrial title block, projection symbol box, and bottom-left revision table (v45). */
function industrialSheetItems(doc: DrawingDoc, m: SheetMetrics): SceneItem[] {
  const pg = page(doc);
  const tb = m.titleBlock;
  const sx = tb.w / INDUSTRIAL_TITLE_BLOCK.width;
  const tx = (x: number) => tb.x + x * sx;
  const ty = (y: number) => tb.y + y;
  const line = (x0: number, y0: number, x1: number, y1: number, style: LineStyle = 'thin'): ScenePolyline => ({
    kind: 'polyline',
    points: [tx(x0), ty(y0), tx(x1), ty(y1)],
    style,
  });

  const projW = INDUSTRIAL_TITLE_BLOCK.projectionBoxWidth * sx;
  const projH = INDUSTRIAL_TITLE_BLOCK.projectionBoxHeight;
  const projBox: Rect = { x: tb.x + tb.w - projW, y: tb.y + tb.h, w: projW, h: projH };

  const items: SceneItem[] = [
    rect(m.frame, 'frame'),
    rect(tb, 'frame'),
    rect(projBox, 'frame'),
  ];

  // Projection symbol (first-angle or third-angle) inside projBox
  {
    const bx = projBox.x;
    const cy = projBox.y + projH / 2;
    const rOuter = Math.min(3.4, 3.4 * sx);
    const rInner = rOuter * 0.5;
    const circleCx = pg.sheet.projection === 'third' ? bx + 7.5 * sx : bx + 20.5 * sx;
    const trapX0 = pg.sheet.projection === 'third' ? bx + 15.5 * sx : bx + 5.3 * sx;
    const trapX1 = pg.sheet.projection === 'third' ? bx + 22.7 * sx : bx + 12.5 * sx;
    const halfSmall = rInner;
    const halfLarge = rOuter;
    const [h0, h1] = pg.sheet.projection === 'third' ? [halfSmall, halfLarge] : [halfLarge, halfSmall];

    items.push({ kind: 'polyline', points: circlePolyline([circleCx, cy], rOuter, 36), style: 'thin', closed: true });
    items.push({ kind: 'polyline', points: circlePolyline([circleCx, cy], rInner, 36), style: 'thin', closed: true });
    items.push({ kind: 'polyline', points: [circleCx - rOuter - 1.1, cy, circleCx + rOuter + 1.1, cy], style: 'center' });
    items.push({ kind: 'polyline', points: [circleCx, cy - rOuter - 1.1, circleCx, cy + rOuter + 1.1], style: 'center' });

    items.push({ kind: 'polyline', points: [trapX0, cy - h0, trapX1, cy - h1, trapX1, cy + h1, trapX0, cy + h0], style: 'thin', closed: true });
    items.push({ kind: 'polyline', points: [trapX0 - 1.1, cy, trapX1 + 1.1, cy], style: 'center' });
  }

  // Title block grid lines (local coordinates: x in 0..180, y in 0..64)
  items.push(
    // Main horizontal divider between tolerance/classification (44..64) and specs/company (0..44)
    line(0, 44, 180, 44),
    // Top-left general tolerances (0..108, 44..64)
    line(108, 44, 108, 64),
    line(0, 50, 108, 50),
    line(27, 50, 27, 64),
    line(54, 50, 54, 64),
    line(81, 50, 81, 64),
    line(0, 59, 54, 59),
    line(81, 54.67, 108, 54.67),
    line(81, 59.33, 108, 59.33),
    // Bottom section vertical split (0..96 vs 96..180)
    line(96, 0, 96, 44),
    // Bottom-left specs & sign-off (0..96, 0..44)
    line(0, 35, 96, 35),
    line(0, 27, 96, 27),
    line(0, 18, 96, 18),
    line(0, 9, 96, 9),
    line(52, 0, 52, 44),
    line(74, 0, 74, 44),
    line(30, 0, 30, 27),
    line(17, 18, 17, 27),
    // Bottom-right company & part identification (96..180, 0..44)
    line(96, 27, 180, 27),
    line(96, 17, 180, 17),
    line(96, 8, 180, 8),
    line(148, 35.5, 180, 35.5),
    line(148, 27, 148, 44),
    line(164, 27, 164, 44),
    line(118, 8, 118, 27),
    line(142, 0, 142, 8),
  );

  const centered = (x0: number, x1: number, y0: number, y1: number, raw: string, baseHeight: number, maxLines = 1) => {
    const text = raw.trim();
    if (!text) return;
    const cellW = (x1 - x0) * sx;
    const cx = tx((x0 + x1) / 2);
    if (maxLines <= 1) {
      const h = fittedTitleHeight(text, baseHeight, cellW, true);
      items.push({ kind: 'text', at: [cx, ty((y0 + y1 - h) / 2)], text, height: h, anchor: 'center' });
      return;
    }
    const availW = Math.max(2, cellW - 3);
    let h = baseHeight;
    let lines = wrapPaperText(text, availW, (s) => textWidthMm(s, h));
    while (lines.length > maxLines && h > TITLE_FIT_MIN) {
      h = Math.max(TITLE_FIT_MIN, h * 0.88);
      lines = wrapPaperText(text, availW, (s) => textWidthMm(s, h));
    }
    const shown = lines.slice(0, maxLines);
    const gap = Math.max(0.6, h * 0.35);
    const totalH = shown.length * h + (shown.length - 1) * gap;
    const startTop = (y0 + y1 + totalH) / 2;
    shown.forEach((ln, idx) => {
      const lineH = fittedTitleHeight(ln, h, cellW, true);
      items.push({ kind: 'text', at: [cx, ty(startTop - (idx + 1) * h - idx * gap)], text: ln, height: lineH, anchor: 'center' });
    });
  };

  const bilingual = (x0: number, x1: number, y0: number, y1: number, packed: string, topBase = 2.2, botBase = 2.0) => {
    const parts = packed.split('\n');
    if (parts.length < 2) {
      centered(x0, x1, y0, y1, parts[0] ?? '', topBase);
      return;
    }
    const [topText, botText] = [parts[0]!, parts[1]!];
    const cellW = (x1 - x0) * sx;
    const cx = tx((x0 + x1) / 2);
    const zhH = fittedTitleHeight(topText, topBase, cellW, true);
    const enH = fittedTitleHeight(botText, botBase, cellW, true);
    const gap = Math.max(0.5, ((y1 - y0) - zhH - enH) / 3);
    items.push({ kind: 'text', at: [cx, ty(y1 - gap - zhH)], text: topText, height: zhH, anchor: 'center' });
    items.push({ kind: 'text', at: [cx, ty(y0 + gap)], text: botText, height: enH, anchor: 'center' });
  };

  // with the unspecified tolerances set, their table is the one place they are written (ADR 0299): the template's own cells stay empty
  const title = pg.sheet.generalTolerance ? { ...pg.title, tolAngle: undefined, tolFraction: undefined, tolDec1: undefined, tolDec2: undefined, tolDec3: undefined } : pg.title;
  const revision = currentDrawingRevision(doc) ?? title.revision ?? '';
  const pageNum = (doc.outputPage?.index ?? 0) + 1;
  const pageTotal = doc.outputPage?.total ?? doc.pages.length;

  // Top-left general tolerance headers & user values (blank by default)
  centered(0, 27, 50, 59, 'ANGLES', 2.2);
  centered(27, 54, 50, 59, 'FRACTIONAL', 2.2);
  centered(54, 81, 50, 64, 'DECIMALS/MM', 2.2);
  centered(0, 27, 59, 64, title.tolAngle ?? '', 2.3);
  centered(27, 54, 59, 64, title.tolFraction ?? '', 2.3);
  {
    const tolRows: [number, number, string, string | undefined][] = [
      [59.33, 64, '.X', title.tolDec1],
      [54.67, 59.33, '.XX', title.tolDec2],
      [50, 54.67, '.XXX', title.tolDec3],
    ];
    for (const [y0, y1, prefix, val] of tolRows) {
      const lblH = fittedTitleHeight(prefix, 2.1, 8 * sx, true);
      items.push({ kind: 'text', at: [tx(82.5), ty((y0 + y1 - lblH) / 2)], text: prefix, height: lblH });
      if (val) centered(89, 107.5, y0, y1, val, 2.2);
    }
  }
  {
    const banner = t('drawing.industrial.tolerances');
    const h = fittedTitleHeight(banner, 2.3, 108 * sx, true);
    items.push({ kind: 'text', at: [tx(2), ty((44 + 50 - h) / 2)], text: banner, height: h });
  }

  // Top-right dimension classification legend (vector triangles for PDF/SVG/DXF parity)
  centered(108, 180, 59.2, 64, t('drawing.industrial.dimClass'), 2.2);
  {
    const row1Y = 55.1;
    const row2Y = 50.1;
    const row3Y = 45.3;
    const triCx = tx(116.5);
    const triHalf = 1.5 * sx;
    const triTop = 2.6;
    const splitClass = (raw: string): [string | null, string] => {
      const parts = raw.split('\t');
      return parts.length >= 2 ? [parts[0]!, parts[1]!] : [null, parts[0]!];
    };
    const [c1Zh, c1En] = splitClass(t('drawing.industrial.critical'));
    const [c2Zh, c2En] = splitClass(t('drawing.industrial.major'));
    const [c3Zh, c3En] = splitClass(t('drawing.industrial.minor'));

    // Row 1: 1 ▲ CRITICAL
    items.push({ kind: 'text', at: [tx(111), ty(row1Y)], text: '1', height: 2.1 });
    items.push({
      kind: 'polyline',
      points: [triCx - triHalf, ty(row1Y + 0.1), triCx + triHalf, ty(row1Y + 0.1), triCx, ty(row1Y + triTop)],
      style: 'thin',
      closed: true,
      filled: true,
    });
    if (c1Zh) {
      items.push({ kind: 'text', at: [tx(120), ty(row1Y)], text: c1Zh, height: 2.1 });
      items.push({ kind: 'text', at: [tx(141), ty(row1Y)], text: c1En, height: 2.0 });
    } else {
      items.push({ kind: 'text', at: [tx(121), ty(row1Y)], text: c1En, height: 2.0 });
    }

    // Row 2: 2 (half-filled triangle) MAJOR
    items.push({ kind: 'text', at: [tx(111), ty(row2Y)], text: '2', height: 2.1 });
    items.push({
      kind: 'polyline',
      points: [triCx - triHalf, ty(row2Y + 0.1), triCx + triHalf, ty(row2Y + 0.1), triCx, ty(row2Y + triTop)],
      style: 'thin',
      closed: true,
    });
    items.push({
      kind: 'polyline',
      points: [triCx - triHalf, ty(row2Y + 0.1), triCx + triHalf, ty(row2Y + 0.1), triCx + triHalf * 0.5, ty(row2Y + triTop * 0.5)],
      style: 'thin',
      closed: true,
      filled: true,
    });
    if (c2Zh) {
      items.push({ kind: 'text', at: [tx(120), ty(row2Y)], text: c2Zh, height: 2.1 });
      items.push({ kind: 'text', at: [tx(141), ty(row2Y)], text: c2En, height: 2.0 });
    } else {
      items.push({ kind: 'text', at: [tx(121), ty(row2Y)], text: c2En, height: 2.0 });
    }

    // Row 3: 3 ALL OTHERS MINOR
    items.push({ kind: 'text', at: [tx(111), ty(row3Y)], text: '3', height: 2.1 });
    if (c3Zh) {
      items.push({ kind: 'text', at: [tx(120), ty(row3Y)], text: c3Zh, height: 2.1 });
      items.push({ kind: 'text', at: [tx(141), ty(row3Y)], text: c3En, height: fittedTitleHeight(c3En, 2.0, 38 * sx, true) });
    } else {
      items.push({ kind: 'text', at: [tx(121), ty(row3Y)], text: c3En, height: fittedTitleHeight(c3En, 2.0, 56 * sx, true) });
    }
  }

  // Bottom-left specs & sign-off
  bilingual(0, 52, 35, 44, t('drawing.industrial.material'));
  bilingual(52, 74, 35, 44, t('drawing.industrial.finish'));
  bilingual(74, 96, 35, 44, t('drawing.industrial.scale'));

  centered(0, 52, 27, 35, title.material ?? '', 2.8);
  centered(52, 74, 27, 35, title.finish ?? '', 2.6);
  centered(74, 96, 27, 35, scaleText(pg.sheet.scale), 2.8);

  bilingual(0, 17, 18, 27, t('drawing.industrial.unit'), 2.1, 1.9);
  centered(17, 30, 18, 27, pg.sheet.unit ?? 'mm', 3.0);
  bilingual(30, 52, 18, 27, t('drawing.industrial.app'), 2.1, 1.9);
  bilingual(52, 74, 18, 27, t('drawing.industrial.ckd'), 2.1, 1.9);
  bilingual(74, 96, 18, 27, t('drawing.industrial.dra'), 2.1, 1.9);

  bilingual(0, 30, 9, 18, t('drawing.industrial.by'), 2.1, 1.9);
  centered(30, 52, 9, 18, title.approvedBy ?? '', 2.6);
  centered(52, 74, 9, 18, title.checkedBy ?? '', 2.6);
  centered(74, 96, 9, 18, title.drafter ?? '', 2.6);

  bilingual(0, 30, 0, 9, t('drawing.industrial.date'), 2.1, 1.9);
  centered(30, 52, 0, 9, title.approvedDate ?? '', 2.4);
  centered(52, 74, 0, 9, title.checkedDate ?? '', 2.4);
  centered(74, 96, 0, 9, title.date ?? '', 2.4);

  // Bottom-right company & part identification
  {
    const compZh = (title.company ?? '').trim();
    const compEn = (title.companyEn ?? '').trim();
    if (compZh && compEn) {
      centered(96, 148, 35.5, 44, compZh, 3.6);
      centered(96, 148, 27, 35.5, compEn, 3.0);
    } else if (compZh || compEn) {
      centered(96, 148, 27, 44, compZh || compEn, 3.8);
    }
  }
  centered(148, 164, 35.5, 44, 'REV', 2.6);
  centered(164, 180, 35.5, 44, revision, 3.2);
  centered(148, 164, 27, 35.5, 'PAGE', 2.5);
  centered(164, 180, 27, 35.5, `${pageNum}/${pageTotal}`, 3.0);

  bilingual(96, 118, 17, 27, t('drawing.industrial.desc'), 2.1, 1.9);
  centered(118, 180, 17, 27, title.drawingName ?? '', 3.0, 2);

  bilingual(96, 118, 8, 17, t('drawing.industrial.partNo'), 2.1, 1.9);
  centered(118, 180, 8, 17, title.drawingNo ?? '', 3.6);

  {
    const label = t('drawing.industrial.fileNo');
    const h = fittedTitleHeight(label, 2.3, 46 * sx, true);
    items.push({ kind: 'text', at: [tx(119), ty((0 + 8 - h) / 2)], text: label, height: h, anchor: 'center' });
  }
  centered(142, 180, 0, 8, title.fileNo ?? '', 2.7);

  const revisions = revisionTableItems(doc, m.frame);
  if (revisions) items.push(...revisions.items);
  return items;
}

/** The frame and the title block with what the document says in it, written at the heights the drawing's title style gives (ADR 0150). */
export function sheetItems(doc: DrawingDoc): SceneItem[] {
  const pg = page(doc);
  const m = sheetMetrics(pg.sheet);
  const general = pg.sheet.generalTolerance && m.generalToleranceBox ? generalToleranceItems(pg.sheet.generalTolerance, m.generalToleranceBox, pg.sheet.unit ?? 'mm') : [];
  if (sheetTemplateOf(pg.sheet) === 'industrial') return [...industrialSheetItems(doc, m), ...general];
  const style = resolveTitleStyle(pg.sheet.titleStyle);
  const items: SceneItem[] = [rect(m.frame, 'frame'), rect(m.titleBlock, 'frame')];
  const values: Record<string, string> = {
    ...pg.title,
    // the table beside the block says the values; the cell names the rule unless the user wrote their own text (ADR 0299)
    ...(pg.sheet.generalTolerance && !(pg.title.generalTolerance ?? '').trim() ? { generalTolerance: generalToleranceName(pg.sheet.generalTolerance) } : {}),
    revision: currentDrawingRevision(doc) ?? pg.title.revision ?? '',
    scale: scaleText(pg.sheet.scale),
    sheet: pg.sheet.size,
    unit: pg.sheet.unit ?? 'mm',
    projection: t(`drawing.projection.${pg.sheet.projection}`),
  };
  for (const c of titleCells(style.rowHeights)) {
    const x = m.titleBlock.x + c.x;
    const y = m.titleBlock.y + c.y;
    // the lines between cells are the cells' own borders; the block's outer line is already there
    items.push(rect({ x, y, w: c.w, h: c.h }, 'thin'));
    // the name hangs 0.8 mm below the top of the cell at whatever height — at ISO's 2.2 mm that is exactly where it has always stood
    const label = t(`drawing.title.${c.field}`);
    const labelHeight = fittedTitleHeight(label, style.label, c.w, style.fit);
    items.push({ kind: 'text', at: [x + 1, y + c.h - 0.8 - labelHeight], text: label, height: labelHeight });
    const text = values[c.field] ?? '';
    if (text) {
      const scalePct = style.fieldScales[c.field] ?? 100;
      const baseHeight = (c.large ? style.title : style.value) * (scalePct / 100);
      const height = fittedTitleHeight(text, baseHeight, c.w, style.fit);
      items.push({ kind: 'text', at: [x + 2, y + (c.large ? 3.5 : 2.2)], text, height });
    }
  }
  const revisions = revisionTableItems(doc, m.frame);
  if (revisions) items.push(...revisions.items);
  items.push(...general);
  return items;
}


/** Whether a view draws its hidden lines: in its display style 「隱藏線可見」 (dashed) or 「線架構」 (as visible lines). */
export const showsHidden = (v: DrawingView): boolean => {
  const d = displayOf(v);
  return d === 'hiddenVisible' || d === 'wireframe';
};

/** The spacing of hatch lines on the sheet (ISO 128-50: 1.5 to 3 mm for small areas, up to 10 for large). */
export const HATCH_SPACING = 3;

/**
 * The break lines of a view (B2.7): a zigzag across it at each end of the band left out, drawn thin as a break line is (ISO 128-30). In drawn coordinates the near
 * line stands at `from` and the far one at `from + gap`: `toSheet` maps the view's own coordinates, so it cannot be used for the far line (it would put both at `from`).
 */
function breakItems(placed: PlacedView, box: ViewLines['box']): ScenePolyline[] {
  const b = placed.break;
  if (!b || !box) return [];
  const across = b.axis === 0 ? 1 : 0;
  const lo = box.min[across] - 3;
  const hi = box.max[across] + 3;
  const n = 8;
  const items: ScenePolyline[] = [];
  for (const edge of [b.from, b.from + b.gap]) {
    const points: number[] = [];
    for (let i = 0; i <= n; i++) {
      const c = lo + ((hi - lo) * i) / n;
      const lean = (i % 2 === 0 ? -1 : 1) * 1.5;
      const p: [number, number] = b.axis === 0 ? [edge + lean, c] : [c, edge + lean];
      points.push(placed.at[0] + (p[0] - placed.centre[0]) * placed.scale, placed.at[1] + (p[1] - placed.centre[1]) * placed.scale);
    }
    items.push({ kind: 'polyline', points, style: 'thin' });
  }
  return items;
}

/** A view's lines moved and scaled to where the view is on the sheet; for a section, the hatching of the faces it cut. */
export function viewItems(view: DrawingView, lines: ViewLines | null | undefined, placed: PlacedView, hatchStyle: Readonly<HatchStyle> = hatchStyleOf(view), hatchParts: ReadonlyMap<string, Readonly<Partial<HatchStyle>>> = hatchPartsOf(view)): ScenePolyline[] {
  if (!lines) return [];
  const move = (line: readonly number[]): number[] => {
    const out: number[] = [];
    for (let i = 0; i < line.length; i += 2) out.push(...toSheet(placed, line[i]!, line[i + 1]!));
    return out;
  };
  const items: ScenePolyline[] = [];
  const display = displayOf(view);
  // a broken view (B2.7) leaves its band out, so a line that crosses it is cut at the band's ends rather than drawn across the gap
  const brk = placed.break;
  const cut = (l: readonly number[]): readonly (readonly number[])[] => (brk ? clipToBand(l, brk.axis, brk.from, brk.to) : [l]);
  const draw = (ls: readonly Polyline[] | undefined, style: LineStyle): void => {
    for (const l of ls ?? []) for (const piece of cut(l)) items.push({ kind: 'polyline', points: move(piece), style });
  };
  // the display style (ADR 0146): a wireframe draws the hidden edges as the visible ones; a shaded view without edges, neither
  if (showsHidden(view)) draw(lines.hidden, display === 'wireframe' ? 'visible' : 'hidden');
  if (display !== 'shaded') draw(lines.visible, 'visible');
  draw(lines.center, 'center');
  // the tangent edges (B2.3): the smooth lines where two faces meet, drawn thin. They are drawn as before unless the view leaves them out
  if (display !== 'shaded' && view.showTangentEdges !== false) draw(lines.tangent, 'thin');
  // the hidden ones (ADR 0146 §7) only where the hidden lines are drawn: dashed with them, or thin in a wireframe, which draws every edge alike. Drawn in
  // any other style they would be lines across the faces in front of them — on a shaded view, lines that the shading says are not there
  if (showsHidden(view) && view.showTangentEdges !== false) draw(lines.tangentHidden, display === 'wireframe' ? 'thin' : 'hidden');
  if (lines.cut) {
    const regions = lines.cutRegions ?? [{ component: '', order: 0, cut: lines.cut }];
    for (const region of regions) {
      const { angle, spacing } = { ...autoHatchStyle(hatchStyle, region.order), ...hatchParts.get(region.component) };
      let strokes = hatch(region.cut, spacing / placed.scale, angle * Math.PI / 180);
      for (const outline of lines.hatchClip ?? []) strokes = strokes.flatMap(l => clipToOutline(l, outline));
      draw(strokes, 'thin');
    }
  }
  items.push(...breakItems(placed, lines.box));
  return items;
}

/** A shaded view's image where the view is on the sheet (ADR 0146); none when the view is not shaded or its image has not come. */
export function viewImage(view: DrawingView, lines: ViewLines | null | undefined, placed: PlacedView): SceneImage | null {
  const img = lines?.shade;
  if (!img || !isShaded(displayOf(view))) return null;
  // a broken view is not shaded (B2.7): its image is one picture of the whole part and cannot be cut at the band, and drawing it squeezed would be a wrong picture
  if (placed.break) return null;
  // a cropped view is not shaded either (B2.7): its image is one picture of the whole view and the sheet's images can only be cut to a circle, so it would be a wrong picture
  if (view.kind === 'crop') return null;
  const at = toSheet(placed, img.box.min[0], img.box.min[1]);
  const top = toSheet(placed, img.box.max[0], img.box.max[1]);
  const clip = lines.shadeClip ? { centre: toSheet(placed, lines.shadeClip.centre[0], lines.shadeClip.centre[1]), radius: lines.shadeClip.radius * placed.scale } : undefined;
  return { view: view.id, at, w: top[0] - at[0], h: top[1] - at[1], image: img, ...(clip ? { clip } : {}) };
}

/**
 * The line of a section or the fold line of an auxiliary view on its parent view, with the arrows at its ends and the letter beside each.
 * A section's line is where it cuts the part (C16.3); an auxiliary view's (B2.7) is the fold it is turned about, drawn the same way (ISO 128-30).
 */
export function sectionItems(v: Pick<SectionDrawingView, 'line' | 'label' | 'flip'>, parent: PlacedView): SceneItem[] {
  // the whole line (a stepped or aligned one bends, D-I5), an arrow at each end square to its own segment
  const pts = v.line.map(([x, y]) => toSheet(parent, x, y));
  const a = pts[0]!;
  const b = pts[pts.length - 1]!;
  const ends = sectionEndDirections(v);
  const shaft = 8;
  const head = 3;
  const items: SceneItem[] = [{ kind: 'polyline', points: pts.flat(), style: 'center' }];
  // Thickened ends and bends along the cutting plane line (CNS 3 / ISO 128-30)
  const addThick = (from: [number, number], toward: [number, number], maxLen: number) => {
    const dx = toward[0] - from[0];
    const dy = toward[1] - from[1];
    const l = Math.hypot(dx, dy);
    if (l < 1e-6) return;
    const d = Math.min(maxLen, l * 0.45);
    items.push({ kind: 'polyline', points: [from[0], from[1], from[0] + (dx / l) * d, from[1] + (dy / l) * d], style: 'visible' });
  };
  if (pts.length >= 2) {
    addThick(pts[0]!, pts[1]!, 6);
    addThick(pts[pts.length - 1]!, pts[pts.length - 2]!, 6);
    for (let i = 1; i + 1 < pts.length; i++) {
      addThick(pts[i]!, pts[i - 1]!, 4);
      addThick(pts[i]!, pts[i + 1]!, 4);
    }
  }
  // which way the line runs out of the part at each end: from its neighbouring point to the end
  const outward = (end: [number, number], neighbour: [number, number]): [number, number] => {
    const dx = end[0] - neighbour[0];
    const dy = end[1] - neighbour[1];
    const l = Math.hypot(dx, dy);
    return l < 1e-9 ? [0, 0] : [dx / l, dy / l];
  };
  const outs: [number, number][] = pts.length >= 2 ? [outward(a, pts[1]!), outward(b, pts[pts.length - 2]!)] : [[0, 0], [0, 0]];
  for (const [index, [end, dir]] of ([[a, ends[0]], [b, ends[1]]] as const).entries()) {
    const tip: [number, number] = [end[0] + dir[0] * shaft, end[1] + dir[1] * shaft];
    // the arrow: a shaft from the end of the line, and a V head turned 20 degrees either way
    const back = (turn: number): [number, number] => [tip[0] - head * (dir[0] * Math.cos(turn) - dir[1] * Math.sin(turn)), tip[1] - head * (dir[0] * Math.sin(turn) + dir[1] * Math.cos(turn))];
    items.push({ kind: 'polyline', points: [...end, ...tip], style: 'visible' });
    items.push({ kind: 'polyline', points: [...back(0.35), ...tip, ...back(-0.35)], style: 'visible' });
    // The letter sits beside the arrowhead, clear of the line's end on the side it runs out: the part's own edges and the extension lines of its dimensions run
    // up to the part, and a letter beside the arrow at the line's end level is crossed by them (zero-part-2 trial: four height dimensions through the A).
    const out = outs[index]!;
    const w = textWidthMm(v.label, 5);
    const gap = 1;
    let x = tip[0] + dir[0] * 2 - (dir[0] < 0 ? 3 : 0);
    let y = tip[1] + dir[1] * 2 - (dir[1] < 0 ? 5 : 0);
    if (Math.abs(out[1]) > 0.99) y = out[1] > 0 ? end[1] + gap : end[1] - gap - 5;
    else if (Math.abs(out[0]) > 0.99) x = out[0] > 0 ? end[0] + gap : end[0] - gap - w;
    items.push({ kind: 'text', at: [x, y], text: v.label, height: 5 });
  }
  return items;
}

/** Caption templates retain the model label and scale; an offset moves text without moving the view. */
export const viewCaptionTemplate = (v: DrawingView): string => v.kind === 'detail' ? '<LABEL> (<SCALE>)' : v.kind === 'section' || v.kind === 'sectionLocal' || v.kind === 'auxiliary' ? '<LABEL>-<LABEL>' : '<NAME>';
export function viewCaptionItem(v: DrawingView, own: PlacedView, scale: Scale, sheetScale?: Scale): SceneText {
  const tokens: Record<string, string> = { NAME: v.name, LABEL: 'label' in v ? v.label : v.name, SCALE: scaleText(scale) };
  // Isometric captions omit the automatic scale suffix. Custom captions can still use <SCALE>.
  const isometric = v.kind === 'projected' ? isCorner(v.side) : !isDerived(v) && v.direction === 'isometric';
  let template = v.caption?.text ?? viewCaptionTemplate(v);
  if (!isometric && v.caption?.text === undefined && sheetScale && Math.abs(ratio(scale) - ratio(sheetScale)) > 1e-9 && !template.includes('<SCALE>')) template += ' (<SCALE>)';
  const text = template.replace(/<(NAME|LABEL|SCALE)>/g, (_, token: string) => tokens[token]!);
  const offset = v.caption?.offset ?? [0, 0];
  return { kind: 'text', viewCaption: v.id, at: [own.at[0] + offset[0], own.at[1] - own.h / 2 - 8 + offset[1]], text, height: v.caption?.height ?? 5, anchor: 'center' };
}

/** The cutting outline of a local section on its parent view with its letter beside it. */
function localSectionItems(v: LocalSectionDrawingView, parent: PlacedView): SceneItem[] {
  const pts = outlinePoints(v.outline);
  const sheetPts = pts.map(([x, y]) => toSheet(parent, x, y));
  const items: SceneItem[] = [{ kind: 'polyline', points: sheetPts.flat(), style: 'center', closed: true }];
  // the letter beside the outline: off its first corner, away from the middle of it
  const corner = sheetPts[0];
  if (corner) {
    let cx = 0; let cy = 0;
    for (const p of sheetPts) { cx += p[0]; cy += p[1]; }
    cx /= sheetPts.length; cy /= sheetPts.length;
    const dx = corner[0] - cx; const dy = corner[1] - cy;
    const len = Math.hypot(dx, dy) || 1;
    items.push({ kind: 'text', at: [corner[0] + (dx / len) * 3, corner[1] + (dy / len) * 3], text: v.label, height: 5 });
  }
  return items;
}

/** The outline of a cropped view on its parent view (B2.7): which region the crop shows, drawn thin as the boundary it is. */
function cropItems(v: CropDrawingView, parent: PlacedView): SceneItem[] {
  const pts = outlinePoints(v.outline).map(([x, y]) => toSheet(parent, x, y));
  return pts.length >= 2 ? [{ kind: 'polyline', points: pts.flat(), style: 'thin', closed: true }] : [];
}

/** The circle of a detail on its parent view with its letter. Its caption is emitted centrally. */
function detailItems(v: DetailDrawingView, parent: PlacedView): SceneItem[] {
  const centre = toSheet(parent, v.centre[0], v.centre[1]);
  const r = v.radius * parent.scale;
  const ring = circlePolyline(centre, r);
  const offset = v.labelOffset ?? [0, 0];
  return [
    { kind: 'polyline', points: ring, style: 'thin', closed: true },
    { kind: 'text', detailLabel: v.id, owner: `detailLabel:${v.id}`, at: [centre[0] + r * 0.72 + 1 + offset[0], centre[1] + r * 0.72 + 1 + offset[1]], text: v.label, height: 5 },
  ];
}

/**
 * The whole drawing as a scene: the sheet, then each view's lines where the layout puts it, the cutting lines of the sections and the circles of the details on
 * their parents, and the titles of those views. `lines` is what the views look like from their directions at full size (a view not in it, or null, is not
 * drawn: its model could not be read); detail views are made from their parents' lines. The dimensions are drawn on their views from what `elements` says their
 * elements are (by the dimension's id); what each came to, its text or why it could not be drawn, is in `dimensions`. `features` is what each view can be dimensioned
 * from (by view id): the centre marks and lines are drawn from it, and the hole tables are made from it (their rows are in `tables`). `boms` is what the views of
 * assemblies say of what they show (by view id): the parts lists and their balloons are drawn from it.
 */
/**
 * What a PCD dimension measures (ADR 0279): the pitch circle of the bolt circle the hole belongs to, as the view sees it end-on, put into the model's space so that
 * the diameter dimension draws it like any circle. Worked out from the view's features, so it follows the model; no bolt circle there is an error, not a guess.
 */
function pitchElements(name: string, features: readonly ViewFeature[] | undefined, viewAxes: ViewAxes): ElementsResult {
  if (!features) return { error: t('drawing.dimPending') };
  const b = boltCircleOf(features, name);
  if (!b) return { error: t('drawing.noBoltCircle') };
  const axes = normalizedViewAxes(viewAxes);
  const r = rightOf(axes), up = sheetUp(axes);
  const point = [0, 1, 2].map((i) => r[i]! * b.centre[0] + up[i]! * b.centre[1]) as [number, number, number];
  return { elements: [{ kind: 'edge', type: 'circle', point, dir: [...axes.dir] as [number, number, number], radius: b.radius }] };
}

export function buildScene(
  doc: DrawingDoc,
  lines: ReadonlyMap<Id, ViewLines | null>,
  elements: ReadonlyMap<Id, ElementsResult> = new Map(),
  features: ReadonlyMap<Id, readonly ViewFeature[]> = new Map(),
  boms: ReadonlyMap<Id, ViewBom> = new Map(),
): { scene: Scene; placed: Map<Id, PlacedView>; dimensions: Map<Id, DimensionOutcome>; tables: Map<Id, HoleRow[]>; tableBoxes: Map<Id, Rect>; balloons: Map<Id, BalloonSpot[]> } {
  // Every text on the sheet is the sheet's own language, not the reader's (ADR 0128): a drawing leaves the program and goes to whoever machines the part.
  // The build is synchronous from here down, so scoping the language over it is safe.
  const pg = page(doc);
  return withLocale(pg.sheet.language ?? getLocale(), () => buildSceneIn(doc, lines, elements, features, boms));
}

function buildSceneIn(
  doc: DrawingDoc,
  lines: ReadonlyMap<Id, ViewLines | null>,
  elements: ReadonlyMap<Id, ElementsResult>,
  features: ReadonlyMap<Id, readonly ViewFeature[]>,
  boms: ReadonlyMap<Id, ViewBom>,
): { scene: Scene; placed: Map<Id, PlacedView>; dimensions: Map<Id, DimensionOutcome>; tables: Map<Id, HoleRow[]>; tableBoxes: Map<Id, Rect>; balloons: Map<Id, BalloonSpot[]> } {
  const allDocViews = docViews(doc);
  const pg = page(doc);
  if (pg.cad) return { scene: cadScene(pg.cad), placed: new Map(), dimensions: new Map(), tables: new Map(), tableBoxes: new Map(), balloons: new Map() };
  const m = drawingSheetMetrics(doc);
  const placed = layoutViews(doc, lines);
  const resolved = resolveLines(doc, lines);
  const items: SceneItem[] = [...sheetItems(doc)];
  const images: SceneImage[] = [];
  // what a note's $PRP:key stands for: a field of the title block, else a property of the drawing
  const lookup = (key: string): string | undefined => (key === 'revision' ? currentDrawingRevision(doc) : undefined)
    ?? (pg.title as Record<string, string | undefined>)[key] ?? doc.properties?.[key];
  for (const v of pg.views) {
    const own = placed.get(v.id)!;
    const image = viewImage(v, resolved.get(v.id), own);
    if (image) images.push(image);
    const ofView = `view:${v.id}`;
    items.push(...viewItems(v, resolved.get(v.id), own, hatchStyleOf(v, allDocViews), hatchPartsOf(v, allDocViews)).map((i) => ({ ...i, owner: ofView })));
    if (!resolved.get(v.id)) continue;
    // Exactly one caption per view; section/detail markers remain attached to their parent geometry.
    // a model view's or projected view's name is drawn when its switch is on (ADR 0297)
    if (viewCaptionShown(v)) items.push({ ...viewCaptionItem(v, own, scaleOf(doc, v), pg.sheet.scale), owner: `caption:${v.id}` });
    items.push(...bendTableItems(v, resolved.get(v.id), own));
    let viewFeats = features.get(v.id);
    if (!viewFeats && (v.kind === 'detail' || v.kind === 'crop' || v.kind === 'sectionLocal')) {
      let cur: DrawingView | undefined = v;
      while (cur && 'parent' in cur && !viewFeats) {
        const pid: Id = cur.parent;
        viewFeats = features.get(pid);
        cur = allDocViews.find((x) => x.id === pid);
      }
    }
    items.push(...centreItems(v, viewFeats ?? [], own).map((i) => ({ ...i, owner: ofView })));
    // the symbols and notes follow the drawing's text height (ADR 0256): drawn at ISO's 3.5 mm and scaled about the point they mark, so that one setting
    // sizes the dimensions, the finishes, the frames, the datums and the notes together; a note with a height of its own keeps it
    const k = resolveDimStyle(pg.sheet.dimStyle).text / DIM_STYLE_DEFAULT.text;
    for (const f of pg.surfaceFinishes.filter((x) => x.view === v.id)) {
      const [dx, dy] = f.textOffset ?? [0, 0];
      const finishColor = f.color && f.color.toLowerCase() !== '#000000' ? f.color : undefined;
      const symbol = surfaceFinishItems([{ ...f, textOffset: undefined }], own);
      for (const i of scaleAbout(symbol, toSheet(own, f.at[0], f.at[1]), k)) {
        items.push(
          i.kind === 'text'
            ? { ...i, at: [i.at[0] + dx, i.at[1] + dy], owner: f.id, ...(finishColor ? { color: finishColor } : {}) }
            : { ...i, owner: f.id, ...(finishColor ? { color: finishColor } : {}) },
        );
      }
    }
    items.push(...threadItems(v, viewFeats ?? [], own, axesOf(allDocViews, pg.sheet.projection, v) ?? undefined, resolved.get(v.id)).map((i) => ({ ...i, owner: ofView })));
    for (const a of (pg.annotations ?? []).filter((x) => x.view === v.id)) {
      const anchor = a.kind === 'fcf' || a.kind === 'note' || a.kind === 'revision' ? (a.leader ?? a.at) : a.kind === 'datum' ? a.at : null;
      const own_k = (a.kind === 'note' || a.kind === 'revision') && a.height !== undefined ? 1 : k;
      const annotation = a.kind === 'note' && own_k !== 1
        ? { ...a, wrapWidth: (a.wrapWidth ?? DRAWING_TEXT_WIDTH.default) / own_k }
        : a;
      const drawn = annotationItems([annotation], own, lookup, pg.sheet.unit ?? 'mm');
      const annColor = a.color && a.color.toLowerCase() !== '#000000' ? a.color : undefined;
      items.push(...(anchor ? scaleAbout(drawn, toSheet(own, anchor[0], anchor[1]), own_k) : drawn).map((i) => ({ ...i, owner: a.id, ...(annColor ? { color: annColor } : {}) })));
    }
  }
  // Draw cutting lines, detail circles and crop outlines onto their parent view on this page, even if the child view itself lives on another page.
  for (const dv of allDocViews) {
    if (!isDerived(dv)) continue;
    const parent = placed.get(dv.parent);
    if (!parent) continue;
    if (dv.kind === 'section' || dv.kind === 'auxiliary') items.push(...sectionItems(dv, parent));
    if (dv.kind === 'sectionLocal') items.push(...localSectionItems(dv, parent));
    if (dv.kind === 'detail') items.push(...detailItems(dv, parent));
    if (dv.kind === 'crop') items.push(...cropItems(dv, parent));
  }
  const dimensions = new Map<Id, DimensionOutcome>();
  const sceneDimensions: SceneDimension[] = [];
  for (const d of pg.dimensions ?? []) {
    const view = pg.views.find((v) => v.id === d.view);
    const own = view && resolved.get(view.id) ? placed.get(view.id) : undefined;
    const axes = view ? axesOf(allDocViews, pg.sheet.projection, view) : null;
    if (!view || !own || !axes) continue; // nothing to draw it on yet
    const effective = d.kind === 'diameter' ? { ...d, calloutStyle: d.calloutStyle ?? pg.sheet.calloutStyle ?? 'text' } : d;
    const outcome = evaluateDimension(effective, d.kind === 'diameter' && d.pitch ? pitchElements(d.ref.name, features.get(d.view), axes) : elements.get(d.id), axes, own, pg.sheet.unit ?? 'mm', resolveDimStyle(baseDimStyle(pg.sheet), d.style), projectionReferenceLines(resolved.get(d.view), own));
    dimensions.set(d.id, outcome);
    if (!('error' in outcome)) {
      const dimColor = d.style?.color ?? pg.sheet.dimStyle?.color;
      const ink = dimColor && dimColor.toLowerCase() !== '#000000' ? dimColor : undefined;
      items.push(...outcome.items.map((i) => ({ ...i, group: d.id, ...(ink ? { color: ink } : {}) })));
      if (outcome.dxf) sceneDimensions.push({ id: d.id, text: outcome.text, ...(outcome.parts ? { parts: outcome.parts } : {}), textAt: outcome.dxf.textAt, geometry: outcome.dxf.geometry });
    }
  }
  const tables = new Map<Id, HoleRow[]>();
  const tableBoxes = new Map<Id, Rect>();
  const balloons = new Map<Id, BalloonSpot[]>();
  for (const table of pg.tables ?? []) {
    const own = resolved.get(table.view) ? placed.get(table.view) : undefined;
    if (!own) continue;
    if (table.kind === 'bom') {
      const bom = boms.get(table.view);
      if (!bom) continue;
      items.push(...bomTableItems(table, bom.rows, pg.sheet));
      tableBoxes.set(table.id, bomTableBox(table, bom.rows, pg.sheet));
      if (table.balloons) {
        const spots = balloonSpots(bom, resolved.get(table.view)?.anchors, own, table.balloonAt);
        balloons.set(table.id, spots);
        items.push(...spotItems(spots));
      }
      continue;
    }
    const rows = holeRows(features.get(table.view) ?? [], table.fits, pg.sheet.unit ?? 'mm', pg.sheet.calloutStyle ?? 'text');
    tables.set(table.id, rows);
    items.push(...holeTableItems(table, rows, own, pg.sheet, pg.sheet.unit ?? 'mm', m.area));
    tableBoxes.set(table.id, holeTableBox(table, rows, pg.sheet, pg.sheet.unit ?? 'mm', m.area));
  }
  // an ISO sheet's scene says nothing of its lines and dimension style beyond what it always did, so what is written from it is what was written before v39
  const iso = standardOf(pg.sheet) === 'ISO';
  const dimBase = baseDimStyle(pg.sheet);
  const scene: Scene = {
    width: m.width,
    height: m.height,
    items,
    ...(sceneDimensions.length > 0 ? { dimensions: sceneDimensions } : {}),
    ...(images.length > 0 ? { images } : {}),
    ...(dimBase ? { dimStyle: resolveDimStyle(dimBase) } : {}),
    ...(iso ? {} : { lines: lineStylesFor(pg.sheet) }),
  };
  return { scene, placed, dimensions, tables, tableBoxes, balloons };
}

/** Items scaled by `k` about the point `o` (sheet mm): their lines, their texts' places and heights. */
function scaleAbout(items: SceneItem[], o: readonly [number, number], k: number): SceneItem[] {
  if (Math.abs(k - 1) < 1e-9) return items;
  return items.map((i) =>
    i.kind === 'polyline'
      ? { ...i, points: i.points.map((c, n) => (n % 2 === 0 ? o[0] + (c - o[0]) * k : o[1] + (c - o[1]) * k)) }
      : { ...i, at: [o[0] + (i.at[0] - o[0]) * k, o[1] + (i.at[1] - o[1]) * k] as [number, number], height: i.height * k },
  );
}

export type { TitleField };
