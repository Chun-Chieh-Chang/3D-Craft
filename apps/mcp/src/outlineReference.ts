import { createHash, randomUUID } from 'node:crypto';
import { writeFile, open, rename, rm, lstat } from 'node:fs/promises';
import { inflateSync } from 'node:zlib';
import jpeg from 'jpeg-js';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { encodeShade, type ShadeRaster } from '@3db/drawing';
import type { Point2 } from '@3db/regen';
import {
  extractOutlineFromImage,
  extractOutlineFromPaths,
  parseOutlineReference,
  pdfVectorContours,
  validatePdfPage,
  type OutlineExtractionOptions,
  type OutlineReference,
  type RgbaImage,
} from '@3db/regen';

export {
  calibrateOutlineReference,
  candidateModelContours,
  confirmOutlineReference,
  cropImage,
  extractOutlineFromImage,
  extractOutlineFromPaths,
  parseOutlineReference,
  MAX_OUTLINE_CANDIDATES,
  MAX_OUTLINE_CORRESPONDENCES,
  type OutlineCalibration,
  type OutlineCandidate,
  type OutlineExtractionOptions,
  type OutlineReference,
  type OutlineReferenceStatus,
  type PixelCrop,
  type PixelModelPoint,
  type RgbaImage,
} from '@3db/regen';

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Uint8Array.from([0xff, 0xd8, 0xff]);
const PDF_SIGNATURE = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]); // %PDF-
const MAX_PNG_BYTES = 64 * 1024 * 1024;
export const MAX_OUTLINE_REFERENCE_BYTES = 16 * 1024 * 1024;
const MAX_PDF_EXTENT = 20_000;
const PDF_VECTOR_SCALE = 3;
const MAX_PNG_PIXELS = 50_000_000;
const paeth = (a: number, b: number, c: number): number => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

export function decodePng(bytes: Uint8Array): RgbaImage {
  if (bytes.length > MAX_PNG_BYTES) throw new Error('PNG file is too large');
  if (bytes.length < 33 || !PNG_SIGNATURE.every((value, i) => bytes[i] === value)) throw new Error('not a PNG file');
  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let interlace = 0;
  let palette: Uint8Array | null = null;
  const idat: Uint8Array[] = [];
  let ended = false;
  while (offset + 12 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset);
    const length = view.getUint32(0);
    const type = String.fromCharCode(bytes[offset + 4]!, bytes[offset + 5]!, bytes[offset + 6]!, bytes[offset + 7]!);
    const start = offset + 8;
    const end = start + length;
    if (end + 4 > bytes.length) throw new Error('truncated PNG chunk');
    const data = bytes.subarray(start, end);
    if (type === 'IHDR') {
      if (length !== 13) throw new Error('invalid PNG IHDR');
      const header = new DataView(data.buffer, data.byteOffset, data.byteLength);
      width = header.getUint32(0);
      height = header.getUint32(4);
      bitDepth = data[8]!;
      colorType = data[9]!;
      interlace = data[12]!;
    } else if (type === 'PLTE') palette = data.slice();
    else if (type === 'IDAT') idat.push(data.slice());
    else if (type === 'IEND') {
      ended = true;
      break;
    }
    offset = end + 4;
  }
  if (!ended || width <= 0 || height <= 0) throw new Error('incomplete PNG file');
  if (width * height > MAX_PNG_PIXELS) throw new Error('PNG dimensions are too large');
  if (bitDepth !== 8 || interlace !== 0) throw new Error('only non-interlaced 8-bit PNG input is supported');
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : colorType === 3 ? 1 : colorType === 4 ? 2 : colorType === 6 ? 4 : 0;
  if (channels === 0) throw new Error(`unsupported PNG color type ${colorType}`);
  if (colorType === 3 && (!palette || palette.length % 3 !== 0)) throw new Error('indexed PNG has no valid palette');
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat), { maxOutputLength: (stride + 1) * height });
  if (raw.length !== (stride + 1) * height) throw new Error('invalid PNG pixel data length');
  const pixels = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1);
    const filter = raw[row]!;
    if (filter > 4) throw new Error(`unsupported PNG row filter ${filter}`);
    for (let x = 0; x < stride; x++) {
      const value = raw[row + 1 + x]!;
      const left = x >= channels ? pixels[y * stride + x - channels]! : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x]! : 0;
      const upperLeft = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels]! : 0;
      const predictor = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? Math.floor((left + up) / 2) : paeth(left, up, upperLeft);
      pixels[y * stride + x] = (value + predictor) & 0xff;
    }
  }
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const source = i * channels;
    const target = i * 4;
    if (colorType === 0) rgba.set([pixels[source]!, pixels[source]!, pixels[source]!, 255], target);
    else if (colorType === 2) rgba.set([pixels[source]!, pixels[source + 1]!, pixels[source + 2]!, 255], target);
    else if (colorType === 3) {
      const index = pixels[source]! * 3;
      if (index + 2 >= palette!.length) throw new Error('PNG palette index is out of range');
      rgba.set([palette![index]!, palette![index + 1]!, palette![index + 2]!, 255], target);
    } else if (colorType === 4) rgba.set([pixels[source]!, pixels[source]!, pixels[source]!, pixels[source + 1]!], target);
    else rgba.set(pixels.subarray(source, source + 4), target);
  }
  return { width, height, rgba };
}

