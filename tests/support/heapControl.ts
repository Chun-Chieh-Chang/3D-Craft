/**
 * What makes the heap grow for certain, for the tests that show their measure sees growth: raw OCCT cuts deleted without being cleared first, which leaves all they worked with
 * behind (ADR 1008 §18). The kernel's own booleans were the control until they were cleared; they no longer grow it.
 */
import type { Kernel, ShapeId } from '@3db/kernel';

export function cutsNotCleared(kernel: Kernel, target: ShapeId, tool: ShapeId, turns: number): void {
  const inside = kernel as unknown as { get(id: ShapeId): never };
  for (let i = 0; i < turns; i++) {
    const progress = new kernel.oc.Message_ProgressRange();
    const cut = new kernel.oc.BRepAlgoAPI_Cut(inside.get(target), inside.get(tool), progress);
    const made = cut.Shape();
    if (made.IsNull()) throw new Error('the control cut nothing');
    made.delete();
    cut.delete();
    progress.delete();
  }
}
