import { t } from '@3db/i18n';
import { GENERAL_TOLERANCE_PLACES, generalToleranceProblem, ISO2768_CLASSES, type GeneralTolerance, type GeneralToleranceRule, type Iso2768Class } from '@3db/model';
import { useEffect, useState } from 'react';

/**
 * The unspecified tolerances of a drawing, or the default 「選項」 gives new drawings (ADR 0299). What is typed is a draft: nothing is written until 「套用」, and a
 * draft that would be refused says why and is not applied — no value is filled in for the user, and none is rounded.
 */

interface Draft {
  rule: GeneralToleranceRule;
  places: string[];
  angle: string;
  isoClass: Iso2768Class | '';
  roughness: string;
}

const draftOf = (g: GeneralTolerance | null | undefined): Draft => ({
  rule: g?.rule ?? 'decimals',
  places: Array.from({ length: GENERAL_TOLERANCE_PLACES }, (_, i) => {
    const v = g?.places?.[i];
    return v === null || v === undefined ? '' : String(v);
  }),
  angle: g?.angle !== undefined ? String(g.angle) : '',
  isoClass: g?.isoClass ?? '',
  roughness: g?.roughness !== undefined ? String(g.roughness) : '',
});

/** A typed number as it is: blank is absent; anything else is `Number` of it, so 「abc」 is NaN and refused by the check, not taken as nothing. */
const num = (s: string): number | undefined => (s.trim() === '' ? undefined : Number(s.trim()));

function toleranceOf(d: Draft): unknown {
  const roughness = num(d.roughness);
  if (d.rule === 'iso2768') return { rule: 'iso2768', ...(d.isoClass ? { isoClass: d.isoClass } : {}), ...(roughness !== undefined ? { roughness } : {}) };
  const angle = num(d.angle);
  return { rule: 'decimals', places: d.places.map((s) => num(s) ?? null), ...(angle !== undefined ? { angle } : {}), ...(roughness !== undefined ? { roughness } : {}) };
}

export const placesLabel = (i: number): string => (i === 0 ? 'X' : `.${'X'.repeat(i)}`);

export function GeneralToleranceFields({ value, onChange, scope }: { value: GeneralTolerance | null | undefined; onChange: (g: GeneralTolerance | null) => void; scope: 'sheet' | 'options' }) {
  const key = JSON.stringify(value ?? null);
  const [draft, setDraft] = useState<Draft>(() => draftOf(value));
  const [editing, setEditing] = useState(Boolean(value));
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    setDraft(draftOf(value));
    setEditing(Boolean(value));
    setProblem(null);
    // the draft follows the stored value when that changes (another page, undo)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const set = (patch: Partial<Draft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setProblem(null);
  };
  const apply = () => {
    const g = toleranceOf(draft);
    const why = generalToleranceProblem(g);
    if (why) return setProblem(why);
    onChange(g as GeneralTolerance);
  };
  const f = (name: string) => `${scope}-genTol-${name}`;
  if (!editing) {
    return (
      <div className="gen-tol" data-field={f('none')}>
        <p className="muted">{t('drawingUi.genTol.none')}</p>
        <button className="pm-button" data-action={f('add')} onClick={() => setEditing(true)}>{t('drawingUi.genTol.add')}</button>
      </div>
    );
  }
  return (
    <div className="gen-tol">
      <label className="pm-row">
        <span>{t('drawingUi.genTol.rule')}</span>
        <select data-field={f('rule')} value={draft.rule} onChange={(e) => set({ rule: e.target.value as GeneralToleranceRule })}>
          <option value="decimals">{t('drawingUi.genTol.rule.decimals')}</option>
          <option value="iso2768">{t('drawingUi.genTol.rule.iso2768')}</option>
        </select>
      </label>
      {draft.rule === 'decimals' ? (
        <>
          {draft.places.map((s, i) => (
            <label key={i} className="pm-row">
              <span>{placesLabel(i)} ± (mm)</span>
              <input type="text" inputMode="decimal" data-field={f(`places${i}`)} value={s} placeholder={t('drawingUi.genTol.noRow')} onChange={(e) => set({ places: draft.places.map((x, j) => (j === i ? e.target.value : x)) })} />
            </label>
          ))}
          <label className="pm-row">
            <span>{t('drawingUi.genTol.angle')}</span>
            <input type="text" inputMode="decimal" data-field={f('angle')} value={draft.angle} placeholder={t('drawingUi.genTol.noRow')} onChange={(e) => set({ angle: e.target.value })} />
          </label>
          <p className="muted">{t('drawingUi.genTol.decimalsTip')}</p>
        </>
      ) : (
        <label className="pm-row">
          <span>{t('drawingUi.genTol.class')}</span>
          <select data-field={f('class')} value={draft.isoClass} onChange={(e) => set({ isoClass: e.target.value as Iso2768Class | '' })}>
            <option value="">—</option>
            {ISO2768_CLASSES.map((c) => (
              <option key={c} value={c}>{t(`drawingUi.genTol.class.${c}`)}</option>
            ))}
          </select>
        </label>
      )}
      <label className="pm-row">
        <span>{t('drawingUi.genTol.roughness')}</span>
        <input type="text" inputMode="decimal" data-field={f('roughness')} value={draft.roughness} placeholder={t('drawingUi.genTol.noRow')} onChange={(e) => set({ roughness: e.target.value })} />
      </label>
      {problem && <div className="sw-message error" data-field={f('problem')}>{problem}</div>}
      <div className="pm-row end">
        <button className="pm-button" data-action={f('apply')} onClick={apply}>{t('drawingUi.genTol.apply')}</button>
        <button
          className="pm-button"
          data-action={f('remove')}
          onClick={() => {
            if (value) onChange(null);
            else {
              setEditing(false);
              setDraft(draftOf(null));
              setProblem(null);
            }
          }}
        >
          {t('drawingUi.genTol.remove')}
        </button>
      </div>
    </div>
  );
}
