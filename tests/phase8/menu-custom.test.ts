import { describe, expect, it } from 'vitest';
import {
  applyMenuPrefs,
  loadMenuPrefs,
  MAX_PINNED,
  MENU_PREFS_KEY,
  movePinned,
  moveTab,
  normalizeDocPrefs,
  parseMenuPrefs,
  pinCommand,
  pinnableIds,
  resetAllMenuPrefs,
  resetDocMenuPrefs,
  saveMenuPrefs,
  unpinCommand,
  type MenuPrefs,
} from '../../apps/web/src/menu/custom';
import { MENUS, offered, type DocKind } from '../../apps/web/src/menu/layout';
import { zhTW } from '../../packages/i18n/src/zh-TW';
import { en as enCatalog } from '../../packages/i18n/src/en';

const KINDS: readonly DocKind[] = ['part', 'assembly', 'drawing'];

describe('menu customization (ADR 0270 §6)', () => {
  it('pinnableIds lists unique document commands excluding default quick actions, split children, and menuOnly items', () => {
    for (const kind of KINDS) {
      const base = MENUS[kind];
      const ids = pinnableIds(base);
      expect(ids.length).toBe(new Set(ids).size);
      for (const q of base.quick) expect(ids).not.toContain(q);
      expect(ids).not.toContain('delete-feature');
      expect(ids).not.toContain('drw-dim-radius');
    }
    expect(pinnableIds(MENUS.part)).toContain('fillet');
    expect(pinnableIds(MENUS.drawing)).toContain('drw-dimension');
    expect(pinnableIds(MENUS.drawing)).not.toContain('extrude');
  });

  it('parseMenuPrefs discards malformed data, foreign commands, duplicates, and entries beyond MAX_PINNED', () => {
    expect(parseMenuPrefs(null)).toEqual({});
    expect(parseMenuPrefs([])).toEqual({});
    expect(parseMenuPrefs('corrupt')).toEqual({});

    const parsed = parseMenuPrefs({
      part: {
        tabOrder: ['view', 'unknown-tab', 'view', 'modeling'],
        pinned: ['undo', 'delete-feature', 'drw-dim-radius', 'drw-dimension', 'fillet', 'fillet', 'extrude', 'revolve', 'sweep', 'loft', 'rib', 'chamfer', 'shell', 'draft', 'mirror'],
      },
      assembly: {
        tabOrder: MENUS.assembly.tabs.map((t) => t.id),
        pinned: [],
      },
      foreignKey: { pinned: ['extrude'] },
    });

    // Empty / default-identical assembly prefs are omitted completely.
    expect(parsed.assembly).toBeUndefined();
    expect((parsed as Record<string, unknown>).foreignKey).toBeUndefined();

    // Part tabOrder keeps valid order first and appends remaining default tabs without duplication.
    const defaultPartTabs = MENUS.part.tabs.map((t) => t.id);
    expect(parsed.part?.tabOrder?.slice(0, 2)).toEqual(['view', 'modeling']);
    expect(new Set(parsed.part?.tabOrder)).toEqual(new Set(defaultPartTabs));
    expect(parsed.part?.tabOrder).toHaveLength(defaultPartTabs.length);

    // Part pinned keeps only valid pinnable part commands, deduplicated and capped at MAX_PINNED.
    expect(parsed.part?.pinned).toHaveLength(MAX_PINNED);
    expect(parsed.part?.pinned).toEqual(['fillet', 'extrude', 'revolve', 'sweep', 'loft', 'rib', 'chamfer', 'shell']);
  });

  it('pinCommand, movePinned, unpinCommand, moveTab, and reset preserve invariants and throw on invalid input', () => {
    let prefs: MenuPrefs = {};
    prefs = pinCommand(prefs, 'part', 'fillet');
    prefs = pinCommand(prefs, 'part', 'measure-part');
    expect(prefs.part?.pinned).toEqual(['fillet', 'measure-part']);

    prefs = movePinned(prefs, 'part', 'measure-part', -1);
    expect(prefs.part?.pinned).toEqual(['measure-part', 'fillet']);

    // Moving past bounds is a harmless no-op; moving an unpinned id or bad delta throws explicitly.
    expect(movePinned(prefs, 'part', 'measure-part', -1)).toEqual(prefs);
    expect(() => movePinned(prefs, 'part', 'extrude', 1)).toThrow();
    expect(() => movePinned(prefs, 'part', 'fillet', 2 as -1)).toThrow();

    // Duplicate pin, non-pinnable id, or exceeding MAX_PINNED throws explicitly.
    expect(() => pinCommand(prefs, 'part', 'fillet')).toThrow();
    expect(() => pinCommand(prefs, 'part', 'undo')).toThrow();
    expect(() => pinCommand(prefs, 'part', 'drw-dimension')).toThrow();
    let full: MenuPrefs = {};
    for (const id of pinnableIds(MENUS.part).slice(0, MAX_PINNED)) full = pinCommand(full, 'part', id);
    expect(() => pinCommand(full, 'part', pinnableIds(MENUS.part)[MAX_PINNED]!)).toThrow();

    // Tab reordering & boundary/invalid guards.
    prefs = moveTab(prefs, 'part', 'view', -1);
    const applied = applyMenuPrefs('part', prefs);
    expect(applied.tabs.map((t) => t.id).at(-2)).toBe('view');
    expect(() => moveTab(prefs, 'part', 'nonexistent', 1)).toThrow();
    expect(() => moveTab(prefs, 'part', 'view', 0 as -1)).toThrow();

    // Unpinning and resetting clear empty entries cleanly.
    prefs = unpinCommand(prefs, 'part', 'fillet');
    expect(prefs.part?.pinned).toEqual(['measure-part']);

    prefs = pinCommand(prefs, 'drawing', 'drw-dimension');
    const resetDrawing = resetDocMenuPrefs(prefs, 'drawing');
    expect(resetDrawing.drawing).toBeUndefined();
    expect(resetDrawing.part?.pinned).toEqual(['measure-part']);
    expect(resetAllMenuPrefs()).toEqual({});
  });

  it('fuzz: 100 random preference mutations never add, lose, or duplicate document commands', () => {
    let seed = 20261205;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 0x100000000);
    let prefs: MenuPrefs = {};

    for (let i = 0; i < 100; i++) {
      const kind = KINDS[Math.floor(rnd() * KINDS.length)]!;
      const pool = pinnableIds(MENUS[kind]);
      const tabs = MENUS[kind].tabs;
      const curPinned = normalizeDocPrefs(kind, prefs[kind]).pinned ?? [];
      const op = Math.floor(rnd() * 5);

      if (op === 0 && curPinned.length < MAX_PINNED) {
        const candidate = pool.find((id) => !curPinned.includes(id));
        if (candidate) prefs = pinCommand(prefs, kind, candidate);
      } else if (op === 1 && curPinned.length > 0) {
        const target = curPinned[Math.floor(rnd() * curPinned.length)]!;
        prefs = unpinCommand(prefs, kind, target);
      } else if (op === 2 && curPinned.length > 1) {
        const target = curPinned[Math.floor(rnd() * curPinned.length)]!;
        prefs = movePinned(prefs, kind, target, rnd() < 0.5 ? -1 : 1);
      } else if (op === 3) {
        const tab = tabs[Math.floor(rnd() * tabs.length)]!;
        prefs = moveTab(prefs, kind, tab.id, rnd() < 0.5 ? -1 : 1);
      } else if (op === 4 && i % 25 === 0) {
        prefs = resetDocMenuPrefs(prefs, kind);
      }

      for (const k of KINDS) {
        const effectiveMenu = applyMenuPrefs(k, prefs);
        const baseMenu = MENUS[k];
        expect(new Set(offered(effectiveMenu))).toEqual(new Set(offered(baseMenu)));
        expect(effectiveMenu.tabs.map((t) => t.id).sort()).toEqual(baseMenu.tabs.map((t) => t.id).sort());
        expect(effectiveMenu.quick.length).toBeLessThanOrEqual(baseMenu.quick.length + MAX_PINNED);
      }
    }
  });

  it('persists to storage cleanly and removes key when reset to empty defaults', () => {
    const map = new Map<string, string>();
    const storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = {
      getItem: (k) => map.get(k) ?? null,
      setItem: (k, v) => void map.set(k, v),
      removeItem: (k) => void map.delete(k),
    };

    const prefs = moveTab(pinCommand({}, 'part', 'fillet'), 'part', 'view', -1);
    saveMenuPrefs(prefs, storage);
    expect(map.has(MENU_PREFS_KEY)).toBe(true);
    expect(loadMenuPrefs(storage)).toEqual(prefs);

    saveMenuPrefs(resetAllMenuPrefs(), storage);
    expect(map.has(MENU_PREFS_KEY)).toBe(false);
    expect(loadMenuPrefs(storage)).toEqual({});
  });

  it('has all menu customization keys translated in both zh-TW and en', () => {
    const zh = zhTW as Record<string, string>;
    const en = enCatalog as Record<string, string>;
    const keys = [
      'menu.customize',
      'menu.customizeTitle',
      'menu.customizeDoc.part',
      'menu.customizeDoc.assembly',
      'menu.customizeDoc.drawing',
      'menu.customizeHint',
      'menu.customizePinned',
      'menu.customizePinnedEmpty',
      'menu.customizeTabs',
      'menu.customizeAdd',
      'menu.customizeFilterPlaceholder',
      'menu.customizePin',
      'menu.customizeUnpin',
      'menu.customizePinnedTag',
      'menu.customizeMoveUp',
      'menu.customizeMoveDown',
      'menu.customizeLimit',
      'menu.customizeResetDoc',
      'menu.customizeResetAll',
      'menu.customizeDone',
    ];
    for (const key of keys) {
      expect(zh[key], `zh-TW ${key}`).toBeTruthy();
      expect(en[key], `en ${key}`).toBeTruthy();
    }
  });
});
