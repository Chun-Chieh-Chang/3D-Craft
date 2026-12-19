import { inUnit, iso2768Angular, iso2768BrokenEdge, iso2768Linear, type Dimension, type ElementFacts, type GeneralTolerance, type LengthUnit } from '@3db/model';
import { formatNumber } from './dimension';

/**
 * What a dimension may vary by (ADR 0299): its own tolerance, or the sheet's unspecified tolerances for the number as it is written, or why it has none.
 *
 * - `own`: the dimension carries a tolerance of its own (limits, a fit, MAX or MIN); the table does not apply.
 * - `reference`: a reference dimension is for information and is not made to, so it has no tolerance.
 * - `general`: the table's value. `basis` names the row (「.XX」, 「ISO 2768-m 6–30」).
 * - `notApplicable`: what is written is not a size the table speaks of (a thread's name, or a text of the user's own that does not write the number).
 * - `missing`: it should have one and has none; `reason` says why. This is what the drawing's check reports.
 */
export type EffectiveTolerance =
  | { status: 'own' }
  | { status: 'reference' }
  | { status: 'general'; plusMinus: number; angle: boolean; basis: string; written: string; places?: number; dropped?: number }
  | { status: 'notApplicable'; reason: 'thread' | 'ownText' }
  | { status: 'missing'; reason: 'noGeneral' | 'noRow' | 'noAngle' | 'tooSmall' | 'tooLarge' | 'needsLeg'; written?: string; places?: number };

/** How many decimals a number has as written: 「10」 0, 「10.5」 1, 「10.50」 2. */
export const writtenPlaces = (s: string): number => s.split('.')[1]?.length ?? 0;

const RANGE_LABELS: Record<number, string> = { 3: '0.5–3', 6: '3–6', 30: '6–30', 120: '30–120', 400: '120–400', 1000: '400–1000', 2000: '1000–2000', 4000: '2000–4000' };

/** The number a dimension writes for `value` and how many decimals it was asked for: the same formatting `dimensionWords` writes with. */
function written(d: Dimension, value: number, unit: LengthUnit, trailingZeros: boolean): { text: string; asked: number } {
  if (d.kind === 'angle') {
    const asked = d.precision ?? 2;
    return { text: formatNumber(value, asked, trailingZeros), asked };
  }
  if (d.kind === 'chamfer') {
    const asked = d.precision !== undefined ? d.precision : unit === 'in' ? 3 : 2;
    return { text: formatNumber(inUnit(d.size, unit), asked, trailingZeros), asked };
  }
  const asked = d.precision ?? 3;
  return { text: formatNumber(inUnit(value, unit), asked, trailingZeros), asked };
}

/** The length of a straight edge from its two ends, or null for anything else (a face has no length to give). */
const edgeLength = (e: ElementFacts | null | undefined): number | null => {
  if (!e || e.kind !== 'edge' || e.type !== 'line' || !e.ends) return null;
  const [a, b] = e.ends;
  return Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
};

/**
 * The tolerance a dimension holds when `value` (mm, or degrees for an angle) is written on a sheet in `unit`. `trailingZeros` is the dimension's own or the
 * sheet's (as the text is written). `facts` are the elements the dimension points at, in its order: a thread is told by them, and an ISO 2768 angle needs its
 * shorter leg, which only straight edges give — between faces the leg is not known and the angle is reported, not guessed.
 */
export function effectiveTolerance(
  d: Dimension,
  value: number,
  general: GeneralTolerance | undefined,
  unit: LengthUnit = 'mm',
  trailingZeros = false,
  facts: readonly (ElementFacts | null)[] = [],
): EffectiveTolerance {
  if (d.tolerance) return { status: 'own' };
  if (d.reference) return { status: 'reference' };
  if (d.kind === 'diameter' && d.callout && (facts[0]?.thread || facts[0]?.hole?.thread)) return { status: 'notApplicable', reason: 'thread' };
  if (d.text !== undefined && !d.text.includes('<DIM>')) return { status: 'notApplicable', reason: 'ownText' };
  const angle = d.kind === 'angle';
  const w = written(d, value, unit, trailingZeros);
  const places = writtenPlaces(w.text);
  if (!general) return { status: 'missing', reason: 'noGeneral', written: w.text, places };
  if (general.rule === 'decimals') {
    if (angle) {
      return general.angle !== undefined
        ? { status: 'general', plusMinus: general.angle, angle: true, basis: '∠', written: w.text }
        : { status: 'missing', reason: 'noAngle', written: w.text };
    }
    const row = general.places?.[places];
    if (row === null || row === undefined) return { status: 'missing', reason: 'noRow', written: w.text, places };
    const basis = places === 0 ? 'X' : `.${'X'.repeat(places)}`;
    // decimals the user set and the sheet does not write (trailing zeros dropped): a looser row than they meant. Automatic decimals are no one's intent.
    return { status: 'general', plusMinus: row, angle: false, basis, written: w.text, places, ...(d.precision !== undefined && w.asked > places ? { dropped: w.asked - places } : {}) };
  }
  const cls = general.isoClass!;
  const name = `ISO 2768-${cls}`;
  if (angle) {
    const legs = facts.map(edgeLength).filter((x): x is number => x !== null);
    if (legs.length < 2) return { status: 'missing', reason: 'needsLeg', written: w.text };
    const leg = Math.min(...legs);
    return { status: 'general', plusMinus: iso2768Angular(leg, cls), angle: true, basis: `${name} ∠ ${formatNumber(leg, 1)}`, written: w.text };
  }
  const size = d.kind === 'chamfer' ? d.size : Math.abs(value);
  if (d.kind === 'radius' || d.kind === 'chamfer') {
    const r = iso2768BrokenEdge(size, cls);
    if ('none' in r) return { status: 'missing', reason: 'tooSmall', written: w.text };
    return { status: 'general', plusMinus: r.plusMinus, angle: false, basis: `${name} R/C`, written: w.text };
  }
  const r = iso2768Linear(size, cls);
  if ('none' in r) return { status: 'missing', reason: r.none === 'small' ? 'tooSmall' : 'tooLarge', written: w.text };
  const upTo = [3, 6, 30, 120, 400, 1000, 2000, 4000].find((u) => size <= u)!;
  return { status: 'general', plusMinus: r.plusMinus, angle: false, basis: `${name} ${RANGE_LABELS[upTo]}`, written: w.text };
}

/**
 * Every value of a dimension with the tolerance it holds: one for most, one per distance for an ordinate dimension (each is written, and each is a size of its
 * own). `outcome` is what the sheet drew (its `value`, an ordinate's `values`).
 */
export function effectiveTolerances(
  d: Dimension,
  outcome: { value: number; values?: number[] },
  general: GeneralTolerance | undefined,
  unit: LengthUnit = 'mm',
  trailingZeros = false,
  facts: readonly (ElementFacts | null)[] = [],
): { value: number; tolerance: EffectiveTolerance }[] {
  const values = d.kind === 'ordinate' ? outcome.values ?? [] : [outcome.value];
  return values.map((value) => ({ value, tolerance: effectiveTolerance(d, value, general, unit, trailingZeros, facts) }));
}
