import { t } from '@3db/i18n';
import { KernelError, type Kernel, type ShapeId, type Topology } from '@3db/kernel';
import { edgeElement, faceElement, measureReport, meshMeasureElement, meshRegions, placePoint, placementRows, vertexElement, type MeasureElement, type MeasureReport, type MeasureTarget, type Vec3 } from '@3db/model';

/**
 * Measures one or two elements (E1.1): each part is put where the assembly has it (before anything is read from it, so every number is in the
 * assembly's frame), the element's facts are read from its topology, and for two the kernel finds the exact shortest distance between them.
 * `shapeOf` gives the part's own shape (null: it is not built); nothing is kept, what is made here is released.
 */
export function measureTargets(
  kernel: Kernel,
  shapeOf: (target: MeasureTarget) => ShapeId | null,
  targets: readonly MeasureTarget[],
  elementsOnly = false,
  meshOf: (target: MeasureTarget) => { positions: ArrayLike<number>; indices: ArrayLike<number> & object } | null = () => null,
): MeasureReport {
  if (targets.length < 1 || (!elementsOnly && targets.length > 2)) throw new KernelError(t('measure.count'));
  const made: ShapeId[] = [];
  const topologyByShape = new Map<ShapeId, Topology>();
  try {
    const subs = targets.map((target) => {
      // a place, not an element: a point is as good as a vertex, wherever the part is
      if (target.point) {
        const at = placePoint(target.pose, target.mirrored, target.point);
        const vertex = kernel.makeVertex(at);
        made.push(vertex);
        return { element: vertexElement({ point: at }), placed: vertex, sub: vertex };
      }
      // a plane or a circle of a reference mesh (ADR 0268): found in the mesh's frame, made as a shape and put where the part is
      if (target.mesh) {
        const mesh = meshOf(target);
        const found = mesh && meshMeasureElement(meshRegions(mesh.positions, mesh.indices), mesh.positions, mesh.indices, target.mesh.ref);
        if (!found) throw new KernelError(t('measure.noElement'));
        const s = found.shape;
        let shape = s.kind === 'circle' ? kernel.makeCircleEdge(s.centre, s.axis, s.radius) : kernel.makeTriangles(s.corners);
        made.push(shape);
        if (target.pose || target.mirrored) {
          shape = kernel.transformed(shape, placementRows(target.pose ?? { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, target.mirrored));
          made.push(shape);
        }
        return { element: placeElement(found.element, target), placed: shape, sub: shape };
      }
      const base = shapeOf(target);
      if (base === null) throw new KernelError(t('measure.noElement'));
      let placed = base;
      if (target.pose || target.mirrored) {
        placed = kernel.transformed(base, placementRows(target.pose ?? { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, target.mirrored));
        made.push(placed);
      }
      const topology = topologyByShape.get(placed) ?? kernel.topology(placed);
      topologyByShape.set(placed, topology);
      const element: MeasureElement | null =
        target.kind === 'face' ? (topology.faces[target.index] ? faceElement(topology.faces[target.index]!) : null) : target.kind === 'edge' ? (topology.edges[target.index] ? edgeElement(topology.edges[target.index]!) : null) : topology.vertices[target.index] ? vertexElement(topology.vertices[target.index]!) : null;
      if (!element) throw new KernelError(t('measure.noElement'));
      return { element, placed, sub: null as ShapeId | null };
    });
    let distance = null;
    if (!elementsOnly && subs.length === 2) {
      const [a, b] = subs.map((s, i) => {
        if (s.sub !== null) return s.sub; // a point is its own shape
        const sub = kernel.subShape(s.placed, targets[i]!.kind, targets[i]!.index);
        made.push(sub);
        return sub;
      });
      distance = kernel.distance(a!, b!);
    }
    return measureReport(
      subs.map((s) => s.element),
      distance,
    );
  } finally {
    for (const id of made) kernel.release(id);
  }
}

/** An element found in a part's own frame, put where the part is: its places moved, its directions turned (sizes stay). */
function placeElement(e: MeasureElement, target: MeasureTarget): MeasureElement {
  if (!target.pose && !target.mirrored) return e;
  const at = (p: Vec3) => placePoint(target.pose, target.mirrored, p);
  const zero = at([0, 0, 0]);
  const turn = (d: Vec3): Vec3 => {
    const q = at(d);
    return [q[0] - zero[0], q[1] - zero[1], q[2] - zero[2]];
  };
  return { ...e, point: at(e.point), direction: e.direction && turn(e.direction), round: e.round && { ...e.round, centre: at(e.round.centre), axis: e.round.axis && turn(e.round.axis) } };
}
