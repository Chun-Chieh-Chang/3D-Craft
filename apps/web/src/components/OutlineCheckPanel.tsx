import { useEffect, useState } from 'react';
import { t } from '@3db/i18n';
import type { Point2 } from '@3db/regen';
import { pickOutlineReferenceFile } from '../files';
import { store, useStore, type OutlineCheckView } from '../state/store';

type PairDraft = { px: string; py: string; mx: string; my: string };
const VIEWS: OutlineCheckView[] = ['front', 'back', 'top', 'bottom', 'left', 'right', 'isometric'];
const num = (value: number, digits = 3) => String(Math.round(value * 10 ** digits) / 10 ** digits);

function Candidates() {
  const check = useStore((s) => s.outlineCheck);
  const reference = check?.reference;
  if (!check || !reference) return null;
  const { width, height } = reference.source;
  return (
    <div data-field="candidates">
      <strong>{t('outline.candidates')}</strong>
      <div className="outline-preview">
        {check.previewUrl && <img src={check.previewUrl} alt={check.sourceName ?? ''} />}
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet">
          {reference.candidates.map((candidate) => (
            <polygon
              key={candidate.id}
              data-candidate={candidate.id}
              points={candidate.pixel.map(([x, y]) => `${x},${y}`).join(' ')}
              fill="none"
              stroke={check.selectedIds.includes(candidate.id) ? '#c0392b' : '#d68910'}
              strokeWidth={Math.max(1, Math.max(width, height) / 400)}
            />
          ))}
        </svg>
      </div>
      <ul data-field="candidateList">
        {reference.candidates.map((candidate) => (
          <li key={candidate.id}>
            <label className="pm-row checkbox">
              <input type="checkbox" data-candidate={candidate.id} checked={check.selectedIds.includes(candidate.id)} onChange={() => store.toggleOutlineCheckCandidate(candidate.id)} />
              <span>{candidate.id}</span>
            </label>
            <span className="muted">{num(candidate.pixelArea, 0)} px² · {num(candidate.pixelLength, 0)} px</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Calibration() {
  const check = useStore((s) => s.outlineCheck);
  const [pairs, setPairs] = useState<PairDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setPairs((check?.reference?.calibration?.correspondences ?? []).map((pair) => ({
      px: String(pair.pixel[0]), py: String(pair.pixel[1]), mx: String(pair.model[0]), my: String(pair.model[1]),
    })));
  }, [check?.reference]);
  if (!check) return null;
  const update = (index: number, key: keyof PairDraft, value: string) => setPairs((current) => current.map((pair, i) => i === index ? { ...pair, [key]: value } : pair));
  const apply = () => {
    const parsed: { pixel: Point2; model: Point2 }[] = [];
    for (const pair of pairs) {
      const values = [pair.px, pair.py, pair.mx, pair.my].map((text) => Number(text));
      if (values.some((value) => !Number.isFinite(value))) {
        setError(t('outline.badNumber'));
        return;
      }
      parsed.push({ pixel: [values[0]!, values[1]!], model: [values[2]!, values[3]!] });
    }
    setError(null);
    store.applyOutlineCheckCalibration(parsed);
  };
  return (
    <div data-field="calibration">
      <strong>{t('outline.correspondence')}</strong>
      <table className="eq-table">
        <thead>
          <tr><th>{t('outline.pixel')}</th><th>{t('outline.model')}</th><th /></tr>
        </thead>
        <tbody>
          {pairs.map((pair, i) => (
            <tr key={i} data-pair={i + 1}>
              <td>
                <input aria-label={t('outline.pixel')} value={pair.px} onChange={(e) => update(i, 'px', e.target.value)} />
                <input aria-label={t('outline.pixel')} value={pair.py} onChange={(e) => update(i, 'py', e.target.value)} />
              </td>
              <td>
                <input aria-label={t('outline.model')} value={pair.mx} onChange={(e) => update(i, 'mx', e.target.value)} />
                <input aria-label={t('outline.model')} value={pair.my} onChange={(e) => update(i, 'my', e.target.value)} />
              </td>
              <td><button onClick={() => setPairs((current) => current.filter((_, index) => index !== i))}>{t('outline.removePair')}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="measure-head">
        <button onClick={() => setPairs((current) => [...current, { px: '', py: '', mx: '', my: '' }])}>{t('outline.addPair')}</button>
        <button className="primary" onClick={apply} disabled={pairs.length < 2}>{t('outline.calibrate')}</button>
      </div>
      {error && <p className="error" data-field="calibrationError">{error}</p>}
    </div>
  );
}

function Report() {
  const report = useStore((s) => s.outlineCheck?.report);
  if (!report) return null;
  return (
    <div data-field="report">
      <strong className={report.accepted ? '' : 'error'}>{report.accepted ? t('outline.accepted') : t('outline.rejected')}</strong>
      {report.reason && <p data-field="reason" className={report.accepted ? 'muted' : 'error'}>{report.reason}</p>}
      <table className="eq-table" data-field="matches">
        <thead>
          <tr><th>{t('outline.match')}</th><th>{t('outline.hausdorff')}</th><th>{t('outline.chamfer')}</th></tr>
        </thead>
        <tbody>
          {report.matches.map((match, i) => (
            <tr key={i} data-match={i + 1} className={match.accepted ? '' : 'error'}>
              <td>{match.referenceIndex + 1} → {match.actualIndex + 1}</td>
              <td>{num(match.hausdorff)}</td>
              <td>{num(match.chamfer.max)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {report.unmatched.length > 0 && <p data-field="unmatched">{t('outline.unmatched')}: {report.unmatched.map((item) => `${item.side} ${item.index + 1}`).join(', ')}</p>}
    </div>
  );
}

/** The one-view outline acceptance panel (Q3 P4): upload a reference, calibrate it, then compare with the part. */
export function OutlineCheckPanel() {
  const check = useStore((s) => s.outlineCheck);
  if (!check) return null;
  const upload = async () => {
    const file = await pickOutlineReferenceFile();
    if (file) void store.loadOutlineCheckReference(file);
  };
  return (
    <div className="measure-panel draft-panel" role="region" aria-label={t('outline.title')} data-outline-check>
      <div className="measure-head">
        <strong>{t('outline.title')}</strong>
        <span className="spacer" />
        <button className="primary" onClick={() => store.closeOutlineCheck()}>{t('outline.done')}</button>
      </div>
      <div className="measure-head">
        <button onClick={() => void upload()}>{t('outline.upload')}</button>
        <span data-field="source">{check.sourceName ?? '—'}</span>
      </div>
      {check.error && <p className="error" data-field="error">{check.error}</p>}
      <p className="muted">{t('outline.hint')}</p>
      <label className="pm-row"><span>{t('outline.view')}</span>
        <select data-field="view" value={check.view} onChange={(e) => store.setOutlineCheckView(e.target.value as OutlineCheckView)}>
          {VIEWS.map((view) => <option key={view} value={view}>{view}</option>)}
        </select>
      </label>
      <label className="pm-row"><span>{t('outline.spacing')}</span>
        <input data-field="spacing" type="number" step="0.05" min="0.01" value={check.spacing} onChange={(e) => store.setOutlineCheckNumbers({ spacing: Number(e.target.value) })} />
      </label>
      <label className="pm-row"><span>{t('outline.tolerance')}</span>
        <input data-field="tolerance" type="number" step="0.1" min="0" value={check.tolerance} onChange={(e) => store.setOutlineCheckNumbers({ tolerance: Number(e.target.value) })} />
      </label>
      <label className="pm-row checkbox">
        <input data-field="reflection" type="checkbox" checked={check.reflection} onChange={(e) => store.setOutlineCheckReflection(e.target.checked)} />
        <span>{t('outline.reflection')}</span>
      </label>
      <Candidates />
      {check.reference && <Calibration />}
      <div className="measure-head">
        <button className="primary" data-field="verify" disabled={!check.reference || check.status === 'checking'} onClick={() => void store.verifyOutlineCheck()}>{t('outline.verify')}</button>
      </div>
      <Report />
    </div>
  );
}
