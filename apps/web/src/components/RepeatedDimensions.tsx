import { t } from '@3db/i18n';
import { useState } from 'react';
import { store, useStore } from '../state/store';

/**
 * 「重複的尺寸」 (ADR 0322): the dimensions of every page that say what another of the same model says, group by group. A row shows its dimension on the sheet; the user ticks
 * the ones to delete. Nothing is ticked beforehand, and what would leave a size nowhere on the drawing is not deleted.
 */
export function RepeatedDimensions() {
  const drw = useStore((s) => s.drw)!;
  const d = store.drawingStore!;
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const { groups, lost, incomplete } = d.repeats();
  const pages = drw.doc.pages;
  // those deleted, or no longer a repeat since they were ticked, do not count
  const chosen = groups.flatMap((g) => g.rows.filter((r) => r.repeat && ticked.has(r.id)).map((r) => r.id));
  const missing = new Set(lost(chosen));
  const tick = (id: string) => setTicked((c) => (c.has(id) ? new Set([...c].filter((x) => x !== id)) : new Set([...c, id])));
  return (
    <div data-field="repeats">
      {incomplete && <p className="hint" data-field="repeatsIncomplete">{t('drawingUi.repeats.incomplete')}</p>}
      {groups.length === 0 ? (
        <p className="muted" data-field="repeatsNone">{t('drawingUi.repeats.none')}</p>
      ) : (
        <p className="hint" data-field="repeatsCount">{t('drawingUi.repeats.found', { n: groups.length })}</p>
      )}
      {groups.map((g) => (
        <div key={g.rows.map((r) => r.id).join()} className="repeat-group" data-repeat-group={g.rows.map((r) => r.id).join(',')}>
          <ul className="selection-box">
            {g.rows.map((r) => (
              <li key={r.id} className={drw.dimension === r.id ? 'selected' : ''} data-repeat={r.id} title={t('drawingUi.repeats.show')} onClick={() => d.goToDimension(r.id)}>
                <input
                  type="checkbox"
                  aria-label={t('drawingUi.repeats.tick', { text: r.text })}
                  title={r.repeat ? t('drawingUi.repeats.tick', { text: r.text }) : t('drawingUi.repeats.only')}
                  disabled={!r.repeat}
                  checked={r.repeat && ticked.has(r.id)}
                  onClick={(e) => e.stopPropagation()}
                  onChange={() => tick(r.id)}
                />
                <span className="repeat-what">
                  <span className="repeat-text">{r.text}</span>
                  <span className="muted">{pages.length > 1 ? `${r.view} · ${pages[r.pageIndex]?.name || t('drawingUi.sheetTabs.sheetDefault', { n: r.pageIndex + 1 })}` : r.view}</span>
                </span>
                {r.keep && <span className="sw-badge" data-keep>{t('drawingUi.repeats.keep')}</span>}
              </li>
            ))}
          </ul>
          {g.differ && <p className="hint" data-field="repeatsDiffer">{t('drawingUi.repeats.differ')}</p>}
          {g.rows.some((r) => missing.has(r.id)) && <p className="error-text" data-field="repeatsLost">{t('drawingUi.repeats.lost')}</p>}
        </div>
      ))}
      <div className="pm-row wrap">
        {groups.length > 0 && (
          <button type="button" className="pm-button" data-action="deleteRepeats" disabled={chosen.length === 0 || missing.size > 0} onClick={() => d.deleteRepeats(chosen) && setTicked(new Set())}>
            {t('drawingUi.repeats.delete', { n: chosen.length })}
          </button>
        )}
        <button type="button" className="pm-button" data-action="closeRepeats" onClick={() => d.showRepeats(false)}>
          {t('drawingUi.repeats.close')}
        </button>
      </div>
    </div>
  );
}
