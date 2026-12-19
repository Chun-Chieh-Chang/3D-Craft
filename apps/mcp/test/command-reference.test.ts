/**
 * Every type name the server tells the agent to look up must be there: the reference is the code (ADR 0237), and a pointer to a name it does not
 * serve leaves the agent to read the source, which it may not have.
 */
import { describe, expect, it } from 'vitest';
import { INSTRUCTIONS, TYPE_NAMES, commandReference, typeReference } from '../src/reference';
import { TOOLS } from '../src/server';

/** What the tool descriptions, their argument descriptions and the instructions point to: `names ["X"]` and `named types (X, Y, ...)`. */
function pointedTo(): string[] {
  const texts = [INSTRUCTIONS];
  const walk = (value: unknown) => {
    if (typeof value === 'string') texts.push(value);
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach(walk);
  };
  walk(TOOLS);
  const lists = texts.flatMap((t) => [...t.matchAll(/names \[([^\]]*)\]|named types \(([^)]*)\)/g)].map((m) => (m[1] ?? m[2])!));
  return [...new Set(lists.flatMap((l) => l.match(/[A-Z]\w*/g) ?? []))];
}

const missing = (name: string) => typeReference([name]).startsWith(`// ${name}: no such type`);

/** The type names a declaration uses, its comments and string literals left out. */
const used = (declared: string) => declared.replace(/\/\*[\s\S]*?\*\/|\/\/.*$|'[^'\n]*'/gm, '').match(/\b[A-Z]\w*\b/g) ?? [];

describe('the type names the tools point to', () => {
  it('can each be looked up', () => {
    const names = pointedTo();
    expect(names).toEqual(expect.arrayContaining(['DrawingCommand', 'Feature']));
    expect(names.filter(missing)).toEqual([]);
  });

  it('lead from DrawingCommand to every type needed to write one', () => {
    const builtIn = new Set(['Array', 'K' /* a mapped type's parameter */, 'Exclude', 'Extract', 'NonNullable', 'Omit', 'Partial', 'Pick', 'Readonly', 'Record', 'Required']);
    // constants a type is made from (`(typeof TITLE_FIELDS)[number]`) are written in capitals
    const isType = (n: string) => !builtIn.has(n) && !/^[A-Z0-9_]{2,}$/.test(n);
    const seen = new Set<string>();
    const queue = ['DrawingCommand'];
    const gaps: string[] = [];
    while (queue.length) {
      const name = queue.pop()!;
      if (seen.has(name)) continue;
      seen.add(name);
      if (missing(name)) gaps.push(name);
      else queue.push(...used(typeReference([name])).filter(isType));
    }
    expect(gaps).toEqual([]);
    expect([...seen]).toEqual(expect.arrayContaining(['Dimension', 'LinearDimension', 'DimensionCommon', 'DrawingRef', 'Annotation', 'Ref', 'Id', 'Locale']));
  });

  it('lead from Command to every type a part command is written with, an import alias such as WallDraft included', () => {
    const builtIn = new Set(['Array', 'K', 'Exclude', 'Extract', 'NonNullable', 'Omit', 'Partial', 'Pick', 'Readonly', 'Record', 'Required']);
    const isType = (n: string) => !builtIn.has(n) && !/^[A-Z0-9_]{2,}$/.test(n);
    const seen = new Set<string>();
    const gaps: string[] = [];
    // `Command` is served by command_reference topic 'commands', not by typeReference
    const queue = used(commandReference()).filter(isType);
    while (queue.length) {
      const name = queue.pop()!;
      if (seen.has(name)) continue;
      seen.add(name);
      if (missing(name)) gaps.push(name);
      else queue.push(...used(typeReference([name])).filter(isType));
    }
    expect(gaps).toEqual([]);
    expect([...seen]).toEqual(expect.arrayContaining(['WallDraft', 'Feature', 'Ref']));
    // the alias answers with the declaration it stands for, and the name asked for is the one an unknown name is reported under
    expect(typeReference(['WallDraft'])).toMatch(/^(export )?(interface|type) Draft\b/m);
    expect(typeReference(['NoSuchThing'])).toMatch(/^\/\/ NoSuchThing: no such type/);
  });

  it('give one declaration each', () => {
    expect(TYPE_NAMES.length).toBeGreaterThan(100);
    const wrong = TYPE_NAMES.filter((n) => typeReference([n]).match(/^(?:export )?(?:interface|type) \w+/gm)?.length !== 1);
    expect(wrong).toEqual([]);
  });
});
