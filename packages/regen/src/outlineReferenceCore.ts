/**
 * Isomorphic outline-reference contract shared by the MCP tools and the Web upload panel (P4).
 * Byte decoders and file I/O stay in the host app; this module owns the contour extraction,
 * calibration, validation and selection rules so both surfaces produce the same reference.
 */
import { closeContour, contourLength, MAX_OUTLINE_COORDINATE, MAX_OUTLINE_SAMPLES, simplifyClosedContour, type Point2 } from './outlineMath';

export interface RgbaImage {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface PixelCrop {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface OutlineCandidate {
  id: string;
  pixel: Point2[];
  model: Point2[] | null;
  bbox: { min: Point2; max: Point2 };
  pixelLength: number;
  pixelArea: number;
}

export interface PixelModelPoint {
  pixel: Point2;
  model: Point2;
}

export interface OutlineCalibration {
  scale: number;
  rotation: number;
  reflection: boolean;
  translation: Point2;
  maxResidual: number;
  correspondences: PixelModelPoint[];
}

export type OutlineReferenceStatus = 'needs_review' | 'confirmed';

export interface OutlineReference {
  version: 1;
  source: { sha256: string; width: number; height: number; name?: string };
  crop: PixelCrop | null;
  extraction: { threshold: number; invert: boolean; simplifyTolerance: number; minAreaPx: number; minPerimeterPx: number };
  candidates: OutlineCandidate[];
  calibration: OutlineCalibration | null;
  selectedCandidateIds: string[];
  status: OutlineReferenceStatus;
}

export interface OutlineExtractionOptions {
  crop?: PixelCrop;
  invert?: boolean;
  simplifyTolerance?: number;
  minAreaPx?: number;
  minPerimeterPx?: number;
  maxCandidates?: number;
  sourceName?: string;
  /** 1-based page number for multi-page PDF references (default 1). */
  page?: number;
  /** Minimum effective PDF stroke width in points; skips thinner hatch/dimension paths when set. */
  minLineWidth?: number;
}

export const MAX_OUTLINE_CANDIDATES = 64;
export const MAX_OUTLINE_CORRESPONDENCES = 64;
const MAX_CANDIDATE_POINTS = 1_000_000;
const MAX_PDF_OPS = 200_000;
const MAX_PDF_PATH_POINTS = 1_000_000;
const PDF_STITCH_TOL = 0.25;

/** Strictly validates an optional 1-based PDF page number without rounding or clamping. */
export function validatePdfPage(page: number | undefined, numPages: number): number {
  if (!Number.isInteger(numPages) || numPages < 1) throw new Error('PDF has no pages');
  if (page === undefined) return 1;
  if (!Number.isInteger(page) || page < 1 || page > numPages) {
    throw new Error(`PDF page ${String(page)} is out of range (1..${numPages})`);
  }
  return page;
}

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY_MATRIX: Matrix = [1, 0, 0, 1, 0, 0];
const applyMatrix = (m: Matrix, x: number, y: number): Point2 => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
const multiplyMatrix = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

export interface PdfOperatorCodes {
  save: number;
  restore: number;
  transform: number;
  constructPath: number;
  setLineWidth?: number;
}

export interface PdfOperatorList {
  fnArray: ArrayLike<number>;
  argsArray: ArrayLike<unknown>;
}

/** Stitches open CAD vector segments/curves whose endpoints meet within `tol` into closed loops. */
function stitchOpenPaths(openPaths: readonly Point2[][], tol: number, maxPoints: number, usedPoints: number): Point2[][] {
  if (openPaths.length < 2) return [];
  const tolSq = tol * tol;
  const grid = new Map<string, number[]>();
  const coords: Point2[] = [];
  const cellOf = (x: number, y: number): [number, number] => [Math.floor(x / tol), Math.floor(y / tol)];
  const keyOf = (cx: number, cy: number) => `${cx},${cy}`;
  const vertexOf = (pt: Point2): number => {
    const [cx, cy] = cellOf(pt[0], pt[1]);
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const bucket = grid.get(keyOf(cx + dx, cy + dy));
        if (!bucket) continue;
        for (const id of bucket) {
          const v = coords[id]!;
          const ddx = v[0] - pt[0];
          const ddy = v[1] - pt[1];
          if (ddx * ddx + ddy * ddy <= tolSq) return id;
        }
      }
    }
    const id = coords.length;
    coords.push(pt);
    const key = keyOf(cx, cy);
    const bucket = grid.get(key);
    if (bucket) bucket.push(id);
    else grid.set(key, [id]);
    return id;
  };

  interface Edge { u: number; v: number; pts: Point2[]; alive: boolean }
  const edges: Edge[] = [];
  const adj: number[][] = [];
  const ensureAdj = (id: number) => { while (adj.length <= id) adj.push([]); };

