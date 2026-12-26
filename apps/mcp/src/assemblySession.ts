import { readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path';
import { applyAssemblyCommand, buildBom, componentPatternLabels, createEmptyAssembly, DATUM_PLANES, isFilePath, leavesOf, mirrorKey, patternLeavesOf, placementRows, type AssemblyCommand, type AssemblyDoc, type Id, type MateType, type PatternAxis, type PatternLine, type Pose, type SourceTree } from '@3db/model';
import { bomCsv, exportAssemblyStep, portableShape, readDocumentFile, readPartFile, stepStructure, writeAssemblyFile } from '@3db/io';
import { t } from '@3db/i18n';
import { faceFingerprint } from '@3db/naming';
import { faceColors, faceMateGeometry, isSubAssembly, mateGeometry, mateGeometryIn, patternLineOf, Regenerator, solveAssembly, sourceFromTree, type MatePart, type MateSource } from '@3db/regen';
import type { Kernel, ShapeId } from '@3db/kernel';
import { AgentError, type CadSession } from './session';
import { buildSourceProvider, hasDerivedBody, loadDerivedSourcesTree, loadDerivedSourcesTreeFromReader } from './derivedSources';
import { evaluatePreloadedAssembly, type PreloadedAssembly, type PreloadedPart } from './assemblyEval';
import { AssemblyRunner, AssemblyTimeoutError, resolveAssemblyWorkerUrl } from './assemblyRunner';
import type { RenderOptions } from './render';

/** A source part as rebuilt for one call: what mates and drawing need, and what a delivery file needs (face colors, the part's properties). */
type Source = MatePart & { shape: ShapeId; colors: (string | null)[]; properties: Record<string, string> };
export type ExportFormat = 'step' | 'bom_csv';
type Options = { preview?: RenderOptions; interference?: boolean; motion?: Id; timeoutMs?: number };
/** A part reflected in its own x = 0 plane: what the mirror of a component is made of (`mirroredPose` says where it goes). */
const MIRROR_ROWS = placementRows({ position: [0, 0, 0], rotation: [0, 0, 0, 1] }, true);
/** The key of the part a mirrored leaf is the mirror of. The keys here are part file paths, which end in .3dbx, so no part's own key is a mirror's. */
const unmirror = (key: string) => key.slice(0, -mirrorKey('').length);
const isMirror = (key: string) => key.endsWith(mirrorKey(''));

/**
 * The open app's side of an assembly the agent works on through the live link (ADR 0253): the part files it has sent, by hash; a part file read
 * from it by its path from the assembly's folder; and a batch or an undo sent to it, which rejects (with the reason, for the agent) when it refuses.
 */
export interface LiveAssembly {
  blobs: ReadonlyMap<string, Uint8Array>;
  read(path: string): Promise<{ sha: string; data: Uint8Array }>;
  apply(commands: AssemblyCommand[]): Promise<void>;
  undo(): Promise<void>;
}

/**
 * The mates the headless solve takes, and what a face or datum at either end must be (ADR 0305 §7): the only elements an agent can name. An edge or a
 * vertex, which only the app can pick, goes to the solver as it is: the pairs it has no equations for come back as a mate that is not ok, with the reason.
 */
const MATE_ELEMENTS: Partial<Record<MateType, readonly Exclude<ReturnType<typeof mateGeometry>, string>['kind'][]>> = {
  coincident: ['plane'],
  concentric: ['cylinder'],
  distance: ['plane'],
  parallel: ['plane', 'cylinder', 'cone'],
  perpendicular: ['plane', 'cylinder', 'cone'],
};

/** Every reason the headless solve cannot take an assembly (the subset of ADR 0253 and of the first assembly tools); empty when it can. */
export function subsetProblems(doc: AssemblyDoc): string[] {
  const why: string[] = [];
  if (doc.explosions?.length) why.push('it has exploded views');
  if (doc.motions?.some((m) => m.driver.kind === 'turn' && (m.driver.axis.path?.length || m.driver.a.path?.length || m.driver.b.path?.length))) {
    why.push('some motion studies refer to parts inside sub-assemblies');
  }
  if (doc.patterns?.some((p) => [p.axis1, p.axis2].some((a) => a?.kind === 'ref' && a.ref.path?.length))) why.push('some pattern directions are on parts inside sub-assemblies');
  if (doc.components.some((c) => c.suppressed || c.hidden)) why.push('some components are suppressed or hidden');
  if (doc.mates.some((m) => m.suppressed)) why.push('some mates are suppressed');
  const others = [...new Set(doc.mates.map((m) => m.type))].filter((type) => !MATE_ELEMENTS[type]);
  if (others.length) why.push(`it has ${others.join(', ')} mates (only ${Object.keys(MATE_ELEMENTS).join(', ')} are solved here)`);
  for (const file of doc.files) {
    const lower = file.path.toLowerCase();
    if (!lower.endsWith('.3dbx') && !lower.endsWith('.3dba')) {
      why.push(`it uses ${file.path}, which is not a .3dbx part or .3dba sub-assembly file`);
    }
  }
  const name = copyNameProblem(doc);
  if (name) why.push(name);
  return why;
}

const MAX_SUBASSEMBLY_DEPTH = 16;

function leafPartOf(source: MateSource | null, path?: readonly Id[]): MatePart | null {
  let cur = source;
  for (const step of path ?? []) {
    if (!cur || !isSubAssembly(cur)) return null;
    cur = cur.parts.get(step) ?? null;
  }
  return cur && !isSubAssembly(cur) ? cur : null;
}

/** `subsetProblems` as one sentence, or null when there are none: the user hears at once everything that has to change, not one thing at a time. */
export const subsetProblem = (doc: AssemblyDoc): string | null => subsetProblems(doc).join('; ') || null;

/** A copy's id is its seed's, "@" and its pattern ("pin@pattern1#2"), and is read back from that: with patterns, no component's own id may have an "@". */
function copyNameProblem(doc: AssemblyDoc): string | null {
  const bad = doc.patterns?.length ? doc.components.find((c) => c.id.includes('@')) : undefined;
  return bad ? `the component id ${bad.id} contains "@", which names the copies its patterns make` : null;
}

/** How many copies the patterns and mirrors of an assembly make, by their definitions (nothing is solved). */
export const copyCount = (doc: AssemblyDoc): number =>
  (doc.patterns ?? []).reduce((n, p) => n + (p.kind === 'mirror' ? 1 : componentPatternLabels(p).length - (p.skip?.length ?? 0)), 0);

/** Refuses a command or query that names a copy as if it were a component: a copy has no place, mates or elements of its own. */
function refuseCopy(doc: AssemblyDoc, id: Id | null) {
  const pattern = id === null ? undefined : doc.patterns?.find((p) => id === `${p.seed}@${p.id}` || id.startsWith(`${p.seed}@${p.id}#`));
  if (pattern) throw new AgentError(`${id} is a copy made by the pattern ${pattern.name}: it follows its seed, so use the component ${pattern.seed} instead`);
}

/** The components a command refers to. */
function namedBy(command: AssemblyCommand): (Id | null)[] {
  switch (command.type) {
    case 'setFixed':
      return command.componentIds;
    case 'setPlacements':
      return command.placements.map((p) => p.componentId);
    case 'insertMate':
      return [command.mate.a.component, command.mate.b.component];
    case 'insertMotion':
    case 'setMotion': {
      const { driver } = command.motion;
      return driver.kind === 'turn' ? [driver.axis.component, driver.a.component, driver.b.component] : [];
    }
    default:
      return [];
  }
}

export const MAX_ASSEMBLY_COMPONENTS = 32;
/** The components and the copies their patterns make, together: at this many a preview or a plain motion study still ends within the 60 s an MCP client waits by default (ADR 0305 §4). */
export const MAX_ASSEMBLY_PLACED = 256;
export const MAX_ASSEMBLY_MATES = 64;
export const MAX_ASSEMBLY_MOTIONS = 32;
/** While the app's assembly is followed, which document is open is the user's choice, and so is saving it (ADR 0253). */
export const LIVE_ONLY = 'the app is connected and shows an assembly: you work on that assembly. The user opens, starts or saves assemblies in the app, or ends the link.';

/** Stores only design intent. Native shapes belong to the per-call regenerators. */
export class AssemblySession {
  private doc = createEmptyAssembly();
  private dirty = false;
  private openPath: string | null = null;
  /**
   * The assembly open in the app, while the live link has it (ADR 0253): `doc` is then the app's, each file's bytes come from the app (`sources`:
   * the hash of each file id's content), and `before` is the assembly before the agent's last batch, while undo may still take it back.
   */
  private live: { link: LiveAssembly; sources: Map<Id, string>; before: AssemblyDoc | null } | null = null;
  private readonly runner: AssemblyRunner | null;

  constructor(private readonly session: CadSession) {
    const workerUrl = resolveAssemblyWorkerUrl();
    if (session.isolateOption === true && !workerUrl) {
      throw new Error('isolateRebuild is enabled but assemblyWorker.mjs was not found; run npm -w @3db/mcp run build');
    }
    this.runner = session.isolateOption !== false && workerUrl ? new AssemblyRunner(workerUrl, session.heapLimit) : null;
    if (this.runner && typeof session.onDispose === 'function') session.onDispose(() => void this.runner?.dispose());
  }

  /** True when assembly inspection, interference checks, motion studies and previews run in an isolated `worker_threads` Worker (ADR 0308). */
  get isolated(): boolean {
    return this.runner !== null;
  }

  /** Number of times the isolated assembly worker was terminated (hard timeout or crash) and replaced. */
  get workerRestarts(): number {
    return this.runner?.restarts ?? 0;
  }

  async dispose(): Promise<void> {
    await this.runner?.dispose();
  }

  get linked(): boolean {
    return this.live !== null;
  }

  /**
   * Follows the live link: `open` is the assembly open in the app (`fresh`: as it just sent it), or null when no assembly of the app is followed.
   * A fresh one replaces the assembly here; leaving the link drops the app's assembly, whose paths are the app's, not the workspace's.
   */
  follow(link: LiveAssembly | null, open: { doc: AssemblyDoc; sources: Record<Id, string>; fresh: boolean } | null) {
    if (!link || !open) {
      if (this.live) {
        this.live = null;
        this.doc = createEmptyAssembly();
        this.dirty = false;
        this.openPath = null;
      }
      return;
    }
    if (open.fresh || !this.live) {
      this.live = { link, sources: new Map(Object.entries(open.sources)), before: null };
      this.doc = open.doc;
      this.dirty = false;
      this.openPath = null;
    }
  }

  newAssembly() {
    if (this.live) throw new AgentError(LIVE_ONLY);
    if (this.dirty) throw new AgentError('save the current assembly before starting another');
    this.doc = createEmptyAssembly();
    this.openPath = null;
    return { components: [], mates: [] };
  }

  async open(path: string, timeoutMs?: number) {
    if (this.live) throw new AgentError(LIVE_ONLY);
    if (this.dirty) throw new AgentError('save the current assembly before opening another');
    if (!isFilePath(path) || !path.toLowerCase().endsWith('.3dba')) throw new AgentError('open path must be a workspace-relative .3dba file');
    const requested = await this.session.inside(path);
    const full = await this.session.inside(await realpath(requested));
    const file = await readDocumentFile(await readFile(full));
    if (file.kind !== 'assembly') throw new AgentError('expected an assembly document');
    const doc = file.doc;
    this.checkSize(doc);
    const problem = subsetProblem(doc);
    if (problem) throw new AgentError(`this assembly uses features outside the supported headless subset: ${problem}`);
    const files = await Promise.all(doc.files.map(async (entry) => ({
      ...entry, path: await this.session.workspaceRelative(resolve(dirname(requested), entry.path)),
    })));
    const next = { ...doc, files };
    const prevOpen = this.openPath;
    this.openPath = full;
    try {
      const { report } = await this.evaluate(next, timeoutMs !== undefined ? { timeoutMs } : {});
      if (report.valid) this.doc = next;
      else this.openPath = prevOpen;
      return { ...report, opened: report.valid, path };
    } catch (e) {
      this.openPath = prevOpen;
      throw e;
    }
  }

  private checkSize(doc: AssemblyDoc) {
    if (
      doc.components.length > MAX_ASSEMBLY_COMPONENTS ||
      doc.mates.length > MAX_ASSEMBLY_MATES ||
      doc.files.length > MAX_ASSEMBLY_COMPONENTS ||
      (doc.motions?.length ?? 0) > MAX_ASSEMBLY_MOTIONS
    ) {
      throw new AgentError(`assembly limits: ${MAX_ASSEMBLY_COMPONENTS} components and files, ${MAX_ASSEMBLY_MATES} mates, ${MAX_ASSEMBLY_MOTIONS} motion studies`);
    }
    const copies = copyCount(doc);
    if (doc.components.length + copies > MAX_ASSEMBLY_PLACED) {
      throw new AgentError(`assembly limits: ${MAX_ASSEMBLY_PLACED} components and pattern copies together; this one has ${doc.components.length} components and ${copies} copies`);
    }
  }

  private async sourceFile(path: string, allowAssembly = false) {
    const lower = typeof path === 'string' ? path.toLowerCase() : '';
    const validExt = lower.endsWith('.3dbx') || (allowAssembly && lower.endsWith('.3dba'));
    if (!isFilePath(path) || !validExt) {
      throw new AgentError(allowAssembly ? 'assembly sources must be workspace-relative .3dbx or .3dba paths' : 'assembly sources must be workspace-relative .3dbx paths');
    }
    const full = await this.session.inside(path);
    // Validate the resolved file as well as its parent, including file symlinks.
    return this.session.inside(await realpath(full));
  }

  /**
   * A part or sub-assembly file's bytes in the app's assembly: those the app sent for the file id, or (a file the assembly does not use yet) read from the app by
   * its path. `fetched`: the hash of each path read in this call, so that a batch that is kept knows each new file's content.
   */
  private async liveBytes(file: { id?: Id; path: string }, fetched: Map<string, string>, allowAssembly = false): Promise<Uint8Array> {
    const live = this.live!;
    const known = file.id !== undefined ? live.sources.get(file.id) : undefined;
    if (known) {
      const data = live.link.blobs.get(known);
      if (!data) throw new AgentError(`the app did not send the content of ${file.path}`);
      return data;
    }
    const lower = file.path.toLowerCase();
    const validExt = lower.endsWith('.3dbx') || (allowAssembly && lower.endsWith('.3dba'));
    if (!isFilePath(file.path) || !validExt) {
      throw new AgentError(allowAssembly ? "assembly sources must be .3dbx or .3dba paths relative to the assembly's folder" : "assembly sources must be .3dbx paths relative to the assembly's folder");
    }
    const sha = fetched.get(file.path);
    const had = sha !== undefined ? live.link.blobs.get(sha) : undefined;
    if (had) return had;
    let read;
    try {
      read = await live.link.read(file.path);
    } catch (e) {
      throw new AgentError(`the app could not read ${file.path}: ${e instanceof Error ? e.message : String(e)}`);
    }
    fetched.set(file.path, read.sha);
    return read.data;
  }

  private async withSources<T>(action: (kernel: Kernel, load: (file: { id?: Id; path: string }) => Promise<Source>, loadSub: (file: { id?: Id; path: string }) => Promise<{ doc: AssemblyDoc; canonical: string }>) => Promise<T>, fetched = new Map<string, string>()): Promise<T> {
    const { kernel, solver } = await this.session.assemblyGeometry();
    const owned: Regenerator[] = [];
    try {
      const loadPart = async ({ id, path }: { id?: Id; path: string }): Promise<Source> => {
        let fullPath: string | null = null;
        let bytes: Uint8Array;
        if (this.live) {
          bytes = await this.liveBytes({ ...(id !== undefined ? { id } : {}), path }, fetched);
        } else {
          fullPath = await this.sourceFile(path);
          bytes = await readFile(fullPath);
        }
        const file = await readPartFile(bytes);
        let sources;
        let trail: string[] = [];
        if (hasDerivedBody(file.doc)) {
          if (this.live) {
            const tree = await loadDerivedSourcesTreeFromReader(file.doc, path, async (rel) => {
              try {
                return await this.liveBytes({ path: rel }, fetched);
              } catch {
                return null;
              }
            });
            sources = buildSourceProvider(tree);
            trail = [path.replaceAll('\\', '/')];
          } else {
            const tree = await loadDerivedSourcesTree(file.doc, fullPath!, (p) => this.session.inside(p));
            sources = buildSourceProvider(tree);
            trail = [fullPath!];
          }
        }
        const regen = new Regenerator(kernel, solver, file.blobs, sources, trail);
        owned.push(regen);
        await solver.fresh();
        const result = regen.rebuild(file.doc);
        const body = result.body;
        const failed = result.features.filter((feature) => feature.status === 'error' || feature.status === 'incomplete');
        if (failed.length > 0) {
          const detail = failed.map((f) => f.message).filter(Boolean).join('; ');
          throw new AgentError(`could not rebuild assembly source ${path}${detail ? `: ${detail}` : ''}`);
        }
        if (!body || result.bodies.some((piece) => piece.reference || piece.surface || piece.curve)) {
          throw new AgentError(`assembly source ${path} must contain solid bodies only`);
        }
        return {
          shape: body.shape, names: body.names, topology: body.topology, frames: result.frames,
          colors: faceColors(file.doc, result), properties: { ...file.doc.properties },
        };
      };
      const loadSub = async ({ id, path }: { id?: Id; path: string }): Promise<{ doc: AssemblyDoc; canonical: string }> => {
        let fullPath: string | null = null;
        let bytes: Uint8Array;
        if (this.live) {
          bytes = await this.liveBytes({ ...(id !== undefined ? { id } : {}), path }, fetched, true);
        } else {
          fullPath = await this.sourceFile(path, true);
          bytes = await readFile(fullPath);
        }
        const parsed = await readDocumentFile(bytes);
        if (parsed.kind !== 'assembly') throw new AgentError(`expected ${path} to be an assembly document`);
        const subDoc = parsed.doc;
        this.checkSize(subDoc);
        const problem = subsetProblem(subDoc);
        if (problem) throw new AgentError(`sub-assembly ${path} uses features outside the supported headless subset: ${problem}`);
        const files = this.live
          ? subDoc.files.map((entry) => {
              const base = posix.dirname(path.replaceAll('\\', '/'));
              const joined = posix.normalize(base === '.' ? entry.path.replaceAll('\\', '/') : posix.join(base, entry.path.replaceAll('\\', '/')));
              if (joined.startsWith('..')) throw new AgentError(`sub-assembly ${path} references ${entry.path} outside the project folder`);
              return { ...entry, path: joined };
            })
          : await Promise.all(subDoc.files.map(async (entry) => ({
              ...entry,
              path: await this.session.workspaceRelative(resolve(dirname(fullPath!), entry.path)),
            })));
        return { doc: { ...subDoc, files }, canonical: fullPath ?? posix.normalize(path.replaceAll('\\', '/')) };
      };
      return await action(kernel, loadPart, loadSub);
    } finally {
      for (const regen of owned) regen.dispose();
    }
  }

  async queryElements(query: { path: string } | { component: string }) {
    if ('component' in query) refuseCopy(this.doc, query.component);
    const component = 'component' in query ? this.doc.components.find((item) => item.id === query.component) : undefined;
    const path = 'path' in query ? query.path : this.doc.files.find((file) => file.id === component?.file)?.path;
    if (!path) throw new AgentError('unknown assembly component');
    if (path.toLowerCase().endsWith('.3dba')) {
      throw new AgentError(`${path} is a sub-assembly (.3dba): query elements on its underlying .3dbx part file instead`);
    }
    return this.withSources(async (_kernel, load) => {
      const part = await load({ ...(component ? { id: component.file } : {}), path });
      const planes = [...new Set([...Object.keys(DATUM_PLANES), ...part.frames.keys()])].map((name) => {
        const ref = { kind: 'datum' as const, name };
        return { ref, geometry: mateGeometry(ref, part) };
      });
      const faces = part.topology.faces.flatMap((face, index) => {
        const geometry = faceMateGeometry(face);
        if (geometry?.kind !== 'plane' && geometry?.kind !== 'cylinder') return [];
        const ref = { kind: 'face' as const, name: part.names.faces[index]!, fingerprint: faceFingerprint(part.topology, index) };
        return [{ ref, geometry, center: face.center, area: face.area }];
      });
      return { path, ...(component ? { component: component.id } : {}), elements: [...planes, ...faces] };
    });
  }

  /**
   * Reads and sandbox-validates every `.3dbx` / `.3dba` / `derivedBody` file referenced by `doc` on the main thread
   * (enforcing `session.inside`, `realpath`, cycle detection, depth limit, `checkSize`, and `subsetProblem`) so the
   * isolated `assemblyWorker` thread never touches the filesystem (ADR 0308).
   */
  private async preload(doc: AssemblyDoc, fetched = new Map<string, string>()): Promise<PreloadedAssembly> {
    const subAssemblies = new Map<string, AssemblyDoc>();
    const parts = new Map<string, PreloadedPart>();
    const loadPartEntry = async (file: { id?: Id; path: string }): Promise<PreloadedPart> => {
      let fullPath: string | null = null;
      let bytes: Uint8Array;
      if (this.live) {
        bytes = await this.liveBytes({ ...(file.id !== undefined ? { id: file.id } : {}), path: file.path }, fetched);
      } else {
        fullPath = await this.sourceFile(file.path);
        bytes = await readFile(fullPath);
      }
      const parsed = await readPartFile(bytes);
      let derivedSources: PreloadedPart['derivedSources'];
      let docKey: string | undefined;
      if (hasDerivedBody(parsed.doc)) {
        if (this.live) {
          derivedSources = await loadDerivedSourcesTreeFromReader(parsed.doc, file.path, async (rel) => {
            try {
              return await this.liveBytes({ path: rel }, fetched);
            } catch {
              return null;
            }
          });
          docKey = file.path.replaceAll('\\', '/');
        } else {
          derivedSources = await loadDerivedSourcesTree(parsed.doc, fullPath!, (p) => this.session.inside(p));
          docKey = fullPath!;
        }
      }
      return { bytes, ...(derivedSources?.length ? { derivedSources } : {}), ...(docKey ? { docKey } : {}) };
    };
    const loadSubEntry = async (file: { id?: Id; path: string }): Promise<{ doc: AssemblyDoc; canonical: string }> => {
      let fullPath: string | null = null;
      let bytes: Uint8Array;
      if (this.live) {
        bytes = await this.liveBytes({ ...(file.id !== undefined ? { id: file.id } : {}), path: file.path }, fetched, true);
      } else {
        fullPath = await this.sourceFile(file.path, true);
        bytes = await readFile(fullPath);
      }
      const parsed = await readDocumentFile(bytes);
      if (parsed.kind !== 'assembly') throw new AgentError(`expected ${file.path} to be an assembly document`);
      const subDoc = parsed.doc;
      this.checkSize(subDoc);
      const problem = subsetProblem(subDoc);
      if (problem) throw new AgentError(`sub-assembly ${file.path} uses features outside the supported headless subset: ${problem}`);
      const files = this.live
        ? subDoc.files.map((entry) => {
            const base = posix.dirname(file.path.replaceAll('\\', '/'));
            const joined = posix.normalize(base === '.' ? entry.path.replaceAll('\\', '/') : posix.join(base, entry.path.replaceAll('\\', '/')));
            if (joined.startsWith('..')) throw new AgentError(`sub-assembly ${file.path} references ${entry.path} outside the project folder`);
            return { ...entry, path: joined };
          })
        : await Promise.all(subDoc.files.map(async (entry) => ({
            ...entry,
            path: await this.session.workspaceRelative(resolve(dirname(fullPath!), entry.path)),
          })));
      return { doc: { ...subDoc, files }, canonical: fullPath ?? posix.normalize(file.path.replaceAll('\\', '/')) };
    };
    const walk = async (cur: AssemblyDoc, visiting: Set<string>, depth: number): Promise<void> => {
      if (depth > MAX_SUBASSEMBLY_DEPTH) {
        throw new AgentError(`sub-assembly nesting exceeds maximum depth (${MAX_SUBASSEMBLY_DEPTH})`);
      }
      for (const file of cur.files) {
        if (file.path.toLowerCase().endsWith('.3dba')) {
          const { doc: subDoc, canonical } = await loadSubEntry(file);
          if (visiting.has(canonical)) {
            throw new AgentError(`sub-assembly cycle detected: ${file.path}`);
          }
          const nextVisiting = new Set(visiting);
          nextVisiting.add(canonical);
          subAssemblies.set(file.path, subDoc);
          await walk(subDoc, nextVisiting, depth + 1);
        } else if (!parts.has(file.path)) {
          parts.set(file.path, await loadPartEntry(file));
        }
      }
    };
    const rootVisiting = new Set<string>();
    if (this.openPath) rootVisiting.add(this.openPath);
    await walk(doc, rootVisiting, 0);
    return { doc, subAssemblies: [...subAssemblies.entries()], parts: [...parts.entries()] };
  }

  private async evaluate(doc: AssemblyDoc, options: Options, fetched?: Map<string, string>, totals = false) {
    this.checkLive(doc);
    const name = copyNameProblem(doc);
    if (name) throw new AgentError(name);
    if (options.timeoutMs !== undefined && (typeof options.timeoutMs !== 'number' || !Number.isFinite(options.timeoutMs) || options.timeoutMs < 100 || options.timeoutMs > 300_000)) {
      throw new AgentError('timeout_ms must be a finite number between 100 and 300000');
    }
    const preloaded = await this.preload(doc, fetched);
    const { timeoutMs, ...evalOptions } = options;
    if (this.runner) {
      try {
        return await this.runner.evaluate({
          preloaded,
          options: evalOptions,
          totals,
          timeoutMs: timeoutMs ?? this.session.timeoutMs,
          locale: this.session.locale,
        });
      } catch (e) {
        if (e instanceof AssemblyTimeoutError) {
          return {
            report: {
              valid: false,
              timedOut: true,
              timeoutMs: e.timeoutMs,
              elapsedMs: Math.round(e.elapsedMs),
              error: e.message,
            },
          };
        }
        throw e;
      }
    }
    const { kernel, solver } = await this.session.assemblyGeometry();
    return evaluatePreloadedAssembly(kernel, solver, preloaded, evalOptions, totals);
  }

  /** The app's assembly must be one the solve here takes; the user can still work on any other in the app. */
  private checkLive(doc: AssemblyDoc) {
    if (!this.live) return;
    this.checkSize(doc);
    const problem = subsetProblem(doc);
    if (problem) throw new AgentError(`the assembly open in the app cannot be solved here: ${problem}. The user can still work on it in the app.`);
  }

  private async buildTrees(
    doc: AssemblyDoc,
    sourcesByPath: Map<string, Source>,
    load: (file: { id?: Id; path: string }) => Promise<Source>,
    loadSub: (file: { id?: Id; path: string }) => Promise<{ doc: AssemblyDoc; canonical: string }>,
    visiting: Set<string>,
    depth: number,
  ): Promise<Record<Id, SourceTree>> {
    if (depth > MAX_SUBASSEMBLY_DEPTH) {
      throw new AgentError(`sub-assembly nesting exceeds maximum depth (${MAX_SUBASSEMBLY_DEPTH})`);
    }
    const treeByFile = new Map<Id, SourceTree>();
    for (const file of doc.files) {
      const lower = file.path.toLowerCase();
      if (lower.endsWith('.3dba')) {
        const { doc: subDoc, canonical } = await loadSub(file);
        if (visiting.has(canonical)) {
          throw new AgentError(`sub-assembly cycle detected: ${file.path}`);
        }
        const nextVisiting = new Set(visiting);
        nextVisiting.add(canonical);
        const children = await this.buildTrees(subDoc, sourcesByPath, load, loadSub, nextVisiting, depth + 1);
        treeByFile.set(file.id, { kind: 'assembly', doc: subDoc, children, path: file.path });
      } else {
        if (!sourcesByPath.has(file.path)) {
          sourcesByPath.set(file.path, await load(file));
        }
        treeByFile.set(file.id, { kind: 'part', key: file.path, path: file.path });
      }
    }
    const trees: Record<Id, SourceTree> = {};
    for (const component of doc.components) {
      const tree = treeByFile.get(component.file);
      if (!tree) throw new AgentError(`component ${component.id} uses the file ${component.file}, which the assembly does not list`);
      trees[component.id] = tree;
    }
    return trees;
  }

  /**
   * Loads every source of `doc` (parts and nested sub-assemblies), checks each mate's references and solves: the poses and the report every tool
   * answers with. `leaves` are all the parts of the assembly where they are, down through sub-assemblies and pattern/mirror copies (`leavesOf` +
   * `patternLeavesOf`): whatever counts, draws, compares or writes the assembly goes by them. `broken` has the patterns that make no copies because of a problem.
   */
  private async solve(
    doc: AssemblyDoc,
    load: (file: { id?: Id; path: string }) => Promise<Source>,
    loadSub: (file: { id?: Id; path: string }) => Promise<{ doc: AssemblyDoc; canonical: string }>,
  ) {
    const sourcesByPath = new Map<string, Source>();
    const rootVisiting = new Set<string>();
    if (this.openPath) rootVisiting.add(this.openPath);
    const trees = await this.buildTrees(doc, sourcesByPath, load, loadSub, rootVisiting, 0);
    const mateSources = new Map<Id, MateSource | null>();
    const sourceOf = (id: Id): MateSource | null => {
      if (!mateSources.has(id)) {
        mateSources.set(id, sourceFromTree(trees[id], (key) => sourcesByPath.get(key) ?? null));
      }
      return mateSources.get(id) ?? null;
    };
    const partSourceOf = (id: Id): MatePart | null => {
      const s = sourceOf(id);
      return s && !isSubAssembly(s) ? s : null;
    };
    const shapeOf = (path: string) => sourcesByPath.get(path)?.shape ?? null;
    for (const mate of doc.mates) {
      const kinds = MATE_ELEMENTS[mate.type];
      if (!kinds) throw new AgentError(`mate ${mate.id}: ${mate.type} mates are not solved here`);
      for (const end of [mate.a, mate.b]) {
        const src = end.component === null ? null : sourceOf(end.component);
        const leaf = end.component === null ? null : leafPartOf(src, end.path);
        // The persistent name must still exist on the target part. A different matching element needs a new selection.
        const own = end.ref.kind === 'face' ? leaf?.names.faces : end.ref.kind === 'edge' ? leaf?.names.edges : end.ref.kind === 'vertex' ? leaf?.names.vertices : null;
        if (end.ref.kind !== 'datum' && (!leaf || !own?.includes(end.ref.name))) {
          throw new AgentError(`mate ${mate.id}: missing ${end.ref.kind} ${end.ref.name}`);
        }
        const geometry = end.component === null ? mateGeometry(end.ref, null) : mateGeometryIn(end.ref, end.path, src);
        if (typeof geometry === 'string') throw new AgentError(`mate ${mate.id}: ${geometry}`);
        if ((end.ref.kind === 'face' || end.ref.kind === 'datum') && !kinds.includes(geometry.kind)) {
          throw new AgentError(`mate ${mate.id}: ${mate.type} requires two ${kinds.join(' or ')} references`);
        }
      }
    }
    const solved = solveAssembly(doc, sourceOf);
    const mates = Array.from(solved.mates, ([id, state]) => ({ id, ...state }));
    const components = doc.components.map((component) => ({
      id: component.id, file: component.file, pose: solved.poses.get(component.id), ...solved.components.get(component.id),
    }));
    const valid = mates.every((mate) => mate.status === 'ok');
    const poseOf = (id: Id): Pose | null => solved.poses.get(id) ?? null;
    const lineOf = (axis: PatternAxis): PatternLine | null => patternLineOf(axis, partSourceOf, poseOf);
    const base = leavesOf(doc, trees, poseOf, solved.inner);
    const made = patternLeavesOf(doc, base, lineOf);
    const leaves = [...base, ...made.leaves];
    if (leaves.length > MAX_ASSEMBLY_PLACED) {
      throw new AgentError(`assembly limits: at most ${MAX_ASSEMBLY_PLACED} placed parts (including sub-assemblies and pattern copies); this one has ${leaves.length}`);
    }
    const patterns = doc.patterns?.map((p) => {
      const copies = made.leaves.filter((l) => l.instanceOf === p.id);
      const problem = made.problems.get(p.id);
      return {
        id: p.id, name: p.name, kind: p.kind, seed: p.seed, count: copies.length,
        copies: copies.map((l) => ({ id: l.id, pose: l.pose, ...(l.mirrored ? { mirrored: true } : {}) })),
        ...(problem ? { problem } : {}),
      };
    });
    const broken = patterns?.filter((p) => p.problem).map((p) => p.id) ?? [];
    const motions = doc.motions?.length ? doc.motions.map(({ id, name, driver, from, to, suppressed }) => ({ id, name, driver, from, to, suppressed })) : undefined;
    return { sourcesByPath, sourceOf, shapeOf, trees, solved, leaves, lineOf, problems: made.problems, broken, report: { components, mates, ...(patterns?.length ? { patterns } : {}), ...(motions ? { motions } : {}), valid } };
  }

  /**
   * Writes the committed assembly as a delivery file, by the same functions the app's own exports use: a STEP with each source part once and each
   * component and each copy of a pattern or mirror where the mates put it (`stepStructure`, `exportAssemblyStep`), or the flat parts list as CSV
   * (`buildBom`, `bomCsv`). Refuses an empty assembly, unresolved mates, a pattern whose copies cannot be placed (the file would lack them unseen), a path whose extension is not the format's, and a file that is already there.
   */
  async export(path: string, format: ExportFormat) {
    const lower = typeof path === 'string' ? path.toLowerCase() : '';
    const fits = format === 'step' ? lower.endsWith('.step') || lower.endsWith('.stp') : format === 'bom_csv' && lower.endsWith('.csv');
    if (!isFilePath(path) || !fits) {
      throw new AgentError(format === 'step' ? 'a step export path must be a workspace-relative .step or .stp file' : 'a bom_csv export path must be a workspace-relative .csv file');
    }
    const doc = this.doc;
    if (doc.components.length === 0) throw new AgentError('the assembly has no components to export');
    this.checkLive(doc);
    const full = await this.destination(path);
    const out = await this.withSources(async (kernel, load, loadSub) => {
      const { sourcesByPath, trees, solved, lineOf, problems, report } = await this.solve(doc, load, loadSub);
      if (!report.valid) throw new AgentError('assembly has unresolved mates and cannot be exported');
      const [gone] = problems;
      if (gone) throw new AgentError(`cannot export: the pattern ${doc.patterns!.find((p) => p.id === gone[0])!.name} has no copies (${gone[1]})`);
      if (format === 'bom_csv') {
        const rows = buildBom({ doc, trees, propsOf: (key) => sourcesByPath.get(key)?.properties }).flat;
        return { bytes: bomCsv(rows), detail: { rows: rows.map(({ item, name, qty, vendor, partNo, path: file }) => ({ item, name, qty, vendor, partNo, file })) } };
      }
      const structure = stepStructure(doc, '', trees, (id) => solved.poses.get(id) ?? null, solved.inner, () => 'not loaded', { axisOf: lineOf });
      if (structure.unreadable.length) throw new AgentError(`cannot export: ${structure.unreadable.map((item) => item.path).join(', ')}`);
      const made: ShapeId[] = [];
      try {
        let stuck = 0;
        const parts = structure.parts.map((part) => {
          // a mirror keeps the order of the faces, so it has the same colors
          const source = sourcesByPath.get(isMirror(part.key) ? unmirror(part.key) : part.key)!;
          const shape = isMirror(part.key) ? kernel.transformed(source.shape, MIRROR_ROWS) : source.shape;
          if (shape !== source.shape) made.push(shape);
          const fit = portableShape(kernel, shape);
          if (fit.converted) made.push(fit.shape);
          if (fit.failed) stuck++;
          return { shape: fit.shape, name: part.name, faceColors: source.colors };
        });
        const warnings = stuck > 0 ? [t('export.offsetKept', { n: String(stuck) })] : [];
        const text = exportAssemblyStep(kernel, basename(path).replace(/\.(step|stp)$/i, ''), parts, structure.instances, structure.subs, warnings);
        return { bytes: new TextEncoder().encode(text), detail: { parts: parts.length, instances: structure.instances.length, warnings } };
      } finally {
        for (const id of made) kernel.release(id);
      }
    });
    await writeFile(full, out.bytes, { flag: 'wx' });
    return { path: full, format, bytes: out.bytes.length, ...out.detail };
  }

  /** A new file's place: inside the workspace, in a folder that exists (resolved first, so a missing folder under a link cannot lead outside). */
  private async destination(path: string) {
    const requested = await this.session.inside(path);
    const directory = await realpath(dirname(requested));
    return this.session.inside(join(directory, basename(requested)));
  }

  inspect(options: Options) {
    return this.evaluate(this.doc, options, undefined, true);
  }

  async apply(commands: AssemblyCommand[], dryRun: boolean, options: Options) {
    let next = this.doc;
    for (const command of commands) {
      for (const id of namedBy(command)) refuseCopy(next, id);
      next = applyAssemblyCommand(next, command);
      this.checkSize(next);
    }
    const fetched = new Map<string, string>();
    const result = await this.evaluate(next, options, fetched);
    const committed = result.report.valid && !dryRun;
    if (committed && this.live) {
      const live = this.live;
      // kept only when the app has applied it too: a refusal comes back as the tool's error, and the assembly here stays the app's
      await live.link.apply(commands);
      for (const file of next.files) if (!live.sources.has(file.id) && fetched.has(file.path)) live.sources.set(file.id, fetched.get(file.path)!);
      live.before = this.doc;
      this.doc = next;
    } else if (committed) {
      this.doc = next;
      this.dirty = true;
    }
    return { report: { ...result.report, committed }, image: result.image };
  }

  /** Takes back the agent's last batch in the app's assembly (the `undo` tool while the app shows an assembly). */
  async undoLive() {
    const live = this.live;
    if (!live) throw new AgentError('no assembly of the app is open');
    if (!live.before) throw new AgentError('there is no batch of yours to take back since the user last changed the assembly');
    await live.link.undo();
    this.doc = live.before;
    live.before = null;
    return { undone: true, components: this.doc.components.length, mates: this.doc.mates.length };
  }

  async save(path: string) {
    if (this.live) throw new AgentError(LIVE_ONLY);
    if (!isFilePath(path) || !path.toLowerCase().endsWith('.3dba')) throw new AgentError('save path must be a workspace-relative .3dba file');
    const full = await this.destination(path);
    const files = [];
    for (const file of this.doc.files) {
      const source = await this.sourceFile(file.path, true);
      files.push({ ...file, path: relative(dirname(full), source).split(sep).join('/') });
    }
    const result = await this.evaluate(this.doc, {});
    if (!result.report.valid) throw new AgentError('assembly has unresolved mates and cannot be saved');
    const bytes = await writeAssemblyFile({ ...this.doc, files });
    await writeFile(full, bytes, { flag: 'wx' });
    this.dirty = false;
    return { path: full, files, bytes: bytes.length };
  }
}
