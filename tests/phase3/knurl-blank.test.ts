/**
 * A knurl whose blank is not the outside of the body is refused before anything is cut (ADR 0271).
 *
 * The grooves are cut into a cylinder of the blank diameter, `Kernel.knurl` carrying each cutter `KNURL_OVERSHOOT` of the depth past it so that it breaks the
 * surface. If the body has material beyond that reach inside the knurled stretch, the cutters lie inside the material: the "grooves" are closed tunnels, and
 * the second hand of a diamond has to be cut through every one of the first hand's tunnels. Measured (ADR 0271): 「壓花」 opened with its defaults on a
 * 30×20×10 block took 62.8 s (block at the origin) and 228.2 s (block centred, 4 bodies, heap 128 → 3056 MiB) and reported ok. It is now refused with the
 * reason before the tool is even built — which the tests check by making `Kernel.knurl` throw if it is reached.
 *
 * Straight grooves are used wherever a cut has to happen: they are a prism with no B-spline (ADR 0124: 0 heap leak), so these cases are quick, and with
 * the check removed the block cases come back `ok` (the buried tunnels) at once instead of after minutes — the test goes red fast.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { t } from '@3db/i18n';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel } from '@3db/kernel';
import { Regenerator } from '@3db/regen';
import type { Feature, PartDoc } from '@3db/model';
import { build, circle, extrude, front, rectangle, sketch, statuses } from '../phase1/builders';

let kernel: Kernel;
let solver: PlaneGcsSolver;
beforeAll(async () => {
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
});

const rebuild = (doc: PartDoc) => new Regenerator(kernel, solver, new Map()).rebuild(doc);

/** The feature 「壓花」 opens with (`store.newKnurl`: axis z, Ø20, 10 long, 8 grooves a hand, diamond, 30°, 90°), with `over` on top. */
const knurl = (over: Record<string, unknown> = {}): Feature =>
  ({
    id: 'kn',
    type: 'knurl',
    name: 'kn',
    suppressed: false,
    axis: { kind: 'datum', name: 'axis:z' },
    diameter: '20',
    length: '10',
    count: '8',
    depth: '0.5',
    pattern: 'diamond',
    angle: '30',
    included: '90',
    hand: 'right',
    phase: '0',
    reverse: false,
    ...over,
  }) as Feature;

const block = (x: number, y: number) => [sketch('s', front, rectangle('r', x, y, 30, 20)), extrude('e', 's', 'boss', { type: 'blind', depth: '10' })];
const rod = (r: number, depth = '10') => [sketch('s', front, circle('c', 0, 0, r)), extrude('e', 's', 'boss', { type: 'blind', depth })];
/** `REBUILD_LIMIT_MS` in apps/web/src/state/store.ts (private there): a rebuild longer than this is judged stuck and the worker replaced. */
const REBUILD_LIMIT_MS = 60_000;
const status = (doc: PartDoc) => rebuild(doc).features.find((f) => f.id === 'kn')!;
const buried = (diameter: string, from: number, to: number) => t('feature.knurlBlankTooSmall', { diameter, from: from.toFixed(3), to: to.toFixed(3) });

/** Runs `fn` with `Kernel.knurl` replaced by a throw: a case that must be refused before the tool is built goes red at once if it is not. */
function unreachableKnurl<T>(fn: () => T): T {
  const real = kernel.knurl;
  kernel.knurl = () => {
    throw new Error('Kernel.knurl reached: the buried blank was not refused first');
  };
  try {
    return fn();
  } finally {
    kernel.knurl = real;
  }
}