  for (const pts of openPaths) {
    if (pts.length < 2) continue;
    const u = vertexOf(pts[0]!);
    const v = vertexOf(pts[pts.length - 1]!);
    if (u === v) continue;
    ensureAdj(Math.max(u, v));
    const eid = edges.length;
    edges.push({ u, v, pts, alive: true });
    adj[u]!.push(eid);
    adj[v]!.push(eid);
  }
  if (edges.length < 2) return [];

  // Strip degree-1 dangling vertices (dimension lines, leaders, centerlines) in O(V+E).
  const deg = adj.map((list) => list.length);
  const queue: number[] = [];
  for (let v = 0; v < deg.length; v++) if (deg[v] === 1) queue.push(v);
  for (let head = 0; head < queue.length; head++) {
    const v = queue[head]!;
    if (deg[v] !== 1) continue;
    for (const eid of adj[v]!) {
      const e = edges[eid]!;
      if (!e.alive) continue;
      e.alive = false;
      const other = e.u === v ? e.v : e.u;
      deg[v]!--;
      deg[other]!--;
      if (deg[other] === 1) queue.push(other);
    }
  }

  const loops: Point2[][] = [];
  let totalPoints = usedPoints;

  for (let startEid = 0; startEid < edges.length; startEid++) {
    const first = edges[startEid]!;
    if (!first.alive) continue;
    first.alive = false;
    const walkEdges: { eid: number; forward: boolean }[] = [{ eid: startEid, forward: true }];
    const walkVerts: number[] = [first.u, first.v];
    const seenAt = new Map<number, number>([[first.u, 0], [first.v, 1]]);
    let curr = first.v;

    for (;;) {
      let nextEid = -1;
      for (const eid of adj[curr]!) {
        if (edges[eid]!.alive) { nextEid = eid; break; }
      }
      if (nextEid < 0) break;
      const e = edges[nextEid]!;
      e.alive = false;
      const forward = e.u === curr;
      const nextVert = forward ? e.v : e.u;
      walkEdges.push({ eid: nextEid, forward });

      const loopStart = seenAt.get(nextVert);
      if (loopStart !== undefined) {
        const cycle = walkEdges.slice(loopStart);
        const poly: Point2[] = [];
        for (const step of cycle) {
          const seg = edges[step.eid]!.pts;
          if (step.forward) {
            for (let k = poly.length === 0 ? 0 : 1; k < seg.length; k++) poly.push(seg[k]!);
          } else {
            for (let k = poly.length === 0 ? seg.length - 1 : seg.length - 2; k >= 0; k--) poly.push(seg[k]!);
          }
        }
        if (poly.length >= 3) {
          totalPoints += poly.length;
          if (totalPoints > maxPoints) throw new Error('PDF path point budget exceeded');
          const closed = closeContour(poly);
          if (new Set(closed.slice(0, -1).map(([x, y]) => `${x},${y}`)).size >= 3) loops.push(closed);
        }
        break;
      }
      seenAt.set(nextVert, walkVerts.length);
      walkVerts.push(nextVert);
      curr = nextVert;
    }
  }

  return loops;
}

