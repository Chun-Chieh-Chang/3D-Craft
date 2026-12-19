/**
 * ADR 0290: the planner writes the designer's dimensions first (`PlanDimensionOptions.intent`). Each is placed between the faces it names when one view sees both
 * edge-on and as far apart as the model says; otherwise it is reported and the planner finds the place itself. The fuzz gives 200 random parts random intents
 * taken from their own faces and asserts that each is written (or was already said), that the drawing stays fully determined, and that nothing is written twice.
 */
import { describe, expect, it } from 'vitest';
import { viewVectors, type ViewFeature, type ViewName } from '@3db/model';
import { dimensionCoverage, planDrawingDimensions, type DimensionLike, type IntentDimension, type IntentOutcome, type ViewToDimension } from '@3db/drawing';

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 2 ** 32;
  };
}

type Plane = { axis: 0 | 1 | 2; at: number; area: number; name: string };

function randomPlanes(seed: number): Plane[] {
  const r = rng(seed);
  const size = [20 + Math.round(r() * 100), 20 + Math.round(r() * 100), 10 + Math.round(r() * 60)];
  const planes: Plane[] = [];
  let n = 0;
  for (const axis of [0, 1, 2] as const) {
    planes.push({ axis, at: 0, area: 1000, name: `f${n++}` }, { axis, at: size[axis]!, area: 900, name: `f${n++}` });
    const steps = Math.floor(r() * 5);
    for (let k = 0; k < steps; k++) planes.push({ axis, at: Math.round(r() * (size[axis]! - 2)) + 1, area: 5 + Math.round(r() * 300), name: `f${n++}` });
  }
  return planes;
}

function viewOf(planes: Plane[], id: string, direction: ViewName): ViewToDimension {
  const axes = viewVectors(direction);
  const right = [axes.dir[1] * axes.up[2] - axes.dir[2] * axes.up[1], axes.dir[2] * axes.up[0] - axes.dir[0] * axes.up[2], axes.dir[0] * axes.up[1] - axes.dir[1] * axes.up[0]];
  const axisOf = (v: readonly number[]) => [0, 1, 2].find((i) => Math.abs(v[i]!) > 0.5)!;
  const xAxis = axisOf(right);
  const yAxis = axisOf(axes.up);
  const sx = Math.sign(right[xAxis]!);
  const sy = Math.sign(axes.up[yAxis]!);
  const features: ViewFeature[] = [];
  for (const p of planes) {
    if (p.axis === xAxis) features.push({ type: 'plane', ref: { kind: 'face', name: p.name }, axis: 'x', coord: p.at * sx, area: p.area });
    if (p.axis === yAxis) features.push({ type: 'plane', ref: { kind: 'face', name: p.name }, axis: 'y', coord: p.at * sy, area: p.area });
  }
  return { viewId: id, axes, features };
}

const viewsOf = (planes: Plane[]) => [viewOf(planes, 'v1', 'front'), viewOf(planes, 'v2', 'top'), viewOf(planes, 'v3', 'right')];
const plan = (views: ViewToDimension[], intent: IntentDimension[], existing: DimensionLike[] = []) => {
  const outcomes: IntentOutcome[] = [];
  const planned = planDrawingDimensions(views, existing, { intent, onIntent: (i, o) => (outcomes[i] = o) });
  return { planned, outcomes, drawn: planned.map((p) => ({ ...p.draft, view: p.view }) as DimensionLike) };
};
const between = (d: DimensionLike, a: string, b: string) => {
  const x = d as unknown as { kind: string; a?: { name: string }; b?: { name: string } };
  return x.kind === 'linear' && ((x.a?.name === a && x.b?.name === b) || (x.a?.name === b && x.b?.name === a));
};

