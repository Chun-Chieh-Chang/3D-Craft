/**
 * What no view feature carries has to be said in words, and a drawing that does not say it is not complete (ADR 0282). Measured 2026-12-11 on two parts of the
 * user's: a two-start internal thread, a tapped hole into a bore, a 0.3 chamfer where that hole meets the outside and a 6 % taper were all missing from their
 * drawings while the self-check answered complete.
 *
 * Three parts here: an M6 thread on a shaft; a tapped Ø6 hole into the side of a Ø20 bar, its mouth chamfered (a free-form face); a long taper.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applyDrawingCommand, page, type Command } from '@3db/model';
import { CadSession } from '../src/session';
import { callTool } from '../src/server';
import { drawingOf } from '../src/drawingTools';

let s: CadSession;
const root = mkdtempSync(join(tmpdir(), 'drawing-callouts-'));
beforeAll(async () => {
  s = await CadSession.create({ root, locale: 'en' });
});
afterAll(() => {
  s?.dispose();
  rmSync(root, { recursive: true, force: true });
});

const text = (r: Awaited<ReturnType<typeof callTool>>) => JSON.parse((r.content.find((c) => c.type === 'text') as { text: string }).text);
const ok = (r: Awaited<ReturnType<typeof callTool>>) => {
  expect(r.isError, JSON.stringify(r.content[0]).slice(0, 2000)).toBeFalsy();
  return r;
};

const front = { kind: 'datum', name: 'plane:front' } as const;
const disc = (id: string, r: number) => ({
  id, type: 'sketch', name: id, suppressed: false, plane: front,
  entities: [{ id: 'o', type: 'point', x: 0, y: 0 }, { id: 'c1', type: 'circle', center: 'o', radius: r }],
  constraints: [{ id: 'f', type: 'fix', point: 'o' }],
});
const bar = (r: number, length: string) => [
  disc('s1', r),
  { id: 'e1', type: 'extrude', name: 'Bar', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: length } },
];

async function drawn(name: string, features: unknown[]) {
  await s.newPart();
  const built = await s.apply(features.map((feature, index) => ({ type: 'insertFeature', index, feature })) as Command[]);
  expect(built.committed, JSON.stringify(built.error ?? built.broken)).toBe(true);
  await s.save(`${name}.3dbx`);
  const made = text(ok(await callTool(s, 'drawing_create', { picture: false })));
  const doc = drawingOf(s).doc!;
  return { coverage: made.drawing.checks.coverage, words: await written(), doc };
}

/** Every word on the sheet as it is drawn: the texts of the dimensions and the notes, from drawing_inspect. */
async function written(): Promise<string> {
  const i = text(ok(await callTool(s, 'drawing_inspect', {})));
  return [...i.dimensions.map((d: { text: string }) => d.text), ...i.annotations.filter((a: { notDrawn?: string }) => !a.notDrawn).map((a: { text?: string }) => a.text ?? '')].join(' | ');
}

/** Takes every word away and returns what the self-check then says. */
function unsaid() {
  const d = drawingOf(s);
  let doc = d.doc!;
  for (const dim of page(doc).dimensions) if (dim.modelWords) doc = applyDrawingCommand(doc, { type: 'setDimension', dimensionId: dim.id, patch: { modelWords: null } });
  const notes = (page(doc).annotations ?? []).filter((a) => a.kind === 'note').map((a) => a.id);
  if (notes.length) doc = applyDrawingCommand(doc, { type: 'deleteAnnotations', annotationIds: notes });
  (d as unknown as { doc: typeof doc }).doc = doc;
}

