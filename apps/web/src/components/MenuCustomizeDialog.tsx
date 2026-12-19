import { useEffect, useMemo, useRef, useState } from 'react';
import { t, type PlainKey } from '@3db/i18n';
import { ACTIONS } from '../actions';
import {
  applyMenuPrefs,
  MAX_PINNED,
  menuPrefs,
  movePinned,
  moveTab,
  pinnableIds,
  pinCommand,
  resetAllMenuPrefs,
  resetDocMenuPrefs,
  subscribeMenuPrefs,
  unpinCommand,
  updateMenuPrefs,
} from '../menu/custom';
import { MENUS, type DocKind } from '../menu/layout';
import { search, searchable } from '../menu/search';
import { ActionIcon } from './ActionIcon';

const byId = new Map(ACTIONS.map((a) => [a.id, a]));
const labelOf = (key: string) => t(key as PlainKey);

/**
 * Browser-only menu customization dialog (ADR 0270 §6): pins frequently used commands to the quick bar,
 * reorders tabs per document kind, and resets defaults without altering model documents or `ACTIONS`.
 */
export function MenuCustomizeDialog({ kind, onClose }: { kind: DocKind; onClose: () => void }) {
  const [prefs, setPrefsState] = useState(() => menuPrefs());
  const [filter, setFilter] = useState('');
  const filterRef = useRef<HTMLInputElement>(null);

  useEffect(() => subscribeMenuPrefs(() => setPrefsState(menuPrefs())), []);
  useEffect(() => filterRef.current?.focus(), []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.stopImmediatePropagation();
      e.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);

  const base = MENUS[kind];
  const applied = useMemo(() => applyMenuPrefs(kind, prefs), [kind, prefs]);
  const pinned = prefs[kind]?.pinned ?? [];
  const pinnableSet = useMemo(() => new Set(pinnableIds(base)), [base]);
  const available = useMemo(
    () => searchable(base, ACTIONS, labelOf).filter((entry) => pinnableSet.has(entry.action.id)),
    [base, pinnableSet],
  );
  const filtered = useMemo(() => (filter.trim() ? search(available, filter) : available), [available, filter]);
  const hasDocOverride = !!(prefs[kind]?.pinned?.length || prefs[kind]?.tabOrder?.length);
  const hasAnyOverride = Object.keys(prefs).length > 0;
  const atLimit = pinned.length >= MAX_PINNED;

  return (
    <div
      className="command-search-backdrop menu-customize-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="menu-customize" role="dialog" aria-modal="true" aria-label={t('menu.customizeTitle')}>
        <header className="menu-customize-head">
          <div className="menu-customize-title-wrap">
            <h2 className="menu-customize-title">{t('menu.customizeTitle')}</h2>
            <span className="menu-customize-badge">{t(`menu.customizeDoc.${kind}` as PlainKey)}</span>
          </div>
          <button type="button" className="tool menu-customize-close" data-customize-top-close onClick={onClose}>
            <span aria-hidden="true">✕</span>
            <span>{t('menu.customizeDone')}</span>
          </button>
        </header>
        <p className="menu-customize-hint">{t('menu.customizeHint')}</p>

        <div className="menu-customize-body">
          <section className="menu-customize-section" data-customize-pinned>
            <h3 className="menu-customize-heading">
              {t('menu.customizePinned', { n: pinned.length, max: MAX_PINNED })}
            </h3>
            {pinned.length === 0 ? (
              <p className="menu-customize-empty">{t('menu.customizePinnedEmpty')}</p>
            ) : (
              <ul className="menu-customize-list">
                {pinned.map((id, i) => {
                  const action = byId.get(id);
                  if (!action) return null;
                  return (
                    <li key={id} className="menu-customize-row" data-pinned-row={id}>
                      <span className="menu-customize-item">
                        <ActionIcon id={action.id} />
                        <span className="menu-customize-name">{action.label}</span>
                      </span>
                      <span className="menu-customize-actions">
                        <button
                          type="button"
                          className="tool"
                          data-pin-up={id}
                          disabled={i === 0}
                          onClick={() => updateMenuPrefs((cur) => movePinned(cur, kind, id, -1))}
                        >
                          <span aria-hidden="true">↑</span>
                          <span>{t('menu.customizeMoveUp')}</span>
                        </button>
                        <button
                          type="button"
                          className="tool"
                          data-pin-down={id}
                          disabled={i === pinned.length - 1}
                          onClick={() => updateMenuPrefs((cur) => movePinned(cur, kind, id, 1))}
                        >
                          <span aria-hidden="true">↓</span>
                          <span>{t('menu.customizeMoveDown')}</span>
                        </button>
                        <button
                          type="button"
                          className="tool"
                          data-pin-remove={id}
                          onClick={() => updateMenuPrefs((cur) => unpinCommand(cur, kind, id))}
                        >
                          <span aria-hidden="true">✕</span>
                          <span>{t('menu.customizeUnpin')}</span>
                        </button>
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section className="menu-customize-section" data-customize-tabs>
            <h3 className="menu-customize-heading">{t('menu.customizeTabs')}</h3>
            <ul className="menu-customize-list">
              {applied.tabs.map((tab, i) => (
                <li key={tab.id} className="menu-customize-row" data-tab-row={tab.id}>
                  <span className="menu-customize-item">
                    <span className="menu-customize-name">{labelOf(tab.label)}</span>
                  </span>
                  <span className="menu-customize-actions">
                    <button
                      type="button"
                      className="tool"
                      data-tab-up={tab.id}
                      disabled={i === 0}
                      onClick={() => updateMenuPrefs((cur) => moveTab(cur, kind, tab.id, -1))}
                    >
                      <span aria-hidden="true">↑</span>
                      <span>{t('menu.customizeMoveUp')}</span>
                    </button>
                    <button
                      type="button"
                      className="tool"
                      data-tab-down={tab.id}
                      disabled={i === applied.tabs.length - 1}
                      onClick={() => updateMenuPrefs((cur) => moveTab(cur, kind, tab.id, 1))}
                    >
                      <span aria-hidden="true">↓</span>
                      <span>{t('menu.customizeMoveDown')}</span>
                    </button>
                  </span>
                </li>
              ))}
            </ul>
          </section>

          <section className="menu-customize-section" data-customize-available>
            <div className="menu-customize-section-head">
              <h3 className="menu-customize-heading">{t('menu.customizeAdd')}</h3>
              {atLimit && <span className="menu-customize-limit">{t('menu.customizeLimit', { max: MAX_PINNED })}</span>}
            </div>
            <input
              ref={filterRef}
              type="search"
              className="command-search-input menu-customize-filter"
              data-customize-filter
              value={filter}
              placeholder={t('menu.customizeFilterPlaceholder')}
              aria-label={t('menu.customizeFilterPlaceholder')}
              onChange={(e) => setFilter(e.target.value)}
            />
            <ul className="menu-customize-list menu-customize-catalog">
              {filtered.map((entry) => {
                const isPinned = pinned.includes(entry.action.id);
                return (
                  <li key={entry.action.id} className="menu-customize-row" data-available-row={entry.action.id}>
                    <span className="menu-customize-item">
                      <ActionIcon id={entry.action.id} />
                      <span className="menu-customize-meta">
                        <span className="menu-customize-name">{entry.action.label}</span>
                        <span className="menu-customize-path">{entry.path}</span>
                      </span>
                    </span>
                    <span className="menu-customize-actions">
                      {isPinned ? (
                        <button
                          type="button"
                          className="tool active"
                          data-pin-toggle={entry.action.id}
                          onClick={() => updateMenuPrefs((cur) => unpinCommand(cur, kind, entry.action.id))}
                        >
                          <span aria-hidden="true">✕</span>
                          <span>{t('menu.customizeUnpin')}</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="tool"
                          data-pin-add={entry.action.id}
                          disabled={atLimit}
                          onClick={() => updateMenuPrefs((cur) => pinCommand(cur, kind, entry.action.id))}
                        >
                          <span aria-hidden="true">📌</span>
                          <span>{t('menu.customizePin')}</span>
                        </button>
                      )}
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        <footer className="menu-customize-footer">
          <button
            type="button"
            className="tool"
            data-customize-reset-doc
            disabled={!hasDocOverride}
            onClick={() => updateMenuPrefs((cur) => resetDocMenuPrefs(cur, kind))}
          >
            <span aria-hidden="true">↺</span>
            <span>{t('menu.customizeResetDoc')}</span>
          </button>
          <button
            type="button"
            className="tool"
            data-customize-reset-all
            disabled={!hasAnyOverride}
            onClick={() => updateMenuPrefs(() => resetAllMenuPrefs())}
          >
            <span aria-hidden="true">↺</span>
            <span>{t('menu.customizeResetAll')}</span>
          </button>
          <button type="button" className="tool active menu-customize-done" data-customize-close onClick={onClose}>
            <span aria-hidden="true">✓</span>
            <span>{t('menu.customizeDone')}</span>
          </button>
        </footer>
      </div>
    </div>
  );
}
