import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { getLocale, t, type PlainKey } from '@3db/i18n';
import { ACTIONS, type UiAction } from '../actions';
import { actionTooltip, currentTopicId } from '../help/context';
import { closeHelp, openHelp, setPicking, useHelp } from '../help/state';
import { applyMenuPrefs, menuPrefs, subscribeMenuPrefs } from '../menu/custom';
import { MENUS, type DocKind, type MenuGroup, type MenuTab } from '../menu/layout';
import { effective, matchesShortcut, overrides } from '../shortcuts';
import { store, useDocumentTitle, useSketcherView, useStore } from '../state/store';
import { ActionIcon } from './ActionIcon';
import { CommandSearch } from './CommandSearch';
import { MenuCustomizeDialog } from './MenuCustomizeDialog';
import { ShutdownButton } from './ShutdownButton';

/** The 檔案 menu of the top bar has this id among the menus; it is never folded into 更多. */
const FILE = 'file';
/** The menu of the tabs that do not fit. */
const MORE = 'more';
export const SEARCH_KEY = 'Ctrl+K';
const RIBBON_COLLAPSED_KEY = '3db.ribbonCollapsed';

/** Primary command count shown directly on the persistent Ribbon per group; remaining commands open from the group trigger. */
const RIBBON_PRIMARY: Record<string, number> = {
  sketch: 1,
  create: 3,
  cut: 2,
  modify: 3,
  pattern: 2,
  reference: 2,
  bodies: 1,
  mechanical: 2,
  plastic: 1,
  draw: 4,
  sketchModify: 3,
  transform: 2,
  relations: 2,
  sketchReference: 2,
  finish: 1,
};

const byId = new Map(ACTIONS.map((a) => [a.id, a]));
const label = (key: string) => t(key as PlainKey);

function readRibbonCollapsed(): boolean {
  try {
    return localStorage.getItem(RIBBON_COLLAPSED_KEY) === '1';
  } catch {
    return false;
  }
}

function saveRibbonCollapsed(collapsed: boolean): void {
  try {
    if (collapsed) localStorage.setItem(RIBBON_COLLAPSED_KEY, '1');
    else localStorage.removeItem(RIBBON_COLLAPSED_KEY);
  } catch {
    // ignore storage quota / private mode
  }
}

/** The search opens on Ctrl+K unless the user gave that key to a command: the command keeps it. */
export function searchKeyFree(): boolean {
  const mine = overrides();
  return !ACTIONS.some((a) => effective(a.id, a.shortcut, mine) === SEARCH_KEY);
}

/**
 * CommandManager (ADR 0270 / ADR 0303): two-tier SolidCraft-style collapsible Ribbon.
 * Row 1 (top bar): brand, compact 檔案 menu (folding unavailable items), document tabs, command search, quick actions, help, document title, and ribbon collapse toggle.
 * Row 2 (persistent compact Ribbon, when expanded): active tab's groups horizontally, each showing primary commands directly + a compact per-group popover for the rest.
 */
