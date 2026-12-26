/** Which solved frame of a motion study is shown when (ADR 0301 §3.8, ADR 0313): the playback and the film go by the same rule. */

/** The frame whose driver value is nearest to `target`. */
export function nearestFrame(values: readonly number[], target: number): number {
  let best = 0;
  for (let i = 1; i < values.length; i++) if (Math.abs(values[i]! - target) < Math.abs(values[best]! - target)) best = i;
  return best;
}

export const FILM_SIZES = [{ width: 1280, height: 720 }, { width: 1920, height: 1080 }] as const;
export const FILM_RATES = [30, 60] as const;
export const FILM_SECONDS = { least: 1, most: 60 } as const;

/** The seconds typed for one way through the study; null when they are not a number in the range (it is said, never changed). */
export function filmSeconds(text: string): number | null {
  const v = Number(text); // nothing typed reads as 0, which is out of the range too
  return Number.isFinite(v) && v >= FILM_SECONDS.least && v <= FILM_SECONDS.most ? v : null;
}

/**
 * The solved frame each picture of the film shows. The driver's value goes in even steps, the first picture on the start and the last on the end of what was
 * solved; there and back it returns the same way to the start, the end shown once.
 */
export function filmFrames(values: readonly number[], seconds: number, fps: number, pingPong: boolean): number[] {
  if (values.length < 2) throw new RangeError('A film needs at least two frames');
  const n = Math.max(2, Math.round(seconds * fps));
  const v0 = values[0]!, v1 = values.at(-1)!;
  const there = Array.from({ length: n }, (_, i) => nearestFrame(values, v0 + (v1 - v0) * (i / (n - 1))));
  return pingPong ? [...there, ...there.slice(0, -1).reverse()] : there;
}
