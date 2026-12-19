/**
 * Where the floating parameter card goes (ADR 0203, ADR 0300). What the person chose is kept apart from what the window allows: the choice is a
 * distance from the nearer side of the window and from the top; only the position shown is pulled inside a window too small for it. So a window that
 * shrinks and grows again brings the card back where it was, instead of leaving it wherever the small window pushed it.
 */
export type Wish = { side: 'left' | 'right'; x: number; top: number };
export type Room = {
  /** the window */
  width: number;
  height: number;
  /** the card */
  cardWidth: number;
  cardHeight: number;
  /** the lowest top the card may have (under the command bar) */
  minTop: number;
  /** the left edge of the graphics area: the card stays off the left panel while the window has room for that */
  canvasLeft: number;
};
const MARGIN = 8;

/** The position shown for a wanted one: inside the window, off the left panel when there is room. */
export function fitCard(left: number, top: number, r: Room): { left: number; top: number } {
  for (const v of [left, top, r.width, r.height, r.cardWidth, r.cardHeight, r.minTop, r.canvasLeft])
    if (!Number.isFinite(v)) throw new Error(`fitCard: ${v} is not a finite number`);
  const maxLeft = r.width - r.cardWidth - MARGIN;
  const minLeft = Math.min(r.canvasLeft, Math.max(MARGIN, maxLeft));
  return { left: Math.max(minLeft, Math.min(maxLeft, left)), top: Math.max(r.minTop, Math.min(r.height - r.cardHeight - MARGIN, top)) };
}

/** The choice a position on screen stands for: measured from the side of the window the card's middle is nearer to. */
export function wishOf(p: { left: number; top: number }, r: Pick<Room, 'width' | 'cardWidth'>): Wish {
  const right = p.left + r.cardWidth / 2 > r.width / 2;
  return { side: right ? 'right' : 'left', x: right ? r.width - p.left - r.cardWidth : p.left, top: p.top };
}

/** The position shown for a choice, in a window of this size. */
export function placeCard(w: Wish, r: Room): { left: number; top: number } {
  return fitCard(w.side === 'left' ? w.x : r.width - r.cardWidth - w.x, w.top, r);
}
