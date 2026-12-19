import { t } from '@3db/i18n';
import { DIM_STYLE_DEFAULT, normalizedViewAxes, dimensionRefs, fitDeviations, inUnit, rightOf, sheetUp, type CalloutStyle, type ThreadCallout, type DimStyle, type LengthUnit, type Dimension, type DimensionTolerance, type ElementFacts, type HoleInfo, type ViewAxes } from '@3db/model';
import { projectionFacts } from './projectionRefs';
import { circlePolyline } from './geometry';
import { toSheet, fromSheet, type PlacedView, type ViewLines } from './layout';
import { HELVETICA_CAP_HEIGHT, helveticaWidth } from './helvetica';
import { DRAWING_TEXT_WIDTH } from '@3db/model';
import { textWidthMm, wrapPaperText } from './sheet';
import type { SceneDimensionGeometry, SceneItem, SceneText } from './scene';

/**
 * A dimension as text and lines on the sheet (C16.4, ISO 129-1): the number the model gives (measured in the view, at full size whatever the scale), the
 * tolerance written after it, the dimension line with its arrows between extension lines, or the leader of a circle with the text on a shelf.
 */

/** The elements a dimension points at, as the worker found them (in the order of the dimension's references), or why not. */
export type ElementsResult = { elements: (ElementFacts | null)[] } | { error: string };

/**
 * What the pointer needs to move a dimension (sheet mm): for a linear one where its line is and which way (so the offset and the slide of the text follow from where the
 * pointer is), for a diameter or a radius where the circle is, for an angle where the arc is. Not drawn, not written.
 */
export type DimensionHandle =
  | { kind: 'linear'; orientation: 'horizontal' | 'vertical' | 'aligned'; /** the middle of the dimension line before the text was slid */ mid: [number, number]; /** along the line, from the first element toward the second */ u: [number, number]; /** the view's box, and the two points for an aligned one */ box: { left: number; right: number; bottom: number; top: number }; a: [number, number]; b: [number, number]; /** the view the dimension is on, so a point of the sheet is turned into a place on the view */ placed: PlacedView }
  /** An ordinate dimension's row of texts: it is a row outside the view, so its line is never drawn on the view. */
  | { kind: 'ordinate'; orientation: 'horizontal' | 'vertical'; mid: [number, number]; u: [number, number]; box: { left: number; right: number; bottom: number; top: number }; a: [number, number]; b: [number, number]; placed: PlacedView }
  | { kind: 'round'; centre: [number, number]; radius: number }
  | { kind: 'angle'; centre: [number, number]; radius: number; /** where the middle of the arc is, in radians */ mid: number };

/** `parts`: what the text is drawn with, given only when it stacks deviations (a DXF writes them stacked in the dimension's own text). */
export type DimensionOutcome = { value: number; /** An ordinate dimension's distances from its origin, the origin's own 0 left out. */ values?: number[]; text: string; parts?: DimensionTextPart[]; items: SceneItem[]; chamfer?: { size: number; angle: number }; handle?: DimensionHandle; dxf?: { textAt: [number, number]; geometry: SceneDimensionGeometry } } | { error: string };

/**
 * Height of the text of a dimension (mm) and the length of an arrowhead, as ISO's style has them (a drawing's own are in `sheet.dimStyle`, ADR 0146), the gap between a
 * feature and its extension line, and how far an extension line passes the dimension line.
 */
export const DIM_TEXT = DIM_STYLE_DEFAULT.text;
export const ARROW = DIM_STYLE_DEFAULT.arrow;
/** A filled or open arrowhead is 3 mm long and 1 mm wide at the default size. */
const ARROW_SPREAD = 1 / 6;
/** A dot's radius, and an oblique stroke's half-length, as parts of the arrow's length. */
const DOT_RADIUS = 1 / 5;
export const GAP = 1;
export const OVERSHOOT = 2;
const LEADER = 8;

const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const PARALLEL = 1 - 1e-6;
/** How square two directions have to be to count as across one another. */
const PERPENDICULAR = 1e-6;

/** A number as written on a drawing: up to `places` decimals (three for a size, four for a deviation), optionally keeping trailing zeros. */
export function formatNumber(v: number, places = 3, trailingZeros = false): string {
  const k = 10 ** places;
  const rounded = Math.round(v * k) / k + 0;
  const clean = Object.is(rounded, -0) ? 0 : rounded;
  if (trailingZeros) return clean.toFixed(places);
  const s = clean.toFixed(places).replace(/\.?0+$/, '');
  return s === '-0' || s === '' ? '0' : s;
}

/**
 * A length (mm) as it is written in the unit: the decimals as they are in millimetres, except that inches take one more for a note (a depth, a counterbore: 12.5 mm is 0.492 in
 * where 0.49 would be 0.25 mm too coarse). A size takes as many as it is told (three).
 */
export function lengthNumber(mm: number, places: number, unit: LengthUnit = 'mm', trailingZeros = false): string {
  return formatNumber(inUnit(mm, unit), unit === 'in' && places === 2 ? 3 : places, trailingZeros);
}

const signed = (v: number, unit: LengthUnit = 'mm') => (v === 0 ? '0' : `${v > 0 ? '+' : '-'}${lengthNumber(Math.abs(v), 4, unit)}`);

/** Limits written 「±0.05」: equal and opposite. Any other limits are two deviations, stacked on the drawing. */
const symmetric = (tol: { upper: number; lower: number }) => tol.upper === -tol.lower && tol.upper > 0;

/**
 * The two deviations of limits as written one over the other (ISO 129-1): each with its sign, a zero too (「+0」 over, 「-0」 under, as the deviation's place
 * says), up to four decimals in the unit with none that are zero at the end, then both of the same decimals unless one is zero (「+0.10」 over 「-0.05」, 「+0」
 * over 「-0.01」). An angle's deviation is in degrees and has its sign of degrees, except a zero (「+4°」 over 「-0」). The decimals of the dimension's number do not
 * apply: rounding a deviation to them could take it away (one decimal makes -0.01 nothing).
 */
export function deviationTexts(upper: number, lower: number, unit: LengthUnit = 'mm', angle = false, minPlaces = 0): [string, string] {
  const digits = [upper, lower].map((v) => (angle ? formatNumber(Math.abs(v), 4) : lengthNumber(Math.abs(v), 4, unit)));
  const places = Math.max(minPlaces, ...digits.filter((s) => s !== '0').map((s) => s.split('.')[1]?.length ?? 0));
  return [upper, lower].map((v, i) => {
    const s = digits[i]!;
    if (s === '0') return i === 0 ? '+0' : '-0';
    return `${v > 0 ? '+' : '-'}${places > 0 ? Number(s).toFixed(places) : s}${angle ? '°' : ''}`;
  }) as [string, string];
}

/**
 * The tolerance as written after a number: 「±0.05」, 「+0.1/-0.05」 (the two deviations of `deviationTexts`, which the drawing stacks), the class and its limits
 * 「H7 (+0.012/0)」 (the class alone when the table does not reach this size), or the word of a one-sided limit 「MAX」/「MIN」 (「10 MAX」: 10 is the largest the
 * part may be).
 */
export function toleranceText(tol: DimensionTolerance, nominal: number, unit: LengthUnit = 'mm', minPlaces = 0): string {
  if (tol.type === 'bilateral') {
    if (!symmetric(tol)) return deviationTexts(tol.upper, tol.lower, unit, false, minPlaces).join('/');
    const nat = lengthNumber(tol.upper, 4, unit);
    const places = Math.max(minPlaces, nat.split('.')[1]?.length ?? 0);
    return `±${lengthNumber(tol.upper, Math.min(4, places), unit, minPlaces > 0)}`;
  }
  if (tol.type === 'max') return t('drawing.tolMax');
  if (tol.type === 'min') return t('drawing.tolMin');
  const d = fitDeviations(nominal, tol.fit);
  return d ? `${tol.fit} (${signed(d.upper, unit)}/${signed(d.lower, unit)})` : tol.fit;
}

/** What is written of a hole after its diameter: 「貫穿」, 「深 12」, and 「沉頭 Ø15 深 8」 for a counterbore, 「錐孔 Ø12 90°」 for a countersink. */
export function holeNote(h: HoleInfo, unit: LengthUnit = 'mm', style: CalloutStyle = 'text'): string {
  if (style === 'symbols') {
    const parts = [h.through ? 'THRU' : `↧ ${lengthNumber(h.depth, 2, unit)}`];
    if (h.counterbore) parts.push(`⌴ Ø${lengthNumber(h.counterbore.diameter, 2, unit)} ↧ ${lengthNumber(h.counterbore.depth, 2, unit)}`);
    if (h.countersink) parts.push(`⌵ Ø${lengthNumber(h.countersink.diameter, 2, unit)} × ${formatNumber(h.countersink.angle, 2)}°`);
    return parts.join(' ');
  }
  const parts = [h.through ? t('drawing.holeThrough') : t('drawing.holeDeep', { depth: lengthNumber(h.depth, 2, unit) })];
  if (h.counterbore) parts.push(t('drawing.holeCbore', { diameter: lengthNumber(h.counterbore.diameter, 2, unit), depth: lengthNumber(h.counterbore.depth, 2, unit) }));
  if (h.countersink) parts.push(t('drawing.holeCsink', { diameter: lengthNumber(h.countersink.diameter, 2, unit), angle: formatNumber(h.countersink.angle, 2) }));
  return parts.join(' ');
}

