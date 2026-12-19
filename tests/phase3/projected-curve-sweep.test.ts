/**
 * Sweep along a projected curve (ADR 0269): the sweep's path names a projected-curve feature; its edges are joined into one open run and the profile
 * follows it as along a sketch path (corrected Frenet).
 *
 * Ground truth (AGENTS.md §2.1-4), independent of the kernel:
 * - a line drawn at y = 10 + s·x, projected along z onto a cylinder of radius 20 about the y axis, is x ↦ (x, 10 + s·x, √(400 − x²)); its length is
 *   integrated here (Simpson, 20 000 steps);
 * - a circle of radius r centred on the curve, held at a constant angle θ to it, sweeps π·r²·L·cos θ (the first moment of the circle about its centre is 0,
 *   so the curvature adds nothing). Two layers, held apart: the projected curve OCCT makes is within 1.4e-11 of the exact length (held to 1e-9), and the
 *   sweep along the curve made is within 4.2e-8 of π·r²·L·cos θ (held to 1e-7) once the pipe is built to 1e-6 mm as a helix's is; at OCCT's default
 *   1e-4 mm it was 2.0e-6 off. A flat arc with the profile square to it: 5e-15 (held to 1e-12);
 * - two sketch lines meet in a straight line; a circle on the front plane swept along it is a slanted cylinder of π·r²·Δz.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { applyCommand, type Feature, type PartDoc, type Ref } from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, chainEnds, sweepCurveVolumeFloor } from '@3db/kernel';
import { Regenerator, type RebuildResult } from '@3db/regen';
import { build, circle, front, line, rectangle, revolve, sketch, statuses } from '../phase1/builders';

let kernel: Kernel;
let solver: PlaneGcsSolver;
beforeAll(async () => {
  kernel = await Kernel.load();
  solver = await PlaneGcsSolver.create();
});

const right: Ref = { kind: 'datum', name: 'plane:right' };
const top: Ref = { kind: 'datum', name: 'plane:top' };
const R = 20;
// a rectangle 20 × 30 turned 180° (or 360°) about its left edge, the y axis: its curved face is the cylinder of radius 20
const base = (angle = '180') => build(sketch('base', front, rectangle('r', 0, 0, R, 30)), revolve('rev', 'base', 'rl3', 'boss', angle));
const curveOn = (faces: Ref[], drawn = 'pa'): Feature => ({ id: 'curve', name: 'curve', type: 'projectedCurve', suppressed: false, mode: 'sketchOnFaces', sketch: drawn, faces }) as Feature;
const sweepOf = (o: Record<string, unknown> = {}): Feature => ({ id: 'sw', name: 'sw', type: 'sweep', suppressed: false, sketch: 'prof', path: 'curve', op: 'boss', merge: false, ...o }) as Feature;
const release = (r: RebuildResult) => {
  for (const b of r.bodies) kernel.release(b.shape);
  if (r.body && !r.bodies.some((b) => b.shape === r.body!.shape)) kernel.release(r.body.shape);
};
const statusOf = (r: RebuildResult, id: string) => r.features.find((f) => f.id === id);
const volumeOf = (r: RebuildResult, id: string) => {
  const b = r.bodies.find((x) => x.id === id);
  return b ? kernel.massProps(b.shape).volume : null;
};

/** The name of the half cylinder's curved face (it depends on the revolve, not on this test). */
function cylinderFace(angle = '180'): string {
  const r = new Regenerator(kernel, solver, new Map()).rebuild(base(angle));
  try {
    const i = r.body!.topology.faces.findIndex((f) => f.geometry?.type === 'cylinder');
    expect(i).toBeGreaterThanOrEqual(0);
    return r.body!.names.faces[i]!;
  } finally {
    release(r);
  }
}

