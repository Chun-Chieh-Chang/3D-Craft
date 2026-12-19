import { HELVETICA_CAP_HEIGHT, helveticaCode, helveticaWidth } from './helvetica';
import { frameMarginsOf, sheetTemplateOf, TITLE_ROW_HEIGHTS_DEFAULT, type DrawingSheet, type SheetSize, type TitleCellField, type TitleRowHeights, type TitleStyle } from '@3db/model';

/**
 * The sheet (C16.1, ISO 5457 and ISO 7200): its size, the frame, and the title block at the lower right, all in mm from the lower left corner of the sheet.
 */

/** Landscape width and height, mm. */
const SIZES: Record<SheetSize, [number, number]> = { A4: [297, 210], A3: [420, 297], A2: [594, 420], A1: [841, 594], A0: [1189, 841] };

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface SheetMetrics {
  width: number;
  height: number;
  /** The frame of the drawing, as far from the edges as the sheet's standard puts it (`frameMarginsOf`). */
  frame: Rect;
  titleBlock: Rect;
  /**
   * The table of the unspecified tolerances (ADR 0299), when the sheet has them: beside the title block on its left where the frame has room for it (that strip is
   * under the views' area, so nothing moves), else on top of the title block, and the views' area then starts above it.
   */
  generalToleranceBox?: Rect;
  /** Where the views go: the frame above the title block, kept clear of the frame's own line. */
  area: Rect;
}

export const TITLE_BLOCK = { width: 180, height: 48 } as const;
export const INDUSTRIAL_TITLE_BLOCK = { width: 180, height: 64, projectionBoxWidth: 28, projectionBoxHeight: 12 } as const;
/** The industrial template's revision table at the lower left of the frame (v45). */
export const INDUSTRIAL_REV_TABLE = {
  width: 76,
  headerHeight: 7,
  rowHeight: 6,
  rows: 4,
  colWidths: [8, 36, 17, 15] as const,
} as const;
/** The table of the unspecified tolerances (ADR 0299): its width, and the gap it keeps from what is beside it. */
export const GENERAL_TOLERANCE_BOX = { width: 72, gap: 2 } as const;

export function titleRowHeightsOf(titleStyle?: TitleStyle): TitleRowHeights {
  return titleStyle?.rowHeights ? [...titleStyle.rowHeights] as TitleRowHeights : [...TITLE_ROW_HEIGHTS_DEFAULT] as TitleRowHeights;
}

export function titleBlockHeight(titleStyle?: TitleStyle): number {
  const rows = titleRowHeightsOf(titleStyle);
  return rows[0] + rows[1] + rows[2] + rows[3];
}

export function sheetMetrics(sheet: Pick<DrawingSheet, 'size' | 'orientation' | 'standard' | 'titleStyle' | 'template' | 'generalTolerance'>): SheetMetrics {
  const m = bareSheetMetrics(sheet);
  if (!sheet.generalTolerance) return m;
  const { width: w, gap } = GENERAL_TOLERANCE_BOX;
  const tb = m.titleBlock;
  const industrial = sheetTemplateOf(sheet) === 'industrial';
  // the industrial revision table stands at the lower left when the frame is wide enough for both (`industrialTableBox`)
  const revBesideTitle = industrial && m.frame.w >= INDUSTRIAL_TITLE_BLOCK.width + INDUSTRIAL_REV_TABLE.width + 4;
  const leftLimit = revBesideTitle ? m.frame.x + INDUSTRIAL_REV_TABLE.width + gap : m.frame.x;
  if (tb.x - w >= leftLimit) return { ...m, generalToleranceBox: { x: tb.x - w, y: tb.y, w, h: tb.h } };
  // no room beside it: on top of the title block (above the industrial projection box), the views' area above that
  const base = industrial ? tb.y + tb.h + INDUSTRIAL_TITLE_BLOCK.projectionBoxHeight : tb.y + tb.h;
  const h = 44;
  const box: Rect = { x: tb.x + tb.w - Math.min(w, tb.w), y: base, w: Math.min(w, tb.w), h };
  const areaTop = m.area.y + m.area.h;
  const areaY = Math.max(m.area.y, box.y + box.h + 8);
  return { ...m, generalToleranceBox: box, area: { ...m.area, y: areaY, h: Math.max(10, areaTop - areaY) } };
}