/** What makes two holes of one diameter the same hole on a drawing: the same callout (through or how deep, counterbore, countersink, thread). */
export function holeSignature(h: HoleInfo | undefined): string {
  if (!h) return '';
  const cb = h.counterbore ? `${Math.round(h.counterbore.diameter * 1e3)}/${Math.round(h.counterbore.depth * 1e3)}` : '';
  const cs = h.countersink ? `${Math.round(h.countersink.diameter * 1e3)}/${Math.round(h.countersink.angle * 100)}` : '';
  return `${h.through ? 'through' : Math.round(h.depth * 1e3)}|${cb}|${cs}|${h.thread ? `${h.thread.size ?? 'tap'}:${h.thread.toleranceClass ?? ''}` : ''}`;
}

/** Manufacturing identity excludes placement used to locate a side-view leader. */
export const threadSignature = (thread: ThreadCallout | undefined): string => JSON.stringify(thread ? { ...thread, origin: undefined, axis: undefined } : null);

/**
 * What a tapped hole is called on a drawing, in place of its diameter: 「M6 貫穿（底孔 Ø5）」, the thread first and the drilled circle the model really has after it
 * (`diameter`); a hole whose size was typed has no name to give: 「螺紋底孔 Ø5 貫穿」. Null for a hole that is not tapped. The depth is the depth the hole is drilled to
 * (the model has no thread, so the thread is as deep as the hole).
 */
export function threadedHoleText(h: HoleInfo, diameter: number, unit: LengthUnit = 'mm', style: CalloutStyle = 'text'): string | null {
  if (!h.thread) return null;
  const d = lengthNumber(diameter, 3, unit);
  const size = style === 'symbols' && h.thread.pitch && h.thread.size && /^M[0-9]+$/.test(h.thread.size) ? `${h.thread.size}×${formatNumber(h.thread.pitch, 4)}` : h.thread.size;
  return size ? `${size}${h.thread.toleranceClass ? ` - ${h.thread.toleranceClass}` : ''} ${holeNote(h, unit, style)}${t('drawing.holeTapDrill', { diameter: d })}` : `${t('drawing.holeTapPlain')} Ø${d} ${holeNote(h, unit, style)}`;
}

/** The designation and pitch use the thread standard's mm units even on an inch drawing. Never invent a tolerance class. */
export function cosmeticThreadText(ct: ThreadCallout, unit: LengthUnit = 'mm', style: CalloutStyle = 'text', hole?: HoleInfo): string {
  const designation = ct.designation
    ? (!/^M[0-9]/.test(ct.designation) || /[×xX]/.test(ct.designation) ? ct.designation : `${ct.designation}×${formatNumber(ct.pitch, 4)}`)
    : t('drawing.threadCustom', { major: lengthNumber(ct.majorDiameter, 4, unit), pitch: lengthNumber(ct.pitch, 4, unit) });
  // External threads cover a length, not a through hole; always give the evaluated length.
  const through = ct.threadType === 'internal' && ct.endCondition === 'through' && hole?.through === true;
  return `${designation}${ct.toleranceClass ? ` - ${ct.toleranceClass}` : ''} ${holeNote({ through, depth: ct.depth }, unit, style)}`;
}

/**
 * What is written on the dimension: the count and the Ø or R, the number, the tolerance, and for a hole callout what the model says of the hole (`facts` is the
 * element it points at); in parentheses for a reference dimension.
 */
export function dimensionText(d: Dimension, value: number, facts?: ElementFacts, unit: LengthUnit = 'mm', trailingZeros = false): string {
  return dimensionWords(d, value, facts, unit, trailingZeros).text;
}

/** A part of what a dimension says: text, or two deviations written one over the other after it. */
export type DimensionTextPart = string | { upper: string; lower: string };

/** Where the deviations stand in what `base` says, until they are cut out (the user's own text cannot hold these characters: `finish` takes them out). */
const STACK = /\u0001([^\u0002]*)\u0002([^\u0003]*)\u0003/g;
const stacked = ([upper, lower]: [string, string]) => `\u0001${upper}\u0002${lower}\u0003`;

/** What a dimension says as one line (`text`, the deviations as 「+0.1/-0.05」) and as the parts it is drawn with (`parts`, the deviations stacked). */
export function dimensionWords(d: Dimension, value: number, facts?: ElementFacts, unit: LengthUnit = 'mm', trailingZeros = false): { text: string; parts: DimensionTextPart[] } {
  const said = finish(d, base(d, value, facts, unit, trailingZeros));
  const parts: DimensionTextPart[] = [];
  let last = 0;
  for (const m of said.matchAll(STACK)) {
    if (m.index! > last) parts.push(said.slice(last, m.index));
    parts.push({ upper: m[1]!, lower: m[2]! });
    last = m.index! + m[0].length;
  }
  if (last < said.length || parts.length === 0) parts.push(said.slice(last));
  return { text: said.replace(STACK, '$1/$2'), parts };
}

/** What the user wrote around it or in its place (v8): a prefix and a suffix outside any parentheses, or a text of their own in which `<DIM>` stands for what it would have said. */
function finish(d: Dimension, said: string): string {
  const own = (s: string | undefined) => (s ?? '').replace(/[\u0001-\u0003]/g, '');
  // a side-on diameter's count goes before the user's own 「Ø」: 「2×Ø6」
  const count = d.kind === 'linear' && d.count ? `${d.count}×` : '';
  if (d.text) return own(d.text).split('<DIM>').join(`${count}${said}`);
  return `${count}${own(d.prefix)}${said}${own(d.suffix)}`;
}

/** The tolerance after a dimension's number, with a space before it: limits that are not 「±」 as two stacked deviations. */
function toleranceAfter(tol: DimensionTolerance | undefined, nominal: number, unit: LengthUnit, minPlaces = 0): string {
  if (!tol) return '';
  return ` ${tol.type === 'bilateral' && !symmetric(tol) ? stacked(deviationTexts(tol.upper, tol.lower, unit, false, minPlaces)) : toleranceText(tol, nominal, unit, minPlaces)}`;
}

function base(d: Dimension, value: number, facts: ElementFacts | undefined, unit: LengthUnit, trailingZeros = false): string {
  if (d.kind === 'angle') {
    // a one-sided limit is a word, so no degree sign follows it (「45° MAX」, not 「45° MAX°」); stacked deviations carry their own
    const count = d.count ? `${d.count}×` : '';
    const tol = d.tolerance;
    const places = d.precision ?? 2;
    const minTolPlaces = trailingZeros ? places : 0;
    const tolerance = !tol ? '' : tol.type === 'bilateral' && !symmetric(tol)
      ? ` ${stacked(deviationTexts(tol.upper, tol.lower, 'mm', true, minTolPlaces))}`
      : ` ${toleranceText(tol, value, 'mm', minTolPlaces)}${tol.type === 'max' || tol.type === 'min' ? '' : '°'}`;
    const angle = `${count}${formatNumber(value, places, trailingZeros)}°${tolerance}`;
    return d.reference ? `(${angle})` : angle;
  }
  if (d.kind === 'chamfer') {
    const count = d.count ? `${d.count}×` : '';
    const places = d.precision !== undefined ? d.precision : (unit === 'in' ? 3 : 2);
    const tol = toleranceAfter(d.tolerance, d.size, unit, trailingZeros ? places : 0);
    const sizeStr = d.precision !== undefined ? formatNumber(inUnit(d.size, unit), places, trailingZeros) : lengthNumber(d.size, places, unit, trailingZeros);
    const angle = d.chamferAngle ?? 45;
    const body = d.chamferFormat === 'distanceAngle' ? `${sizeStr} × ${formatNumber(angle, d.precision ?? 2, trailingZeros)}°` : `C${sizeStr}`;
    const text = `${count}${body}${tol}`;
    return d.reference ? `(${text})` : text;
  }
  const count = (d.kind === 'diameter' || d.kind === 'radius') && d.count ? `${d.count}×` : '';
  // a tapped hole's callout names the thread in place of the diameter
  const style = d.kind === 'diameter' ? d.calloutStyle ?? 'text' : 'text';
  const threaded = d.kind === 'diameter' && d.callout
    ? facts?.thread ? `${cosmeticThreadText(facts.thread, unit, style, facts.hole)}${facts.hole ? t('drawing.threadDrill', { diameter: lengthNumber(value, 3, unit), note: holeNote(facts.hole, unit, style) }) : ''}` : facts?.hole ? threadedHoleText(facts.hole, value, unit, style) : null
    : null;
  if (threaded) return d.reference ? `(${count}${threaded})` : `${count}${threaded}`;
  const prefix = d.kind === 'diameter' ? (facts?.type === 'sphere' ? 'SØ' : 'Ø') : d.kind === 'radius' ? (facts?.type === 'sphere' ? 'SR' : 'R') : '';
  const places = d.precision ?? 3;
  const tol = toleranceAfter(d.tolerance, value, unit, trailingZeros ? places : 0);
  const note = d.kind === 'diameter' && d.callout && facts?.hole ? ` ${holeNote(facts.hole, unit, style)}` : '';
  // the decimals the user asked for are the decimals written, in either unit
  const number = d.precision !== undefined ? formatNumber(inUnit(value, unit), d.precision, trailingZeros) : lengthNumber(value, 3, unit, trailingZeros);
  const text = `${count}${prefix}${number}${tol}${note}`;
  return d.reference ? `(${text})` : text;
}

/** How wide a text is (mm), estimated from its height: the dimensions' text is set in a plain sans-serif. */
const textWidth = (text: string, height: number) => text.length * height * 0.62;

/**
 * How wide a text is set (mm) in Helvetica's widths, which the PDF writes with and the screen's sans-serif (Arial) shares; a character Helvetica cannot write
 * (Chinese) as wide as the font is tall (1.4 times the height, svg.ts).
 */
const setWidth = (text: string, height: number) =>
  [...text].reduce((w, c) => {
    const k = helveticaWidth(c.codePointAt(0)!);
    return w + (k > 0 ? k / HELVETICA_CAP_HEIGHT : 1.4) * height;
  }, 0);

