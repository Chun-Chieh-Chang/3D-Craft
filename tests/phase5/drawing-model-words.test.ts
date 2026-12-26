/**
 * ADR 0309: the words of a feature no view element carries (a modelled thread, a tap or a chamfer on a curved face, a long taper) follow the part. The drawing
 * keeps which feature they are of; what is written is worked out from the part each time.
 */
import { describe, expect, it } from 'vitest';
import { noteSpots } from '@3db/drawing';
import { setLocale } from '@3db/i18n';
import {
  applyDrawingCommand, calloutText, createEmptyDrawing, DRAWING_SCHEMA_VERSION, hostsCallout, page, parseDrawing, saysWords, serializeDrawing, unsaidCallouts, withModelWords,
  type CalloutFacts, type Dimension, type DrawingDoc, type FeatureCallout, type NoteAnnotation,
} from '@3db/model';

const callout = (facts: CalloutFacts, key = `${facts.kind}:f1`, hosts = ['e1:side:s1.c1']): FeatureCallout => ({ key, feature: 'f1', facts, hosts });
const taper = (length: number, small = 4) => callout({ kind: 'taper', small, big: 5, length });
const edge = (size: string | null) => callout({ kind: 'chamfer', size });

const dim: Dimension = { id: 'dim1', view: 'view1', kind: 'diameter', ref: { kind: 'face', name: 'e1:side:s1.c1' }, angle: 45 };
const note: NoteAnnotation = { id: 'ann1', view: 'view1', kind: 'note', at: [0, 0], text: 'as it was', modelText: 'taper:f1' };
const base = () => applyDrawingCommand(createEmptyDrawing(), { type: 'insertViews', views: [{ id: 'view1', name: 'Front', source: 'part.3dbx', direction: 'front' }] });
const withDim = (patch: Partial<Dimension> = {}) => applyDrawingCommand(base(), { type: 'insertDimensions', dimensions: [{ ...dim, ...patch } as Dimension] });
const linkedDim = (extra: Partial<Dimension> = {}) => withDim({ modelWords: [{ key: 'taper:f1', text: 'as it was' }], ...extra });
const suffix = (doc: DrawingDoc) => page(doc).dimensions[0]!.suffix;
const english = (doc: DrawingDoc) => applyDrawingCommand(doc, { type: 'setSheet', sheet: { language: 'en' } });

describe('linked words follow the part', () => {
  it('writes what the part says now after a dimension and in a note, without changing the document', () => {
    let doc = english(linkedDim({ suffix: ' REF' }));
    doc = applyDrawingCommand(doc, { type: 'insertAnnotations', annotations: [note] });
    const stored = JSON.stringify(doc);
    const seven = withModelWords(doc, () => [taper(7)]);
    expect(suffix(seven)).toBe(' REF TAPER Ø4–Ø5 LENGTH 7');
    expect(page(seven).annotations[0]).toMatchObject({ text: 'TAPER Ø4–Ø5 LENGTH 7' });
    const nine = withModelWords(doc, () => [taper(9.25)]);
    expect(suffix(nine)).toBe(' REF TAPER Ø4–Ø5 LENGTH 9.25');
    expect(page(nine).dimensions[0]).not.toHaveProperty('modelWords');
    expect(JSON.stringify(doc)).toBe(stored);
  });

  it('writes in the language of the sheet, not of the program', () => {
    setLocale('zh-TW');
    expect(suffix(withModelWords(english(linkedDim()), () => [taper(7)]))).toContain('TAPER');
    expect(suffix(withModelWords(linkedDim(), () => [taper(7)]))).toContain('錐面');
  });

  it('keeps what was said last while the part cannot be read, and drops the words of a feature that is gone', () => {
    let doc = applyDrawingCommand(linkedDim(), { type: 'insertAnnotations', annotations: [note] });
    const unread = withModelWords(doc, () => null);
    expect(suffix(unread)).toBe(' as it was');
    expect(page(unread).annotations).toHaveLength(1);
    const gone = withModelWords(doc, () => [edge('C1')]);
    expect(suffix(gone)).toBeUndefined();
    expect(page(gone).annotations).toHaveLength(0);
    expect(page(doc).annotations).toHaveLength(1);
  });

  it('leaves the text a user wrote in place of the dimension alone, and offers no words to it', () => {
    const doc = linkedDim({ text: 'SEE NOTE 1' });
    expect(page(withModelWords(doc, () => [taper(7)])).dimensions[0]).toMatchObject({ text: 'SEE NOTE 1' });
    expect(suffix(withModelWords(doc, () => [taper(7)]))).toBeUndefined();
    expect(hostsCallout(page(doc).dimensions[0]!, taper(7))).toBe(false);
  });

  it('lets the link go when the note is typed over, or the dimension is pointed at something else', () => {
    let doc = applyDrawingCommand(linkedDim(), { type: 'insertAnnotations', annotations: [note] });
    doc = applyDrawingCommand(doc, { type: 'setAnnotation', annotationId: 'ann1', patch: { text: 'mine' } });
    expect(page(doc).annotations[0]).toEqual({ id: 'ann1', view: 'view1', kind: 'note', at: [0, 0], text: 'mine' });
    const moved = applyDrawingCommand(linkedDim(), { type: 'insertAnnotations', annotations: [note] });
    expect(page(applyDrawingCommand(moved, { type: 'setAnnotation', annotationId: 'ann1', patch: { at: [3, 4] } })).annotations[0]).toHaveProperty('modelText', 'taper:f1');
    expect(page(applyDrawingCommand(doc, { type: 'setDimension', dimensionId: 'dim1', patch: { angle: 30 } })).dimensions[0]).toHaveProperty('modelWords');
    expect(page(applyDrawingCommand(doc, { type: 'setDimension', dimensionId: 'dim1', patch: { ref: { kind: 'face', name: 'other' } } })).dimensions[0]).not.toHaveProperty('modelWords');
    expect(page(applyDrawingCommand(doc, { type: 'setDimension', dimensionId: 'dim1', patch: { modelWords: [] } })).dimensions[0]).not.toHaveProperty('modelWords');
  });
});