/** Turns pdfjs path operators into closed contours in a bounded pseudo-raster. The host owns pdfjs and the page box. */
export function pdfVectorContours(
  operations: PdfOperatorList,
  ops: PdfOperatorCodes,
  view: readonly [number, number, number, number],
  scale: number,
  minLineWidth?: number,
): Point2[][] {
  const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = view;
  if (![x0, y0, x1, y1, scale].every(Number.isFinite) || x1 <= x0 || y1 <= y0 || !(scale > 0)) throw new Error('invalid PDF vector view');
  if (minLineWidth !== undefined && !(Number.isFinite(minLineWidth) && minLineWidth > 0)) throw new Error('minLineWidth must be a positive finite number');
  if (operations.fnArray.length > MAX_PDF_OPS) throw new Error('PDF has too many drawing operations');
  const contours: Point2[][] = [];
  const openPaths: Point2[][] = [];
  const stack: { matrix: Matrix; lineWidth: number }[] = [];
  let matrix: Matrix = IDENTITY_MATRIX;
  let lineWidth = 1;
  let points = 0;
  const pixel = (x: number, y: number): Point2 => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('invalid PDF path coordinate');
    const [tx, ty] = applyMatrix(matrix, x, y);
    return [(tx - x0) * scale, (y1 - ty) * scale];
  };
  const push = (path: Point2[], explicitClose: boolean) => {
    if (path.length < 2) return;
    points += path.length;
    if (points > MAX_PDF_PATH_POINTS) throw new Error('PDF path point budget exceeded');
    const first = path[0]!;
    const last = path[path.length - 1]!;
    const alreadyClosed = (first[0] - last[0]) ** 2 + (first[1] - last[1]) ** 2 <= PDF_STITCH_TOL * PDF_STITCH_TOL;
    if (explicitClose || alreadyClosed) {
      if (path.length < 3) return;
      const closed = closeContour(path);
      if (new Set(closed.slice(0, -1).map(([x, y]) => `${x},${y}`)).size >= 3) contours.push(closed);
    } else {
      openPaths.push(path);
    }
  };
  const samples = (from: Point2, c1: Point2, c2: Point2 | null, to: Point2, parts: number): Point2[] => {
    const out: Point2[] = [];
    for (let i = 1; i <= parts; i++) {
      const t = i / parts;
      const u = 1 - t;
      if (c2) out.push([
        u ** 3 * from[0] + 3 * u * u * t * c1[0] + 3 * u * t * t * c2[0] + t ** 3 * to[0],
        u ** 3 * from[1] + 3 * u * u * t * c1[1] + 3 * u * t * t * c2[1] + t ** 3 * to[1],
      ]);
      else out.push([u * u * from[0] + 2 * u * t * c1[0] + t * t * to[0], u * u * from[1] + 2 * u * t * c1[1] + t * t * to[1]]);
    }
    return out;
  };
  for (let index = 0; index < operations.fnArray.length; index++) {
    const op = operations.fnArray[index]!;
    const args = (operations.argsArray[index] ?? []) as readonly unknown[];
    if (op === ops.save) stack.push({ matrix, lineWidth });
    else if (op === ops.restore) {
      const previous = stack.pop();
      if (!previous) throw new Error('unbalanced PDF graphics state');
      matrix = previous.matrix;
      lineWidth = previous.lineWidth;
    } else if (op === ops.transform) {
      const [a, b, c, d, e, f] = args as number[];
      if (![a, b, c, d, e, f].every(Number.isFinite)) throw new Error('invalid PDF transform');
      matrix = multiplyMatrix(matrix, [a!, b!, c!, d!, e!, f!]);
    } else if (ops.setLineWidth !== undefined && op === ops.setLineWidth) {
      const w = args[0] as number;
      if (Number.isFinite(w) && w >= 0) lineWidth = w;
    } else if (op === ops.constructPath) {
      if (minLineWidth !== undefined) {
        const ctmScale = Math.sqrt(Math.abs(matrix[0] * matrix[3] - matrix[1] * matrix[2]));
        if (lineWidth * ctmScale + 1e-6 < minLineWidth) continue;
      }
      const raw = args[1];
      const chunks = raw instanceof Float32Array ? [raw] : Array.isArray(raw) ? raw.filter((chunk): chunk is Float32Array => chunk instanceof Float32Array) : [];
      if (chunks.length === 0) throw new Error('invalid PDF vector path');
      for (const data of chunks) {
        let path: Point2[] = [];
        for (let i = 0; i < data.length;) {
          const instruction = data[i++]!;
          if (instruction === 0) {
            push(path, false);
            path = [pixel(data[i++]!, data[i++]!)];
          } else if (instruction === 1) path.push(pixel(data[i++]!, data[i++]!));
          else if (instruction === 2) {
            const c1 = pixel(data[i++]!, data[i++]!);
            const c2 = pixel(data[i++]!, data[i++]!);
            const to = pixel(data[i++]!, data[i++]!);
            path.push(...samples(path.at(-1) ?? c1, c1, c2, to, 16));
          } else if (instruction === 3) {
            const c1 = pixel(data[i++]!, data[i++]!);
            const to = pixel(data[i++]!, data[i++]!);
            path.push(...samples(path.at(-1) ?? c1, c1, null, to, 12));
          } else if (instruction === 4) {
            push(path, true);
            path = [];
          } else throw new Error('unrecognised PDF vector path instruction');
        }
        push(path, false);
      }
    }
  }
  const stitched = stitchOpenPaths(openPaths, PDF_STITCH_TOL, MAX_PDF_PATH_POINTS, points);
  if (stitched.length > 0) contours.push(...stitched);
  return contours;
}

interface ExtractionSettings {
  threshold: number;
  invert: boolean;
  simplifyTolerance: number;
  minAreaPx: number;
  minPerimeterPx: number;
  maxCandidates: number;
}

function sha256Of(value: string): string {
  if (!/^[0-9a-f]{64}$/.test(value)) throw new Error('reference SHA-256 must be 64 lower-case hex digits');
  return value;
}

function extractionSettings(options: OutlineExtractionOptions, threshold: number, invert: boolean, defaultSimplifyTolerance: number): ExtractionSettings {
  const settings = {
    threshold,
    invert,
    simplifyTolerance: options.simplifyTolerance ?? defaultSimplifyTolerance,
    minAreaPx: options.minAreaPx ?? 32,
    minPerimeterPx: options.minPerimeterPx ?? 24,
    maxCandidates: options.maxCandidates ?? 12,
  };
  for (const value of [settings.simplifyTolerance, settings.minAreaPx, settings.minPerimeterPx, settings.maxCandidates]) if (!(Number.isFinite(value) && value >= 0)) throw new Error('outline extraction options must be finite and non-negative');
  if (settings.minAreaPx <= 0 || settings.minPerimeterPx <= 0 || settings.maxCandidates <= 0) throw new Error('area, perimeter and candidate limits must be positive');
  if (!Number.isInteger(settings.maxCandidates) || settings.maxCandidates > MAX_OUTLINE_CANDIDATES) throw new Error(`candidate limit must be an integer from 1 to ${MAX_OUTLINE_CANDIDATES}`);
  return settings;
}

