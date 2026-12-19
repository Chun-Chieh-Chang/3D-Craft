/**
 * A turned part's diameter is written once (ADR 0285). Measured 2026-12-12 on the user's 零件3: Ø20 on the end view and a linear "20" on each side view, the
 * overall-size step taking the silhouette of a side-on cylinder (its axis, no radius counted) for one that "sticks out" and measuring it again. The step is for
 * contours no round element accounts for (a spline), which a last case here keeps.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { page, type Command } from '@3db/model';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { drawingOf } from '../src/drawingTools';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-width-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const ok = (r: Awaited<ReturnType<typeof callTool>>) => {
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 2000)).toBeFalsy();
  return r;
};
const front = { kind: 'datum', name: 'plane:front' } as const;

/** The texts of every dimension of the drawing made of `features`, with the measured value of each. */
async function texts(name: string, features: unknown[]) {
  await s.newPart();
  const built = await s.apply(features.map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save(`${name}.3dbx`);
  ok(await callTool(s, 'drawing_create', { picture: false }));
  const d = drawingOf(s);
  const doc = d.doc!;
  const out: { text: string; kind: string; value: number }[] = [];
  for (let i = 0; i < doc.pages.length; i++) {
    const b = d.build(doc, i);
    for (const dim of page(doc, i).dimensions) {
      const o = b.outcomes.get(dim.id) as { text?: string; value?: number } | undefined;
      out.push({ text: o?.text ?? '', kind: dim.kind, value: o?.value ?? NaN });
    }
  }
  return out;
}

const profile = (pts: [number, number][]) => ({
  id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: front,
  entities: [...pts.map(([x, y], i) => ({ id: `p${i}`, type: 'point', x, y })), ...pts.map((_, i) => ({ id: `l${i}`, type: 'line', p1: `p${i}`, p2: `p${(i + 1) % pts.length}` }))],
  constraints: pts.map((_, i) => ({ id: `f${i}`, type: 'fix', point: `p${i}` })),
});
const turned = (pts: [number, number][]) => [
  profile(pts),
  { id: 'r1', type: 'revolve', name: 'Shaft', suppressed: false, sketch: 's1', op: 'new', axis: `l${pts.length - 1}`, dir1: { type: 'blind', angle: '360' } },
];
const widths = (dims: { value: number; kind: string }[], v: number) => dims.filter((d) => Math.abs(d.value - v) < 1e-6);

describe('a diameter is written once', () => {
  it('a plain shaft: Ø20 and no linear 20', async () => {
    const dims = await texts('plain', turned([[0, 0], [10, 0], [10, 40], [0, 40]]));
    expect(widths(dims, 20).map((d) => d.kind)).toEqual(['diameter']);
  }, 120_000);

  it('a stepped shaft: each of Ø20 and Ø10 once', async () => {
    const dims = await texts('stepped', turned([[0, 0], [10, 0], [10, 22], [5, 22], [5, 35], [0, 35]]));
    expect(widths(dims, 20).map((d) => d.kind)).toEqual(['diameter']);
    expect(widths(dims, 10).map((d) => d.kind)).toEqual(['diameter']);
  }, 120_000);

  it('the overall size is still written where no round element accounts for the contour: a plate with a spline top', async () => {
    const dims = await texts('spline', [
      {
        id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: front,
        entities: [
          { id: 'a', type: 'point', x: 0, y: 0 }, { id: 'b', type: 'point', x: 40, y: 0 }, { id: 'c', type: 'point', x: 40, y: 20 }, { id: 'm', type: 'point', x: 20, y: 32 }, { id: 'd', type: 'point', x: 0, y: 20 },
          { id: 'l0', type: 'line', p1: 'a', p2: 'b' }, { id: 'l1', type: 'line', p1: 'b', p2: 'c' }, { id: 'sp', type: 'spline', points: ['c', 'm', 'd'] }, { id: 'l3', type: 'line', p1: 'd', p2: 'a' },
        ],
        constraints: ['a', 'b', 'c', 'm', 'd'].map((p) => ({ id: `f${p}`, type: 'fix', point: p })),
      },
      { id: 'e1', type: 'extrude', name: 'Plate', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '10' } },
    ]);
    // the highest point of the spline is above the plate's sides (20): its height is written
    expect(dims.some((d) => d.kind === 'linear' && d.value > 31 && d.value < 34), JSON.stringify(dims)).toBe(true);
  }, 120_000);
});