describe('what counts as said', () => {
  it('reads the words whole: a longer number does not say a shorter one', () => {
    expect(saysWords(' EDGE C0.35', 'EDGE C0.3')).toBe(false);
    expect(saysWords(' EDGE C0.3', 'EDGE C0.3')).toBe(true);
    expect(saysWords('LENGTH 120', 'LENGTH 12')).toBe(false);
    expect(saysWords('LENGTH 12.5', 'LENGTH 12')).toBe(false);
    expect(saysWords('LENGTH 12.', 'LENGTH 12')).toBe(true);
    expect(saysWords('M6×0.75', 'M6')).toBe(false);
    expect(saysWords('LENGTH 120, LENGTH 12', 'LENGTH 12')).toBe(true);
  });

  it('counts plain words of an older drawing while they are still right, and reports them once the part has changed', () => {
    const doc = english(withDim({ suffix: ' TAPER Ø4–Ø5 LENGTH 7' }));
    expect(unsaidCallouts(doc, [taper(7)])).toEqual([]);
    expect(unsaidCallouts(doc, [taper(7.5)])).toHaveLength(1);
  });

  it('gives no words to a pitch circle: it is of no one face', () => {
    expect(hostsCallout(dim, taper(7))).toBe(true);
    expect(hostsCallout({ ...dim, pitch: true } as Dimension, taper(7))).toBe(false);
    const side = { id: 'd', view: 'view1', kind: 'linear', a: dim.kind === 'diameter' ? dim.ref : null, b: dim.kind === 'diameter' ? dim.ref : null, orientation: 'vertical', offset: 8, aSide: 1, bSide: -1 } as unknown as Dimension;
    expect(hostsCallout(side, taper(7))).toBe(true);
  });
});

describe('stored and refused', () => {
  it('round trips, and an older drawing keeps its plain words', () => {
    const doc = applyDrawingCommand(linkedDim(), { type: 'insertAnnotations', annotations: [note] });
    const back = parseDrawing(serializeDrawing(doc));
    expect(back.schemaVersion).toBe(DRAWING_SCHEMA_VERSION);
    expect(DRAWING_SCHEMA_VERSION).toBeGreaterThanOrEqual(52);
    expect(page(back)).toEqual(page(doc));
    const old = { ...withDim({ suffix: ' TAPER' }), schemaVersion: 51 };
    expect(page(parseDrawing(JSON.stringify(old))).dimensions[0]).toEqual({ ...dim, suffix: ' TAPER' });
  });

  it('refuses links that cannot be read, from a command and from a file', () => {
    const w = { key: 'a', text: 'x' };
    for (const bad of ['x', {}, [{}], [null], [{ key: '', text: 'x' }], [{ key: 'a', text: ' ' }], [{ key: 1, text: 'x' }], [w, w], Array.from({ length: 17 }, (_, i) => ({ key: `k${i}`, text: 'x' }))]) {
      expect(() => applyDrawingCommand(withDim(), { type: 'setDimension', dimensionId: 'dim1', patch: { modelWords: bad as never } }), JSON.stringify(bad)).toThrow();
      const raw = JSON.parse(serializeDrawing(linkedDim()));
      raw.pages[0].dimensions[0].modelWords = bad;
      expect(() => parseDrawing(JSON.stringify(raw)), JSON.stringify(bad)).toThrow();
    }
    const angle: Dimension = { id: 'dim2', view: 'view1', kind: 'angle', a: { kind: 'face', name: 'a' }, b: { kind: 'face', name: 'b' }, arc: 10, modelWords: [w] };
    expect(() => applyDrawingCommand(withDim(), { type: 'insertDimensions', dimensions: [angle] })).toThrow();
    expect(() => applyDrawingCommand(withDim(), { type: 'insertAnnotations', annotations: [{ ...note, modelText: ' ' }] })).toThrow();
    const raw = JSON.parse(serializeDrawing(applyDrawingCommand(base(), { type: 'insertAnnotations', annotations: [note] })));
    raw.pages[0].annotations[0].modelText = 3;
    expect(() => parseDrawing(JSON.stringify(raw))).toThrow();
  });
});

