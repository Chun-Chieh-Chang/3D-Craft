/**
 * Which pairs of supports recognition asks a round on (2026-12-01). Rolling-ball fuzz seeds 42 and 49 ran out of recognition's 2-minute budget under
 * load: their round is cut in four at the spline wall's joints (ADR 0265), each piece tangent to the plate, the wall and the next piece, and every pair
 * of those was asked of `Kernel.rollingBall` — 24 asks, 18 of them a piece of the round as a support of its neighbour at 2–4.8 s each (43 of 44 s of
 * recognition). A face found a round is no support (ADR 0255), so a round's pairs are now asked likelier first and only among the faces that are not
 * rounds; the answer is the same (the fuzz files check it), this file holds how many asks it takes, which the time budget alone would show only under load.
 */
import { expect, it } from 'vitest';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel } from '@3db/kernel';
import { recognizeStep, sample, splineBoss } from './recognize-rolling-ball.kit';

it('asks each piece of a cut round once, on the plate and the wall (seed 42)', async () => {
  const kernel = await Kernel.load();
  const solver = await PlaneGcsSolver.create();
  const s = sample(42);
  const m = splineBoss(kernel, s.top, s.h);
  expect(m.edges.length).toBe(1);
  const shape = kernel.fillet(m.shape, m.edges, s.radius, undefined, undefined, true).shape;
  const asked: { face: number; supports: [number, number]; ball: boolean }[] = [];
  const rollingBall = kernel.rollingBall.bind(kernel);
  kernel.rollingBall = (target, face, supports, tol) => {
    const ball = rollingBall(target, face, supports, tol);
    asked.push({ face, supports, ball: ball !== null });
    return ball;
  };
  const r = await recognizeStep(kernel, solver, shape);
  expect(r.report.volumeError).toBeLessThan(1e-9);
  expect(r.doc.features.filter((f) => f.type === 'fillet')).toHaveLength(1);
  const rounds = new Set(asked.filter((a) => a.ball).map((a) => a.face));
  // four pieces, each read once as a ball
  expect(rounds.size, JSON.stringify(asked)).toBe(4);
  expect(asked.filter((a) => a.ball), JSON.stringify(asked)).toHaveLength(4);
  // no piece of the round asked as a support of a face that is a round (the asks that took the time)
  expect(asked.filter((a) => rounds.has(a.face) && a.supports.some((n) => rounds.has(n))), JSON.stringify(asked)).toEqual([]);
}, 300_000);
