import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fileIn, listFiles, pathIn, readBytes, rememberFolder, writeFile, writeFilesInto } from '../../apps/web/src/files';
import { isShellHandle, shellFolder } from '../../apps/web/src/shellFolder';

/**
 * The folder the desktop shell reads for the page on a network path (ADR 0278), through the program's own folder functions (files.ts). The
 * shell's commands (roots.rs) are stood in for by a folder in memory that answers as they do: errors are strings that start with the name
 * of the DOMException the handles would throw. The checks of paths and links are roots.rs's own tests.
 */

const enc = new TextEncoder();
let files: Map<string, { bytes: Uint8Array; modified: number }>;
let dirs: Set<string>;
let allowed: boolean;
let answerConsent: boolean;
let consentAsked: number;
let failWrite: string | null;
const calls: string[] = [];

const kind = (path: string) => (dirs.has(path) ? 'directory' : files.has(path) ? 'file' : null);
const parent = (path: string) => path.split('/').slice(0, -1).join('/');
function mayWrite(): void {
  if (!allowed) {
    consentAsked++;
    allowed = answerConsent;
  }
  if (!allowed) throw 'NotAllowedError: writing in the folder was not allowed';
}

function invoke(cmd: string, args: Record<string, unknown> | Uint8Array, options?: { headers: Record<string, string> }): Promise<unknown> {
  calls.push(cmd);
  return new Promise((resolve, reject) => {
    try {
      const a = args as Record<string, string | boolean>;
      if (!(args instanceof Uint8Array) && a.root !== 'tok') throw 'NotFoundError: the folder is no longer open';
      const path = a.path as string;
      switch (cmd) {
        case 'folder_kind':
          return resolve(kind(path));
        case 'folder_list':
          if (kind(path) !== 'directory') throw 'NotFoundError: not there';
          return resolve(
            [...dirs, ...files.keys()].filter((p) => p !== '' && parent(p) === path).map((p) => ({ name: p.split('/').pop(), directory: dirs.has(p) })),
          );
        case 'folder_read': {
          const f = files.get(path);
          if (!f) throw 'NotFoundError: not there';
          const out = new Uint8Array(8 + f.bytes.length);
          new DataView(out.buffer).setFloat64(0, f.modified, true);
          out.set(f.bytes, 8);
          return resolve(out.buffer);
        }
        case 'folder_may_write':
          return resolve(allowed);
        case 'folder_allow_write':
          if (!allowed) {
            consentAsked++;
            allowed = answerConsent;
          }
          return resolve(allowed);
        case 'folder_create':
          mayWrite();
          if (kind(parent(path)) !== 'directory') throw 'NotFoundError: no folder';
          if (a.directory) dirs.add(path);
          else if (!files.has(path)) files.set(path, { bytes: new Uint8Array(), modified: 1 });
          return resolve(null);
        case 'folder_write': {
          const h = options!.headers;
          if (h['x-root'] !== 'tok') throw 'NotFoundError: the folder is no longer open';
          const at = decodeURIComponent(h['x-path']!);
          mayWrite();
          if (at === failWrite) throw 'InvalidModificationError: the disk is full';
          files.set(at, { bytes: args as Uint8Array, modified: 2 });
          return resolve(null);
        }
        case 'folder_remove':
          mayWrite();
          if (!files.delete(path)) throw 'InvalidModificationError: not a file';
          return resolve(null);
      }
      throw `unknown command ${cmd}`;
    } catch (e) {
      reject(e);
    }
  });
}

const opened = { kind: 'file', name: '組.3dba' } as FileSystemFileHandle;
const folder = () => shellFolder('tok', '專案', opened, '組.3dba');

beforeEach(() => {
  files = new Map([
    ['組.3dba', { bytes: enc.encode('asm'), modified: 1700000000123 }],
    ['零件/銷.3dbx', { bytes: enc.encode('pin'), modified: 1700000000456 }],
    ['零件/深/板.3dbx', { bytes: enc.encode('plate'), modified: 5 }],
    ['說明.txt', { bytes: enc.encode('x'), modified: 5 }],
  ]);
  dirs = new Set(['', '零件', '零件/深', '.git']);
  allowed = false;
  answerConsent = true;
  consentAsked = 0;
  failWrite = null;
  calls.length = 0;
  vi.stubGlobal('__TAURI_INTERNALS__', { invoke });
});

afterEach(() => vi.unstubAllGlobals());

