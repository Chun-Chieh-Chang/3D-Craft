/**
 * One part, open for an AI agent (ADR 0237). The agent changes the part only with the commands of `@3db/model` (`Command`), the same commands the app
 * sends: there is no way to run code. A batch of commands is one transaction: every command must apply, and the rebuild must not break a feature that
 * was not broken before; otherwise nothing is kept. Every answer gives the real figures of the part as built (status of each feature, volume, area,
 * box), so the agent checks its work on the geometry and not on a picture alone.
 */
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { setLocale, type Locale } from '@3db/i18n';
import { AgentError, messageOf } from '@3db/autodraw';
import { applyCommand, createEmptyPart, parsePart, type Command, type PartDoc, type Ref } from '@3db/model';
import { Kernel, isTrap, type MassProps, type ShapeId } from '@3db/kernel';
import { PlaneGcsSolver } from '@3db/sketch';
import { BudgetError, exportFaces, reconstructImported, RebuildTimeoutError, RecognizeError, Regenerator, type FeatureResult, type RebuildResult, type ReconstructReport } from '@3db/regen';
import { edgeFingerprint, faceFingerprint } from '@3db/naming';
import { exportPartStep, readPartFile, writePartFile, writeStl, writeThreeMf, isOwnMtl, modelMesh, objName, writeGlb, writeObj } from '@3db/io';
import { heapOf, shouldRestartHeap, HEAP_GROWTH_LIMIT } from '../../web/src/worker/heap';
import { isCommandType } from './commandTypes';
import { assessSketchHygiene, type SketchHygieneReport } from './sketchHygiene';
import { RebuildRunner, resolveRebuildWorkerUrl, type SerializedRebuildResult } from './rebuildRunner';
import { buildSourceProvider, hasDerivedBody, loadDerivedSourcesTree, type SerializedDerivedSource } from './derivedSources';

export { AgentError, messageOf };

export const DEFAULT_REBUILD_TIMEOUT_MS = 45_000;

export interface SessionOptions {
  /** The only folder whose files the agent may read or write. */
  root: string;
  locale?: Locale;
  /** How much the kernel heap may grow before the kernel is loaded again (ADR 0126); a parameter so that a test can reach it. */
  heapLimit?: number;
  /** Default rebuild timeout in milliseconds for `apply()` (defaults to 45 s, below the 60 s MCP client timeout). */
  timeoutMs?: number;
  /**
   * Run `apply()` rebuilds inside an isolated `worker_threads` Worker so single-feature OCCT WASM hangs can be terminated hard (ADR 0306).
   * Defaults to true whenever `rebuildWorker.mjs` is present; passing `true` explicitly throws if `rebuildWorker.mjs` is missing.
   */
  isolateRebuild?: boolean;
}

export interface FeatureRow {
  id: string;
  type: string;
  name: string;
  status: FeatureResult['status'];
  /** Rebuild time of this feature in milliseconds (rounded to 0.1 ms). */
  ms: number;
  message?: string;
  warnings?: string[];
  /** A sketch: how it is defined (`fully`, `under`, `over`, …) and its degrees of freedom. */
  sketch?: { status: string; dof: number; problems: string[] };
}

export interface BodyRow {
  id: string;
  name: string;
  kind: 'solid' | 'surface' | 'curve';
  reference: boolean;
  faces: number;
  volume: number;
  area: number;
}

export interface PartSummary {
  path: string | null;
  features: FeatureRow[];
  bodies: BodyRow[];
  /** The bodies that make the part (no reference and no surface bodies), as one; null when there is none. */
  mass: { volume: number; area: number; center: [number, number, number] } | null;
  /** The box round all bodies (from a mesh, within 0.01 mm); null when there is no body. */
  box: { min: [number, number, number]; max: [number, number, number]; size: [number, number, number] } | null;
  rebuildMs: number;
}

export interface ApplyReport {
  /** True when the batch is kept. */
  committed: boolean;
  dryRun: boolean;
  /** True when the rebuild was aborted cooperatively because it exceeded the time budget. */
  timedOut?: true;
  /** Why the batch was refused, with the index of the command when one command was the cause. */
  error?: { message: string; command?: number };
  /** Features that the batch made fail (new features, or features that were ok before). */
  broken: FeatureRow[];
  /** The part as the batch would leave it (also when refused or a dry run: what the agent would get). */
  after: PartSummary;
  /** Volume after minus volume before, of the part's own bodies. */
  volumeChange: number;
  /**
   * Each feature the batch adds or changes that rebuilt, with the volume it added (+) or removed (−) at its own place in the tree. A cut or a boss that
   * changes no volume is marked `noEffect`: it rebuilt (status ok) and did nothing. A later feature that cuts the same material does not hide it here.
   */
  featureVolumes?: { id: string; name: string; type: string; volumeChange: number; noEffect?: true }[];
  /**
   * Rebuild time in milliseconds for each feature added or changed by this batch (rounded to 0.1 ms).
   * Check this alongside `after.rebuildMs` and `after.features[].ms` to spot slow features early.
   */
  featureMs?: { id: string; name: string; type: string; ms: number }[];
  /** Present when any active sketch is under-defined (dof > 0) or has no constraints; part_verify_against_2d fails until every sketch is fully defined. */
  sketchHygiene?: SketchHygieneReport;
}

/** Features that never change a solid's volume: no point measuring them. */
const NO_VOLUME = new Set(['sketch', 'refPlane', 'refAxis', 'refPoint', 'coordSystem', 'helix', 'projectedCurve']);
/** What counts as no change: a millionth of the part's volume, at least 1e-6 mm³ (the integration's noise is far below it). */
const noEffect = (change: number, volume: number) => Math.abs(change) <= Math.max(1e-6, 1e-6 * Math.abs(volume));