describe('knurl: the blank must be the outside of the body where the knurl goes', () => {
  it('the defaults on a block centred on the axis are refused with the reason, without building the tool (the 228 s case)', () => {
    const r = unreachableKnurl(() => status(build(...block(-15, -10), knurl())));
    expect(r.status).toBe('error');
    expect(r.message).toBe(buried('20.000', 0, 10));
  });

  it('the defaults on a block with its corner on the axis are refused too (the 62.8 s case)', () => {
    const r = unreachableKnurl(() => status(build(...block(0, 0), knurl())));
    expect(r.status).toBe('error');
    expect(r.message).toBe(buried('20.000', 0, 10));
  });

  it('straight grooves on the block are refused as well (the check is about the blank, not the pattern)', () => {
    const r = status(build(...block(-15, -10), knurl({ pattern: 'straight' })));
    expect(r.status).toBe('error');
    expect(r.message).toBe(buried('20.000', 0, 10));
  });

  it('a Ø20 rod with a Ø20 blank is knurled: the check does not refuse a right blank', () => {
    const plain = rebuild(build(...rod(10)));
    const r = rebuild(build(...rod(10), knurl({ pattern: 'straight' })));
    expect(statuses(r)).toEqual(['s=ok', 'e=ok', 'kn=ok']);
    const before = kernel.massProps(plain.bodies[0]!.shape).volume;
    const after = kernel.massProps(r.bodies[0]!.shape).volume;
    expect(after).toBeLessThan(before - 1); // 8 V grooves 0.5 deep and 10 long take out ~20 mm³
  });

  it('the line is the cutter reach (blank radius + KNURL_OVERSHOOT·depth = 10.125): a Ø20.24 rod is knurled, a Ø20.26 rod is refused', () => {
    expect(status(build(...rod(10.12), knurl({ pattern: 'straight' }))).status).toBe('ok');
    const r = status(build(...rod(10.13), knurl({ pattern: 'straight' })));
    expect(r.status).toBe('error');
    expect(r.message).toBe(buried('20.000', 0, 10));
    // the same rod with its own diameter as the blank is fine
    expect(status(build(...rod(10.13), knurl({ pattern: 'straight', diameter: '20.26' }))).status).toBe('ok');
  });

  it('only the knurled stretch counts: a Ø30 collar inside it is refused, the same part knurled from the other end is not', () => {
    const part = [...rod(10, '12'), sketch('s2', front, circle('c2', 0, 0, 15)), extrude('e2', 's2', 'boss', { type: 'blind', depth: '2' })];
    const near = status(build(...part, knurl({ pattern: 'straight' })));
    expect(near.status).toBe('error');
    expect(near.message).toBe(buried('20.000', 0, 10));
    expect(status(build(...part, knurl({ pattern: 'straight', reverse: true }))).status).toBe('ok'); // 2..12: the Ø20 rod only
  });

  it('a refused knurl leaves no shape of its own behind (liveShapes, AGENTS §3.1: the project’s release, not the heap)', () => {
    const doc = build(...block(-15, -10), knurl());
    const regen = new Regenerator(kernel, solver, new Map());
    regen.rebuild(doc);
    const live = kernel.liveShapes;
    for (let i = 0; i < 5; i++) expect(regen.rebuild(doc).features.find((f) => f.id === 'kn')!.message).toBe(buried('20.000', 0, 10));
    expect(kernel.liveShapes).toBe(live);
    regen.dispose();
  });
});

describe('knurl: the default and the diamond cap sit inside the product limits (ADR 0271 §6–§7)', () => {
  // Diamond 20 a hand took 93.0 s and +1392 MiB on this rod, past REBUILD_LIMIT_MS (the worker is judged stuck and replaced) and the 512 MiB recycle.
  // The default is 8 a hand since 2026-12-04 (the user's choice): 11.7 s and +254 MiB measured. Not asserted here: the heap (a fresh heap per case is
  // needed, AGENTS §3.5); the time is held to the product limit itself, not to a tighter number.
  it('the defaults on a Ø20 rod: diamond, 8 a hand, rebuilt ok inside REBUILD_LIMIT_MS', () => {
    const f = knurl() as Feature & { pattern: string; count: string };
    expect([f.pattern, f.count]).toEqual(['diamond', '8']);
    const t0 = performance.now();
    const r = rebuild(build(...rod(10), f));
    const ms = performance.now() - t0;
    expect(statuses(r)).toEqual(['s=ok', 'e=ok', 'kn=ok']);
    expect(ms).toBeLessThan(REBUILD_LIMIT_MS);
  }, 120_000);

  // The diamond cap is 10 a hand (ADR 0271 §7): on a Ø20×10 rod 10 a hand took 21.9 s and +423 MiB, 12 took +533 MiB (past the 512 MiB recycle) and
  // 14 took 74 s (past REBUILD_LIMIT_MS). The cap is checked before anything is built, so these run on the block: 10 gets past it to the buried-blank
  // refusal, 11 is refused by the cap itself — both without `Kernel.knurl` being reached.
  it('a diamond of 10 a hand gets past the groove cap, 11 a hand is refused by it before the tool is built', () => {
    const ten = unreachableKnurl(() => status(build(...block(-15, -10), knurl({ count: '10' }))));
    expect(ten.message).toBe(buried('20.000', 0, 10));
    const eleven = unreachableKnurl(() => status(build(...block(-15, -10), knurl({ count: '11' }))));
    expect(eleven.status).toBe('error');
    expect(eleven.message).toBe(t('feature.knurlDiamondTooFine', { count: '11', max: '10' }));
    // the cap is for a diamond only: 11 helical grooves a hand get past it
    expect(unreachableKnurl(() => status(build(...block(-15, -10), knurl({ count: '11', pattern: 'helical' })))).message).toBe(buried('20.000', 0, 10));
  });
});
