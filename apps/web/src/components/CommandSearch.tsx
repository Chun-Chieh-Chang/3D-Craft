import { useEffect, useMemo, useRef, useState } from 'react';
import { t, type PlainKey } from '@3db/i18n';
import { ACTIONS, type UiAction } from '../actions';
import { actionTooltip } from '../help/context';
import type { DocMenu } from '../menu/layout';
import { search, searchable, type Found } from '../menu/search';
import { useStore } from '../state/store';
import { ActionIcon } from './ActionIcon';

/**
 * Finds a command by its name or by where it is (docs/design/menu-redesign/plan.md): Ctrl+K or the bar's search button. A command that cannot be
 * used now is listed too, greyed, with its usage tooltip (what it needs) and 「目前無法使用」; Enter or a click runs the one chosen. Esc closes the
 * search only, never a command going on in the model.
 */
export function CommandSearch({ menu, onClose, onCustomize }: { menu: DocMenu; onClose: () => void; onCustomize?: () => void }) {
  const state = useStore((s) => s);
  const [text, setText] = useState('');
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const all = useMemo(() => searchable(menu, ACTIONS, (k) => t(k as PlainKey)), [menu]);
  const results = useMemo(() => search(all, text), [all, text]);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => setAt(0), [text]);
  useEffect(() => {
    document.querySelector(`[data-search-result="${at}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [at]);

  const run = (f: Found<UiAction> | undefined) => {
    if (!f || !f.action.enabled(state)) return;
    onClose();
    f.action.run();
  };

  return (
    <div
      className="command-search-backdrop"
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="command-search" role="dialog" aria-label={t('menu.search')}>
        <input
          ref={input}
          className="command-search-input"
          type="search"
          value={text}
          placeholder={t('menu.searchPlaceholder')}
          aria-label={t('menu.search')}
          aria-controls="command-search-results"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (results.length) setAt((at + (e.key === 'ArrowDown' ? 1 : results.length - 1)) % results.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              e.stopPropagation();
              run(results[at]);
            }
          }}
        />
        {text.trim() !== '' && (
          <div className="command-search-count" aria-live="polite">
            {results.length ? t('menu.searchCount', { n: results.length }) : t('menu.searchNone', { text: text.trim() })}
          </div>
        )}
        <ul id="command-search-results" className="command-search-results" role="listbox">
          {results.map((f, i) => {
            const enabled = f.action.enabled(state);
            return (
              <li
                key={`${f.action.id}`}
                role="option"
                aria-selected={i === at}
                aria-disabled={!enabled}
                data-search-result={i}
                data-help={f.action.id}
                className={['command-search-result', i === at ? 'chosen' : '', enabled ? '' : 'disabled'].filter(Boolean).join(' ')}
                title={actionTooltip(f.action)}
                onPointerEnter={() => setAt(i)}
                onClick={() => run(f)}
              >
                <ActionIcon id={f.action.id} />
                <span className="command-search-name">{f.action.label}</span>
                <span className="command-search-path">{f.path}</span>
                {!enabled && <span className="command-search-why">{t('menu.searchDisabled')}</span>}
              </li>
            );
          })}
        </ul>
        {onCustomize && (
          <div className="command-search-footer">
            <button type="button" className="tool menu-customize-trigger" data-menu-customize-search onClick={onCustomize}>
              <span aria-hidden="true">⚙</span>
              <span>{t('menu.customize')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