describe('a folder the desktop shell reads for the page (ADR 0278)', () => {
  it('reads the files an assembly refers to, with their time of change', async () => {
    const pin = await fileIn(folder(), '零件/銷.3dbx');
    expect(new TextDecoder().decode(await readBytes(pin))).toBe('pin');
    const f = await pin.getFile();
    expect([f.name, f.size, f.lastModified]).toEqual(['銷.3dbx', 3, 1700000000456]);
    expect(calls).not.toContain('folder_allow_write');
  });

  it('names a missing file or a file taken for a folder as the handles do', async () => {
    await expect(fileIn(folder(), '零件/沒有.3dbx')).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(fileIn(folder(), '零件/銷.3dbx/x')).rejects.toMatchObject({ name: 'TypeMismatchError' });
    await expect(fileIn(folder(), '零件')).rejects.toMatchObject({ name: 'TypeMismatchError' });
    await expect(fileIn(folder(), '../外.3dbx')).rejects.toMatchObject({ name: 'NotFoundError' });
    await expect(folder().getFileHandle('a/b')).rejects.toBeInstanceOf(TypeError);
    // an error of the shell keeps its message and name
    const lost = shellFolder('gone', '專案', opened, '組.3dba');
    await expect(fileIn(lost, '組.3dba')).rejects.toMatchObject({ name: 'NotFoundError', message: 'the folder is no longer open' });
  });

  it('lists the documents in it and below it, leaving hidden folders out', async () => {
    files.set('.git/x.3dbx', { bytes: enc.encode(''), modified: 1 });
    expect(await listFiles(folder(), ['.3dbx', '.3dba'])).toEqual({ files: ['組.3dba', '零件/深/板.3dbx', '零件/銷.3dbx'], truncated: false });
  });

  it('finds the opened file and the files in it by their paths, and nothing of another folder', async () => {
    const f = folder();
    expect(await pathIn(f, opened)).toBe('組.3dba');
    expect(await pathIn(f, await fileIn(f, '零件/深/板.3dbx'))).toBe('零件/深/板.3dbx');
    const sub = await f.getDirectoryHandle('零件');
    expect(await sub.resolve(await fileIn(f, '零件/深/板.3dbx'))).toEqual(['深', '板.3dbx']);
    expect(await sub.resolve(await fileIn(f, '組.3dba'))).toBeNull();
    expect(await pathIn(f, { kind: 'file', name: '組.3dba' } as FileSystemFileHandle)).toBeNull();
    const other = shellFolder('other', '別的', { kind: 'file' } as FileSystemFileHandle, 'a.3dba');
    expect(await other.resolve(await fileIn(f, '組.3dba'))).toBeNull();
    expect(await (await fileIn(f, '組.3dba')).isSameEntry(await fileIn(f, '組.3dba'))).toBe(true);
    expect(await (await fileIn(f, '組.3dba')).isSameEntry(await fileIn(f, '說明.txt'))).toBe(false);
  });

  it('writes a file once the user allows writing in the folder, and asks only once', async () => {
    const pin = await fileIn(folder(), '零件/銷.3dbx');
    await writeFile(pin, enc.encode('new pin'));
    expect(consentAsked).toBe(1);
    expect(new TextDecoder().decode(files.get('零件/銷.3dbx')!.bytes)).toBe('new pin');
    await writeFile(await fileIn(folder(), '組.3dba'), enc.encode('asm 2'));
    expect(consentAsked).toBe(1);
    expect(new TextDecoder().decode(files.get('組.3dba')!.bytes)).toBe('asm 2');
  });

  it('says reading is allowed, and writing only after the user allowed it', async () => {
    const pin = (await fileIn(folder(), '零件/銷.3dbx')) as FileSystemFileHandle & { queryPermission(p: object): Promise<string> };
    expect(await pin.queryPermission({ mode: 'read' })).toBe('granted');
    expect(await pin.queryPermission({ mode: 'readwrite' })).toBe('prompt');
    expect(consentAsked).toBe(0);
    await writeFile(pin, enc.encode('x'));
    expect(await pin.queryPermission({ mode: 'readwrite' })).toBe('granted');
  });

  it('writes nothing when the user does not allow it', async () => {
    answerConsent = false;
    await expect(writeFile(await fileIn(folder(), '零件/銷.3dbx'), enc.encode('x'))).rejects.toThrow();
    expect(new TextDecoder().decode(files.get('零件/銷.3dbx')!.bytes)).toBe('pin');
    await expect(writeFilesInto(folder(), [{ path: '新/a.3dbx', bytes: enc.encode('a') }])).rejects.toMatchObject({ name: 'NotAllowedError' });
    expect(dirs.has('新')).toBe(false);
  });

  it('writes new files into new folders, and takes them back when one cannot be written', async () => {
    await writeFilesInto(folder(), [
      { path: '新/a.3dbx', bytes: enc.encode('a') },
      { path: '新/更深/b.3dbx', bytes: enc.encode('b') },
    ]);
    expect(new TextDecoder().decode(files.get('新/更深/b.3dbx')!.bytes)).toBe('b');
    failWrite = '新/d.3dbx';
    await expect(
      writeFilesInto(folder(), [
        { path: '新/c.3dbx', bytes: enc.encode('c') },
        { path: '新/d.3dbx', bytes: enc.encode('d') },
      ]),
    ).rejects.toMatchObject({ name: 'InvalidModificationError' });
    expect(files.has('新/c.3dbx')).toBe(false);
    expect(files.has('新/d.3dbx')).toBe(false);
    expect(files.has('新/a.3dbx')).toBe(true);
  });

  it('is never kept for the next session, where it would come back without the folder registered', async () => {
    const f = folder();
    expect(isShellHandle(f)).toBe(true);
    expect(isShellHandle(opened)).toBe(false);
    expect(() => structuredClone(f)).toThrow(expect.objectContaining({ name: 'DataCloneError' }));
    expect(() => structuredClone(f.getFileHandle)).toThrow();
    const put = vi.fn();
    vi.stubGlobal('indexedDB', { open: put });
    await rememberFolder(f);
    expect(put).not.toHaveBeenCalled();
  });
});