/**
 * Deviations stacked after a number, as the reference drawings have them: each this part of the number's height (at ISO's 3.5 mm, 1.82 mm: no smaller than
 * ISO 3098's smallest lettering, 1.8 mm), the lower one's baseline a tenth of the height under the number's and the upper one's so that the stack ends a tenth
 * over the number's capitals, set three tenths of the height after the number.
 */
export const STACK_SCALE = 0.52;
export const STACK_MIN_HEIGHT = 1.8;
export const STACK_LOWER = -0.1;
export const STACK_UPPER = 1.1 - STACK_SCALE;
export const STACK_GAP = 0.3;

/**
 * The texts a dimension's words are written with, `at` the left end, middle or right end (by `anchor`) of their baseline, turned by `angle` (degrees): one text
 * when nothing is stacked, as it always was. Stacked deviations are two texts left-aligned one over the other, the text before them ends where they begin
 * (anchored at its right end, so a font a little wider or narrower than Helvetica still leaves the gap), the text after them follows. `width` is how far it
 * reaches along the baseline.
 */
export function dimensionTextItems(parts: readonly DimensionTextPart[], at: P, height: number, anchor: 'left' | 'center' | 'right' = 'left', angle = 0): { items: SceneText[]; width: number } {
  const turned = angle ? { angle } : {};
  if (parts.every((p) => typeof p === 'string')) {
    const text = parts.join('');
    return { items: [{ kind: 'text', at, text, height, anchor, ...turned }], width: textWidth(text, height) };
  }
  const small = Math.max(STACK_MIN_HEIGHT, height * STACK_SCALE);
  const lowerY = height * STACK_LOWER;
  const upperY = Math.max(height * STACK_UPPER, lowerY + small + Math.max(0.25, small * 0.15));
  type Piece = { text: string; w: number } | { upper: string; lower: string; w: number };
  const pieces: Piece[] = [];
  const gaps: number[] = [];
  parts.forEach((p, i) => {
    const next = parts[i + 1];
    if (typeof p === 'string') {
      const text = typeof next === 'object' ? p.trimEnd() : p;
      if (text === '') return;
      gaps.push(pieces.length && typeof parts[i - 1] === 'object' && !/^\s/.test(text) ? height * 0.1 : 0);
      pieces.push({ text, w: setWidth(text, height) });
    } else {
      gaps.push(pieces.length ? height * STACK_GAP : 0);
      pieces.push({ ...p, w: Math.max(setWidth(p.upper, small), setWidth(p.lower, small)) });
    }
  });
  const width = pieces.reduce((s, p, i) => s + p.w + gaps[i]!, 0);
  const r = (angle * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  const place = (x: number, y: number): P => [at[0] + x * c - y * s, at[1] + x * s + y * c];
  const items: SceneText[] = [];
  let x = anchor === 'center' ? -width / 2 : anchor === 'right' ? -width : 0;
  pieces.forEach((p, i) => {
    x += gaps[i]!;
    if ('text' in p) {
      const before = pieces[i + 1] && !('text' in pieces[i + 1]!);
      items.push({ kind: 'text', at: place(before ? x + p.w : x, 0), text: p.text, height, anchor: before ? 'right' : 'left', ...turned });
    } else {
      items.push({ kind: 'text', at: place(x, upperY), text: p.upper, height: small, anchor: 'left', stackedTolerance: true, ...turned });
      items.push({ kind: 'text', at: place(x, lowerY), text: p.lower, height: small, anchor: 'left', stackedTolerance: true, ...turned });
    }
    x += p.w;
  });
  return { items, width };
}

const stackedParts = (parts: DimensionTextPart[]) => (parts.some((p) => typeof p !== 'string') ? { parts } : {});

function roundLabel(
  parts: DimensionTextPart[], at: P, height: number, anchor: 'left' | 'right', wrapWidth?: number,
) {
  if (wrapWidth === undefined) return { ...dimensionTextItems(parts, at, height, anchor), ...stackedParts(parts), rows: 1 };
  // A stacked tolerance stays together as one unit when its surrounding text wraps.
  const stack = parts.find((part) => typeof part !== 'string');
  const token = '\u0001';
  const decode = (line: string): DimensionTextPart[] => stack
    ? line.split(/(\u0001)/).map((part) => part === token ? stack : part)
    : [line];
  const measure = (line: string) => line.includes(token)
    ? dimensionTextItems(decode(line), [0, 0], height).width
    : textWidthMm(line, height);
  const lines = wrapPaperText(parts.map((part) => typeof part === 'string' ? part : token).join(''), wrapWidth, measure);
  const rows = lines.map(decode);
  const items = rows.flatMap((row, index) => dimensionTextItems(row, [at[0], at[1] + (rows.length - index - 1) * height * 1.6], height, anchor).items);
  const outputParts = rows.flatMap((row, index) => index ? ['\n', ...row] : row);
  return { items, width: Math.max(...lines.map(measure)), ...(rows.length > 1 ? { parts: outputParts } : stackedParts(parts)), rows: rows.length };
}

type P = [number, number];
const add = (a: P, b: P, k = 1): P => [a[0] + b[0] * k, a[1] + b[1] * k];
const sub = (a: P, b: P): P => [a[0] - b[0], a[1] - b[1]];
const len = (a: P) => Math.hypot(a[0], a[1]);

/** The style a dimension is drawn in, every size known (`resolveDimStyle`). */
type Style = Required<DimStyle>;

/**
 * What a dimension is drawn with in a style (ADR 0146): its lines in the style's width (written on a line only when it is not the dimension style's own width,
 * so a drawing in ISO's style is drawn as it always was), its arrowheads of the style's kind and length, its text of the style's height.
 */
function pen(st: Style) {
  const width = st.line !== DIM_STYLE_DEFAULT.line ? { width: st.line } : {};
  const line = (...pts: P[]): SceneItem => ({ kind: 'polyline', points: pts.flat(), style: 'dimension', ...width });
  /** An arrowhead with its tip at `tip`, pointing along `toward` (a unit vector): filled, open (two strokes), an oblique stroke, a dot, or nothing. */
  const arrowhead = (tip: P, toward: P): SceneItem[] => {
    const back: P = [tip[0] - toward[0] * st.arrow, tip[1] - toward[1] * st.arrow];
    const side: P = [-toward[1] * st.arrow * ARROW_SPREAD, toward[0] * st.arrow * ARROW_SPREAD];
    switch (st.arrowStyle) {
      case 'filled':
        return [{ kind: 'polyline', points: [...tip, ...add(back, side), ...add(back, side, -1)], style: 'dimension', closed: true, filled: true, ...width }];
      case 'open':
        return [line(add(back, side), tip, add(back, side, -1))];
      case 'tick': {
        // the stroke leans 45° across the line, its middle on the tip, as long as an arrow
        const v: P = [(toward[0] - toward[1]) / Math.SQRT2, (toward[1] + toward[0]) / Math.SQRT2];
        return [line(add(tip, v, -st.arrow / 2), add(tip, v, st.arrow / 2))];
      }
      case 'dot':
        return [{ kind: 'polyline', points: circlePolyline(tip, st.arrow * DOT_RADIUS, 16), style: 'dimension', closed: true, filled: true, ...width }];
      case 'none':
        return [];
    }
  };
  /**
   * A dimension line between `a` and `b` (on the line itself) with an arrow at each end, outside when they are too close for the arrows and the text between them.
   * `text` is how far along the line, from `a` toward `b`, the text reaches: a text slid out beyond an arrow (its middle past it) has the line drawn on under it
   * (ISO 129-1), so it is not left standing apart from the dimension it gives. A text that only overhangs the arrows, its middle between them, leaves the line as it is.
   */
  const dimensionLine = (a: P, b: P, text?: [number, number]): SceneItem[] => {
    const d = sub(b, a);
    const l = len(d);
    const u: P = l > 0 ? [d[0] / l, d[1] / l] : [1, 0];
    const roomy = l >= 2 * st.arrow + 1;
    // too close: the arrows are outside, pointing in, on stubs of the line
    const stub = roomy ? 0 : st.arrow + 2;
    const textMid = text ? (text[0] + text[1]) / 2 : l / 2;
    const from = textMid < 0 ? Math.min(-stub, text![0]) : -stub, to = textMid > l ? Math.max(l + stub, text![1]) : l + stub;
    const arrows = roomy ? [...arrowhead(a, [-u[0], -u[1]]), ...arrowhead(b, u)] : [...arrowhead(a, u), ...arrowhead(b, [-u[0], -u[1]])];
    return [line(add(a, u, from), add(a, u, to)), ...arrows];
  };
  /** Text of a dimension on a line with direction angle `a` (degrees), kept readable (never upside down), above the line at `mid`; `width` is how far it reaches along the line. */
  const textOn = (mid: P, angle: number, parts: readonly DimensionTextPart[]): { at: P; items: SceneText[]; width: number } => {
    let a = angle;
    while (a > 90 + 1e-9) a -= 180;
    while (a <= -90 + 1e-9) a += 180;
    const r = (a * Math.PI) / 180;
    const at = add(mid, [-Math.sin(r), Math.cos(r)], 1);
    const { items, width } = dimensionTextItems(parts, at, st.text, 'center', a);
    return { at, items, width };
  };
  return { line, arrowhead, dimensionLine, textOn };
}

/** Where an element is in the view (x to the right, y up). */
const inView = (e: ElementFacts, axes: ViewAxes): P => {
  const r = rightOf(axes);
  return [dot(e.point, r), dot(e.point, sheetUp(axes))];
};

/** Whether an element (a plane or a line) is square to the direction measured in the view: `dir` is its normal or direction in the part. */
const squareTo = (e: ElementFacts, axes: ViewAxes, along: 'x' | 'y'): boolean => {
  if (!e.dir) return true;
  const along3 = along === 'x' ? rightOf(axes) : sheetUp(axes);
  // a plane's normal and a line's direction: a plane counts when its normal is along the measure; a line when it is across it (it is seen as a line square to the measure)
  return e.type === 'line' ? Math.abs(dot(e.dir, along3)) <= 1e-6 : Math.abs(dot(e.dir, along3)) >= PARALLEL;
};

const isBound = (e: ElementFacts) => e.type === 'plane' || e.type === 'line';

/**
 * Evaluates a dimension of a view placed at `placed`: its value and text and the lines it is drawn with. `resolved` says what its elements are; without it (or with
 * an error) there is nothing to draw and the answer says why.
 */
export function evaluateDimension(d: Dimension, resolved: ElementsResult | undefined, axes: ViewAxes, placed: PlacedView, unit: LengthUnit = 'mm', style: Style = DIM_STYLE_DEFAULT, viewLines?: ViewLines | null): DimensionOutcome {
  const outcome = evaluateDimensionGeometry(d, resolved, axes, placed, unit, style, viewLines);
  if (!d.textOffset || 'error' in outcome) return outcome;
  const [dx, dy] = d.textOffset;
  const move = ([x, y]: P): P => [x + dx, y + dy];
  return {
    ...outcome,
    items: outcome.items.map((item) => item.kind === 'text' ? { ...item, at: move(item.at) } : item),
    ...(outcome.dxf ? { dxf: { ...outcome.dxf, textAt: move(outcome.dxf.textAt) } } : {}),
  };
}

/** The crossing of two projected straight edges, optionally along their extensions. */
export function drawingEdgeIntersection(a: P, b: P, c: P, d: P, extended: boolean): P | null {
  const u = sub(b, a), v = sub(d, c), w = sub(c, a);
  const cross = (x: P, y: P) => x[0] * y[1] - x[1] * y[0];
  const denominator = cross(u, v);
  const lengths = len(u) * len(v);
  if (!(lengths > 1e-12 && Math.abs(denominator) > lengths * 1e-6)) return null;
  const first = cross(w, v) / denominator, second = cross(w, u) / denominator;
  if (!extended && [first, second].some(t => t < -1e-8 || t > 1 + 1e-8)) return null;
  const at = add(a, u, first);
  return at.every(Number.isFinite) ? at : null;
}

function evaluateDimensionGeometry(d: Dimension, resolved: ElementsResult | undefined, axes: ViewAxes, placed: PlacedView, unit: LengthUnit, style: Style, viewLines: ViewLines | null | undefined): DimensionOutcome {
  axes = normalizedViewAxes(axes);
  const refs = dimensionRefs(d);
  if (!resolved && refs.every(r => r.kind === 'projection')) resolved = { elements: refs.map(() => null) };
  if (!resolved) return { error: t('drawing.dimPending') };
  if ('error' in resolved) return resolved;
  const els: ElementFacts[] = [];
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i]!;
    if (ref.kind === 'projection') {
      const e = projectionFacts(ref, viewLines, axes);
      if (!e) return { error: t('drawing.projectedRefLost') };
      els.push(e); continue;
    }
    const e = resolved.elements[i];
    if (!e) return { error: t('drawing.dimPending') };
    const point = refs[i]?.point;
    if (!point || (e.kind === 'vertex' && e.type === 'point')) { els.push(e); continue; }
    let at: [number, number, number] | undefined;
    if (point === 'intersection' && ref.crossing && e.type === 'line' && e.ends && e.crossingEnds) {
      const right = rightOf(axes), up = sheetUp(axes);
      const project = (p: readonly number[]): P => [dot(p, right), dot(p, up)];
      const hit = drawingEdgeIntersection(project(e.ends[0]), project(e.ends[1]), project(e.crossingEnds[0]), project(e.crossingEnds[1]), ref.crossing.extended);
      if (hit) at = [right[0] * hit[0] + up[0] * hit[1], right[1] * hit[0] + up[1] * hit[1], right[2] * hit[0] + up[2] * hit[1]];
    }
    if ((point === 'sketchPositive' || point === 'sketchNegative') && ref.kind === 'sketch' && e.type === 'circle' && !e.arc && e.dir && e.radius !== undefined && Math.abs(dot(e.dir, axes.dir)) <= PERPENDICULAR) {
      const right = rightOf(axes), up = sheetUp(axes);
      const x = dot(e.dir, right), y = dot(e.dir, up), length = Math.hypot(x, y);
      if (length > 1e-9) {
        const sign = point === 'sketchPositive' ? 1 : -1;
        at = e.point.map((v, j) => v + sign * e.radius! * (-y * right[j]! + x * up[j]!) / length) as [number, number, number];
      }
    }
    if (point === 'midpoint' && e.kind === 'edge' && e.type === 'line') at = e.point;
    if (point.startsWith('quadrant') && (e.type === 'circle' || e.type === 'cylinder') && e.dir && e.radius !== undefined && Math.abs(dot(e.dir, axes.dir)) >= PARALLEL) {
      const q = Number(point.slice(-1));
      const direction = q % 2 === 0 ? rightOf(axes) : sheetUp(axes);
      const sign = q < 2 ? 1 : -1;
      at = e.point.map((v, j) => v + sign * e.radius! * direction[j]!) as [number, number, number];
    }
    if (point.startsWith('outline') && e.type === 'cylinder' && e.dir && e.radius !== undefined && e.ends && Math.abs(dot(e.dir, axes.dir)) <= PERPENDICULAR) {
      const right = rightOf(axes), up = sheetUp(axes);
      const x = dot(e.dir, right), y = dot(e.dir, up), len = Math.hypot(x, y);
      if (len > 1e-9) {
        const base = point.includes('Start') ? e.ends[0] : point.includes('End') ? e.ends[1] : e.ends[0].map((v, j) => (v + e.ends![1][j]!) / 2);
        const side = point.endsWith('Positive') ? 1 : -1;
        at = base.map((v, j) => v + side * e.radius! * (-y * right[j]! + x * up[j]!) / len) as [number, number, number];
      }
    }
    if (!at || !at.every(Number.isFinite)) return { error: t('drawing.dimPointLost') };
    els.push({ kind: 'vertex', type: 'point', point: at });
  }
  if (d.kind === 'linear') return linear(d, els[0]!, els[1]!, axes, placed, unit, style, viewLines);
  if (d.kind === 'angle') return angle(d, els[0]!, els[1]!, axes, placed, style);
  if (d.kind === 'ordinate') return ordinate(d, els, axes, placed, unit, style, viewLines);
  if (d.kind === 'chamfer') return chamfer(d, els[0]!, axes, placed, unit, style);
  return circle(d, els[0]!, axes, placed, unit, style, viewLines);
}