describe('words the dimension graph cannot carry', () => {
  it('names a modelled thread, reports it missing when deleted, and drawing_complete writes it again', async () => {
    const r = await drawn('thread', [
      ...bar(3, '20'),
      { id: 't1', type: 'thread', name: 'Thread', suppressed: false, profileMode: 'standard', standardDesignation: 'M6', standardTarget: 'external', axis: { kind: 'face', name: 'e1:side:s1.c1' }, op: 'cut', hand: 'right', length: '12' },
    ]);
    expect(r.words).toContain('EXTERNAL THREAD M6 P1 RH LENGTH 12');
    expect(r.coverage.callouts).toMatchObject({ total: 1, determined: 1 });

    unsaid();
    const after = text(ok(await callTool(s, 'drawing_inspect', {}))).report.checks.coverage;
    expect(after.complete).toBe(false);
    expect(after.callouts.missing).toEqual(['EXTERNAL THREAD M6 P1 RH LENGTH 12']);

    ok(await callTool(s, 'drawing_complete', { picture: false }));
    const again = text(ok(await callTool(s, 'drawing_inspect', {}))).report.checks.coverage;
    expect(again.callouts).toMatchObject({ determined: 1, missing: [] });
  }, 120_000);

  it('says a tapped hole without a size is unspecified, and gives the chamfer on the curved face', async () => {
    const r = await drawn('tapped', [
      ...bar(10, '40'),
      { id: 'pl', type: 'refPlane', name: 'Tangent', suppressed: false, def: { mode: 'offset', plane: { kind: 'datum', name: 'plane:top' }, distance: '10' } },
      { id: 's2', type: 'sketch', name: 'Spot', suppressed: false, plane: { kind: 'datum', name: 'pl' }, entities: [{ id: 'p', type: 'point', x: 0, y: -20 }], constraints: [{ id: 'f2', type: 'fix', point: 'p' }] },
      { id: 'h1', type: 'hole', name: 'Tap', suppressed: false, sketch: 's2', kind: 'tapped', diameter: '6', end: { type: 'blind', depth: '12' } },
      { id: 'ch', type: 'chamfer', name: 'Mouth', suppressed: false, edges: [{ kind: 'edge', name: '{e1:side:s1.c1|h1:side:s2.p.wall}' }], faces: [], mode: 'angleDistance', distance: '0.3', second: '45' },
    ]);
    expect(r.words).toContain('TAPPED (SIZE NOT SPECIFIED) DEEP 12');
    expect(r.words).toContain('EDGE C0.3');
    expect(r.coverage.callouts).toMatchObject({ total: 2, determined: 2 });
  }, 120_000);

  it('gives a long taper its two diameters and its length', async () => {
    const pts: [string, number, number][] = [['a', 0, 0], ['b', 2.2, 0], ['c', 2, 7], ['d', 0, 7]];
    const r = await drawn('taper', [
      {
        id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: front,
        entities: [...pts.map(([id, x, y]) => ({ id, type: 'point', x, y })), ...pts.map(([id], i) => ({ id: `l${i}`, type: 'line', p1: id, p2: pts[(i + 1) % 4]![0] }))],
        constraints: pts.map(([id]) => ({ id: `f${id}`, type: 'fix', point: id })),
      },
      { id: 'r1', type: 'revolve', name: 'Pin', suppressed: false, sketch: 's1', op: 'new', axis: 'l3', dir1: { type: 'blind', angle: '360' } },
    ]);
    expect(r.words).toContain('TAPER Ø4–Ø4.4 LENGTH 7');
    expect(r.coverage.callouts).toMatchObject({ total: 1, determined: 1 });
  }, 120_000);

  it('follows the part: a longer thread is written without a new callout, and none is left when the thread is suppressed', async () => {
    const thread = { id: 't1', type: 'thread', name: 'Thread', suppressed: false, profileMode: 'standard', standardDesignation: 'M6', standardTarget: 'external', axis: { kind: 'face', name: 'e1:side:s1.c1' }, op: 'cut', hand: 'right', length: '12' };
    const r = await drawn('linked', [...bar(3, '20'), thread]);
    const counts = () => { const p = page(drawingOf(s).doc!); return [p.dimensions.length, p.annotations.length]; };
    const before = counts();
    expect(r.words).toContain('LENGTH 12');
    const changed = await s.apply([{ type: 'setThread', featureId: 't1', params: { length: '9' } }]);
    expect(changed.committed, JSON.stringify(changed.error ?? changed.broken)).toBe(true);
    const now = await written();
    expect(now).toContain('EXTERNAL THREAD M6 P1 RH LENGTH 9');
    expect(now).not.toContain('LENGTH 12');
    expect(counts()).toEqual(before);
    expect(text(ok(await callTool(s, 'drawing_inspect', {}))).report.checks.coverage.callouts).toMatchObject({ total: 1, determined: 1 });
    const off = await s.apply([{ type: 'setSuppressed', featureIds: ['t1'], value: true }]);
    expect(off.committed, JSON.stringify(off.error ?? off.broken)).toBe(true);
    expect(await written()).not.toContain('THREAD');
  }, 120_000);

  it('asks nothing in words of a plain bar', async () => {
    const r = await drawn('plain', bar(5, '20'));
    expect(r.coverage.callouts).toBeUndefined();
    expect(r.coverage.complete).toBe(true);
  }, 120_000);
});