export interface ElementQuery {
  kind: 'face' | 'edge' | 'vertex';
  /** Only faces of this surface type (`plane`, `cylinder`, …) or edges of this curve type (`line`, `circle`, …). */
  type?: string;
  /** Only planar faces whose outward normal is within 1° of this direction, or straight edges parallel to it. */
  direction?: [number, number, number];
  /** Only elements of this body. */
  body?: string;
  limit?: number;
}

export interface ElementRow {
  /** The reference to give a command (`setEdges`, `setShell`, a sketch plane, …), as is. */
  ref: Ref;
  body: string;
  type?: string;
  area?: number;
  length?: number;
  center?: number[];
  normal?: number[] | null;
  dir?: number[] | null;
  radius?: number;
  /** An edge with the same face on both sides (a cylinder's seam): not a corner between two faces. */
  seam?: boolean;
}

/** One rebuild of the part, as the agent is told of it (ADR 0237): what caused it, whether it was kept, and how it ended. */
export interface RebuildEvent {
  seq: number;
  at: string;
  /** `sync`: the open app sent its part (ADR 0238). */
  cause: 'new' | 'open' | 'apply' | 'undo' | 'sync';
  committed: boolean;
  dryRun?: boolean;
  features: number;
  failed: string[];
  volume: number | null;
  ms: number;
}

export type ExportFormat = 'step' | 'stl' | '3mf' | 'obj' | 'glb';
export const EXPORT_FORMATS: readonly ExportFormat[] = ['step', 'stl', '3mf', 'obj', 'glb'];
/** Public export budget: sub-0.1-micron tessellation is not accepted through agent tools. */
export const MIN_MESH_TOLERANCE = 0.0001;

const MAX_COMMANDS = 200;
const MAX_EVENTS = 50;
const ANGLE_1_DEG = Math.cos((1 * Math.PI) / 180);

