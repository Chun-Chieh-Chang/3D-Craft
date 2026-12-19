import { evalAngle, evalLength, evalNumber, Parameters, type KnurlFeature, type PartDoc } from '@3db/model';

/** Diamond knurls past 10 grooves/hand are already refused by `feature.knurlDiamondTooFine` (ADR 0271 §7). */
export const KNURL_DIAMOND_MAX_FOR_HINT = 10;
/**
 * The advisory only speaks about knurls the model can actually build. A knurl the kernel refuses outright is not
 * "slow", it is impossible, and telling the user "creation is not blocked" there would contradict the error the
 * rebuild shows. The limits below mirror the kernel's (`packages/kernel/src/kernel.ts`): grooves 3..200 as a whole
 * number, a helix angle up to 45°, a V angle of 10°..170°, a depth above 0.
 *
 * What the kernel checks against the body (the depth below the blank radius, a knurl buried in material) is left to
 * the model: those are refused with a message of their own.
 */
export const KNURL_MIN_GROOVES_FOR_HINT = 3;
export const KNURL_MAX_GROOVES_FOR_HINT = 200;
export const KNURL_MAX_ANGLE_FOR_HINT = (45 * Math.PI) / 180;
export const KNURL_MIN_INCLUDED_FOR_HINT = (10 * Math.PI) / 180;
export const KNURL_MAX_INCLUDED_FOR_HINT = (170 * Math.PI) / 180;
/** Diamond crossing budget above which rebuild latency / heap growth warrant a non-blocking heads-up (ADR 0271 §8). */
export const KNURL_DIAMOND_WARN_CROSSINGS = 60;
/** Per-groove wrap threshold above which a diamond knurl becomes slow regardless of small crossing count. */
export const KNURL_DIAMOND_WARN_WRAPS = 0.75;
/** Helical groove-turn threshold above which a single-hand helical knurl becomes noticeably slower. */
export const KNURL_HELICAL_WARN_TURNS = 20;
/** Per-groove wrap threshold for long/shallow helical knurls. */
export const KNURL_HELICAL_WARN_WRAPS = 2;

export type KnurlSlowHint =
  | { kind: 'diamond'; wraps: number; crossings: number }
  | { kind: 'helical'; wraps: number; grooveTurns: number };

/**
 * Evaluates whether a knurl configuration is likely to trigger slow OCCT Boolean rebuilds or high WASM heap
 * usage (ADR 0271 §7–§8) and returns a non-blocking advisory payload for the UI, or `null` when fast/invalid.
 */
export function knurlSlowHint(
  f: Pick<KnurlFeature, 'pattern' | 'diameter' | 'length' | 'count' | 'angle' | 'included' | 'depth'>,
  doc?: PartDoc,
): KnurlSlowHint | null {
  if (f.pattern === 'straight') return null;
  try {
    const env = doc ? new Parameters(doc) : undefined;
    const diameter = evalLength(f.diameter, env);
    const length = evalLength(f.length, env);
    const count = evalNumber(f.count, env);
    const depth = evalLength(f.depth, env);
    // the model's own defaults for an empty field (`RegenEngine.knurl`): 30° helix angle, 90° V angle
    const angleRad = evalAngle(f.angle ? f.angle : '30', env);
    const includedRad = evalAngle(f.included ? f.included : '90', env);
    if (
      !(
        Number.isFinite(diameter) &&
        Number.isFinite(length) &&
        Number.isFinite(count) &&
        Number.isFinite(depth) &&
        Number.isFinite(angleRad) &&
        Number.isFinite(includedRad) &&
        diameter > 0 &&
        length > 0 &&
        depth > 0 &&
        Number.isInteger(count) &&
        count >= KNURL_MIN_GROOVES_FOR_HINT &&
        count <= KNURL_MAX_GROOVES_FOR_HINT &&
        angleRad > 0 &&
        angleRad <= KNURL_MAX_ANGLE_FOR_HINT &&
        includedRad >= KNURL_MIN_INCLUDED_FOR_HINT &&
        includedRad <= KNURL_MAX_INCLUDED_FOR_HINT
      )
    ) {
      return null;
    }
    const lead = Math.PI * diameter * Math.tan(angleRad);
    if (!(lead > 1e-9)) return null;
    const wraps = length / lead;
    if (f.pattern === 'diamond') {
      if (count > KNURL_DIAMOND_MAX_FOR_HINT) return null;
      const crossings = 2 * count * count * wraps;
      if (crossings >= KNURL_DIAMOND_WARN_CROSSINGS || wraps >= KNURL_DIAMOND_WARN_WRAPS) {
        return { kind: 'diamond', wraps, crossings: Math.round(crossings) };
      }
      return null;
    }
    const grooveTurns = count * wraps;
    if (grooveTurns >= KNURL_HELICAL_WARN_TURNS || wraps >= KNURL_HELICAL_WARN_WRAPS) {
      return { kind: 'helical', wraps, grooveTurns };
    }
    return null;
  } catch {
    return null;
  }
}
