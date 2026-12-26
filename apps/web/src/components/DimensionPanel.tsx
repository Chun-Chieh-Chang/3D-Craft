import { getLocale, t, withLocale } from '@3db/i18n';
import { boltCircles, effectiveTolerances, formatNumber, lengthNumber, overlappingDimensions, toView, type EffectiveTolerance } from '@3db/drawing';
import { calloutText, DRAWING_TEXT_WIDTH, MM_PER_INCH, allViews, axesOf, baseDimStyle, isSideDiameter, normalizedViewAxes, rightOf, sheetUp, page, resolveDimStyle, validDrawingTextWidth } from '@3db/model';
import type { DimStyle, Dimension, DimensionOrientation, DimensionTolerance, DrawingSketchCircle, ViewFeature } from '@3db/model';
import { ColorRow, DimStyleFields } from './DimStyleFields';
import { placesLabel } from './GeneralToleranceFields';
import { useEffect, useState } from 'react';
import { store, useStore } from '../state/store';

/** The label of a thing a dimension can point at, as the list shows it. */
type Pickable = Exclude<ViewFeature, { type: 'axis' | 'centre' }>;

/** The direction of a slanted face's line, degrees counter-clockwise from the view's x axis, in (-90, 90]. */
const slantAngle = (f: Extract<ViewFeature, { type: 'slant' }>): number => {
  let a = (Math.atan2(f.dir[1], f.dir[0]) * 180) / Math.PI;
  if (a > 90) a -= 180;
  if (a <= -90) a += 180;
  return a;
};

const featureLabel = (f: Pickable): string =>
  f.type === 'slant'
    ? t('drawingUi.featureSlant', { angle: formatNumber(slantAngle(f), 1), x: formatNumber(f.at[0], 1), y: formatNumber(f.at[1], 1) })
    : f.type === 'plane'
    ? t(f.axis === 'x' ? 'drawingUi.featurePlaneX' : 'drawingUi.featurePlaneY', { value: formatNumber(f.coord, 2) })
    : f.type === 'torus'
    ? // a fillet is always an R of the tube, wherever on the arc it was pointed at
      t('drawingUi.featureFillet', { size: formatNumber(f.radius, 2), x: formatNumber(f.at[0], 2), y: formatNumber(f.at[1], 2) })
    : t(f.full ? (f.convex ? 'drawingUi.featureCylinder' : 'drawingUi.featureHole') : 'drawingUi.featureArc', {
        size: formatNumber(f.full ? 2 * f.radius : f.radius, 2),
        x: formatNumber(f.centre[0], 2),
        y: formatNumber(f.centre[1], 2),
      });

/**
 * A number box that commits on Enter or when it loses focus. `validate` (ADR 0150) is asked first: when it answers with a reason, nothing is sent, the box is
 * marked and the reason shown. Whatever the reason — a guard here or a command that refused — the box then says what the document says, so a frame never holds
 * a number that is not drawn.
 */
export function NumberBox({ value, onCommit, field, validate, disabled }: { disabled?: boolean; value: number; onCommit: (v: number) => void; field: string; validate?: (v: number) => string | null }) {
  const [text, setText] = useState(String(value));
  const [shown, setShown] = useState(value);
  const [reason, setReason] = useState<string | null>(null);
  const [sent, setSent] = useState<number | null>(null);
  if (value !== shown) {
    setShown(value);
    setText(String(value));
    setReason(null);
  }
  const commit = () => {
    if (disabled) return;
    const v = Number(text);
    if (text.trim() === '' || !Number.isFinite(v)) {
      setText(String(value));
      return;
    }
    const problem = validate?.(v);
    if (problem) {
      setReason(problem);
      return;
    }
    setReason(null);
    if (v === value) return;
    setSent(value);
    onCommit(v);
  };
  useEffect(() => {
    if (sent === null) return;
    if (value === sent) setText(String(value));
    setSent(null);
  }, [sent, value]);
  return (
    <>
      <input disabled={disabled}
        data-field={field}
        inputMode="decimal"
        className={reason ? 'invalid' : undefined}
        aria-invalid={reason ? 'true' : undefined}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            commit();
          }
          e.stopPropagation();
        }}
      />
      {reason && (
        <span className="error-text" data-field-reason={field} role="alert">
          {reason}
        </span>
      )}
    </>
  );
}

/** What a dimension without its own tolerance takes from the unspecified tolerances (ADR 0299), in a line: 「未註公差 ±0.1（.XX）」 or why it has none. */
function effectiveToleranceText(tol: EffectiveTolerance, unit: 'mm' | 'in'): string {
  if (tol.status === 'general') {
    const pm = tol.angle ? `±${formatNumber(tol.plusMinus, 4)}°` : `±${lengthNumber(tol.plusMinus, 4, unit)}`;
    return t('drawingUi.genTol.effective', { pm, basis: tol.basis }) + (tol.dropped ? ` ${t('drawingUi.genTol.dropped', { n: String(tol.dropped) })}` : '');
  }
  if (tol.status === 'missing') return t(`drawingUi.genTol.missing.${tol.reason}`, { written: tol.written ?? '', places: String(tol.places ?? 0), row: placesLabel(tol.places ?? 0) });
  if (tol.status === 'notApplicable') return t(`drawingUi.genTol.na.${tol.reason}`);
  return '';
}

const toleranceKind = (tol: DimensionTolerance | undefined) => tol?.type === 'bilateral' && tol.upper !== -tol.lower ? 'asymmetric' : tol?.type ?? 'none';

/**
 * The dimensions of the selected view (C16.4): all of them at once (overall size, holes, where the holes are), one between two elements or of one circle, and
 * what is written on each (reference, tolerance), where it is drawn, and deleting it. Every change is a command on the document.
 */
