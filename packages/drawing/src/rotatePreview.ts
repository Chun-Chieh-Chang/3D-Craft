/**
 * What an axonometric view looks like while it is being turned by hand (ADR 0280). The exact hidden-line removal takes up to a minute on a hard part, so it is
 * run once, when the pointer lets go; until then the part's triangles and edges are drawn into pixels with a depth buffer, which takes milliseconds. A preview
 * only: seams and silhouettes are not those of the projection that follows.
 */
import { rightOf, sheetUp, type ViewAxes } from '@3db/model';
import { rasterizeShade, type ShadeRaster } from './shade';

/** A part (or an assembly, its parts where they are) as triangles and edge polylines, in model coordinates. */
export interface PreviewMesh {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  edgePoints: Float32Array;
  /** Pairs: the first point of an edge's polyline in `edgePoints` and how many points it has. */
  edgeRanges: Int32Array;
}

/**
 * Several meshes as one. A kernel mesh's `edgeRanges` are triples (first point, count, edge index); the preview keeps the first two.
 */
export function mergePreviewMeshes(meshes: readonly PreviewMesh[]): PreviewMesh {
  const total = (pick: (m: PreviewMesh) => number) => meshes.reduce((n, m) => n + pick(m), 0);
  const out: PreviewMesh = {
    positions: new Float32Array(total((m) => m.positions.length)),
    normals: new Float32Array(total((m) => m.normals.length)),
    indices: new Uint32Array(total((m) => m.indices.length)),
    edgePoints: new Float32Array(total((m) => m.edgePoints.length)),
    edgeRanges: new Int32Array(total((m) => (m.edgeRanges.length / 3) * 2)),
  };
  let v = 0, i = 0, e = 0, r = 0;
  for (const m of meshes) {
    out.positions.set(m.positions, v);
    out.normals.set(m.normals, v);
    for (let k = 0; k < m.indices.length; k++) out.indices[i + k] = m.indices[k]! + v / 3;
    out.edgePoints.set(m.edgePoints, e);
    for (let k = 0; k + 2 < m.edgeRanges.length; k += 3) {
      out.edgeRanges[r++] = m.edgeRanges[k]! + e / 3;
      out.edgeRanges[r++] = m.edgeRanges[k + 1]!;
    }
    v += m.positions.length;
    i += m.indices.length;
    e += m.edgePoints.length;
  }
  return out;
}

const EDGE_INK = [34, 40, 49] as const;

function seen(points: Float32Array, basis: readonly (readonly number[])[]): Float32Array {
  const out = new Float32Array(points.length);
  for (let i = 0; i < points.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const b = basis[k]!;
      out[i + k] = points[i]! * b[0]! + points[i + 1]! * b[1]! + points[i + 2]! * b[2]!;
    }
  }
  return out;
}

/** The width and height (mm, full size) of the mesh seen from these axes: what the image will cover, before it is made. */
export function previewExtent(mesh: PreviewMesh, axes: ViewAxes): [number, number] {
  const right = rightOf(axes);
  const up = sheetUp(axes);
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const P = mesh.positions;
  for (let i = 0; i < P.length; i += 3) {
    const x = P[i]! * right[0] + P[i + 1]! * right[1] + P[i + 2]! * right[2];
    const y = P[i]! * up[0] + P[i + 1]! * up[1] + P[i + 2]! * up[2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxX >= minX ? [maxX - minX, maxY - minY] : [0, 0];
}

/**
 * The mesh seen from `axes` at `px` pixels per millimetre (full size): the faces shaded when `shaded`, left clear otherwise (they still hide what is behind
 * them), and the edges that nothing is in front of. `box` is in the view's coordinates, so the image sits where the projected lines will. Null for an empty mesh.
 */
export function rasterizePreview(mesh: PreviewMesh, axes: ViewAxes, px: number, shaded: boolean): ShadeRaster | null {
  const length = Math.hypot(axes.dir[0], axes.dir[1], axes.dir[2]);
  const basis = [rightOf(axes), sheetUp(axes), axes.dir.map((x) => -x / length)];
  const positions = seen(mesh.positions, basis);
  const raster = rasterizeShade({ positions, normals: seen(mesh.normals, basis), indices: mesh.indices }, px);
  if (!raster) return null;
  const { width: w, height: h, rgba, depth } = raster;
  if (!shaded) rgba.fill(0);
  const edges = seen(mesh.edgePoints, basis);
  const [x0] = raster.box.min;
  const y1 = raster.box.max[1];
  const d = raster.px;
  // an edge lies on the faces beside it: at a pixel's middle those faces may be a little nearer than the edge itself
  const slack = 2 / d;
  const visible = (i: number, j: number, z: number): boolean => {
    let farthest = Infinity;
    for (let v = Math.max(0, j - 1); v <= Math.min(h - 1, j + 1); v++) {
      for (let u = Math.max(0, i - 1); u <= Math.min(w - 1, i + 1); u++) farthest = Math.min(farthest, depth[v * w + u]!);
    }
    return z + slack >= farthest;
  };
  for (let r = 0; r + 1 < mesh.edgeRanges.length; r += 2) {
    const first = mesh.edgeRanges[r]!;
    for (let k = first; k + 1 < first + mesh.edgeRanges[r + 1]!; k++) {
      const a = k * 3;
      const b = a + 3;
      const ax = (edges[a]! - x0) * d, ay = (y1 - edges[a + 1]!) * d;
      const bx = (edges[b]! - x0) * d, by = (y1 - edges[b + 1]!) * d;
      const steps = Math.max(1, Math.ceil(Math.max(Math.abs(bx - ax), Math.abs(by - ay))));
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const i = Math.floor(ax + (bx - ax) * t);
        const j = Math.floor(ay + (by - ay) * t);
        if (i < 0 || j < 0 || i >= w || j >= h) continue;
        if (!visible(i, j, edges[a + 2]! + (edges[b + 2]! - edges[a + 2]!) * t)) continue;
        const p = (j * w + i) * 4;
        rgba[p] = EDGE_INK[0];
        rgba[p + 1] = EDGE_INK[1];
        rgba[p + 2] = EDGE_INK[2];
        rgba[p + 3] = 255;
      }
    }
  }
  return raster;
}
