/**
 * `items` in a random order that `next` (0 to 1) alone decides. Not `sort(() => next() - 0.5)`: how often and with what a sort asks its comparator is
 * the engine's affair, so one seed gave one part under Node 26 and another under Node 22 (ADR 1009). The steps are the ones Node 26 takes on a short
 * list (each item put in by halving), which keeps the parts the seeds have had in CI.
 */
export function shuffled<T>(items: readonly T[], next: () => number): T[] {
  const out: T[] = [];
  for (const item of items) {
    let low = 0;
    let high = out.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (next() < 0.5) high = middle;
      else low = middle + 1;
    }
    out.splice(low, 0, item);
  }
  return out;
}
