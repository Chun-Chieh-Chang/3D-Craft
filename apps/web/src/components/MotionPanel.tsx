import { useEffect, useState } from 'react';
import { t } from '@3db/i18n';
import { MOTION_DRIVER_TYPES, type MateRef } from '@3db/model';
import { store, useStore } from '../state/store';
import type { MotionDraft } from '../state/assembly';
import { FILM_RATES, FILM_SECONDS, FILM_SIZES, filmSeconds } from '../motion/frames';
import { exportMotionFilm } from '../motion/film';
import { Icon } from './Icon';

/** A driver value as the user reads it: mm, or degrees (the study works in radians for angles). */
const valueText = (value: number, degrees: boolean) => (degrees ? `${+((value * 180) / Math.PI).toFixed(3) + 0}°` : `${+value.toFixed(3) + 0} mm`);

/** A value box that keeps what is typed until it is left or Enter is pressed (so a half-typed number is not refused on every key). */
function ValueInput({ field, value, label, unit, disabled, onSet }: { field: string; value: string; label: string; unit: string; disabled: boolean; onSet: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <>
      <span>{label}</span>
      <input
        data-field={field}
        aria-label={label}
        style={{ width: 90 }}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => text.trim() !== value && onSet(text.trim())}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && text.trim() !== value) onSet(text.trim());
          e.stopPropagation();
        }}
      />
      <span className="suffix">{unit}</span>
    </>
  );
}

/**
 * The motion study PropertyManager (ADR 0301 §3.8): the driver (a distance or angle mate, or a turn picked in the view), the start and end values
 * (typed, or taken from where a drag in the study left the components), 「執行」, what the run found, and the timeline that plays its frames. Playing
 * only changes the poses shown; nothing is written but the study itself.
 */