describe('200 random parts and drawings', () => {
  let seed = 309;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
  const size = () => Number((rnd() * 60 + 0.05).toFixed(1 + Math.floor(rnd() * 3)));
  const facts = (): CalloutFacts =>
    [
      (): CalloutFacts => ({ kind: 'thread', side: ([null, 'external', 'internal'] as const)[Math.floor(rnd() * 3)]!, size: rnd() < 0.5 ? 'M6' : '', starts: 1 + Math.floor(rnd() * 4), pitch: size(), hand: rnd() < 0.5 ? 'left' : 'right', length: size() }),
      (): CalloutFacts => ({ kind: 'tappedHole', size: rnd() < 0.5 ? null : 'M4', depth: rnd() < 0.3 ? null : size() }),
      (): CalloutFacts => ({ kind: rnd() < 0.5 ? 'chamfer' : 'fillet', size: rnd() < 0.2 ? null : `C${size()}` }),
      (): CalloutFacts => ({ kind: 'taper', small: size(), big: size(), length: size() }),
    ][Math.floor(rnd() * 4)]!();

  it('draws exactly the words of the features the part has, after any change of it', () => {
    let changed = 0;
    let gone = 0;
    for (let i = 0; i < 200; i++) {
      const before = Array.from({ length: 1 + Math.floor(rnd() * 5) }, (_, k) => callout(facts(), `k${k}`));
      const doc = english(withDim({ modelWords: before.map((c) => ({ key: c.key, text: calloutText(c) })) }));
      const after = before.filter(() => rnd() < 0.8).map((c) => (rnd() < 0.6 ? c : { ...c, facts: facts() }));
      gone += before.length - after.length;
      changed += after.filter((c) => !before.includes(c)).length;
      const drawn = withModelWords(doc, () => after);
      setLocale('en');
      const expected = after.map((c) => calloutText(c)).join(' ');
      setLocale('zh-TW');
      expect(suffix(drawn), `#${i}`).toBe(after.length ? ` ${expected}` : undefined);
      expect(unsaidCallouts(drawn, after), `#${i}`).toEqual([]);
    }
    expect(changed).toBeGreaterThan(50);
    expect(gone).toBeGreaterThan(50);
  });
});

describe('where a leader points', () => {
  it('ends on the outline of a cylinder or a cone whichever way its axis lies (a standing taper had it past its end)', () => {
    for (let i = 0; i < 120; i++) {
      const a = (i * Math.PI) / 60;
      const [len, radius, cone] = [7 + (i % 5), 1 + (i % 3), i % 2 === 0];
      const from: [number, number] = [i / 7, -i / 11];
      const to: [number, number] = [from[0] + len * Math.cos(a), from[1] + len * Math.sin(a)];
      const spots = noteSpots({ type: 'axis', ref: { kind: 'face', name: 'f' }, from, to, radius, ...(cone ? { cone: true } : {}) }, null);
      expect(spots.length).toBeGreaterThan(0);
      for (const { on, out } of spots) {
        const [x, y] = [on[0] - from[0], on[1] - from[1]];
        const along = x * Math.cos(a) + y * Math.sin(a);
        const side = -x * Math.sin(a) + y * Math.cos(a);
        expect(Math.abs(side), `#${i}`).toBeCloseTo(radius, 9);
        if (cone) expect(along, `#${i}`).toBeCloseTo(len / 2, 9);
        else expect(along > 0 && along < len, `#${i}`).toBe(true);
        expect((-out[0] * Math.sin(a) + out[1] * Math.cos(a)) * side, `#${i} goes out`).toBeGreaterThan(-1e-9);
      }
    }
  });
});