function validateCrop(crop: PixelCrop, width: number, height: number): void {
  for (const [name, value] of Object.entries(crop)) if (!Number.isInteger(value) || value < 0) throw new Error(`crop ${name} must be a non-negative integer`);
  if (crop.width <= 0 || crop.height <= 0 || crop.x + crop.width > width || crop.y + crop.height > height) throw new Error('crop is outside the image');
}

export function cropImage(image: RgbaImage, crop: PixelCrop): RgbaImage {
  validateCrop(crop, image.width, image.height);
  const rgba = new Uint8ClampedArray(crop.width * crop.height * 4);
  for (let y = 0; y < crop.height; y++) {
    const source = ((crop.y + y) * image.width + crop.x) * 4;
    rgba.set(image.rgba.subarray(source, source + crop.width * 4), y * crop.width * 4);
  }
  return { width: crop.width, height: crop.height, rgba };
}

function otsuThreshold(histogram: number[], total: number): number {
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * histogram[i]!;
  let background = 0;
  let backgroundSum = 0;
  let best = -1;
  let threshold = 128;
  for (let i = 0; i < 256; i++) {
    background += histogram[i]!;
    if (background === 0) continue;
    const foreground = total - background;
    if (foreground === 0) break;
    backgroundSum += i * histogram[i]!;
    const meanBackground = backgroundSum / background;
    const meanForeground = (sum - backgroundSum) / foreground;
    const between = background * foreground * (meanBackground - meanForeground) ** 2;
    if (between > best) {
      best = between;
      threshold = i;
    }
  }
  return threshold;
}

function polygonArea(points: readonly Point2[]): number {
  let area = 0;
  for (let i = 1; i < points.length; i++) area += points[i - 1]![0] * points[i]![1] - points[i]![0] * points[i - 1]![1];
  return Math.abs(area / 2);
}

function polygonBounds(points: readonly Point2[]): { min: Point2; max: Point2 } {
  const min: Point2 = [Infinity, Infinity];
  const max: Point2 = [-Infinity, -Infinity];
  for (const [x, y] of points) {
    min[0] = Math.min(min[0], x);
    min[1] = Math.min(min[1], y);
    max[0] = Math.max(max[0], x);
    max[1] = Math.max(max[1], y);
  }
  return { min, max };
}

const NEIGHBORS: readonly Point2[] = [[-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0], [1, 1], [0, 1], [-1, 1]];

function luminanceAt(rgba: Uint8ClampedArray, offset: number): number {
  const alpha = rgba[offset + 3]! / 255;
  const luminance = 0.2126 * rgba[offset]! + 0.7152 * rgba[offset + 1]! + 0.0722 * rgba[offset + 2]!;
  return Math.round(luminance * alpha + 255 * (1 - alpha));
}

function traceOuterBoundary(mask: Uint8Array, width: number, height: number, start: Point2, maxSteps: number): Point2[] | null {
  const at = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1;
  let current = start;
  let backtrack: Point2 = [start[0] - 1, start[1]];
  const contour: Point2[] = [];
  for (let steps = 0; steps < maxSteps; steps++) {
    if (contour.length >= MAX_OUTLINE_SAMPLES) return null;
    contour.push([...current]);
    const dx = backtrack[0] - current[0];
    const dy = backtrack[1] - current[1];
    let direction = NEIGHBORS.findIndex((n) => n[0] === dx && n[1] === dy);
    if (direction < 0) direction = 0;
    let next: Point2 | null = null;
    for (let step = 1; step <= 8; step++) {
      const n = NEIGHBORS[(direction + step) % 8]!;
      const candidate: Point2 = [current[0] + n[0], current[1] + n[1]];
      if (at(candidate[0], candidate[1])) {
        next = candidate;
        break;
      }
    }
    if (!next) break;
    if (next[0] === start[0] && next[1] === start[1] && contour.length >= 3) {
      contour.push([...start]);
      return contour;
    }
    backtrack = current;
    current = next;
  }
  return [];
}