/** The visible contour through `p` along the extension line's direction, as merged intervals of the perpendicular coordinate. */
function contourIntervals(p: P, across: 0 | 1, viewLines?: ViewLines | null): [number, number][] {
  const along = across === 0 ? 1 : 0;
  const intervals: [number, number][] = [];
  for (const poly of viewLines?.visible ?? []) for (let i = 0; i + 3 < poly.length; i += 2) {
    const a: P = [poly[i]!, poly[i + 1]!], b: P = [poly[i + 2]!, poly[i + 3]!];
    if (Math.abs(a[across] - p[across]) > 1e-6 || Math.abs(b[across] - p[across]) > 1e-6) continue;
    intervals.push([Math.min(a[along], b[along]), Math.max(a[along], b[along])]);
  }
  intervals.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const interval of intervals) {
    const last = merged.at(-1);
    if (last && interval[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], interval[1]);
    else merged.push([...interval]);
  }
  return merged;
}

/**
 * Where an extension line starts: at the feature it measures (ISO 129-1), on the end of the feature's own contour nearest the dimension row — the contour through
 * the feature nearest its middle, and of two as near (the two sides of a ring) the one toward the row. A point starts at the point. In a section the line crosses
 * the hatching to get there (ADR 0290): ADR 0262 (rule D1) moved it out past the hatching and the outline instead, so it started nowhere near what it measured
 * and, with several in one place, which feature each one meant could not be told. The planner still prefers an unsectioned view for a place (`merit`).
 */
function contourAttach(p: P, e: ElementFacts, axes: ViewAxes, across: 0 | 1, outward: 1 | -1, viewLines?: ViewLines | null): P {
  const along = across === 0 ? 1 : 0;
  if (!isBound(e)) return p;
  const centre = e.center ? inView({ ...e, point: e.center }, axes) : p;
  const merged = contourIntervals(p, across, viewLines);
  const q: P = [...p];
  if (merged.length) {
    const distance = (range: P) => Math.max(range[0] - centre[along], centre[along] - range[1], 0);
    const toward = (range: P) => outward * range[outward > 0 ? 1 : 0];
    merged.sort((a, b) => distance(a) - distance(b) || toward(b) - toward(a));
    const nearest = merged.filter((m) => distance(m) <= distance(merged[0]!) + 1e-6);
    const interval = nearest.reduce((a, b) => (toward(b) > toward(a) ? b : a));
    q[along] = interval[outward > 0 ? 1 : 0];
  } else q[along] = centre[along];
  return q;
}

/**
 * An ordinate dimension (D-I4): each element's distance from the origin along the view's x (or y), written on its own extension line beyond a row outside the
 * view, the origin's 0 among them. Where the values come closer than a text's height, the extension lines jog sideways so that the texts stand apart (ISO 129-1),
 * keeping their order. The first value is the dimension's `value`; `text` lists them all.
 */
