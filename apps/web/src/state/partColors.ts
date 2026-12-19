import type { Leaf } from '@3db/model';

/**
 * 「依零件配色」: a color for each part of the assembly, to tell the parts apart on the screen. Display only: nothing of it is saved in a file.
 * None of them is near what marks a component as selected (light blue), hovered (light orange) or run into (red).
 */
export const PART_PALETTE = ['#4e79a7', '#59a14f', '#edc948', '#b07aa1', '#76b7b2', '#9c755f', '#ff9da7', '#8cd17d', '#6b5b95', '#b6992d', '#2f7f7a', '#c2559d'] as const;

/** The renderer's marks of a component: selected, hovered, run into. */
const MARKS = ['#8fb8e8', '#f2c48d', '#e5484d'];

const rgb = (hex: string): number[] => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const nearMark = (hex: string): boolean => MARKS.some((mark) => Math.hypot(...rgb(hex).map((v, i) => v - rgb(mark)[i]!)) < 50);

/** The k-th color past the palette: hues a golden angle apart, kept between yellow-green and magenta (no reds or oranges). */
function generated(k: number): string {
  const hue = 60 + ((k * 137.508) % 260);
  const light = [0.45, 0.62, 0.74][Math.floor(k / 7) % 3]!;
  const a = 0.5 * Math.min(light, 1 - light);
  const channel = (offset: number): string => {
    const t = (offset + hue / 30) % 12;
    return Math.round(255 * (light - a * Math.max(-1, Math.min(t - 3, 9 - t, 1)))).toString(16).padStart(2, '0');
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** The color of the n-th part: the palette first, then generated ones, passing over any that looks like a mark. */
export function partColor(n: number): string {
  if (n < PART_PALETTE.length) return PART_PALETTE[n]!;
  let left = n - PART_PALETTE.length;
  for (let k = 0; ; k++) {
    const color = generated(k);
    if (!nearMark(color) && left-- === 0) return color;
  }
}

/**
 * Leaf id → color. Leaves of one part file share a color; a mirrored copy is the other-handed part and gets its own, as in the BOM.
 * Parts are numbered as they first come, so hiding a component changes no color and a part inserted later takes the next one.
 */
export function partColors(leaves: readonly Pick<Leaf, 'id' | 'key' | 'file' | 'mirrored'>[]): Map<string, string> {
  const numbers = new Map<string, number>();
  return new Map(
    leaves.map((leaf) => {
      const part = JSON.stringify([leaf.file ?? leaf.key, !!leaf.mirrored]);
      let n = numbers.get(part);
      if (n === undefined) numbers.set(part, (n = numbers.size));
      return [leaf.id, partColor(n)];
    }),
  );
}