/** A file strictly inside `base` (not `base` itself, no `..` step). */
function under(base: string, path: string): boolean {
  const rel = relative(base, path);
  return !(rel === '' || rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..'));
}

/** Where a path really is: the real path of its deepest existing part, followed by the parts that do not exist yet. */
async function located(path: string): Promise<string> {
  const rest: string[] = [];
  let head = path;
  for (;;) {
    try {
      return join(await realpath(head), ...rest);
    } catch {
      const up = dirname(head);
      if (up === head) return path;
      rest.unshift(basename(head));
      head = up;
    }
  }
}

export class CadSession {
  private kernel!: Kernel;
  private solver!: PlaneGcsSolver;
  private regen!: Regenerator;
  private heapBase: number | null = null;
  /** How many times the kernel was loaded again because its heap grew (ADR 0126). */
  restarts = 0;
  private readonly blobs = new Map<string, Uint8Array>();
  doc: PartDoc = createEmptyPart();
  path: string | null = null;
  private result!: RebuildResult;
  private readonly undoStack: PartDoc[] = [];
  readonly root: string;
  readonly heapLimit: number;
  readonly timeoutMs: number;
  readonly locale: Locale;
  readonly isolateOption: boolean | undefined;
  private readonly disposers: (() => void)[] = [];
  private readonly runner: RebuildRunner | null;
  private workerShapes: ShapeId[] = [];
  /** The last rebuilds, newest last. */
  readonly events: RebuildEvent[] = [];
  private eventSeq = 0;
  /** Told of every rebuild event (the server sends it to the agent as a notification). */
  onEvent: ((e: RebuildEvent) => void) | null = null;

  private constructor(options: SessionOptions) {
    this.root = resolve(options.root);
    this.heapLimit = options.heapLimit ?? HEAP_GROWTH_LIMIT;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_REBUILD_TIMEOUT_MS;
    this.locale = options.locale ?? 'zh-TW';
    this.isolateOption = options.isolateRebuild;
    setLocale(this.locale);
    const workerUrl = resolveRebuildWorkerUrl();
    if (options.isolateRebuild === true && !workerUrl) {
      throw new Error('isolateRebuild is enabled but rebuildWorker.mjs was not found; run npm -w @3db/mcp run build');
    }
    this.runner = options.isolateRebuild !== false && workerUrl ? new RebuildRunner(workerUrl, this.heapLimit) : null;
  }

  /** Registers a cleanup hook run when `dispose()` is called (used by `AssemblySession` to terminate its isolated worker). */
  onDispose(fn: () => void): void {
    this.disposers.push(fn);
  }

  /** True when `apply()` rebuilds run in an isolated `worker_threads` Worker (ADR 0306). */
  get isolated(): boolean {
    return this.runner !== null;
  }

  /** Number of times the isolated rebuild worker was terminated (hard timeout or crash) and replaced. */
  get workerRestarts(): number {
    return this.runner?.restarts ?? 0;
  }

  static async create(options: SessionOptions): Promise<CadSession> {
    const s = new CadSession(options);
    s.solver = await PlaneGcsSolver.create();
    await s.loadKernel();
    await s.rebuild(s.doc);
    return s;
  }

  private async loadKernel(): Promise<void> {
    this.workerShapes.length = 0;
    this.kernel = await Kernel.load();
    this.heapBase = heapOf(this.kernel.oc);
    this.regen = new Regenerator(this.kernel, this.solver, this.blobs);
  }

  private releaseShapes(shapes: ShapeId[]): void {
    for (const s of shapes) {
      try {
        this.kernel.release(s);
      } catch {
        // already released or kernel replaced
      }
    }
  }

  private releaseWorkerShapes(): void {
    if (this.workerShapes.length === 0) return;
    const old = this.workerShapes;
    this.workerShapes = [];
    this.releaseShapes(old);
  }

  /** Rehydrates serialized BinTools shapes from the rebuild worker into `this.kernel`, returning the RebuildResult and newly allocated ShapeIds. */
  private rehydrateWorkerResult(wire: SerializedRebuildResult): { result: RebuildResult; shapes: ShapeId[] } {
    const shapes: ShapeId[] = [];
    try {
      const bodies: RebuildResult['bodies'] = wire.bodies.map(({ shapeBytes, ...rest }) => {
        const shape = this.kernel.shapeFromBytes(shapeBytes);
        shapes.push(shape);
        return { ...rest, shape };
      });
      let body: RebuildResult['body'] = null;
      if (wire.body) {
        if ('sameAsBodyIndex' in wire.body) {
          const { sameAsBodyIndex, ...rest } = wire.body;
          body = { ...rest, shape: bodies[sameAsBodyIndex]!.shape };
        } else {
          const { shapeBytes, ...rest } = wire.body;
          const shape = this.kernel.shapeFromBytes(shapeBytes);
          shapes.push(shape);
          body = { ...rest, shape };
        }
      }
      return {
        shapes,
        result: {
          features: wire.features,
          body,
          bodies,
          sketches: wire.sketches,
          frames: wire.frames,
          axes: wire.axes,
          points: wire.points,
          systems: wire.systems,
          sheet: wire.sheet,
          cosmeticThreads: wire.cosmeticThreads,
          meshes: wire.meshes,
          totalMs: wire.totalMs,
        },
      };
    } catch (e) {
      this.releaseShapes(shapes);
      throw e;
    }
  }

  /** The kernel heap now (the only true measure, AGENTS.md §3.1), or null when it cannot be read. */
  heapBytes(): number | null {
    return heapOf(this.kernel.oc);
  }

  /** Shapes the kernel holds for this session: what the session must give back (not the OCCT heap, see AGENTS.md §3.5). */
  liveShapes(): number {
    return this.kernel.liveShapes;
  }

  dispose(): void {
    this.releaseWorkerShapes();
    this.regen.dispose();
    void this.runner?.dispose();
    for (const fn of this.disposers) fn();
    this.disposers.length = 0;
  }

  private async loadSourcesFor(doc: PartDoc): Promise<{ tree: SerializedDerivedSource[]; docKey: string | undefined }> {
    if (!hasDerivedBody(doc)) return { tree: [], docKey: undefined };
    const docPath = this.path ?? join(this.root, '__unsaved__.3dbx');
    const docKey = this.path ? await realpath(this.path).catch(() => resolve(this.path!)) : undefined;
    const tree = await loadDerivedSourcesTree(doc, docPath, (p) => this.inside(p));
    return { tree, docKey };
  }

  /** Builds `doc` and keeps the result. The heap of OCCT only grows (AGENTS.md §3.5): past the limit, a new kernel takes the work (ADR 0126). */
  private async rebuild(
    doc: PartDoc,
    measure?: ReadonlySet<string>,
    extra?: { timeoutMs?: number; onProgress?: (p: { progress: number; total: number; message: string }) => void },
  ): Promise<RebuildResult> {
    const { tree, docKey } = await this.loadSourcesFor(doc);
    // past the limit, or once the module has trapped, even if that was taken as a refusal (ADR 0242)
    if (shouldRestartHeap(this.heapBytes(), this.heapBase, this.heapLimit) || this.kernel.trapsAbsorbed > 0) {
      this.releaseWorkerShapes();
      this.regen.dispose();
      await this.loadKernel();
      this.restarts++;
    } else {
      this.releaseWorkerShapes();
    }
    if (tree.length > 0 || docKey) {
      this.regen.dispose();
      this.regen = new Regenerator(this.kernel, this.solver, this.blobs, buildSourceProvider(tree), docKey ? [docKey] : []);
    } else {
      this.regen.useSources(undefined);
    }
    await this.solver.fresh(); // the same numbers for the same document every time (see PlaneGcsSolver.fresh)
    try {
      this.result = this.regen.rebuild(doc, {
        ...(measure ? { measure } : {}),
        ...(extra?.timeoutMs !== undefined ? { timeoutMs: extra.timeoutMs } : {}),
        ...(extra?.onProgress
          ? {
              onFeature: (info) =>
                extra.onProgress!({
                  progress: info.index,
                  total: info.total,
                  message: `${info.name} (${info.type}): ${Math.round(info.ms)} ms`,
                }),
            }
          : {}),
      });
    } catch (e) {
      if (isTrap(e)) await this.replaceKernel();
      throw e;
    }
    return this.result;
  }

  /** Use the current kernel for transient assembly geometry, rebuilding the part after recycling if needed. */
  async assemblyGeometry() {
    if (shouldRestartHeap(this.heapBytes(), this.heapBase, this.heapLimit) || this.kernel.trapsAbsorbed > 0) {
      await this.rebuild(this.doc);
    }
    return { kernel: this.kernel, solver: this.solver };
  }

  /** The module stopped (a WebAssembly trap, ADR 0242): whatever it says from now on cannot be trusted, and every shape it held is gone with it. */
  private async replaceKernel(): Promise<void> {
    await this.loadKernel();
    this.restarts++;
  }

  /** After a trap out of anything but a rebuild, which sees to its own: a new kernel, and the part built again in it so that what is asked next has something to answer from. */
  async recoverFromCrash(): Promise<void> {
    await this.replaceKernel();
    await this.rebuild(this.doc);
  }

  private record(cause: RebuildEvent['cause'], committed: boolean, summary: PartSummary, dryRun?: boolean): void {
    const e: RebuildEvent = {
      seq: ++this.eventSeq,
      at: new Date().toISOString(),
      cause,
      committed,
      ...(dryRun ? { dryRun } : {}),
      features: summary.features.length,
      failed: summary.features.filter((f) => f.status === 'error' || f.status === 'incomplete').map((f) => f.id),
      volume: summary.mass?.volume ?? null,
      ms: summary.rebuildMs,
    };
    this.events.push(e);
    if (this.events.length > MAX_EVENTS) this.events.shift();
    this.onEvent?.(e);
  }

  // ------------------------------------------------------------------ files

  /** A path inside the root folder, or a refusal: the agent reads and writes nowhere else. */
  async inside(path: string): Promise<string> {
    if (typeof path !== 'string' || path.trim() === '') throw new AgentError('path must be a file name inside the workspace folder');
    const full = resolve(this.root, path);
    // Decide by where the path really is, not by how it is spelled: the root and the path may each be reached through
    // links (macOS /var -> /private/var, Windows 8.3 short names, junctions), and a link inside the folder may point
    // outside it, also through folders that do not exist yet and would be created by a save.
    const real = await realpath(this.root).catch(() => this.root);
    if (!under(real, await located(full))) throw new AgentError(`path ${path} is outside the workspace folder ${this.root}`);
    return full;
  }

  /** Make a workspace-relative file reference from a checked local path. */
  async workspaceRelative(path: string): Promise<string> {
    const full = await this.inside(path);
    return relative(await realpath(this.root), await located(full)).split(sep).join('/');
  }

  async newPart(): Promise<PartSummary> {
    this.undoStack.length = 0;
    this.blobs.clear();
    this.doc = createEmptyPart();
    this.path = null;
    await this.rebuild(this.doc);
    const summary = this.summary();
    this.record('new', true, summary);
    return summary;
  }

  /**
   * Takes the part the open app has (ADR 0238): checked and brought up to date as a file would be (`parsePart`), with its imported data. The agent's
   * undo history starts again: the app's own history is the one that counts.
   */
  async load(doc: unknown, blobs: ReadonlyMap<string, Uint8Array>): Promise<PartSummary> {
    const checked = parsePart(JSON.stringify(doc));
    this.undoStack.length = 0;
    this.blobs.clear();
    for (const [k, v] of blobs) this.blobs.set(k, v);
    this.doc = checked;
    this.path = null;
    await this.rebuild(this.doc);
    const summary = this.summary();
    this.record('sync', true, summary);
    return summary;
  }

  /** Adds imported data the app sent after the part (ADR 0238). */
  addBlobs(blobs: ReadonlyMap<string, Uint8Array>): void {
    for (const [k, v] of blobs) this.blobs.set(k, v);
  }

  async open(path: string): Promise<PartSummary & { warnings: string[] }> {
    const full = await this.inside(path);
    const file = await readPartFile(new Uint8Array(await readFile(full)));
    this.undoStack.length = 0;
    this.blobs.clear();
    for (const [k, v] of file.blobs) this.blobs.set(k, v);
    this.doc = file.doc;
    this.path = full;
    await this.rebuild(this.doc);
    const summary = this.summary();
    this.record('open', true, summary);
    return { ...summary, warnings: file.warnings };
  }

  async save(path?: string): Promise<{ path: string; bytes: number }> {
    const target = path ?? this.path;
    if (!target) throw new AgentError('the part has no file yet: give a path ending in .3dbx');
    if (!target.toLowerCase().endsWith('.3dbx')) throw new AgentError(`a part file name ends in .3dbx, not ${target}`);
    const full = await this.inside(target);
    const bytes = await writePartFile(this.doc, this.blobs);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, bytes);
    this.path = full;
    return { path: full, bytes: bytes.length };
  }

  /** Writes the part's own bodies (not the reference bodies, C7.1) as STEP AP214 with colors, binary STL in mm, 3MF (one object a body), OBJ in mm (with an .mtl beside it when faces have colors) or GLB (ADR 0281). */
  async exportFile(path: string, format: ExportFormat, meshTolerance?: number): Promise<{ path: string; bytes: number; warnings: string[] }> {
    if (meshTolerance !== undefined && !(Number.isFinite(meshTolerance) && meshTolerance >= MIN_MESH_TOLERANCE)) throw new AgentError(`meshTolerance must be finite and at least ${MIN_MESH_TOLERANCE} mm (agent tessellation budget), not ${meshTolerance}`);
    if (!EXPORT_FORMATS.includes(format)) throw new AgentError(`format must be ${EXPORT_FORMATS.join(', ')}, not ${JSON.stringify(format)}`);
    const ext = format === 'step' ? ['.step', '.stp'] : [`.${format}`];
    if (!ext.some((e) => path.toLowerCase().endsWith(e))) throw new AgentError(`a ${format.toUpperCase()} file name ends in ${ext.join(' or ')}`);
    const full = await this.inside(path);
    if (!this.result.body) throw new AgentError('the part has no body to export');
    const own = exportFaces(this.doc, this.result);
    if (own.shapes.length === 0) throw new AgentError('the part has only reference bodies: nothing to export');
    const warnings: string[] = [];
    let data: Uint8Array;
    if (format === 'step') {
      data = new TextEncoder().encode(exportPartStep(this.kernel, own.shapes, this.partName(full), { schema: 'AP214', faceColors: own.colors, warnings }));
    } else {
      const meshes = own.shapes.map((shape) => this.kernel.mesh(shape, meshTolerance === undefined ? { relative: 0.001, angular: 0.25 } : { tolerance: meshTolerance, angular: 0.25 }));
      const name = this.partName(full);
      const objects = meshes.map((mesh, i) => ({ name: meshes.length > 1 ? `${name}-${i + 1}` : name, mesh }));
      if (format === 'stl') data = writeStl(meshes, name, { format: 'binary', unit: 'mm' });
      else if (format === '3mf') data = await writeThreeMf(objects);
      else {
        let face0 = 0;
        const bodies = this.result.bodies.filter((b) => !b.reference);
        const scene = {
          meshes: meshes.map((mesh, i) => modelMesh([{ mesh, colors: own.colors.slice(face0, (face0 += bodies[i]!.faces)) }])),
          nodes: objects.map((o, i) => ({ name: o.name, mesh: i })),
        };
        if (format === 'glb') data = writeGlb(scene);
        else {
          const mtlName = `${objName(name)}.mtl`;
          const written = writeObj(scene, { unit: 'mm', mtlFile: mtlName });
          data = written.obj;
          if (written.mtl) {
            const mtlPath = await this.inside(join(dirname(full), mtlName));
            const there = await readFile(mtlPath, 'utf8').catch(() => null);
            if (there !== null && !isOwnMtl(there)) throw new AgentError(`${mtlName} already exists and was not written by 3D-Craft: export to another name`);
            await mkdir(dirname(full), { recursive: true });
            await writeFile(mtlPath, written.mtl);
            warnings.push(`the colors are in ${mtlName}, beside the OBJ`);
          }
        }
      }
    }
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, data);
    return { path: full, bytes: data.length, warnings };
  }

  private partName(full: string): string {
    return full.split(/[\\/]/).pop()!.replace(/\.[^.]+$/, '');
  }

  // ------------------------------------------------------------------ commands

  /**
   * 「辨識特徵」 (F2.4, ADR 0239): imported body `featureId` replaced by sketches, extrusions, revolves, holes, fillets and chamfers that rebuild the same solid
   * (checked against it), applied as one batch through `apply` (so the same transaction, undo and app gate). A body that cannot be rebuilt the same is
   * refused with the reason and the part is not changed.
   */
  async recognize(featureId: unknown, options: { gate?: (commands: Command[]) => Promise<void>; approximateSplines?: boolean } = {}): Promise<ApplyReport & { recognized: ReconstructReport }> {
    if (typeof featureId !== 'string' || featureId === '') throw new AgentError('feature must be the id of an imported body (part_summary lists the features)');
    // a regenerator of its own: the rebuilds of the recognition must not release the shapes of the part as built
    const own = new Regenerator(this.kernel, this.solver, this.blobs);
    let found: { commands: Command[]; report: ReconstructReport };
    try {
      found = reconstructImported(this.kernel, own, this.doc, featureId, this.solver, undefined, { approximateSplines: options.approximateSplines === true });
    } catch (e) {
      if (e instanceof RecognizeError || e instanceof BudgetError) throw new AgentError(e.message);
      throw e;
    } finally {
      own.dispose();
    }
    const applied = await this.apply(found.commands, options);
    return { ...applied, recognized: found.report };
  }

  /**
   * Applies `commands` in order as one transaction. A command that is not an object with a known `type` is refused before anything is applied
   * (`mutate` would ignore an unknown type and say nothing). The batch is kept only when every command applies and no feature that was ok before
   * (or is new) fails to rebuild; a dry run is never kept. When it is not kept, the part is as it was.
   */
  async apply<P = never>(
    commands: unknown,
    options: {
      dryRun?: boolean;
      enforceSketchHygiene?: boolean;
      timeoutMs?: number;
      onProgress?: (p: { progress: number; total: number; message: string }) => void;
      preview?: () => Promise<P>;
      gate?: (commands: Command[]) => Promise<void>;
    } = {},
  ): Promise<ApplyReport & { preview?: P | { error: string } }> {
    const dryRun = options.dryRun === true;
    if (!Array.isArray(commands) || commands.length === 0) throw new AgentError('commands must be a non-empty array of command objects');
    if (commands.length > MAX_COMMANDS) throw new AgentError(`at most ${MAX_COMMANDS} commands in one batch, not ${commands.length}`);
    commands.forEach((c, i) => {
      if (typeof c !== 'object' || c === null || Array.isArray(c)) throw new AgentError(`command ${i} is not an object`);
      const type = (c as { type?: unknown }).type;
      if (!isCommandType(type)) throw new AgentError(`command ${i}: unknown type ${JSON.stringify(type)} (see the command reference)`);
    });

    const before = this.doc;
    const statusBefore = new Map(this.result.features.map((f) => [f.id, f.status]));
    const volumeBefore = this.ownVolume();

    let next = before;
    for (let i = 0; i < commands.length; i++) {
      try {
        next = applyCommand(next, commands[i] as Command);
      } catch (e) {
        return { committed: false, dryRun, error: { message: messageOf(e), command: i }, broken: [], after: this.summary(), volumeChange: 0 };
      }
    }

    // the features this batch adds or changes: their own volume change is measured (two mass integrations each)
    const old = new Map(before.features.map((f) => [f.id, JSON.stringify(f)]));
    const changed = new Set(next.features.filter((f) => old.get(f.id) !== JSON.stringify(f)).map((f) => f.id));
    const measure = new Set(next.features.filter((f) => !NO_VOLUME.has(f.type) && changed.has(f.id)).map((f) => f.id));
    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const prevResult = this.result;
    let r: RebuildResult;
    let nextWorkerShapes: ShapeId[] | null = null;
    let mainKernelRecycled = false;
    try {
      if (this.runner) {
        const { tree, docKey } = await this.loadSourcesFor(next);
        const wire = await this.runner.rebuild(
          {
            doc: next,
            blobs: [...this.blobs.entries()],
            measure: [...measure],
            timeoutMs,
            locale: this.locale,
            ...(tree.length > 0 ? { derivedSources: tree } : {}),
            ...(docKey ? { docKey } : {}),
          },
          options.onProgress,
        );
        if (shouldRestartHeap(this.heapBytes(), this.heapBase, this.heapLimit) || this.kernel.trapsAbsorbed > 0) {
          this.releaseWorkerShapes();
          this.regen.dispose();
          await this.loadKernel();
          this.restarts++;
          mainKernelRecycled = true;
        }
        const rehydrated = this.rehydrateWorkerResult(wire);
        r = rehydrated.result;
        nextWorkerShapes = rehydrated.shapes;
        this.result = r;
      } else {
        r = await this.rebuild(next, measure, { timeoutMs, onProgress: options.onProgress });
      }
    } catch (e) {
      if (e instanceof RebuildTimeoutError) {
        if (!this.runner || mainKernelRecycled) await this.rebuild(before);
        const afterBefore = this.summary();
        this.record('apply', false, afterBefore, dryRun);
        return {
          committed: false,
          dryRun,
          timedOut: true,
          error: { message: e.message },
          broken: [],
          after: afterBefore,
          volumeChange: 0,
          ...(e.completed.length ? { featureMs: e.completed } : {}),
        };
      }
      // a rebuild that throws is a fault of the program, not of the agent: the part goes back as it was, and the agent is told
      if (!this.runner || mainKernelRecycled) await this.rebuild(before);
      return { committed: false, dryRun, error: { message: `rebuild failed: ${messageOf(e)}` }, broken: [], after: this.summary(), volumeChange: 0 };
    }
    const broken = r.features.filter((f) => (f.status === 'error' || f.status === 'incomplete') && statusBefore.get(f.id) !== f.status).map((f) => this.row(next, f));
    const after = this.summary(next);
    const sketchHygiene = assessSketchHygiene(next, after);
    const volumeChange = this.ownVolume() - volumeBefore;
    const total = this.ownVolume();
    const featureVolumes = r.features.flatMap((f) => {
      if (f.volumeChange === undefined) return [];
      const feature = next.features.find((x) => x.id === f.id);
      return [{ id: f.id, name: feature?.name ?? f.id, type: feature?.type ?? '?', volumeChange: f.volumeChange, ...(noEffect(f.volumeChange, total) ? { noEffect: true as const } : {}) }];
    });
    const featureMs = r.features.flatMap((f) => {
      if (!changed.has(f.id)) return [];
      const feature = next.features.find((x) => x.id === f.id);
      return [{ id: f.id, name: feature?.name ?? f.id, type: feature?.type ?? '?', ms: Math.round(f.ms * 10) / 10 }];
    });
    // the preview sees the part as the batch leaves it, before it is kept or put back (a refused batch too: the picture shows what went wrong)
    let preview: P | { error: string } | undefined;
    if (options.preview) {
      try {
        preview = await options.preview();
      } catch (e) {
        preview = { error: messageOf(e) };
      }
    }
    const hygieneFailures =
      options.enforceSketchHygiene === true
        ? sketchHygiene.underDefinedSketches.filter((item) => changed.has(item.id))
        : [];
    let keep = !dryRun && broken.length === 0 && hygieneFailures.length === 0;
    // the open app has the last word (ADR 0238): a batch it refuses is not kept here either
    let refused: string | undefined;
    if (keep && options.gate) {
      try {
        await options.gate(commands as Command[]);
      } catch (e) {
        keep = false;
        refused = messageOf(e);
      }
    }
    this.record('apply', keep, after, dryRun);
    if (keep) {
      if (nextWorkerShapes !== null) {
        this.releaseWorkerShapes();
        this.regen.dispose();
        this.workerShapes = nextWorkerShapes;
      }
      this.undoStack.push(before);
      this.doc = next;
    } else {
      if (nextWorkerShapes !== null && !mainKernelRecycled) {
        this.releaseShapes(nextWorkerShapes);
        this.result = prevResult;
      } else {
        if (nextWorkerShapes !== null) this.releaseShapes(nextWorkerShapes);
        await this.rebuild(before);
      }
    }
    const hygieneMessage = hygieneFailures.length
      ? `${hygieneFailures.length} sketch(es) failed sketchHygiene (add real driving dimensions like distance/distanceX/distanceY/radius/diameter/angle and geometric relations instead of empty constraints or fix/block; use dry_run: true while drafting): ${hygieneFailures.map((h) => `${h.name} (${h.id}: ${h.issues.join(', ')}, dof=${h.dof}, dims=${h.dimensions}, fix=${h.fixed})`).join('; ')}`
      : undefined;
    return {
      committed: keep,
      dryRun,
      ...(broken.length
        ? { error: { message: `${broken.length} feature(s) fail to rebuild: ${broken.map((b) => `${b.name}: ${b.message ?? b.status}`).join('; ')}` } }
        : hygieneMessage
          ? { error: { message: hygieneMessage } }
          : refused
            ? { error: { message: `the app refused the batch: ${refused}` } }
            : {}),
      broken,
      after,
      volumeChange,
      ...(featureVolumes.length ? { featureVolumes } : {}),
      ...(featureMs.length ? { featureMs } : {}),
      ...(!sketchHygiene.pass ? { sketchHygiene } : {}),
      ...(preview !== undefined ? { preview } : {}),
    };
  }

  /** Takes back the last batch that was kept. */
  async undo(gate?: () => Promise<void>): Promise<PartSummary> {
    const prev = this.undoStack.at(-1);
    if (!prev) throw new AgentError('nothing to undo');
    if (gate) await gate(); // the app takes it back first (ADR 0238); a refusal leaves both as they are
    this.undoStack.pop();
    this.doc = prev;
    await this.rebuild(prev);
    const summary = this.summary();
    this.record('undo', true, summary);
    return summary;
  }

  // ------------------------------------------------------------------ what the part is

  private row(doc: PartDoc, f: FeatureResult): FeatureRow {
    const feature = doc.features.find((x) => x.id === f.id);
    return {
      id: f.id,
      type: feature?.type ?? '?',
      name: feature?.name ?? f.id,
      status: f.status,
      ms: Math.round(f.ms * 10) / 10,
      ...(f.message ? { message: f.message } : {}),
      ...(f.warnings?.length ? { warnings: f.warnings } : {}),
      ...(f.sketch ? { sketch: { status: f.sketch.status, dof: f.sketch.dof, problems: f.sketch.problems } } : {}),
    };
  }

  private ownBodies() {
    return this.result.bodies.filter((b) => !b.reference && !b.surface);
  }

  private ownVolume(): number {
    return this.ownBodies().reduce((n, b) => n + this.kernel.massProps(b.shape).volume, 0);
  }

  /** Per-body measurements include reference geometry; querying never changes the document. */
  inspectBodies(id?: string) {
    const bodies = this.result.bodies.filter((b) => id === undefined || b.id === id);
    if (id !== undefined && bodies.length === 0) throw new AgentError(`no body ${id}`);
    return bodies.map((b) => {
      const topology = this.kernel.topology(b.shape);
      const holes = topology.faces.flatMap((face, index) => {
        const g = face.geometry;
        if (g?.type !== 'cylinder' || g.convex) return [];
        const rims = topology.edges.filter((edge) => edge.faces.includes(index) && edge.geometry?.type === 'circle').map((edge) => {
          const geometry = edge.geometry;
          return geometry?.type === 'circle' ? { center: geometry.center, radius: geometry.radius } : null;
        }).filter((rim) => rim !== null);
        const view = this.result.body;
        const offset = view?.parts.find((part) => part.id === b.id)?.face0 ?? 0;
        const name = view?.names.faces[offset + index];
        if (!name) throw new AgentError(`missing persistent face name for body ${b.id}, face ${index}`);
        return [{ ref: { kind: 'face' as const, name, fingerprint: faceFingerprint(topology, index) }, axis: g.axis, axisOrigin: g.origin, radius: g.radius, rims }];
      });
      // the extent, not `bounds` (a cover: on spline faces it reaches past the body, part-3 by 5.6 mm along z)
      const box = this.kernel.extent(b.shape);
      return { id: b.id, name: b.name, reference: b.reference, mass: b.curve || b.surface ? null : this.kernel.massPropsExact(b.shape), box: { ...box, size: box.max.map((v, i) => v - box.min[i]!) }, holes, holeInterpretation: 'Concave cylindrical walls and circular rim centers in model mm. Mounting purpose is not inferred.' };
    });
  }

  /** What is answered after every batch, quickly; `exact` integrates the centre too, in seconds on spline faces, for when the summary itself is asked for (ADR 0241). */
  summary(doc: PartDoc = this.doc, exact = false): PartSummary {
    const r = this.result;
    const masses = this.ownBodies().map((b) => (exact ? this.kernel.massPropsExact(b.shape) : this.kernel.massProps(b.shape)));
    return {
      path: this.path,
      features: r.features.map((f) => this.row(doc, f)),
      bodies: r.bodies.map((b) => {
        const m: MassProps | null = b.curve ? null : this.kernel.massProps(b.shape);
        return { id: b.id, name: b.name, kind: b.curve ? 'curve' : b.surface ? 'surface' : 'solid', reference: b.reference, faces: b.faces, volume: b.surface ? 0 : (m?.volume ?? 0), area: m?.area ?? 0 };
      }),
      mass: masses.length ? combine(masses) : null,
      box: r.body ? this.box(r.body.shape) : null,
      rebuildMs: Math.round(r.totalMs),
    };
  }

  private box(shape: ShapeId): PartSummary['box'] {
    const mesh = this.kernel.mesh(shape, { tolerance: 0.01, angular: 0.25 });
    const p = mesh.positions;
    const e = mesh.edgePoints;
    if (p.length === 0 && e.length === 0) return null;
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (const arr of [p, e]) {
      for (let i = 0; i < arr.length; i += 3) {
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k]!, arr[i + k]!);
          max[k] = Math.max(max[k]!, arr[i + k]!);
        }
      }
    }
    const r3 = (v: number[]) => v.map((x) => Math.round(x * 1e4) / 1e4) as [number, number, number];
    return { min: r3(min), max: r3(max), size: r3(max.map((x, k) => x - min[k]!)) };
  }

  /** Faces, edges or vertices of the part as built, each with the reference a command takes: the agent cannot click, so it asks by geometry. */
  elements(q: ElementQuery): ElementRow[] {
    if (!['face', 'edge', 'vertex'].includes(q.kind)) throw new AgentError(`kind must be face, edge or vertex, not ${JSON.stringify(q.kind)}`);
    if (q.limit !== undefined && !(Number.isInteger(q.limit) && q.limit > 0)) throw new AgentError(`limit must be a positive whole number, not ${q.limit}`);
    let dir: number[] | null = null;
    if (q.direction !== undefined) {
      if (!Array.isArray(q.direction) || q.direction.length !== 3 || !q.direction.every(Number.isFinite)) throw new AgentError('direction must be three finite numbers');
      const n = Math.hypot(...q.direction);
      if (!(n > 0)) throw new AgentError('direction must not be zero');
      dir = q.direction.map((x) => x / n);
    }
    const body = this.result.body;
    if (!body) return [];
    const parts = body.parts.length ? body.parts : [{ id: this.result.bodies[0]?.id ?? '', face0: 0, faces: body.topology.faces.length, edge0: 0, edges: body.topology.edges.length, vertex0: 0, vertices: body.topology.vertices.length }];
    if (q.body !== undefined && !parts.some((p) => p.id === q.body)) throw new AgentError(`no body ${q.body}: the bodies are ${parts.map((p) => p.id).join(', ')}`);
    const bodyOf = (kind: 'face' | 'edge' | 'vertex', i: number) => parts.find((p) => (kind === 'face' ? i >= p.face0 && i < p.face0 + p.faces : kind === 'edge' ? i >= p.edge0 && i < p.edge0 + p.edges : i >= p.vertex0 && i < p.vertex0 + p.vertices))?.id ?? '';
    const r4 = (v: readonly number[]) => v.map((x) => Math.round(x * 1e4) / 1e4);
    const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
    const rows: ElementRow[] = [];
    if (q.kind === 'face') {
      body.topology.faces.forEach((f, i) => {
        if (q.type && f.surface !== q.type) return;
        if (dir && !(f.normal && dot(f.normal, dir) >= ANGLE_1_DEG)) return;
        const b = bodyOf('face', i);
        if (q.body !== undefined && b !== q.body) return;
        const radius = (f.geometry as { radius?: number } | undefined)?.radius;
        rows.push({ ref: { kind: 'face', name: body.names.faces[i]!, fingerprint: faceFingerprint(body.topology, i) }, body: b, type: f.surface, area: round(f.area), center: r4(f.center), normal: f.normal && r4(f.normal), ...(radius !== undefined ? { radius: round(radius) } : {}) });
      });
    } else if (q.kind === 'edge') {
      body.topology.edges.forEach((e, i) => {
        if (q.type && e.curve !== q.type) return;
        if (dir && !(e.dir && Math.abs(dot(e.dir, dir)) >= ANGLE_1_DEG)) return;
        const b = bodyOf('edge', i);
        if (q.body !== undefined && b !== q.body) return;
        const radius = (e.geometry as { radius?: number } | undefined)?.radius;
        // a seam (the edge where a closed face such as a cylinder meets itself) has the same face on both sides: it is not a corner to round
        const seam = new Set(e.faces).size === 1;
        rows.push({ ref: { kind: 'edge', name: body.names.edges[i]!, fingerprint: edgeFingerprint(body.topology, i) }, body: b, type: e.curve, length: round(e.length), center: r4(e.mid), dir: e.dir && r4(e.dir), ...(radius !== undefined ? { radius: round(radius) } : {}), ...(seam ? { seam: true } : {}) });
      });
    } else {
      if (q.type !== undefined || dir) throw new AgentError('type and direction apply to faces and edges, not to vertices');
      body.topology.vertices.forEach((v, i) => {
        const b = bodyOf('vertex', i);
        if (q.body !== undefined && b !== q.body) return;
        rows.push({ ref: { kind: 'vertex', name: body.names.vertices[i]! }, body: b, center: r4(v.point) });
      });
    }
    return q.limit ? rows.slice(0, q.limit) : rows;
  }

  /** The shape of the part's own bodies for a picture (the reference bodies too when there is nothing else), and the shapes made for it to release. */
  shapeForView(): { shape: ShapeId; made: ShapeId[] } | null {
    const body = this.result.body;
    if (!body) return null;
    const own = this.ownBodies();
    if (own.length > 0 && own.length < this.result.bodies.length) {
      if (own.length === 1) return { shape: own[0]!.shape, made: [] };
      const joined = this.kernel.join(own.map((b) => b.shape));
      return { shape: joined, made: [joined] };
    }
    return { shape: body.shape, made: [] };
  }

  get kernelForView(): Kernel {
    return this.kernel;
  }

  /**
   * What a drawing of the part is made from (ADR 0256): the kernel, the body as built (its shape, topology and persistent names) and the part's document and
   * file. `built` changes with every rebuild, so a drawing knows when the lines it projected are stale. Null while the part has no body.
   */
  drawingSource(): { kernel: Kernel; body: NonNullable<RebuildResult['body']>; doc: PartDoc; path: string | null; built: RebuildResult } | null {
    const body = this.result.body;
    return body ? { kernel: this.kernel, body, doc: this.doc, path: this.path, built: this.result } : null;
  }
}

function combine(masses: MassProps[]): PartSummary['mass'] {
  const volume = masses.reduce((n, m) => n + m.volume, 0);
  const area = masses.reduce((n, m) => n + m.area, 0);
  const center = [0, 1, 2].map((k) => (volume > 0 ? masses.reduce((n, m) => n + m.center[k]! * m.volume, 0) / volume : 0)) as [number, number, number];
  return { volume: round(volume), area: round(area), center: center.map(round) as [number, number, number] };
}

const round = (x: number) => Math.round(x * 1e4) / 1e4;