function ordinate(d: Extract<Dimension, { kind: 'ordinate' }>, els: readonly ElementFacts[], axes: ViewAxes, placed: PlacedView, unit: LengthUnit, st: Style, viewLines?: ViewLines | null): DimensionOutcome {
  const { line } = pen(st);
  const DIM_TEXT = st.text;
  const k = d.axis === 'x' ? 0 : 1;
  const along = d.axis === 'x' ? 'x' : 'y';
  for (const e of els) if (isBound(e) && !squareTo(e, axes, along)) return { error: t('drawing.ordinateNotAcross') };
  const at = els.map((e) => inView(e, axes));
  const origin = at[0]![k];
  const box = { left: placed.at[0] - placed.w / 2, right: placed.at[0] + placed.w / 2, bottom: placed.at[1] - placed.h / 2, top: placed.at[1] + placed.h / 2 };
  const outward = d.offset > 0 ? 1 : -1;
  // where the row is: beyond the box on its side, `offset` from it
  const edge = d.axis === 'x' ? (outward > 0 ? box.top : box.bottom) : outward > 0 ? box.right : box.left;
  const row = edge + d.offset;
  const entries = at.map((p, i) => {
    const e = els[i]!;
    const attached = viewLines ? contourAttach(p, e, axes, k, outward, viewLines) : p;
    // the witness starts at the feature, as a linear dimension's extension line does (ADR 0290), not at the outline beyond it
    const witness = attached;
    const s = toSheet(placed, witness[0], witness[1]);
    const value = Math.abs(p[k] - origin);
    const words = i === 0 ? { text: '0', parts: ['0'] } : dimensionWords(d, value, undefined, unit, d.trailingZeros ?? st.trailingZeros);
    return { s, value, ...words, bound: isBound(els[i]!) };
  });
  // the texts along the row, in the order of their elements, at least a text's height and a gap apart
  const gap = DIM_TEXT * 1.5;
  const order = entries.map((_, i) => i).sort((a, b) => entries[a]!.s[k] - entries[b]!.s[k]);
  const place = new Map<number, number>();
  let last = -Infinity;
  for (const i of order) {
    const want = Math.max(entries[i]!.s[k], last + gap);
    place.set(i, want);
    last = want;
  }
  // centred again on where the elements are, so that a crowd spreads both ways
  const shift = (order.reduce((sum, i) => sum + place.get(i)! - entries[i]!.s[k], 0) / Math.max(1, order.length)) * 0.5;
  for (const i of order) place.set(i, place.get(i)! - shift);
  const items: SceneItem[] = [];
  const jog = 3;
  for (const [i, e] of entries.entries()) {
    const across = place.get(i)!;
    // from the element's actual contour (a gap off it) to the row, jogging to where its text is
    const from = (e.bound && !viewLines) ? edge + outward * GAP : (d.axis === 'x' ? e.s[1] : e.s[0]) + outward * GAP;
    const knee = row - outward * jog;
    const pts: P[] =
      d.axis === 'x'
        ? [[e.s[0], from], [e.s[0], knee], [across, row], [across, row + outward * 1]]
        : [[from, e.s[1]], [knee, e.s[1]], [row, across], [row + outward * 1, across]];
    items.push(line(...pts));
    // the text along the extension line beyond the row, read from the bottom or the right of the sheet (1 mm clear of the extension line end)
    const anchor = outward > 0 ? 'left' : 'right';
    if (d.axis === 'x') items.push(...dimensionTextItems(e.parts, [across + DIM_TEXT / 2, row + outward * 2], DIM_TEXT, anchor, 90).items);
    else items.push(...dimensionTextItems(e.parts, [row + outward * 2, across - DIM_TEXT / 2], DIM_TEXT, anchor).items);
  }
  const values = entries.slice(1).map((e) => e.value);
  const handle: DimensionHandle = {
    kind: 'ordinate',
    orientation: d.axis === 'x' ? 'horizontal' : 'vertical',
    mid: d.axis === 'x' ? [(box.left + box.right) / 2, row] : [row, (box.bottom + box.top) / 2],
    u: d.axis === 'x' ? [1, 0] : [0, 1],
    box,
    a: entries[0]!.s,
    b: entries[entries.length - 1]!.s,
    placed,
  };
  return { value: values[0] ?? 0, values, text: entries.map((e) => e.text).join(' / '), items, handle };
}

/** What an element is seen as in a view when it is a line: a point on it, its direction (unit), and the point of the element the angle is measured toward. */
function seenAsLine(e: ElementFacts, axes: ViewAxes): { p: P; d: P; c: P } | { error: string } {
  const right = rightOf(axes);
  const up = sheetUp(axes);
  const to = (v: readonly number[]): P => [dot(v, right), dot(v, up)];
  if (!e.dir || (e.type !== 'plane' && e.type !== 'line')) return { error: t('drawing.dimNotAngle') };
  // a plane has to be edge-on (its normal across the view's direction), a line true (its direction across it too)
  if (Math.abs(dot(e.dir, axes.dir)) > 1e-6 && e.type === 'plane') return { error: t('drawing.dimNotEdgeOn') };
  if (Math.abs(dot(e.dir, axes.dir)) > 1e-6 && e.type === 'line') return { error: t('drawing.dimNotEdgeOn') };
  const v = to(e.dir);
  const l = len(v);
  if (l < 1e-9) return { error: t('drawing.dimNotEdgeOn') };
  const d: P = e.type === 'plane' ? [-v[1] / l, v[0] / l] : [v[0] / l, v[1] / l];
  const p = to(e.point);
  return { p, d, c: e.center ? to(e.center) : p };
}

/**
 * An angle between two lines of the view: the arc of radius `arc` (on the sheet) about where the lines meet, from the ray toward the first element to the ray toward
 * the second, with an arrow at each end, extension lines along the rays and the value over the middle of the arc. The angle is the one the two rays enclose
 * (0 to 180°); `supplementary` turns the second ray round.
 */
function angle(d: Extract<Dimension, { kind: 'angle' }>, ea: ElementFacts, eb: ElementFacts, axes: ViewAxes, placed: PlacedView, st: Style): DimensionOutcome {
  const { line, arrowhead } = pen(st);
  const DIM_TEXT = st.text;
  const ARROW = st.arrow;
  const la = seenAsLine(ea, axes);
  if ('error' in la) return la;
  const lb = seenAsLine(eb, axes);
  if ('error' in lb) return lb;
  const den = la.d[0] * lb.d[1] - la.d[1] * lb.d[0];
  if (Math.abs(den) < 1e-9) return { error: t('drawing.dimParallel') };
  // where the two lines meet
  const w: P = sub(lb.p, la.p);
  const s = (w[0] * lb.d[1] - w[1] * lb.d[0]) / den;
  const meet: P = add(la.p, la.d, s);
  const ray = (l: { d: P; c: P }): P => {
    const along = (l.c[0] - meet[0]) * l.d[0] + (l.c[1] - meet[1]) * l.d[1];
    return along < 0 ? [-l.d[0], -l.d[1]] : l.d;
  };
  const r1 = ray(la);
  let r2 = ray(lb);
  if (d.supplementary) r2 = [-r2[0], -r2[1]];
  const sweep = Math.atan2(r1[0] * r2[1] - r1[1] * r2[0], r1[0] * r2[0] + r1[1] * r2[1]); // signed, -π..π
  const value = (Math.abs(sweep) * 180) / Math.PI;
  const { text, parts } = dimensionWords(d, value, undefined, 'mm', d.trailingZeros ?? st.trailingZeros);
  if (d.leader !== undefined && d.angle !== undefined) {
    // with a leader (v45, ADR 0266): from the middle of the first element, as a chamfer's, the same value the arc would write
    const tip = toSheet(placed, la.c[0], la.c[1]);
    const th = (d.angle * Math.PI) / 180;
    const u: P = [Math.cos(th), Math.sin(th)];
    const outer = add(tip, u, d.leader);
    const dir = u[0] >= 0 ? 1 : -1;
    const textAt: P = [outer[0] + dir * 1, outer[1] + 1];
    const label = dimensionTextItems(parts, textAt, DIM_TEXT, dir > 0 ? 'left' : 'right');
    const shelfEnd: P = [outer[0] + dir * (label.width + 2), outer[1]];
    const items: SceneItem[] = [line(shelfEnd, outer, tip), ...arrowhead(tip, [-u[0], -u[1]]), ...label.items];
    const middle: P = [textAt[0] + (dir * label.width) / 2, textAt[1] + DIM_TEXT / 2];
    return { value, text, ...stackedParts(parts), items, handle: { kind: 'round', centre: tip, radius: 0 }, dxf: { textAt: middle, geometry: { kind: 'radius', centre: tip, near: tip, leader: d.leader } } };
  }
  const centre = toSheet(placed, meet[0], meet[1]);
  const R = d.arc;
  const a1 = Math.atan2(r1[1], r1[0]);
  const sign = sweep >= 0 ? 1 : -1;
  const at = (ang: number): P => [centre[0] + R * Math.cos(ang), centre[1] + R * Math.sin(ang)];
  const tangent = (ang: number): P => [-Math.sin(ang) * sign, Math.cos(ang) * sign]; // along the sweep
  const items: SceneItem[] = [];
  // the rays carry extension lines from just off the corner to a little past the arc
  for (const r of [r1, r2]) items.push(line(add(centre, r, GAP), add(centre, r, R + OVERSHOOT)));
  const arcLength = R * Math.abs(sweep);
  const inside = arcLength >= 2 * ARROW + 1;
  const stub = inside ? 0 : (ARROW + 2) / R;
  const steps = Math.max(8, Math.ceil((Math.abs(sweep) + 2 * stub) / (Math.PI / 36)));
  const from = a1 - sign * stub;
  const total = sweep + sign * 2 * stub;
  items.push(line(...Array.from({ length: steps + 1 }, (_, k) => at(from + (total * k) / steps))));
  const end = a1 + sweep;
  const forward = (ang: number): P => tangent(ang);
  const backward = (ang: number): P => [-tangent(ang)[0], -tangent(ang)[1]];
  items.push(...arrowhead(at(a1), inside ? backward(a1) : forward(a1)), ...arrowhead(at(end), inside ? forward(end) : backward(end)));
  const mid = a1 + sweep / 2;
  const slid = mid + (d.slide ?? 0) / R; // the text goes along the arc, by what was slid (mm)
  const textAt: P = [centre[0] + (R + DIM_TEXT) * Math.cos(slid), centre[1] + (R + DIM_TEXT) * Math.sin(slid) - DIM_TEXT / 2];
  items.push(...dimensionTextItems(parts, textAt, DIM_TEXT, 'center').items);
  const far = (r: P): P => add(centre, r, R + OVERSHOOT);
  return { value, text, ...stackedParts(parts), items, handle: { kind: 'angle', centre, radius: R, mid }, dxf: { textAt: [textAt[0], textAt[1] + DIM_TEXT / 2], geometry: { kind: 'angular', first: [centre, far(r1)], second: [centre, far(r2)], arc: at(mid) } } };
}

