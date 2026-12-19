import { t } from '@3db/i18n';
import { CommandError } from './commands';

/**
 * The unspecified (general) tolerances of a sheet (v51, ADR 0299): what a dimension without a tolerance of its own may vary by, written in a table beside the
 * title block, and the general surface roughness of the part.
 *
 * Two rules, as the user chooses:
 * - `decimals`: by how many decimals the number is written (「.X = ±0.5」, 「.XX = ±0.1」 …), and one angle tolerance. The number counted is the number the sheet
 *   writes, not the decimals asked for: with trailing zeros dropped, 10.50 is written 「10.5」 and a reader takes the one-decimal row.
 * - `iso2768`: ISO 2768-1 by the size of the dimension and a class (f, m, c, v); an angle by the length of its shorter leg.
 *
 * The values are in millimetres (as a dimension's own tolerance is) and degrees. A row left out has no value: a number written with those decimals has no
 * general tolerance, which the drawing's check reports rather than guessing one.
 */

export type GeneralToleranceRule = 'decimals' | 'iso2768';
export const GENERAL_TOLERANCE_RULES: readonly GeneralToleranceRule[] = ['decimals', 'iso2768'];

/** The tolerance classes of ISO 2768-1: fine, medium, coarse, very coarse. */
export type Iso2768Class = 'f' | 'm' | 'c' | 'v';
export const ISO2768_CLASSES: readonly Iso2768Class[] = ['f', 'm', 'c', 'v'];

/** How many rows the decimals rule has: a number written with 0, 1, 2, 3 or 4 decimals (a dimension is written with at most four, `precision`). */
export const GENERAL_TOLERANCE_PLACES = 5;

export interface GeneralTolerance {
  rule: GeneralToleranceRule;
  /** `decimals`: ± (mm) of a length written with 0 … 4 decimals, by index; `null` where the table has no row. Exactly five entries. */
  places?: (number | null)[];
  /** `decimals`: ± (degrees) of an angle, whatever its decimals. Absent: angles have no general tolerance. */
  angle?: number;
  /** `iso2768`: the class. */
  isoClass?: Iso2768Class;
  /** The general surface roughness Ra (µm, ISO 1302), for both rules. Absent: none is written. */
  roughness?: number;
}

/** Bounds of a value (mm and degrees): above zero, and at most what any table writes. */
export const GENERAL_TOLERANCE_LIMITS = { length: 100, angle: 45 } as const;

/**
 * ISO 2768-1 table 1, linear dimensions: the upper bound of each size range (mm; a size is in the first range whose bound it does not pass, the first range
 * starting at 0.5) and the ± of each class there. `null`: the class has no value for that range (v below 3 mm). Below 0.5 mm the standard gives none: such a
 * size must carry a tolerance of its own.
 */
export const ISO2768_LINEAR: readonly { upTo: number; f: number | null; m: number | null; c: number | null; v: number | null }[] = [
  { upTo: 3, f: 0.05, m: 0.1, c: 0.2, v: null },
  { upTo: 6, f: 0.05, m: 0.1, c: 0.3, v: 0.5 },
  { upTo: 30, f: 0.1, m: 0.2, c: 0.5, v: 1 },
  { upTo: 120, f: 0.15, m: 0.3, c: 0.8, v: 1.5 },
  { upTo: 400, f: 0.2, m: 0.5, c: 1.2, v: 2.5 },
  { upTo: 1000, f: 0.3, m: 0.8, c: 2, v: 4 },
  { upTo: 2000, f: 0.5, m: 1.2, c: 3, v: 6 },
  { upTo: 4000, f: null, m: 2, c: 4, v: 8 },
];
/** The smallest size ISO 2768-1 gives a general tolerance for (mm). */
export const ISO2768_MIN_SIZE = 0.5;

/** ISO 2768-1 table 2, broken edges (radii and chamfer heights): f and m share one column, c and v the other. */
export const ISO2768_BROKEN_EDGE: readonly { upTo: number; fine: number; coarse: number }[] = [
  { upTo: 3, fine: 0.2, coarse: 0.4 },
  { upTo: 6, fine: 0.5, coarse: 1 },
  { upTo: Infinity, fine: 1, coarse: 2 },
];

/** ISO 2768-1 table 3, angles: by the length of the shorter leg (mm), the ± in degrees (1°30′ = 1.5°, 0°30′ = 0.5° …). */
export const ISO2768_ANGULAR: readonly { upTo: number; f: number; m: number; c: number; v: number }[] = [
  { upTo: 10, f: 1, m: 1, c: 1.5, v: 3 },
  { upTo: 50, f: 0.5, m: 0.5, c: 1, v: 2 },
  { upTo: 120, f: 20 / 60, m: 20 / 60, c: 0.5, v: 1 },
  { upTo: 400, f: 10 / 60, m: 10 / 60, c: 0.25, v: 0.5 },
  { upTo: Infinity, f: 5 / 60, m: 5 / 60, c: 10 / 60, v: 20 / 60 },
];

