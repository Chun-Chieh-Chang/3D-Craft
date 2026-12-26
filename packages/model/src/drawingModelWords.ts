import { getLocale, t, withLocale } from '@3db/i18n';
import { page, type Dimension, type DrawingDoc, type DrawingPage } from './drawing';
import type { Id } from './ids';

/**
 * What a drawing says in words of a feature no view element carries (ADR 0282, ADR 0309): a modelled thread, a tap or a chamfer on a curved face, a long taper.
 * The drawing keeps which feature its words are about, not what they say: they are written from the part as it is each time the drawing is drawn, in the
 * language of its sheet.
 */

/** The facts the words are written from. Lengths in mm. */
export type CalloutFacts =
  | { kind: 'thread'; side: 'external' | 'internal' | null; size: string; starts: number; pitch: number; hand: 'left' | 'right'; length: number }
  | { kind: 'tappedHole'; size: string | null; depth: number | null }
  /** `size` as drawings write it (「C0.3」, 「0.5×30°」, 「R2」); null where the feature has none to give. */
  | { kind: 'chamfer' | 'fillet'; size: string | null }
  | { kind: 'taper'; small: number; big: number; length: number };

export interface FeatureCallout {
  /** Names it for as long as the part has it: its kind and the feature that made it; for a taper the face, as one feature can make several. */
  key: string;
  feature: Id;
  facts: CalloutFacts;
  /** Faces (persistent names) whose diameter or radius dimension can carry the words; none: they are written as a note. */
  hosts: string[];
}

/** Words a dimension carries after its own: the callout they are of, and what they said when they were put there, for when the part cannot be read. */
export interface ModelWords {
  key: string;
  text: string;
}

export const MODEL_WORDS_MAX = 16;
const num = (x: number): string => String(Number(x.toFixed(3)));

/** What is written, in the language set now. */
export function calloutText({ facts: f }: Pick<FeatureCallout, 'facts'>): string {
  switch (f.kind) {
    case 'thread': {
      const side = t(f.side === null ? 'drawing.calloutThread' : f.side === 'external' ? 'drawing.calloutThreadExternal' : 'drawing.calloutThreadInternal');
      const lead = f.starts > 1 ? t('drawing.calloutThreadStarts', { starts: num(f.starts), lead: num(f.pitch * f.starts), pitch: num(f.pitch) }) : t('drawing.calloutThreadPitch', { pitch: num(f.pitch) });
      const hand = t(f.hand === 'left' ? 'drawing.calloutThreadLeft' : 'drawing.calloutThreadRight');
      return `${side} ${f.size} ${lead} ${hand} ${t('drawing.calloutThreadLength', { length: num(f.length) })}`.replace(/ {2,}/g, ' ');
    }
    case 'tappedHole':
      return `${f.size ?? t('drawing.calloutTapUnspecified')} ${f.depth === null ? '' : t('drawing.holeDeep', { depth: num(f.depth) })}`.trim();
    case 'chamfer':
    case 'fillet':
      return t('drawing.calloutEdge', { size: f.size ?? t('drawing.calloutSizeUnknown') });
    case 'taper':
      return t('drawing.calloutTaper', { small: num(f.small), big: num(f.big), length: num(f.length) });
  }
}

/** Whether `said` has `words` whole: 「C0.3」 is not said by 「C0.35」, nor 「LENGTH 12」 by 「LENGTH 120」. */
export function saysWords(said: string, words: string): boolean {
  for (let at = said.indexOf(words); at >= 0; at = said.indexOf(words, at + 1)) {
    if (!/^(?:[\d×xX]|\.\d)/.test(said.slice(at + words.length))) return true;
  }
  return false;
}

/**
 * Whether a dimension can carry the words of a callout: a diameter or a radius of one of its faces, or a diameter seen from the side. Not a pitch circle's (it is of no
 * face), nor one with a text of the user's own in place of it all (nothing is written after that).
 */
