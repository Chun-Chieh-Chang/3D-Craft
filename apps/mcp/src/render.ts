/**
 * A picture of the part for the agent (ADR 0237, S2), made without a browser or WebGL: the exact hidden-line projection of the drawings
 * (`projectDrawingView`) gives the visible edges, and the shading of ADR 0146 (`rasterizeShade`, a depth buffer) gives the faces. The edges are drawn
 * over the faces, on a white ground, and the whole is a PNG. The same projection makes a drawing's views, so what the agent sees is what a drawing shows.
 */
import { encodeShade, rasterizeShade, type ShadeRaster } from '@3db/drawing';
import { normalizedViewAxes, rightOf, sheetUp, viewVectors, type ViewAxes, type ViewName } from '@3db/model';
import { projectDrawingView, type ViewPart } from '@3db/regen';
import type { Kernel } from '@3db/kernel';
import { AgentError, type CadSession } from './session';

export const RENDER_VIEWS = ['isometric', 'front', 'back', 'top', 'bottom', 'left', 'right'] as const satisfies readonly ViewName[];

export interface RenderOptions {
  view?: (typeof RENDER_VIEWS)[number];
  /** A direction of one's own, instead of a named view: the direction looked along, and which way is up. */
  dir?: [number, number, number];
  up?: [number, number, number];
  /** The longer side of the image in pixels (64–2048). */
  size?: number;
  /** Hidden edges as thin grey lines too. */
  hidden?: boolean;
  /**
   * A close-up: the picture shows a square `width` mm across round the model point `center` (mm), as a drawing's detail view does, instead of the
   * whole part. Both or neither. A small feature of a large part (a needle's point, a thread's run-out) is a few pixels in the whole picture.
   */
  center?: [number, number, number];
  width?: number;
}

export interface RenderResult {
  png: Uint8Array;
  width: number;
  height: number;
  /** The view's own axes: what the picture's right and up are in the model. */
  axes: ViewAxes;
}

const MARGIN = 16;
const EDGE: [number, number, number] = [20, 24, 32];
const HIDDEN: [number, number, number] = [150, 155, 165];

export async function renderView(session: CadSession, options: RenderOptions = {}): Promise<RenderResult> {
  const target = session.shapeForView();
  if (!target) throw new AgentError('the part has no body to show yet');
  const kernel = session.kernelForView;
  try {
    return await renderPlacedView(kernel, [{ shape: target.shape, pose: { position: [0, 0, 0], rotation: [0, 0, 0, 1] }, mirrored: false }], options);
  } finally {
    for (const id of target.made) kernel.release(id);
  }
}

export async function renderPlacedView(kernel: Kernel, parts: readonly ViewPart[], options: RenderOptions = {}): Promise<RenderResult> {
  const size = options.size ?? 800;
  if (!(Number.isInteger(size) && size >= 64 && size <= 2048)) throw new AgentError(`size must be a whole number of pixels from 64 to 2048, not ${size}`);
  let axes: ViewAxes;
  if (options.dir !== undefined || options.up !== undefined) {
    if (options.view !== undefined) throw new AgentError('give either a named view or dir and up, not both');
    const ok = (v: unknown) => Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
    if (!ok(options.dir) || !ok(options.up)) throw new AgentError('dir and up must each be three finite numbers');
    try {
      axes = normalizedViewAxes({ dir: options.dir!, up: options.up! });
    } catch {
      throw new AgentError('dir must not be zero and up must not be parallel to dir');
    }
  } else {
    const view = options.view ?? 'isometric';
    if (!(RENDER_VIEWS as readonly string[]).includes(view)) throw new AgentError(`view must be one of ${RENDER_VIEWS.join(', ')}, not ${JSON.stringify(view)}`);
    axes = normalizedViewAxes(viewVectors(view));
  }

  const zoom = closeUp(options, axes);
  const projection = projectDrawingView(kernel, parts, axes, undefined, true);
  const box = projection.box;
  if (!box || !projection.mesh) throw new AgentError('the model shows nothing from this direction');
  if (zoom) return closeUpPicture(projection, zoom, size, options.hidden === true, axes);
  const span = Math.max(box.max[0] - box.min[0], box.max[1] - box.min[1], 1e-6);
  const raster = rasterizeShade(projection.mesh, (size - 2 * MARGIN) / span);
  if (!raster) throw new AgentError('the model shows no faces from this direction');
  const image = onWhite(raster, MARGIN);
  if (options.hidden) for (const line of projection.hidden) stroke(image, line, HIDDEN, 1);
  for (const line of projection.visible) stroke(image, line, EDGE, 2);
  const shade = await encodeShade(image);
  return { png: shade.png, width: shade.width, height: shade.height, axes };
}

