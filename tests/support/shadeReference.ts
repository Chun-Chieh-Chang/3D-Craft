/**
 * rasterizeShade as it was before it was made faster (ADR 1008 §11), kept as the truth its answers are compared with: every pixel of a triangle's box is looked
 * at, and every pixel is coloured as it is drawn. Do not make it faster.
 */
import { SHADE_COLOR, SHADE_MAX_PIXELS, type ShadeMesh, type ShadeRaster } from '@3db/drawing';

const L = (() => {
  const v = [-0.35, 0.45, 1];
  const n = Math.hypot(v[0]!, v[1]!, v[2]!);
  return [v[0]! / n, v[1]! / n, v[2]! / n] as const;
})();
const H = (() => {
  const v = [L[0], L[1], L[2] + 1];
  const n = Math.hypot(v[0]!, v[1]!, v[2]!);
  return [v[0]! / n, v[1]! / n, v[2]! / n] as const;
})();

export function referenceShade(mesh: ShadeMesh, px: number, color: readonly [number, number, number] = SHADE_COLOR): ShadeRaster | null {
  if (!(typeof px === 'number' && Number.isFinite(px) && px > 0)) throw new Error(`rasterizeShade: pixels per mm must be a positive number, not ${String(px)}`);
  const P = mesh.positions;
  const N = mesh.normals;
  const I = mesh.indices;
  if (I.length % 3 !== 0 || P.length % 3 !== 0 || N.length !== P.length) throw new Error('rasterizeShade: a mesh is triangles of points with a normal each');
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let k = 0; k < I.length; k++) {
    const i = I[k]! * 3;
    const x = P[i]!;
    const y = P[i + 1]!;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(P[i + 2]!)) throw new Error('rasterizeShade: a point of the mesh is not a number');
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!(maxX >= minX && maxY >= minY)) return null;
  // one pixel of margin round the faces; coarser when it would be too many
  const sizeAt = (d: number) => [Math.ceil((maxX - minX) * d) + 2, Math.ceil((maxY - minY) * d) + 2] as const;
  let d = px;
  let [w, h] = sizeAt(d);
  if (w * h > SHADE_MAX_PIXELS) {
    d *= Math.sqrt(SHADE_MAX_PIXELS / (w * h));
    [w, h] = sizeAt(d);
    while (w * h > SHADE_MAX_PIXELS) {
      d *= 0.99;
      [w, h] = sizeAt(d);
    }
  }
  const x0 = minX - 1 / d;
  const y1 = minY - 1 / d + h / d;
  const rgba = new Uint8ClampedArray(w * h * 4);
  const depth = new Float32Array(w * h).fill(-Infinity);
  const sx = new Float64Array(3);
  const sy = new Float64Array(3);
  const sz = new Float64Array(3);
  const vi = [0, 0, 0];
  for (let t = 0; t + 2 < I.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const i = I[t + k]! * 3;
      vi[k] = i;
      sx[k] = (P[i]! - x0) * d;
      sy[k] = (y1 - P[i + 1]!) * d;
      sz[k] = P[i + 2]!;
    }
    // twice the area, in pixels: an edge-on triangle covers nothing
    const area = (sx[1]! - sx[0]!) * (sy[2]! - sy[0]!) - (sx[2]! - sx[0]!) * (sy[1]! - sy[0]!);
    if (Math.abs(area) < 1e-12) continue;
    const i0 = Math.max(0, Math.floor(Math.min(sx[0]!, sx[1]!, sx[2]!)));
    const i1 = Math.min(w - 1, Math.ceil(Math.max(sx[0]!, sx[1]!, sx[2]!)));
    const j0 = Math.max(0, Math.floor(Math.min(sy[0]!, sy[1]!, sy[2]!)));
    const j1 = Math.min(h - 1, Math.ceil(Math.max(sy[0]!, sy[1]!, sy[2]!)));
    const inv = 1 / area;
    for (let j = j0; j <= j1; j++) {
      const py = j + 0.5;
      for (let i = i0; i <= i1; i++) {
        const pxc = i + 0.5;
        // barycentric weights of the pixel's middle; a little past the edges, so that two triangles that share one leave no gap between them
        const b0 = ((sx[1]! - pxc) * (sy[2]! - py) - (sx[2]! - pxc) * (sy[1]! - py)) * inv;
        const b1 = ((sx[2]! - pxc) * (sy[0]! - py) - (sx[0]! - pxc) * (sy[2]! - py)) * inv;
        const b2 = 1 - b0 - b1;
        if (b0 < -1e-6 || b1 < -1e-6 || b2 < -1e-6) continue;
        const z = b0 * sz[0]! + b1 * sz[1]! + b2 * sz[2]!;
        const p = j * w + i;
        if (!(z > depth[p]!)) continue;
        depth[p] = z;
        let nx = b0 * N[vi[0]!]! + b1 * N[vi[1]!]! + b2 * N[vi[2]!]!;
        let ny = b0 * N[vi[0]! + 1]! + b1 * N[vi[1]! + 1]! + b2 * N[vi[2]! + 1]!;
        let nz = b0 * N[vi[0]! + 2]! + b1 * N[vi[1]! + 2]! + b2 * N[vi[2]! + 2]!;
        const nl = Math.hypot(nx, ny, nz) || 1;
        nx /= nl;
        ny /= nl;
        nz /= nl;
        if (nz < 0) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        const diffuse = Math.max(0, nx * L[0] + ny * L[1] + nz * L[2]);
        const spec = Math.pow(Math.max(0, nx * H[0] + ny * H[1] + nz * H[2]), 24) * 0.18;
        const lit = 0.38 + 0.62 * diffuse;
        rgba[p * 4] = Math.round((color[0] * lit + spec) * 255);
        rgba[p * 4 + 1] = Math.round((color[1] * lit + spec) * 255);
        rgba[p * 4 + 2] = Math.round((color[2] * lit + spec) * 255);
        rgba[p * 4 + 3] = 255;
      }
    }
  }
  return { width: w, height: h, px: d, box: { min: [x0, y1 - h / d], max: [x0 + w / d, y1] }, rgba, depth };
}
