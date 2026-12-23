/** `History.tryOut` (ADR 1003): a command the program may take back, leaving no trace for undo or redo. */
import { describe, expect, it } from 'vitest';
import { createEmptyPart, DocHistory, type Command } from '../src';

const variable = (id: string, name: string): Command => ({ type: 'addVariable', variable: { id, name, expr: '1' } });
const names = (h: DocHistory) => h.doc.variables.map((v) => v.name);

describe('tryOut', () => {
  it('is an ordinary undo step until it is taken back', () => {
    const h = new DocHistory(createEmptyPart());
    h.tryOut(variable('v1', 'A'));
    expect(names(h)).toEqual(['A']);
    h.undo();
    expect(names(h)).toEqual([]);
    h.redo();
    expect(names(h)).toEqual(['A']);
  });

  it('taken back, leaves the document, undo and redo as they were', () => {
    const h = new DocHistory(createEmptyPart());
    h.execute(variable('v1', 'A'));
    h.execute(variable('v2', 'B'));
    h.undo(); // B can be redone
    const before = h.doc;
    const takeBack = h.tryOut(variable('v3', 'C'));
    expect(h.canRedo).toBe(false);
    let heard = 0;
    h.subscribe(() => heard++);
    expect(takeBack()).toBe(true);
    expect(heard).toBe(1);
    expect(h.doc).toBe(before);
    h.redo();
    expect(names(h)).toEqual(['A', 'B']);
    h.undo();
    h.undo();
    expect(h.canUndo).toBe(false);
  });

  it('changes nothing once something else has happened, or a second time', () => {
    const h = new DocHistory(createEmptyPart());
    const first = h.tryOut(variable('v1', 'A'));
    h.execute(variable('v2', 'B'));
    expect(first()).toBe(false);
    expect(names(h)).toEqual(['A', 'B']);
    h.undo(); // the document is A's again, and B can be redone
    expect(first()).toBe(false);
    expect(h.canRedo).toBe(true);

    const second = h.tryOut(variable('v3', 'C'));
    expect(second()).toBe(true);
    expect(second()).toBe(false);
    expect(names(h)).toEqual(['A']);
  });

  it('is not taken back while an edit session is open, nor when made in one', () => {
    const h = new DocHistory(createEmptyPart());
    const takeBack = h.tryOut(variable('v1', 'A'));
    h.begin('sketch');
    expect(takeBack()).toBe(false);
    const inside = h.tryOut(variable('v2', 'B'));
    expect(inside()).toBe(false);
    expect(names(h)).toEqual(['A', 'B']);
  });

  it('throws on an invalid command and changes nothing', () => {
    const h = new DocHistory(createEmptyPart());
    h.execute(variable('v1', 'A'));
    expect(() => h.tryOut(variable('v2', 'A'))).toThrow();
    expect(names(h)).toEqual(['A']);
  });
});
