import type { SketchConstraint, SketchEntity, SketchFeature } from '@3db/model';
import { applyCommand, createEmptyPart, parsePart, SCHEMA_VERSION, serializePart } from '@3db/model';
import { PlaneGcsSolver, type SolvedSketch } from '@3db/sketch';
import { endpointTangentOffer } from '@3db/sketch/interact';
import { beforeAll, describe, expect, it } from 'vitest';
import { endShape } from '../../../tests/support/curvature';

let solver: PlaneGcsSolver;
beforeAll(async () => { solver = await PlaneGcsSolver.create(); });

type Tangent = Extract<SketchConstraint, { type: 'endpointTangent' }>;
const P = (id: string, x: number, y: number): SketchEntity => ({ id, type: 'point', x, y });
const rng = (n: number) => { let s = n * 7919; return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; }; };
const sketch = (entities: SketchEntity[], constraints: SketchConstraint[]): SketchFeature => ({ id: 'sk', type: 'sketch', name: 's', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities, constraints });

const KINDS = ['curve-arc-curve', 'arc-curve-arc', 'line-curve-line', 'curve-curve-curve'] as const;
/** A curve between two others with its middle free, the outer two held away from it; joined as the menu joins them. */
function chain(kind: (typeof KINDS)[number], n: number): SketchFeature {
  const r = rng(n), y = () => (r() - 0.5) * 8, e: SketchEntity[] = [], hold: string[] = [];
  const [outer, middle] = [kind.split('-')[0]!, kind.split('-')[1]!];
  const side = (id: string, s: -1 | 1) => {
    if (outer === 'curve') { e.push(P(`${id}0`, 12 * s, y()), P(`${id}1`, 8 * s, y()), P(`${id}2`, 4 * s, y() / 4), { id, type: 'spline', points: [`${id}0`, `${id}1`, `${id}2`], bezier: true }); hold.push(`${id}0`, `${id}1`); }
    else if (outer === 'line') { e.push(P(`${id}0`, 12 * s, y()), P(`${id}2`, 4 * s, y() / 4), { id, type: 'line', p1: `${id}0`, p2: `${id}2` }); hold.push(`${id}0`, `${id}2`); }
    else { const h = 3 + r() * 5; e.push(P(`${id}c`, 4 * s, h), P(`${id}0`, (4 + h) * s, h), P(`${id}2`, 4 * s, 0), { id, type: 'arc', center: `${id}c`, start: s < 0 ? `${id}0` : `${id}2`, end: s < 0 ? `${id}2` : `${id}0` }); hold.push(`${id}c`, `${id}0`); }
  };
  side('a', -1); side('b', 1);
  if (middle === 'arc') e.push(P('c', y() / 4, r() < 0.5 ? 5 : -5), P('s', -4, 0), P('t', 4, 0), { id: 'm', type: 'arc', center: 'c', start: 's', end: 't' });
  else e.push(P('s', -4, 0), P('u', -1.5, y()), P('v', 1.5, y()), P('t', 4, 0), { id: 'm', type: 'spline', points: ['s', 'u', 'v', 't'], bezier: true });
  const fix = hold.map((p): SketchConstraint => ({ id: `f${p}`, type: 'fix', point: p }));
  const free = solver.solve(sketch(e, fix)).geometry;
  return sketch(e, [...fix, { id: 'g', ...endpointTangentOffer(free, 'a', 'm')! }, { id: 'h', ...endpointTangentOffer(free, 'm', 'b')! }]);
}
const joins = (f: SketchFeature) => f.constraints.filter((c): c is Tangent => c.type === 'endpointTangent');
/** How each join runs, from points of the curves alone: 1 on, -1 back; and how far it is from tangent and from touching. */
const looks = (f: SketchFeature, got: SolvedSketch) => joins(f).map((c) => {
  const [a, b] = [endShape(got.geometry.get(c.a)!, c.aEnd), endShape(got.geometry.get(c.b)!, c.bEnd)];
  return { smooth: c.smooth === true, on: a.dir[0] * b.dir[0] + a.dir[1] * b.dir[1] < 0, off: Math.max(Math.abs(a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0]), Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1])) };
});
const bare = (f: SketchFeature): SketchFeature => ({ ...f, constraints: f.constraints.map((c) => { if (c.type !== 'endpointTangent') return c; const { smooth: _, ...rest } = c; return rest; }) });

