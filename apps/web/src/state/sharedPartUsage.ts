import { dirName, joinPath, normalizePath } from '@3db/model';
import { readDocumentFile } from '@3db/io';
import { fileIn, listFiles } from '../files';

/** One candidate assembly file found in the project folder. */
export interface AssemblyFileEntry {
  /** Path relative to the project folder. */
  relPath: string;
  bytes: Uint8Array;
}

/** The normalized, project-root-relative paths an assembly's bytes reference, or null when the bytes are not a readable assembly.
 * The `files[].path` of an assembly is relative to that assembly's own folder (`packages/model/src/paths.ts`), so `folder` is
 * joined first and the result normalized, so a `../`-style reference and a direct one end at the same string (ADR 0274 §6). */
async function referencesOf(bytes: Uint8Array, folder: string): Promise<ReadonlySet<string> | null> {
  try {
    const parsed = await readDocumentFile(bytes);
    if (parsed.kind !== 'assembly') return null;
    const refs = new Set<string>();
    for (const f of parsed.doc.files) refs.add(normalizePath(joinPath(folder, f.path)));
    return refs;
  } catch {
    return null; // not about to stop a notice over one unreadable file
  }
}

/** How many *other* assemblies in `entries` reference the part at `partRelPath`.
 * `assemblyRelPath` (the assembly whose part is about to be edited) is excluded. Each assembly counts at most once even if
 * it references the part several times. This is the pure, unit-testable core (ADR 0274 §6). */
export async function countSharedPartReferences(
  entries: AssemblyFileEntry[],
  partRelPath: string,
  assemblyRelPath: string
): Promise<number> {
  const target = normalizePath(partRelPath);
  const self = normalizePath(assemblyRelPath);
  let n = 0;
  for (const e of entries) {
    if (normalizePath(e.relPath) === self) continue;
    const refs = await referencesOf(e.bytes, dirName(e.relPath));
    if (refs?.has(target)) n++;
  }
  return n;
}

/** What a project folder's `.3dba` file held when it was last read. */
interface ParsedAssembly {
  modified: number;
  size: number;
  refs: ReadonlySet<string>;
}

/** The parsed references of each `.3dba`, by path, kept per project folder: the count is not read again for a file that has
 * not changed, and a file that has (or is new) is read again, so the notice follows the project (ADR 0274 §6). */
const parsedByProject = new WeakMap<FileSystemDirectoryHandle, Map<string, ParsedAssembly>>();

function cacheOf(project: FileSystemDirectoryHandle): Map<string, ParsedAssembly> {
  let cache = parsedByProject.get(project);
  if (!cache) {
    cache = new Map();
    parsedByProject.set(project, cache);
  }
  return cache;
}

/** Read the `.3dba` files of the project folder and count how many *other* assemblies reference `partRelPath`, excluding the
 * assembly being edited. Files are re-read only when they have changed since the last call. Returns 0 with no project folder. */
export async function sharedPartUsageInProject(
  project: FileSystemDirectoryHandle | null,
  partRelPath: string,
  assemblyRelPath: string
): Promise<number> {
  if (!project) return 0;
  const { files } = await listFiles(project, ['.3dba']);
  const target = normalizePath(partRelPath);
  const self = normalizePath(assemblyRelPath);
  const cache = cacheOf(project);
  // a file that is gone is dropped, so its count does not linger
  const present = new Set(files);
  for (const key of [...cache.keys()]) if (!present.has(key)) cache.delete(key);

  let n = 0;
  for (const rel of files) {
    if (normalizePath(rel) === self) continue;
    let file: File;
    try {
      file = await (await fileIn(project, rel)).getFile();
    } catch {
      continue; // a file that cannot be read is not about to make the count wrong
    }
    let parsed = cache.get(rel);
    if (!parsed || parsed.modified !== file.lastModified || parsed.size !== file.size) {
      const refs = await referencesOf(new Uint8Array(await file.arrayBuffer()), dirName(rel));
      if (!refs) {
        cache.delete(rel);
        continue;
      }
      parsed = { modified: file.lastModified, size: file.size, refs };
      cache.set(rel, parsed);
    }
    if (parsed.refs.has(target)) n++;
  }
  return n;
}
