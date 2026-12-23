/**
 * Q12 probe, approach A: Kernel.massProps ported by hand to C++ (addon/approach_a.inc) against the TypeScript method,
 * both on the native OCCT. Shapes: a cylinder, a threaded cylinder (B-spline faces) and a threaded bore.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { Kernel, type Frame, type Region, type Segment, type ShapeId, type Vec3 } from '@3db/kernel';
import { loadNativeOc } from './native-oc';

const { oc } = loadNativeOc();
const massPropsA = (oc as unknown as { massPropsA(s: unknown, eps?: number, adaptive?: boolean): { volume: number; area: number; center: number[]; inertia: number[] } }).massPropsA;
let kernel: Kernel;
beforeAll(() => { kernel = new (Kernel as unknown as new (oc: unknown) => Kernel)(oc); });

const XZ: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 0, 1], normal: [0, -1, 0] };
const Z_AXIS = { origin: [0, 0, 0] as Vec3, dir: [0, 0, 1] as Vec3 };
type P = [number, number];
const region = (pts: P[]): Region => ({ outer: pts.map((a, i) => ({ kind: 'line', a, b: pts[(i + 1) % pts.length]!, source: `s${i}` }) as Segment), holes: [] });
const shapeOf = (id: ShapeId) => (kernel as unknown as { get(id: ShapeId): unknown }).get(id);

describe('approach A: massProps by hand equals the TypeScript method on the same OCCT', () => {
  const cases: [string, () => ShapeId][] = [
    ['cylinder', () => kernel.revolve(XZ, [region([[0, 0], [5, 0], [5, 12], [0, 12]])], Z_AXIS, Math.PI * 2).shape],
    ['threaded cylinder', () => {
      const body = kernel.revolve(XZ, [region([[0, 0], [4, 0], [4, 12], [0, 12]])], Z_AXIS, Math.PI * 2).shape;
      const tool = kernel.thread(XZ, [region([[3.5, 2], [3.5, 3.4], [5, 2.9], [5, 2.5]])], { axis: Z_AXIS, pitch: 2, starts: 1, hand: 'right', from: 2, to: 10 });
      return kernel.boolean('fuse', body, tool.shape).shape;
    }],
    ['threaded bore', () => {
      const body = kernel.revolve(XZ, [region([[3, 0], [8, 0], [8, 12], [3, 12]])], Z_AXIS, Math.PI * 2).shape;
      const tool = kernel.thread(XZ, [region([[2.5, 2], [2.5, 3.4], [4, 2.9], [4, 2.5]])], { axis: Z_AXIS, pitch: 2.5, starts: 2, hand: 'left', from: 2, to: 10 });
      return kernel.boolean('cut', body, tool.shape).shape;
    }],
  ];
  for (const [name, make] of cases) {
    it(name, () => {
      const id = make();
      for (const opt of [{ eps: 1e-9 }, { adaptive: false }]) {
        const ts = kernel.massProps(id, opt);
        const a = massPropsA(shapeOf(id), opt.eps, opt.adaptive);
        // the same OCCT calls in the same order: equal to the last bit
        expect(a.volume).toBe(ts.volume);
        expect(a.area).toBe(ts.area);
        expect(a.center).toEqual(ts.center);
        expect(a.inertia).toEqual(ts.inertia);
      }
    });
  }
});
