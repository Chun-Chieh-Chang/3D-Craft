import { useEffect, useMemo, useRef, useState } from 'react';
import { Parameters, sketchAxisDir, type ChamferFeature, type Command, type FilletFeature, type RevolveCondition, type RevolveFeature } from '@3db/model';
import { t } from '@3db/i18n';
import type { ValueCorner, ValueCorners } from '@3db/regen';
import { store, useStore } from '../state/store';
import { along, chamferSecond, dragStep, draggedAlong, draggedChamferAngle, filletSection, filletSetback, nearestAngle, toStep, turnCircle, turned, type P2, type V3 } from '../state/valueHandle';

/** One handle: where it is for a value, how the pointer moves the value, and the command that writes it. */
interface Handle {
  /** `point-n` is the nth control point of a variable fillet. */
  name: 'radius' | 'distance' | 'second' | 'angle' | `point-${number}`;
  value: number;
  text: string;
  unit: 'mm' | '°';
  tip: string;
  /** Where it rests in the model for a value, and which way on the screen a larger value goes. */
  place(value: number): { at: V3; axis: P2 };
  /** Asked once when the button goes down, so that the drag goes by the camera of that moment. */
  start(): (delta: P2, last: number) => number;
  allowed(value: number): boolean;
  /** Said when the drag ends on a value that is not allowed. */
  refused: string;
  write(text: string, value: number): Command;
}
const PLAIN = /^\s*\d+(?:\.\d*)?(?:e[+-]?\d+)?\s*$/i;
const screen = (p: V3): P2 => { const q = store.viewer!.screenPoint(p); return [q[0]!, q[1]!]; };
/**
 * The projection as it is now, to be kept through a drag: the first change of the document can move the canvas (a scroll bar comes up beside it), and what
 * the pointer has moved must not be read against a picture that moved as well. The view is parallel, so four points say all of it.
 */
const frozen = (): ((p: V3) => P2) => {
  const [o, x, y, z] = ([[0, 0, 0], [1, 0, 0], [0, 1, 0], [0, 0, 1]] as V3[]).map(screen) as [P2, P2, P2, P2];
  return (p) => [0, 1].map((i) => o[i]! + (x[i]! - o[i]!) * p[0] + (y[i]! - o[i]!) * p[1] + (z[i]! - o[i]!) * p[2]) as P2;
};
/** What one unit along `dir` from `at` is on the screen. Seen end on it is nothing: up the screen then, at the true scale. */
const screenAxis = (at: V3, dir: V3): P2 => {
  const a = screen(at), b = screen(along(at, dir, 1)), axis: P2 = [b[0] - a[0], b[1] - a[1]];
  return Math.hypot(...axis) < 1e-3 ? [0, -Math.hypot(...dir) / store.viewer!.pixelSize()] : axis;
};
/** A handle on a straight line from the edge into a face: `reach` is how far along `into` one unit of the value goes. */
const lineHandle = (at: V3, into: V3, reach: number): Pick<Handle, 'place' | 'start'> => {
  const dir = along([0, 0, 0], into, reach);
  const place = (value: number) => { const p = along(at, dir, value); return { at: p, axis: screenAxis(p, dir) }; };
  return { place, start: () => { let from: number | null = null; let axis: P2 = [0, 0]; return (delta, last) => { if (from === null) { from = last; axis = place(last).axis; } return draggedAlong(from, delta, axis); }; } };
};

