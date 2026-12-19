/**
 * ADR 0274 §5: the external references of an assembly. Each file the assembly uses is followed
 * (`linked`), locked (`locked`: the part keeps what it was last built as when the file changes), or
 * detached (`detached`: the file is not read at all). A locked or detached file is not read again by
 * the folder watch; 「更新連結」 reads it now and records the content hash it read, so a later lock can
 * tell whether the file changed meanwhile. Detaching never embeds the part: the assembly still needs
 * the file to build when it is opened again.
 *
 * The model's command and the text format are checked in packages/model/test/assembly.test.ts. This
 * file checks the store's reading behavior with a project folder; the menus, the tree labels and the
 * dialog are checked by tests/phase8/context-menus.test.ts and the e2e (tests/e2e/phase2-assembly.js).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { applyAssemblyCommand, createEmptyAssembly, createEmptyPart, type AssemblyDoc } from '@3db/model';
import { writePartFile } from '@3db/io';
import type { AssemblyHost } from '../../apps/web/src/state/assembly';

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

/** A project folder in memory: `path` is "/"-separated, as the store joins it. */
function folderOf(files: Map<string, { bytes: Uint8Array; modified: number }>): FileSystemDirectoryHandle {
  const dir = (prefix: string): FileSystemDirectoryHandle =>
    ({
      kind: 'directory',
      name: prefix || '專案',
      async getDirectoryHandle(name: string) {
        return dir(prefix ? `${prefix}/${name}` : name);
      },
      async getFileHandle(name: string) {
        const path = prefix ? `${prefix}/${name}` : name;
        const entry = files.get(path);
        if (!entry) throw new DOMException(`找不到 ${path}`, 'NotFoundError');
        return {
          kind: 'file',
          name,
          async getFile() {
            return {
              name,
              size: entry.bytes.length,
              lastModified: entry.modified,
              async arrayBuffer() {
                return entry.bytes.buffer.slice(entry.bytes.byteOffset, entry.bytes.byteOffset + entry.bytes.byteLength);
              },
            };
          },
        } as unknown as FileSystemFileHandle;
      },
      async resolve() {
        return null;
      },
    }) as unknown as FileSystemDirectoryHandle;
  return dir('');
}

const partBytes = async (property: string) => writePartFile({ ...createEmptyPart(), properties: { 名稱: property } });

/** A host whose worker records the key of every part it builds, so a test can tell whether a file was built again. */
function storeWith() {
  const built: string[] = [];
  const host = {
    api: {
      buildPart: async (key: string) => {
        built.push(key);
        return { key, mesh: null, problems: [] };
      },
      solveAssembly: async () => ({ poses: new Map(), components: new Map(), mates: new Map(), ms: 0 }),
      retainParts: async () => {},
    },
    changed: () => {},
    notify: () => {},
    partsBuilt: () => {},
    projectFolder: async () => null,
    locked: () => false,
  } as unknown as AssemblyHost;
  return { host, built };
}

/** 定位板<1> of 零件.3dbx, fixed at the origin. */
function jig(path = '零件.3dbx'): AssemblyDoc {
  return applyAssemblyCommand(createEmptyAssembly(), {
    type: 'insertComponent',
    file: { id: 'file1', path },
    component: { id: 'comp1', file: 'file1', instance: 1, fixed: true, placement: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } },
  });
}

const waitFor = async (check: () => boolean, what: string, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
};

