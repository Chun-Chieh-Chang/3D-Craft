/**
 * The command search's matching (docs/design/menu-redesign/plan.md), apart from the page so it can be tested: what the open document offers, with the
 * way to each command, and which of those answer what was typed.
 */
import type { DocMenu } from './layout';

/** What the search needs of a command of the registry. */
export interface Command {
  id: string;
  label: string;
  parent?: string;
  menuOnly?: boolean;
}

/** A command the open document offers, and where it is on the bar (檔案 › 匯出, 建模 › 建立, …). */
export interface Found<C extends Command = Command> {
  action: C;
  path: string;
}

/** Every command of the document's menus, its quick buttons and the kinds under a split button, with the way to it. */
export function searchable<C extends Command>(menu: DocMenu, actions: readonly C[], label: (key: string) => string): Found<C>[] {
  const byId = new Map(actions.map((a) => [a.id, a]));
  const found: Found<C>[] = [];
  const add = (id: string, path: string) => {
    const a = byId.get(id);
    if (!a || a.menuOnly) return;
    found.push({ action: a, path });
    for (const kind of actions.filter((x) => x.parent === id)) found.push({ action: kind, path: `${path} › ${a.label}` });
  };
  for (const id of menu.quick) add(id, '');
  for (const group of menu.file) for (const id of group.ids) add(id, `${label('menu.file')} › ${label(group.label)}`);
  for (const tab of menu.tabs) for (const group of tab.groups) for (const id of group.ids) add(id, `${label(tab.label)} › ${label(group.label)}`);
  return found;
}

/**
 * The commands that answer `text`: every word of it in the command's name or its way there, case not minded. Names that begin with it come first, then
 * names that hold it, then the ones found by their way only; otherwise in the bar's order.
 */
export function search<C extends Command>(all: readonly Found<C>[], text: string): Found<C>[] {
  const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const rank = (f: Found<C>) => {
    const name = f.action.label.toLowerCase();
    const where = `${name} ${f.path.toLowerCase()}`;
    if (!words.every((w) => where.includes(w))) return -1;
    if (name.startsWith(words[0]!)) return 0;
    return words.every((w) => name.includes(w)) ? 1 : 2;
  };
  return all
    .map((f, i) => ({ f, i, r: rank(f) }))
    .filter((x) => x.r >= 0)
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.f);
}