export function DimensionPanel() {
  const drw = useStore((s) => s.drw)!;
  const d = store.drawingStore!;
  const curPage = page(drw.doc, drw.activePageIndex ?? 0);
  const view = curPage.views.find((v) => v.id === drw.selected);
  const [opts, setOpts] = useState({ overall: true, holes: true, positions: false, callouts: true, ordinate: false });
  const [a, setA] = useState(0);
  const [b, setB] = useState(1);
  const [orientation, setOrientation] = useState<DimensionOrientation>('horizontal');
  const [round, setRound] = useState(0);
  const [pcd, setPcd] = useState(0);
  const [threadIndex, setThreadIndex] = useState(0);
  const [sketchCircleIndex, setSketchCircleIndex] = useState(0);
  // the dimension chosen is the document's state: it is chosen on the sheet as well
  const selected = drw.dimension;
  const setSelected = (id: string | null) => d.selectDimension(id);
  const features = view ? (drw.features.get(view.id) ?? null) : null;
  const planes = (features ?? []).filter((f): f is Extract<Pickable, { type: 'plane' }> => f.type === 'plane');
  const slants = (features ?? []).filter((f): f is Extract<Pickable, { type: 'slant' }> => f.type === 'slant');
  const circles = (features ?? []).filter((f): f is Extract<Pickable, { type: 'circle' }> => f.type === 'circle');
  const threadAxes = (features ?? []).filter((f): f is Extract<ViewFeature, { type: 'axis' }> => f.type === 'axis' && !!(f.thread || f.hole?.thread));
  const linearPick = [...planes, ...circles];
  /** What an angle can be between: the planes seen edge-on, the ones square to x and y and the slanted ones. */
  const anglePick = [...planes, ...slants];
  const [ang1, setAng1] = useState(0);
  const [ang2, setAng2] = useState(1);
  const mine = view ? curPage.dimensions.filter((x) => x.view === view.id) : [];
  // the bolt circles of the view (ADR 0279), each with the hole a PCD dimension of it names, and whether it has one already
  const pitchChoices = boltCircles(features ?? []).flatMap((b) => {
    const names = new Set(b.members.flatMap((m) => m.names));
    const hole = circles.find((f) => names.has(f.ref.name) && (f.ref.kind === 'face' || f.ref.kind === 'edge'));
    return hole ? [{ b, ref: hole.ref, done: mine.some((x) => x.kind === 'diameter' && x.pitch && names.has(x.ref.name)) }] : [];
  });
  const pitched = pitchChoices[Math.min(pcd, pitchChoices.length - 1)];
  const outcomes = d.scene().dimensions;
  const overlapping = overlappingDimensions(d.scene().scene.items, new Set(mine.map((x) => x.id)));
  // the dimensions chosen (on any view): with more than one, the panel changes them all at once instead of showing one
  const chosenIds = drw.selection.filter((x) => x.kind === 'dimension').map((x) => x.id);
  const chosenDims = curPage.dimensions.filter((x) => chosenIds.includes(x.id));
  const batch = chosenDims.length > 1;
  const current = batch ? null : (mine.find((x) => x.id === selected) ?? null);
  const currentOutcome = current ? outcomes.get(current.id) : undefined;
  const measuredChamfer = currentOutcome && !('error' in currentOutcome) ? currentOutcome.chamfer : undefined;
  // Where the line of a linear dimension is put when it is drawn on the view (ADR 0227): the place of what it measures along the axis the dimension is square
  // to (the y of a horizontal dimension, the x of a vertical one), in the view's own millimetres.
  const placeOnView = (() => {
    if (!current || current.kind !== 'linear' || !currentOutcome || 'error' in currentOutcome || currentOutcome.handle?.kind !== 'linear') return 0;
    const h = currentOutcome.handle;
    const [ax, ay] = toView(h.placed, h.a);
    return current.orientation === 'horizontal' ? ay : ax;
  })();
  const linkedChamfer = current?.kind === 'chamfer' && (current.coneSide !== undefined || current.straightEdge === true);
  const nonEqualLinkedChamfer = linkedChamfer && measuredChamfer && Math.abs(measuredChamfer.angle - 45) > 1e-6;
  // the numbers of a tolerance are typed and shown in the unit of the sheet; the document holds millimetres
  const perUnit = curPage.sheet.unit === 'in' ? MM_PER_INCH : 1;
  const rawAxes = view ? axesOf(allViews(drw.doc), curPage.sheet.projection, view) : null;
  const axes = rawAxes ? normalizedViewAxes(rawAxes) : null;
  const dot3 = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
  const sketchChoices = view && axes ? (drw.sketchCircles.get(view.id) ?? []).flatMap<{ circle: DrawingSketchCircle; orientation: DimensionOrientation | 'round' }>(circle => {
    const normal = circle.facts.dir;
    if (!normal) return [];
    const facing = Math.abs(dot3(normal, axes.dir));
    if (facing >= 1 - 1e-6) return [{ circle, orientation: 'round' as const }];
    if (facing > 1e-6) return [];
    const x = dot3(normal, rightOf(axes)), y = dot3(normal, sheetUp(axes));
    const orientation: DimensionOrientation = Math.abs(y) < 1e-6 ? 'vertical' : Math.abs(x) < 1e-6 ? 'horizontal' : 'aligned';
    return [{ circle, orientation }];
  }) : [];
  const shownTol = (mm: number) => Math.round((mm / perUnit) * 1e6) / 1e6;
  const textOf = (x: Dimension) => {
    const o = outcomes.get(x.id);
    return o ? ('error' in o ? '⚠ ' + o.error : o.text) : '…';
  };
  return (
    <>
      <div className="pm-row">
        <button
          className={`pm-button${drw.tool?.kind === 'dimension' ? ' active' : ''}`}
          data-action="toolDimension"
          title={t('drawingUi.hint.dimension0')}
          onClick={() => d.setTool(drw.tool?.kind === 'dimension' ? null : { kind: 'dimension', picks: [] })}
        >
          {t('drawingUi.toolDimension')}
        </button>
        <button
          className={`pm-button${drw.tool?.kind === 'ordinate' ? ' active' : ''}`}
          data-action="toolOrdinate"
          title={t('drawingUi.hint.ordinate0')}
          onClick={() => d.setTool(drw.tool?.kind === 'ordinate' ? null : { kind: 'ordinate', picks: [] })}
        >
          {t('drawingUi.toolOrdinate')}
        </button>
      </div>
      {view && threadAxes.length > 0 && (
        <div className="pm-row">
          <select data-field="threadLeaderFace" value={Math.min(threadIndex, threadAxes.length - 1)} onChange={e => setThreadIndex(Number(e.target.value))}>
            {threadAxes.map((f, i) => <option key={i} value={i}>{f.thread?.designation ?? f.hole?.thread?.size ?? f.ref.name}</option>)}
          </select>
          <button className="pm-button" data-action="addThreadLeader" onClick={() => d.addThreadLeader(view.id, threadAxes[Math.min(threadIndex, threadAxes.length - 1)]!.ref)}>{t('drawingUi.threadLeader')}</button>
        </div>
      )}
      {/* dimensions are put where they are wanted, one at a time, as SolidWorks's Smart Dimension does; nothing is dimensioned unless asked */}
      <p className="muted">{t('drawingUi.dimOnDemand')}</p>
      {!view && <p className="muted">{t('drawingUi.dimSelectView')}</p>}
      {view && (
        <>
          {features && features.length === 0 && <p className="muted">{t('drawingUi.dimNoFeatures')}</p>}
          <details className="pm-details" data-group="autoDims">
          <summary>{t('drawingUi.dimFromModel')}</summary>
          {(['overall', 'holes', 'callouts', 'positions', 'ordinate'] as const).map((k) => (
            <label key={k} className="pm-row checkbox">
              <input type="checkbox" data-field={`auto-${k}`} checked={opts[k]} onChange={(e) => setOpts({ ...opts, [k]: e.target.checked })} />
              <span>{t(`drawingUi.dimAuto.${k}`)}</span>
            </label>
          ))}
          <div className="pm-row">
            <button
              className="pm-button"
              data-action="autoDimension"
              disabled={!features}
              onClick={() => d.autoDimension(view.id, opts)}
            >
              {t('drawingUi.dimAutoButton')}
            </button>
          </div>
          </details>
          <div className="pm-row">
            <button className="pm-button" data-action="arrangeDimensions" disabled={mine.length === 0} title={t('drawingUi.arrangeTip')} onClick={() => {
              const n = d.arrangeDimensions(mine.map((x) => x.id));
              d.notifyInfo(n > 0 ? t('drawingUi.arranged', { n }) : t('drawingUi.arrangedNothing'));
            }}>
              {t('drawingUi.arrange')}
            </button>
          </div>
          {overlapping > 0 && (
            <p className="warning-text" data-field="overlap">
              {t('drawingUi.dimOverlap', { n: overlapping })}
            </p>
          )}
          <details className="pm-details" data-group="dimByList">
          <summary>{t('drawingUi.dimByList')}</summary>
          {linearPick.length >= 2 && (
            <div className="pm-row">
              <select data-field="dimA" value={Math.min(a, linearPick.length - 1)} onChange={(e) => setA(Number(e.target.value))}>
                {linearPick.map((f, i) => (
                  <option key={i} value={i}>
                    {featureLabel(f)}
                  </option>
                ))}
              </select>
              <select data-field="dimB" value={Math.min(b, linearPick.length - 1)} onChange={(e) => setB(Number(e.target.value))}>
                {linearPick.map((f, i) => (
                  <option key={i} value={i}>
                    {featureLabel(f)}
                  </option>
                ))}
              </select>
              <select data-field="dimOrientation" value={orientation} onChange={(e) => setOrientation(e.target.value as DimensionOrientation)}>
                <option value="horizontal">{t('drawingUi.dimHorizontal')}</option>
                <option value="vertical">{t('drawingUi.dimVertical')}</option>
                <option value="aligned">{t('drawingUi.dimAligned')}</option>
              </select>
              <button
                className="pm-button"
                data-action="addLinear"
                onClick={() => d.addLinear(view.id, linearPick[Math.min(a, linearPick.length - 1)]!.ref, linearPick[Math.min(b, linearPick.length - 1)]!.ref, orientation)}
              >
                {t('drawingUi.dimLinear')}
              </button>
            </div>
          )}
          {anglePick.length >= 2 && (
            <div className="pm-row">
              <select data-field="angA" value={Math.min(ang1, anglePick.length - 1)} onChange={(e) => setAng1(Number(e.target.value))}>
                {anglePick.map((f, i) => (
                  <option key={i} value={i}>
                    {featureLabel(f)}
                  </option>
                ))}
              </select>
              <select data-field="angB" value={Math.min(ang2, anglePick.length - 1)} onChange={(e) => setAng2(Number(e.target.value))}>
                {anglePick.map((f, i) => (
                  <option key={i} value={i}>
                    {featureLabel(f)}
                  </option>
                ))}
              </select>
              <button
                className="pm-button"
                data-action="addAngle"
                onClick={() => d.addAngle(view.id, anglePick[Math.min(ang1, anglePick.length - 1)]!.ref, anglePick[Math.min(ang2, anglePick.length - 1)]!.ref)}
              >
                {t('drawingUi.dimAngleButton')}
              </button>
            </div>
          )}
          {circles.length > 0 && (
            <div className="pm-row">
              <select data-field="dimRound" value={Math.min(round, circles.length - 1)} onChange={(e) => setRound(Number(e.target.value))}>
                {circles.map((f, i) => (
                  <option key={i} value={i}>
                    {featureLabel(f)}
                  </option>
                ))}
              </select>
              <button className="pm-button" data-action="addDiameter" onClick={() => d.addRound(view.id, 'diameter', circles[Math.min(round, circles.length - 1)]!.ref)}>
                {t('drawingUi.dimDiameter')}
              </button>
              <button className="pm-button" data-action="addRadius" onClick={() => d.addRound(view.id, 'radius', circles[Math.min(round, circles.length - 1)]!.ref)}>
                {t('drawingUi.dimRadius')}
              </button>
            </div>
          )}
          {pitched && (
            <>
              <div className="pm-row">
                <select data-field="dimPitch" value={Math.min(pcd, pitchChoices.length - 1)} onChange={(e) => setPcd(Number(e.target.value))}>
                  {pitchChoices.map(({ b }, i) => (
                    <option key={i} value={i}>
                      {t('drawingUi.boltCircle', {
                        pcd: formatNumber((2 * b.radius) / perUnit, 4),
                        n: b.members.length,
                        hole: formatNumber((2 * b.hole) / perUnit, 4),
                        x: formatNumber(b.centre[0] / perUnit, 2),
                        y: formatNumber(b.centre[1] / perUnit, 2),
                      })}
                    </option>
                  ))}
                </select>
              </div>
              {/* on its own line: beside the list it fell outside the sidebar */}
              <div className="pm-row">
                <button className="pm-button" data-action="addPitch" disabled={pitched.done} onClick={() => d.addPitch(view.id, pitched.ref)}>
                  {t('drawingUi.dimPitch')}
                </button>
              </div>
              <p className="muted" data-field="dimPitchHelp" style={{ maxWidth: 240 }}>{t(pitched.b.onCentreLine ? 'drawingUi.pitchHelp' : 'drawingUi.pitchNeedsAngle')}</p>
            </>
          )}
          </details>
          {sketchChoices.length > 0 && (
            <details className="pm-details" data-group="sketchDiameter">
              <summary>{t('drawingUi.sketchDiameter')}</summary>
              <p className="muted">{t('drawingUi.sketchDiameterHelp')}</p>
              <div className="pm-row">
                <select data-field="sketchDiameter" value={Math.min(sketchCircleIndex, sketchChoices.length - 1)} onChange={e => setSketchCircleIndex(Number(e.target.value))}>
                  {sketchChoices.map(({ circle }, i) => <option key={circle.ref.name} value={i}>{circle.sketchName} · {circle.ref.name.split(':')[1]} · Ø{formatNumber(2 * circle.facts.radius! / perUnit, 4)}</option>)}
                </select>
                <button className="pm-button" data-action="addSketchDiameter" onClick={() => {
                  const { circle, orientation } = sketchChoices[Math.min(sketchCircleIndex, sketchChoices.length - 1)]!;
                  const ref = circle.ref;
                  if (orientation === 'round') d.addDimension(view.id, { kind: 'diameter', ref, angle: 45 });
                  else d.addDimension(view.id, { kind: 'linear', a: { ...ref, point: 'sketchNegative' }, b: { ...ref, point: 'sketchPositive' }, orientation, offset: orientation === 'horizontal' ? -10 : 10, prefix: 'Ø' });
                }}>{t('drawingUi.dimDiameter')}</button>
              </div>
            </details>
          )}
          <ul className="selection-box drawing-views" data-field="dimensions">
            {mine.map((x) => (
              <li key={x.id} className={chosenIds.includes(x.id) ? 'selected' : ''} onClick={(e) => (e.ctrlKey || e.metaKey ? d.pick([{ kind: 'dimension', id: x.id }], 'toggle') : setSelected(x.id))} data-dimension={x.id}>
                <span className="name">{textOf(x)}</span>
                <button title={t('drawingUi.dimDelete')} onClick={(e) => (e.stopPropagation(), d.deleteDimensions([x.id]))}>
                  ✕
                </button>
              </li>
            ))}
          </ul>
          {batch && <BatchDimensions dims={chosenDims} perUnit={perUnit} />}
          {current && (
            <>
              <ColorRow
                field="dimColor"
                value={current.style?.color ?? baseDimStyle(curPage.sheet)?.color ?? '#000000'}
                canReset={current.style?.color !== undefined}
                onChange={(color) => d.setDimension(current.id, { style: { ...current.style, color } })}
                onReset={() => {
                  const rest: DimStyle = { ...current.style };
                  delete rest.color;
                  d.setDimension(current.id, { style: Object.keys(rest).length > 0 ? rest : null });
                }}
              />
              {(() => {
                const from = d.dimensionSource(current);
                if (!from) return null;
                const text = from === 'gone' ? t('drawingUi.dimSourceGone') : current.kind === 'linear' && current.source && !current.source.constraint ? t('drawingUi.dimSourceDepth', { name: from.name }) : t('drawingUi.dimSourceSketch', { name: from.name, label: from.label ?? '' });
                return (
                  <p className="hint" data-field="dimSource">
                    {t('drawingUi.dimSource', { source: text })}
                  </p>
                );
              })()}
              <label className="pm-row checkbox">
                <input type="checkbox" data-field="dimReference" checked={!!current.reference} onChange={(e) => d.setDimension(current.id, { reference: e.target.checked })} />
                <span>{t('drawingUi.dimReference')}</span>
              </label>
              {((current.kind === 'diameter' && !current.threadLeader && !current.pitch) || current.kind === 'radius') && (
                <label className="pm-row">
                  <span>{t('drawingUi.dimDisplayKind')}</span>
                  <select data-field="dimDisplayKind" value={current.kind} onChange={(e) => d.setDimension(current.id, { kind: e.target.value as 'diameter' | 'radius' })}>
                    <option value="diameter">{t('drawingUi.dimDisplayDiameter')}</option>
                    <option value="radius">{t('drawingUi.dimDisplayRadius')}</option>
                  </select>
                </label>
              )}
              {current.kind === 'diameter' && !current.threadLeader && !current.pitch && (
                <label className="pm-row checkbox">
                  <input type="checkbox" data-field="dimCallout" checked={!!current.callout} onChange={(e) => d.setDimension(current.id, { callout: e.target.checked })} />
                  <span>{t('drawingUi.dimCallout')}</span>
                </label>
              )}
              {current.kind === 'diameter' && current.callout && (
                <label className="pm-row">
                  <span>{t('drawingUi.dimCalloutStyle')}</span>
                  <select data-field="dimCalloutStyle" value={current.calloutStyle ?? ''} onChange={(e) => d.setDimension(current.id, { calloutStyle: e.target.value === '' ? null : e.target.value as 'text' | 'symbols' })}>
                    <option value="">{t('drawingUi.calloutInherit')}</option>
                    <option value="text">{t('drawingUi.dimCalloutText')}</option>
                    <option value="symbols">{t('drawingUi.dimCalloutSymbols')}</option>
                  </select>
                </label>
              )}
              {current.kind === 'diameter' && current.callout && (
                <DrawingTextWidthField field="calloutWrapWidth" value={current.wrapWidth} onCommit={(wrapWidth) => d.setDimension(current.id, { wrapWidth })} />
              )}
              {current.kind === 'linear' ? (
                <>
                  {current.orientation !== 'aligned' && (
                    <label className="pm-row checkbox">
                      <input type="checkbox" data-field="dimOnView" checked={current.insideAt !== undefined} onChange={(e) => d.setDimension(current.id, { insideAt: e.target.checked ? placeOnView : null })} />
                      <span>{t('drawingUi.dimOnView')}</span>
                    </label>
                  )}
                  {current.insideAt !== undefined ? (
                    <label className="pm-row">
                      <span>{t('drawingUi.dimOnViewAt')}</span>
                      <NumberBox field="dimOnViewAt" value={current.insideAt} onCommit={(v) => d.setDimension(current.id, { insideAt: v })} />
                    </label>
                  ) : (
                    <label className="pm-row">
                      <span>{t('drawingUi.dimOffset')}</span>
                      <NumberBox field="dimOffset" value={current.offset} onCommit={(v) => d.setDimension(current.id, { offset: v })} />
                    </label>
                  )}
                  {isSideDiameter(current) && (
                    <label className="pm-row">
                      <span>{t('drawingUi.dimCount')}</span>
                      <NumberBox field="dimCount" value={current.count ?? 1} onCommit={(v) => Number.isInteger(v) && v >= 1 && d.setDimension(current.id, { count: v >= 2 ? v : null })} />
                    </label>
                  )}
                </>
              ) : current.kind === 'angle' ? (
                <>
                  <label className="pm-row checkbox">
                    <input type="checkbox" data-field="dimAngleLeader" checked={current.leader !== undefined} onChange={(e) => d.setDimension(current.id, { leader: e.target.checked ? 8 : null })} />
                    <span>{t('drawingUi.dimAngleLeader')}</span>
                  </label>
                  {current.leader !== undefined ? (
                    <label className="pm-row">
                      <span>{t('drawingUi.dimLeader')}</span>
                      <NumberBox field="dimAngleLeaderLength" value={current.leader} onCommit={(v) => v > 0 && d.setDimension(current.id, { leader: v })} />
                    </label>
                  ) : (
                    <label className="pm-row">
                      <span>{t('drawingUi.dimArc')}</span>
                      <NumberBox field="dimArc" value={current.arc} onCommit={(v) => v > 0 && d.setDimension(current.id, { arc: v })} />
                    </label>
                  )}
                  <label className="pm-row checkbox">
                    <input type="checkbox" data-field="dimSupplementary" checked={!!current.supplementary} onChange={(e) => d.setDimension(current.id, { supplementary: e.target.checked })} />
                    <span>{t('drawingUi.dimSupplementary')}</span>
                  </label>
                  <label className="pm-row">
                    <span>{t('drawingUi.dimCount')}</span>
                    <NumberBox field="dimCount" value={current.count ?? 1} onCommit={(v) => Number.isInteger(v) && v >= 1 && d.setDimension(current.id, { count: v >= 2 ? v : null })} />
                  </label>
                </>
              ) : current.kind === 'ordinate' ? (
                <label className="pm-row">
                  <span>{t('drawingUi.dimOffset')}</span>
                  <NumberBox field="dimOffset" value={current.offset} onCommit={(v) => v !== 0 && d.setDimension(current.id, { offset: v })} />
                </label>
              ) : current.kind === 'chamfer' ? (
                <>
                  <label className="pm-row">
                    <span>{t('drawingUi.dimChamferFormat')}</span>
                    <select data-field="dimChamferFormat" value={nonEqualLinkedChamfer ? 'distanceAngle' : current.chamferFormat ?? 'c'} onChange={(e) => d.setDimension(current.id, { chamferFormat: e.target.value as 'c' | 'distanceAngle' })}>
                      <option value="c" disabled={!!nonEqualLinkedChamfer}>{t('drawingUi.dimChamferC')}</option>
                      <option value="distanceAngle">{t('drawingUi.dimChamferAngle')}</option>
                    </select>
                  </label>
                  <label className="pm-row">
                    <span>{t('drawingUi.dimChamferSize')}</span>
                    <NumberBox field="dimChamferSize" disabled={linkedChamfer} value={linkedChamfer ? measuredChamfer?.size ?? current.size : current.size} onCommit={(v) => v > 0 && d.setDimension(current.id, { size: v })} />
                  </label>
                  <label className="pm-row">
                    <span>{t('drawingUi.dimChamferAngleVal')}</span>
                    <NumberBox field="dimChamferAngleVal" disabled={linkedChamfer} value={linkedChamfer ? measuredChamfer?.angle ?? current.chamferAngle ?? 45 : current.chamferAngle ?? 45} onCommit={(v) => v > 0 && v < 90 && d.setDimension(current.id, { chamferAngle: v })} />
                  </label>
                  <label className="pm-row">
                    <span>{t('drawingUi.dimAngle')}</span>
                    <NumberBox field="dimAngle" value={current.angle} onCommit={(v) => d.setDimension(current.id, { angle: v })} />
                  </label>
                  <label className="pm-row">
                    <span>{t('drawingUi.dimCount')}</span>
                    <NumberBox field="dimCount" value={current.count ?? 1} onCommit={(v) => d.setDimension(current.id, { count: v >= 2 ? Math.round(v) : null })} />
                  </label>
                </>
              ) : (
                <>
                  <label className="pm-row">
                    <span>{t('drawingUi.dimAngle')}</span>
                    <NumberBox field="dimAngle" value={current.angle} onCommit={(v) => d.setDimension(current.id, { angle: v })} />
                  </label>
                  {!(current.kind === 'diameter' && current.pitch) && (
                    <label className="pm-row">
                      <span>{t('drawingUi.dimCount')}</span>
                      <NumberBox field="dimCount" value={current.count ?? 1} onCommit={(v) => d.setDimension(current.id, { count: v >= 2 ? Math.round(v) : null })} />
                    </label>
                  )}
                </>
              )}
              <label className="pm-row">
                <span>{t('drawingUi.dimPrecision')}</span>
                <select data-field="dimPrecision" value={current.precision === undefined ? '' : String(current.precision)} onChange={(e) => d.setDimension(current.id, { precision: e.target.value === '' ? null : Number(e.target.value) })}>
                  <option value="">{t('drawingUi.dimPrecisionAuto')}</option>
                  {[0, 1, 2, 3, 4].map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <label className="pm-row">
                <span>{t('drawingUi.dimTrailingZeros')}</span>
                <select
                  data-field="dimTrailingZeros"
                  value={current.trailingZeros === undefined ? '' : current.trailingZeros ? 'true' : 'false'}
                  onChange={(e) => d.setDimension(current.id, { trailingZeros: e.target.value === '' ? null : e.target.value === 'true' })}
                >
                  <option value="">{t('drawingUi.dimTrailingZerosAuto')}</option>
                  <option value="true">{t('drawingUi.dimTrailingZerosKeep')}</option>
                  <option value="false">{t('drawingUi.dimTrailingZerosTrim')}</option>
                </select>
              </label>
              <label className="pm-row">
                <span>{t('drawingUi.dimPrefix')}</span>
                <TextField field="dimPrefix" value={current.prefix ?? ''} onCommit={(v) => d.setDimension(current.id, { prefix: v })} />
                {current.kind === 'linear' && <button type="button" data-action="dimDiameterPrefix" title={t('drawingUi.dimDiameterPrefix')} aria-label={t('drawingUi.dimDiameterPrefix')} onClick={() => d.setDimension(current.id, { prefix: current.prefix?.includes('Ø') ? current.prefix : `Ø${current.prefix ?? ''}` })}>Ø</button>}
              </label>
              <label className="pm-row">
                <span>{t('drawingUi.dimSuffix')}</span>
                <TextField field="dimSuffix" value={current.suffix ?? ''} onCommit={(v) => d.setDimension(current.id, { suffix: v })} />
              </label>
              {current.modelWords?.map((w) => {
                const callouts = d.calloutsOf(current.view);
                const now = callouts?.find((c) => c.key === w.key);
                const gone = callouts !== null && !now;
                return (
                  <div key={w.key} className={`pm-row${gone ? ' warning-text' : ''}`} data-field="modelWords">
                    <span>{gone ? t('drawingUi.modelWordsGone') : t('drawingUi.modelWords', { text: now ? withLocale(curPage.sheet.language ?? getLocale(), () => calloutText(now)) : w.text })}</span>
                    <button className="pm-button" data-action="removeModelWords" title={t('drawingUi.modelWordsRemove')} aria-label={t('drawingUi.modelWordsRemove')} onClick={() => d.setDimension(current.id, { modelWords: current.modelWords!.filter((x) => x.key !== w.key) })}>
                      ×
                    </button>
                  </div>
                );
              })}
              {!(current.kind === 'diameter' && current.threadLeader) && <label className="pm-row" title={t('drawingUi.dimTextTip')}>
                <span>{t('drawingUi.dimText')}</span>
                <TextField field="dimText" value={current.text ?? ''} multiline={current.kind === 'diameter' && !!current.callout} onCommit={(v) => d.setDimension(current.id, { text: v })} />
              </label>}
              {(current.kind === 'linear' || current.kind === 'angle') && (
                <label className="pm-row">
                  <span>{t('drawingUi.dimSlide')}</span>
                  <NumberBox field="dimSlide" value={current.slide ?? 0} onCommit={(v) => d.setDimension(current.id, { slide: v })} />
                </label>
              )}
              {current.kind !== 'ordinate' && (
                <>
                  <label className="pm-row" title={t('drawingUi.dimTextOffsetTip')}>
                    <span>{t('drawingUi.dimTextOffsetX')}</span>
                    <NumberBox field="dimTextOffsetX" value={current.textOffset?.[0] ?? 0} onCommit={(v) => d.setDimension(current.id, { textOffset: [v, current.textOffset?.[1] ?? 0] })} />
                  </label>
                  <label className="pm-row" title={t('drawingUi.dimTextOffsetTip')}>
                    <span>{t('drawingUi.dimTextOffsetY')}</span>
                    <NumberBox field="dimTextOffsetY" value={current.textOffset?.[1] ?? 0} onCommit={(v) => d.setDimension(current.id, { textOffset: [current.textOffset?.[0] ?? 0, v] })} />
                  </label>
                </>
              )}
              {(current.kind === 'diameter' || current.kind === 'radius' || current.kind === 'chamfer') && (
                <label className="pm-row">
                  <span>{t('drawingUi.dimLeader')}</span>
                  <NumberBox field="dimLeader" value={current.leader ?? 8} onCommit={(v) => v > 0 && d.setDimension(current.id, { leader: v })} />
                </label>
              )}
              {!current.tolerance && curPage.sheet.generalTolerance && currentOutcome && !('error' in currentOutcome) && (
                <div className="sw-message" data-field="dimEffectiveTolerance">
                  {effectiveTolerances(current, currentOutcome, curPage.sheet.generalTolerance, curPage.sheet.unit ?? 'mm', current.trailingZeros ?? resolveDimStyle(curPage.sheet.dimStyle).trailingZeros, (() => {
                    const els = drw.elements.get(current.id);
                    return els && 'elements' in els ? els.elements : [];
                  })())
                    .map(({ tolerance }) => effectiveToleranceText(tolerance, curPage.sheet.unit ?? 'mm'))
                    .filter((s, i, all) => all.indexOf(s) === i)
                    .join(' / ')}
                </div>
              )}
              <label className="pm-row">
                <span>{t('drawingUi.dimTolerance')}</span>
                <select
                  data-field="dimToleranceType"
                  value={toleranceKind(current.tolerance)}
                  onChange={(e) => {
                    const kind = e.target.value;
                    d.setDimension(current.id, {
                      tolerance:
                        (kind === 'bilateral' || kind === 'asymmetric')
                          ? { type: 'bilateral', upper: 0.05, lower: kind === 'asymmetric' ? -0.02 : -0.05 }
                          : kind === 'fit'
                          ? { type: 'fit', fit: current.kind === 'linear' ? 'h7' : 'H7' }
                          : kind === 'max'
                          ? { type: 'max' }
                          : kind === 'min'
                          ? { type: 'min' }
                          : null,
                    });
                  }}
                >
                  <option value="none">{t('drawingUi.dimTolNone')}</option>
                  <option value="bilateral">{t('drawingUi.dimTolBilateral')}</option>
                  <option value="asymmetric">{t('drawingUi.dimTolAsymmetric')}</option>
                  <option value="max">{t('drawingUi.dimTolMax')}</option>
                  <option value="min">{t('drawingUi.dimTolMin')}</option>
                  {/* an angle or chamfer has no size for an ISO 286 fit to come from */}
                  {current.kind !== 'angle' && current.kind !== 'chamfer' && <option value="fit">{t('drawingUi.dimTolFit')}</option>}
                </select>
              </label>
              {current.tolerance?.type === 'bilateral' && (
                <>
                  <p className="pm-hint">{t('drawingUi.dimTolDeviationHint')}</p>
                  <label className="pm-row">
                    <span>{t('drawingUi.dimUpper')}</span>
                    <NumberBox field="dimUpper" value={shownTol(current.tolerance.upper)} onCommit={(v) => d.setDimension(current.id, { tolerance: { type: 'bilateral', upper: v * perUnit, lower: (current.tolerance as { lower: number }).lower } })} />
                  </label>
                  <label className="pm-row">
                    <span>{t('drawingUi.dimLower')}</span>
                    <NumberBox field="dimLower" value={shownTol(current.tolerance.lower)} onCommit={(v) => d.setDimension(current.id, { tolerance: { type: 'bilateral', upper: (current.tolerance as { upper: number }).upper, lower: v * perUnit } })} />
                  </label>
                </>
              )}
              {current.tolerance?.type === 'fit' && (
                <label className="pm-row">
                  <span>{t('drawingUi.dimFit')}</span>
                  <FitBox value={current.tolerance.fit} onCommit={(fit) => d.setDimension(current.id, { tolerance: { type: 'fit', fit } })} />
                </label>
              )}
              <OwnStyle style={current.style} sheet={baseDimStyle(curPage.sheet)} onChange={(style) => d.setDimension(current.id, { style })} />
            </>
          )}
        </>
      )}
    </>
  );
}

/**
 * A dimension's own style (ADR 0146), as SolidWorks lets a dimension's font and arrows differ from the document's: off, it is drawn in the drawing's style; on, it
 * starts as the drawing's and is changed field by field. Several dimensions chosen show their style when they all have the same one.
 */
function OwnStyle({ style, sheet, onChange }: { style: DimStyle | undefined; sheet: DimStyle | undefined; onChange: (style: DimStyle | null) => void }) {
  const base = resolveDimStyle(sheet);
  return (
    <>
      <label className="pm-row checkbox" title={t('drawingUi.dimStyleOwnTip')}>
        <input type="checkbox" data-field="dimStyleOwn" checked={style !== undefined} onChange={(e) => onChange(e.target.checked ? { ...base } : null)} />
        <span>{t('drawingUi.dimStyleOwn')}</span>
      </label>
      {style !== undefined && <DimStyleFields scope="dimension" value={style} base={base} onChange={onChange} />}
    </>
  );
}

/** What several values are when they are all the same, or undefined when they differ. */
function common<T>(values: readonly T[]): T | undefined {
  const first = JSON.stringify(values[0]);
  return values.every((v) => JSON.stringify(v) === first) ? values[0] : undefined;
}

/** A number box for several values: empty when they differ (and left alone until something is typed), committed on Enter or on leaving. */
function MixedNumber({ value, onCommit, field }: { value: number | undefined; onCommit: (v: number) => void; field: string }) {
  const shownText = value === undefined ? '' : String(value);
  const [text, setText] = useState(shownText);
  const [shown, setShown] = useState(shownText);
  if (shownText !== shown) {
    setShown(shownText);
    setText(shownText);
  }
  const commit = () => {
    const v = Number(text);
    if (text.trim() !== '' && Number.isFinite(v) && text !== shownText) onCommit(v);
    else setText(shownText);
  };
  return (
    <input
      data-field={field}
      inputMode="decimal"
      value={text}
      placeholder={value === undefined ? t('drawingUi.mixed') : undefined}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
        e.stopPropagation();
      }}
    />
  );
}