describe('a tangency of curves that ran on into each other does not become a cusp (ADR 0318)', () => {
  it.each(KINDS)('%s, 500 times', (kind) => {
    const n = { asked: 0, back: 0, before: 0, failed: 0, failedBefore: 0 };
    for (let i = 1; i <= 500; i++) {
      const f = chain(kind, i), got = solver.solve(f), was = solver.solve(bare(f));
      if (was.status === 'failed') n.failedBefore++; else if (looks(f, was).some((l) => l.smooth && !l.on)) n.before++;
      if (got.status === 'failed') { n.failed++; continue; }
      expect(got.dof, `#${i}`).toBe(was.dof);
      for (const l of looks(f, got)) { expect(l.off, `#${i}`).toBeLessThan(1e-6); if (l.smooth) { n.asked++; if (!l.on) n.back++; } }
    }
    expect(n.asked).toBeGreaterThan(400);
    expect(n.failed).toBe(n.failedBefore);
    expect(n.back).toBe(0);
    // the case this is for: without the mark some do turn back
    if (kind === 'curve-arc-curve') expect(n.before).toBeGreaterThan(10);
  });

  it.each(KINDS)('%s, from a start that is turned back: the direction is what the relation says, not where the points were', (kind) => {
    let turned = 0, solved = 0;
    for (let i = 1; i <= 200; i++) {
      const f = chain(kind, i), at = new Map(f.entities.map((e) => [e.id, e]));
      if (joins(f).some((c) => !c.smooth)) continue;
      const over = (id: string, from: string): SketchEntity => { const [p, q] = [at.get(id), at.get(from)]; if (p?.type !== 'point' || q?.type !== 'point') throw new Error(id); return P(id, 2 * q.x - p.x, 2 * q.y - p.y); };
      // the free middle's own handles, or its center, to the other side of its ends
      const g: SketchFeature = { ...f, entities: f.entities.map((e) => (e.id === 'u' ? over('u', 's') : e.id === 'v' ? over('v', 't') : e.id === 'c' && e.type === 'point' ? P('c', e.x, -e.y) : e)) };
      const got = solver.solve(g), was = solver.solve(bare(g));
      if (was.status !== 'failed' && looks(g, was).some((l) => !l.on)) turned++;
      expect(got.status, `#${i}`).toBe('under');
      solved++;
      for (const l of looks(g, got)) expect([l.on, l.off < 1e-6], `#${i}`).toEqual([true, true]);
    }
    expect(solved).toBeGreaterThan(40);
    expect(turned).toBeGreaterThan(10);
  });

  it('a relation without the mark, as every one of an older file, still solves the way it did', () => {
    let back = 0;
    for (let i = 1; i <= 100; i++) { const f = chain('curve-arc-curve', i); if (looks(f, solver.solve(bare(f))).some((l) => l.smooth && !l.on)) back++; }
    expect(back).toBeGreaterThan(0);
  });

  it('is not marked when they turned back already, and keeps the tangency when only turning back will do', () => {
    const e: SketchEntity[] = [P('a', 0, 0), P('b', 10, 0), P('s', 10, 0), P('u', 5, 1), P('v', 5, 6), P('t', 0, 9), { id: 'l', type: 'line', p1: 'a', p2: 'b' }, { id: 'm', type: 'spline', points: ['s', 'u', 'v', 't'], bezier: true }];
    const offer = endpointTangentOffer(solver.solve(sketch(e, [])).geometry, 'l', 'm')!;
    expect('smooth' in offer).toBe(false);
    const f = sketch(e, [{ id: 'g', ...offer, smooth: true } as SketchConstraint, ...['a', 'b', 'v', 't'].map((p): SketchConstraint => ({ id: `f${p}`, type: 'fix', point: p })), { id: 'd', type: 'distanceX', a: 'u', b: 'b', value: '5' }]);
    const got = solver.solve(f);
    expect(got.status).toBe('fully');
    expect(looks(f, got).map((l) => [l.on, l.off < 1e-6])).toEqual([[false, true]]);
  });

  it('is kept in the document, and takes no other value', () => {
    expect(SCHEMA_VERSION).toBeGreaterThanOrEqual(102);
    const f = chain('line-curve-line', 1), doc = { ...createEmptyPart(), features: [{ ...f, constraints: [] }] };
    const add = (constraints: SketchConstraint[]) => (applyCommand(doc, { type: 'addSketchItems', featureId: 'sk', entities: [], constraints }).features[0] as SketchFeature).constraints;
    expect(joins({ ...f, constraints: add(f.constraints) })).toEqual(joins(f));
    expect(joins(f).some((c) => c.smooth)).toBe(true);
    // through a file, and a file of the version before, whose relations have no mark and get none
    const read = (text: string) => joins(parsePart(text).features[0] as SketchFeature), text = serializePart({ ...doc, features: [f] });
    expect(read(text)).toEqual(joins(f));
    const old = { ...JSON.parse(text), schemaVersion: 101, features: [bare(f)] };
    expect(read(JSON.stringify(old))).toEqual(joins(bare(f)));
    expect(() => add(f.constraints.map((c) => (c.type === 'endpointTangent' ? { ...c, smooth: false } : c)) as unknown as SketchConstraint[])).toThrow();
  });
});