function OneHandle({ feature, handle, host, onDrag }: { feature: string; handle: Handle; host: DOMRect; onDrag(value: number | null): void }) {
  const [shown, setShown] = useState<number | null>(null);
  const [invalid, setInvalid] = useState(false);
  const cleanup = useRef<(() => void) | null>(null);
  useEffect(() => () => cleanup.current?.(), []);
  const direct = PLAIN.test(handle.text);
  const { at, axis } = handle.place(shown ?? handle.value);
  const p = screen(at), n = Math.hypot(...axis) || 1, back = (shown ?? handle.value) < 0 ? -1 : 1;
  const u = handle.unit === '°' ? [(axis[0] / n) * back, (axis[1] / n) * back] : [axis[0] / n, axis[1] / n];
  const down = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || !direct || cleanup.current) return;
    event.preventDefault();
    event.stopPropagation();
    const from: P2 = [event.clientX, event.clientY], track = handle.start(), first = handle;
    track([0, 0], first.value);
    let value = first.value, moved = false, bad = false, last = 0, timer: ReturnType<typeof setTimeout> | null = null;
    const alive = () => store.getState().editing?.featureId === feature;
    const apply = () => { timer = null; if (alive()) store.execute(first.write(String(Math.abs(value)), value)); };
    const stop = () => {
      if (store.cancelFeatureGesture === restore) store.cancelFeatureGesture = null;
      if (timer) clearTimeout(timer);
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', restoreOf, true);
      window.removeEventListener('keydown', key, true);
      cleanup.current = null;
      setShown(null);
      setInvalid(false);
      onDrag(null);
    };
    const restore = () => { stop(); if (moved && alive()) store.execute(first.write(first.text, first.value)); };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const delta: P2 = [e.clientX - from[0], e.clientY - from[1]];
      if (!moved && delta[0] === 0 && delta[1] === 0) return; // a press without a move writes nothing
      moved = true;
      try {
        value = track(delta, value);
        bad = !first.allowed(value);
      } catch { bad = true; }
      setInvalid(bad);
      if (bad) { if (timer) clearTimeout(timer); timer = null; return; }
      setShown(value);
      onDrag(value);
      const now = performance.now();
      if (now - last >= 70) { if (timer) clearTimeout(timer); apply(); last = now; }
      else timer ??= setTimeout(() => { last = performance.now(); apply(); }, 70 - (now - last));
    };
    const up = (e: PointerEvent) => {
      if (e.pointerId !== event.pointerId) return;
      move(e);
      if (bad) { restore(); store.notify(first.refused, 'error'); }
      else { if (moved) apply(); stop(); }
    };
    const restoreOf = (e: PointerEvent) => { if (e.pointerId === event.pointerId) restore(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); restore(); } };
    cleanup.current = stop;
    store.cancelFeatureGesture = restore;
    setShown(value);
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', restoreOf, true);
    window.addEventListener('keydown', key, true);
  };
  const [x, y] = u as P2;
  return (
    <div className="extrude-preview-handle" data-value-handle={handle.name} style={{ left: p[0] - host.left, top: p[1] - host.top }}>
      <svg width="140" height="140" viewBox="-70 -70 140 140" aria-hidden="true">
        <path d={`M0 0L${x * 56} ${y * 56}`} stroke="var(--accent)" strokeWidth="3" />
        <path d={`M${x * 56} ${y * 56}L${x * 43 - y * 6} ${y * 43 + x * 6}L${x * 43 + y * 6} ${y * 43 - x * 6}Z`} fill="var(--accent)" />
      </svg>
      <button type="button" data-action={`drag-feature-${handle.name}`} disabled={!direct} aria-invalid={invalid} title={direct ? handle.tip : t('valueHandle.expression')} onPointerDown={down} style={{ left: x * 38, top: y * 38 }}>
        {handle.name === 'radius' || handle.name.startsWith('point-') ? 'R' : ''}{Number((shown ?? handle.value).toFixed(6))}{handle.unit === '°' ? '°' : ' mm'}
      </button>
    </div>
  );
}

/** The outline a drag is heading for, drawn over the model: the cross-section of a round or a chamfer, or the arc of a turn. */
function Ghost({ lines, host }: { lines: V3[][]; host: DOMRect }) {
  return (
    <svg data-value-ghost aria-hidden="true" style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', zIndex: 7, pointerEvents: 'none', overflow: 'hidden' }}>
      {lines.map((line, i) => <polyline key={i} points={line.map((p) => { const q = screen(p); return `${(q[0] - host.left).toFixed(2)},${(q[1] - host.top).toFixed(2)}`; }).join(' ')} fill="none" stroke="var(--accent)" strokeWidth={2} />)}
    </svg>
  );
}

