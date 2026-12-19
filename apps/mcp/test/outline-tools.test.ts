import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, mkdirSync, linkSync, truncateSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import jpeg from 'jpeg-js';
import { encodeShade, type ShadeRaster } from '@3db/drawing';
import { CadSession } from '../src/session';
import { callTool, TOOLS } from '../src/server';
import { PLATE_WITH_HOLE } from '../src/examples';
import { compareOutlineSets } from '../src/outlineTools';
import type { RgbaImage } from '../src/outlineReference';

let root: string;
let session: CadSession;

function text(result: CallToolResult): string {
  const item = result.content.find((entry) => entry.type === 'text');
  if (!item || item.type !== 'text') throw new Error('expected a text result');
  return item.text;
}

function data(result: CallToolResult): any {
  expect(result.isError, text(result)).toBeFalsy();
  return JSON.parse(text(result));
}

function refused(result: CallToolResult, pattern: RegExp): void {
  expect(result.isError).toBe(true);
  expect(text(result)).toMatch(pattern);
}

async function referencePng(): Promise<Uint8Array> {
  const width = 160;
  const height = 120;
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  const image: RgbaImage = { width, height, rgba };
  for (let y = 20; y <= 100; y++) {
    for (let x = 20; x <= 140; x++) {
      if (x < 24 || x >= 136 || y < 24 || y >= 96) image.rgba.set([0, 0, 0, 255], (y * width + x) * 4);
    }
  }
  const depth = new Float32Array(width * height);
  depth.fill(-Infinity);
  const raster: ShadeRaster = { width, height, px: 1, box: { min: [0, 0], max: [width, height] }, rgba, depth };
  return (await encodeShade(raster)).png;
}

const correspondences = [
  { pixel: [20, 20] as [number, number], model: [-30, 20] as [number, number] },
  { pixel: [140, 20] as [number, number], model: [30, 20] as [number, number] },
  { pixel: [140, 100] as [number, number], model: [30, -20] as [number, number] },
];

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), '3db-mcp-outline-'));
  session = await CadSession.create({ root, locale: 'zh-TW' });
  data(await callTool(session, 'part_new', {}));
  const built = data(await callTool(session, 'apply_commands', { commands: PLATE_WITH_HOLE }));
  expect(built.committed).toBe(true);
  writeFileSync(join(root, 'reference.png'), await referencePng());
}, 30_000);

afterAll(() => {
  session.dispose();
  rmSync(root, { recursive: true, force: true });
});

describe('outline contour matching', () => {
  it('matches one-to-one and leaves extra contours unmatched instead of reusing a match', () => {
    const square: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    const far: [number, number][] = [[100, 0], [110, 0], [110, 10], [100, 10], [100, 0]];
    const report = compareOutlineSets([square, far], [square], 0.25, 0.5);
    expect(report.accepted).toBe(false);
    expect(report.matchedContourCount).toBe(1);
    expect(report.unmatchedReference).toBe(1);
    expect(report.unmatchedActual).toBe(0);
    expect(report.maxHausdorff).toBeNull();
    expect(report.matches[0]).toMatchObject({ referenceIndex: 0, actualIndex: 0, hausdorff: 0, accepted: true });
    expect(report.unmatched[0]).toMatchObject({ side: 'reference', index: 1, length: 40 });
  });

  it('rejects extreme spacing before contour comparison allocates samples', () => {
    const square: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    expect(() => compareOutlineSets([square], [square], Number.MIN_VALUE, 0.5)).toThrow('budget');
  });

  it('finds an acceptable one-to-one assignment that greedy matching misses', () => {
    const square = (x: number): [number, number][] => [[x, 0], [x + 10, 0], [x + 10, 10], [x, 10], [x, 0]];
    const report = compareOutlineSets([square(1), square(2)], [square(0), square(-1)], 0.25, 2.5);
    expect(report.accepted).toBe(true);
    expect(report.matches.map((match) => [match.referenceIndex, match.actualIndex, match.hausdorff])).toEqual([[0, 1, 2], [1, 0, 2]]);
  });

  it('reports bidirectional excess and clusters for a shifted contour', () => {
    const square: [number, number][] = [[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]];
    const shifted: [number, number][] = square.map(([x, y]) => [x + 20, y]);
    const report = compareOutlineSets([square], [shifted], 0.25, 0.5);
    expect(report.accepted).toBe(false);
    expect(report.maxHausdorff).toBeCloseTo(20, 12);
    expect(report.referenceExcessLength).toBeCloseTo(40, 12);
    expect(report.actualExcessLength).toBeCloseTo(40, 12);
    expect(report.mismatchClusterCount).toBe(2);
  });
});