function candidatesFromMask(mask: Uint8Array, width: number, height: number, options: ExtractionSettings, crop: PixelCrop | null): OutlineCandidate[] {
  const seen = new Uint8Array(mask.length);
  const stack: number[] = [];
  const components: { area: number; start: number }[] = [];
  for (let start = 0; start < mask.length; start++) {
    if (mask[start] !== 1 || seen[start] === 1) continue;
    stack.push(start);
    seen[start] = 1;
    let area = 0;
    while (stack.length) {
      const index = stack.pop()!;
      const x = index % width;
      const y = Math.floor(index / width);
      area++;
      for (const [dx, dy] of NEIGHBORS) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (mask[next] === 1 && seen[next] === 0) { seen[next] = 1; stack.push(next); }
      }
    }
    if (area >= options.minAreaPx) components.push({ area, start });
  }
  const candidates: OutlineCandidate[] = [];
  for (const component of components.sort((a, b) => b.area - a.area || a.start - b.start).slice(0, options.maxCandidates)) {
    const raw = traceOuterBoundary(mask, width, height, [component.start % width, Math.floor(component.start / width)], Math.min(component.area * 8, MAX_OUTLINE_SAMPLES + 1));
    if (raw === null) throw new Error('outline candidate point budget exceeded');
    if (raw.length < 4) continue;
    const pixelLength = contourLength(raw);
    if (pixelLength < options.minPerimeterPx) continue;
    const local = simplifyClosedContour(raw, options.simplifyTolerance, MAX_OUTLINE_SAMPLES);
    const distinct = new Set(local.slice(0, -1).map(([x, y]) => `${x},${y}`));
    if (distinct.size < 3) continue;
    const simplifiedLength = contourLength(local);
    const simplifiedArea = polygonArea(local);
    if (simplifiedLength <= 0 || simplifiedArea <= 0 || simplifiedLength < options.minPerimeterPx || simplifiedArea < options.minAreaPx) continue;
    const pixel = local.map(([x, y]) => [x + (crop?.x ?? 0), y + (crop?.y ?? 0)] as Point2);
    candidates.push({ id: `candidate-${candidates.length + 1}`, pixel, model: null, bbox: polygonBounds(pixel), pixelLength: simplifiedLength, pixelArea: simplifiedArea });
  }
  return candidates;
}

function referenceOf(
  sha256: string,
  width: number,
  height: number,
  crop: PixelCrop | null,
  extraction: ExtractionSettings,
  candidates: OutlineCandidate[],
  options: OutlineExtractionOptions,
): OutlineReference {
  return {
    version: 1,
    source: { sha256: sha256Of(sha256), width, height, ...(options.sourceName ? { name: options.sourceName } : {}) },
    crop,
    extraction: {
      threshold: extraction.threshold,
      invert: extraction.invert,
      simplifyTolerance: extraction.simplifyTolerance,
      minAreaPx: extraction.minAreaPx,
      minPerimeterPx: extraction.minPerimeterPx,
    },
    candidates,
    calibration: null,
    selectedCandidateIds: [],
    status: 'needs_review',
  };
}

/** Makes a reference from decoded raster bytes. The host supplies the hash so no crypto API leaks into this package. */
export function extractOutlineFromImage(image: RgbaImage, options: OutlineExtractionOptions, sha256: string): OutlineReference {
  if (!(Number.isInteger(image.width) && image.width > 0 && Number.isInteger(image.height) && image.height > 0)) throw new Error('invalid reference image dimensions');
  if (image.rgba.length !== image.width * image.height * 4) throw new Error('reference image pixel length does not match its dimensions');
  if ((options.crop && options.crop.x + options.crop.width > image.width) || (options.crop && options.crop.y + options.crop.height > image.height)) throw new Error('crop is outside the image');
  const cropped = options.crop ? cropImage(image, options.crop) : image;
  const histogram = new Array<number>(256).fill(0);
  for (let i = 0; i < cropped.rgba.length; i += 4) histogram[luminanceAt(cropped.rgba, i)]!++;
  const threshold = otsuThreshold(histogram, cropped.width * cropped.height);
  const darkCount = histogram.slice(0, threshold + 1).reduce((sum, count) => sum + count, 0);
  const invert = options.invert ?? darkCount > cropped.width * cropped.height / 2;
  const mask = new Uint8Array(cropped.width * cropped.height);
  for (let i = 0; i < mask.length; i++) {
    const luminance = luminanceAt(cropped.rgba, i * 4);
    mask[i] = (invert ? luminance > threshold : luminance <= threshold) ? 1 : 0;
  }
  const settings = extractionSettings(options, threshold, invert, 1);
  const candidates = candidatesFromMask(mask, cropped.width, cropped.height, settings, options.crop ?? null);
  return referenceOf(sha256, image.width, image.height, options.crop ?? null, settings, candidates, options);
}