export function MotionPanel() {
  const asm = useStore((s) => s.asm)!;
  const draft: MotionDraft = asm.motion!;
  const a = store.assembly!;
  const run = draft.run;
  const film = draft.video ?? null;
  const running = run?.status === 'running' || !!film; // nothing of the study is changed while it runs, or while its film is made
  const degrees = a.motionInDegrees(draft.driver);
  const unit = degrees ? '°' : 'mm';
  const mates = asm.doc.mates.filter((m) => !m.suppressed && MOTION_DRIVER_TYPES.includes(m.type));
  const driverValue = draft.driver.kind === 'turn' ? 'turn' : (draft.driver.mate ?? '');
  const refName = (r: MateRef | null) => (r ? `${r.ref.name}@${r.component === null ? t('motion.assemblyItself') : a.ownerLabel(r.component, r.path)}` : t('motion.notPicked'));
  const result = run?.status === 'done' ? run.result : null;
  const frame = result ? result.frames[run!.frame] : undefined;
  const name = (id: string) => result?.names[id] ?? id;
  const [title, setTitle] = useState(draft.name);
  useEffect(() => setTitle(draft.name), [draft.name]);
  return (
    <div className="property-manager" data-help="motion">
      <div className="pm-header">
        <Icon name="assembly" />
        <span className="pm-title">{t('motion.title')}</span>
        <button className="pm-ok" title="Enter" data-action="closeMotion" onClick={() => a.closeMotion()}>
          <Icon name="ok" />
        </button>
      </div>
      <div className="pm-group">
        <div className="pm-row">
          <select
            data-field="motionStudy"
            aria-label={t('motion.studies')}
            value={draft.editing ?? ''}
            disabled={running}
            onChange={(e) => a.startMotion(e.target.value === '' ? null : e.target.value)}
            style={{ flex: 1 }}
          >
            {(asm.doc.motions ?? []).map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
            <option value="">{draft.editing ? t('motion.newStudy') : draft.name}</option>
          </select>
          <button className="pm-button" data-action="deleteMotion" disabled={running || !draft.editing} onClick={() => a.deleteMotion()}>
            {t('motion.deleteStudy')}
          </button>
        </div>
        <div className="pm-row">
          <input
            data-field="motionName"
            aria-label={t('motion.nameLabel')}
            value={title}
            disabled={running}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title !== draft.name && a.setMotionName(title)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') a.setMotionName(title);
              e.stopPropagation();
            }}
          />
        </div>
      </div>
      <div className="pm-group">
        <h4>{t('motion.driver')}</h4>
        <div className="pm-row">
          <select
            data-field="motionDriver"
            aria-label={t('motion.driver')}
            value={driverValue}
            disabled={running}
            onChange={(e) => a.setMotionDriver(e.target.value === 'turn' ? { kind: 'turn', axis: null, a: null, b: null } : { kind: 'mate', mate: e.target.value || null })}
          >
            {draft.driver.kind === 'mate' && !draft.driver.mate && <option value="">{t('motion.pickMate')}</option>}
            {mates.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
            <option value="turn">{t('motion.turnName')}</option>
          </select>
        </div>
        {draft.driver.kind === 'turn' && (
          <>
            {(['axis', 'a', 'b'] as const).map((k) => (
              <div className="pm-row" key={k}>
                <span>{t(k === 'axis' ? 'motion.turnAxis' : k === 'a' ? 'motion.turnFrom' : 'motion.turnTo')}</span>
                <button
                  className={`pm-button ${draft.picking === k ? 'active' : ''}`}
                  data-action={`motionPick-${k}`}
                  disabled={running}
                  title={t('pattern.pickInView')}
                  onClick={() => a.pickMotionElement(draft.picking === k ? null : k)}
                >
                  {refName(draft.driver.kind === 'turn' ? draft.driver[k] : null)}
                </button>
              </div>
            ))}
            {draft.picking && <p className="hint">{t('motion.picking', { what: t(draft.picking === 'axis' ? 'motion.turnAxis' : draft.picking === 'a' ? 'motion.turnFrom' : 'motion.turnTo') })}</p>}
          </>
        )}
      </div>
      <div className="pm-group">
        <h4>{t('motion.range')}</h4>
        <div className="pm-row">
          <ValueInput field="motionFrom" value={draft.from} label={t('motion.from')} unit={unit} disabled={running} onSet={(v) => a.setMotionValue('from', v)} />
        </div>
        <div className="pm-row">
          <ValueInput field="motionTo" value={draft.to} label={t('motion.to')} unit={unit} disabled={running} onSet={(v) => a.setMotionValue('to', v)} />
        </div>
        <div className="pm-row">
          <button className="pm-button" data-action="motionSetFrom" disabled={running} onClick={() => void a.captureMotionValue('from')}>
            {t('motion.setFrom')}
          </button>
          <button className="pm-button" data-action="motionSetTo" disabled={running} onClick={() => void a.captureMotionValue('to')}>
            {t('motion.setTo')}
          </button>
        </div>
        <p className="hint">{draft.preview ? t('motion.previewShown') : t('motion.dragHint')}</p>
      </div>
      <div className="pm-group">
        <div className="pm-row">
          {run?.status === 'running' ? (
            <button className="pm-button" data-action="motionStop" onClick={() => a.cancelMotionRun()}>
              {t('motion.stop')}
            </button>
          ) : (
            <button className="pm-button" data-action="motionRun" disabled={running} onClick={() => void a.runMotion()}>
              {t('motion.run')}
            </button>
          )}
        </div>
        {run?.status === 'running' && <p className="hint" data-motion-progress>{run!.value === null ? t('motion.starting') : t('motion.progress', { value: valueText(run!.value, degrees) })}</p>}
        {(run?.status === 'failed' || run?.status === 'stale') && (
          <p className="error-text" data-motion-error>
            {run.error}
          </p>
        )}
        {result && (
          <div data-motion-report>
            <p className={result.stop.reason === 'done' ? 'hint' : 'error-text'} data-motion-stop={result.stop.reason}>
              {result.stop.reason === 'done' ? t('motion.finished', { n: result.frames.length }) : result.stop.message}
            </p>
            {result.clearance?.least && (
              <p className="hint" data-motion-least>
                {t('motion.least', { distance: +result.clearance.least.distance.toFixed(3) + 0, a: name(result.clearance.least.a), b: name(result.clearance.least.b), value: valueText(result.clearance.least.value, degrees) })}
              </p>
            )}
            {(result.unchecked.length > 0 || result.unknown.length > 0) && <p className="hint">{t('motion.unchecked', { n: result.unchecked.length + result.unknown.length })}</p>}
          </div>
        )}
      </div>
      {result && result.frames.length > 0 && (
        <div className="pm-group" data-motion-timeline>
          <h4>{t('motion.timeline')}</h4>
          <div className="pm-row">
            <button className="pm-button" data-action={run!.playing ? 'motionPause' : 'motionPlay'} disabled={!!film || result.frames.length < 2} onClick={() => (run!.playing ? a.pauseMotion() : a.playMotion())}>
              {run!.playing ? t('motion.pause') : t('motion.play')}
            </button>
            <label className="checkbox">
              <input type="checkbox" data-field="motionPingPong" checked={draft.pingPong} disabled={!!film} onChange={(e) => a.setMotionPingPong(e.target.checked)} />
              <span>{t('motion.pingPong')}</span>
            </label>
          </div>
          <div className="pm-row">
            <input
              type="range"
              data-field="motionFrame"
              aria-label={t('motion.timeline')}
              min={0}
              max={result.frames.length - 1}
              step={1}
              value={run!.frame}
              disabled={!!film}
              onChange={(e) => a.setMotionFrame(Number(e.target.value))}
              style={{ flex: 1 }}
            />
          </div>
          {frame && (
            <p className="hint" data-motion-frame={run!.frame}>
              {t('motion.frameAt', { i: run!.frame + 1, n: result.frames.length, value: valueText(frame.value, degrees) })}
            </p>
          )}
          <FilmFields film={film} enabled={result.frames.length >= 2} />
        </div>
      )}
      <p className="hint">{t('motion.hint')}</p>
    </div>
  );
}