function bareSheetMetrics(sheet: Pick<DrawingSheet, 'size' | 'orientation' | 'standard' | 'titleStyle' | 'template'>): SheetMetrics {
  const [lw, lh] = SIZES[sheet.size];
  const [width, height] = sheet.orientation === 'landscape' ? [lw, lh] : [lh, lw];
  // the frame as far from the edges as the sheet's standard puts it (ADR 0260, `DRAWING_PROFILES`)
  const { left, other: margin } = frameMarginsOf(sheet);
  const frame: Rect = { x: left, y: margin, w: width - left - margin, h: height - 2 * margin };
  const pad = 8;
  if (sheetTemplateOf(sheet) === 'industrial') {
    const tbWidth = Math.min(INDUSTRIAL_TITLE_BLOCK.width, frame.w);
    const tbHeight = INDUSTRIAL_TITLE_BLOCK.height;
    const titleBlock: Rect = { x: frame.x + frame.w - tbWidth, y: frame.y, w: tbWidth, h: tbHeight };
    const reserveH = tbHeight + INDUSTRIAL_TITLE_BLOCK.projectionBoxHeight;
    const area: Rect = { x: frame.x + pad, y: frame.y + reserveH + pad, w: frame.w - 2 * pad, h: Math.max(10, frame.h - reserveH - 2 * pad) };
    return { width, height, frame, titleBlock, area };
  }
  const tbHeight = titleBlockHeight(sheet.titleStyle);
  const titleBlock: Rect = { x: frame.x + frame.w - TITLE_BLOCK.width, y: frame.y, w: TITLE_BLOCK.width, h: tbHeight };
  const area: Rect = { x: frame.x + pad, y: frame.y + tbHeight + pad, w: frame.w - 2 * pad, h: frame.h - tbHeight - 2 * pad };
  return { width, height, frame, titleBlock, area };
}

/** One cell of the title block: where it is (from the block's lower left corner), what it is called, and what it holds. */
export interface TitleCell extends Rect {
  /** A field of the document, or something worked out: the scale, the sheet, the projection. */
  field: TitleCellField;
  /** The text is bigger (the title of the drawing). */
  large?: boolean;
}

/** The cells of the title block, in four rows from the top: company; title, number, revision; material, general tolerance, drafter, date; scale, sheet, unit, projection. */
export function titleCells(rowHeights?: readonly [number, number, number, number]): TitleCell[] {
  const W = TITLE_BLOCK.width;
  const rows = rowHeights ?? TITLE_ROW_HEIGHTS_DEFAULT;
  const top = rows[0] + rows[1] + rows[2] + rows[3];
  const at = (row: number) => top - rows.slice(0, row + 1).reduce((a, b) => a + b, 0);
  const row = (i: number, parts: [TitleCell['field'], number, boolean?][]): TitleCell[] => {
    let x = 0;
    return parts.map(([field, w, large]) => {
      const cell: TitleCell = { field, x, y: at(i), w, h: rows[i]!, ...(large ? { large } : {}) };
      x += w;
      return cell;
    });
  };
  return [
    ...row(0, [['company', W]]),
    ...row(1, [['drawingName', 100, true], ['drawingNo', 50], ['revision', 30]]),
    ...row(2, [['material', 50], ['generalTolerance', 60], ['drafter', 40], ['date', 30]]),
    ...row(3, [['scale', 35], ['sheet', 35], ['unit', 35], ['projection', 75]]),
  ];
}

/** Below what a shrunk title block text is not taken (mm): smaller than ISO 3098's smallest series step is not worth reading. */
export const TITLE_FIT_MIN = 1.8;

/**
 * The width a text takes when written at a cap height (mm): Helvetica's own advances for what the standard PDF font has, one full em for what it has not
 * (CJK and the rest, which the sheet's fonts draw as a full-width box). The same measure the PDF writer lays out with, so what fits on the sheet fits in the PDF.
 */
export function textWidthMm(text: string, height: number): number {
  const em = height / (HELVETICA_CAP_HEIGHT / 1000);
  let thousandths = 0;
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    thousandths += helveticaCode(c) === null ? 1000 : helveticaWidth(c);
  }
  return (thousandths / 1000) * em;
}

const wordSegments = new Intl.Segmenter(undefined, { granularity: 'word' });

/** Fit text to paper millimetres, preserving explicit line breaks and splitting overlong words when necessary. */
export function wrapPaperText(text: string, width: number, measure: (line: string) => number): string[] {
  return text.split(/\r\n?|\n/).flatMap((paragraph) => {
    if (measure(paragraph) <= width) return [paragraph];
    const rows: string[] = [];
    let line = '';
    const flush = () => {
      const content = line.trimEnd();
      if (content) rows.push(content);
      line = '';
    };
    for (const { segment } of wordSegments.segment(paragraph)) {
      if (measure(line + segment) > width) flush();
      if (measure(segment) <= width) line += line ? segment : segment.trimStart();
      else {
        for (const char of segment.trimStart()) {
          if (line && measure(line + char) > width) flush();
          line += char;
        }
      }
    }
    if (line || !rows.length) rows.push(line.trimEnd());
    return rows;
  });
}

/** The height a title block text is written at (ADR 0150): the style's, shrunk to the cell when it is wider than the cell and the style fits — never grown, never below `TITLE_FIT_MIN`. */
export function fittedTitleHeight(text: string, height: number, cellWidth: number, fit: boolean): number {
  if (!fit) return height;
  const avail = cellWidth - 3; // the text starts 2 mm inside the cell and leaves 1 mm at its far edge
  const w = textWidthMm(text, height);
  if (w <= avail) return height;
  return Math.min(height, Math.max(TITLE_FIT_MIN, (height * avail) / w));
}