export function isPngReference(bytes: Uint8Array): boolean {
  return bytes.length >= 33 && PNG_SIGNATURE.every((value, i) => bytes[i] === value);
}

export function isJpegReference(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && JPEG_SIGNATURE.every((value, i) => bytes[i] === value);
}

export function isPdfReference(bytes: Uint8Array): boolean {
  return bytes.length >= 8 && PDF_SIGNATURE.every((value, i) => bytes[i] === value);
}

/** JPEG bytes with the same pixel budget as PNG; no native decoder and no image is written back to disk. */
export function decodeJpeg(bytes: Uint8Array): RgbaImage {
  if (bytes.length > MAX_PNG_BYTES) throw new Error('JPEG file is too large');
  if (!isJpegReference(bytes)) throw new Error('not a JPEG file');
  const decoded = jpeg.decode(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), { useTArray: true, formatAsRGBA: true });
  if (!Number.isInteger(decoded.width) || !Number.isInteger(decoded.height) || decoded.width <= 0 || decoded.height <= 0) throw new Error('invalid JPEG dimensions');
  if (decoded.width * decoded.height > MAX_PNG_PIXELS) throw new Error('JPEG has too many pixels');
  return { width: decoded.width, height: decoded.height, rgba: new Uint8ClampedArray(decoded.data) };
}

/** Decode a raster reference, whichever of the supported formats it is. */
export function decodeReferenceImage(bytes: Uint8Array): RgbaImage {
  if (isPngReference(bytes)) return decodePng(bytes);
  if (isJpegReference(bytes)) return decodeJpeg(bytes);
  throw new Error('reference image must be PNG or JPEG');
}

function blankImage(width: number, height: number): RgbaImage {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([255, 255, 255, 255], i);
  return { width, height, rgba };
}

/**
 * Read the vector paths of one PDF page (default page 1) instead of rasterising it. A CAD drawing exported as vector
 * PDF keeps its exact edges (both closed paths and open segments stitched into closed loops). Coordinates are mapped
 * into a bounded pseudo-raster, so calibration and comparison work unchanged on both the MCP and Web surfaces.
 */
export async function extractPdfOutlineReference(bytes: Uint8Array, options: OutlineExtractionOptions = {}): Promise<{ reference: OutlineReference; overlayPng: Uint8Array }> {
  if (bytes.length > MAX_PNG_BYTES) throw new Error('PDF file is too large');
  if (!isPdfReference(bytes)) throw new Error('not a PDF file');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const task = getDocument({ data: bytes.slice(), useSystemFonts: true, disableFontFace: true, stopAtErrors: true });
  const doc = await task.promise;
  try {
    const pageNumber = validatePdfPage(options.page, doc.numPages);
    const page = await doc.getPage(pageNumber);
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = page.view;
    if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) throw new Error('invalid PDF page view');
    const scale = Math.min(PDF_VECTOR_SCALE, MAX_PDF_EXTENT / Math.max(x1 - x0, y1 - y0));
    const width = Math.max(1, Math.ceil((x1 - x0) * scale));
    const height = Math.max(1, Math.ceil((y1 - y0) * scale));
    if (width * height > MAX_PNG_PIXELS) throw new Error('PDF page is too large');
    const operations = await page.getOperatorList();
    const contours = pdfVectorContours(
      operations,
      { save: OPS.save, restore: OPS.restore, transform: OPS.transform, constructPath: OPS.constructPath, setLineWidth: OPS.setLineWidth },
      [x0, y0, x1, y1],
      scale,
      options.minLineWidth,
    );
    if (contours.length === 0) {
      const hasRaster = operations.fnArray.some(
        (fn) => fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject,
      );
      if (hasRaster) {
        throw new Error(`PDF page ${pageNumber} contains raster images and no vector outlines; render the page to PNG or export a vector PDF`);
      }
    }
    const reference = extractOutlineFromPaths(contours, width, height, options, sha256);
    return { reference, overlayPng: await overlayPng(blankImage(width, height), reference.candidates, []) };
  } finally {
    await task.destroy();
  }
}

