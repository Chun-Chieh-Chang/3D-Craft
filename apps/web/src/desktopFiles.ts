import { normalizePath } from '@3db/model';
import { shellFolder } from './shellFolder';

/**
 * The desktop version (ADR 0277): a document is picked with `<input type="file">`, and the shell (apps/desktop/src-tauri/src/folder.rs)
 * answers with handles for it and for the folder it is in, so an assembly or a drawing finds its files without asking for the folder.
 * In a browser none of this exists and files are opened as before.
 */

interface WebView {
  postMessage(message: string): void;
  postMessageWithAdditionalObjects(message: string, objects: unknown[]): void;
  addEventListener(type: 'message', listener: (e: MessageEvent & { additionalObjects?: ArrayLike<unknown> }) => void): void;
  removeEventListener(type: 'message', listener: (e: MessageEvent) => void): void;
}

export interface OpenedWithFolder {
  handle: FileSystemFileHandle;
  /**
   * On a network path, where the handles cannot read, the folder is one the shell reads for the page (shellFolder.ts, ADR 0278); null when
   * the shell cannot give that either, and the folder is then asked for as before.
   */
  folder: FileSystemDirectoryHandle | null;
}

/** The documents that refer to other files, or are referred to by them; the shell refuses any other. */
export const usesFolder = (name: string): boolean => /\.(3dbx|3dba|3dbd)$/i.test(name);

const folders = new WeakMap<FileSystemHandle, FileSystemDirectoryHandle>();

/** The folder an opened file is in, when the shell gave it. */
export const folderOfOpened = (file: FileSystemHandle | null): FileSystemDirectoryHandle | null => (file && folders.get(file)) ?? null;

/**
 * The folder of an opened file, when it serves as its project: not when a file it refers to lies above or beside that folder (`refs` are
 * relative to the file's own folder), as the user then has to choose a higher one.
 */
export function ownFolder(file: FileSystemFileHandle, refs: readonly string[]): FileSystemDirectoryHandle | null {
  return refs.some((r) => /^(\.\.)(\/|$)/.test(normalizePath(r))) ? null : folderOfOpened(file);
}

function webview(): WebView | null {
  if (typeof window === 'undefined' || !('__TAURI_INTERNALS__' in window)) return null;
  const view = (window as unknown as { chrome?: { webview?: Partial<WebView> } }).chrome?.webview;
  return view?.postMessageWithAdditionalObjects ? (view as WebView) : null;
}

let requests = 0;

interface Answer {
  objects: ArrayLike<unknown>;
  data: { root?: unknown; name?: unknown };
}

/** The shell's answer to one message (its handles, or the folder it registered), or null when it refuses or does not answer. */
function ask(view: WebView, file: File | null, ms: number, prefix = '3db-folder'): Promise<Answer | null> {
  const id = ++requests;
  return new Promise((resolve) => {
    const done = (answer: Answer | null) => {
      clearTimeout(timer);
      view.removeEventListener('message', listener);
      resolve(answer);
    };
    const listener = (e: MessageEvent & { additionalObjects?: ArrayLike<unknown> }) => {
      const data = e.data as { threeDbFolder?: unknown; ok?: unknown; root?: unknown; name?: unknown } | null;
      if (data?.threeDbFolder === id) done(data.ok === true ? { objects: e.additionalObjects ?? [], data } : null);
    };
    const timer = setTimeout(() => done(null), ms);
    view.addEventListener('message', listener);
    try {
      if (file) view.postMessageWithAdditionalObjects(`${prefix}:${id}`, [file]);
      else view.postMessage(`${prefix}:${id}`);
    } catch {
      done(null); // not a file on the disk
    }
  });
}

let supported: Promise<boolean> | null = null;

/** Whether the shell can give folders (an old WebView2 cannot); asked once. */
export function desktopFolders(): Promise<boolean> {
  const view = webview();
  if (!view) return Promise.resolve(false);
  return (supported ??= ask(view, null, 1000).then((answer) => answer !== null));
}

/**
 * Whether files can be read through the shell's handles. WebView2 hands out handles for a file on a network path (`\\server\share`, or a
 * drive letter mapped to one), lists the folder, and writes the file, but refuses to read any file through them (SecurityError); a folder
 * given there would leave every part of an assembly 「無法載入」 without ever asking for the folder.
 */
async function readable(handle: FileSystemFileHandle): Promise<boolean> {
  try {
    await handle.getFile();
    return true;
  } catch {
    return false;
  }
}

/** The handles of a document picked with `<input type="file">`, or null. */
export async function openWithFolder(file: File): Promise<OpenedWithFolder | null> {
  const view = webview();
  const answer = view && (await ask(view, file, 5000));
  const handles = answer?.objects;
  const folder = handles?.[0] as FileSystemDirectoryHandle | undefined;
  const handle = handles?.[1] as FileSystemFileHandle | undefined;
  if (!view || !folder || !handle) return null;
  if (await readable(handle)) {
    folders.set(handle, folder);
    return { handle, folder };
  }
  // the file's own handle still saves in place; the folder is read by the shell instead, or, if it cannot, asked for as before
  const root = await ask(view, file, 5000, '3db-folder-root');
  const { root: token, name } = root?.data ?? {};
  if (typeof token !== 'string' || typeof name !== 'string') return { handle, folder: null };
  const shell = shellFolder(token, name, handle, file.name);
  folders.set(handle, shell);
  return { handle, folder: shell };
}
