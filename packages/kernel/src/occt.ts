import { createInstance, type OpenCascadeInstance, type TopoDS_Shape } from 'libcascade/single/init';

import { rethrowTrap } from './types';

export type OC = OpenCascadeInstance;

export interface LoadOptions {
  /** URL of the libcascade single-threaded WASM (browser builds pass the bundler URL; Node resolves it itself). */
  wasmUrl?: string;
}

export async function loadOcct(options: LoadOptions = {}): Promise<OC> {
  const quiet = () => {};
  return createInstance({
    print: quiet,
    printErr: quiet,
    ...(options.wasmUrl ? { locateFile: () => options.wasmUrl! } : {}),
  });
}

/**
 * Lets go of what an object holds, before it is deleted. Until libcascade 3.1.0 `delete` freed nothing of most classes, and this is what kept the heap down (ADR 1008 §18, §20); it
 * frees them now, and this only does it a moment earlier. A boolean
 * operation (BRepAlgoAPI_*, BOPAlgo_*: whatever has a fuzzy value) is cleared, 13 MiB for each cut of a thread; a shape is made null; a hidden-line removal
 * (HLRBRep_Algo) has its shapes removed, 44 KiB for each view of a box (§19). What was taken from the object before (the shape an operation made, a face of a
 * shape) holds its own share and stays.
 */
export function letGo(obj: object): void {
  const o = obj as { FuzzyValue?: unknown; Clear?: () => void; ShapeType?: unknown; Nullify?: () => void; Hide?: unknown; NbShapes?: () => number; Remove?: (i: number) => void };
  if (typeof o.FuzzyValue === 'function' && typeof o.Clear === 'function') o.Clear();
  else if (typeof o.ShapeType === 'function' && typeof o.Nullify === 'function') o.Nullify();
  else if (typeof o.Hide === 'function' && typeof o.NbShapes === 'function' && typeof o.Remove === 'function') for (let i = o.NbShapes(); i > 0; i--) o.Remove(i);
}

/** Owns temporary WASM objects and deletes them together (embind objects are not garbage collected). */
export class Arena {
  private items: { delete(): void }[] = [];

  own<T extends { delete(): void }>(obj: T): T {
    this.items.push(obj);
    return obj;
  }

  dispose(): void {
    for (let i = this.items.length - 1; i >= 0; i--) {
      try {
        letGo(this.items[i]!);
      } catch (e) {
        rethrowTrap(e);
        // already deleted, which `delete` says too
      }
      try {
        this.items[i]!.delete();
      } catch (e) {
        rethrowTrap(e);
        // already deleted
      }
    }
    this.items = [];
  }
}

/**
 * Indexed set of sub-shapes (TopExp::MapShapes into TopTools_IndexedMapOfShape): first-occurrence
 * explorer order, identity by TShape + location with orientation ignored.
 */
export class ShapeIndex {
  readonly keys: TopoDS_Shape[] = [];

  private constructor(private readonly map: InstanceType<OC['NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher']>) {}

  static of(oc: OC, shape: TopoDS_Shape, type: string, arena: Arena): ShapeIndex {
    const map = arena.own(new oc.NCollection_IndexedMap_TopoDS_Shape_TopTools_ShapeMapHasher());
    oc.TopExp.MapShapes(shape, type as never, map);
    const index = new ShapeIndex(map);
    for (let i = 1; i <= map.Extent(); i++) index.keys.push(map.FindKey(i));
    // the keys go with the arena too, whether or not the caller disposes of the index before
    arena.own({ delete: () => index.dispose() });
    return index;
  }

  /** 0-based index, or -1 when absent. */
  indexOf(s: TopoDS_Shape): number {
    return this.map.FindIndex(s) - 1;
  }

  get size(): number {
    return this.keys.length;
  }

  dispose(): void {
    for (const k of this.keys) k.delete();
    this.keys.length = 0;
  }
}
