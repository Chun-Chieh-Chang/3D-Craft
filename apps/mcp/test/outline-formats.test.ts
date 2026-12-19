/**
 * P4: the reference side accepts JPEG rasters and vector PDF as well as PNG. The formats are decoded into the same
 * sidecar shape, so calibration, confirmation and the vector comparison are unchanged (and unweakened).
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import jpeg from 'jpeg-js';
import {
  decodeJpeg,
  decodePng,
  extractOutlineReference,
  extractPdfOutlineReference,
  isJpegReference,
  isPdfReference,
} from '../src/outlineReference';

function rasterImage(width: number, height: number, left: number, top: number, right: number, bottom: number): Uint8Array {
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const border = x === left || x === right - 1 || y === top || y === bottom - 1;
    if (border) rgba.set([0, 0, 0, 255], (y * width + x) * 4);
  }
  return new Uint8Array(jpeg.encode({ data: rgba, width, height }, 95).data);
}

function vectorPdf(): Uint8Array {
  const content = '20 20 m 140 20 l 140 100 l 20 100 l h S\n';
  const pdf = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 4 0 R /Resources << >> >>
endobj
4 0 obj
<< /Length ${Buffer.byteLength(content)} >>
stream
${content}endstream
endobj
trailer
<< /Root 1 0 R >>
%%EOF
`;
  return new Uint8Array(Buffer.from(pdf));
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

describe('P4 reference formats', () => {
  it('decodes JPEG into RGBA with the same pixel budget as PNG', () => {
    const bytes = rasterImage(160, 120, 20, 20, 140, 100);
    expect(isJpegReference(bytes)).toBe(true);
    const image = decodeJpeg(bytes);
    expect([image.width, image.height]).toEqual([160, 120]);
    // JPEG is lossy: the drawn line must still be near black, not an exact byte-for-byte copy.
    expect(Array.from(image.rgba.slice((20 * 160 + 20) * 4, (20 * 160 + 20) * 4 + 3)).every((v) => v < 16)).toBe(true);
    expect(Array.from(image.rgba.slice(0, 3)).every((v) => v > 240)).toBe(true);
    expect(() => decodeJpeg(new Uint8Array([1, 2, 3, 4]))).toThrow('not a JPEG');
  });

  it('extracts a JPEG candidate through the same sidecar as PNG', async () => {
    const bytes = rasterImage(160, 120, 20, 20, 140, 100);
    const { reference, overlayPng } = await extractOutlineReference(bytes, { sourceName: 'drawing.jpg' });
    expect(reference.source).toMatchObject({ sha256: sha256(bytes), width: 160, height: 120, name: 'drawing.jpg' });
    expect(reference.status).toBe('needs_review');
    expect(reference.candidates.length).toBeGreaterThanOrEqual(1);
    expect(reference.candidates[0]!.bbox.min[0]).toBeCloseTo(20, 0);
    expect(reference.candidates[0]!.bbox.min[1]).toBeCloseTo(20, 0);
    expect(reference.candidates[0]!.bbox.max[0]).toBeGreaterThan(135);
    expect(reference.candidates[0]!.bbox.max[1]).toBeGreaterThan(95);
    expect(reference.candidates[0]!.model).toBeNull();
    expect([decodePng(overlayPng).width, decodePng(overlayPng).height]).toEqual([160, 120]);
  });

  it('reads a closed PDF vector path without rasterising it', async () => {
    const bytes = vectorPdf();
    const expectedHash = sha256(bytes);
    expect(isPdfReference(bytes)).toBe(true);
    const { reference, overlayPng } = await extractPdfOutlineReference(bytes, { sourceName: 'drawing.pdf' });
    expect(bytes.length).toBeGreaterThan(0);
    expect(reference.source.sha256).toBe(expectedHash);
    expect(reference.source.sha256).not.toBe(sha256(new Uint8Array(0)));
    expect(reference.source).toMatchObject({ sha256: expectedHash, width: 600, height: 360, name: 'drawing.pdf' });
    expect(reference.crop).toBeNull();
    expect(reference.candidates).toHaveLength(1);
    const candidate = reference.candidates[0]!;
    expect(candidate.bbox.min[0]).toBeCloseTo(60, 6);
    expect(candidate.bbox.min[1]).toBeCloseTo(60, 6);
    expect(candidate.bbox.max[0]).toBeCloseTo(420, 6);
    expect(candidate.bbox.max[1]).toBeCloseTo(300, 6);
    expect(candidate.model).toBeNull();
    expect([decodePng(overlayPng).width, decodePng(overlayPng).height]).toEqual([600, 360]);
  });

  it('does not silently accept an unsupported source or an out-of-bounds crop on a vector PDF', async () => {
    await expect(extractOutlineReference(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).rejects.toThrow('PNG or JPEG');
    await expect(extractOutlineReference(new Uint8Array([1, 2, 3, 4]))).rejects.toThrow('PNG or JPEG');
    await expect(extractPdfOutlineReference(rasterImage(160, 120, 20, 20, 140, 100))).rejects.toThrow('not a PDF');
    await expect(extractPdfOutlineReference(vectorPdf(), { crop: { x: 0, y: 0, width: 700, height: 100 } })).rejects.toThrow('crop is outside the image');
    await expect(extractPdfOutlineReference(vectorPdf(), { crop: { x: -1, y: 0, width: 10, height: 10 } })).rejects.toThrow('non-negative integer');
    await expect(extractPdfOutlineReference(vectorPdf(), { crop: { x: 0, y: 0, width: 10.5, height: 10 } })).rejects.toThrow('non-negative integer');
  });

  it('crops a multi-view vector PDF to a single view and excludes sheet borders outside the crop window', async () => {
    // MediaBox 200x120 -> pseudo-raster 600x360 (scale 3):
    // Sheet border: [5..195, 5..115] -> px [15..585, 15..345]
    // View A (left): [20..80, 20..100] -> px [60..240, 60..300]
    // View B (right): [120..180, 30..90] -> px [360..540, 90..270]
    const content = [
      '5 5 m 195 5 l 195 115 l 5 115 l h S',
      '20 20 m 80 20 l 80 100 l 20 100 l h S',
      '120 30 m 180 30 l 180 90 l 120 90 l h S',
    ].join('\n') + '\n';
    const pdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 4 0 R /Resources << >> >> endobj
4 0 obj << /Length ${Buffer.byteLength(content)} >> stream
${content}endstream endobj
trailer << /Root 1 0 R >>
%%EOF
`;
    const bytes = new Uint8Array(Buffer.from(pdf));
    const full = await extractPdfOutlineReference(bytes);
    expect(full.reference.candidates).toHaveLength(3);
    const crop = { x: 350, y: 80, width: 200, height: 200 };
    const cropped = await extractPdfOutlineReference(bytes, { crop });
    expect(cropped.reference.crop).toEqual(crop);
    expect(cropped.reference.candidates).toHaveLength(1);
    expect(cropped.reference.candidates[0]!.bbox.min[0]).toBeCloseTo(360, 4);
    expect(cropped.reference.candidates[0]!.bbox.max[0]).toBeCloseTo(540, 4);
    expect(cropped.reference.candidates[0]!.bbox.min[1]).toBeCloseTo(90, 4);
    expect(cropped.reference.candidates[0]!.bbox.max[1]).toBeCloseTo(270, 4);
  });

  it('stitches CAD-style open 2-point segments into closed contours and strips dangling lines', async () => {
    // 4 separate 2-point strokes forming a 120x80 rectangle, plus a dangling centerline touching one corner
    const content = [
      '20 20 m 140 20 l S',
      '140 20 m 140 100 l S',
      '140 100 m 20 100 l S',
      '20 100 m 20 20 l S',
      '20 20 m 5 5 l S',
      '10 60 m 190 60 l S',
    ].join('\n') + '\n';
    const pdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 4 0 R /Resources << >> >> endobj
4 0 obj << /Length ${Buffer.byteLength(content)} >> stream
${content}endstream endobj
trailer << /Root 1 0 R >>
%%EOF
`;
    const { reference } = await extractPdfOutlineReference(new Uint8Array(Buffer.from(pdf)), { sourceName: 'cad-segments.pdf' });
    expect(reference.candidates).toHaveLength(1);
    const candidate = reference.candidates[0]!;
    expect(candidate.bbox.min[0]).toBeCloseTo(60, 4);
    expect(candidate.bbox.min[1]).toBeCloseTo(60, 4);
    expect(candidate.bbox.max[0]).toBeCloseTo(420, 4);
    expect(candidate.bbox.max[1]).toBeCloseTo(300, 4);
  });

  it('stitches two open semicircular Bezier arcs into one closed circle and never force-closes dangling lines', async () => {
    const k = 40 * 0.55228475;
    const circleContent = [
      `60 60 m 60 ${60 + k} ${100 - k} 100 100 100 c ${100 + k} 100 140 ${60 + k} 140 60 c S`,
      `140 60 m 140 ${60 - k} ${100 + k} 20 100 20 c ${100 - k} 20 60 ${60 - k} 60 60 c S`,
    ].join('\n') + '\n';
    const circlePdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 4 0 R /Resources << >> >> endobj
4 0 obj << /Length ${Buffer.byteLength(circleContent)} >> stream
${circleContent}endstream endobj
trailer << /Root 1 0 R >>
%%EOF
`;
    const { reference } = await extractPdfOutlineReference(new Uint8Array(Buffer.from(circlePdf)));
    expect(reference.candidates).toHaveLength(1);
    // Radius = 40 pt * scale 3 = 120 px -> area ≈ pi * 120^2 ≈ 45239 px^2
    expect(reference.candidates[0]!.pixelArea).toBeGreaterThan(44_000);
    expect(reference.candidates[0]!.pixelArea).toBeLessThan(46_000);

    const openOnly = '10 10 m 190 10 l S\n10 50 m 190 50 l S\n';
    const openPdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 4 0 R /Resources << >> >> endobj
4 0 obj << /Length ${Buffer.byteLength(openOnly)} >> stream
${openOnly}endstream endobj
trailer << /Root 1 0 R >>
%%EOF
`;
    const empty = await extractPdfOutlineReference(new Uint8Array(Buffer.from(openPdf)));
    expect(empty.reference.candidates).toHaveLength(0);
  });

  it('supports multi-page PDF selection and strictly rejects invalid or out-of-range page numbers', async () => {
    const p1 = '10 10 m 50 10 l 50 50 l 10 50 l h S\n';
    const p2 = '20 20 m 180 20 l 180 100 l 20 100 l h S\n';
    const multiPdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 4 0 R /Resources << >> >> endobj
4 0 obj << /Length ${Buffer.byteLength(p1)} >> stream
${p1}endstream endobj
5 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 6 0 R /Resources << >> >> endobj
6 0 obj << /Length ${Buffer.byteLength(p2)} >> stream
${p2}endstream endobj
trailer << /Root 1 0 R >>
%%EOF
`;
    const bytes = new Uint8Array(Buffer.from(multiPdf));
    const page1 = await extractPdfOutlineReference(bytes, { page: 1 });
    const page2 = await extractPdfOutlineReference(bytes, { page: 2 });
    expect(page1.reference.candidates[0]!.bbox.max[0]).toBeCloseTo(150, 4);
    expect(page2.reference.candidates[0]!.bbox.max[0]).toBeCloseTo(540, 4);
    await expect(extractPdfOutlineReference(bytes, { page: 0 })).rejects.toThrow('out of range');
    await expect(extractPdfOutlineReference(bytes, { page: 3 })).rejects.toThrow('out of range');
    await expect(extractPdfOutlineReference(bytes, { page: 1.5 })).rejects.toThrow('out of range');
    await expect(extractPdfOutlineReference(bytes, { page: Number.NaN })).rejects.toThrow('out of range');
  });

  it('reports a clear diagnostic error for a raster-only scanned PDF page', async () => {
    // 2x2 grayscale inline image with no vector paths
    const content = 'q 100 0 0 100 20 10 cm BI /W 2 /H 2 /BPC 8 /CS /G ID \x00\xff\xff\x00 EI Q\n';
    const rasterPdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 4 0 R /Resources << >> >> endobj
4 0 obj << /Length ${Buffer.byteLength(content, 'latin1')} >> stream
${content}endstream endobj
trailer << /Root 1 0 R >>
%%EOF
`;
    await expect(extractPdfOutlineReference(new Uint8Array(Buffer.from(rasterPdf, 'latin1')))).rejects.toThrow('contains raster images and no vector outlines');
  });

  it('filters thin hatch lines by minLineWidth while respecting PDF graphics state save/restore', async () => {
    // Outer 120x80 rectangle drawn in 0.8 pt segments split at x=80 where a thin 0.3 pt hatch line crosses top-to-bottom.
    // Without minLineWidth, the thin hatch splits the rectangle into two 60x80 halves (area 43200 each);
    // with minLineWidth: 0.7, the thin hatch is skipped and the full 120x80 rectangle (area 86400) is stitched cleanly.
    const content = [
      '0.8 w',
      '20 20 m 80 20 l S',
      '80 20 m 140 20 l S',
      '140 20 m 140 100 l S',
      '140 100 m 80 100 l S',
      '80 100 m 20 100 l S',
      'q 0.3 w 80 20 m 80 100 l S Q',
      // After Q, lineWidth must restore to 0.8 pt so the closing left edge is kept!
      '20 100 m 20 20 l S',
    ].join('\n') + '\n';
    const pdf = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 4 0 R /Resources << >> >> endobj
4 0 obj << /Length ${Buffer.byteLength(content)} >> stream
${content}endstream endobj
trailer << /Root 1 0 R >>
%%EOF
`;
    const bytes = new Uint8Array(Buffer.from(pdf));
    const filtered = await extractPdfOutlineReference(bytes, { minLineWidth: 0.7 });
    expect(filtered.reference.candidates).toHaveLength(1);
    expect(filtered.reference.candidates[0]!.pixelArea).toBeCloseTo(360 * 240, 0);
    await expect(extractPdfOutlineReference(bytes, { minLineWidth: 0 })).rejects.toThrow('positive finite');
    await expect(extractPdfOutlineReference(bytes, { minLineWidth: -0.5 })).rejects.toThrow('positive finite');
    await expect(extractPdfOutlineReference(bytes, { minLineWidth: Number.NaN })).rejects.toThrow('positive finite');
  });
});
