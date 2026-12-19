import { describe, expect, it } from 'vitest';
import { applyAssemblyCommand, createEmptyAssembly, createEmptyPart, type AssemblyDoc } from '@3db/model';
import { writeAssemblyFile, writePartFile } from '@3db/io';
import { countSharedPartReferences, sharedPartUsageInProject } from '../../apps/web/src/state/sharedPartUsage';

// Browser APIs the store and its imports expect in Node (the same shims as assembly-in-place-edit.test.ts).
class MockWorker {
  postMessage() {}
  addEventListener() {}
  removeEventListener() {}
  terminate() {}
}
if (typeof (globalThis as unknown as { Worker?: unknown }).Worker === 'undefined') (globalThis as unknown as { Worker: typeof MockWorker }).Worker = MockWorker;
if (typeof (globalThis as unknown as { window?: unknown }).window === 'undefined') {
  (globalThis as unknown as { window: unknown }).window = { addEventListener: () => {}, removeEventListener: () => {}, location: { href: '' }, document: { title: '', addEventListener: () => {}, hidden: false } };
}
if (typeof (globalThis as unknown as { document?: unknown }).document === 'undefined') {
  (globalThis as unknown as { document: unknown }).document = { addEventListener: () => {}, removeEventListener: () => {}, title: '', hidden: false };
}

/** The bytes of an assembly that lists `files` as its file references, straight into the document: a real `.3dba`, but one
 *  the model would refuse to build from the UI (a `../` path, or the same path twice) — the reader must still cope (§6). */
async function assemblyWithFiles(files: { id: string; path: string }[]): Promise<Uint8Array> {
  const doc = createEmptyAssembly();
  doc.files = files as never;
  return writeAssemblyFile(doc);
}

/** The bytes of an assembly that inserts one component built from `path`. */
async function assemblyReferencing(path: string): Promise<Uint8Array> {
  const doc = applyAssemblyCommand(createEmptyAssembly(), {
    type: 'insertComponent',
    file: { id: 'file1', path },
    component: { id: 'comp1', file: 'file1', instance: 1, fixed: true, placement: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } },
  });
  return writeAssemblyFile(doc);
}

/** One project folder in memory: `path` is "/"-separated, as the store joins it, with `entries()` and `resolve()` as the
 *  browser gives them (a file handle carries its path so the folder can resolve it). */
function projectFolder(files: Map<string, { bytes: Uint8Array; modified: number }>): FileSystemDirectoryHandle {
  const fileHandle = (path: string, entry: { bytes: Uint8Array; modified: number }): FileSystemFileHandle & { __path: string } =>
    ({
      kind: 'file',
      name: path.split('/').pop()!,
      __path: path,
      async getFile() {
        return {
          name: path.split('/').pop()!,
          size: entry.bytes.length,
          lastModified: entry.modified,
          async arrayBuffer() {
            return entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength);
          },
        } as unknown as File;
      },
    }) as unknown as FileSystemFileHandle & { __path: string };
  const dir = (prefix: string): FileSystemDirectoryHandle =>
    ({
      kind: 'directory',
      name: prefix ? prefix.split('/').pop()! : '專案',
      async getDirectoryHandle(name: string) {
        return dir(prefix ? `${prefix}/${name}` : name);
      },
      async getFileHandle(name: string) {
        const path = prefix ? `${prefix}/${name}` : name;
        const entry = files.get(path);
        if (!entry) throw new DOMException(`找不到 ${path}`, 'NotFoundError');
        return fileHandle(path, entry);
      },
      async resolve(handle: FileSystemHandle) {
        const path = (handle as unknown as { __path?: string }).__path;
        return path ? path.split('/') : null;
      },
      async *entries() {
        const seenDirs = new Set<string>();
        for (const path of files.keys()) {
          if (prefix && !path.startsWith(`${prefix}/`)) continue;
          const rest = prefix ? path.slice(prefix.length + 1) : path;
          const first = rest.split('/')[0]!;
          const childPath = prefix ? `${prefix}/${first}` : first;
          if (rest.includes('/')) {
            if (seenDirs.has(childPath)) continue;
            seenDirs.add(childPath);
            yield [first, dir(childPath)] as [string, FileSystemHandle];
          } else {
            yield [first, fileHandle(path, files.get(path)!)] as [string, FileSystemHandle];
          }
        }
      },
    }) as unknown as FileSystemDirectoryHandle;
  return dir('');
}

describe('countSharedPartReferences (ADR 0274 §6 shared part usage)', () => {
  it('counts other assemblies referencing the part, excluding the assembly being edited', async () => {
    const a = await assemblyReferencing('零件A.3dbx');
    const b = await assemblyReferencing('零件B.3dbx');
    // editing 零件A.3dbx from assembly A: B does not reference it, A is self → 0
    expect(await countSharedPartReferences(
      [{ relPath: '組合件A.3dba', bytes: a }, { relPath: '組合件B.3dba', bytes: b }],
      '零件A.3dbx',
      '組合件A.3dba',
    )).toBe(0);
    // editing from assembly B: A references it → 1
    expect(await countSharedPartReferences(
      [{ relPath: '組合件A.3dba', bytes: a }, { relPath: '組合件B.3dba', bytes: b }],
      '零件A.3dbx',
      '組合件B.3dba',
    )).toBe(1);
  });

  it('counts each referencing assembly at most once', async () => {
    // the same part twice in one assembly (the model allows it in the document even though the UI does not build it)
    const a = await assemblyWithFiles([{ id: 'f1', path: '零件X.3dbx' }, { id: 'f2', path: '零件X.3dbx' }]);
    const b = await assemblyReferencing('零件X.3dbx');
    expect(await countSharedPartReferences(
      [{ relPath: '組合件A.3dba', bytes: a }, { relPath: '組合件B.3dba', bytes: b }],
      '零件X.3dbx',
      '組合件C.3dba',
    )).toBe(2);
  });

  it('resolves ../ references to the same normalized path', async () => {
    // the path the reader must normalize: `子資料夾/../零件Y.3dbx` is 零件Y.3dbx in the project folder
    const a = await assemblyWithFiles([{ id: 'f1', path: '子資料夾/../零件Y.3dbx' }]);
    expect(await countSharedPartReferences(
      [{ relPath: '組合件A.3dba', bytes: a }],
      '零件Y.3dbx',
      '組合件B.3dba',
    )).toBe(1);
  });

  it('ignores non-assembly and unreadable entries', async () => {
    const notAssembly = new TextEncoder().encode('{ "kind": "part" }');
    expect(await countSharedPartReferences(
      [{ relPath: '組合件A.3dba', bytes: notAssembly }],
      '零件Z.3dbx',
      '組合件B.3dba',
    )).toBe(0);
  });
});