/** The foot of the perpendicular from `q` to the line through `p` along the unit `d`. */
const footOn = (q: P, p: P, d: P): P => {
  const t = (q[0] - p[0]) * d[0] + (q[1] - p[1]) * d[1];
  return [p[0] + d[0] * t, p[1] + d[1] * t];
};

/**
 * The two points an aligned dimension runs between (D-I2): two points as they are; a point and a line (a straight edge, a plane seen edge-on), the point and the
 * foot of the perpendicular from it to the line — the distance from a point to a line is the shortest one; two lines, which have to be parallel, a point of the
 * first and the foot of the perpendicular from it to the second.
 */
function alignedEnds(ea: ElementFacts, eb: ElementFacts, axes: ViewAxes): [P, P] | { error: string } {
  const lineA = isBound(ea) ? seenAsLine(ea, axes) : null;
  const lineB = isBound(eb) ? seenAsLine(eb, axes) : null;
  if (lineA && 'error' in lineA) return lineA;
  if (lineB && 'error' in lineB) return lineB;
  const A = lineA ? lineA.p : inView(ea, axes);
  if (lineA && lineB) {
    if (Math.abs(lineA.d[0] * lineB.d[1] - lineA.d[1] * lineB.d[0]) > 1e-6) return { error: t('drawing.dimNotParallel') };
    return [A, footOn(A, lineB.p, lineB.d)];
  }
  if (lineB) return [A, footOn(A, lineB.p, lineB.d)];
  const B = inView(eb, axes);
  if (lineA) return [footOn(B, lineA.p, lineA.d), B];
  return [A, B];
}

/**
 * Where a cylinder's outline is, seen from the side (D-I2): its axis's point moved `radius` square to the axis as the view sees it, to the left (side 1) or the
 * right (-1). Null when the cylinder is not seen from the side (its axis along the view): it has no outline then, only a circle.
 */
function outlinePoint(e: ElementFacts, side: 1 | -1, axes: ViewAxes): P | null {
  if (e.type !== 'cylinder' || !e.dir || e.radius === undefined) return null;
  const a: P = [dot(e.dir, rightOf(axes)), dot(e.dir, sheetUp(axes))];
  const l = len(a);
  if (l < 1e-6) return null;
  const n: P = [-a[1] / l, a[0] / l];
  const p = inView(e, axes);
  return [p[0] + side * e.radius * n[0], p[1] + side * e.radius * n[1]];
}

function linear(d: Extract<Dimension, { kind: 'linear' }>, ea: ElementFacts, eb: ElementFacts, axes: ViewAxes, placed: PlacedView, unit: LengthUnit, st: Style, viewLines?: ViewLines | null): DimensionOutcome {
  const { line, dimensionLine, textOn } = pen(st);
  const DIM_TEXT = st.text;
  let A = inView(ea, axes);
  let B = inView(eb, axes);
  for (const [which, side, e] of [[0, d.aSide, ea], [1, d.bSide, eb]] as const) {
    if (side === undefined) continue;
    const at = outlinePoint(e, side, axes);
    if (!at) return { error: t('drawing.dimNoOutline') };
    if (which === 0) A = at;
    else B = at;
  }
  if (d.orientation === 'aligned' && d.aSide === undefined && d.bSide === undefined) {
    const ends = alignedEnds(ea, eb, axes);
    if ('error' in ends) return ends;
    [A, B] = ends;
  }
  if (d.orientation !== 'aligned') {
    const along = d.orientation === 'horizontal' ? 'x' : 'y';
    for (const e of [ea, eb]) if (isBound(e) && !squareTo(e, axes, along)) return { error: t('drawing.dimNotAcross') };
  }
  const value = d.orientation === 'horizontal' ? Math.abs(B[0] - A[0]) : d.orientation === 'vertical' ? Math.abs(B[1] - A[1]) : Math.hypot(B[0] - A[0], B[1] - A[1]);
  const { text, parts } = dimensionWords(d, value, undefined, unit, d.trailingZeros ?? st.trailingZeros);
  // The line of a linear dimension is either on the view (ADR 0227: a place of the view, in the view's own millimetres) or outside it (`offset` from its box).
  const inside = d.insideAt !== undefined && d.orientation !== 'aligned';
  // the view's coordinate the feature is placed by (`across`: x for a horizontal dimension) and the one its extension line runs along (`along`)
  const across = d.orientation === 'horizontal' ? 0 : 1, along = across === 0 ? 1 : 0;
  // Extend from the referenced contour, never the overall view rectangle.
  const attach = (p: P, e: ElementFacts): P => d.orientation === 'aligned' ? p : contourAttach(p, e, axes, across, d.offset > 0 ? 1 : -1, viewLines);
  /**
   * On the view (ADR 0227) the arrow touches the feature where its contour crosses the line, and no extension line is drawn: it would lie on the outline. Where the
   * contour stops short of the line (a rounded corner, a shorter step), or the feature is a point (a vertex, a hole's middle), an extension line runs to the line
   * from the contour's end nearest it, or from the point. Returns that end in the view's `along`, or null when no extension line is drawn — the contour crosses the
   * line, or it is a face, an edge or an outline whose extent the view's lines do not show (not yet come), so where it ends is not known.
   */
  const onViewExtensionFrom = (p: P, e: ElementFacts, side: 1 | -1 | undefined): number | null => {
    const at = d.insideAt!;
    const merged = contourIntervals(p, across, viewLines);
    if (merged.length) {
      if (merged.some(([lo, hi]) => at >= lo - 1e-6 && at <= hi + 1e-6)) return null;
      const ends = merged.flat();
      return ends.reduce((best, x) => (Math.abs(x - at) < Math.abs(best - at) ? x : best), ends[0]!);
    }
    return isBound(e) || side !== undefined ? null : p[along];
  };
  const attachedA = inside ? A : attach(A, ea), attachedB = inside ? B : attach(B, eb);
  const sA = toSheet(placed, attachedA[0], attachedA[1]);
  const sB = toSheet(placed, attachedB[0], attachedB[1]);
  const box = { left: placed.at[0] - placed.w / 2, right: placed.at[0] + placed.w / 2, bottom: placed.at[1] - placed.h / 2, top: placed.at[1] + placed.h / 2 };
  const above = d.offset > 0;
  const off = Math.abs(d.offset);
  let n: P; // from the features toward the dimension line
  let u: P; // along the dimension line, from A toward B
  let c: number; // n · (a point of the dimension line)
  let edge: number | null = null; // view-box datum used only to position the dimension line
  if (d.orientation === 'horizontal') {
    u = [sB[0] >= sA[0] ? 1 : -1, 0];
    if (inside) {
      // the place on the view, turned into the sheet; the side the line is on is the side of the features it falls
      const lineY = toSheet(placed, 0, d.insideAt!)[1];
      const side = lineY >= sA[1] ? 1 : -1;
      n = [0, side];
      c = side * lineY;
    } else {
      n = above ? [0, 1] : [0, -1];
      edge = above ? box.top : -box.bottom;
      c = edge + off;
    }
  } else if (d.orientation === 'vertical') {
    u = [0, sB[1] >= sA[1] ? 1 : -1];
    if (inside) {
      const lineX = toSheet(placed, d.insideAt!, 0)[0];
      const side = lineX >= sA[0] ? 1 : -1;
      n = [side, 0];
      c = side * lineX;
    } else {
      n = above ? [1, 0] : [-1, 0];
      edge = above ? box.right : -box.left;
      c = edge + off;
    }
  } else {
    const dd = sub(sB, sA);
    const l = len(dd);
    u = l > 0 ? [dd[0] / l, dd[1] / l] : [1, 0];
    n = above ? [-u[1], u[0]] : [u[1], -u[0]];
    c = Math.max(n[0] * sA[0] + n[1] * sA[1], n[0] * sB[0] + n[1] * sB[1]) + off;
  }
  const nd = (p: P) => n[0] * p[0] + n[1] * p[1];
  const onLine = (p: P): P => add(p, n, c - nd(p));
  const items: SceneItem[] = [];
  if (!inside) {
    for (const s of [sA, sB]) {
      // Leave the usual paper-space gap at the actual referenced contour.
      const from: P = add(s, n, GAP);
      const to = add(onLine(s), n, OVERSHOOT);
      if (nd(to) > nd(from)) items.push(line(from, to));
    }
  } else {
    for (const [p, e, side] of [[A, ea, d.aSide], [B, eb, d.bSide]] as const) {
      const from = onViewExtensionFrom(p, e, side);
      if (from === null) continue;
      // from the feature (a gap off it) to a little past the line, on whichever side of the feature the line is
      const s = across === 0 ? toSheet(placed, p[0], from) : toSheet(placed, from, p[1]);
      const end = onLine(s);
      const l = len(sub(end, s));
      if (l <= GAP) continue;
      const v: P = [(end[0] - s[0]) / l, (end[1] - s[1]) / l];
      items.push(line(add(s, v, GAP), add(end, v, OVERSHOOT)));
    }
  }
  const a = onLine(sA);
  const b = onLine(sB);
  const mid: P = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const label = textOn(add(mid, u, d.slide ?? 0), (Math.atan2(u[1], u[0]) * 180) / Math.PI, parts);
  // where the text's middle is along the line from `a` (u runs from a toward b), and so how far it reaches either way
  const textMid = len(sub(b, a)) / 2 + (d.slide ?? 0);
  items.push(...dimensionLine(a, b, [textMid - label.width / 2, textMid + label.width / 2]));
  items.push(...label.items);
  const textAt: P = add(label.at, n, DIM_TEXT / 2);
  const handle: DimensionHandle = { kind: 'linear', orientation: d.orientation, mid, u, box, a: sA, b: sB, placed };
  return { value, text, ...stackedParts(parts), items, handle, dxf: { textAt, geometry: { kind: 'linear', a: sA, b: sB, line: a, ...(d.orientation === 'horizontal' ? { rotation: 0 } : d.orientation === 'vertical' ? { rotation: 90 } : {}) } } };
}

