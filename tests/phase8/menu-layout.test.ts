/**
 * The menu layout (apps/web/src/menu/layout.ts): regrouping the CommandManager moves commands, it does not add or drop any. Each kind of document
 * offers exactly the commands the tabs before it offered (the rule below, as `CommandBar.tsx` had it until 2026-12-03); right-click commands and the
 * kinds of a split button stay where they are; every heading and tab name is translated.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { MENUS, offered, type DocKind } from '../../apps/web/src/menu/layout';
import { search, searchable } from '../../apps/web/src/menu/search';
import { zhTW } from '../../packages/i18n/src/zh-TW';
import { en as enCatalog } from '../../packages/i18n/src/en';

interface Entry {
  id: string;
  group: string;
  parent: string | null;
  menuOnly: boolean;
}

/** Every command of the registry, read from its source as the icon test does (the registry itself needs the store and the page). */
function registry(): Entry[] {
  const source = readFileSync(new URL('../../apps/web/src/actions.ts', import.meta.url), 'utf8');
  const body = source.split('export const ACTIONS: UiAction[] = [')[1]!.split('\n];')[0]!;
  const entries: Entry[] = [];
  for (const m of body.matchAll(/\{\s*id:\s*'([^']+)'([\s\S]*?)(?=\n\s*\{\s*id:|\n\s*\.\.\.|$)/g)) {
    const rest = m[2]!;
    const group = /group:\s*'([^']+)'/.exec(rest)?.[1];
    if (!group) throw new Error(`no group read for ${m[1]}`);
    entries.push({ id: m[1]!, group, parent: /parent:\s*'([^']+)'/.exec(rest)?.[1] ?? null, menuOnly: /menuOnly:\s*true/.test(rest) });
  }
  const tools = /const SKETCH_TOOLS: ToolId\[\] = \[(.*?)\]/.exec(source)![1]!;
  for (const m of tools.matchAll(/'([^']+)'/g)) entries.push({ id: `tool-${m[1]}`, group: 'sketch-tool', parent: null, menuOnly: false });
  return entries;
}

/** The commands a document offered before the regrouping: its tabs' groups, and undo/redo beside them (the rule of the earlier `CommandBar.tsx`). */
function before(kind: DocKind, all: Entry[]): Set<string> {
  const groups: Record<DocKind, string[]> = {
    part: ['feature', 'edit', 'sheet', 'sketch', 'sketch-tool', 'tools', 'file', 'view'],
    assembly: ['assembly', 'edit', 'file', 'view'],
    drawing: ['drawing', 'annotation', 'file'],
  };
  const ids = all.filter((a) => !a.parent && !a.menuOnly && groups[kind].includes(a.group)).map((a) => a.id);
  // an assembly's 工具 tab had only these two; undo and redo were on every document's bar
  if (kind === 'assembly') ids.push('options', 'shortcuts');
  ids.push('undo', 'redo');
  return new Set(ids);
}

const KINDS: DocKind[] = ['part', 'assembly', 'drawing'];