/** Drags the radii of a fillet, the distances and the angle of a chamfer and the angle of a revolution on the model while the feature is made or edited (ADR 0312, 0323). */
export function FeatureValueHandle() {
  const editing = useStore((s) => s.editing), doc = useStore((s) => s.doc), result = useStore((s) => s.result);
  const [, setTick] = useState(0);
  const [drag, setDrag] = useState<{ name: Handle['name']; value: number } | null>(null);
  useEffect(() => store.viewer?.subscribeView(() => setTick((n) => n + 1)), [editing?.featureId]);
  useEffect(() => setDrag(null), [editing?.featureId]);
  const f = editing?.kind === 'feature' ? doc.features.find((x) => x.id === editing.featureId) : undefined;
  // the corner depends on what is picked, not on the values that are dragged: a drag does not ask for it again
  const picks = f?.type === 'fillet' || f?.type === 'chamfer' ? JSON.stringify([f.edges, f.faces, f.type === 'fillet' ? [f.kind, f.faces2, f.variable?.map((p) => [p.edge, p.t])] : null]) : null;
  const seq = result?.seq;
  const [found, setFound] = useState<{ picks: string; id: string; corners: ValueCorners } | null>(null);
  useEffect(() => {
    if (picks === null || seq === undefined || (f?.type !== 'fillet' && f?.type !== 'chamfer')) return;
    let live = true;
    // null: that model has been rebuilt since. The next result asks again; what was found stays until then, or a drag under way would lose its handle.
    // An error means no handle: the panel still takes the value, and a broken worker is reported by the next rebuild
    store.valueCorner(f, seq).then((corners) => { if (live && corners) setFound({ picks, id: f.id, corners }); }, () => { if (live) setFound(null); });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picks, seq]);
  const corners = found && found.picks === picks && found.id === f?.id ? found.corners : null, corner = corners?.corner ?? null;
  const sketch = f?.type === 'revolve' ? result?.sketchGeometry.get(f.sketch) : undefined;
  const frame = f?.type === 'revolve' ? result?.frames.get(f.sketch) : undefined;
  const axisId = f?.type === 'revolve' ? f.axis : undefined;
  const circle = useMemo(() => {
    if (!sketch || !frame || !axisId) return null;
    const dir = sketchAxisDir(axisId), line = sketch.get(axisId);
    const axis = dir ? { a: [0, 0], b: dir } : line?.type === 'line' ? line : null;
    if (!axis) return null;
    const points: P2[] = [];
    for (const g of sketch.values()) {
      if (g.type === 'line' && !g.construction) points.push([g.a[0], g.a[1]], [g.b[0], g.b[1]]);
      else if (g.type === 'spline' && !g.construction) for (const p of g.points) points.push([p[0], p[1]]);
      else if (g.type === 'arc' && !g.construction) for (const a of [g.a0, (g.a0 + g.a1) / 2, g.a1]) points.push([g.c[0] + g.r * Math.cos(a), g.c[1] + g.r * Math.sin(a)]);
      else if ((g.type === 'circle' || g.type === 'ellipse') && !g.construction) points.push([g.c[0], g.c[1]]);
    }
    return turnCircle(points, axis, frame);
  }, [sketch, frame, axisId]);

  const viewer = store.viewer, host = document.querySelector('.viewport-canvas')?.getBoundingClientRect();
  if (!viewer || !host || !f || f.suppressed) return null;
  const parameters = new Parameters(doc);
  // an angle comes back in radians; the handles count in degrees, like the panel
  const evaluate = (text: string, unit: 'length' | 'angle') => { try { const v = parameters.evaluate(text, unit) * (unit === 'angle' ? 180 / Math.PI : 1); return Number.isFinite(v) && v > 0 ? Number(v.toFixed(9)) : null; } catch { return null; } };
  const now = (name: Handle['name'], value: number) => (drag?.name === name ? drag.value : value);
  let handles: Handle[] = [];
  let ghost: V3[][] = [];

  if (f.type === 'fillet' && f.kind !== 'full' && corners) {
    const feature: FilletFeature = f;
    const round = (name: Handle['name'], at: ValueCorner | null | undefined, text: string, tip: string, write: Handle['write']) => {
      const r = at ? evaluate(text, 'length') : null;
      if (!at || r === null) return;
      handles.push({ name, value: r, text, unit: 'mm', tip, allowed: (v) => v > 0, refused: t('valueHandle.positive'), ...lineHandle(at.at, at.into[0], filletSetback(at.angle)), write });
      ghost.push(filletSection(at, now(name, r)));
    };
    round('radius', corner, f.radius, t('valueHandle.radius'), (text) => ({ type: 'setFilletRadius', featureId: feature.id, value: text }));
    f.variable?.forEach((p, i) => round(`point-${i}`, corners.points[i], p.radius, t('valueHandle.point'), (text) => {
      const at = store.getState().doc.features.find((x) => x.id === feature.id) as FilletFeature;
      return { type: 'setFilletVariable', featureId: feature.id, points: (at.variable ?? []).map((q, k) => (k === i ? { ...q, radius: text } : q)) };
    }));
  } else if (f.type === 'chamfer' && corner) {
    const feature: ChamferFeature = f;
    const d = evaluate(f.distance, 'length'), s = evaluate(f.second, f.mode === 'distanceDistance' ? 'length' : 'angle');
    if (d === null || s === null) return null;
    const [one, two] = f.flip ? [corner.into[1], corner.into[0]] : corner.into;
    const write = (field: 'distance' | 'second') => (text: string): Command => {
      const at = store.getState().doc.features.find((x) => x.id === feature.id) as ChamferFeature;
      return { type: 'setChamfer', featureId: feature.id, value: { mode: at.mode, distance: at.distance, second: at.second, ...(at.flip ? { flip: true } : {}), [field]: text } };
    };
    const rule = { unit: 'mm', tip: t('valueHandle.distance'), allowed: (v: number) => v > 0, refused: t('valueHandle.positive') } as const;
    handles = [{ name: 'distance', value: d, text: f.distance, ...rule, ...lineHandle(corner.at, one, 1), write: write('distance') }];
    if (f.mode === 'distanceDistance') handles.push({ name: 'second', value: s, text: f.second, ...rule, ...lineHandle(corner.at, two, 1), write: write('second') });
    const d1 = now('distance', d), d2 = f.mode === 'distanceDistance' ? now('second', s) : chamferSecond(corner.angle, d1, (s * Math.PI) / 180);
    if (d2 !== null) ghost = [[along(corner.at, one, d1), along(corner.at, two, d2)]];
    // the angle rests where the cut meets the second face, and is dragged along that face with the distance kept
    const end = (angle: number) => chamferSecond(corner.angle, d1, (angle * Math.PI) / 180);
    if (f.mode === 'angleDistance' && end(s) !== null) {
      const line = lineHandle(corner.at, two, 1);
      handles.push({
        name: 'angle', value: s, text: f.second, unit: '°', tip: t('valueHandle.chamferAngle'), refused: t('valueHandle.chamferAngleRange'), write: write('second'),
        allowed: (v) => v > 0 && v < 90 && end(v) !== null,
        place: (v) => line.place(end(v)!),
        start: () => { const from = end(s)!, { axis } = line.place(from); return (delta) => (delta[0] === 0 && delta[1] === 0 ? s : draggedChamferAngle(corner.angle, d1, from, delta, axis)); },
      });
    }
  } else if (f.type === 'revolve' && circle) {
    const feature: RevolveFeature = f, cond = f.dir1;
    const angle = evaluate(cond.angle, 'angle');
    if (angle === null) return null;
    // the angle on the circle for a value: half of it when the turn is split about the sketch, and backwards when it is reversed
    const share = cond.type === 'midPlane' ? 0.5 : 1;
    const on = (value: number) => turned(circle.point, circle.origin, circle.dir, value * share);
    const value = cond.type === 'blind' && cond.reverse ? -angle : angle;
    const place = (v: number) => { const a = screen(on(v)), b = screen(on(v + 1)); return { at: on(v), axis: [b[0] - a[0], b[1] - a[1]] as P2 }; };
    handles = [{
      name: 'angle', value, text: cond.angle, unit: '°', tip: t(cond.type === 'midPlane' ? 'valueHandle.angleBoth' : 'valueHandle.angle'), place,
      allowed: (v) => v !== 0 && (cond.type === 'blind' || v > 0),
      refused: t(cond.type === 'midPlane' ? 'valueHandle.angleBothPositive' : 'valueHandle.angleNonzero'),
      start: () => {
        const project = frozen(), from = project(on(value));
        const step = Math.min(1, dragStep(1 / Math.max(1e-6, Math.PI / 180 * share * Math.hypot(...[0, 1, 2].map((i) => circle.point[i]! - circle.origin[i]!)) / viewer.pixelSize())));
        return (delta, last) => (delta[0] === 0 && delta[1] === 0 ? value : Math.max(-360, Math.min(360, toStep(nearestAngle((x) => project(turned(circle.point, circle.origin, circle.dir, x)), [from[0] + delta[0], from[1] + delta[1]], last * share) / share, step))));
      },
      write: (text, v) => ({ type: 'setRevolveCondition', featureId: feature.id, value: (cond.type === 'midPlane' ? { type: 'midPlane', angle: text } : { type: 'blind', angle: text, ...(v < 0 ? { reverse: true } : {}) }) as RevolveCondition }),
    }];
    const v = now('angle', value), a = v * share, b = cond.type === 'midPlane' ? -a : 0, n = Math.max(2, Math.ceil(Math.abs(a - b) / 5));
    ghost = [Array.from({ length: n + 1 }, (_, i) => turned(circle.point, circle.origin, circle.dir, b + ((a - b) * i) / n))];
  }
  if (handles.length === 0) return null;
  return (
    <>
      <Ghost lines={ghost} host={host} />
      {handles.map((h) => <OneHandle key={`${f.id}:${h.name}`} feature={f.id} handle={h} host={host} onDrag={(value) => setDrag(value === null ? null : { name: h.name, value })} />)}
    </>
  );
}