/**
 * Where the middle of the circle a round dimension measures is in the view (x to the right, y up): the element's own point for a cylinder, a sphere or an edge, but the
 * middle of the arc a fillet is seen as — `major` from the part's axis, on the side the leader leans. Null when the element is not seen as a circle at all: a cylinder
 * shows a circle when its axis runs along the view, but a fillet's axis must lie across it instead (its tube is then cut through, and the cut is the arc).
 */
function circleCentre(e: ElementFacts, axes: ViewAxes, u: P): P | null {
  const at = inView(e, axes);
  if (e.type !== 'torus') {
    if (e.type !== 'sphere' && !(e.dir && Math.abs(dot(e.dir, axes.dir)) >= PARALLEL)) return null;
    return at;
  }
  if (!e.dir || e.major === undefined || Math.abs(dot(e.dir, axes.dir)) > PERPENDICULAR) return null;
  // the axis as the view sees it; across it lies the arc, and a quarter turn off it is where the arc's middle is
  const ax: P = [dot(e.dir, rightOf(axes)), dot(e.dir, sheetUp(axes))];
  const l = Math.hypot(ax[0], ax[1]);
  if (l < 1e-9) return null;
  const across: P = [ax[1] / l, -ax[0] / l];
  // which of the two arcs the leader names: a leader that runs along the axis leans toward neither, and there is no arc that way to point at
  const lean = u[0] * across[0] + u[1] * across[1];
  if (Math.abs(lean) < 1e-9) return null;
  const side = lean > 0 ? 1 : -1;
  return [at[0] + side * across[0] * e.major, at[1] + side * across[1] * e.major];
}

/** The angle (0 to 2π) of a point of the view seen from `at`. */
const angleFrom = (at: P, p: P): number => {
  const a = Math.atan2(p[1] - at[1], p[0] - at[0]);
  return a < 0 ? a + 2 * Math.PI : a;
};

/**
 * A sketch arc as the view sees it (ADR 0279): whether the leader direction `u` lands on it, and the arc as a centre line on the sheet. The arc runs from its start
 * through its middle to its end; which way round that is in the view depends on which side the view looks from, so it is read from the middle, not from the sketch.
 */
function arcCentreLine(arc: NonNullable<ElementFacts['arc']>, at: P, u: P, axes: ViewAxes, placed: PlacedView): { item: SceneItem } | { error: string } {
  const r = rightOf(axes), up = sheetUp(axes);
  const see = (p: readonly number[]): P => [dot(p, r), dot(p, up)];
  const [s, m, e] = arc.map((p) => angleFrom(at, see(p)));
  const ccw = (from: number, to: number) => { let x = to - from; while (x < 0) x += 2 * Math.PI; return x; };
  // counter-clockwise from the start in the view, or else from the end: whichever passes the middle first
  const [lo, sweep] = ccw(s!, m!) <= ccw(s!, e!) ? [s!, ccw(s!, e!)] : [e!, ccw(e!, s!)];
  const leader = angleFrom([0, 0], u);
  const tol = 1e-6;
  if (ccw(lo, leader) > sweep + tol) return { error: t('drawing.dimOffArc') };
  const radius = Math.hypot(see(arc[0])[0] - at[0], see(arc[0])[1] - at[1]);
  const points: number[] = [];
  const n = Math.max(8, Math.ceil(sweep / (Math.PI / 36)));
  for (let i = 0; i <= n; i++) {
    const a = lo + (sweep * i) / n;
    points.push(...toSheet(placed, at[0] + radius * Math.cos(a), at[1] + radius * Math.sin(a)));
  }
  return { item: { kind: 'polyline', points, style: 'center' } };
}

function circle(d: Extract<Dimension, { kind: 'diameter' | 'radius' }>, e: ElementFacts, axes: ViewAxes, placed: PlacedView, unit: LengthUnit, st: Style, viewLines?: ViewLines | null): DimensionOutcome {
  const { line, arrowhead } = pen(st);
  const DIM_TEXT = st.text;
  const ARROW = st.arrow;
  if (e.radius === undefined) return { error: t('drawing.dimNotRound') };
  const th = (d.angle * Math.PI) / 180;
  const u: P = [Math.cos(th), Math.sin(th)];
  if (d.kind === 'diameter' && d.threadLeader) {
    if (!d.callout || e.type !== 'cylinder' || !e.dir || Math.abs(dot(e.dir, axes.dir)) > PERPENDICULAR || (!e.thread && !e.hole?.thread)) return { error: t('drawing.threadLeaderNeedsThread') };
    const ax: P = [dot(e.dir, rightOf(axes)), dot(e.dir, sheetUp(axes))];
    const n: P = [-ax[1], ax[0]];
    const side = n[0] * u[0] + n[1] * u[1] >= 0 ? 1 : -1;
    const ct = e.thread;
    const point = ct?.origin && ct.axis ? ct.origin.map((v, i) => v + ct.axis![i]! * ct.depth / 2) as [number, number, number] : e.center ?? e.point;
    const at = inView({ ...e, point }, axes);
    const centre = toSheet(placed, at[0], at[1]);
    const near = add(centre, n, side * e.radius * placed.scale);
    const outer = add(near, u, d.leader ?? LEADER);
    const { text, parts } = dimensionWords(d, 2 * e.radius, e, unit, d.trailingZeros ?? st.trailingZeros);
    const dir = u[0] >= 0 ? 1 : -1;
    const label = roundLabel(parts, [outer[0] + dir, outer[1] + 1], DIM_TEXT, dir > 0 ? 'left' : 'right', d.wrapWidth ?? DRAWING_TEXT_WIDTH.default);
    const shelf: P = [outer[0] + dir * (label.width + 2), outer[1]];
    return { value: 2 * e.radius, text, ...(label.parts ? { parts: label.parts } : {}), items: [line(near, outer, shelf), ...arrowhead(near, [-u[0], -u[1]]), ...label.items],
      handle: { kind: 'round', centre: near, radius: 0 } };
  }
  // the circle has to be seen as a circle
  const at = circleCentre(e, axes, u);
  if (!at) return { error: t('drawing.dimNotTrueShape') };
  // a sketch arc (ADR 0279): the leader must land on the arc, and the arc is drawn as a centre line (the model has no edge on a swept path's centre line)
  const arcLine = e.arc ? arcCentreLine(e.arc, at, u, axes, placed) : null;
  if (arcLine && 'error' in arcLine) return arcLine;
  const value = d.kind === 'diameter' ? 2 * e.radius : e.radius;
  const { text, parts } = dimensionWords(d, value, e, unit, d.trailingZeros ?? st.trailingZeros);
  const centre = toSheet(placed, at[0], at[1]);
  const r = e.radius * placed.scale;
  const near = add(centre, u, r);
  const leader = d.leader ?? LEADER;
  const outer = add(centre, u, r + leader);
  const dir = u[0] >= 0 ? 1 : -1;
  const textAt: P = [outer[0] + dir * 1, outer[1] + 1];
  const wrapWidth = d.kind === 'diameter' && d.callout ? d.wrapWidth ?? DRAWING_TEXT_WIDTH.default : undefined;
  const label = roundLabel(parts, textAt, DIM_TEXT, dir > 0 ? 'left' : 'right', wrapWidth);
  const shelfEnd: P = [outer[0] + dir * (label.width + 2), outer[1]];
  const items: SceneItem[] = [];
  const farView: P = [at[0] - u[0] * e.radius, at[1] - u[1] * e.radius];
  const farOnGeom = !viewLines || [...viewLines.visible, ...(viewLines.tangent ?? []), ...(viewLines.cut ?? [])].some((poly) => {
    for (let k = 0; k + 3 < poly.length; k += 2) {
      const ax = poly[k]!, ay = poly[k + 1]!, bx = poly[k + 2]!, by = poly[k + 3]!;
      const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
      const s = l2 > 1e-18 ? Math.max(0, Math.min(1, ((farView[0] - ax) * dx + (farView[1] - ay) * dy) / l2)) : 0;
      if (Math.hypot(farView[0] - (ax + s * dx), farView[1] - (ay + s * dy)) * placed.scale <= 0.2) return true;
    }
    return false;
  });
  if (d.kind === 'diameter' && 2 * r >= 2 * ARROW + 2 && farOnGeom) {
    // room inside and both ends of the diameter lie on drawn arcs: the line crosses the circle through its middle, an arrow at each end touching from inside
    const far = add(centre, u, -r);
    items.push(line(far, outer, shelfEnd), ...arrowhead(far, [-u[0], -u[1]]), ...arrowhead(near, u));
  } else {
    // a small circle, a split cylinder whose far side is cut away, or a radius: the leader comes from outside and its arrow touches the arc pointing in
    items.push(line(shelfEnd, outer, near), ...arrowhead(near, [-u[0], -u[1]]));
  }
  if (arcLine) items.push(arcLine.item);
  items.push(...label.items);
  const middle: P = [textAt[0] + (dir * label.width) / 2, textAt[1] + DIM_TEXT * (0.5 + (label.rows - 1) * 0.8)];
  return {
    value,
    text,
    ...(label.parts ? { parts: label.parts } : {}),
    items,
    handle: { kind: 'round', centre, radius: r },
    dxf: { textAt: middle, geometry: d.kind === 'diameter' ? { kind: 'diameter', far: add(centre, u, -r), near, leader } : { kind: 'radius', centre, near, leader } },
  };
}