describe('the external references of an assembly (B4.4, ADR 0274 §5)', () => {
  let AssemblyStore: typeof import('../../apps/web/src/state/assembly').AssemblyStore;

  beforeAll(async () => {
    ({ AssemblyStore } = await import('../../apps/web/src/state/assembly'));
  });

  it('reads a linked file once and follows it when the folder watch sees it change', async () => {
    const files = new Map([['零件.3dbx', { bytes: await partBytes('a'), modified: 1000 }]]);
    const { host, built } = storeWith();
    const a = new AssemblyStore(host, { doc: jig(), handle: null, fileName: null, folder: '', untitled: '組合件', project: folderOf(files) });
    await waitFor(() => a.getState().files.get('零件.3dbx')?.status === 'ok', 'the part to load');
    const first = a.getState().files.get('零件.3dbx')!;
    if (first.status !== 'ok') throw new Error('not ok');
    expect(built).toEqual([first.key]);

    files.set('零件.3dbx', { bytes: await partBytes('b'), modified: 2000 });
    await a.refresh();
    await waitFor(() => {
      const s = a.getState().files.get('零件.3dbx');
      return s?.status === 'ok' && s.key !== first.key;
    }, 'the part to be read again');
    expect(built).toHaveLength(2);
  });

  it('a locked file is not followed by the folder watch; 「更新連結」 reads it and records the hash it read', async () => {
    const files = new Map([['零件.3dbx', { bytes: await partBytes('a'), modified: 1000 }]]);
    const { host, built } = storeWith();
    const a = new AssemblyStore(host, { doc: jig(), handle: null, fileName: null, folder: '', untitled: '組合件', project: folderOf(files) });
    await waitFor(() => a.getState().files.get('零件.3dbx')?.status === 'ok', 'the part to load');
    const first = a.getState().files.get('零件.3dbx')!;
    if (first.status !== 'ok') throw new Error('not ok');

    a.lockFileLink('file1');
    const locked = a.getState().doc.files.find((f) => f.id === 'file1')!.link!;
    expect(locked).toMatchObject({ state: 'locked', lastKnownHash: first.key });
    expect(built).toHaveLength(1);

    files.set('零件.3dbx', { bytes: await partBytes('b'), modified: 2000 });
    await a.refresh();
    await new Promise((r) => setTimeout(r, 50));
    expect(a.getState().files.get('零件.3dbx')).toEqual(first); // unchanged: the lock held the change back
    expect(built).toHaveLength(1);

    await a.followFileLink('file1');
    const followed = a.getState().doc.files.find((f) => f.id === 'file1')!.link!;
    const after = a.getState().files.get('零件.3dbx')!;
    if (after.status !== 'ok') throw new Error('not ok after the update');
    expect(after.key).not.toBe(first.key);
    // the hash recorded is the one that was read, not the one the lock was taken at
    expect(followed).toEqual({ state: 'linked', lastKnownHash: after.key, lastSeenAt: expect.any(Number) });
    expect(built).toHaveLength(2);
  });

  it('a detached file is not read at all, and the file is still needed when the assembly is opened again', async () => {
    const files = new Map([['零件.3dbx', { bytes: await partBytes('a'), modified: 1000 }]]);
    const { host, built } = storeWith();
    const detached = applyAssemblyCommand(jig(), { type: 'setFileLink', fileId: 'file1', state: 'detached', at: 1 });
    const a = new AssemblyStore(host, { doc: detached, handle: null, fileName: null, folder: '', untitled: '組合件', project: folderOf(files) });
    expect(a.getState().files.get('零件.3dbx')?.status).toBe('detached');
    expect(built).toEqual([]);
    // the folder watch does not read it either
    await a.refresh();
    await new Promise((r) => setTimeout(r, 50));
    expect(a.getState().files.get('零件.3dbx')?.status).toBe('detached');
    expect(built).toEqual([]);
  });

  it('detaching keeps what this session built; a new session reads the file only after 「更新連結」', async () => {
    const files = new Map([['零件.3dbx', { bytes: await partBytes('a'), modified: 1000 }]]);
    const doc = jig();
    const first = storeWith();
    const a = new AssemblyStore(first.host, { doc, handle: null, fileName: null, folder: '', untitled: '組合件', project: folderOf(files) });
    await waitFor(() => a.getState().files.get('零件.3dbx')?.status === 'ok', 'the part to load');
    const built = a.getState().files.get('零件.3dbx')!;
    a.detachFileLink('file1');
    expect(a.getState().doc.files[0]!.link).toMatchObject({ state: 'detached' });
    // what this session built stays: the component is still on the screen
    expect(a.getState().files.get('零件.3dbx')).toEqual(built);
    // 「重新計算」 reads the files again, but not a detached one: the part stays built and drawn
    a.reload();
    expect(a.getState().files.get('零件.3dbx')).toEqual(built);
    expect(first.built).toHaveLength(1);

    // opened again: the file is not read, so the component has nothing to show until the link comes back
    const again = storeWith();
    const b = new AssemblyStore(again.host, { doc: a.getState().doc, handle: null, fileName: null, folder: '', untitled: '組合件', project: folderOf(files) });
    expect(b.getState().files.get('零件.3dbx')?.status).toBe('detached');
    expect(again.built).toEqual([]);
    await b.followFileLink('file1');
    expect(b.getState().doc.files[0]!.link).toMatchObject({ state: 'linked', lastKnownHash: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(b.getState().files.get('零件.3dbx')?.status).toBe('ok');
    expect(again.built).toHaveLength(1);
  });

  it('relinking a detached file points it at the new file and follows it again (ADR 0274 §5.4)', async () => {
    const files = new Map([
      ['零件.3dbx', { bytes: await partBytes('a'), modified: 1000 }],
      ['新版.3dbx', { bytes: await partBytes('b'), modified: 2000 }],
    ]);
    const detached = applyAssemblyCommand(jig(), { type: 'setFileLink', fileId: 'file1', state: 'detached', at: 1 });
    const { host } = storeWith();
    const a = new AssemblyStore(host, { doc: detached, handle: null, fileName: null, folder: '', untitled: '組合件', project: folderOf(files) });
    a.relink('file1', '新版.3dbx');
    expect(a.getState().doc.files[0]).toEqual({ id: 'file1', path: '新版.3dbx' });
    await waitFor(() => a.getState().files.get('新版.3dbx')?.status === 'ok', 'the new file to load');
  });
});
