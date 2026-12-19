/**
 * A folder the desktop shell reads and writes for the page (ADR 0278): on a network path WebView2's File System Access handles list a folder
 * but refuse to read any file through them. These objects stand in for the handles, with the part of their interface the program uses
 * (files.ts: fileIn, listFiles, pathIn, readBytes, writeFile, writeFilesInto, folderAccess), and go to the shell's commands
 * (apps/desktop/src-tauri/src/roots.rs) by the folder's token and a path inside it.
 */

type Invoke = (cmd: string, args?: unknown, options?: { headers: Record<string, string> }) => Promise<unknown>;

function invoke(cmd: string, args?: unknown, options?: { headers: Record<string, string> }): Promise<unknown> {
  const tauri = (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke?: Invoke } }).__TAURI_INTERNALS__;
  if (!tauri?.invoke) return Promise.reject(new DOMException('the desktop shell is not there', 'NotFoundError'));
  return tauri.invoke(cmd, args, options).catch((e: unknown) => {
    // the shell names the error the handles would have thrown ("NotFoundError: …")
    const text = String(e);
    const name = /^([A-Za-z]+Error): /.exec(text)?.[1];
    throw new DOMException(name ? text.slice(name.length + 2) : text, name ?? 'NotReadableError');
  });
}

const join = (path: string, name: string) => (path ? `${path}/${name}` : name);

/** A name inside a folder, as the handles take it: one name, not a path. */
function checked(name: string): string {
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) throw new TypeError(`"${name}" is not a name`);
  return name;
}

type Permission = { mode?: 'read' | 'readwrite' };

abstract class ShellHandle {
  abstract readonly kind: 'file' | 'directory';
  /**
   * A function of its own: the structured clone refuses it, so a shell handle is never kept in IndexedDB (the last opened file, the project
   * folder) as a copy that would come back next time without its methods and without the folder registered.
   */
  readonly notStored = (): void => {};

  constructor(
    readonly root: string,
    readonly path: string,
    readonly name: string,
  ) {}

  isSameEntry(other: unknown): Promise<boolean> {
    return Promise.resolve(other instanceof ShellHandle && other.kind === this.kind && other.root === this.root && other.path === this.path);
  }

  async queryPermission(p?: Permission): Promise<PermissionState> {
    if (p?.mode !== 'readwrite') return 'granted';
    return (await invoke('folder_may_write', { root: this.root })) === true ? 'granted' : 'prompt';
  }

  /** Writing asks the user once per folder, in the shell's own dialog. */
  async requestPermission(p?: Permission): Promise<PermissionState> {
    if (p?.mode !== 'readwrite') return 'granted';
    return (await invoke('folder_allow_write', { root: this.root })) === true ? 'granted' : 'denied';
  }
}

export class ShellFile extends ShellHandle {
  readonly kind = 'file' as const;

  async getFile(): Promise<File> {
    const answer = (await invoke('folder_read', { root: this.root, path: this.path })) as ArrayBuffer;
    const lastModified = new DataView(answer, 0, 8).getFloat64(0, true);
    return new File([answer.slice(8)], this.name, { lastModified });
  }

  /** The whole file is written when the stream closes, through a copy beside it, as the browser's writable does. */
  createWritable(): Promise<{ write(data: BufferSource | Blob | string): Promise<void>; close(): Promise<void>; abort(): Promise<void> }> {
    const parts: (BufferSource | Blob | string)[] = [];
    const write = async (data: BufferSource | Blob | string) => void parts.push(data);
    const close = async () => {
      const bytes = new Uint8Array(await new Blob(parts as BlobPart[]).arrayBuffer());
      await invoke('folder_write', bytes, { headers: { 'x-root': this.root, 'x-path': encodeURIComponent(this.path) } });
    };
    return Promise.resolve({ write, close, abort: async () => void parts.splice(0) });
  }
}

export class ShellDirectory extends ShellHandle {
  readonly kind = 'directory' as const;

  private async child(name: string, kind: 'file' | 'directory', create: boolean): Promise<string> {
    const path = join(this.path, checked(name));
    const found = await invoke('folder_kind', { root: this.root, path });
    if (found === kind) return path;
    if (found) throw new DOMException(`"${name}" is not a ${kind}`, 'TypeMismatchError');
    if (!create) throw new DOMException(`"${name}" is not there`, 'NotFoundError');
    await invoke('folder_create', { root: this.root, path, directory: kind === 'directory' });
    return path;
  }

  async getFileHandle(name: string, options?: { create?: boolean }): Promise<ShellFile> {
    return new ShellFile(this.root, await this.child(name, 'file', !!options?.create), name);
  }

  async getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<ShellDirectory> {
    return new ShellDirectory(this.root, await this.child(name, 'directory', !!options?.create), name);
  }

  /** Only files are taken away (the program takes back the files it just made); a folder is refused. */
  async removeEntry(name: string): Promise<void> {
    await invoke('folder_remove', { root: this.root, path: join(this.path, checked(name)) });
  }

  async *entries(): AsyncGenerator<[string, ShellFile | ShellDirectory]> {
    const list = (await invoke('folder_list', { root: this.root, path: this.path })) as { name: string; directory: boolean }[];
    for (const e of list) {
      const path = join(this.path, e.name);
      yield [e.name, e.directory ? new ShellDirectory(this.root, path, e.name) : new ShellFile(this.root, path, e.name)];
    }
  }

  async *keys(): AsyncGenerator<string> {
    for await (const [name] of this.entries()) yield name;
  }

  async *values(): AsyncGenerator<ShellFile | ShellDirectory> {
    for await (const [, handle] of this.entries()) yield handle;
  }

  [Symbol.asyncIterator](): AsyncGenerator<[string, ShellFile | ShellDirectory]> {
    return this.entries();
  }

  /** The names leading to a handle inside this folder, or null; the file the user opened stands for its shell file (`stand`). */
  resolve(handle: unknown): Promise<string[] | null> {
    const h = (handle && stands.get(handle as object)) ?? handle;
    if (!(h instanceof ShellHandle) || h.root !== this.root) return Promise.resolve(null);
    if (h.path === this.path) return Promise.resolve([]);
    if (this.path && !h.path.startsWith(`${this.path}/`)) return Promise.resolve(null);
    return Promise.resolve((this.path ? h.path.slice(this.path.length + 1) : h.path).split('/'));
  }
}

const stands = new WeakMap<object, ShellFile>();

/** The folder registered by the shell, as a handle; `opened` (the handle of the file the user picked, in it) is found in it by its name. */
export function shellFolder(root: string, name: string, opened: FileSystemFileHandle, fileName: string): FileSystemDirectoryHandle {
  stands.set(opened, new ShellFile(root, fileName, fileName));
  return new ShellDirectory(root, '', name) as unknown as FileSystemDirectoryHandle;
}

export const isShellHandle = (h: unknown): boolean => h instanceof ShellHandle;
