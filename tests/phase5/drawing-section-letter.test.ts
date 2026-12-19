/**
 * ADR 0287: the letter of a section line sits beyond the line's end, not beside the arrow at the end's level. Measured 2026-12-12 on the user's 零件2: the part's
 * edge and the extension lines of its four height dimensions end at the level of the cutting line's lower end, and ran through the A beside its arrow
 * (clutter: 5 crossings). Outside the end nothing of the view runs, so the letter is clear there.
 */
import { describe, expect, it } from 'vitest';
import type { SectionDrawingView } from '@3db/model';
import { sectionItems, textWidthMm, type PlacedView } from '@3db/drawing';

const parent: PlacedView = { id: 'p', at: [100, 100], scale: 1, w: 60, h: 80, centre: [0, 0] };
const section = (line: [number, number][]): Pick<SectionDrawingView, 'line' | 'label' | 'flip'> => ({ line, label: 'A' }) as never;

type Item = ReturnType<typeof sectionItems>[number];
const letters = (items: Item[]) => items.filter((i): i is Extract<Item, { kind: 'text' }> => i.kind === 'text');
const lineEnds = (items: Item[]) => {
  const l = items.find((i): i is Extract<Item, { kind: 'polyline' }> => i.kind === 'polyline' && i.style === 'center')!;
  return [[l.points[0]!, l.points[1]!], [l.points[l.points.length - 2]!, l.points[l.points.length - 1]!]] as const;
};

describe('the letter of a section line', () => {
  it('a vertical line: each letter is above its upper end or below its lower end, never at the end level', () => {
    const items = sectionItems(section([[0, -30], [0, 30]]), parent);
    const [a, b] = lineEnds(items);
    const [la, lb] = letters(items);
    expect(letters(items)).toHaveLength(2);
    const low = a![1]! < b![1]! ? a! : b!;
    const high = a![1]! < b![1]! ? b! : a!;
    const lowLetter = Math.abs(la!.at[1] - low[1]) < Math.abs(lb!.at[1] - low[1]) ? la! : lb!;
    const highLetter = lowLetter === la ? lb! : la!;
    expect(lowLetter.at[1] + 5).toBeLessThanOrEqual(low[1]);
    expect(highLetter.at[1]).toBeGreaterThanOrEqual(high[1]);
  });

  it('a horizontal line: each letter is beyond its end along the line', () => {
    const items = sectionItems(section([[-20, 0], [20, 0]]), parent);
    const [a, b] = lineEnds(items);
    const [la, lb] = letters(items);
    const left = a![0]! < b![0]! ? a! : b!;
    const right = a![0]! < b![0]! ? b! : a!;
    const leftLetter = Math.abs(la!.at[0] - left[0]) < Math.abs(lb!.at[0] - left[0]) ? la! : lb!;
    const rightLetter = leftLetter === la ? lb! : la!;
    expect(leftLetter.at[0] + textWidthMm('A', 5)).toBeLessThanOrEqual(left[0]);
    expect(rightLetter.at[0]).toBeGreaterThanOrEqual(right[0]);
  });
});