/** What ISO 2768-1 says of a length: the ± (mm), or why it says nothing (`small`: under 0.5 mm; `large`: past its last range or the class's). */
export function iso2768Linear(size: number, cls: Iso2768Class): { plusMinus: number } | { none: 'small' | 'large' } {
  const s = Math.abs(size);
  if (s < ISO2768_MIN_SIZE) return { none: 'small' };
  const row = ISO2768_LINEAR.find((r) => s <= r.upTo);
  const v = row?.[cls];
  if (v == null) return { none: row && row.upTo <= 3 ? 'small' : 'large' };
  return { plusMinus: v };
}

/** What ISO 2768-1 says of a radius or a chamfer's height (a broken edge). */
export function iso2768BrokenEdge(size: number, cls: Iso2768Class): { plusMinus: number } | { none: 'small' } {
  const s = Math.abs(size);
  if (s < ISO2768_MIN_SIZE) return { none: 'small' };
  const row = ISO2768_BROKEN_EDGE.find((r) => s <= r.upTo)!;
  return { plusMinus: cls === 'f' || cls === 'm' ? row.fine : row.coarse };
}

/** What ISO 2768-1 says of an angle whose shorter leg is `leg` mm long (degrees). */
export function iso2768Angular(leg: number, cls: Iso2768Class): number {
  return ISO2768_ANGULAR.find((r) => Math.abs(leg) <= r.upTo)![cls];
}

const positiveUpTo = (v: unknown, max: number): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max;

/**
 * Why a general tolerance would be refused, in the user's language, or null when it is good. Nothing is rounded or dropped: a value of the other rule, a
 * row count that is not five, a zero or a negative value is refused with its reason (AGENTS.md §2.1).
 */
export function generalToleranceProblem(g: unknown): string | null {
  if (typeof g !== 'object' || g === null || Array.isArray(g)) return t('drawing.genTol.bad');
  const o = g as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!['rule', 'places', 'angle', 'isoClass', 'roughness'].includes(k)) return t('drawing.genTol.bad');
  if (!GENERAL_TOLERANCE_RULES.includes(o.rule as GeneralToleranceRule)) return t('drawing.genTol.badRule');
  if (o.roughness !== undefined && !(typeof o.roughness === 'number' && Number.isFinite(o.roughness) && o.roughness >= 0.008 && o.roughness <= 400)) return t('drawing.genTol.badRoughness');
  if (o.rule === 'iso2768') {
    if (o.places !== undefined || o.angle !== undefined) return t('drawing.genTol.mixed');
    if (!ISO2768_CLASSES.includes(o.isoClass as Iso2768Class)) return t('drawing.genTol.badClass');
    return null;
  }
  if (o.isoClass !== undefined) return t('drawing.genTol.mixed');
  if (!Array.isArray(o.places) || o.places.length !== GENERAL_TOLERANCE_PLACES) return t('drawing.genTol.badPlaces');
  if (!o.places.every((v) => v === null || positiveUpTo(v, GENERAL_TOLERANCE_LIMITS.length))) return t('drawing.genTol.badValue', { max: String(GENERAL_TOLERANCE_LIMITS.length) });
  if (o.angle !== undefined && !positiveUpTo(o.angle, GENERAL_TOLERANCE_LIMITS.angle)) return t('drawing.genTol.badAngle', { max: String(GENERAL_TOLERANCE_LIMITS.angle) });
  if (o.places.every((v) => v === null) && o.angle === undefined) return t('drawing.genTol.empty');
  return null;
}

/** Checks a general tolerance the way a command must. */
export function checkGeneralTolerance(g: unknown): asserts g is GeneralTolerance {
  const problem = generalToleranceProblem(g);
  if (problem) throw new CommandError(problem);
}

/** A copy holding only the fields of its rule, in a fixed order (so two equal tolerances are written the same). */
export function cleanGeneralTolerance(g: GeneralTolerance): GeneralTolerance {
  if (g.rule === 'iso2768') return { rule: 'iso2768', isoClass: g.isoClass!, ...(g.roughness !== undefined ? { roughness: g.roughness } : {}) };
  return {
    rule: 'decimals',
    places: [...g.places!],
    ...(g.angle !== undefined ? { angle: g.angle } : {}),
    ...(g.roughness !== undefined ? { roughness: g.roughness } : {}),
  };
}

/** The short name a general tolerance goes by in the title block's 「通則公差」 cell: 「ISO 2768-m」, or the decimals rule's own name. */
export function generalToleranceName(g: GeneralTolerance): string {
  return g.rule === 'iso2768' ? `ISO 2768-${g.isoClass}` : t('drawing.genTol.byDecimals');
}