describe('sharedPartUsageInProject (ADR 0274 §6: the count really reads the project)', () => {
  it('reads two real .3dba files and counts the one that is not the assembly being edited', async () => {
    const files = new Map([
      ['夾具.3dba', { bytes: await assemblyReferencing('零件.3dbx'), modified: 1000 }],
      ['夾具2.3dba', { bytes: await assemblyReferencing('零件.3dbx'), modified: 1000 }],
      ['無關.3dba', { bytes: await assemblyReferencing('別的零件.3dbx'), modified: 1000 }],
    ]);
    const project = projectFolder(files);
    // edited from 夾具.3dba: 夾具2.3dba references the part, 夾具 is self, 無關 does not → 1
    expect(await sharedPartUsageInProject(project, '零件.3dbx', '夾具.3dba')).toBe(1);
  });

  it('re-reads a file that changed and drops one that is gone', async () => {
    const files = new Map([
      ['夾具.3dba', { bytes: await assemblyReferencing('零件.3dbx'), modified: 1000 }],
      ['夾具2.3dba', { bytes: await assemblyReferencing('零件.3dbx'), modified: 1000 }],
    ]);
    const project = projectFolder(files);
    expect(await sharedPartUsageInProject(project, '零件.3dbx', '')).toBe(2);

    // 夾具2.3dba no longer references the part: the cached count must not linger
    files.set('夾具2.3dba', { bytes: await assemblyReferencing('別的零件.3dbx'), modified: 2000 });
    expect(await sharedPartUsageInProject(project, '零件.3dbx', '')).toBe(1);

    // 夾具.3dba deleted: only the changed reading is left
    files.delete('夾具.3dba');
    expect(await sharedPartUsageInProject(project, '零件.3dbx', '')).toBe(0);
  });

  it('counts nothing without a project folder', async () => {
    expect(await sharedPartUsageInProject(null, '零件.3dbx', '夾具.3dba')).toBe(0);
  });
});

describe('the notice before editing a shared part (ADR 0274 §6)', () => {
  it('says how many other assemblies share the part, before the edit goes on', async () => {
    const { store } = await import('../../apps/web/src/state/store');
    const { AssemblyStore } = await import('../../apps/web/src/state/assembly');

    const files = new Map([
      ['夾具.3dba', { bytes: await assemblyReferencing('零件.3dbx'), modified: 1000 }],
      ['夾具2.3dba', { bytes: await assemblyReferencing('零件.3dbx'), modified: 1000 }],
      ['零件.3dbx', { bytes: await writePartFile(createEmptyPart()), modified: 1000 }],
    ]);
    const project = projectFolder(files);

    const host = {
      api: {
        buildPart: async (key: string) => ({ key, mesh: null, problems: [] }),
        solveAssembly: async () => ({ poses: new Map(), components: new Map(), mates: new Map(), ms: 0 }),
        retainParts: async () => {},
      },
      changed: () => {},
      notify: () => {},
      partsBuilt: () => {},
      projectFolder: async () => project,
      locked: () => false,
    };
    const doc: AssemblyDoc = applyAssemblyCommand(createEmptyAssembly(), {
      type: 'insertComponent',
      file: { id: 'file1', path: '零件.3dbx' },
      component: { id: 'comp1', file: 'file1', instance: 1, fixed: true, placement: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } },
    });
    const handle = await (await import('../../apps/web/src/files')).fileIn(project, '夾具.3dba');
    const assembly = new AssemblyStore(host as never, { doc, handle, fileName: '夾具.3dba', folder: '', untitled: '夾具', project });

    // the project folder the count and the edit read from
    (store as unknown as { project: FileSystemDirectoryHandle | null }).project = project;
    store.assembly = assembly;

    const seen: string[] = [];
    const original = store.notify.bind(store);
    store.notify = (text: string, kind?) => {
      seen.push(text);
      original(text, kind);
    };
    try {
      // the part file must be read first, or 「開啟零件」 refuses with 「找不到」
      for (let i = 0; i < 300 && assembly.getState().files.get('零件.3dbx')?.status !== 'ok'; i++) await new Promise((r) => setTimeout(r, 10));

      await store.openComponentPart('comp1');
      expect(seen.some((text) => text.includes('也被本專案的 1 個組合件引用'))).toBe(true);
    } finally {
      store.notify = original;
      store.assembly = null;
      (store as unknown as { project: FileSystemDirectoryHandle | null }).project = null;
    }
  });
});