type Window = { min: [number, number]; max: [number, number] };

/** The square window of a close-up in the view's coordinates (x to the right, y up the sheet), or null when none is asked for. */
function closeUp(options: RenderOptions, axes: ViewAxes): Window | null {
  if (options.center === undefined && options.width === undefined) return null;
  const c = options.center;
  if (!(Array.isArray(c) && c.length === 3 && c.every((x) => typeof x === 'number' && Number.isFinite(x)))) throw new AgentError('center must be three finite numbers (a model point in mm), given with width');
  const w = options.width;
  if (!(typeof w === 'number' && Number.isFinite(w) && w > 0)) throw new AgentError('width must be a positive number of mm, given with center');
  const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const x = dot(c, rightOf(axes));
  const y = dot(c, sheetUp(axes));
  return { min: [x - w / 2, y - w / 2], max: [x + w / 2, y + w / 2] };
}

type Mesh = NonNullable<ReturnType<typeof projectDrawingView>['mesh']>;

/** The triangles of `mesh` cut to `win` (each a convex polygon clipped against the four sides, then fanned): points and normals interpolated. */
function clipMesh(mesh: Mesh, win: Window): Mesh {
  type V = { p: [number, number, number]; n: [number, number, number] };
  const P = mesh.positions, N = mesh.normals, I = mesh.indices;
  const positions: number[] = [], normals: number[] = [], indices: number[] = [];
  const lerp = (a: V, b: V, t: number): V => ({ p: [0, 1, 2].map((k) => a.p[k]! + (b.p[k]! - a.p[k]!) * t) as V['p'], n: [0, 1, 2].map((k) => a.n[k]! + (b.n[k]! - a.n[k]!) * t) as V['n'] });
  const sides: [number, number, 1 | -1][] = [[0, win.min[0], 1], [0, win.max[0], -1], [1, win.min[1], 1], [1, win.max[1], -1]];
  for (let k = 0; k < I.length; k += 3) {
    let poly: V[] = [0, 1, 2].map((j) => { const i = I[k + j]! * 3; return { p: [P[i]!, P[i + 1]!, P[i + 2]!], n: [N[i]!, N[i + 1]!, N[i + 2]!] }; });
    const out = poly.every((v) => v.p[0] < win.min[0]) || poly.every((v) => v.p[0] > win.max[0]) || poly.every((v) => v.p[1] < win.min[1]) || poly.every((v) => v.p[1] > win.max[1]);
    if (out) continue;
    for (const [axis, at, sign] of sides) {
      const inside = (v: V) => sign * (v.p[axis]! - at) >= 0;
      const next: V[] = [];
      for (let j = 0; j < poly.length; j++) {
        const a = poly[j]!, b = poly[(j + 1) % poly.length]!;
        if (inside(a)) next.push(a);
        if (inside(a) !== inside(b)) next.push(lerp(a, b, (at - a.p[axis]!) / (b.p[axis]! - a.p[axis]!)));
      }
      poly = next;
      if (poly.length < 3) break;
    }
    if (poly.length < 3) continue;
    const base = positions.length / 3;
    for (const v of poly) { positions.push(...v.p); normals.push(...v.n); }
    for (let j = 1; j + 1 < poly.length; j++) indices.push(base, base + j, base + j + 1);
  }
  return { ...mesh, positions: new Float32Array(positions), normals: new Float32Array(normals), indices: new Uint32Array(indices) } as Mesh;
}

/** A polyline cut to `win`: the pieces inside it (Liang–Barsky on each segment), so that a long line costs nothing outside the close-up. */
function clipLine(line: number[], win: Window): number[][] {
  const pieces: number[][] = [];
  let cur: number[] = [];
  for (let i = 0; i + 3 < line.length; i += 2) {
    const x0 = line[i]!, y0 = line[i + 1]!, dx = line[i + 2]! - x0, dy = line[i + 3]! - y0;
    let t0 = 0, t1 = 1, ok = true;
    for (const [p, q] of [[-dx, x0 - win.min[0]], [dx, win.max[0] - x0], [-dy, y0 - win.min[1]], [dy, win.max[1] - y0]] as const) {
      if (p === 0) { if (q < 0) ok = false; continue; }
      const r = q / p;
      if (p < 0) t0 = Math.max(t0, r); else t1 = Math.min(t1, r);
    }
    if (!ok || t0 > t1) { if (cur.length) pieces.push(cur); cur = []; continue; }
    const a = [x0 + dx * t0, y0 + dy * t0], b = [x0 + dx * t1, y0 + dy * t1];
    if (!cur.length || t0 > 0) { if (cur.length) pieces.push(cur); cur = [...a]; }
    cur.push(...b);
    if (t1 < 1) { pieces.push(cur); cur = []; }
  }
  if (cur.length) pieces.push(cur);
  return pieces;
}