describe('the menu layout', () => {
  const all = registry();
  const byId = new Map(all.map((a) => [a.id, a]));

  it('reads the whole registry (a parse that missed entries would make every other check here pass on less)', () => {
    expect(all.length).toBeGreaterThanOrEqual(222);
    expect(new Set(all.map((a) => a.id)).size).toBe(all.length);
    // the entries that make the special cases are there
    expect(byId.get('drw-dim-radius')?.parent).toBe('drw-dimension');
    expect(byId.get('delete-feature')?.menuOnly).toBe(true);
    expect(byId.get('tool-split')?.group).toBe('sketch-tool');
  });

  for (const kind of KINDS) {
    it(`${kind}: offers exactly the commands it offered before, each once`, () => {
      const now = offered(MENUS[kind]);
      expect(now.length).toBe(new Set(now).size);
      const was = before(kind, all);
      expect(new Set(now)).toEqual(was);
    });
  }

  it('every command listed is in the registry, none is a right-click command or the kind of a split button', () => {
    for (const kind of KINDS) {
      for (const id of offered(MENUS[kind])) {
        const a = byId.get(id);
        expect(a, `${kind}: ${id}`).toBeDefined();
        expect(a!.menuOnly, id).toBe(false);
        expect(a!.parent, id).toBeNull();
      }
    }
  });

  it('every command of the registry has a place: in a menu, or under its button, or in a right-click menu', () => {
    const placed = new Set(KINDS.flatMap((k) => offered(MENUS[k])));
    const lost = all.filter((a) => !placed.has(a.id) && !a.menuOnly && !(a.parent && placed.has(a.parent)));
    expect(lost.map((a) => a.id)).toEqual([]);
  });

  it('each document opens on one of its own tabs, and tab ids are unique within a document', () => {
    for (const kind of KINDS) {
      const ids = MENUS[kind].tabs.map((x) => x.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toContain(MENUS[kind].home);
      for (const tab of MENUS[kind].tabs) expect(tab.groups.length, `${kind}/${tab.id}`).toBeGreaterThan(0);
    }
  });

  it('every tab name and heading is translated in both languages', () => {
    const zh = zhTW as Record<string, string>;
    const en = enCatalog as Record<string, string>;
    const keys = KINDS.flatMap((k) => [...MENUS[k].tabs.map((x) => x.label), ...MENUS[k].tabs.flatMap((x) => x.groups.map((y) => y.label)), ...MENUS[k].file.map((x) => x.label)]);
    for (const key of new Set(keys)) {
      expect(zh[key], `zh-TW ${key}`).toBeTruthy();
      expect(en[key], `en ${key}`).toBeTruthy();
    }
  });
});

describe('the command search', () => {
  const menu = {
    home: 'a',
    quick: ['undo'],
    file: [{ id: 'export', label: 'menu.group.export', ids: ['export-step'] }],
    tabs: [
      { id: 'a', label: 'menu.tab.modeling', groups: [{ id: 'create', label: 'menu.group.create', ids: ['extrude', 'extrude-cut', 'dim'] }] },
      { id: 'b', label: 'tab.view', groups: [{ id: 'orientation', label: 'menu.group.orientation', ids: ['view-front', 'gone', 'right-click'] }] },
    ],
  };
  const actions = [
    { id: 'undo', label: '復原' },
    { id: 'export-step', label: '匯出 STEP' },
    { id: 'extrude', label: '伸長填料' },
    { id: 'extrude-cut', label: '伸長除料' },
    { id: 'dim', label: '智慧型尺寸' },
    { id: 'dim-radius', label: '半徑', parent: 'dim' },
    { id: 'view-front', label: '前視' },
    { id: 'right-click', label: '刪除', menuOnly: true },
  ];
  const names: Record<string, string> = { 'menu.file': '檔案', 'menu.group.export': '匯出', 'menu.tab.modeling': '建模', 'menu.group.create': '建立', 'tab.view': '檢視', 'menu.group.orientation': '方向' };
  const all = searchable(menu, actions, (k) => names[k] ?? k);

  it('lists what the document offers with the way to it; the kinds of a split button under it; no right-click command, nothing not in the registry', () => {
    expect(all.map((f) => [f.action.id, f.path])).toEqual([
      ['undo', ''],
      ['export-step', '檔案 › 匯出'],
      ['extrude', '建模 › 建立'],
      ['extrude-cut', '建模 › 建立'],
      ['dim', '建模 › 建立'],
      ['dim-radius', '建模 › 建立 › 智慧型尺寸'],
      ['view-front', '檢視 › 方向'],
    ]);
  });

  it('finds by name, every word, case not minded; names that begin with it first', () => {
    expect(search(all, '伸長').map((f) => f.action.id)).toEqual(['extrude', 'extrude-cut']);
    expect(search(all, '除料').map((f) => f.action.id)).toEqual(['extrude-cut']);
    expect(search(all, 'step').map((f) => f.action.id)).toEqual(['export-step']);
    expect(search(all, '伸長 除料').map((f) => f.action.id)).toEqual(['extrude-cut']);
    expect(search(all, '  ')).toEqual([]);
    expect(search(all, '不存在的指令')).toEqual([]);
  });

  it('finds by where it is, after the commands found by name', () => {
    // 「匯出」 is the name of one command's group and part of its name: the name wins the order
    expect(search(all, '方向').map((f) => f.action.id)).toEqual(['view-front']);
    expect(search(all, '建模').map((f) => f.action.id)).toEqual(['extrude', 'extrude-cut', 'dim', 'dim-radius']);
    expect(search(all, '尺寸').map((f) => f.action.id)).toEqual(['dim', 'dim-radius']);
  });

  it('on the real layout: every command a document offers can be found by its own name', () => {
    for (const kind of KINDS) {
      const real = searchable(MENUS[kind], registry().map((a) => ({ id: a.id, label: a.id, parent: a.parent ?? undefined, menuOnly: a.menuOnly })), (k) => k);
      for (const id of offered(MENUS[kind])) expect(search(real, id).some((f) => f.action.id === id), `${kind}: ${id}`).toBe(true);
    }
  });
});
