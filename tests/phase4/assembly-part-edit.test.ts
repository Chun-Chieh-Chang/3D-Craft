/**
 * ADR 0274 §3.3: the mates a part change broke. A pure rule, no kernel: the same one the assembly store uses when
 * it reads an edited part again (a mate is bound to a part's element by its persistent name, so an edit can take
 * the element away and leave the mate broken).
 */
import { describe, expect, it } from 'vitest';
import { brokenMates, type MateState } from '@3db/assembly';
import type { Mate } from '@3db/model';

const mate = (id: string, name: string): Mate => ({
  id,
  name,
  type: 'coincident',
  a: { component: 'c1', ref: { kind: 'face', name: 'face:a' } },
  b: { component: 'c2', ref: { kind: 'face', name: 'face:b' } },
  suppressed: false,
});

const mates = [mate('m1', '重合1'), mate('m2', '同軸心2'), mate('m3', '距離3')];

const states = (m1: MateState, m2: MateState, m3: MateState): Map<string, MateState> =>
  new Map([
    ['m1', m1],
    ['m2', m2],
    ['m3', m3],
  ]);

describe('brokenMates (ADR 0274 §3.3)', () => {
  it('names the mates that held before and do not hold now', () => {
    const after = states({ status: 'ok' }, { status: 'missing', message: '找不到元素' }, { status: 'ok' });
    expect(brokenMates(mates, new Set<string>(), after).map((m) => m.name)).toEqual(['同軸心2']);
  });

  it('leaves a mate that was already broken alone, and reports one that now conflicts', () => {
    const before = new Set(['m2']);
    const after = states({ status: 'ok' }, { status: 'missing', message: 'x' }, { status: 'conflict', residual: 1 });
    expect(brokenMates(mates, before, after).map((m) => m.name)).toEqual(['距離3']);
  });

  it('reports nothing for a suppressed mate, or for a mate that is not in the solution', () => {
    const after = states({ status: 'suppressed' }, { status: 'ok' }, { status: 'ok' });
    expect(brokenMates(mates, new Set<string>(), after)).toEqual([]);
    expect(brokenMates(mates, new Set<string>(), new Map())).toEqual([]);
  });

  it('reports a mate whose element is gone (unsupported) as well as one that is missing', () => {
    const after = states({ status: 'ok' }, { status: 'unsupported', message: '找不到元素' }, { status: 'ok' });
    expect(brokenMates(mates, new Set<string>(), after).map((m) => m.name)).toEqual(['同軸心2']);
  });
});