export function CommandBar() {
  const state = useStore((s) => s);
  // a part edited in place in an assembly is worked on as a part (ADR 0274 §4): the assembly's own commands are locked
  const kind: DocKind = state.active === 'drawing' ? 'drawing' : state.active === 'assembly' && !state.editingPart ? 'assembly' : 'part';
  const [prefs, setPrefs] = useState(() => menuPrefs());
  useEffect(() => subscribeMenuPrefs(() => setPrefs(menuPrefs())), []);
  const menu = useMemo(() => applyMenuPrefs(kind, prefs), [kind, prefs]);
  const defaultQuickCount = MENUS[kind].quick.length;
  const [tab, setTab] = useState(menu.home);
  /** Open top-bar dropdown: FILE, MORE, or a tab id when the ribbon is collapsed. */
  const [open, setOpen] = useState<string | null>(null);
  /** Open single-group popover inside the Ribbon (group id). */
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  /** Anchor coordinates for the open group popover so scrolling the Ribbon never clips it. */
  const [groupPos, setGroupPos] = useState<CSSProperties | null>(null);
  /** The button whose drop-down of kinds is open, if any. */
  const [dropped, setDropped] = useState<string | null>(null);
  const [splitPos, setSplitPos] = useState<CSSProperties | null>(null);
  /** Whether the persistent Ribbon strip is collapsed. */
  const [ribbonCollapsed, setRibbonCollapsed] = useState<boolean>(readRibbonCollapsed);
  /** Whether unavailable commands are expanded in the File menu or active group popover. */
  const [showDisabled, setShowDisabled] = useState(false);
  const [searching, setSearching] = useState(false);
  const [customizing, setCustomizing] = useState(false);
  /** How many tabs fit beside the rest of the bar; the others are under 更多. */
  const [fit, setFit] = useState(menu.tabs.length);
  const bar = useRef<HTMLElement>(null);
  const topRow = useRef<HTMLDivElement>(null);
  const nav = useRef<HTMLElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  /** The tab shown before a sketch was opened, to go back to when it is closed. */
  const beforeSketch = useRef<string | null>(null);
  const title = useDocumentTitle();
  const help = useHelp();
  useSketcherView(); // re-render when the active sketch tool changes
  const sketching = state.editing?.kind === 'sketch';

  // a sketch shows the 草圖 tab while it is open, and the tab it was on when it is closed
  useEffect(() => {
    if (sketching) {
      setTab((now) => {
        beforeSketch.current = now === 'sketch' ? beforeSketch.current : now;
        return 'sketch';
      });
    } else if (beforeSketch.current) {
      const back = beforeSketch.current;
      beforeSketch.current = null;
      setTab((now) => (now === 'sketch' ? back : now));
    }
  }, [sketching]);
  // Every document opened or created shows its main tab (組合件, 建模 or 視圖配置), as in SolidWorks.
  useEffect(() => {
    setTab(MENUS[kind].home);
    setOpen(null);
    setOpenGroup(null);
    setDropped(null);
    setShowDisabled(false);
    beforeSketch.current = null;
  }, [kind, state.documentSerial]);
  useEffect(() => {
    if (!open && !openGroup) setShowDisabled(false);
  }, [open, openGroup]);

  const tabs = menu.tabs;
  const current = tabs.find((x) => x.id === tab) ?? tabs[0]!;
  const shown = tabs.slice(0, fit);
  const folded = tabs.slice(fit);

  // As many tabs as fit, the rest under 更多 (never cut off at the edge): measured on a hidden row against the room the top row leaves.
  useLayoutEffect(() => {
    const header = topRow.current;
    const row = nav.current;
    const names = measure.current;
    if (!header || !row || !names) return;
    const place = () => {
      const widths = [...names.querySelectorAll<HTMLElement>('[data-measure-tab]')].map((x) => x.getBoundingClientRect().width);
      const more = names.querySelector<HTMLElement>('[data-measure-more]')?.getBoundingClientRect().width ?? 0;
      const file = row.querySelector<HTMLElement>(`[data-menu="${FILE}"]`)?.getBoundingClientRect().width ?? 0;
      const style = getComputedStyle(header);
      const others = [...header.children].filter((c) => c !== row && c !== names && getComputedStyle(c).position !== 'absolute' && getComputedStyle(c).position !== 'fixed');
      const used = others.reduce((sum, c) => sum + (c.classList.contains('doc-title') ? Math.min(c.scrollWidth, 80) : c.getBoundingClientRect().width), 0);
      const gaps = parseFloat(style.columnGap || '0') * others.length;
      const wraps = row.getBoundingClientRect().top - header.getBoundingClientRect().top > 4;
      const room = (wraps ? header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) : header.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) - used - gaps) - file;
      let n = widths.length;
      const total = (k: number) => widths.slice(0, k).reduce((a, b) => a + b, 0) + (k < widths.length ? more : 0);
      while (n > 0 && total(n) > room + 0.5) n--;
      setFit(n);
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(header);
    for (const part of header.children) watch.observe(part);
    for (const name of names.children) watch.observe(name);
    return () => watch.disconnect();
  }, [tabs, menu.quick, getLocale()]);

  // Keep open dropdown panels inside the viewport horizontally.
  useLayoutEffect(() => {
    const shownPanel = bar.current?.querySelector<HTMLElement>('.command-bar-top .menu-panel:not(.folded)');
    if (!shownPanel) return;
    shownPanel.style.left = '';
    const right = shownPanel.getBoundingClientRect().right;
    const over = right - (document.documentElement.clientWidth - 8);
    if (over > 0) shownPanel.style.left = `${-Math.min(over, shownPanel.getBoundingClientRect().left - 8)}px`;
  }, [open, tab, dropped, fit, showDisabled]);

  // Anchor fixed-position popovers (ribbon group popover & ribbon split-menu) to their trigger and clamp inside viewport.
  useLayoutEffect(() => {
    if (!openGroup) {
      setGroupPos(null);
      return;
    }
    const trigger = bar.current?.querySelector<HTMLElement>(`[data-group-trigger="${openGroup}"]`);
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const maxW = Math.min(260, document.documentElement.clientWidth - 16);
    const left = Math.max(8, Math.min(rect.left, document.documentElement.clientWidth - maxW - 8));
    setGroupPos({ top: rect.bottom + 4, left, maxHeight: Math.max(180, document.documentElement.clientHeight - rect.bottom - 16) });
  }, [openGroup, tab, showDisabled]);

  useLayoutEffect(() => {
    if (!dropped || ribbonCollapsed) {
      setSplitPos(null);
      return;
    }
    const toggle = bar.current?.querySelector<HTMLElement>(`.ribbon-bar [data-split-toggle="${dropped}"]`);
    if (!toggle) {
      setSplitPos(null);
      return;
    }
    const rect = toggle.getBoundingClientRect();
    const maxW = Math.min(340, document.documentElement.clientWidth - 16);
    const left = Math.max(8, Math.min(rect.left - 80, document.documentElement.clientWidth - maxW - 8));
    setSplitPos({ top: rect.bottom + 4, left, maxHeight: Math.max(180, document.documentElement.clientHeight - rect.bottom - 16) });
  }, [dropped, tab, ribbonCollapsed]);

  const close = useCallback((focus?: string) => {
    setOpen(null);
    setOpenGroup(null);
    setDropped(null);
    setShowDisabled(false);
    if (focus) setTimeout(() => (bar.current?.querySelector<HTMLElement>(`[data-menu="${focus}"] > .tab`) ?? bar.current?.querySelector<HTMLElement>(`[data-menu="${MORE}"] > .tab`))?.focus());
  }, []);

  // Folds up on Esc (top layer only: split menu -> group popover -> dropdown -> command-bar focus), and on a press outside the open popover/menu.
  const hasOverlay = open !== null || openGroup !== null || dropped !== null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || searching || customizing) return;
      if (dropped) {
        e.stopImmediatePropagation();
        e.preventDefault();
        const split = dropped;
        setDropped(null);
        setTimeout(() => bar.current?.querySelector<HTMLElement>(`[data-split-toggle="${split}"]`)?.focus());
        return;
      }
      if (openGroup) {
        e.stopImmediatePropagation();
        e.preventDefault();
        const grp = openGroup;
        setOpenGroup(null);
        setTimeout(() => bar.current?.querySelector<HTMLElement>(`[data-group-trigger="${grp}"]`)?.focus());
        return;
      }
      if (open) {
        e.stopImmediatePropagation();
        e.preventDefault();
        close(open);
        return;
      }
      // If focus is inside the CommandBar (e.g. a tab or Ribbon button), first Esc exits CommandBar focus without cancelling active CAD tools (e.g. Measure).
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLElement && bar.current?.contains(activeEl) && e.target !== window) {
        e.stopImmediatePropagation();
        e.preventDefault();
        if (activeEl.closest('.ribbon-bar')) {
          (bar.current.querySelector<HTMLElement>(`[data-menu="${current.id}"] > .tab`) ?? bar.current.querySelector<HTMLElement>(`[data-menu="${MORE}"] > .tab`))?.focus();
        } else {
          activeEl.blur();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, openGroup, dropped, close, current.id, searching, customizing]);

  useEffect(() => {
    if (!hasOverlay) return;
    const onPress = (e: PointerEvent) => {
      if (!(e.target instanceof Node)) return;
      const inMenu = bar.current?.querySelector('.menu.open')?.contains(e.target);
      const inPopover = bar.current?.querySelector('.ribbon-group-popover.open')?.contains(e.target);
      const inGroupTrigger = openGroup ? bar.current?.querySelector(`[data-group-trigger="${openGroup}"]`)?.contains(e.target) : false;
      const inSplit = dropped ? bar.current?.querySelector(`[data-split="${dropped}"]`)?.contains(e.target) : false;
      if (!inMenu && !inPopover && !inGroupTrigger && !inSplit) close();
    };
    window.addEventListener('pointerdown', onPress, true);
    return () => window.removeEventListener('pointerdown', onPress, true);
  }, [hasOverlay, openGroup, dropped, close]);

  // Ctrl+K opens the search, unless the user gave that key to a command.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!matchesShortcut(e, SEARCH_KEY) || e.shiftKey || e.altKey) return;
      if (store.getState().dialog || !searchKeyFree()) return;
      e.preventDefault();
      close();
      setSearching(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close]);

  const run = (a: UiAction) => {
    close();
    a.run();
  };

  const toggleRibbon = () => {
    close();
    setRibbonCollapsed((prev) => {
      const next = !prev;
      saveRibbonCollapsed(next);
      return next;
    });
  };

  /** The commands of a group that are on this bar (a split button's kinds are under it). */
  const commands = (group: MenuGroup) => group.ids.map((id) => byId.get(id)).filter((a): a is UiAction => !!a && !a.menuOnly && !a.parent);

  const button = (x: UiAction, ribbonTile = false) => (
    <button
      key={x.id}
      role="menuitem"
      className={[
        'tool',
        'with-icon',
        ribbonTile ? 'ribbon-tile' : '',
        x.active?.() ? 'active' : '',
        x.id === 'exit-sketch' ? 'accent-tool' : '',
      ].filter(Boolean).join(' ')}
      data-help={x.id}
      disabled={!x.enabled(state)}
      onClick={() => run(x)}
      title={actionTooltip(x)}
    >
      <ActionIcon id={x.id} />
      <span className="tool-label">{x.label}</span>
    </button>
  );

  const command = (a: UiAction, ribbonTile = false) => {
    const children = ACTIONS.filter((x) => x.parent === a.id);
    if (children.length === 0) return button(a, ribbonTile);
    const on = children.find((x) => x.active?.());
    return (
      <span key={a.id} className={`tool-split${ribbonTile ? ' ribbon-split' : ''}${dropped === a.id ? ' open' : ''}`} data-split={a.id}>
        {button(a, ribbonTile)}
        <button
          role="menuitem"
          className={on ? 'tool split-arrow active' : 'tool split-arrow'}
          aria-haspopup="menu"
          aria-expanded={dropped === a.id}
          aria-label={t('cmdbar.moreKinds', { name: a.label })}
          title={t('cmdbar.moreKinds', { name: a.label })}
          data-split-toggle={a.id}
          disabled={!a.enabled(state)}
          onClick={() => setDropped(dropped === a.id ? null : a.id)}
        >
          ▾
        </button>
        {dropped === a.id && (
          <span className={ribbonTile ? 'split-menu ribbon-split-menu' : 'split-menu'} role="menu" style={ribbonTile ? splitPos ?? undefined : undefined}>
            {children.map((c) => button(c, false))}
          </span>
        )}
      </span>
    );
  };

  /** Compact File menu (or collapsed-ribbon tab dropdown), folding unavailable items cleanly at the bottom. */
  const panel = (id: string, groups: readonly MenuGroup[], isOpen: boolean) => {
    const isFile = id === FILE;
    const disabledItems: UiAction[] = [];
    const renderedGroups = groups.map((group) => {
      const list = commands(group);
      if (list.length === 0) return null;
      if (isFile) {
        const enabledList = list.filter((a) => a.enabled(state));
        const offList = list.filter((a) => !a.enabled(state));
        disabledItems.push(...offList);
        if (enabledList.length === 0) return null;
        return (
          <section key={group.id} className="menu-group" role="group" aria-label={label(group.label)} data-group={group.id}>
            <h4 className="menu-group-title">{label(group.label)}</h4>
            <div className="menu-group-commands">{enabledList.map((a) => command(a, false))}</div>
          </section>
        );
      }
      return (
        <section key={group.id} className="menu-group" role="group" aria-label={label(group.label)} data-group={group.id}>
          <h4 className="menu-group-title">{label(group.label)}</h4>
          <div className="menu-group-commands">{list.map((a) => command(a, false))}</div>
        </section>
      );
    });

    return (
      <div className={isOpen ? `tools menu-panel${isFile ? ' file-panel' : ''}` : 'tools menu-panel folded'} role="menu" data-panel={id} onKeyDown={(e) => movePanel(e, id)}>
        {renderedGroups}
        {isFile && disabledItems.length > 0 && (
          <div className="disabled-fold-section">
            <button
              type="button"
              className="tool disabled-fold-toggle"
              data-disabled-toggle
              aria-expanded={showDisabled}
              onClick={() => setShowDisabled((v) => !v)}
            >
              <span>{t('menu.disabledGroup', { n: disabledItems.length })}</span>
              <span aria-hidden="true">{showDisabled ? '▴' : '▾'}</span>
            </button>
            <div className={showDisabled ? 'disabled-fold-list' : 'disabled-fold-list folded'}>
              {disabledItems.map((a) => command(a, false))}
            </div>
          </div>
        )}
        {isFile && (
          <div className="menu-panel-footer">
            <button
              type="button"
              role="menuitem"
              className="tool with-icon menu-customize-trigger"
              data-menu-customize
              onClick={() => {
                close();
                setCustomizing(true);
              }}
            >
              <span aria-hidden="true">⚙</span>
              <span className="tool-label">{t('menu.customize')}</span>
            </button>
          </div>
        )}
      </div>
    );
  };

  /** Persistent compact SolidCraft-style Ribbon for the active tab. */
  const renderRibbon = () => (
    <div
      className="ribbon-bar tools menu-panel"
      role="toolbar"
      aria-label={label(current.label)}
      data-panel={current.id}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !hasOverlay) {
          e.preventDefault();
          e.stopPropagation();
          focusName(current.id);
          return;
        }
        movePanel(e, current.id);
      }}
    >
      {current.groups.map((group) => {
        const list = commands(group);
        if (list.length === 0) return null;
        const limit = RIBBON_PRIMARY[group.id] ?? (list.length <= 4 ? list.length : 3);
        const primary = list.slice(0, limit);
        const overflow = list.slice(limit);
        const hasMore = overflow.length > 0;
        const isGroupOpen = openGroup === group.id;
        const enabledOverflow = overflow.filter((a) => a.enabled(state));
        const disabledOverflow = overflow.filter((a) => !a.enabled(state));
        const foldOverflowDisabled = enabledOverflow.length > 0 && disabledOverflow.length >= 2;
        return (
          <section key={group.id} className="ribbon-group menu-group" role="group" aria-label={label(group.label)} data-group={group.id}>
            <div className="ribbon-group-tools">
              {primary.map((a) => command(a, true))}
            </div>
            {hasMore ? (
              <button
                type="button"
                className={isGroupOpen ? 'ribbon-group-trigger open' : 'ribbon-group-trigger'}
                data-group-trigger={group.id}
                aria-haspopup="menu"
                aria-expanded={isGroupOpen}
                title={t('menu.moreInGroup', { name: label(group.label) })}
                onClick={() => {
                  setOpen(null);
                  setDropped(null);
                  setOpenGroup(isGroupOpen ? null : group.id);
                }}
              >
                <span className="menu-group-title">{label(group.label)}</span>
                <span className="ribbon-chevron" aria-hidden="true">▾</span>
              </button>
            ) : (
              <div className="ribbon-group-label">
                <span className="menu-group-title">{label(group.label)}</span>
              </div>
            )}
            {hasMore && (
              <div
                className={isGroupOpen ? 'ribbon-group-popover open' : 'ribbon-group-popover folded'}
                role="menu"
                data-group-popover={group.id}
                style={isGroupOpen ? groupPos ?? undefined : undefined}
                onKeyDown={(e) => movePanel(e, current.id)}
              >
                <div className="ribbon-popover-heading">{label(group.label)}</div>
                <div className="menu-group-commands">
                  {(foldOverflowDisabled ? enabledOverflow : overflow).map((a) => command(a, false))}
                </div>
                {foldOverflowDisabled && (
                  <div className="disabled-fold-section">
                    <button
                      type="button"
                      className="tool disabled-fold-toggle"
                      data-disabled-toggle
                      aria-expanded={showDisabled}
                      onClick={() => setShowDisabled((v) => !v)}
                    >
                      <span>{t('menu.disabledGroup', { n: disabledOverflow.length })}</span>
                      <span aria-hidden="true">{showDisabled ? '▴' : '▾'}</span>
                    </button>
                    <div className={showDisabled ? 'disabled-fold-list' : 'disabled-fold-list folded'}>
                      {disabledOverflow.map((a) => command(a, false))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>
        );
      })}
    </div>
  );

  /** The names of the menus on the bar, in order, for ← and →. */
  const names = [FILE, ...shown.map((x) => x.id), ...(folded.length ? [MORE] : [])];
  const focusName = (id: string) => (bar.current?.querySelector<HTMLElement>(`[data-menu="${id}"] > .tab`) ?? bar.current?.querySelector<HTMLElement>(`[data-menu="${MORE}"] > .tab`))?.focus();
  const firstCommand = (id: string) =>
    setTimeout(() => bar.current?.querySelector<HTMLElement>(`[data-panel="${id}"]:not(.folded) [role="menuitem"]:not(:disabled)`)?.focus());

  const openMenu = (id: string, focus = false) => {
    setOpenGroup(null);
    setDropped(null);
    if (id === FILE || id === MORE) {
      setOpen(id);
      if (focus) firstCommand(id);
      return;
    }
    setTab(id);
    if (ribbonCollapsed) {
      setOpen(id);
      if (focus) firstCommand(id);
    } else {
      setOpen(null);
      if (focus) firstCommand(id);
    }
  };

  const onName = (e: ReactKeyboardEvent, id: string) => {
    const at = names.indexOf(id);
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const next = names[(at + (e.key === 'ArrowRight' ? 1 : names.length - 1)) % names.length]!;
      focusName(next);
      if (open || (!ribbonCollapsed && next !== FILE && next !== MORE)) openMenu(next);
    } else if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      openMenu(id, true);
    }
  };

  function movePanel(e: ReactKeyboardEvent, id: string) {
    const keys = ['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft', 'Home', 'End'];
    if (!keys.includes(e.key)) return;
    const items = [...(e.currentTarget as HTMLElement).querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)')].filter((el) => !el.closest('.folded'));
    const at = items.indexOf(document.activeElement as HTMLElement);
    if (items.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'ArrowLeft' && at <= 0) return focusName(id);
    const step = e.key === 'Home' ? -Infinity : e.key === 'End' ? Infinity : e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
    const next = step === -Infinity ? 0 : step === Infinity ? items.length - 1 : (at + step + items.length) % items.length;
    items[next]!.focus();
  }

  const menuName = (id: string, text: string, extra?: { title?: string; active?: boolean }) => (
    <button
      role="menuitem"
      aria-haspopup="menu"
      aria-expanded={open === id || (!ribbonCollapsed && id !== FILE && id !== MORE && Boolean(extra?.active))}
      className={['tab', extra?.active ? 'active' : '', open === id ? 'open' : '', id === FILE ? 'file-tab' : '', id === MORE ? 'more-tab' : ''].filter(Boolean).join(' ')}
      title={extra?.title}
      onClick={(e) => {
        if (id === FILE || id === MORE || ribbonCollapsed) {
          if (open === id) close();
          else openMenu(id);
        } else {
          e.currentTarget.focus();
          openMenu(id);
        }
      }}
      onPointerEnter={() => {
        if (open && open !== id) openMenu(id);
      }}
      onKeyDown={(e) => onName(e, id)}
    >
      {text}
    </button>
  );

  const tabMenu = (m: MenuTab) => {
    const here = m.id === current.id;
    return (
      <div key={m.id} className={open === m.id ? 'menu open' : 'menu'} data-menu={m.id}>
        {menuName(m.id, label(m.label), { active: here })}
        {ribbonCollapsed && here && panel(m.id, m.groups, open === m.id)}
      </div>
    );
  };

  const quick = menu.quick.map((id) => byId.get(id)).filter((a): a is UiAction => !!a);
  const searchTip = searchKeyFree() ? t('menu.searchTip', { key: SEARCH_KEY }) : t('menu.search');
  return (
    <header className={ribbonCollapsed ? 'command-bar ribbon-collapsed' : 'command-bar'} ref={bar}>
      <div className="command-bar-top" ref={topRow}>
        <div className="brand">
          3D-Builder
          <span className="brand-version" data-app-version>v{__APP_BUILD__}</span>
        </div>
        <nav className="tabs" role="menubar" ref={nav}>
          <div className={open === FILE ? 'menu open' : 'menu'} data-menu={FILE}>
            {menuName(FILE, t('menu.file'))}
            {panel(FILE, menu.file, open === FILE)}
          </div>
          {shown.map(tabMenu)}
          {folded.length > 0 && (
            <div className={open === MORE || (open !== null && folded.some((m) => m.id === open)) ? 'menu open' : 'menu'} data-menu={MORE}>
              {menuName(MORE, `${t('menu.more')} ▾`, { title: t('menu.moreTip'), active: folded.includes(current) })}
              <div className={open === MORE ? 'tools menu-panel more-panel' : 'tools menu-panel more-panel folded'} role="menu" data-panel={MORE} onKeyDown={(e) => movePanel(e, MORE)}>
                {folded.map((m) => (
                  <button key={m.id} role="menuitem" tabIndex={open === MORE ? undefined : -1} className={m.id === current.id ? 'tool active' : 'tool'} data-more-tab={m.id} onClick={() => openMenu(m.id, true)}>
                    {label(m.label)}
                  </button>
                ))}
              </div>
              {ribbonCollapsed && folded.includes(current) && open !== MORE && panel(current.id, current.groups, open === current.id)}
            </div>
          )}
        </nav>
        <div className="menu-measure" ref={measure} aria-hidden="true">
          {tabs.map((m) => (
            <span key={m.id} className="tab" data-measure-tab>
              {label(m.label)}
            </span>
          ))}
          <span className="tab" data-measure-more>
            {t('menu.more')} ▾
          </span>
        </div>
        <button className="tool command-search-button" data-command-search title={searchTip} aria-label={t('menu.search')} onClick={() => setSearching(true)}>
          <span aria-hidden="true">⌕</span>
          <span className="tool-label">{t('menu.search')}</span>
        </button>
        <div className="quick-actions">
          {quick.map((a, idx) => (
            <button
              key={a.id}
              className={a.active?.() ? 'tool with-icon active' : 'tool with-icon'}
              data-help={a.id}
              {...(idx >= defaultQuickCount ? { 'data-pinned': a.id } : {})}
              disabled={!a.enabled(state)}
              onClick={a.run}
              title={actionTooltip(a)}
            >
              <ActionIcon id={a.id} /><span className="tool-label">{a.label}</span>
            </button>
          ))}
        </div>
        <div className="help-buttons">
          <button className={help.open ? 'tool active' : 'tool'} title={t('helpui.buttonTip')} onClick={() => (help.open ? closeHelp() : openHelp(currentTopicId()))}>
            {t('helpui.button')}
          </button>
          <button className={help.picking ? 'tool active' : 'tool'} title={t('helpui.whatIsThisTip')} onClick={() => setPicking(!help.picking)}>
            {t('helpui.whatIsThis')}
          </button>
          <ShutdownButton />
        </div>
        <div className="doc-title" title={state.dirty ? t('doc.unsaved') : undefined}>
          {title}
        </div>
        <button
          type="button"
          className="tool ribbon-toggle"
          data-ribbon-toggle
          aria-expanded={!ribbonCollapsed}
          title={ribbonCollapsed ? t('menu.ribbonExpand') : t('menu.ribbonCollapse')}
          aria-label={ribbonCollapsed ? t('menu.ribbonExpand') : t('menu.ribbonCollapse')}
          onClick={toggleRibbon}
        >
          <span aria-hidden="true">{ribbonCollapsed ? '▾' : '▴'}</span>
        </button>
      </div>
      {!ribbonCollapsed && renderRibbon()}
      {searching && (
        <CommandSearch
          menu={menu}
          onClose={() => setSearching(false)}
          onCustomize={() => {
            setSearching(false);
            setCustomizing(true);
          }}
        />
      )}
      {customizing && <MenuCustomizeDialog kind={kind} onClose={() => setCustomizing(false)} />}
    </header>
  );
}