async function overlayPng(image: RgbaImage, candidates: readonly import('@3db/regen').OutlineCandidate[], selectedIds: readonly string[]): Promise<Uint8Array> {
  const rgba = new Uint8ClampedArray(image.rgba);
  const plot = (x: number, y: number, color: [number, number, number, number]) => {
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
    const i = (y * image.width + x) * 4;
    rgba.set(color, i);
  };
  const line = (a: Point2, b: Point2, color: [number, number, number, number]) => {
    let x = Math.round(a[0]);
    let y = Math.round(a[1]);
    const x1 = Math.round(b[0]);
    const y1 = Math.round(b[1]);
    const dx = Math.abs(x1 - x);
    const sx = x < x1 ? 1 : -1;
    const dy = -Math.abs(y1 - y);
    const sy = y < y1 ? 1 : -1;
    let error = dx + dy;
    for (;;) {
      plot(x, y, color);
      if (x === x1 && y === y1) break;
      const e2 = 2 * error;
      if (e2 >= dy) {
        error += dy;
        x += sx;
      }
      if (e2 <= dx) {
        error += dx;
        y += sy;
      }
    }
  };
  for (const candidate of candidates) {
    const color: [number, number, number, number] = selectedIds.includes(candidate.id) ? [255, 0, 0, 255] : [255, 200, 0, 255];
    for (let i = 1; i < candidate.pixel.length; i++) line(candidate.pixel[i - 1]!, candidate.pixel[i]!, color);
  }
  const depth = new Float32Array(image.width * image.height);
  depth.fill(-Infinity);
  const raster: ShadeRaster = { width: image.width, height: image.height, px: 1, box: { min: [0, 0], max: [image.width, image.height] }, rgba, depth };
  return (await encodeShade(raster)).png;
}

export async function renderOutlineOverlay(reference: OutlineReference, bytes: Uint8Array): Promise<Uint8Array> {
  const source = isPdfReference(bytes) ? blankImage(reference.source.width, reference.source.height) : decodeReferenceImage(bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== reference.source.sha256 || source.width !== reference.source.width || source.height !== reference.source.height) {
    throw new Error('the reference file does not match the outline reference source');
  }
  return overlayPng(source, reference.candidates, reference.selectedCandidateIds);
}

export async function extractOutlineReference(bytes: Uint8Array, options: OutlineExtractionOptions = {}): Promise<{ reference: OutlineReference; overlayPng: Uint8Array }> {
  const source = decodeReferenceImage(bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const reference = extractOutlineFromImage(source, options, sha256);
  return { reference, overlayPng: await overlayPng(source, reference.candidates, []) };
}

export async function readOutlineReference(path: string): Promise<OutlineReference> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(MAX_OUTLINE_REFERENCE_BYTES + 1);
    let length = 0;
    while (length <= MAX_OUTLINE_REFERENCE_BYTES) {
      const { bytesRead } = await file.read(buffer, length, MAX_OUTLINE_REFERENCE_BYTES + 1 - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_OUTLINE_REFERENCE_BYTES) throw new Error(`outline reference must be at most ${MAX_OUTLINE_REFERENCE_BYTES} bytes`);
    return parseOutlineReference(buffer.toString('utf8', 0, length));
  } finally {
    await file.close();
  }
}

async function assertWritableTarget(path: string): Promise<void> {
  try {
    if (!(await lstat(path)).isFile()) throw new Error('outline output target must be a regular file');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

export async function writeOutlineTextFile(path: string, text: string): Promise<void> {
  await assertWritableTarget(path);
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, text, 'utf8');
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export async function writeOutlineReference(path: string, reference: OutlineReference, overlay?: { path: string; png: Uint8Array }): Promise<void> {
  await assertWritableTarget(path);
  if (overlay) await assertWritableTarget(overlay.path);
  const staged: { temporary: string; target: string }[] = [];
  try {
    if (overlay) {
      const temporary = `${overlay.path}.${process.pid}.${randomUUID()}.tmp`;
      staged.push({ temporary, target: overlay.path });
      await writeFile(temporary, overlay.png);
    }
    const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
    staged.push({ temporary, target: path });
    await writeFile(temporary, `${JSON.stringify(reference, null, 2)}\n`, 'utf8');
    for (const file of staged) await rename(file.temporary, file.target);
  } finally {
    await Promise.all(staged.map((file) => rm(file.temporary, { force: true })));
  }
}
