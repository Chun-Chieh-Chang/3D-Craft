import { createHash } from 'node:crypto';
import { mkdir, open, realpath, stat } from 'node:fs/promises';
import { basename, dirname, resolve } from 'node:path';
import { z } from 'zod';
import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import { normalizedViewAxes, viewVectors, type ViewAxes, type ViewName } from '@3db/model';
import {
  closeContour,
  compareOutlineSets,
  MAX_OUTLINE_COORDINATE,
  projectDrawingView,
  type Point2,
} from '@3db/regen';
import { RENDER_VIEWS } from './render';
import { AgentError, type CadSession } from './session';
import {
  calibrateOutlineReference,
  candidateModelContours,
  confirmOutlineReference,
  extractOutlineReference,
  extractPdfOutlineReference,
  readOutlineReference,
  renderOutlineOverlay,
  MAX_OUTLINE_CANDIDATES,
  MAX_OUTLINE_CORRESPONDENCES,
  writeOutlineReference,
  writeOutlineTextFile,
  type OutlineReference,
} from './outlineReference';

const filePath = z.string().min(1);
const coordinate = z.number().finite().min(-MAX_OUTLINE_COORDINATE).max(MAX_OUTLINE_COORDINATE);
const point = z.tuple([coordinate, coordinate]);
const correspondences = z.array(z.strictObject({ pixel: point, model: point })).min(2).max(MAX_OUTLINE_CORRESPONDENCES);
const extraction = {
  crop: z.strictObject({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative(), width: z.number().int().positive(), height: z.number().int().positive() }).optional(),
  invert: z.boolean().optional(),
  simplifyTolerance: z.number().finite().nonnegative().optional(),
  minAreaPx: z.number().finite().positive().optional(),
  minPerimeterPx: z.number().finite().positive().optional(),
  maxCandidates: z.number().int().positive().max(MAX_OUTLINE_CANDIDATES).optional(),
  page: z.number().int().positive().optional(),
  minLineWidth: z.number().finite().positive().optional(),
} as const;

const schemas = {
  part_outline_reference: z.union([
    z.strictObject({
      action: z.literal('extract').default('extract'),
      imagePath: filePath,
      sidecarPath: filePath.optional(),
      overlayPath: filePath.optional(),
      ...extraction,
    }),
    z.strictObject({
      action: z.literal('calibrate'),
      sidecarPath: filePath,
      correspondences,
      reflection: z.boolean().optional(),
      imagePath: filePath.optional(),
      overlayPath: filePath.optional(),
    }),
    z.strictObject({
      action: z.literal('confirm'),
      sidecarPath: filePath,
      candidateIds: z.array(z.string().min(1)).min(1),
      imagePath: filePath.optional(),
      overlayPath: filePath.optional(),
    }),
  ]),
  part_verify_outline: z.strictObject({
    referencePath: filePath,
    view: z.enum([...RENDER_VIEWS]).optional(),
    dir: z.tuple([coordinate, coordinate, coordinate]).optional(),
    up: z.tuple([coordinate, coordinate, coordinate]).optional(),
    spacing: z.number().finite().positive().default(0.25),
    tolerance: z.number().finite().nonnegative().default(0.5),
    transform: z.array(coordinate).length(12).optional(),
    reportPath: filePath.optional(),
  }),
} as const;

const DESCRIPTIONS: Record<keyof typeof schemas, string> = {
  part_outline_reference:
    'Creates or updates an outline-reference sidecar in the workspace from a PNG, JPEG or vector PDF. extract finds candidate outer contours and writes a review overlay (PDF paths are read as vectors, not rasterised); calibrate maps pixels to model millimetres; confirm selects the candidates accepted for verification. Candidates remain needs_review until explicitly confirmed.',
  part_verify_outline:
    'Verifies the open part against a confirmed outline reference in one view. Projects the real OCCT shape with exact hidden-line removal and reports one-to-one contour matches, bidirectional Chamfer and Hausdorff distances, tolerance-band excess length and mismatch clusters. Unmatched contours or a Hausdorff distance above tolerance fail acceptance.',
};