/** The length of x ↦ (x, y0 + s·x, √(R² − x²)) for x from 0 to `end`, by Simpson's rule. */
function lengthOn(s: number, end: number, radius = R): number {
  const n = 20000;
  const f = (x: number) => Math.sqrt(1 + s * s + (x * x) / (radius * radius - x * x));
  let sum = 0;
  for (let i = 0; i <= n; i++) sum += (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * f((end * i) / n);
  return (sum * end) / n / 3;
}

/**
 * The half cylinder, the line y = y0 + s·x from x = 0 to `end` projected onto it, a circle of radius `r` on the right plane centred where the curve starts
 * (x = 0, z = R: the right plane's sketch x is −z), and the sweep. `at`: put the circle at the far end instead, on a plane through it (a sketch on the
 * right plane cannot be there), so the circle is drawn at x = 0 on a curve drawn the other way round.
 */
function tube(face: string, o: { s?: number; y0?: number; end?: number; r?: number; reverse?: boolean; extra?: Feature[] } = {}): PartDoc {
  const { s = 0, y0 = 10, end = 15, r = 1 } = o;
  const drawn = o.reverse ? line('l', end, y0 + s * end, 0, y0) : line('l', 0, y0, end, y0 + s * end);
  return build(...base().features, sketch('pa', front, drawn), curveOn([{ kind: 'face', name: face }]), sketch('prof', right, circle('p', -R, y0, r)), sweepOf(), ...(o.extra ?? []));
}

describe('Sweep along a projected curve (ADR 0269)', () => {
  let face: string;
  beforeAll(() => {
    face = cylinderFace();
  });

  it('a circle square to a flat arc on the cylinder sweeps π·r²·L', () => {
    const r = new Regenerator(kernel, solver, new Map()).rebuild(tube(face));
    try {
      expect(statusOf(r, 'sw')?.status, statuses(r).join('\n')).toBe('ok');
      const expected = Math.PI * lengthOn(0, 15);
      expect(Math.abs(volumeOf(r, 'sw')! - expected) / expected).toBeLessThan(1e-12);
    } finally {
      release(r);
    }
  });

  it('on a slanted curve in space the circle keeps its angle: π·r²·L·cos θ', () => {
    for (const s of [0.3, -0.5]) {
      const r = new Regenerator(kernel, solver, new Map()).rebuild(tube(face, { s }));
      try {
        expect(statusOf(r, 'sw')?.status, statuses(r).join('\n')).toBe('ok');
        const expected = (Math.PI * lengthOn(s, 15)) / Math.sqrt(1 + s * s);
        expect(Math.abs(volumeOf(r, 'sw')! - expected) / expected).toBeLessThan(1e-7);
      } finally {
        release(r);
      }
    }
  });

  it('a curve drawn the other way round starts at its far end: the same tube', () => {
    const a = new Regenerator(kernel, solver, new Map()).rebuild(tube(face, { s: 0.3 }));
    const b = new Regenerator(kernel, solver, new Map()).rebuild(tube(face, { s: 0.3, reverse: true }));
    try {
      expect(statusOf(b, 'sw')?.status, statuses(b).join('\n')).toBe('ok');
      expect(Math.abs(volumeOf(a, 'sw')! - volumeOf(b, 'sw')!) / volumeOf(a, 'sw')!).toBeLessThan(1e-9);
      // and in the same place: a tube with the same volume somewhere else would be the curve walked from the wrong end
      const centre = (r: RebuildResult) => kernel.massProps(r.bodies.find((x) => x.id === 'sw')!.shape).center;
      for (let k = 0; k < 3; k++) expect(centre(b)[k]).toBeCloseTo(centre(a)[k]!, 6);
      // OCCT makes the same tube whichever way the spine runs; what walking from the circle's end decides is the names: the cap where the circle is
      // drawn is the start cap, in both, so a fillet or a sketch on it keeps its face when the curve is drawn the other way
      for (const r of [a, b]) {
        const i = r.body!.names.faces.findIndex((n) => n === 'sw:cap:start');
        expect(i, r.body!.names.faces.join(' ')).toBeGreaterThanOrEqual(0);
        const c = r.body!.topology.faces[i]!.center;
        expect(c[0]).toBeCloseTo(0, 6);
        expect(c[1]).toBeCloseTo(10, 6);
        expect(c[2]).toBeCloseTo(R, 6);
      }
    } finally {
      release(a);
      release(b);
    }
  });

  it('the intersection of two sketches, a straight line in space: a slanted cylinder of π·r²·Δz', () => {
    // front: y = 5 + 0.2·x; top (sketch y is −z): z = 0.4·x; the curve leaves the front plane at (0, 5, 0)
    const doc = build(
      sketch('a', front, line('la', 0, 5, 20, 9)),
      sketch('b', top, line('lb', 0, 0, 20, -8)),
      { id: 'curve', name: 'curve', type: 'projectedCurve', suppressed: false, mode: 'sketchOnSketch', sketch: 'a', secondSketch: 'b' } as Feature,
      sketch('prof', front, circle('p', 0, 5, 1)),
      sweepOf(),
    );
    const r = new Regenerator(kernel, solver, new Map()).rebuild(doc);
    try {
      expect(statusOf(r, 'sw')?.status, statuses(r).join('\n')).toBe('ok');
      expect(Math.abs(volumeOf(r, 'sw')! - 8 * Math.PI) / (8 * Math.PI)).toBeLessThan(1e-9);
    } finally {
      release(r);
    }
  });

  it('the profile at the other end of the curve: the sweep walks the curve from that end (the same slanted cylinder, in the same place)', () => {
    // top: z = 0.4·(20 − x), so the curve meets the front plane at x = 20, (20, 9, 0); the circle is drawn there
    const slanted = (z0: number, z1: number, cx: number, cy: number) =>
      build(
        sketch('a', front, line('la', 0, 5, 20, 9)),
        sketch('b', top, line('lb', 0, -z0, 20, -z1)),
        { id: 'curve', name: 'curve', type: 'projectedCurve', suppressed: false, mode: 'sketchOnSketch', sketch: 'a', secondSketch: 'b' } as Feature,
        sketch('prof', front, circle('p', cx, cy, 1)),
        sweepOf(),
      );
    const r = new Regenerator(kernel, solver, new Map()).rebuild(slanted(8, 0, 20, 9));
    try {
      expect(statusOf(r, 'sw')?.status, statuses(r).join('\n')).toBe('ok');
      expect(Math.abs(volumeOf(r, 'sw')! - 8 * Math.PI) / (8 * Math.PI)).toBeLessThan(1e-9);
      // a straight tube's centroid is half way along it: (10, 7, 4)
      const c = kernel.massProps(r.bodies.find((x) => x.id === 'sw')!.shape).center;
      expect(c[0]).toBeCloseTo(10, 6);
      expect(c[1]).toBeCloseTo(7, 6);
      expect(c[2]).toBeCloseTo(4, 6);
    } finally {
      release(r);
    }
  });

  it('the side faces are named for the profile and the curve edge that made them', () => {
    const r = new Regenerator(kernel, solver, new Map()).rebuild(tube(face));
    try {
      // the curve's one edge is named by the projected curve (`curve:curve:0`); the faces of every body are in the result's names
      expect(r.body!.names.faces.some((n) => n.includes('@curve:curve:0'))).toBe(true);
    } finally {
      release(r);
    }
  });

  it('as a cut: the tube half in the cylinder takes material away', () => {
    const boss = new Regenerator(kernel, solver, new Map()).rebuild(base());
    const cut = new Regenerator(kernel, solver, new Map()).rebuild(
      build(...base().features, sketch('pa', front, line('l', 0, 10, 15, 10)), curveOn([{ kind: 'face', name: face }]), sketch('prof', right, circle('p', -R, 10, 1)), sweepOf({ op: 'cut', merge: undefined })),
    );
    try {
      expect(statusOf(cut, 'sw')?.status, statuses(cut).join('\n')).toBe('ok');
      const taken = kernel.massProps(boss.body!.shape).volume - kernel.massProps(cut.body!.shape).volume;
      const tubeVolume = Math.PI * lengthOn(0, 15);
      // the circle is centred on the surface: a little under half of the tube is inside (the inside is on the concave side)
      expect(taken).toBeGreaterThan(0.4 * tubeVolume);
      expect(taken).toBeLessThan(0.5 * tubeVolume);
    } finally {
      release(boss);
      release(cut);
    }
  });
});

describe('what the sweep refuses, and says why', () => {
  let face: string;
  beforeAll(() => {
    face = cylinderFace();
  });
  const messageOf = (doc: PartDoc) => {
    const r = new Regenerator(kernel, solver, new Map()).rebuild(doc);
    try {
      const s = statusOf(r, 'sw');
      expect(s?.status, statuses(r).join('\n')).toBe('error');
      return s?.message ?? '';
    } finally {
      release(r);
    }
  };

  it('a projection onto the whole cylinder has two runs, front and back: refused with the count', () => {
    const whole = cylinderFace('360');
    const doc = build(...base('360').features, sketch('pa', front, line('l', 0, 10, 15, 10)), curveOn([{ kind: 'face', name: whole }]), sketch('prof', right, circle('p', -R, 10, 1)), sweepOf());
    expect(messageOf(doc)).toMatch(/2/);
  });

  it('a closed curve (a projected circle) is refused', () => {
    const doc = build(...base().features, sketch('pa', front, circle('c', 8, 15, 3)), curveOn([{ kind: 'face', name: face }]), sketch('prof', right, circle('p', -R, 10, 1)), sweepOf());
    expect(messageOf(doc).length).toBeGreaterThan(0);
  });

  it('neither end on the profile plane: refused', () => {
    const doc = build(...base().features, sketch('pa', front, line('l', 2, 10, 15, 10)), curveOn([{ kind: 'face', name: face }]), sketch('prof', right, circle('p', -R, 10, 1)), sweepOf());
    expect(messageOf(doc).length).toBeGreaterThan(0);
  });

  it('a suppressed or failed curve leaves no path: the sweep says so', () => {
    const doc = applyCommand(tube(face), { type: 'setSuppressed', featureIds: ['curve'], value: true });
    expect(messageOf(doc).length).toBeGreaterThan(0);
  });

  it('the path must be made before the sweep', () => {
    const doc = tube(face);
    const moved = { ...doc, features: [...doc.features.filter((f) => f.id !== 'curve'), doc.features.find((f) => f.id === 'curve')!] };
    expect(() => applyCommand(moved, { type: 'setSweepPath', featureId: 'sw', path: 'curve' })).toThrow();
    // and before it, a projected curve is a path the command takes
    expect(() => applyCommand(doc, { type: 'setSweepPath', featureId: 'sw', path: 'curve' })).not.toThrow();
  });
});

describe('joining the edges and the floor (pure)', () => {
  type P = [number, number, number];
  const e = (a: P, b: P) => [a, b] as const;
  it('edges in any order and either way round make one run, from a free end', () => {
    const c = chainEnds([e([2, 0, 0], [1, 0, 0]), e([0, 0, 0], [1, 0, 0]), e([2, 0, 0], [3, 0, 0])], 1e-9);
    expect(c).toMatchObject({ runs: 1, closed: false });
    const ends = c.order.map(({ edge, flip }) => (flip ? [...[e([2, 0, 0], [1, 0, 0]), e([0, 0, 0], [1, 0, 0]), e([2, 0, 0], [3, 0, 0])][edge]!].reverse() : [e([2, 0, 0], [1, 0, 0]), e([0, 0, 0], [1, 0, 0]), e([2, 0, 0], [3, 0, 0])][edge]!));
    for (let k = 1; k < ends.length; k++) expect(ends[k]![0]).toEqual(ends[k - 1]![1]);
  });
  it('two runs, a fork, a ring and a single closed edge are told apart', () => {
    expect(chainEnds([e([0, 0, 0], [1, 0, 0]), e([5, 0, 0], [6, 0, 0])], 1e-9).runs).toBe(2);
    expect(chainEnds([e([0, 0, 0], [1, 0, 0]), e([1, 0, 0], [2, 0, 0]), e([1, 0, 0], [1, 1, 0])], 1e-9).runs).toBeGreaterThan(1);
    expect(chainEnds([e([0, 0, 0], [1, 0, 0]), e([1, 0, 0], [0, 1, 0]), e([0, 1, 0], [0, 0, 0])], 1e-9)).toMatchObject({ runs: 1, closed: true });
    expect(chainEnds([e([1, 0, 0], [1, 0, 0])], 1e-9)).toMatchObject({ runs: 1, closed: true });
    // ends a little apart are one point within the tolerance, two outside it
    expect(chainEnds([e([0, 0, 0], [1, 0, 0]), e([1 + 1e-7, 0, 0], [2, 0, 0])], 1e-6).runs).toBe(1);
    expect(chainEnds([e([0, 0, 0], [1, 0, 0]), e([1 + 1e-5, 0, 0], [2, 0, 0])], 1e-6).runs).toBe(2);
  });
  it('the floor of a quarter circle: its length and turning are those of the arc', () => {
    const pts: P[] = Array.from({ length: 401 }, (_, i) => [10 * Math.cos((i * Math.PI) / 800), 10 * Math.sin((i * Math.PI) / 800), 0]);
    const frame = { origin: [10, 0, 0] as P, xDir: [1, 0, 0] as P, yDir: [0, 0, 1] as P, normal: [0, 1, 0] as P };
    const f = sweepCurveVolumeFloor(frame, [{ outer: [{ kind: 'circle', source: 'c', c: [0, 0], r: 1 }], holes: [] }], pts);
    expect(f.length).toBeCloseTo(5 * Math.PI, 4);
    // the line through the points is no longer and turns no further than the arc (Fenchel): short by half a step at each end
    expect(f.length).toBeLessThanOrEqual(5 * Math.PI);
    expect(f.turn).toBeLessThanOrEqual(Math.PI / 2);
    expect(Math.PI / 2 - f.turn).toBeLessThanOrEqual(Math.PI / 2 / 400 + 1e-12);
  });
});

describe('fuzz: 100 random slanted curves on random cylinders', () => {
  it('each tube is π·r²·L·cos θ, or a refusal with a reason; nothing is kept', () => {
    const heap = () => (kernel.oc as any).wasmMemory?.buffer?.byteLength as number;
    const initial = heap();
    expect(initial).toBeGreaterThan(0);
    let seed = 26901;
    const random = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0), seed / 4294967296);
    const regen = new Regenerator(kernel, solver, new Map());
    const before = kernel.liveShapes;
    let ok = 0;
    let worstSweep = 0;
    let worstCurve = 0;
    const refused: string[] = [];
    try {
      for (let i = 0; i < 100; i++) {
        const radius = 10 + random() * 30;
        const end = radius * (0.2 + random() * 0.6);
        const s = random() * 1.2 - 0.6;
        // the cylinder is 80 high and the line stays well inside it (|s·end| ≤ 0.6 · 0.8 · 40 = 19.2)
        const y0 = 30 + random() * 20;
        const r = 0.2 + random() * Math.min(1.8, 0.08 * radius);
        const doc = build(
          sketch('base', front, rectangle('r', 0, 0, radius, 80)),
          revolve('rev', 'base', 'rl3', 'boss', '180'),
          sketch('pa', front, line('l', 0, y0, end, y0 + s * end)),
          curveOn([{ kind: 'face', name: 'rev:side:base.rl1' }]),
          sketch('prof', right, circle('p', -radius, y0, r)),
          sweepOf(),
        );
        const res = regen.rebuild(doc);
        const st = statusOf(res, 'sw');
        if (st?.status === 'ok') {
          const cos = 1 / Math.sqrt(1 + s * s);
          const volume = volumeOf(res, 'sw')!;
          const curve = res.bodies.find((b) => b.id === 'curve')!;
          const made = kernel.topology(curve.shape).edges.reduce((sum, e) => sum + e.length, 0);
          const exact = lengthOn(s, end, radius);
          // two layers: the sweep against the curve OCCT made, and that curve's length against the exact one (the projection's approximation)
          const sweepOff = Math.abs(volume - Math.PI * r * r * made * cos) / (Math.PI * r * r * made * cos);
          const curveOff = Math.abs(made - exact) / exact;
          worstSweep = Math.max(worstSweep, sweepOff);
          worstCurve = Math.max(worstCurve, curveOff);
          const what = `#${i} R ${radius} end ${end} s ${s} r ${r}`;
          expect(sweepOff, what).toBeLessThan(1e-7);
          expect(curveOff, what).toBeLessThan(1e-9);
          ok++;
        } else {
          expect(st?.message ?? '', statuses(res).join('\n')).not.toBe('');
          refused.push(`#${i}: ${st?.message}`);
        }
      }
    } finally {
      regen.dispose();
    }
    expect(kernel.liveShapes).toBe(before);
    console.info(`projected-curve sweep fuzz: ${ok} made, sweep ${worstSweep.toExponential(2)}, curve ${worstCurve.toExponential(2)}, heap +${((heap() - initial) / 2 ** 20).toFixed(1)} MiB`, refused);
    // every curve here is one open run that leaves the right plane square-ish: none may be refused
    expect(ok).toBe(100);
  }, 240_000);
});
