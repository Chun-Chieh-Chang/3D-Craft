import { t } from '@3db/i18n';
import { type GeneralTolerance, type LengthUnit } from '@3db/model';
import { formatNumber, lengthNumber } from './dimension';
import { fittedTitleHeight, type Rect } from './sheet';
import type { SceneItem } from './scene';

/**
 * The table of the unspecified tolerances (ADR 0299), drawn in `box` beside the title block: a heading; the lengths (one row per decimals the table has, or the
 * ISO 2768 class); the general roughness and the angle tolerance. Values are written in the sheet's unit; a row the table does not have is not written, so a
 * reader sees exactly the rows a number can be read against.
 */
export function generalToleranceItems(g: GeneralTolerance, box: Rect, unit: LengthUnit = 'mm'): SceneItem[] {
  const items: SceneItem[] = [];
  const { x, y, w, h } = box;
  const line = (pts: number[]) => items.push({ kind: 'polyline', points: pts, style: 'thin' });
  const text = (at: [number, number], s: string, height: number, anchor: 'left' | 'center' = 'left') => items.push({ kind: 'text', at, text: s, height, anchor });
  items.push({ kind: 'polyline', points: [x, y, x + w, y, x + w, y + h, x, y + h], style: 'frame', closed: true });
  const head = 6;
  const top = y + h - head;
  line([x, top, x + w, top]);
  const heading = t('drawing.genTol.heading');
  text([x + w / 2, top + 1.8], heading, fittedTitleHeight(heading, 2.5, w, true), 'center');
  // the lengths on the left, the roughness and the angle on the right
  const split = x + w * 0.56;
  line([split, y, split, top]);
  const mid = y + (top - y) / 2;
  line([split, mid, x + w, mid]);
  const label = (s: string, x0: number, x1: number, upper: number) => text([(x0 + x1) / 2, upper - 3], s, fittedTitleHeight(s, 2, x1 - x0, true), 'center');
  label(t('drawing.genTol.length'), x, split, top);
  label(t('drawing.genTol.roughness'), split, x + w, top);
  label(t('drawing.genTol.angular'), split, x + w, mid);

  const leftW = split - x;
  const bodyTop = top - 4.5;
  if (g.rule === 'iso2768') {
    const name = `ISO 2768-${g.isoClass}`;
    text([x + leftW / 2, bodyTop - 9], name, fittedTitleHeight(name, 3.5, leftW, true), 'center');
    const note = t('drawing.genTol.isoLinear');
    text([x + leftW / 2, bodyTop - 15], note, fittedTitleHeight(note, 1.8, leftW, true), 'center');
  } else {
    const rows = (g.places ?? []).map((v, i) => ({ v, i })).filter((r): r is { v: number; i: number } => r.v !== null);
    const step = Math.min(5, (bodyTop - y - 1) / Math.max(1, rows.length));
    const height = Math.min(2.5, step * 0.62);
    rows.forEach(({ v, i }, n) => {
      const base = bodyTop - step * (n + 1) + (step - height) / 2;
      text([x + 3, base], i === 0 ? 'X' : `.${'X'.repeat(i)}`, height);
      text([x + 17, base], `= ±${lengthNumber(v, 4, unit)}`, height);
    });
  }
  // the general roughness: the symbol of a machined surface (ISO 1302), the value over its bar
  const rightW = x + w - split;
  if (g.roughness !== undefined) {
    const cx = split + 5;
    const base = mid + 2;
    const legH = 4.2;
    const half = legH * Math.tan(Math.PI / 6);
    line([cx - half, base + legH, cx, base, cx + half * 2, base + legH * 2]);
    line([cx - half, base + legH, cx + half, base + legH]);
    const ra = `Ra ${formatNumber(g.roughness, 3)}`;
    text([cx + half * 2 + 0.8, base + legH * 2 - 3.2], ra, fittedTitleHeight(ra, 2.5, rightW - (cx + half * 2 + 0.8 - split), true));
  } else text([split + rightW / 2, mid + 4], '—', 2.5, 'center');
  const angle = g.rule === 'iso2768' ? `ISO 2768-${g.isoClass}` : g.angle !== undefined ? `±${formatNumber(g.angle, 4)}°` : '—';
  text([split + rightW / 2, y + 4], angle, fittedTitleHeight(angle, 2.5, rightW, true), 'center');
  return items;
}