export const OUTLINE_TOOLS: Tool[] = (Object.keys(schemas) as (keyof typeof schemas)[]).map((name) => ({
  name,
  description: DESCRIPTIONS[name],
  inputSchema: { ...z.toJSONSchema(schemas[name], { io: 'input' }), type: 'object' } as Tool['inputSchema'],
}));
export const isOutlineTool = (name: string): boolean => name in schemas;

const MAX_PNG_BYTES = 64 * 1024 * 1024;
const IDENTITY = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] };
const json = (value: unknown): CallToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });

function parse<K extends keyof typeof schemas>(name: K, raw: unknown): z.infer<(typeof schemas)[K]> {
  const result = schemas[name].safeParse(raw ?? {});
  if (!result.success) throw new AgentError(`${name}: ${result.error.issues.map((issue) => `${issue.path.join('.') || 'arguments'}: ${issue.message}`).join('; ')}`);
  return result.data as z.infer<(typeof schemas)[K]>;
}

function extension(path: string, ext: string, label: string): void {
  if (!path.toLowerCase().endsWith(ext)) throw new AgentError(`${label} must end in ${ext}`);
}

type ReferenceKind = 'png' | 'jpeg' | 'pdf';
/** P4 accepts PNG and JPEG rasters plus vector PDF; every other format is rejected before any file is read. */
function referenceKind(path: string): ReferenceKind {
  const lower = path.toLowerCase();
  if (lower.endsWith('.png')) return 'png';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'jpeg';
  if (lower.endsWith('.pdf')) return 'pdf';
  throw new AgentError('imagePath must end in .png, .jpg, .jpeg or .pdf');
}

async function readLimitedFile(path: string, limit: number, label: string): Promise<Uint8Array> {
  const file = await open(path, 'r');
  try {
    const buffer = Buffer.allocUnsafe(limit + 1);
    let length = 0;
    while (length <= limit) {
      const { bytesRead } = await file.read(buffer, length, limit + 1 - length, null);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > limit) throw new AgentError(`${label} must be at most ${limit} bytes`);
    return new Uint8Array(buffer.buffer, buffer.byteOffset, length);
  } finally {
    await file.close();
  }
}

async function canonicalPath(path: string): Promise<string> {
  let current = resolve(path);
  const tail: string[] = [];
  for (;;) {
    try {
      return resolve(await realpath(current), ...tail);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(current);
      if (parent === current) return resolve(current, ...tail);
      tail.unshift(basename(current));
      current = parent;
    }
  }
}