/**
 * Several dimensions chosen (D-I1a, ADR 0130): what they have in common is shown, and a change is made to all of them as one step. What differs between them is
 * shown as differing and is left as it is until it is changed. A change one of them refuses (a fit class on an angle) is refused for all, and said.
 */
function BatchDimensions({ dims, perUnit }: { dims: readonly Dimension[]; perUnit: number }) {
  const d = store.drawingStore!;
  const ids = dims.map((x) => x.id);
  const set = (patch: Parameters<typeof d.setDimensions>[1]) => d.setDimensions(ids, patch);
  const reference = common(dims.map((x) => !!x.reference));
  const precision = common(dims.map((x) => x.precision));
  const trailingZeros = common(dims.map((x) => x.trailingZeros));
  const trailingMixed = trailingZeros === undefined && dims.some((x) => x.trailingZeros !== undefined);
  const tolerance = common(dims.map((x) => x.tolerance ?? null));
  const kind = tolerance === undefined ? 'mixed' : toleranceKind(tolerance ?? undefined);
  const hasAngle = dims.some((x) => x.kind === 'angle');
  const shown = (mm: number) => Math.round((mm / perUnit) * 1e6) / 1e6;
  const upper = common(dims.map((x) => (x.tolerance?.type === 'bilateral' ? x.tolerance.upper : NaN)));
  const lower = common(dims.map((x) => (x.tolerance?.type === 'bilateral' ? x.tolerance.lower : NaN)));
  const fit = common(dims.map((x) => (x.tolerance?.type === 'fit' ? x.tolerance.fit : '')));
  return (
    <div data-group="dimBatch">
      <p className="muted" data-field="dimBatch">
        {t('drawingUi.dimBatch', { n: dims.length })}
      </p>
      <ColorRow
        field="dimBatchColor"
        value={common(dims.map((x) => x.style?.color ?? '#000000')) ?? '#000000'}
        canReset={dims.some((x) => x.style?.color !== undefined)}
        onChange={(color) => set({ style: { color } })}
        onReset={() => set({ style: null })}
      />
      <label className="pm-row checkbox">
        <input
          type="checkbox"
          data-field="batchReference"
          checked={reference === true}
          ref={(el) => {
            if (el) el.indeterminate = reference === undefined;
          }}
          onChange={(e) => set({ reference: e.target.checked })}
        />
        <span>{t('drawingUi.dimReference')}</span>
      </label>
      {dims.every((x) => (x.kind === 'diameter' && !x.pitch) || x.kind === 'radius') && (() => {
        const kinds = common(dims.map((x) => x.kind));
        return (
          <label className="pm-row">
            <span>{t('drawingUi.dimDisplayKind')}</span>
            <select data-field="batchDisplayKind" value={kinds ?? 'mixed'} onChange={(e) => e.target.value !== 'mixed' && set({ kind: e.target.value as 'diameter' | 'radius' })}>
              {kinds === undefined && <option value="mixed">{t('drawingUi.mixed')}</option>}
              <option value="diameter">{t('drawingUi.dimDisplayDiameter')}</option>
              <option value="radius">{t('drawingUi.dimDisplayRadius')}</option>
            </select>
          </label>
        );
      })()}
      <label className="pm-row">
        <span>{t('drawingUi.dimPrecision')}</span>
        <select data-field="batchPrecision" value={precision === undefined && dims.some((x) => x.precision !== undefined) ? 'mixed' : precision === undefined ? '' : String(precision)} onChange={(e) => e.target.value !== 'mixed' && set({ precision: e.target.value === '' ? null : Number(e.target.value) })}>
          {common(dims.map((x) => x.precision)) === undefined && dims.some((x) => x.precision !== undefined) && <option value="mixed">{t('drawingUi.mixed')}</option>}
          <option value="">{t('drawingUi.dimPrecisionAuto')}</option>
          {[0, 1, 2, 3, 4].map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label className="pm-row">
        <span>{t('drawingUi.dimTrailingZeros')}</span>
        <select
          data-field="batchTrailingZeros"
          value={trailingMixed ? 'mixed' : trailingZeros === undefined ? '' : trailingZeros ? 'true' : 'false'}
          onChange={(e) => e.target.value !== 'mixed' && set({ trailingZeros: e.target.value === '' ? null : e.target.value === 'true' })}
        >
          {trailingMixed && <option value="mixed">{t('drawingUi.mixed')}</option>}
          <option value="">{t('drawingUi.dimTrailingZerosAuto')}</option>
          <option value="true">{t('drawingUi.dimTrailingZerosKeep')}</option>
          <option value="false">{t('drawingUi.dimTrailingZerosTrim')}</option>
        </select>
      </label>
      <label className="pm-row">
        <span>{t('drawingUi.dimTolerance')}</span>
        <select
          data-field="batchToleranceType"
          value={kind}
          onChange={(e) => {
            const k = e.target.value;
            if (k === 'mixed') return;
            set({
              tolerance: k === 'bilateral' || k === 'asymmetric' ? { type: 'bilateral', upper: 0.05, lower: k === 'asymmetric' ? -0.02 : -0.05 } : k === 'fit' ? { type: 'fit', fit: 'H7' } : k === 'max' ? { type: 'max' } : k === 'min' ? { type: 'min' } : null,
            });
          }}
        >
          {kind === 'mixed' && <option value="mixed">{t('drawingUi.mixed')}</option>}
          <option value="none">{t('drawingUi.dimTolNone')}</option>
          <option value="bilateral">{t('drawingUi.dimTolBilateral')}</option>
          <option value="asymmetric">{t('drawingUi.dimTolAsymmetric')}</option>
          <option value="max">{t('drawingUi.dimTolMax')}</option>
          <option value="min">{t('drawingUi.dimTolMin')}</option>
          {/* an angle has no size for an ISO 286 fit to come from: with one among them the class is not offered at all, rather than refused afterwards */}
          {!hasAngle && <option value="fit">{t('drawingUi.dimTolFit')}</option>}
        </select>
      </label>
      {hasAngle && <p className="muted">{t('drawingUi.dimBatchNoFit')}</p>}
      {(kind === 'bilateral' || kind === 'asymmetric') && (
        <>
          <p className="pm-hint">{t('drawingUi.dimTolDeviationHint')}</p>
          <label className="pm-row">
            <span>{t('drawingUi.dimUpper')}</span>
            <MixedNumber field="batchUpper" value={upper === undefined || Number.isNaN(upper) ? undefined : shown(upper)} onCommit={(v) => d.setDimensionsEach(ids, (x) => (x.tolerance?.type === 'bilateral' ? { tolerance: { ...x.tolerance, upper: v * perUnit } } : null))} />
          </label>
          <label className="pm-row">
            <span>{t('drawingUi.dimLower')}</span>
            <MixedNumber field="batchLower" value={lower === undefined || Number.isNaN(lower) ? undefined : shown(lower)} onCommit={(v) => d.setDimensionsEach(ids, (x) => (x.tolerance?.type === 'bilateral' ? { tolerance: { ...x.tolerance, lower: v * perUnit } } : null))} />
          </label>
        </>
      )}
      {kind === 'fit' && (
        <label className="pm-row">
          <span>{t('drawingUi.dimFit')}</span>
          <FitBox value={fit ?? ''} onCommit={(f) => f && set({ tolerance: { type: 'fit', fit: f } })} />
        </label>
      )}
      {/* their own style: shown when they all have the same one (or none); set, it is set on all of them as one step */}
      <OwnStyle style={common(dims.map((x) => x.style)) ?? undefined} sheet={baseDimStyle(page(d.getState().doc, d.getState().activePageIndex ?? 0).sheet)} onChange={(style) => set({ style })} />
      <div className="pm-row wrap">
        <button className="pm-button" data-action="alignCollinear" title={t('drawingUi.alignCollinearTip')} onClick={() => d.alignCollinear(ids)}>
          {t('drawingUi.alignCollinear')}
        </button>
        <button className="pm-button" data-action="alignParallel" title={t('drawingUi.alignParallelTip')} onClick={() => d.arrangeDimensions(ids)}>
          {t('drawingUi.alignParallel')}
        </button>
      </div>
      <div className="pm-row">
        <button className="pm-button" data-action="batchDelete" onClick={() => d.deleteSelection()}>
          {t('drawingUi.selDelete')}
        </button>
      </div>
    </div>
  );
}

/** A text box committed on Enter or on leaving (an empty text takes what was written away). */
export function DrawingTextWidthField({ field, value, onCommit }: { field: string; value?: number; onCommit: (value: number | null) => void }) {
  return <label className="pm-row drawing-wrap-width">
    <span>{t('drawingUi.textWrapWidth')}</span>
    <NumberBox field={field} value={value ?? DRAWING_TEXT_WIDTH.default}
      validate={(width) => validDrawingTextWidth(width) ? null : t('drawing.badTextWidth', DRAWING_TEXT_WIDTH)}
      onCommit={(width) => onCommit(width === DRAWING_TEXT_WIDTH.default ? null : width)} />
  </label>;
}

function TextField({ value, onCommit, field, multiline }: { value: string; onCommit: (v: string) => void; field: string; multiline?: boolean }) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setText(value);
  }
  const commit = () => (text !== value ? onCommit(text) : undefined);
  if (multiline) return <textarea data-field={field} rows={3} value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.stopPropagation()} />;
  return (
    <input
      data-field={field}
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
          e.currentTarget.blur();
        }
        e.stopPropagation();
      }}
    />
  );
}

/** A text box for a tolerance class, committed on Enter or on leaving. */
function FitBox({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setText(value);
  }
  const commit = () => (text.trim() !== value ? onCommit(text.trim()) : undefined);
  return (
    <input
      data-field="dimFit"
      value={text}
      onChange={(e) => setText(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
        e.stopPropagation();
      }}
    />
  );
}
