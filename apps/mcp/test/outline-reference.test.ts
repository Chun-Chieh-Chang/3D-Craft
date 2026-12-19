import { describe, expect, it } from 'vitest';
import { encodeShade, type ShadeRaster } from '@3db/drawing';
import {
  calibrateOutlineReference,
  candidateModelContours,
  confirmOutlineReference,
  cropImage,
  decodePng,
  extractOutlineReference,
  parseOutlineReference,
  type RgbaImage,
} from '../src/outlineReference';

async function png(width: number, height: number, draw: (image: RgbaImage) => void): Promise<Uint8Array> {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) rgba.set([255, 255, 255, 255], i * 4);
  const image = { width, height, rgba };
  draw(image);
  const depth = new Float32Array(width * height);
  depth.fill(-Infinity);
  const raster: ShadeRaster = { width, height, px: 1, box: { min: [0, 0], max: [width, height] }, rgba, depth };
  return (await encodeShade(raster)).png;
}

function rectangle(image: RgbaImage, x0: number, y0: number, x1: number, y1: number, thickness = 4): void {
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      if (x < x0 + thickness || x >= x1 - thickness || y < y0 + thickness || y >= y1 - thickness) image.rgba.set([0, 0, 0, 255], (y * image.width + x) * 4);
    }
  }
}

const solidRectangle = (width = 160, height = 120) => png(width, height, (image) => {
  rectangle(image, 20, 20, 140, 100);
  rectangle(image, 4, 4, 8, 8, 1);
});