async function distinct(paths: readonly string[]): Promise<void> {
  const canonical = await Promise.all(paths.map(canonicalPath));
  const identities = await Promise.all(paths.map(async (path) => {
    try {
      const info = await stat(path, { bigint: true });
      return `${info.dev}:${info.ino}`;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }));
  for (let i = 0; i < canonical.length; i++) for (let j = i + 1; j < canonical.length; j++) {
    const left = canonical[i]!;
    const right = canonical[j]!;
    const samePath = process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
    const sameFile = identities[i] !== null && identities[i] === identities[j];
    if (samePath || sameFile) {
      throw new AgentError('image, sidecar, overlay and report paths must be different files');
    }
  }
}

async function outputPaths(session: CadSession, sidecarPath: string, overlayPath?: string): Promise<{ sidecar: string; overlay?: string }> {
  const sidecar = await session.inside(sidecarPath);
  const overlay = overlayPath === undefined ? undefined : await session.inside(overlayPath);
  await distinct([sidecar, ...(overlay ? [overlay] : [])]);
  return { sidecar, ...(overlay ? { overlay } : {}) };
}

async function writeReference(session: CadSession, sidecar: string, reference: OutlineReference, overlay?: { path: string; png: Uint8Array }): Promise<void> {
  await mkdir(dirname(sidecar), { recursive: true });
  if (overlay) await mkdir(dirname(overlay.path), { recursive: true });
  await writeOutlineReference(sidecar, reference, overlay);
}

function bounds(points: readonly Point2[]): { min: Point2; max: Point2 } {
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

function referenceSummary(reference: OutlineReference) {
  return {
    status: reference.status,
    source: reference.source,
    crop: reference.crop,
    candidateCount: reference.candidates.length,
    candidates: reference.candidates.map((candidate) => ({
      id: candidate.id,
      bbox: candidate.bbox,
      pixelLength: candidate.pixelLength,
      pixelArea: candidate.pixelArea,
      ...(candidate.model ? { modelBox: bounds(candidate.model) } : {}),
    })),
    calibration: reference.calibration
      ? {
          scale: reference.calibration.scale,
          rotation: reference.calibration.rotation,
          reflection: reference.calibration.reflection,
          translation: reference.calibration.translation,
          maxResidual: reference.calibration.maxResidual,
          correspondenceCount: reference.calibration.correspondences.length,
        }
      : null,
    selectedCandidateIds: reference.selectedCandidateIds,
  };
}

async function sourceBytes(session: CadSession, reference: OutlineReference, imagePath: string): Promise<Uint8Array> {
  const full = await session.inside(imagePath);
  const kind = referenceKind(imagePath);
  const bytes = await readLimitedFile(full, MAX_PNG_BYTES, `${kind.toUpperCase()} reference`);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (sha256 !== reference.source.sha256) throw new AgentError('the reference file does not match the outline reference source');
  return bytes;
}

async function outlineReferenceTool(session: CadSession, raw: unknown): Promise<CallToolResult> {
  const a = parse('part_outline_reference', raw);
  if (a.action === 'extract') {
    const kind = referenceKind(a.imagePath);
    const sidecarPath = a.sidecarPath ?? `${a.imagePath}.outline.json`;
    const overlayPath = a.overlayPath ?? `${a.imagePath}.overlay.png`;
    extension(sidecarPath, '.json', 'sidecarPath');
    extension(overlayPath, '.png', 'overlayPath');
    const image = await session.inside(a.imagePath);
    const paths = await outputPaths(session, sidecarPath, overlayPath);
    await distinct([image, paths.sidecar, paths.overlay!]);
    const bytes = await readLimitedFile(image, MAX_PNG_BYTES, `${kind.toUpperCase()} reference`);
    if (a.page !== undefined && kind !== 'pdf') throw new AgentError('page is only supported for PDF references');
    if (a.minLineWidth !== undefined && kind !== 'pdf') throw new AgentError('minLineWidth is only supported for PDF references');
    const options = {
      sourceName: await session.workspaceRelative(a.imagePath),
      ...(a.crop ? { crop: a.crop } : {}),
      ...(a.invert !== undefined ? { invert: a.invert } : {}),
      ...(a.simplifyTolerance !== undefined ? { simplifyTolerance: a.simplifyTolerance } : {}),
      ...(a.minAreaPx !== undefined ? { minAreaPx: a.minAreaPx } : {}),
      ...(a.minPerimeterPx !== undefined ? { minPerimeterPx: a.minPerimeterPx } : {}),
      ...(a.maxCandidates !== undefined ? { maxCandidates: a.maxCandidates } : {}),
      ...(a.page !== undefined ? { page: a.page } : {}),
      ...(a.minLineWidth !== undefined ? { minLineWidth: a.minLineWidth } : {}),
    };
    const extracted = kind === 'pdf' ? await extractPdfOutlineReference(bytes, options) : await extractOutlineReference(bytes, options);
    await writeReference(session, paths.sidecar, extracted.reference, { path: paths.overlay!, png: extracted.overlayPng });
    return json({ action: a.action, sidecarPath: paths.sidecar, overlayPath: paths.overlay, ...referenceSummary(extracted.reference) });
  }

  extension(a.sidecarPath, '.json', 'sidecarPath');
  const sidecar = await session.inside(a.sidecarPath);
  let reference = await readOutlineReference(sidecar);
  if (a.action === 'calibrate') reference = calibrateOutlineReference(reference, a.correspondences, a.reflection ?? false);
  else reference = confirmOutlineReference(reference, a.candidateIds);

  let overlay: { path: string; png: Uint8Array } | undefined;
  if (a.imagePath !== undefined) {
    if (a.overlayPath !== undefined) extension(a.overlayPath, '.png', 'overlayPath');
    const bytes = await sourceBytes(session, reference, a.imagePath);
    const overlayPath = a.overlayPath ?? `${a.sidecarPath}.overlay.png`;
    const full = await session.inside(overlayPath);
    await distinct([await session.inside(a.imagePath), sidecar, full]);
    overlay = { path: full, png: await renderOutlineOverlay(reference, bytes) };
  } else if (a.overlayPath !== undefined) {
    throw new AgentError('imagePath is required when overlayPath is given');
  }
  await writeReference(session, sidecar, reference, overlay);
  return json({ action: a.action, sidecarPath: sidecar, ...(overlay ? { overlayPath: overlay.path } : {}), ...referenceSummary(reference) });
}

function flatContour(line: readonly number[]): Point2[] {
  if (line.length < 6 || line.length % 2 !== 0 || !line.every(Number.isFinite)) throw new AgentError('the projected outline contains an invalid contour');
  const points = Array.from({ length: line.length / 2 }, (_, i) => [line[i * 2]!, line[i * 2 + 1]!] as Point2);
  if (new Set(points.map(([x, y]) => `${x},${y}`)).size < 3) throw new AgentError('the projected outline contains a degenerate contour');
  return closeContour(points);
}

function axesOf(a: z.infer<typeof schemas.part_verify_outline>): ViewAxes {
  if (a.dir !== undefined || a.up !== undefined) {
    if (a.view !== undefined) throw new AgentError('give either view or dir and up, not both');
    if (a.dir === undefined || a.up === undefined) throw new AgentError('dir and up must be given together');
    try {
      return normalizedViewAxes({ dir: a.dir, up: a.up });
    } catch {
      throw new AgentError('dir must not be zero and up must not be parallel to dir');
    }
  }
  if (a.view === undefined) throw new AgentError('view is required, or give dir and up');
  return normalizedViewAxes(viewVectors(a.view as ViewName));
}

export { compareOutlineSets } from '@3db/regen';
async function verifyOutlineTool(session: CadSession, raw: unknown): Promise<CallToolResult> {
  const a = parse('part_verify_outline', raw);
  extension(a.referencePath, '.json', 'referencePath');
  if (a.reportPath !== undefined) extension(a.reportPath, '.json', 'reportPath');
  const referencePath = await session.inside(a.referencePath);
  const reportPath = a.reportPath === undefined ? undefined : await session.inside(a.reportPath);
  const axes = axesOf(a);
  const reference = await readOutlineReference(referencePath);
  if (reportPath) {
    if (reference.source.name === undefined) throw new AgentError('the outline reference must name its source image before writing a report');
    const sourcePath = await session.inside(reference.source.name);
    await distinct([referencePath, reportPath, sourcePath]);
  }
  const referenceContours = candidateModelContours(reference);
  const target = session.shapeForView();
  if (!target) throw new AgentError('the part has no solid body to verify yet: build or open a part first');
  const kernel = session.kernelForView;
  const made = [...target.made];
  let shape = target.shape;
  let actualContours: Point2[][];
  try {
    if (a.transform !== undefined) {
      shape = kernel.transformed(shape, a.transform);
      made.push(shape);
    }
    const projection = projectDrawingView(kernel, [{ shape, pose: IDENTITY, mirrored: false }], axes, undefined, false, true);
    if (!projection.outline || projection.outline.length === 0) throw new AgentError('the part has no outer contour in this view');
    actualContours = projection.outline.map(flatContour);
  } finally {
    for (const id of made.reverse()) kernel.release(id);
  }
  const comparison = compareOutlineSets(referenceContours, actualContours, a.spacing, a.tolerance);
  const report = {
    view: a.view ?? 'custom',
    axes,
    referencePath,
    referenceStatus: reference.status,
    referenceSource: reference.source,
    spacing: a.spacing,
    tolerance: a.tolerance,
    referenceContourCount: referenceContours.length,
    actualContourCount: actualContours.length,
    ...comparison,
  };
  if (reportPath) {
    await mkdir(dirname(reportPath), { recursive: true });
    await writeOutlineTextFile(reportPath, `${JSON.stringify({ ...report, referenceContours, actualContours }, null, 2)}\n`);
  }
  return json({ ...report, ...(reportPath ? { reportPath } : {}) });
}

export async function callOutlineTool(session: CadSession, name: string, raw: unknown): Promise<CallToolResult> {
  if (name === 'part_outline_reference') return outlineReferenceTool(session, raw);
  if (name === 'part_verify_outline') return verifyOutlineTool(session, raw);
  throw new AgentError(`no outline tool ${name}`);
}
