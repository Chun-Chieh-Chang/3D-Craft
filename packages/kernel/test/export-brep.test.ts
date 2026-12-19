import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Kernel, type Frame, type Region, type ShapeId } from '../src/index';

let kernel: Kernel;
const kept: ShapeId[] = [];
const keep = (id: ShapeId) => {
  kept.push(id);
  return id;
};

beforeAll(async () => {
  kernel = await Kernel.load();
});

afterAll(() => {
  for (const id of kept.reverse()) kernel.release(id);
});

describe('Kernel.exportBrep', () => {
  it('writes valid ASCII OCCT .brep bytes without leaking handles or FS files', () => {
    const xy: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
    const rect: Region = {
      outer: [
        { kind: 'line', a: [0, 0], b: [20, 0], source: 'r0' },
        { kind: 'line', a: [20, 0], b: [20, 30], source: 'r1' },
        { kind: 'line', a: [20, 30], b: [0, 30], source: 'r2' },
        { kind: 'line', a: [0, 30], b: [0, 0], source: 'r3' },
      ],
      holes: [],
    };
    const box = keep(kernel.extrude(xy, [rect], [0, 0, 10]).shape);
    const beforeHandles = kernel.liveShapes;
    const beforeFs = kernel.oc.FS.readdir('/').filter((name: string) => name.endsWith('.brep'));

    const bytes = kernel.exportBrep(box);
    const text = new TextDecoder('utf8').decode(bytes);

    expect(bytes.byteLength).toBeGreaterThan(200);
    expect(text).toContain('DBRep_DrawableShape');
    expect(text).toContain('CASCADE Topology V');
    expect(kernel.liveShapes).toBe(beforeHandles);
    expect(kernel.oc.FS.readdir('/').filter((name: string) => name.endsWith('.brep'))).toEqual(beforeFs);
  });

  it('rejects a released handle explicitly', () => {
    expect(() => kernel.exportBrep(999_999 as ShapeId)).toThrow();
  });
});
