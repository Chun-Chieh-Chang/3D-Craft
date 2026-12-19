/**
 * ADR 0274 §4: the part edited in place in an assembly. The assembly stays the open document and is **locked** while
 * the part is edited: its selection, its placement and its mates are all off, and the file commands that would replace
 * the document are off too (nothing of the assembly is lost by the edit, but the part in it is not to be thrown away
 * by opening another file). The part's own modeling commands are on, and undo undoes the part's changes and nothing
 * else (§4.2).
 *
 * The store's own flow — opening the part in place, the tree and the panels, finishing the edit and the unsaved-changes
 * question — needs a browser and a real project folder: it is checked by the e2e (tests/e2e/phase2-assembly.js,
 * `asm.editPart()`), not here.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { createEmptyAssembly } from '@3db/model';
import type { UiState } from '../../apps/web/src/state/store';
import type { AssemblyHost } from '../../apps/web/src/state/assembly';

// Browser APIs the store and its imports expect in Node (the same shims as asm-view-normal-filter.test.ts).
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

describe('the part edited in place in an assembly (ADR 0274 §4)', () => {
  let AssemblyStore: typeof import('../../apps/web/src/state/assembly').AssemblyStore;
  let action: typeof import('../../apps/web/src/actions').action;
  let store: typeof import('../../apps/web/src/state/store').store;

  beforeAll(async () => {
    ({ AssemblyStore } = await import('../../apps/web/src/state/assembly'));
    ({ action } = await import('../../apps/web/src/actions'));
    ({ store } = await import('../../apps/web/src/state/store'));
  });

  /** The state as it is while a part is edited in place: the assembly is open, the part has a body. */
  const editing = (patch: Partial<UiState> = {}): UiState => {
    const base = store.getState();
    return {
      ...base,
      active: 'assembly',
      measure: null,
      editing: null,
      editingPart: { componentId: 'c1', path: '零件.3dbx', featureId: null },
      result: { mesh: { positions: new Float32Array(0), normals: new Float32Array(0), indices: new Uint32Array(0) } },
      ...patch,
    } as unknown as UiState;
  };

  it('the assembly is locked: nothing of it is inserted, mated, moved, exploded or deleted', () => {
    const s = editing();
    for (const id of ['insert-component', 'mate', 'move-component', 'rotate-component', 'form-sub-assembly', 'explode', 'fix-component', 'float-component', 'pattern-linear', 'pattern-circular', 'mirror-component', 'open-component', 'delete-component', 'hide-component', 'suppress-component', 'relink-component', 'measure-assembly', 'interference', 'clearance', 'check-assembly', 'bom', 'physical-assembly']) {
      expect(action(id).enabled(s), id).toBe(false);
    }
  });

  it('the commands that would replace the document are off: the part being edited is not thrown away by them', () => {
    const s = editing();
    for (const id of ['open', 'new-part', 'new-part-template', 'new-assembly', 'new-demo', 'save-as', 'pack-and-go', 'browser-projects', 'import-step-assembly', 'generate-assembly', 'export-iges']) {
      expect(action(id).enabled(s), id).toBe(false);
    }
  });

  it('the part\'s own modeling commands are on, and saving it is', () => {
    const s = editing();
    for (const id of ['gear', 'rack', 'knurl', 'fillet', 'chamfer', 'helix', 'cosmetic-thread', 'ruled-surface']) {
      expect(action(id).enabled(s), id).toBe(true);
    }
    expect(action('save').enabled(s)).toBe(true);
    expect(action('finish-part-edit').enabled(s)).toBe(true);
  });

  it('undo undoes the part\'s changes and nothing else; the assembly\'s own history is what undo works on when no part is edited (§4.2)', () => {
    const s = editing({ canUndo: true, canRedo: false });
    expect(action('undo').enabled(s)).toBe(true);
    expect(action('redo').enabled(s)).toBe(false);
    // no part is edited: undo works on the assembly's own history
    const asm = { ...s, editingPart: null, asm: { canUndo: true, canRedo: true } } as unknown as UiState;
    expect(action('undo').enabled(asm)).toBe(true);
    expect(action('redo').enabled(asm)).toBe(true);
  });

  it('the assembly store refuses every change while it is locked, and says why', () => {
    const notices: string[] = [];
    const host = {
      api: {},
      changed: () => {},
      notify: (text: string) => notices.push(text),
      projectFolder: async () => null,
      locked: () => true,
    } as unknown as AssemblyHost;
    const a = new AssemblyStore(host, { doc: createEmptyAssembly(), handle: null, fileName: null, folder: '', untitled: '組合件', project: null });
    const before = a.getState().doc;
    // the document itself: nothing may be changed
    expect(a.execute({ type: 'setFixed', componentIds: ['c1'], value: true })).toBe(false);
    expect(a.getState().doc).toBe(before);
    // the sessions: none of them opens
    a.startMate();
    a.startInsert();
    a.startMove('move');
    a.startExplode();
    a.startFormSub();
    a.startPattern('linear');
    a.editMate('m1');
    a.requestDelete(['c1']);
    expect(a.getState().mate).toBeNull();
    expect(a.getState().insert).toBeNull();
    expect(a.getState().move).toBeNull();
    expect(a.getState().explode).toBeNull();
    expect(a.getState().formSub).toBeNull();
    expect(a.getState().pattern).toBeNull();
    expect(a.getState().confirmDelete).toBeNull();
    expect(notices.some((n) => /零件編輯中/.test(n))).toBe(true);
  });

  it('the assembly store changes what it is allowed to change when it is not locked', () => {
    const host = {
      api: {},
      changed: () => {},
      notify: () => {},
      projectFolder: async () => null,
      locked: () => false,
    } as unknown as AssemblyHost;
    const a = new AssemblyStore(host, { doc: createEmptyAssembly(), handle: null, fileName: null, folder: '', untitled: '組合件', project: null });
    // a mate session opens: the assembly is not locked, so nothing is refused
    a.startMate();
    expect(a.getState().mate).not.toBeNull();
  });
});
