import type { SketchConstraint, SketchEntity, SketchFeature } from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { beforeAll, describe, expect, it } from 'vitest';
import { endShape } from '../../../tests/support/curvature';

let solver: PlaneGcsSolver;
beforeAll(async () => { solver = await PlaneGcsSolver.create(); });

const P = (id: string, x: number, y: number): SketchEntity => ({ id, type: 'point', x, y });
const rng = (n: number) => { let s = n * 7919; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; };

/** An arc of a free radius from one curve to another, tangent to both: each curve ends where the arc does and has its other poles held. */
function arcBetween(n: number): SketchFeature {
  const r = rng(n), y = () => (r() - 0.5) * 8;
  const entities: SketchEntity[] = [P('q0', -12, y()), P('q1', -8, y()), P('o', -4, 0), P('c', y() / 4, 5), P('e', 4, y() / 4), P('p1', 8, y()), P('p2', 12, y()),
    { id: 'a', type: 'spline', points: ['q0', 'q1', 'o'], bezier: true }, { id: 'k', type: 'arc', center: 'c', start: 'o', end: 'e' }, { id: 'b', type: 'spline', points: ['e', 'p1', 'p2'], bezier: true }];
  const constraints: SketchConstraint[] = [...['q0', 'q1', 'p1', 'p2'].map((p): SketchConstraint => ({ id: `f${p}`, type: 'fix', point: p })),
    { id: 'g', type: 'endpointTangent', a: 'a', b: 'k', aEnd: 'end', bEnd: 'start', opposed: false }, { id: 'h', type: 'endpointTangent', a: 'k', b: 'b', aEnd: 'end', bEnd: 'start', opposed: false }];
  return { id: 'sk', type: 'sketch', name: 's', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities, constraints };
}

describe('an arc is not shrunk to a point by a tangency (ADR 0211 §7)', () => {
  it('between two curves, 1500 times: a radius, and tangent at both ends', () => {
    let failed = 0;
    for (let n = 1; n <= 1500; n++) {
      const got = solver.solve(arcBetween(n));
      if (got.status === 'failed') { failed++; continue; }
      expect(got.status).toBe('under');
      const [a, k, b] = ['a', 'k', 'b'].map((id) => got.geometry.get(id)!);
      expect(k!.type === 'arc' && Math.abs(k!.r), `#${n}`).toBeGreaterThan(0.01);
      for (const [x, y] of [[endShape(a!, 'end'), endShape(k!, 'start')], [endShape(k!, 'end'), endShape(b!, 'start')]] as const) {
        expect(Math.hypot(x.p[0] - y.p[0], x.p[1] - y.p[1])).toBeLessThan(1e-6);
        expect(Math.abs(x.dir[0] * y.dir[1] - x.dir[1] * y.dir[0])).toBeLessThan(1e-6);
      }
    }
    expect(failed).toBe(0);
  });

  it('56 went to a point before; the freedoms are those of the sketch, not of the radius it was held at', () => {
    const got = solver.solve(arcBetween(56)), like = solver.solve(arcBetween(2));
    expect([got.status, got.dof]).toEqual(['under', like.dof]);
    const k = got.geometry.get('k')!;
    expect(k.type === 'arc' && k.r).toBeGreaterThan(0.01);
  });

  it('refuses, naming it and keeping it as it was, when only a point would do', () => {
    const f = arcBetween(2), held: SketchFeature = { ...f, entities: [P('c', 0, 0), P('s', 5, 0), P('e', 0, 5), { id: 'k', type: 'arc', center: 'c', start: 's', end: 'e' }],
      constraints: [{ id: 'f', type: 'fix', point: 'c' }, { id: 'j', type: 'coincident', a: 's', b: 'c' }] };
    const got = solver.solve(held), k = got.geometry.get('k')!;
    expect(got.status).toBe('failed');
    expect(got.collapsed).toEqual(['k']);
    expect(got.message).toContain('k');
    expect(k.type === 'arc' && k.r).toBeCloseTo(5, 9);
  });
});
