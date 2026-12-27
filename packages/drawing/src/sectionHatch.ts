import { autoHatchStyle, type HatchStyle, type SectionHatchRegion } from '@3db/model';
import { clipToBand, clipToOutline, hatch, insideBoundary, insideOutline, type Polyline } from './geometry';
import { fromSheet, toSheet, type PlacedView, type ViewLines } from './layout';
import { segmentDistance } from './pick';

/**
 * The hatching of a section view, part by part (ADR 0207, 0311), and which part's hatching is at a point of the sheet (ADR 0321). What is drawn, what is lit when a
 * part is chosen and what a click finds all come from here, so they cannot differ.
 */

type HatchParts = ReadonlyMap<string, Readonly<Partial<HatchStyle>>>;

/** A line of a view where it is on the sheet; a broken view (B2.7) leaves its band out, so a line across it is cut at the band's ends rather than drawn over the gap. */
export function onSheetPieces(placed: PlacedView, line: readonly number[]): Polyline[] {
  const b = placed.break;
  return (b ? clipToBand(line, b.axis, b.from, b.to) : [line]).map((piece) => {
    const out: number[] = [];
    for (let i = 0; i < piece.length; i += 2) out.push(...toSheet(placed, piece[i]!, piece[i + 1]!));
    return out;
  });
}

/** The hatch lines of one part, in the view's coordinates, cut to what a detail or a crop shows of them. */
function strokesOf(lines: ViewLines, region: SectionHatchRegion, placed: PlacedView, base: Readonly<HatchStyle>, parts: HatchParts): Polyline[] {
  const { angle, spacing } = { ...autoHatchStyle(base, region.order), ...parts.get(region.component) };
  return clipped(lines, hatch(region.cut, spacing / placed.scale, (angle * Math.PI) / 180));
}

function clipped(lines: ViewLines, all: readonly (readonly number[])[]): Polyline[] {
  let out = all.map((l) => [...l]);
  for (const outline of lines.hatchClip ?? []) out = out.flatMap((l) => clipToOutline(l, outline));
  return out;
}

/** The parts a view cuts; a part's own drawing is one region without a name. */
const regionsOf = (lines: ViewLines): SectionHatchRegion[] => (lines.cut ? (lines.cutRegions ?? [{ component: '', order: 0, cut: lines.cut }]) : []);

/** Every hatch line of a view, on the sheet. */
export const hatchLines = (lines: ViewLines, placed: PlacedView, base: Readonly<HatchStyle>, parts: HatchParts): Polyline[] =>
  regionsOf(lines).flatMap((r) => strokesOf(lines, r, placed, base, parts)).flatMap((l) => onSheetPieces(placed, l));

/** The hatch lines of one part and the edges of what is cut of it, on the sheet: how a chosen part is lit. Nothing when the view does not cut it. */
export function partHatchLines(lines: ViewLines | null | undefined, placed: PlacedView, component: string, base: Readonly<HatchStyle>, parts: HatchParts): Polyline[] {
  if (!lines) return [];
  return regionsOf(lines)
    .filter((r) => r.component === component)
    .flatMap((r) => [...clipped(lines, r.cut), ...strokesOf(lines, r, placed, base, parts)])
    .flatMap((l) => onSheetPieces(placed, l));
}

/**
 * The part of the assembly whose cut face is at a point of the sheet, by its leaf (`SectionHatchRegion.component`); null outside every cut face: in a hole, beyond what
 * a detail or a crop shows, in the gap of a broken view. Between the hatch lines counts as on them. Where parts are modelled into each other (a press fit) both faces
 * are there, and the one with the nearest hatch line is meant.
 */
export function hatchedPartAt(lines: ViewLines | null | undefined, placed: PlacedView, p: readonly [number, number], base: Readonly<HatchStyle>, parts: HatchParts): string | null {
  if (!lines?.cut || !lines.cutRegions) return null;
  const [x, y] = fromSheet(placed, p[0], p[1]);
  // a point in the gap of a broken view is of no place on the part: going back to the sheet from what it is read as does not come to it again
  const again = toSheet(placed, x, y);
  if (Math.hypot(again[0] - p[0], again[1] - p[1]) > 1e-6) return null;
  if (!(lines.hatchClip ?? []).every((o) => insideOutline(o, x, y))) return null;
  const at = lines.cutRegions.filter((r) => insideBoundary(r.cut, x, y));
  if (at.length < 2) return at[0]?.component ?? null;
  const gap = (r: SectionHatchRegion) => Math.min(...strokesOf(lines, r, placed, base, parts).map((l) => segmentDistance([x, y], [l[0]!, l[1]!], [l[l.length - 2]!, l[l.length - 1]!])), Infinity);
  return at.map((r) => ({ id: r.component, gap: gap(r) })).reduce((a, b) => (b.gap < a.gap ? b : a)).id;
}
