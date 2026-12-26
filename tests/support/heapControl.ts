/**
 * What makes the heap grow for certain, for the tests that show their measure sees growth: the same OCCT objects, never freed (ADR 1008 §20). A control that relies on something the
 * library or this program does wrong stops being one when that is put right; it has happened twice.
 */
import type { Kernel, ShapeId } from '@3db/kernel';

/** `delete()` frees nothing in this kernel until the function returned is called: how libcascade was before 3.1.0, for most of its classes. */
export function freesNothing(kernel: Kernel): () => void {
  let base = kernel.oc.gp_Pnt.prototype as object;
  while (!Object.hasOwn(base, 'delete')) base = Object.getPrototypeOf(base) as object; // the class of all handles
  const own = Object.getOwnPropertyDescriptor(base, 'delete')!;
  Object.defineProperty(base, 'delete', { ...own, value: () => {} });
  return () => void Object.defineProperty(base, 'delete', own);
}

/** Cuts of a body by a tool, everything they are made with and of kept. */
export function cutsKept(kernel: Kernel, target: ShapeId, tool: ShapeId, turns: number): void {
  const inside = kernel as unknown as { get(id: ShapeId): never };
  for (let i = 0; i < turns; i++) {
    const cut = new kernel.oc.BRepAlgoAPI_Cut(inside.get(target), inside.get(tool), new kernel.oc.Message_ProgressRange());
    if (cut.Shape().IsNull()) throw new Error('the control cut nothing');
  }
}