/** Makes a reference from vector paths already simplified by the host PDF decoder. */
export function extractOutlineFromPaths(contours: readonly Point2[][], width: number, height: number, options: OutlineExtractionOptions, sha256: string): OutlineReference {
  if (!(Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0)) throw new Error('invalid reference dimensions');
  const crop = options.crop ?? null;
  if (crop) validateCrop(crop, width, height);
  const settings = extractionSettings(options, 0, false, 0.5);
  const inCrop = (contour: readonly Point2[]): boolean => {
    if (!crop) return true;
    const b = polygonBounds(contour);
    return b.min[0] >= crop.x && b.max[0] <= crop.x + crop.width && b.min[1] >= crop.y && b.max[1] <= crop.y + crop.height;
  };
  const candidates: OutlineCandidate[] = contours
    .map((contour) => simplifyClosedContour(contour, settings.simplifyTolerance, MAX_OUTLINE_SAMPLES))
    .filter((contour) => inCrop(contour) && new Set(contour.slice(0, -1).map(([x, y]) => `${x},${y}`)).size >= 3 && contourLength(contour) >= settings.minPerimeterPx && polygonArea(contour) >= settings.minAreaPx)
    .sort((a, b) => polygonArea(b) - polygonArea(a))
    .slice(0, settings.maxCandidates)
    .map((contour, i) => ({ id: `candidate-${i + 1}`, pixel: contour, model: null, bbox: polygonBounds(contour), pixelLength: contourLength(contour), pixelArea: polygonArea(contour) }));
  return referenceOf(sha256, width, height, crop, settings, candidates, options);
}

export function calibrateOutlineReference(reference: OutlineReference, correspondences: readonly PixelModelPoint[], reflection = false): OutlineReference {
  if (reference.status === 'confirmed') throw new Error('a confirmed outline reference cannot be recalibrated');
  if (correspondences.length < 2) throw new Error('at least two pixel/model correspondences are required');
  if (correspondences.length > MAX_OUTLINE_CORRESPONDENCES) throw new Error(`at most ${MAX_OUTLINE_CORRESPONDENCES} pixel/model correspondences are supported`);
  for (const pair of correspondences) {
    if (![...pair.pixel, ...pair.model].every((value) => Number.isFinite(value) && Math.abs(value) <= MAX_OUTLINE_COORDINATE)) throw new Error(`correspondence coordinates must be finite and within ±${MAX_OUTLINE_COORDINATE}`);
    if (pair.pixel[0] < 0 || pair.pixel[1] < 0 || pair.pixel[0] >= reference.source.width || pair.pixel[1] >= reference.source.height) throw new Error('pixel correspondences must lie within the source image');
  }
  const centroid = (values: readonly Point2[]): Point2 => [values.reduce((n, p) => n + p[0], 0) / values.length, values.reduce((n, p) => n + p[1], 0) / values.length];
  const pixels = correspondences.map((p) => [p.pixel[0], -p.pixel[1]] as Point2);
  const models = correspondences.map((p) => p.model);
  const pc = centroid(pixels);
  const mc = centroid(models);
  let dot = 0;
  let cross = 0;
  let norm = 0;
  let modelNorm = 0;
  for (let i = 0; i < pixels.length; i++) {
    const ux = pixels[i]![0] - pc[0];
    const uy = pixels[i]![1] - pc[1];
    const vx = models[i]![0] - mc[0];
    const vy = models[i]![1] - mc[1];
    if (reflection) {
      dot += ux * vx - uy * vy;
      cross += uy * vx + ux * vy;
    } else {
      dot += ux * vx + uy * vy;
      cross += ux * vy - uy * vx;
    }
    norm += ux * ux + uy * uy;
    modelNorm += vx * vx + vy * vy;
  }
  if (!(norm > 0)) throw new Error('pixel correspondences must not all coincide');
  if (!(modelNorm > 0)) throw new Error('model correspondences must not all coincide');
  const a = dot / norm;
  const b = cross / norm;
  const scale = Math.hypot(a, b);
  if (!(Number.isFinite(scale) && scale > 0)) throw new Error('calibration scale must be finite and positive');
  const transform = (p: Point2): Point2 => {
    const x = p[0] - pc[0];
    const y = -p[1] - pc[1];
    return reflection ? [mc[0] + a * x + b * y, mc[1] + b * x - a * y] : [mc[0] + a * x - b * y, mc[1] + b * x + a * y];
  };
  const residuals = correspondences.map((pair) => {
    const p = transform(pair.pixel);
    return Math.hypot(p[0] - pair.model[0], p[1] - pair.model[1]);
  });
  const calibration: OutlineCalibration = {
    scale,
    rotation: Math.atan2(b, a),
    reflection,
    translation: reflection ? [mc[0] - a * pc[0] - b * pc[1], mc[1] - b * pc[0] + a * pc[1]] : [mc[0] - a * pc[0] + b * pc[1], mc[1] - b * pc[0] - a * pc[1]],
    maxResidual: residuals.reduce((max, value) => Math.max(max, value), 0),
    correspondences: correspondences.map((p) => ({ pixel: [...p.pixel], model: [...p.model] })),
  };
  return { ...reference, calibration, candidates: reference.candidates.map((candidate) => ({ ...candidate, model: candidate.pixel.map(transform) })) };
}