describe("the designer's dimensions come first (200 random parts)", () => {
  it('each is written between its own faces or was already said, the drawing stays complete, and nothing is written twice', () => {
    let placed = 0;
    let tied = 0;
    for (let seed = 1; seed <= 200; seed++) {
      const planes = randomPlanes(seed);
      const r = rng(seed * 7919);
      const intent: IntentDimension[] = [];
      for (let k = 0; k < 4; k++) {
        const axis = Math.floor(r() * 3) as 0 | 1 | 2;
        const on = planes.filter((p) => p.axis === axis);
        const a = on[Math.floor(r() * on.length)]!;
        const b = on[Math.floor(r() * on.length)]!;
        if (Math.abs(a.at - b.at) < 1e-9) continue;
        intent.push({ a: [a.name], b: [b.name], value: Math.abs(a.at - b.at) });
      }
      const views = viewsOf(planes);
      const { planned, outcomes, drawn } = plan(views, intent);
      intent.forEach((it, i) => {
        const o = outcomes[i]!;
        expect(o.placed || (o as { reason: string }).reason === 'tied', `seed ${seed} intent ${i}: ${JSON.stringify(o)}`).toBe(true);
        if (o.placed) {
          placed++;
          expect(drawn.some((d) => between(d, it.a[0]!, it.b[0]!)), `seed ${seed}: the intent is written between its own faces`).toBe(true);
        } else tied++;
      });
      expect(dimensionCoverage(views, drawn).complete, `seed ${seed}`).toBe(true);
      // no two dimensions between the same two places: a place tied by the designer's dimension is not tied again
      const keys = planned.filter((p) => p.draft.kind === 'linear').map((p) => {
        const d = p.draft as unknown as { a: { name: string }; b: { name: string } };
        return [d.a.name, d.b.name].sort().join('|');
      });
      expect(new Set(keys).size, `seed ${seed}: ${keys.join(', ')}`).toBe(keys.length);
      // a drawing with the designer's dimensions is not longer than one without: each ties what the planner would have tied
      expect(planned.filter((p) => p.role === 'place').length, `seed ${seed}`).toBeLessThanOrEqual(planDrawingDimensions(views).filter((p) => p.role === 'place').length);
      // planning again on top adds nothing, and the intents are then all said already
      const again = plan(views, intent, drawn);
      expect(again.planned, `seed ${seed}`).toEqual([]);
      expect(again.outcomes.every((o) => !o.placed && (o as { reason: string }).reason === 'tied'), `seed ${seed}`).toBe(true);
    }
    // the fuzz exercises both: written by the planner, and already tied by an earlier one of the same part
    expect(placed).toBeGreaterThan(300);
    expect(tied).toBeGreaterThan(5);
  });
});

describe("a designer's dimension the drawing cannot say is reported, and the place is still found", () => {
  const planes: Plane[] = [
    { axis: 0, at: 0, area: 1000, name: 'x0' }, { axis: 0, at: 10, area: 50, name: 'x10' }, { axis: 0, at: 20, area: 50, name: 'x20' }, { axis: 0, at: 40, area: 900, name: 'x40' },
    { axis: 1, at: 0, area: 1000, name: 'y0' }, { axis: 1, at: 30, area: 900, name: 'y30' },
    { axis: 2, at: 0, area: 1000, name: 'z0' }, { axis: 2, at: 12, area: 900, name: 'z12' },
  ];
  const views = viewsOf(planes);

  it('faces not the value apart: a mismatch with the measured span, and nothing written between them', () => {
    const { outcomes, drawn } = plan(views, [{ a: ['x0'], b: ['x40'], value: 41 }]);
    expect(outcomes[0]).toEqual({ placed: false, reason: 'mismatch', measured: 40 });
    expect(dimensionCoverage(views, drawn).complete).toBe(true);
  });

  it('a face no view sees: not written', () => {
    const { outcomes } = plan(views, [{ a: ['gone'], b: ['x40'], value: 40 }]);
    expect(outcomes[0]).toEqual({ placed: false, reason: 'noView' });
  });

  it('one face left, and a plane that far on each side of it: ambiguous, not guessed', () => {
    const { outcomes, drawn } = plan(views, [{ a: ['x10'], b: [], value: 10 }]);
    expect(outcomes[0]).toEqual({ placed: false, reason: 'ambiguous' });
    expect(dimensionCoverage(views, drawn).complete).toBe(true);
  });

  it('one face left, and the one plane that far: written to that plane', () => {
    const { outcomes, drawn } = plan(views, [{ a: ['x40'], b: [], value: 20 }]);
    expect(outcomes[0]).toEqual({ placed: true });
    expect(drawn.some((d) => between(d, 'x40', 'x20'))).toBe(true);
  });

  it('one face left, and no plane that far: not written', () => {
    const { outcomes } = plan(views, [{ a: ['x40'], b: [], value: 7 }]);
    expect(outcomes[0]).toEqual({ placed: false, reason: 'noView' });
  });

});
