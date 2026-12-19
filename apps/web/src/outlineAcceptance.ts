import jpeg from 'jpeg-js';
import { getDocument, GlobalWorkerOptions, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { extractOutlineFromImage, extractOutlineFromPaths, pdfVectorContours, validatePdfPage, type OutlineExtractionOptions, type OutlineReference, type RgbaImage } from '@3db/regen/outline';

GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export type OutlineReferenceFormat = 'png' | 'jpeg' | 'pdf';

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_SIGNATURE = Uint8Array.from([0xff, 0xd8, 0xff]);
const PDF_SIGNATURE = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d]);
const MAX_REFERENCE_BYTES = 64 * 1024 * 1024;
const MAX_REFERENCE_PIXELS = 50_000_000;
const PDF_VECTOR_SCALE = 3;
const PDF_MAX_EXTENT = 20_000;

export interface LoadedOutlineReference {
  reference: OutlineReference;
  format: OutlineReferenceFormat;
  previewUrl: string | null;
}

export function outlineReferenceFormat(bytes: Uint8Array): OutlineReferenceFormat {
  if (bytes.length > MAX_REFERENCE_BYTES) throw new Error('the reference file is too large');
  if (bytes.length >= PNG_SIGNATURE.length && PNG_SIGNATURE.every((v, i) => bytes[i] === v)) return 'png';
  if (bytes.length >= JPEG_SIGNATURE.length && JPEG_SIGNATURE.every((v, i) => bytes[i] === v)) return 'jpeg';
  if (bytes.length >= PDF_SIGNATURE.length && PDF_SIGNATURE.every((v, i) => bytes[i] === v)) return 'pdf';
  throw new Error('the reference must be a PNG, JPEG or vector PDF');
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes as BufferSource);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, '0')).join('');
}

async function decodePngInBrowser(bytes: Uint8Array): Promise<RgbaImage> {
  const blob = new Blob([bytes as BlobPart], { type: 'image/png' });
  const bitmap = await createImageBitmap(blob);
  try {
    if (bitmap.width <= 0 || bitmap.height <= 0 || bitmap.width * bitmap.height > MAX_REFERENCE_PIXELS) throw new Error('the PNG has too many pixels');
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('the browser cannot read this PNG');
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height);
    return { width: bitmap.width, height: bitmap.height, rgba: new Uint8ClampedArray(data.data) };
  } finally {
    bitmap.close();
  }
}

function decodeJpegInBrowser(bytes: Uint8Array): RgbaImage {
  const decoded = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: true });
  if (decoded.width <= 0 || decoded.height <= 0 || decoded.width * decoded.height > MAX_REFERENCE_PIXELS) throw new Error('the JPEG has too many pixels');
  return { width: decoded.width, height: decoded.height, rgba: new Uint8ClampedArray(decoded.data) };
}

async function loadPdfContours(bytes: Uint8Array, page?: number, minLineWidth?: number): Promise<{ contours: ReturnType<typeof pdfVectorContours>; width: number; height: number }> {
  const task = getDocument({ data: bytes.slice(), useSystemFonts: true, disableFontFace: true, stopAtErrors: true });
  const doc = await task.promise;
  try {
    const pageNumber = validatePdfPage(page, doc.numPages);
    const pdfPage = await doc.getPage(pageNumber);
    const [x0 = 0, y0 = 0, x1 = 0, y1 = 0] = pdfPage.view;
    if (![x0, y0, x1, y1].every(Number.isFinite) || x1 <= x0 || y1 <= y0) throw new Error('the PDF page has an invalid view');
    const scale = Math.min(PDF_VECTOR_SCALE, PDF_MAX_EXTENT / Math.max(x1 - x0, y1 - y0));
    const width = Math.max(1, Math.ceil((x1 - x0) * scale));
    const height = Math.max(1, Math.ceil((y1 - y0) * scale));
    if (width * height > MAX_REFERENCE_PIXELS) throw new Error('the PDF page is too large');
    const operations = await pdfPage.getOperatorList();
    const contours = pdfVectorContours(
      operations,
      { save: OPS.save, restore: OPS.restore, transform: OPS.transform, constructPath: OPS.constructPath, setLineWidth: OPS.setLineWidth },
      [x0, y0, x1, y1],
      scale,
      minLineWidth,
    );
    if (contours.length === 0) {
      const hasRaster = operations.fnArray.some(
        (fn) => fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject || fn === OPS.paintImageMaskXObject,
      );
      if (hasRaster) {
        throw new Error(`PDF page ${pageNumber} contains raster images and no vector outlines; render the page to PNG or export a vector PDF`);
      }
    }
    return { contours, width, height };
  } finally {
    await task.destroy();
  }
}

/** Decodes an uploaded reference and extracts review candidates with the same core the MCP tools use. */
export async function loadOutlineReferenceFile(name: string, bytes: Uint8Array, options: OutlineExtractionOptions = {}): Promise<LoadedOutlineReference> {
  const format = outlineReferenceFormat(bytes);
  if (options.page !== undefined && format !== 'pdf') throw new Error('page is only supported for PDF references');
  if (options.minLineWidth !== undefined && format !== 'pdf') throw new Error('minLineWidth is only supported for PDF references');
  const sha256 = await sha256Hex(bytes);
  const withName = { ...options, sourceName: name };
  if (format === 'pdf') {
    const { contours, width, height } = await loadPdfContours(bytes, options.page, options.minLineWidth);
    return { reference: extractOutlineFromPaths(contours, width, height, withName, sha256), format, previewUrl: null };
  }
  const image = format === 'png' ? await decodePngInBrowser(bytes) : decodeJpegInBrowser(bytes);
  const mime = format === 'png' ? 'image/png' : 'image/jpeg';
  const previewUrl = `data:${mime};base64,${bytesToBase64(bytes)}`;
  return { reference: extractOutlineFromImage(image, withName, sha256), format, previewUrl };
}
