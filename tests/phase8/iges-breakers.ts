/** Ways to break an IGES file, for the fuzz test here and the comparison of the two engines (tests/native-parity/iges.probe.ts). */

/** A seeded generator (mulberry32), so that a failure can be run again. */
export function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The ways a file is broken, each by name. */
export function breakers(rnd: () => number): [string, (s: string) => string][] {
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(rnd() * xs.length)]!;
  return [
    ['cut short', (s) => s.slice(0, Math.floor(rnd() * s.length))],
    [
      'bytes changed',
      (s) => {
        const chars = s.split('');
        for (let n = 1 + Math.floor(rnd() * 20); n > 0; n--) chars[Math.floor(rnd() * chars.length)] = String.fromCharCode(32 + Math.floor(rnd() * 95));
        return chars.join('');
      },
    ],
    [
      'lines dropped',
      (s) => {
        const lines = s.split('\n');
        lines.splice(Math.floor(rnd() * lines.length), 1 + Math.floor(rnd() * 5));
        return lines.join('\n');
      },
    ],
    ['numbers broken', (s) => s.replace(/\d+\.\d+(D|E)?-?\d*/g, (m) => (rnd() < 0.05 ? pick(['NaN', '1D999', '-1D999', '0', '', '9'.repeat(40)]) : m))],
    [
      'a line repeated',
      (s) => {
        const lines = s.split('\n');
        lines.splice(Math.floor(rnd() * lines.length), 0, lines[Math.floor(rnd() * lines.length)]!);
        return lines.join('\n');
      },
    ],
  ];
}
