/**
 * The heap of motion studies with collisions (ADR 0301 §3.5, AGENTS §3.5): the sweep measures distances (BRepExtrema), no boolean. Its growth is
 * printed, read the one true way, beside a control on a kernel of its own: a boolean of the moving pair at every frame, deleted without being cleared (what
 * the ADR turned down; the kernel's own booleans are cleared since ADR 1008 §18 and grow nothing here). Only the control is asserted to grow: that shows the measurement sees growth when there is some. The sweep's growth is not asserted to be 0
 * (AGENTS §3.5: 0 over a few thousand frames is only "not seen yet"). Shapes the sweep makes are released: `liveShapes` is back where it was.
 */
import { describe, expect, it } from 'vitest';
import { applyAssemblyCommand, axisAngle, createEmptyAssembly, leavesOf, placementRows, type AssemblyDoc, type PartDoc, type SourceTree } from '@3db/model';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel, type ShapeId } from '@3db/kernel';
import { motionComponentsOf } from '@3db/assembly';
import { Regenerator, sweepAssemblyCollisions, sweepAssemblyMotion, type MatePart } from '@3db/regen';
import { cutsNotCleared } from '../support/heapControl';
import { build, circle, extrude, front, rectangle, sketch } from '../phase1/builders';

const docs: Record<string, PartDoc> = {
  plate: build(sketch('s1', front, rectangle('r', -30, -20, 60, 40)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '10' }), sketch('s2', front, circle('h', 0, 0, 5)), extrude('c1', 's2', 'cut', { type: 'throughAll', reverse: true })),
  pin: build(sketch('s1', front, circle('a', 0, 0, 4)), extrude('e1', 's1', 'boss', { type: 'blind', depth: '24' }), sketch('s2', front, circle('b', 0, 0, 7)), extrude('e2', 's2', 'boss', { type: 'blind', depth: '4' })),
};

const face = (component: string, name: string) => ({ component, ref: { kind: 'face' as const, name } });
function assembly(): AssemblyDoc {
  let doc = createEmptyAssembly();
  doc = applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: 'file1', path: 'plate.3dbx' }, component: { id: 'plate', file: 'file1', instance: 1, fixed: true, placement: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } } });
  doc = applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: 'file2', path: 'pin.3dbx' }, component: { id: 'pin', file: 'file2', instance: 1, fixed: false, placement: { position: [0, 0, 40], rotation: axisAngle([1, 0, 0], Math.PI) } } });
  doc = applyAssemblyCommand(doc, { type: 'insertMate', mate: { id: 'shaft', name: 'shaft', type: 'concentric', a: face('plate', 'c1:side:s2.h'), b: face('pin', 'e1:side:s1.a'), suppressed: false } });
  doc = applyAssemblyCommand(doc, { type: 'insertMate', mate: { id: 'gap', name: 'gap', type: 'distance', a: face('plate', 'e1:cap:end'), b: face('pin', 'e2:cap:end'), value: '15', align: 'antiAligned', suppressed: false } });
  // the head comes down from 15 mm to 0.01 above the plate; the shaft is 1 mm from the hole all the way
  return applyAssemblyCommand(doc, { type: 'insertMotion', motion: { id: 'motion1', name: 'lower', driver: { kind: 'mate', mate: 'gap' }, from: '15', to: '0', suppressed: false } });
}

async function fresh() {
  const kernel = await Kernel.load();
  const solver = await PlaneGcsSolver.create();
  const parts: Record<string, MatePart> = {};
  const shapes: Record<string, ShapeId> = {};
  const kept: Regenerator[] = [];
  for (const [key, doc] of Object.entries(docs)) {
    const regen = new Regenerator(kernel, solver);
    kept.push(regen);
    const r = regen.rebuild(doc);
    parts[key] = { topology: r.body!.topology, names: r.body!.names, frames: r.frames };
    shapes[key] = r.body!.shape;
  }
  const heap = () => (kernel.oc as any).wasmMemory?.buffer?.byteLength as number;
  return { kernel, parts, shapes, kept, heap };
}

// 12 sweeps are ~2,500 frames: enough for the control to leave the heap's spare room (its first ~500 frames grow nothing, AGENTS §3.5). The 60-sweep figures
// in ADR 0301 §9.3 came from a larger run (scratch probe, 12,480 frames); this one costs a fifth as much so it does not crowd the other heavy files of a full run.
const RUNS = 12;
const MiB = 1024 * 1024;

describe('the heap of motion studies with collisions (ADR 0301 S3)', () => {
  it(`${RUNS} sweeps with the distance check, beside a boolean of the pair, not cleared, at the same frames on a kernel of its own`, async () => {
    const doc = assembly();
    const trees: Record<string, SourceTree> = { plate: { kind: 'part', key: 'plate' }, pin: { kind: 'part', key: 'pin' } };

    // the sweep
    const a = await fresh();
    const asIs = sweepAssemblyMotion(doc, (c) => a.parts[c] ?? null, 'motion1', { steps: 1 }).frames[0]!.poses;
    const { components } = motionComponentsOf(leavesOf(doc, trees, (id) => asIs.get(id) ?? null), (id) => asIs.get(id) ?? null, (k) => k);
    const initial = a.heap();
    expect(initial).toBeGreaterThan(0);
    const live = a.kernel.liveShapes;
    let frames = 0;
    let measured = 0;
    for (let i = 0; i < RUNS; i++) {
      const r = sweepAssemblyCollisions(a.kernel, doc, (c) => a.parts[c] ?? null, 'motion1', components, (k) => a.shapes[k] ?? null);
      expect(r.stop.reason).toBe('contact');
      frames += r.frames.length;
      measured += r.clearance!.measured;
    }
    const grown = (a.heap() - initial) / MiB;
    expect(a.kernel.liveShapes).toBe(live);

    // the control: the same frames, each a cut of the plate by the pin where the sweep had them, not cleared
    const b = await fresh();
    const one = sweepAssemblyCollisions(a.kernel, doc, (c) => a.parts[c] ?? null, 'motion1', components, (k) => a.shapes[k] ?? null);
    const before = b.heap();
    expect(before).toBeGreaterThan(0);
    let cuts = 0;
    for (let i = 0; i < RUNS; i++) {
      for (const f of one.frames) {
        const pin = b.kernel.transformed(b.shapes.pin!, placementRows(f.poses.get('pin')!, false));
        const plate = b.kernel.transformed(b.shapes.plate!, placementRows(f.poses.get('plate')!, false));
        cutsNotCleared(b.kernel, plate, pin, 1);
        b.kernel.release(pin);
        b.kernel.release(plate);
        cuts++;
      }
    }
    const control = (b.heap() - before) / MiB;
    console.log(`motion collision heap: ${RUNS} sweeps, ${frames} frames, ${measured} distances: ${(initial / MiB).toFixed(1)} → ${(a.heap() / MiB).toFixed(1)} MiB (+${grown.toFixed(1)}); control ${cuts} cuts not cleared: ${(before / MiB).toFixed(1)} → ${(b.heap() / MiB).toFixed(1)} MiB (+${control.toFixed(1)})`);
    expect(control).toBeGreaterThan(0);
  }, 600_000);
});