export function confirmOutlineReference(reference: OutlineReference, candidateIds: string | readonly string[]): OutlineReference {
  const validated = parseOutlineReference(JSON.stringify(reference));
  if (!validated.calibration) throw new Error('calibrate the outline reference before confirming it');
  const selected = typeof candidateIds === 'string' ? [candidateIds] : [...new Set(candidateIds)];
  if (selected.length === 0) throw new Error('confirm at least one outline candidate');
  for (const id of selected) if (!validated.candidates.some((candidate) => candidate.id === id)) throw new Error(`unknown outline candidate ${id}`);
  return { ...validated, selectedCandidateIds: selected, status: 'confirmed' };
}

type JsonObject = Record<string, unknown>;
const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);
const isPair = (value: unknown): value is Point2 => Array.isArray(value) && value.length === 2 && value.every((n) => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= MAX_OUTLINE_COORDINATE);
const isContour = (value: unknown): value is Point2[] => {
  if (!Array.isArray(value) || value.length < 4 || !value.every(isPair)) return false;
  const first = value[0]!;
  const last = value[value.length - 1]!;
  return first[0] === last[0] && first[1] === last[1] && new Set(value.slice(0, -1).map(([x, y]) => `${x},${y}`)).size >= 3;
};
const isBounds = (value: unknown): value is { min: Point2; max: Point2 } => isObject(value) && isPair(value.min) && isPair(value.max) && value.min[0] <= value.max[0] && value.min[1] <= value.max[1];
const closeNumber = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
const closePoint = (a: Point2, b: Point2): boolean => closeNumber(a[0], b[0]) && closeNumber(a[1], b[1]);

function safeSourceName(name: string): boolean {
  if (name.length === 0) return false;
  if (/^(?:[A-Za-z]:[\\/]|[\\/])/.test(name)) return false;
  return !name.split(/[\\/]/).includes('..');
}