function chamfer(d: Extract<Dimension, { kind: 'chamfer' }>, e: ElementFacts, axes: ViewAxes, placed: PlacedView, unit: LengthUnit, st: Style): DimensionOutcome {
  const { line, arrowhead } = pen(st);
  const DIM_TEXT = st.text;
  const right = rightOf(axes);
  const up = sheetUp(axes);
  const to = (v: readonly number[]): P => [dot(v, right), dot(v, up)];
  let ptView = to(e.center ?? e.point);
  let size = d.size, measuredAngle = d.chamferAngle ?? 45;
  if (d.straightEdge) {
    if (e.type !== 'line' || !e.dir || !e.ends || Math.abs(dot(e.dir, axes.dir)) > PERPENDICULAR) return { error: t('drawing.dimNeedsChamfer') };
    const a = to(e.ends[0]), b = to(e.ends[1]);
    const dx = Math.abs(b[0] - a[0]), dy = Math.abs(b[1] - a[1]);
    if (Math.min(dx, dy) <= 1e-9) return { error: t('drawing.dimNeedsChamfer') };
    size = Math.max(dx, dy);
    measuredAngle = Math.atan2(Math.min(dx, dy), size) * 180 / Math.PI;
    ptView = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  }
  if (d.coneSide !== undefined && e.type !== 'conePreview') {
    if (e.type !== 'cone' || !e.dir || !e.ends || !e.endRadii || Math.abs(dot(e.dir, axes.dir)) > PERPENDICULAR) return { error: t('drawing.dimNeedsChamfer') };
    const dx = dot(e.dir, right), dy = dot(e.dir, up), length = Math.hypot(dx, dy);
    const axial = Math.abs(dot(e.ends[1].map((v, i) => v - e.ends![0][i]!), e.dir));
    const radial = Math.abs(e.endRadii[1] - e.endRadii[0]);
    if (length < 1e-9 || axial <= 1e-9 || radial <= 1e-9) return { error: t('drawing.dimNeedsChamfer') };
    const a = to(e.ends[0]), b = to(e.ends[1]);
    const radius = (e.endRadii[0] + e.endRadii[1]) / 2;
    ptView = [(a[0] + b[0]) / 2 - d.coneSide * radius * dy / length, (a[1] + b[1]) / 2 + d.coneSide * radius * dx / length];
    size = e.chamferSetback ?? axial;
    measuredAngle = Math.atan2(radial, axial) * 180 / Math.PI;
  }

  const centre = toSheet(placed, ptView[0], ptView[1]);
  const th = (d.angle * Math.PI) / 180;
  const u: P = [Math.cos(th), Math.sin(th)];
  const leader = d.leader ?? LEADER;
  const outer = add(centre, u, leader);
  const value = size;
  const effective = { ...d, size, chamferAngle: measuredAngle, ...((d.coneSide !== undefined || d.straightEdge) && Math.abs(measuredAngle - 45) > 1e-6 ? { chamferFormat: 'distanceAngle' as const } : {}) };
  const { text, parts } = dimensionWords(effective, value, e, unit, d.trailingZeros ?? st.trailingZeros);
  const dir = u[0] >= 0 ? 1 : -1;
  const textAt: P = [outer[0] + dir * 1, outer[1] + 1];
  const label = dimensionTextItems(parts, textAt, DIM_TEXT, dir > 0 ? 'left' : 'right');
  const shelfEnd: P = [outer[0] + dir * (label.width + 2), outer[1]];
  const items: SceneItem[] = [];
  items.push(line(shelfEnd, outer, centre), ...arrowhead(centre, [-u[0], -u[1]]), ...label.items);
  const middle: P = [textAt[0] + (dir * label.width) / 2, textAt[1] + DIM_TEXT / 2];
  return {
    value,
    text,
    ...stackedParts(parts),
    chamfer: { size, angle: measuredAngle },
    items,
    handle: { kind: 'round', centre, radius: 0 },
    dxf: { textAt: middle, geometry: { kind: 'radius', centre, near: centre, leader } },
  };
}

// ---------------------------------------------------------------- moving a dimension with the pointer (sheet mm)

/**
 * The `offset` a linear dimension takes when its line is put through the point `p`: for a horizontal or vertical one the signed distance from the edge of the view's box
 * on the side `p` is on (at least 1 mm, so that it stays off the view); for an aligned one from the farther of its two points, on the side of the line between them that
 * `p` is on.
 */
export function offsetAt(h: Extract<DimensionHandle, { kind: 'linear' | 'ordinate' }>, p: P): number {
  const least = 1;
  if (h.orientation === 'horizontal' || h.orientation === 'vertical') {
    const w = h.orientation === 'horizontal' ? p[1] : p[0];
    const [lo, hi] = h.orientation === 'horizontal' ? [h.box.bottom, h.box.top] : [h.box.left, h.box.right];
    // the middle of the box is where the sides change over
    return w >= (lo + hi) / 2 ? Math.max(least, w - hi) : -Math.max(least, lo - w);
  }
  const npos: P = [-h.u[1], h.u[0]];
  const side = npos[0] * (p[0] - h.mid[0]) + npos[1] * (p[1] - h.mid[1]) >= 0 ? 1 : -1;
  const n: P = [npos[0] * side, npos[1] * side];
  const c0 = Math.max(n[0] * h.a[0] + n[1] * h.a[1], n[0] * h.b[0] + n[1] * h.b[1]);
  return side * Math.max(least, n[0] * p[0] + n[1] * p[1] - c0);
}

/**
 * The place on the view where the line of a linear dimension is, when the pointer is put over the view (ADR 0227): the point of the sheet turned into the
 * view's own millimetres, along the axis the dimension is square to (the x of a vertical dimension, the y of a horizontal one). Null when the pointer is off
 * the view, or when the dimension is aligned (its line is not square to the view): the line is then outside the view, `offset` from its box.
 */
export function insideAt(h: Extract<DimensionHandle, { kind: 'linear' }>, p: P): number | null {
  if (h.orientation === 'aligned') return null;
  const { box } = h;
  if (p[0] < box.left || p[0] > box.right || p[1] < box.bottom || p[1] > box.top) return null;
  const [vx, vy] = fromSheet(h.placed, p[0], p[1]);
  return Math.round((h.orientation === 'horizontal' ? vy : vx) * 100) / 100;
}

/** The direction (degrees counter-clockwise from the x axis) and the leader a diameter or a radius takes when its text is put at the point `p`. */
export function leaderAt(h: Extract<DimensionHandle, { kind: 'round' }>, p: P): { angle: number; leader: number } {
  const dx = p[0] - h.centre[0];
  const dy = p[1] - h.centre[1];
  return { angle: (Math.atan2(dy, dx) * 180) / Math.PI, leader: Math.max(2, Math.hypot(dx, dy) - h.radius) };
}

/** The radius of the arc of an angle dimension when it is put through the point `p` (at least 3 mm). */
export function arcAt(h: Extract<DimensionHandle, { kind: 'angle' }>, p: P): number {
  return Math.max(3, Math.hypot(p[0] - h.centre[0], p[1] - h.centre[1]));
}

/**
 * The tolerance the drawing's right-click menu puts on a dimension (B2.4): the same choices the properties panel offers — taking it away, the two limits
 * (±0.05), MAX, MIN, or a fit. Nothing of the file format is new here: it is the `DimensionTolerance` the panel already writes (ADR 0125), so the menu is a
 * shortcut to it and no schema changes.
 */
export type ToleranceChoice = 'none' | 'bilateral' | 'max' | 'min' | 'fit';

/**
 * The tolerance a choice puts on a dimension (B2.4), as the properties panel does: a fit is `h7` on the size a linear dimension gives (a shaft's) and `H7`
 * elsewhere (a hole's), the same letters the panel's own menu picks.
 */
export function toleranceForChoice(choice: ToleranceChoice, kind: Dimension['kind']): DimensionTolerance | null {
  if (choice === 'none') return null;
  if (choice === 'bilateral') return { type: 'bilateral', upper: 0.05, lower: -0.05 };
  if (choice === 'max') return { type: 'max' };
  if (choice === 'min') return { type: 'min' };
  return { type: 'fit', fit: kind === 'linear' ? 'h7' : 'H7' };
}

/**
 * Whether a fit can be put on all of these dimensions (B2.4). A fit is a size's (ISO 286): an angle dimension has no size, and an ordinate's is taken from
 * the origin, so the model refuses a fit on either (`drawing.dimAngleFit`, `drawing.ordinateFit`) — the menu leaves that choice out rather than let a command
 * fail, exactly as the properties panel hides it for an angle.
 */
export function fitAllowed(kinds: readonly Dimension['kind'][]): boolean {
  return !kinds.some((k) => k === 'angle' || k === 'ordinate');
}