/** 「輸出影片」 (ADR 0313): the size, rate and length of the film; there and back when 「往返」 is ticked. */
function FilmFields({ film, enabled }: { film: MotionDraft['video']; enabled: boolean }) {
  const [size, setSize] = useState(0);
  const [fps, setFps] = useState<number>(FILM_RATES[0]);
  const [seconds, setSeconds] = useState('4');
  const length = filmSeconds(seconds);
  return (
    <div data-motion-film>
      <h4>{t('motion.film')}</h4>
      <div className="pm-row">
        <select data-field="filmSize" aria-label={t('motion.filmSize')} value={size} disabled={!!film} onChange={(e) => setSize(Number(e.target.value))}>
          {FILM_SIZES.map((s, i) => <option key={s.height} value={i}>{s.width}×{s.height}</option>)}
        </select>
        <select data-field="filmRate" aria-label={t('motion.filmRate')} value={fps} disabled={!!film} onChange={(e) => setFps(Number(e.target.value))}>
          {FILM_RATES.map((r) => <option key={r} value={r}>{t('motion.filmFps', { n: r })}</option>)}
        </select>
      </div>
      <div className="pm-row">
        <span>{t('motion.filmSeconds')}</span>
        <input data-field="filmSeconds" aria-label={t('motion.filmSeconds')} aria-invalid={length === null} style={{ width: 60 }} value={seconds} disabled={!!film} onChange={(e) => setSeconds(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        <span className="suffix">{t('motion.filmSecond')}</span>
      </div>
      {length === null && <p className="error-text" data-film-error>{t('motion.filmSecondsRange', { least: FILM_SECONDS.least, most: FILM_SECONDS.most })}</p>}
      <div className="pm-row">
        <button className="pm-button" data-action="motionFilm" title={t('motion.filmTip')} disabled={!!film || !enabled || length === null} onClick={() => length !== null && void exportMotionFilm({ ...FILM_SIZES[size]!, fps, seconds: length })}>
          {t('motion.filmExport')}
        </button>
      </div>
    </div>
  );
}