export function parseOutlineReference(text: string): OutlineReference {
  const value = JSON.parse(text) as unknown;
  if (!isObject(value) || value.version !== 1 || !isObject(value.source) || !isObject(value.extraction)) throw new Error('invalid outline reference');
  const source = value.source;
  if (typeof source.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(source.sha256) || !Number.isInteger(source.width) || !Number.isInteger(source.height) || (source.width as number) <= 0 || (source.height as number) <= 0) throw new Error('invalid outline reference source');
  if (source.name !== undefined && (typeof source.name !== 'string' || !safeSourceName(source.name))) throw new Error('invalid outline reference source name');
  if (value.crop !== null) {
    const crop = value.crop;
    if (!isObject(crop) || ![crop.x, crop.y, crop.width, crop.height].every((v) => Number.isInteger(v) && (v as number) >= 0)) throw new Error('invalid outline reference crop');
    if ((crop.width as number) <= 0 || (crop.height as number) <= 0 || (crop.x as number) + (crop.width as number) > (source.width as number) || (crop.y as number) + (crop.height as number) > (source.height as number)) throw new Error('invalid outline reference crop');
  }
  const extraction = value.extraction;
  if (!Number.isInteger(extraction.threshold) || (extraction.threshold as number) < 0 || (extraction.threshold as number) > 255 || typeof extraction.invert !== 'boolean') throw new Error('invalid outline reference extraction');
  for (const key of ['simplifyTolerance', 'minAreaPx', 'minPerimeterPx'] as const) {
    const n = extraction[key];
    if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || (key !== 'simplifyTolerance' && n === 0)) throw new Error('invalid outline reference extraction');
  }
  if (!Array.isArray(value.candidates)) throw new Error('invalid outline reference candidates');
  if (value.candidates.length > MAX_OUTLINE_CANDIDATES) throw new Error('too many outline candidates');
  const ids = new Set<string>();
  let candidatePoints = 0;
  for (const candidate of value.candidates) {
    if (!isObject(candidate) || typeof candidate.id !== 'string' || candidate.id.length === 0 || ids.has(candidate.id)) throw new Error('invalid outline candidate id');
    ids.add(candidate.id);
    if (!isContour(candidate.pixel) || candidate.pixel.some(([x, y]) => x < 0 || y < 0 || x > (source.width as number) - 1 || y > (source.height as number) - 1)) throw new Error('invalid outline candidate pixel contour');
    candidatePoints += candidate.pixel.length;
    if (candidatePoints > MAX_CANDIDATE_POINTS) throw new Error('too many outline candidate points');
    if (candidate.model !== null && !isContour(candidate.model)) throw new Error('invalid outline candidate model contour');
    if (!isBounds(candidate.bbox)) throw new Error('invalid outline candidate bounds');
    if (typeof candidate.pixelLength !== 'number' || !Number.isFinite(candidate.pixelLength) || candidate.pixelLength <= 0 || typeof candidate.pixelArea !== 'number' || !Number.isFinite(candidate.pixelArea) || candidate.pixelArea <= 0) throw new Error('invalid outline candidate measurements');
  }
  const candidates = value.candidates as unknown as OutlineCandidate[];
  if (value.calibration !== null) {
    const calibration = value.calibration;
    if (!isObject(calibration) || typeof calibration.scale !== 'number' || !Number.isFinite(calibration.scale) || calibration.scale <= 0 || calibration.scale > MAX_OUTLINE_COORDINATE || typeof calibration.rotation !== 'number' || !Number.isFinite(calibration.rotation) || typeof calibration.reflection !== 'boolean' || !isPair(calibration.translation) || typeof calibration.maxResidual !== 'number' || !Number.isFinite(calibration.maxResidual) || calibration.maxResidual < 0 || !Array.isArray(calibration.correspondences) || calibration.correspondences.length < 2 || calibration.correspondences.length > MAX_OUTLINE_CORRESPONDENCES) throw new Error('invalid outline calibration');
    const correspondences = calibration.correspondences as unknown as PixelModelPoint[];
    const translation = calibration.translation;
    const pc: Point2 = [0, 0];
    const mc: Point2 = [0, 0];
    for (const pair of correspondences) {
      if (!isObject(pair) || !isPair(pair.pixel) || !isPair(pair.model)) throw new Error('invalid outline calibration correspondences');
      if (pair.pixel[0] < 0 || pair.pixel[1] < 0 || pair.pixel[0] >= (source.width as number) || pair.pixel[1] >= (source.height as number)) throw new Error('outline calibration pixel is outside the source image');
      pc[0] += pair.pixel[0];
      pc[1] -= pair.pixel[1];
      mc[0] += pair.model[0];
      mc[1] += pair.model[1];
    }
    pc[0] /= correspondences.length;
    pc[1] /= correspondences.length;
    mc[0] /= correspondences.length;
    mc[1] /= correspondences.length;
    const a = calibration.scale * Math.cos(calibration.rotation);
    const b = calibration.scale * Math.sin(calibration.rotation);
    const expectedTranslation: Point2 = calibration.reflection ? [mc[0] - a * pc[0] - b * pc[1], mc[1] - b * pc[0] + a * pc[1]] : [mc[0] - a * pc[0] + b * pc[1], mc[1] - b * pc[0] - a * pc[1]];
    if (!closePoint(expectedTranslation, calibration.translation)) throw new Error('inconsistent outline calibration translation');
    const transform = (p: Point2): Point2 => calibration.reflection ? [a * p[0] - b * p[1] + translation[0], b * p[0] + a * p[1] + translation[1]] : [a * p[0] + b * p[1] + translation[0], -b * p[0] - a * p[1] + translation[1]];
    let maxResidual = 0;
    for (const pair of correspondences) {
      const p = transform(pair.pixel);
      maxResidual = Math.max(maxResidual, Math.hypot(p[0] - pair.model[0], p[1] - pair.model[1]));
    }
    if (!closeNumber(maxResidual, calibration.maxResidual)) throw new Error('inconsistent outline calibration residual');
    for (const candidate of candidates) {
      if (!candidate.model || candidate.model.length !== candidate.pixel.length) throw new Error('calibrated outline candidate has no matching model contour');
      for (let i = 0; i < candidate.pixel.length; i++) if (!closePoint(transform(candidate.pixel[i]!), candidate.model[i]!)) throw new Error('inconsistent outline candidate model contour');
    }
  }
  if (value.status !== 'needs_review' && value.status !== 'confirmed') throw new Error('invalid outline reference status');
  if (!Array.isArray(value.selectedCandidateIds) || !value.selectedCandidateIds.every((id) => typeof id === 'string') || new Set(value.selectedCandidateIds).size !== value.selectedCandidateIds.length) throw new Error('invalid outline candidate selection');
  const selected = value.selectedCandidateIds as string[];
  for (const id of selected) if (!ids.has(id)) throw new Error('unknown selected outline candidate');
  if (value.status === 'confirmed') {
    if (value.calibration === null || selected.length === 0) throw new Error('confirmed outline reference is incomplete');
    for (const id of selected) if (!candidates.find((candidate) => candidate.id === id)?.model) throw new Error('confirmed outline candidate has no model contour');
  } else if (selected.length !== 0) throw new Error('unconfirmed outline reference cannot select candidates');
  return value as unknown as OutlineReference;
}

export function candidateModelContours(reference: OutlineReference): Point2[][] {
  if (reference.status !== 'confirmed' || reference.selectedCandidateIds.length === 0) throw new Error('outline reference is not confirmed');
  return reference.selectedCandidateIds.map((id) => {
    const candidate = reference.candidates.find((item) => item.id === id);
    if (!candidate?.model) throw new Error('confirmed outline candidate has no model contour');
    return closeContour(candidate.model);
  });
}