describe('PNG outline reference', () => {
  it('decodes the RGBA PNG produced by the drawing encoder', async () => {
    const bytes = await png(3, 2, (image) => image.rgba.set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12], 0));
    const image = decodePng(bytes);
    expect(image.width).toBe(3);
    expect(image.height).toBe(2);
    expect([...image.rgba.slice(0, 12)]).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(() => decodePng(new Uint8Array([1, 2, 3]))).toThrow('not a PNG');
  });

  it('crops in original-image coordinates and rejects invalid crops', async () => {
    const image = decodePng(await solidRectangle());
    const cropped = cropImage(image, { x: 10, y: 10, width: 20, height: 20 });
    expect(cropped.width).toBe(20);
    expect(cropped.height).toBe(20);
    expect(() => cropImage(image, { x: 150, y: 10, width: 20, height: 20 })).toThrow('outside');
    expect(() => cropImage(image, { x: -1, y: 0, width: 2, height: 2 })).toThrow('non-negative');
  });

  it('extracts the outer contour, ignores a small mark, and returns a review state', async () => {
    const { reference, overlayPng } = await extractOutlineReference(await solidRectangle(), { sourceName: 'view.png' });
    expect(reference.source).toMatchObject({ width: 160, height: 120, name: 'view.png' });
    expect(reference.source.sha256).toHaveLength(64);
    expect(reference.status).toBe('needs_review');
    expect(reference.candidates).toHaveLength(1);
    expect(reference.candidates[0]!.bbox.min[0]).toBeCloseTo(20, 0);
    expect(reference.candidates[0]!.bbox.min[1]).toBeCloseTo(20, 0);
    expect(reference.candidates[0]!.bbox.max[0]).toBeCloseTo(140, 0);
    expect(reference.candidates[0]!.bbox.max[1]).toBeCloseTo(100, 0);
    expect(reference.candidates[0]!.pixel[0]).toEqual(reference.candidates[0]!.pixel.at(-1));
    const overlay = decodePng(overlayPng);
    expect([...overlay.rgba.slice((50 * overlay.width + 20) * 4, (50 * overlay.width + 20) * 4 + 4)]).toEqual([255, 200, 0, 255]);
  });

  it('keeps ambiguous candidates for review instead of passing silently', async () => {
    const bytes = await png(200, 100, (image) => {
      rectangle(image, 10, 10, 80, 90);
      rectangle(image, 110, 10, 190, 90);
    });
    const { reference } = await extractOutlineReference(bytes);
    expect(reference.candidates).toHaveLength(2);
    expect(reference.status).toBe('needs_review');
    expect(reference.selectedCandidateIds).toEqual([]);
  });

  it('returns no candidate for a blank screenshot', async () => {
    const { reference } = await extractOutlineReference(await png(80, 60, () => {}));
    expect(reference.candidates).toEqual([]);
    expect(reference.status).toBe('needs_review');
  });

  it('composites transparent pixels over white before extracting ink', async () => {
    const bytes = await png(80, 60, (image) => {
      for (let i = 0; i < image.rgba.length; i += 4) image.rgba.set([0, 0, 0, 0], i);
      rectangle(image, 20, 20, 60, 40);
    });
    const { reference } = await extractOutlineReference(bytes);
    expect(reference.candidates).toHaveLength(1);
    expect(reference.candidates[0]!.bbox).toEqual({ min: [20, 20], max: [60, 40] });
  });

  it('rejects a non-integer candidate limit', async () => {
    await expect(extractOutlineReference(await solidRectangle(), { maxCandidates: 1.5 })).rejects.toThrow('integer');
  });

  it('drops a thin component when simplification collapses it below three distinct points', async () => {
    const bytes = await png(40, 40, (image) => rectangle(image, 10, 10, 11, 25, 1));
    const { reference } = await extractOutlineReference(bytes);
    expect(reference.candidates).toEqual([]);
  });

  it('bounds PNG dimensions and inflated output', async () => {
    const huge = await png(3, 2, () => {});
    const hugeView = new DataView(huge.buffer, huge.byteOffset, huge.byteLength);
    hugeView.setUint32(16, 100_000);
    hugeView.setUint32(20, 100_000);
    expect(() => decodePng(huge)).toThrow('too large');
    const oversized = await solidRectangle();
    const oversizedView = new DataView(oversized.buffer, oversized.byteOffset, oversized.byteLength);
    oversizedView.setUint32(16, 80);
    oversizedView.setUint32(20, 60);
    expect(() => decodePng(oversized)).toThrow();
  });

  it('calibrates pixels to model units, confirms one candidate, and round-trips the sidecar', async () => {
    const { reference } = await extractOutlineReference(await solidRectangle());
    const pairs = [
      { pixel: [20, 20] as [number, number], model: [-30, 20] as [number, number] },
      { pixel: [140, 20] as [number, number], model: [30, 20] as [number, number] },
      { pixel: [140, 100] as [number, number], model: [30, -20] as [number, number] },
    ];
    const calibrated = calibrateOutlineReference(reference, pairs);
    expect(calibrated.calibration!.scale).toBeCloseTo(0.5, 12);
    expect(calibrated.calibration!.maxResidual).toBeCloseTo(0, 12);
    expect(calibrated.candidates[0]!.model).not.toBeNull();
    expect(() => calibrateOutlineReference(reference, [
      { pixel: [20, 20], model: [0, 0] },
      { pixel: [140, 20], model: [0, 0] },
    ])).toThrow('model correspondences');
    expect(() => calibrateOutlineReference(reference, [
      { pixel: [160, 20], model: [0, 0] },
      { pixel: [140, 20], model: [10, 0] },
    ])).toThrow('within the source image');
    expect(() => confirmOutlineReference(reference, 'candidate-1')).toThrow('calibrate');
    const incomplete = structuredClone(reference);
    incomplete.calibration = calibrated.calibration;
    incomplete.candidates[0]!.model = null;
    expect(() => confirmOutlineReference(incomplete, 'candidate-1')).toThrow('matching model contour');
    expect(() => confirmOutlineReference(calibrated, 'missing')).toThrow('unknown');
    const confirmed = confirmOutlineReference(calibrated, 'candidate-1');
    expect(confirmed.status).toBe('confirmed');
    const contours = candidateModelContours(confirmed);
    expect(contours).toHaveLength(1);
    const contour = contours[0]!;
    expect(contour[0]).toEqual(contour.at(-1));
    expect(Math.min(...contour.map((p) => p[0]))).toBeCloseTo(-30, 0);
    expect(Math.max(...contour.map((p) => p[1]))).toBeCloseTo(20, 0);
    expect(parseOutlineReference(JSON.stringify(confirmed))).toEqual(confirmed);
    const tampered = structuredClone(confirmed);
    for (const point of tampered.candidates[0]!.model!) point[0] += 1;
    expect(() => parseOutlineReference(JSON.stringify(tampered))).toThrow('inconsistent outline candidate model contour');
    const badCalibration = structuredClone(confirmed);
    badCalibration.calibration!.scale *= 2;
    expect(() => parseOutlineReference(JSON.stringify(badCalibration))).toThrow('inconsistent outline calibration translation');
    const outsideImage = structuredClone(confirmed);
    outsideImage.calibration!.correspondences[0]!.pixel[0] = 160;
    expect(() => parseOutlineReference(JSON.stringify(outsideImage))).toThrow('outside the source image');
    expect(() => calibrateOutlineReference(confirmed, pairs)).toThrow('confirmed');
  });

  it('supports a mirrored view when explicitly requested', async () => {
    const { reference } = await extractOutlineReference(await solidRectangle());
    const calibrated = calibrateOutlineReference(reference, [
      { pixel: [20, 20], model: [30, 20] },
      { pixel: [140, 20], model: [-30, 20] },
      { pixel: [20, 100], model: [30, -20] },
    ], true);
    expect(calibrated.calibration!.reflection).toBe(true);
    expect(calibrated.calibration!.maxResidual).toBeCloseTo(0, 12);
  });

  it('uses the crop for extraction but keeps candidate coordinates on the original screenshot', async () => {
    const { reference } = await extractOutlineReference(await solidRectangle(), { crop: { x: 10, y: 10, width: 140, height: 100 } });
    expect(reference.crop).toEqual({ x: 10, y: 10, width: 140, height: 100 });
    expect(reference.candidates).toHaveLength(1);
    expect(reference.candidates[0]!.bbox.min[0]).toBeCloseTo(20, 0);
    expect(reference.candidates[0]!.bbox.min[1]).toBeCloseTo(20, 0);
  });
});
