/**
 * ADR 0298: a slanted face is placed by its corners, not by its angle alone. Pure rules of the coverage graph on hand-made views (the golden parts are pinned in
 * apps/mcp/test/drawing-slant-position.test.ts): a 30° slant from the top face (y = 20) down to the right face (x = 40), its corners (30, 20) and (40, 20 − 10·tan 30°).
 */
import { describe, expect, it } from 'vitest';
import { viewVectors } from '@3db/model';
import { dimensionCoverage, planDrawingDimensions, type DimensionLike, type ViewToDimension } from '@3db/drawing';

const face = (name: string) => ({ kind: 'face' as const, name });
const vertex = (name: string) => ({ kind: 'vertex' as const, name });
const plane = (name: string, axis: 'x' | 'y', coord: number) => ({ type: 'plane' as const, ref: face(name), axis, coord, area: 400 });
const t30 = Math.tan(Math.PI / 6);
const yB = 20 - 10 * t30;
const dir: [number, number] = [Math.cos(-Math.PI / 6), Math.sin(-Math.PI / 6)];
const slant = { type: 'slant' as const, ref: face('slant'), at: [35, (20 + yB) / 2] as [number, number], dir, area: 100, edge: { kind: 'edge' as const, name: 'slant-edge' },
  ends: [{ at: [30, 20] as [number, number], on: 'y' as const, vertex: vertex('A') }, { at: [40, yB] as [number, number], on: 'x' as const, vertex: vertex('B') }] };
const box = [plane('left', 'x', 0), plane('right', 'x', 40), plane('bottom', 'y', 0), plane('top', 'y', 20)];
const views = (s: object = slant): ViewToDimension[] => [{ viewId: 'v', axes: viewVectors('front'), features: [...box, s] } as unknown as ViewToDimension];
const lin = (a: { kind: string; name: string }, b: { kind: string; name: string }, orientation: 'horizontal' | 'vertical') => ({ kind: 'linear', view: 'v', a, b, orientation, offset: 10 }) as unknown as DimensionLike;
const sides = [lin(face('left'), face('right'), 'horizontal'), lin(face('bottom'), face('top'), 'vertical')];
const angle = { kind: 'angle', view: 'v', a: face('slant'), b: face('top'), arc: 6 } as unknown as DimensionLike;

describe('a slant is placed by its corners (ADR 0298)', () => {
  it('the angle alone leaves it missing, and its two corners with it', () => {
    const c = dimensionCoverage(views(), [...sides, angle]);
    expect(c.slants.missing).toEqual(['slant']);
    expect(c.complete).toBe(false);
    expect(c.ways.find((w) => w.way === 'X')!.missing.map((m) => m.at)).toEqual([30]);
  });

  it('the angle and one corner place the other: no dimension is needed for both', () => {
    const c = dimensionCoverage(views(), [...sides, angle, lin(face('left'), vertex('A'), 'horizontal')]);
    expect(c.complete, JSON.stringify(c)).toBe(true);
    const d = dimensionCoverage(views(), [...sides, angle, lin(face('bottom'), vertex('B'), 'vertical')]);
    expect(d.complete, JSON.stringify(d)).toBe(true);
  });

  it('a corner without the angle does not place the other', () => {
    const c = dimensionCoverage(views(), [...sides, lin(face('left'), vertex('A'), 'horizontal')]);
    expect(c.complete).toBe(false);
  });

  it('the planner writes the angle and one corner, not two', () => {
    const planned = planDrawingDimensions(views(), sides);
    const drafts = planned.map((p) => p.draft as unknown as { kind: string; a?: { kind: string }; b?: { kind: string } });
    expect(drafts.filter((d) => d.kind === 'angle')).toHaveLength(1);
    expect(drafts.filter((d) => d.kind === 'linear' && (d.a?.kind === 'vertex' || d.b?.kind === 'vertex')), JSON.stringify(drafts)).toHaveLength(1);
    expect(dimensionCoverage(views(), [...sides, ...planned.map((p) => ({ view: p.view, ...p.draft }) as DimensionLike)]).complete).toBe(true);
  });

  it('a 45° slant with equal legs is a chamfer, whose size places both corners', () => {
    const c45 = { ...slant, dir: [Math.SQRT1_2, -Math.SQRT1_2] as [number, number], ends: [{ ...slant.ends[0], at: [30, 20] as [number, number] }, { ...slant.ends[1], at: [40, 10] as [number, number] }] };
    const planned = planDrawingDimensions(views(c45), sides);
    const drafts = planned.map((p) => p.draft as unknown as { kind: string; size?: number; ref?: { name: string } });
    expect(drafts.filter((d) => d.kind === 'chamfer').map((d) => [d.size, d.ref!.name])).toEqual([[10, 'slant-edge']]);
    expect(drafts.filter((d) => d.kind === 'angle' || d.kind === 'linear').length, JSON.stringify(drafts)).toBe(0);
    const chamfer = { view: 'v', ...planned.find((p) => p.draft.kind === 'chamfer')!.draft } as DimensionLike;
    expect(dimensionCoverage(views(c45), [...sides, chamfer]).complete).toBe(true);
    expect(dimensionCoverage(views(c45), sides).slants.missing).toEqual(['slant']);
  });
});
