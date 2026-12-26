import type { Remote } from 'comlink';
import { readDocumentFile } from '@3db/io';
import type { FeatureCallout, PartDoc } from '@3db/model';
import { fileIn } from '../files';
import type { KernelApi } from '../worker/protocol';
import { buildAssemblySource, type AssemblyData } from './assemblySource';
import { contentKey, gatherSources } from './sources';

/** What a built part says of itself that a parts list and a drawing of an assembly need: its file properties, whether it is only reference bodies, and whether it has no body. */
export interface PartInfo {
  properties: Record<string, string>;
  referenceOnly: boolean;
  empty: boolean;
  /**
   * The part's values a drawing's dimension can have come from (ADR 0293): an extrusion's depth by its feature id, a sketch's dimension by `sketchId/constraintId`,
   * each as the tree names it. Absent for a file that is not a part (a STEP file).
   */
  values?: Record<string, { name: string; label?: string }>;
  /** What a drawing says in words of its features (ADR 0309). */
  callouts?: readonly FeatureCallout[];
}

function dimensionValues(doc: PartDoc): NonNullable<PartInfo['values']> {
  const out: NonNullable<PartInfo['values']> = {};
  for (const f of doc.features) {
    if (f.type === 'extrude') out[f.id] = { name: f.name };
    else if (f.type === 'sketch') for (const c of f.constraints as { id: string; label?: string }[]) out[`${f.id}/${c.id}`] = { name: f.name, label: c.label ?? c.id };
  }
  return out;
}

/**
 * A part (or STEP file) read from the project folder and built in the worker, ready for the drawing to ask for its views (C16.2); or an assembly with all of its
 * parts built and its mates solved (C16.6).
 */
export type SourceStatus =
  | { status: 'loading' }
  | { status: 'ok'; key: string; stamps: Map<string, string>; info?: PartInfo; assembly?: AssemblyData }
  | { status: 'missing' | 'error'; message: string };

export interface SourceMessages {
  missing: (path: string) => string;
  assembly: (path: string) => string;
  cycle: (path: string) => string;
  notAssembly: (path: string) => string;
}

/**
 * Builds the part file at `path` of the project for the worker, once per content (so an unchanged part is not built again), with the master files of
 * its derived bodies (C7.5). Returns what was read: its key, and the stamps of the files it came from, to notice when one is saved again.
 */
export async function buildSource(api: Remote<KernelApi>, project: FileSystemDirectoryHandle, path: string, messages: SourceMessages): Promise<SourceStatus> {
  if (path === '..' || path.startsWith('../')) return { status: 'missing', message: messages.missing(path) };
  if (/\.3dba$/i.test(path)) return buildAssemblySource(api, project, path, messages);
  try {
    const file = await (await fileIn(project, path)).getFile();
    const stamps = new Map<string, string>([[path, `${file.lastModified}:${file.size}`]]);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const masters = await gatherSources(project, path, bytes);
    for (const [p, s] of masters.stamps) stamps.set(p, s);
    const key = await contentKey(bytes, masters.sources);
    const build = await api.buildPart(key, bytes, undefined, masters.sources.length > 0 ? masters.sources : undefined);
    if (!build.mesh && build.problems.length > 0) return { status: 'error', message: build.problems.join('; ') };
    let values: PartInfo['values'];
    if (/\.3dbx$/i.test(path)) {
      try {
        const opened = await readDocumentFile(bytes);
        if (opened.kind === 'part') values = dimensionValues(opened.doc);
      } catch {
        /* the worker built it; only the names of its values are missing */
      }
    }
    return { status: 'ok', key, stamps, info: { properties: build.properties, referenceOnly: build.referenceOnly, empty: !build.mesh, ...(build.callouts ? { callouts: build.callouts } : {}), ...(values ? { values } : {}) } };
  } catch (e) {
    if (e instanceof DOMException && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError')) return { status: 'missing', message: messages.missing(path) };
    return { status: 'error', message: e instanceof Error ? e.message : String(e) };
  }
}