describe('outline MCP tools', () => {
  it('registers both tools with input-mode schemas that leave defaulted arguments optional', () => {
    expect(TOOLS.map((tool) => tool.name)).toEqual(expect.arrayContaining(['part_outline_reference', 'part_verify_outline']));
    const branches = (name: string) => (TOOLS.find((tool) => tool.name === name)!.inputSchema as unknown as { anyOf: { properties: Record<string, unknown>; required?: string[] }[] }).anyOf;
    const extract = branches('part_outline_reference').find((branch) => 'imagePath' in branch.properties)!;
    expect(extract.required ?? []).not.toContain('action');
    const verify = TOOLS.find((tool) => tool.name === 'part_verify_outline')!.inputSchema as { properties: Record<string, unknown>; required?: string[] };
    expect(verify.required ?? []).not.toContain('spacing');
    expect(verify.required ?? []).not.toContain('tolerance');
  });

  it('extracts, calibrates, confirms and verifies a screenshot against exact HLR', async () => {
    const extracted = data(await callTool(session, 'part_outline_reference', { imagePath: 'reference.png' }));
    expect(extracted).toMatchObject({ action: 'extract', status: 'needs_review', candidateCount: 1, selectedCandidateIds: [] });
    expect(extracted.sidecarPath).toBe(join(root, 'reference.png.outline.json'));
    expect(extracted.overlayPath).toBe(join(root, 'reference.png.overlay.png'));

    const calibrated = data(await callTool(session, 'part_outline_reference', {
      action: 'calibrate',
      sidecarPath: 'reference.png.outline.json',
      correspondences,
      imagePath: 'reference.png',
    }));
    expect(calibrated.status).toBe('needs_review');
    expect(calibrated.calibration.scale).toBeCloseTo(0.5, 12);
    expect(calibrated.calibration.maxResidual).toBeCloseTo(0, 12);

    const confirmed = data(await callTool(session, 'part_outline_reference', {
      action: 'confirm',
      sidecarPath: 'reference.png.outline.json',
      candidateIds: [calibrated.candidates[0].id],
      imagePath: 'reference.png',
    }));
    expect(confirmed).toMatchObject({ status: 'confirmed', selectedCandidateIds: ['candidate-1'] });

    const before = session.liveShapes();
    const verified = data(await callTool(session, 'part_verify_outline', {
      referencePath: 'reference.png.outline.json',
      view: 'top',
      spacing: 0.25,
      tolerance: 0.01,
      reportPath: 'reports/top.json',
    }));
    expect(verified.accepted).toBe(true);
    expect(verified.referenceContourCount).toBe(1);
    expect(verified.actualContourCount).toBe(1);
    expect(verified.matchedContourCount).toBe(1);
    expect(verified.maxHausdorff).toBeLessThan(1e-6);
    expect(verified.referenceExcessLength).toBe(0);
    expect(verified.actualExcessLength).toBe(0);
    expect(verified.mismatchClusterCount).toBe(0);
    expect(session.liveShapes()).toBe(before);
    const saved = JSON.parse(readFileSync(join(root, 'reports/top.json'), 'utf8'));
    expect(saved.actualContours).toHaveLength(1);
    expect(saved.referenceContours).toHaveLength(1);
  }, 30_000);

  it('fails acceptance for a transformed part and releases the transformed shape', async () => {
    const extracted = data(await callTool(session, 'part_outline_reference', { imagePath: 'reference.png', sidecarPath: 'transform.outline.json', overlayPath: 'transform.overlay.png' }));
    data(await callTool(session, 'part_outline_reference', { action: 'calibrate', sidecarPath: 'transform.outline.json', correspondences }));
    data(await callTool(session, 'part_outline_reference', { action: 'confirm', sidecarPath: 'transform.outline.json', candidateIds: [extracted.candidates[0].id] }));
    const before = session.liveShapes();
    const verified = data(await callTool(session, 'part_verify_outline', {
      referencePath: 'transform.outline.json',
      view: 'top',
      transform: [1, 0, 0, 5, 0, 1, 0, 0, 0, 0, 1, 0],
      tolerance: 0.5,
    }));
    expect(verified.accepted).toBe(false);
    expect(verified.maxHausdorff).toBeCloseTo(5, 6);
    expect(verified.mismatchClusterCount).toBeGreaterThan(0);
    expect(session.liveShapes()).toBe(before);
  }, 30_000);

  it('refuses unconfirmed or tampered sidecars and invalid view axes', async () => {
    const extracted = data(await callTool(session, 'part_outline_reference', { imagePath: 'reference.png', sidecarPath: 'review.outline.json', overlayPath: 'review.overlay.png' }));
    refused(await callTool(session, 'part_verify_outline', { referencePath: 'review.outline.json', view: 'top' }), /not confirmed/);

    const tampered = JSON.parse(readFileSync(join(root, 'review.outline.json'), 'utf8'));
    tampered.candidates[0].pixel[0][0] += 1;
    writeFileSync(join(root, 'tampered.outline.json'), JSON.stringify(tampered));
    refused(await callTool(session, 'part_verify_outline', { referencePath: 'tampered.outline.json', view: 'top' }), /invalid outline candidate|inconsistent/i);

    const crowded = JSON.parse(readFileSync(join(root, 'review.outline.json'), 'utf8'));
    crowded.candidates = Array.from({ length: 65 }, (_, i) => ({ ...crowded.candidates[0], id: `candidate-${i + 1}` }));
    writeFileSync(join(root, 'crowded.outline.json'), JSON.stringify(crowded));
    refused(await callTool(session, 'part_verify_outline', { referencePath: 'crowded.outline.json', view: 'top' }), /too many outline candidates/);

    refused(await callTool(session, 'part_verify_outline', { referencePath: 'review.outline.json', dir: [0, 0, 0], up: [0, 1, 0] }), /dir must not be zero/);
    refused(await callTool(session, 'part_verify_outline', { referencePath: 'review.outline.json', view: 'top', dir: [0, -1, 0], up: [0, 0, -1] }), /either view or dir and up/);
    refused(await callTool(session, 'part_verify_outline', { referencePath: 'review.outline.json', view: 'top', transform: Array(12).fill(1e200) }), /too big|within/i);
    refused(await callTool(session, 'part_outline_reference', { imagePath: 'reference.png', maxCandidates: 65 }), /too big|at most/i);
    expect(extracted.status).toBe('needs_review');
  });

  it('refuses hard-link aliases before any output can overwrite the source image', async () => {
    linkSync(join(root, 'reference.png'), join(root, 'hardlink.json'));
    refused(await callTool(session, 'part_outline_reference', { imagePath: 'reference.png', sidecarPath: 'hardlink.json', overlayPath: 'hardlink.overlay.png' }), /different files/);
    expect(readFileSync(join(root, 'reference.png')).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    linkSync(join(root, 'reference.png'), join(root, 'report-hardlink.json'));
    refused(await callTool(session, 'part_verify_outline', { referencePath: 'transform.outline.json', view: 'top', reportPath: 'report-hardlink.json' }), /different files/);
    expect(readFileSync(join(root, 'reference.png')).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const nameless = JSON.parse(readFileSync(join(root, 'transform.outline.json'), 'utf8'));
    delete nameless.source.name;
    writeFileSync(join(root, 'nameless.outline.json'), JSON.stringify(nameless));
    linkSync(join(root, 'reference.png'), join(root, 'nameless-report.json'));
    refused(await callTool(session, 'part_verify_outline', { referencePath: 'nameless.outline.json', view: 'top', reportPath: 'nameless-report.json' }), /must name its source image/);
    expect(readFileSync(join(root, 'reference.png')).subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('rejects oversized PNG and sidecar files before reading their contents', async () => {
    writeFileSync(join(root, 'large.png'), '');
    truncateSync(join(root, 'large.png'), 64 * 1024 * 1024 + 1);
    refused(await callTool(session, 'part_outline_reference', { imagePath: 'large.png' }), /at most 67108864 bytes/);
    writeFileSync(join(root, 'large.outline.json'), '');
    truncateSync(join(root, 'large.outline.json'), 16 * 1024 * 1024 + 1);
    refused(await callTool(session, 'part_verify_outline', { referencePath: 'large.outline.json', view: 'top' }), /at most 16777216 bytes/);
  });

  it('leaves the sidecar unchanged when staging or writing its overlay fails', async () => {
    const extracted = data(await callTool(session, 'part_outline_reference', { imagePath: 'reference.png', sidecarPath: 'atomic.outline.json', overlayPath: 'atomic.overlay.png' }));
    const before = readFileSync(join(root, 'atomic.outline.json'), 'utf8');
    mkdirSync(join(root, 'blocked.overlay.png'));
    const result = await callTool(session, 'part_outline_reference', {
      action: 'calibrate',
      sidecarPath: 'atomic.outline.json',
      correspondences,
      imagePath: 'reference.png',
      overlayPath: 'blocked.overlay.png',
    });
    expect(result.isError).toBe(true);
    expect(readFileSync(join(root, 'atomic.outline.json'), 'utf8')).toBe(before);
    expect(JSON.parse(before).status).toBe('needs_review');
    expect(extracted.status).toBe('needs_review');
    expect(readdirSync(root).some((name) => name.endsWith('.tmp'))).toBe(false);

    mkdirSync(join(root, 'blocked-sidecar.json'));
    writeFileSync(join(root, 'preserved.overlay.png'), 'unchanged');
    const sidecarFailure = await callTool(session, 'part_outline_reference', {
      imagePath: 'reference.png',
      sidecarPath: 'blocked-sidecar.json',
      overlayPath: 'preserved.overlay.png',
    });
    expect(sidecarFailure.isError).toBe(true);
    expect(readFileSync(join(root, 'preserved.overlay.png'), 'utf8')).toBe('unchanged');
    expect(readdirSync(root).some((name) => name.endsWith('.tmp'))).toBe(false);

    mkdirSync(join(root, 'blocked-report.json'));
    refused(await callTool(session, 'part_verify_outline', {
      referencePath: 'reference.png.outline.json',
      view: 'top',
      reportPath: 'blocked-report.json',
    }), /regular file/);
    expect(readdirSync(root).some((name) => name.endsWith('.tmp'))).toBe(false);
  });

  it('keeps files in the workspace and refuses to update a sidecar from a different PNG', async () => {
    refused(await callTool(session, 'part_outline_reference', { imagePath: '../escape.png' }), /outside the workspace/);
    symlinkSync(root, join(root, 'alias'), 'junction');
    refused(await callTool(session, 'part_outline_reference', { imagePath: 'reference.png', sidecarPath: 'alias.outline.json', overlayPath: 'alias/reference.png' }), /different files/);
    const extracted = data(await callTool(session, 'part_outline_reference', { imagePath: 'reference.png', sidecarPath: 'source-check.outline.json', overlayPath: 'source-check.overlay.png' }));
    data(await callTool(session, 'part_outline_reference', { action: 'calibrate', sidecarPath: 'source-check.outline.json', correspondences }));
    writeFileSync(join(root, 'changed.png'), Buffer.concat([readFileSync(join(root, 'reference.png')), Buffer.from([0])]));
    refused(await callTool(session, 'part_outline_reference', {
      action: 'confirm',
      sidecarPath: 'source-check.outline.json',
      candidateIds: [extracted.candidates[0].id],
      imagePath: 'changed.png',
    }), /does not match/);
    const unchanged = JSON.parse(readFileSync(join(root, 'source-check.outline.json'), 'utf8'));
    expect(unchanged.status).toBe('needs_review');
  });

  it('extracts JPEG and vector PDF references through the tool, and checks their source bytes', async () => {
    const rgba = new Uint8ClampedArray(160 * 120 * 4).fill(255);
    for (let y = 20; y < 100; y++) for (let x = 20; x < 140; x++) {
      if (x < 24 || x >= 136 || y < 24 || y >= 96) rgba.set([0, 0, 0, 255], (y * 160 + x) * 4);
    }
    writeFileSync(join(root, 'reference.jpg'), Buffer.from(jpeg.encode({ data: rgba, width: 160, height: 120 }, 95).data));

    const jpegRef = data(await callTool(session, 'part_outline_reference', { imagePath: 'reference.jpg', sidecarPath: 'jpeg.outline.json', overlayPath: 'jpeg.overlay.png' }));
    expect(jpegRef.candidateCount).toBeGreaterThan(0);
    expect(jpegRef.source.name).toBe('reference.jpg');
    const jpegOverlay = data(await callTool(session, 'part_outline_reference', { action: 'calibrate', sidecarPath: 'jpeg.outline.json', correspondences, imagePath: 'reference.jpg' }));
    expect(jpegOverlay.calibration).not.toBeNull();

    const content = '20 20 m 140 20 l 140 100 l 20 100 l h S\n';
    const pdf = `%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 120] /Contents 4 0 R /Resources << >> >>\nendobj\n4 0 obj\n<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n`;
    writeFileSync(join(root, 'vector.pdf'), pdf);
    const pdfRef = data(await callTool(session, 'part_outline_reference', { imagePath: 'vector.pdf', sidecarPath: 'pdf.outline.json', overlayPath: 'pdf.overlay.png' }));
    expect(pdfRef.source).toMatchObject({ width: 600, height: 360, name: 'vector.pdf' });
    expect(pdfRef.candidateCount).toBe(1);
    const pdfOverlay = data(await callTool(session, 'part_outline_reference', {
      action: 'calibrate',
      sidecarPath: 'pdf.outline.json',
      correspondences: [
        { pixel: [60, 60], model: [-30, 20] },
        { pixel: [420, 60], model: [30, 20] },
        { pixel: [420, 300], model: [30, -20] },
      ],
      imagePath: 'vector.pdf',
    }));
    expect(pdfOverlay.calibration).not.toBeNull();

    refused(await callTool(session, 'part_outline_reference', { imagePath: 'reference.gif' }), /must end in .png, .jpg, .jpeg or .pdf/);
    refused(await callTool(session, 'part_outline_reference', { action: 'confirm', sidecarPath: 'pdf.outline.json', candidateIds: [pdfRef.candidates[0].id], imagePath: 'reference.jpg' }), /does not match/);
  });
});
