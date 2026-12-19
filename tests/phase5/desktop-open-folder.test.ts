import { afterEach, describe, expect, it, vi } from 'vitest';

type Listener = (e: { data: unknown; additionalObjects?: unknown[] }) => void;

type Reply = { ok: boolean; objects?: unknown[]; data?: Record<string, unknown> } | null;

/** A stand-in for WebView2 and the shell: `reply` says what the shell answers to a message ('3db-folder' or '3db-folder-root'). */
function shell(reply: (objects: unknown[] | null, prefix: string) => Reply) {
  const listeners = new Set<Listener>();
  const answer = (message: string, objects: unknown[] | null) => {
    const [, prefix, id] = /^(.*):(\d+)$/.exec(message)!;
    const r = reply(objects, prefix!);
    if (r) queueMicrotask(() => listeners.forEach((l) => l({ data: { ...r.data, threeDbFolder: Number(id), ok: r.ok }, additionalObjects: r.objects })));
  };
  const webview = {
    postMessage: (m: string) => answer(m, null),
    postMessageWithAdditionalObjects: (m: string, o: unknown[]) => answer(m, o),
    addEventListener: (_: string, l: Listener) => void listeners.add(l),
    removeEventListener: (_: string, l: Listener) => void listeners.delete(l),
  };
  vi.stubGlobal('window', { __TAURI_INTERNALS__: {}, chrome: { webview } });
  return listeners;
}

const load = () => import('../../apps/web/src/desktopFiles');
const file = { name: '組.3dba' } as File;
const handle = { kind: 'file', getFile: async () => file } as unknown as FileSystemFileHandle;
const folder = { kind: 'directory' } as FileSystemDirectoryHandle;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
  vi.useRealTimers();
});

describe('the folder of a file opened in the desktop version (ADR 0277)', () => {
  it('is not asked for in a browser', async () => {
    vi.stubGlobal('window', {});
    const d = await load();
    expect(await d.desktopFolders()).toBe(false);
    expect(await d.openWithFolder(file)).toBeNull();
  });

  it('comes with the file, and serves while the references stay inside it', async () => {
    const listeners = shell((o) => ({ ok: true, objects: o ? [folder, handle] : [] }));
    const d = await load();
    expect(await d.desktopFolders()).toBe(true);
    expect(await d.openWithFolder(file)).toEqual({ handle, folder });
    expect(listeners.size).toBe(0);
    expect(d.ownFolder(handle, ['銷.3dbx', '零件/板.3dbx', '零件/../板.3dbx', '..板.3dbx'])).toBe(folder);
    expect(d.ownFolder(handle, ['銷.3dbx', '../板.3dbx'])).toBeNull();
    expect(d.ownFolder(handle, ['零件/../../板.3dbx'])).toBeNull();
    expect(d.ownFolder({ kind: 'file' } as FileSystemFileHandle, [])).toBeNull();
  });

  const refused = { kind: 'file', getFile: () => Promise.reject(new DOMException('An attempt was made to break through the security policy of the user agent.', 'SecurityError')) } as unknown as FileSystemFileHandle;

  it('is read by the shell where the handles cannot read (a network path, ADR 0278), keeping the file to save in place', async () => {
    const asked: string[] = [];
    shell((o, prefix) => {
      asked.push(prefix);
      if (prefix === '3db-folder-root') return o?.length === 1 && o[0] === file ? { ok: true, data: { root: 'r1', name: '專案' } } : { ok: false };
      return { ok: true, objects: o ? [folder, refused] : [] };
    });
    const d = await load();
    const opened = await d.openWithFolder(file);
    expect(asked).toEqual(['3db-folder', '3db-folder-root']);
    expect(opened?.handle).toBe(refused);
    const shellFolder = opened!.folder!;
    expect(shellFolder).not.toBe(folder);
    expect([shellFolder.kind, shellFolder.name]).toEqual(['directory', '專案']);
    expect(d.folderOfOpened(refused)).toBe(shellFolder);
    expect(d.ownFolder(refused, ['銷.3dbx'])).toBe(shellFolder);
    // the file the user picked is found in it by its name, as the handles would
    expect(await shellFolder.resolve(refused)).toEqual(['組.3dba']);
  });

  it('is left out where neither the handles nor the shell can read it, so the folder is asked for', async () => {
    shell((o, prefix) => (prefix === '3db-folder-root' ? { ok: false } : { ok: true, objects: o ? [folder, refused] : [] }));
    const d = await load();
    expect(await d.openWithFolder(file)).toEqual({ handle: refused, folder: null });
    expect(d.folderOfOpened(refused)).toBeNull();
    expect(d.ownFolder(refused, ['銷.3dbx'])).toBeNull();
  });

  it('is null when the shell refuses', async () => {
    shell((o) => ({ ok: o === null }));
    const d = await load();
    expect(await d.openWithFolder(file)).toBeNull();
  });

  it('gives up on a shell that does not answer', async () => {
    vi.useFakeTimers();
    const listeners = shell(() => null);
    const d = await load();
    const supported = d.desktopFolders();
    await vi.advanceTimersByTimeAsync(1000);
    expect(await supported).toBe(false);
    expect(listeners.size).toBe(0);
  });

  it('asks only for the documents that refer to files or are referred to', async () => {
    const { usesFolder } = await load();
    expect(['a.3dbx', 'a.3DBA', 'a.3dbd'].every(usesFolder)).toBe(true);
    expect(['a.step', 'a.3dbp', 'a.3dbx.txt'].some(usesFolder)).toBe(false);
  });
});
