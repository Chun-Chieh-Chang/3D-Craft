/**
 * Browser-persisted menu customization (ADR 0270 §6): pinned quick-bar commands, per-document tab ordering,
 * and reset to defaults. Stored in `localStorage` only (never in model files) and always preserves the exact
 * command set defined by `MENUS[kind]`.
 */
import { MENUS, type DocKind, type DocMenu } from './layout';

export const MENU_PREFS_KEY = '3db.menuPrefs';
export const MAX_PINNED = 8;

export interface DocMenuPrefs {
  tabOrder?: string[];
  pinned?: string[];
}

export type MenuPrefs = Partial<Record<DocKind, DocMenuPrefs>>;

const DOC_KINDS: readonly DocKind[] = ['part', 'assembly', 'drawing'];
const isPlainObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Unique command IDs from a document's File menu and tabs that may be pinned to the quick bar (excludes default quick buttons). */
export function pinnableIds(menu: DocMenu): string[] {
  const baseline = new Set(menu.quick);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const id of [...menu.file.flatMap((g) => g.ids), ...menu.tabs.flatMap((t) => t.groups.flatMap((g) => g.ids))]) {
    if (baseline.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** Validates and normalizes a single document's preferences against `MENUS[kind]`, stripping invalid/duplicate/default entries. */
export function normalizeDocPrefs(kind: DocKind, raw: unknown): DocMenuPrefs {
  if (!isPlainObject(raw)) return {};
  const base = MENUS[kind];
  const defaultTabs = base.tabs.map((t) => t.id);
  const validTabs = new Set(defaultTabs);
  const out: DocMenuPrefs = {};

  if (Array.isArray(raw.tabOrder)) {
    const order: string[] = [];
    const seen = new Set<string>();
    for (const entry of raw.tabOrder) {
      if (typeof entry === 'string' && validTabs.has(entry) && !seen.has(entry)) {
        seen.add(entry);
        order.push(entry);
      }
    }
    for (const id of defaultTabs) {
      if (!seen.has(id)) order.push(id);
    }
    if (order.some((id, i) => id !== defaultTabs[i])) out.tabOrder = order;
  }

  if (Array.isArray(raw.pinned)) {
    const allowed = new Set(pinnableIds(base));
    const pinned: string[] = [];
    const seen = new Set<string>();
    for (const entry of raw.pinned) {
      if (typeof entry === 'string' && allowed.has(entry) && !seen.has(entry)) {
        seen.add(entry);
        pinned.push(entry);
        if (pinned.length >= MAX_PINNED) break;
      }
    }
    if (pinned.length > 0) out.pinned = pinned;
  }

  return out;
}

/** Parses stored menu preferences, discarding malformed or foreign entries and omitting empty document records. */
export function parseMenuPrefs(raw: unknown): MenuPrefs {
  if (!isPlainObject(raw)) return {};
  const out: MenuPrefs = {};
  for (const kind of DOC_KINDS) {
    const norm = normalizeDocPrefs(kind, raw[kind]);
    if (norm.tabOrder || norm.pinned) out[kind] = norm;
  }
  return out;
}

/** Resolves the effective `DocMenu` for `kind` with user tab ordering and pinned quick-bar actions applied. */
export function applyMenuPrefs(kind: DocKind, prefs: MenuPrefs): DocMenu {
  const base = MENUS[kind];
  const doc = normalizeDocPrefs(kind, prefs[kind]);
  const byTabId = new Map(base.tabs.map((t) => [t.id, t]));
  const tabs = doc.tabOrder ? doc.tabOrder.map((id) => byTabId.get(id)!) : base.tabs;
  const quick = doc.pinned ? [...base.quick, ...doc.pinned] : base.quick;
  return { ...base, tabs, quick };
}

function withDoc(prefs: MenuPrefs, kind: DocKind, doc: DocMenuPrefs): MenuPrefs {
  const next: MenuPrefs = { ...prefs, [kind]: doc };
  return parseMenuPrefs(next);
}

/** Moves a tab up (`-1`) or down (`1`) within `kind`. */
export function moveTab(prefs: MenuPrefs, kind: DocKind, tabId: string, delta: -1 | 1): MenuPrefs {
  if (delta !== -1 && delta !== 1) throw new Error(`Invalid tab move delta: ${String(delta)}`);
  const base = MENUS[kind];
  const defaultOrder = base.tabs.map((t) => t.id);
  if (!defaultOrder.includes(tabId)) throw new Error(`Unknown tab ${tabId} for ${kind}`);
  const doc = normalizeDocPrefs(kind, prefs[kind]);
  const order = [...(doc.tabOrder ?? defaultOrder)];
  const idx = order.indexOf(tabId);
  const target = idx + delta;
  if (target < 0 || target >= order.length) return prefs;
  [order[idx], order[target]] = [order[target]!, order[idx]!];
  return withDoc(prefs, kind, { ...doc, tabOrder: order });
}

/** Pins a command to the quick bar for `kind`. Throws if unknown, duplicate, or at `MAX_PINNED`. */
export function pinCommand(prefs: MenuPrefs, kind: DocKind, commandId: string): MenuPrefs {
  const allowed = pinnableIds(MENUS[kind]);
  if (!allowed.includes(commandId)) throw new Error(`Command ${commandId} cannot be pinned in ${kind}`);
  const doc = normalizeDocPrefs(kind, prefs[kind]);
  const pinned = [...(doc.pinned ?? [])];
  if (pinned.includes(commandId)) throw new Error(`Command ${commandId} is already pinned in ${kind}`);
  if (pinned.length >= MAX_PINNED) throw new Error(`Cannot pin more than ${MAX_PINNED} commands`);
  pinned.push(commandId);
  return withDoc(prefs, kind, { ...doc, pinned });
}

/** Unpins a command from the quick bar for `kind`. */
export function unpinCommand(prefs: MenuPrefs, kind: DocKind, commandId: string): MenuPrefs {
  const doc = normalizeDocPrefs(kind, prefs[kind]);
  const pinned = (doc.pinned ?? []).filter((id) => id !== commandId);
  return withDoc(prefs, kind, { ...doc, pinned });
}

/** Reorders a pinned command up/left (`-1`) or down/right (`1`) within `kind`. */
export function movePinned(prefs: MenuPrefs, kind: DocKind, commandId: string, delta: -1 | 1): MenuPrefs {
  if (delta !== -1 && delta !== 1) throw new Error(`Invalid pin move delta: ${String(delta)}`);
  const doc = normalizeDocPrefs(kind, prefs[kind]);
  const pinned = [...(doc.pinned ?? [])];
  const idx = pinned.indexOf(commandId);
  if (idx < 0) throw new Error(`Command ${commandId} is not pinned in ${kind}`);
  const target = idx + delta;
  if (target < 0 || target >= pinned.length) return prefs;
  [pinned[idx], pinned[target]] = [pinned[target]!, pinned[idx]!];
  return withDoc(prefs, kind, { ...doc, pinned });
}

export function resetDocMenuPrefs(prefs: MenuPrefs, kind: DocKind): MenuPrefs {
  const next = { ...prefs };
  delete next[kind];
  return parseMenuPrefs(next);
}

export function resetAllMenuPrefs(): MenuPrefs {
  return {};
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export function loadMenuPrefs(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): MenuPrefs {
  try {
    const raw = storage?.getItem(MENU_PREFS_KEY);
    return parseMenuPrefs(raw ? JSON.parse(raw) : {});
  } catch {
    return {};
  }
}

export function saveMenuPrefs(prefs: MenuPrefs, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = safeStorage()): void {
  try {
    const clean = parseMenuPrefs(prefs);
    if (Object.keys(clean).length === 0) storage?.removeItem(MENU_PREFS_KEY);
    else storage?.setItem(MENU_PREFS_KEY, JSON.stringify(clean));
  } catch {
    // no storage (a private window): the choice lasts until the page is closed
  }
}

let current: MenuPrefs | null = null;
const listeners = new Set<() => void>();

export function menuPrefs(): MenuPrefs {
  return (current ??= loadMenuPrefs());
}

export function setMenuPrefs(next: MenuPrefs): void {
  const clean = parseMenuPrefs(next);
  current = clean;
  saveMenuPrefs(clean);
  for (const fn of listeners) fn();
}

export function updateMenuPrefs(fn: (cur: MenuPrefs) => MenuPrefs): void {
  setMenuPrefs(fn(menuPrefs()));
}

export function subscribeMenuPrefs(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function resetMenuPrefsCache(): void {
  current = null;
}
