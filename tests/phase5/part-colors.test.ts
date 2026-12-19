import { describe, expect, it } from 'vitest';
import { loadOptions, parseOptions } from '../../apps/web/src/options';
import { PART_PALETTE, partColor, partColors } from '../../apps/web/src/state/partColors';

const leaf = (id: string, file: string, mirrored?: boolean) => ({ id, key: `${file}${mirrored ? '~m' : ''}`, file, ...(mirrored ? { mirrored } : {}) });

describe('color by part', () => {
  it('gives one color per part file, another to its mirror', () => {
    const c = partColors([leaf('a', 'pin.3dbx'), leaf('b', 'plate.3dbx'), leaf('c', 'pin.3dbx'), leaf('sub/d', 'plate.3dbx'), leaf('e', 'pin.3dbx', true)]);
    expect(c.get('c')).toBe(c.get('a'));
    expect(c.get('sub/d')).toBe(c.get('b'));
    expect(new Set([c.get('a'), c.get('b'), c.get('e')]).size).toBe(3);
  });

  it('keeps the colors of the parts already there when one is added', () => {
    const before = [leaf('a', 'pin.3dbx'), leaf('b', 'plate.3dbx')];
    const after = partColors([...before, leaf('c', 'cap.3dbx')]);
    for (const [id, color] of partColors(before)) expect(after.get(id)).toBe(color);
  });

  it('tells 60 parts apart, in colors that are not the marks of a state', () => {
    const colors = Array.from({ length: 60 }, (_, n) => partColor(n));
    expect(new Set(colors).size).toBe(60);
    expect(colors.slice(0, PART_PALETTE.length)).toEqual([...PART_PALETTE]);
    const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    // selected, hovered, collided (COLORS of the renderer)
    for (const color of colors) {
      expect(color).toMatch(/^#[0-9a-f]{6}$/);
      for (const mark of ['#8fb8e8', '#f2c48d', '#e5484d']) expect(Math.hypot(...rgb(color).map((v, i) => v - rgb(mark)[i]!))).toBeGreaterThan(35);
    }
  });

  it('is off until asked for, and remembered', () => {
    expect(parseOptions({}).colorByPart).toBe(false);
    expect(parseOptions({ colorByPart: 'yes' }).colorByPart).toBe(false);
    expect(loadOptions({ getItem: () => '{"colorByPart":true}' }).colorByPart).toBe(true);
  });
});