async function closeUpPicture(projection: ReturnType<typeof projectDrawingView>, win: Window, size: number, hidden: boolean, axes: ViewAxes): Promise<RenderResult> {
  const px = (size - 2 * MARGIN) / (win.max[0] - win.min[0]);
  const m = MARGIN / px;
  const outer: Window = { min: [win.min[0] - m, win.min[1] - m], max: [win.max[0] + m, win.max[1] + m] };
  const image: ShadeRaster = { width: size, height: size, px, box: outer, rgba: new Uint8ClampedArray(size * size * 4).fill(255), depth: new Float32Array(0) };
  const raster = rasterizeShade(clipMesh(projection.mesh!, win), px);
  if (raster) {
    // the clipped faces' own raster is put where its box is in the window; its scale may be coarser only past SHADE_MAX_PIXELS, which a window never reaches
    const ox = Math.round((raster.box.min[0] - outer.min[0]) * px), oy = Math.round((outer.max[1] - raster.box.max[1]) * px);
    for (let y = 0; y < raster.height; y++) for (let x = 0; x < raster.width; x++) {
      const s = (y * raster.width + x) * 4, a = raster.rgba[s + 3]! / 255;
      if (a === 0) continue;
      const X = x + ox, Y = y + oy;
      if (X < 0 || Y < 0 || X >= size || Y >= size) continue;
      const d = (Y * size + X) * 4;
      for (let k = 0; k < 3; k++) image.rgba[d + k] = Math.round(raster.rgba[s + k]! * a + 255 * (1 - a));
    }
  }
  if (hidden) for (const line of projection.hidden) for (const piece of clipLine(line, outer)) stroke(image, piece, HIDDEN, 1);
  for (const line of projection.visible) for (const piece of clipLine(line, outer)) stroke(image, piece, EDGE, 2);
  const shade = await encodeShade(image);
  return { png: shade.png, width: shade.width, height: shade.height, axes };
}

/** The raster on a white ground with `m` pixels of margin; the same pixel scale, so the lines map onto it with `raster`'s box and `m`. */
function onWhite(r: ShadeRaster, m: number): ShadeRaster {
  const width = r.width + 2 * m;
  const height = r.height + 2 * m;
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = 0; y < r.height; y++) {
    for (let x = 0; x < r.width; x++) {
      const s = (y * r.width + x) * 4;
      const a = r.rgba[s + 3]! / 255;
      if (a === 0) continue;
      const d = ((y + m) * width + x + m) * 4;
      for (let k = 0; k < 3; k++) rgba[d + k] = Math.round(r.rgba[s + k]! * a + 255 * (1 - a));
    }
  }
  const mm = m / r.px;
  return { width, height, px: r.px, box: { min: [r.box.min[0] - mm, r.box.min[1] - mm], max: [r.box.max[0] + mm, r.box.max[1] + mm] }, rgba, depth: new Float32Array(0) };
}

/** A polyline of the view (x, y in mm, flat pairs) drawn into `image`. */
function stroke(image: ShadeRaster, line: number[], color: [number, number, number], width: number): void {
  const step = 2;
  const toPx = (x: number, y: number): [number, number] => [(x - image.box.min[0]) * image.px, (image.box.max[1] - y) * image.px];
  for (let i = 0; i + step < line.length; i += step) {
    const [x0, y0] = toPx(line[i]!, line[i + 1]!);
    const [x1, y1] = toPx(line[i + step]!, line[i + step + 1]!);
    const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0)));
    for (let k = 0; k <= n; k++) {
      const x = x0 + ((x1 - x0) * k) / n;
      const y = y0 + ((y1 - y0) * k) / n;
      for (let dy = 0; dy < width; dy++) for (let dx = 0; dx < width; dx++) put(image, Math.floor(x - width / 2 + dx + 0.5), Math.floor(y - width / 2 + dy + 0.5), color);
    }
  }
}

function put(image: ShadeRaster, x: number, y: number, c: [number, number, number]): void {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  const i = (y * image.width + x) * 4;
  image.rgba[i] = c[0];
  image.rgba[i + 1] = c[1];
  image.rgba[i + 2] = c[2];
  image.rgba[i + 3] = 255;
}
