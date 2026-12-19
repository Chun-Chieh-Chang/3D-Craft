/**
 * The floating parameter card (ADR 0203, ADR 0300): a window that shrinks pulls the card inside it, and growing again brings it back where the person
 * had it. Before, the pulled-in position replaced the chosen one, so a card squeezed to the left edge stayed over the tree in the wide window.
 */
import { describe, expect, it } from 'vitest';
import { fitCard, placeCard, wishOf, type Room } from '../../apps/web/src/components/floatingPlacement';

/** 1280 × 720 with the 290 px tree on the left and the command bar ending at 206 px, as the app lays them out. */
const wide: Room = { width: 1280, height: 720, cardWidth: 300, cardHeight: 345, minTop: 214, canvasLeft: 290 };
const narrow: Room = { ...wide, width: 600, canvasLeft: 0 }; // under 768 px the tree lies over the view
const inside = (p: { left: number; top: number }, r: Room) =>
  p.left >= 8 - 1e-9 && p.left + r.cardWidth <= r.width - 8 + 1e-9 && p.top >= r.minTop && p.top + r.cardHeight <= r.height - 8 + 1e-9;

describe('the floating card in a window that changes size', () => {
  it('where the stylesheet puts it (18 px from the right) is taken as a choice on the right', () => {
    const shown = fitCard(962, 214, wide);
    expect(shown).toEqual({ left: 962, top: 214 });
    expect(wishOf(shown, wide)).toEqual({ side: 'right', x: 18, top: 214 });
  });

  it('a window that shrinks pulls it inside, and growing again brings it back', () => {
    const wish = wishOf({ left: 962, top: 214 }, wide);
    const small = placeCard(wish, narrow);
    expect(inside(small, narrow)).toBe(true);
    expect(small.left).toBe(600 - 300 - 18); // still 18 px from the right: there is room for that
    expect(placeCard(wish, wide)).toEqual({ left: 962, top: 214 });
  });

  it('in a window barely wider than the card it keeps 18 px from the right while that fits, and is held 8 px from the right when it does not', () => {
    const tiny: Room = { ...narrow, width: 278, cardWidth: 254 };
    const p = placeCard({ side: 'right', x: 18, top: 214 }, tiny);
    expect(p.left).toBe(278 - 254 - 18);
    expect(placeCard({ side: 'right', x: 40, top: 214 }, tiny).left).toBe(0); // 40 px does not fit: held at the left of the graphics area
    expect(placeCard({ side: 'left', x: 200, top: 214 }, tiny).left).toBe(278 - 254 - 8); // pushed off the right: held 8 px from it
    expect(placeCard({ side: 'right', x: 18, top: 214 }, { ...tiny, width: 1280, cardWidth: 300, canvasLeft: 290 }).left).toBe(962);
  });

  it('a card dragged near the left keeps its distance from the left, and stays off the tree while there is room', () => {
    const dragged = fitCard(320, 300, wide);
    const wish = wishOf(dragged, wide);
    expect(wish).toEqual({ side: 'left', x: 320, top: 300 });
    expect(placeCard(wish, { ...wide, width: 1600 }).left).toBe(320); // a wider window does not carry it away from the left
    expect(fitCard(100, 300, wide).left).toBe(290); // dragged over the tree: held at the edge of the graphics area
  });

  it('a window that gets shorter pulls it up, and taller lets it down again', () => {
    const wish = wishOf({ left: 962, top: 360 }, wide);
    const short = placeCard(wish, { ...wide, height: 600 });
    expect(short.top).toBe(600 - 345 - 8);
    expect(placeCard(wish, wide).top).toBe(360);
  });

  it('refuses a size that is not a number', () => {
    expect(() => fitCard(NaN, 214, wide)).toThrow(/finite/);
    expect(() => placeCard({ side: 'right', x: 18, top: 214 }, { ...wide, width: Infinity })).toThrow(/finite/);
  });
});