export const hostsCallout = (d: Dimension, c: FeatureCallout): boolean =>
  d.text || (d.modelWords?.length ?? 0) >= MODEL_WORDS_MAX
    ? false
    : d.kind === 'diameter' || d.kind === 'radius'
    ? !(d.kind === 'diameter' && d.pitch) && c.hosts.includes(d.ref.name)
    : d.kind === 'linear' && d.a.name === d.b.name && c.hosts.includes(d.a.name);

/** The words checked as they come from a command or a file. */
export function validModelWords(value: unknown): value is ModelWords[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MODEL_WORDS_MAX) return false;
  const ok = value.every((w: unknown) => {
    const x = w as Partial<ModelWords> | null;
    return typeof x === 'object' && x !== null && validCalloutKey(x.key) && typeof x.text === 'string' && x.text.trim() !== '';
  });
  return ok && new Set(value.map((w: ModelWords) => w.key)).size === value.length;
}
export const validCalloutKey = (key: unknown): key is string => typeof key === 'string' && key.trim() !== '';

/** The callouts of the part a view shows, or null while they are not known (not read, or not a part). */
export type CalloutsOf = (view: Id) => readonly FeatureCallout[] | null;

const linked = (p: DrawingPage): boolean => p.dimensions.some((d) => d.modelWords) || (p.annotations ?? []).some((a) => a.kind === 'note' && a.modelText !== undefined);

/**
 * The drawing with its linked words written out as the part says them now, each page in its sheet's language: after a dimension's own suffix, and as the text of a
 * note. Words of a feature the part no longer has are left out, and so is a note of nothing else. What a user wrote in place of a whole dimension stays as it is.
 */
export function withModelWords(doc: DrawingDoc, of: CalloutsOf): DrawingDoc {
  if (!doc.pages.some(linked)) return doc;
  const known = new Map<Id, ReadonlyMap<string, FeatureCallout> | null>();
  const at = (view: Id) => {
    if (!known.has(view)) {
      const now = of(view);
      known.set(view, now && new Map(now.map((c) => [c.key, c])));
    }
    return known.get(view)!;
  };
  const say = (view: Id, key: string, last: string): string | null => {
    const now = at(view);
    if (!now) return last;
    const c = now.get(key);
    return c ? calloutText(c) : null;
  };
  const write = (p: DrawingPage): DrawingPage =>
    !linked(p)
      ? p
      : withLocale(p.sheet.language ?? getLocale(), () => ({
          ...p,
          dimensions: p.dimensions.map((d): Dimension => {
            if (!d.modelWords) return d;
            const { modelWords, ...rest } = d;
            const words = modelWords.flatMap((w) => say(d.view, w.key, w.text) ?? []);
            return (words.length && !d.text ? { ...rest, suffix: `${d.suffix ?? ''} ${words.join(' ')}` } : rest) as Dimension;
          }),
          annotations: (p.annotations ?? []).flatMap((a) => {
            if (a.kind !== 'note' || a.modelText === undefined) return [a];
            const { modelText, ...rest } = a;
            const text = say(a.view, modelText, a.text);
            return text === null ? [] : [{ ...rest, text }];
          }),
        }));
  return { ...doc, pages: doc.pages.map(write) };
}

/** Every word a page says of its own (its links written out): what is written around its dimensions, and its notes. */
export const pageWords = (p: DrawingPage): string[] => [
  ...p.dimensions.map((d) => (d.text ? d.text : `${d.prefix ?? ''} ${d.suffix ?? ''}`)),
  ...(p.annotations ?? []).flatMap((a) => (a.kind === 'note' ? [a.text] : [])),
];

/** The callouts the drawing does not say on any page. `drawn` is the drawing with its links written out; each page is read in its own language. */
export const unsaidCallouts = (drawn: DrawingDoc, callouts: readonly FeatureCallout[]): FeatureCallout[] =>
  callouts.filter(
    (c) =>
      !drawn.pages.some((_, i) => {
        const p = page(drawn, i);
        const words = withLocale(p.sheet.language ?? getLocale(), () => calloutText(c));
        return pageWords(p).some((x) => saysWords(x, words));
      }),
  );
