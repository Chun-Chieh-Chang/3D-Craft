// Drags the radius of a fillet, the distances of a chamfer and the angle of a revolution on the model (ADR 0312).
//   await __valueHandles.fillet(); await __valueHandles.chamfer(); await __valueHandles.revolve();
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2, { store } = H;
const B = await import(`${root}tests/phase1/builders.ts`), IO = await import(`${root}packages/io/src/index.ts`);
const state = () => store.getState();
const must = (ok, why) => { if (!ok) throw new Error(why); };
const feature = (id) => state().doc.features.find((f) => f.id === id);
const handle = (name) => document.querySelector(`[data-action="drag-feature-${name}"]`);
const idle = async () => { await H.wait(120); await H.waitFor(() => !state().rebuilding && state().result, 20000, 'rebuild'); };
const volume = (v, why) => H.waitFor(() => !state().rebuilding && Math.abs((state().result?.mass?.volume ?? -1) - v) < 1e-3 * Math.max(1, v / 1000), 15000, `${why}: ${v}`).catch((e) => { throw new Error(`${e.message}, is ${state().result?.mass?.volume}`); });
const errors = () => state().result.features.filter((f) => f.status === 'error').map((f) => f.message).join();
async function open(...features) {
  H.ready(); if (state().recovery) store.discardRecovery();
  await H.project({}); await H.writeAt('件.3dbx', await IO.writePartFile(B.build(...features))); await H.open('件.3dbx'); await idle();
  must(!errors(), errors()); store.viewer.setView('iso'); await H.wait(150);
}
async function edit(id) { store.beginEdit(id); await H.waitFor(() => state().editing?.featureId === id, 5000, 'editing'); await idle(); }
async function apply() { const ok = await H.waitFor(() => { const b = document.querySelector('[data-parameter-editor] .pm-ok, .pm-ok'); return b && !b.disabled ? b : null; }, 8000, 'apply enabled'); ok.click(); await H.waitFor(() => !state().editing, 8000, 'committed'); await idle(); must(!errors(), errors()); }
const middle = (el) => { const r = el.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; };
const send = (target, type, at) => target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: at[0], clientY: at[1], pointerId: 44, button: 0, buttons: type === 'pointerup' ? 0 : 1 }));
/** Drags a handle in steps; `end` 'up' releases it, 'hold' leaves it down, 'escape' and 'cancel' give it up. */
async function drag(name, delta, end = 'up') {
  const from = middle(handle(name)), to = (k) => [from[0] + delta[0] * k, from[1] + delta[1] * k];
  must(document.elementFromPoint(...from)?.closest('button') === handle(name), `${name} can be reached with the pointer`);
  send(handle(name), 'pointerdown', from);
  for (const k of [0.3, 0.7, 1]) { send(window, 'pointermove', to(k)); await H.wait(40); }
  if (end === 'up') send(window, 'pointerup', to(1));
  if (end === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  if (end === 'cancel') send(window, 'pointercancel', to(1));
  await H.wait(120);
}
/** What a move of the pointer along the line from `a` to `b` in the model is on the screen. */
const onScreen = (a, b) => { const p = store.viewer.screenPoint(a), q = store.viewer.screenPoint(b); return [q[0] - p[0], q[1] - p[1]]; };
const anchor = (name) => { const el = document.querySelector(`[data-value-handle="${name}"]`), h = document.querySelector('.viewport-canvas').getBoundingClientRect(); return [parseFloat(el.style.left) + h.left, parseFloat(el.style.top) + h.top]; };
const close = (a, b, by) => Math.hypot(a[0] - b[0], a[1] - b[1]) <= by;
const block = () => [B.sketch('s', B.front, B.rectangle('r', 0, 0, 40, 30)), B.extrude('e', 's', 'boss', { type: 'blind', depth: '12' })];
const TOP = '{e:cap:end|e:side:s.rl0}'; // the edge y = 0 of the top face z = 12, its middle at (20, 0, 12)
const E = [20, 0, 12];
const round = (r) => 14400 - 40 * r * r * (1 - Math.PI / 4);

window.__valueHandles = {
  fillet: async () => {
    await open(...block(), B.fillet('f', [B.edge(TOP)], '2'));
    await edit('f');
    await H.waitFor(() => handle('radius'), 8000, 'radius handle');
    // the handle rests where the round begins on one of the two faces
    must([[20, 2, 12], [20, 0, 10]].some((p) => close(anchor('radius'), store.viewer.screenPoint(p), 0.6)), 'rests on the start of the round');
    must(document.querySelector('[data-value-ghost] polyline').getAttribute('points').split(' ').length === 17, 'the section is drawn');
    const into = close(anchor('radius'), store.viewer.screenPoint([20, 2, 12]), 0.6) ? [20, 1, 12] : [20, 0, 11], axis = onScreen(E, into);
    await drag('radius', [axis[0] * 3, axis[1] * 3], 'hold');
    must(Math.abs(Number(feature('f').radius) - 5) < 0.06, `live radius ${feature('f').radius}`);
    must(handle('radius').textContent === `R${Number(feature('f').radius)} mm`, handle('radius').textContent);
    await window.__shot?.('fillet-dragging');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await H.wait(150);
    must(feature('f').radius === '2' && state().editing, 'Esc gives back the radius and stays in the editor');
    await drag('radius', [axis[0] * 3, axis[1] * 3], 'cancel');
    must(feature('f').radius === '2', 'a lost pointer gives back the radius');
    await drag('radius', [-axis[0] * 5, -axis[1] * 5]);
    must(feature('f').radius === '2' && state().notice?.kind === 'error', 'past zero is refused and said'); store.dismissNotice();
    await drag('radius', [0, 0]); must(feature('f').radius === '2', 'a press alone writes nothing');
    await drag('radius', [axis[0] * 3, axis[1] * 3]);
    const r = Number(feature('f').radius); must(Math.abs(r - 5) < 0.06, `radius ${r}`);
    await apply(); await volume(round(r), 'the round is made'); must(!handle('radius'), 'no handle outside the editor');
    store.undo(); await volume(round(2), 'one undo takes the whole drag back');
    // an expression is not overwritten; a round without an edge has no handle; a face fillet and picked faces do
    store.execute({ type: 'setFilletRadius', featureId: 'f', value: '1+1' }); await idle(); await edit('f');
    await H.waitFor(() => handle('radius'), 8000, 'handle'); must(handle('radius').disabled, 'an expression keeps its handle locked');
    store.execute({ type: 'setEdges', featureId: 'f', edges: [] }); await idle(); await H.waitFor(() => !handle('radius'), 5000, 'nothing picked, nothing to drag');
    store.execute({ type: 'setEdges', featureId: 'f', edges: [], faces: [B.face('e:cap:end')] }); await H.waitFor(() => handle('radius'), 5000, 'a picked face has a handle');
    return { pass: true, r };
  },
  chamfer: async () => {
    const chamfer = { id: 'c', type: 'chamfer', name: 'c', suppressed: false, edges: [], faces: [B.face('e:side:s.rl0')], mode: 'distanceDistance', distance: '3', second: '1' };
    const one = { ...chamfer, faces: undefined, edges: [B.edge(TOP)] }; delete one.faces;
    await open(...block(), one); await volume(14400 - 40 * 1.5, 'chamfer 3 x 1');
    await edit('c'); await H.waitFor(() => handle('distance') && handle('second'), 8000, 'two handles');
    // picked by its edge, the first distance is on the face whose name sorts first: the top, e:cap:end
    must(close(anchor('distance'), store.viewer.screenPoint([20, 3, 12]), 0.6) && close(anchor('second'), store.viewer.screenPoint([20, 0, 11]), 0.6), 'each rests on its own face');
    const y = onScreen(E, [20, 1, 12]), z = onScreen(E, [20, 0, 11]);
    await drag('distance', [y[0] * 4, y[1] * 4]); await drag('second', [z[0] * 2, z[1] * 2]);
    const [d1, d2] = [Number(feature('c').distance), Number(feature('c').second)];
    must(Math.abs(d1 - 7) < 0.06 && Math.abs(d2 - 3) < 0.06, `distances ${d1} ${d2}`);
    await window.__shot?.('chamfer-dragged');
    store.execute({ type: 'setChamfer', featureId: 'c', value: { mode: 'distanceDistance', distance: String(d1), second: String(d2), flip: true } }); await idle();
    must(close(anchor('distance'), store.viewer.screenPoint([20, 0, 12 - d1]), 0.6), 'turned round, the handles change sides');
    await drag('second', [y[0] * 1, y[1] * 1]); must(feature('c').flip === true && Math.abs(Number(feature('c').second) - d2 - 1) < 0.06, 'a drag keeps the side');
    const s = Number(feature('c').second); await apply(); await volume(14400 - 40 * d1 * s / 2, 'the chamfer is made');
    await edit('c'); store.execute({ type: 'setChamfer', featureId: 'c', value: { mode: 'angleDistance', distance: '3', second: '30' } }); await idle();
    await H.waitFor(() => handle('distance') && !handle('second'), 5000, 'an angle has no handle of its own');
    const outline = document.querySelector('[data-value-ghost] polyline').getAttribute('points').split(' ').map((p) => p.split(',').map(Number)), host = document.querySelector('.viewport-canvas').getBoundingClientRect();
    [[20, 3, 12], [20, 0, 12 - 3 * Math.tan(Math.PI / 6)]].forEach((p, i) => { const q = store.viewer.screenPoint(p); must(close([outline[i][0] + host.left, outline[i][1] + host.top], q, 0.6), `the section of an angled chamfer, end ${i}`); });
    await drag('distance', [y[0] * 3, y[1] * 3]); const d = Number(feature('c').distance); must(Math.abs(d - 6) < 0.06 && feature('c').second === '30', `distance ${d}`);
    await apply(); await volume(14400 - 40 * d * d * Math.tan(Math.PI / 6) / 2, 'the angled chamfer is made');
    return { pass: true, d1, d2, s, d };
  },
  revolve: async () => {
    // a 10 x 8 rectangle 5 from the axis: pi (15^2 - 5^2) 8 for a full turn
    const full = Math.PI * 200 * 8, part = (deg) => full * deg / 360;
    await open(B.sketch('s', B.front, B.line('ax', 0, 0, 0, 20, true), B.rectangle('r', 5, 0, 10, 8)), B.revolve('v', 's', 'ax', 'boss', '90'));
    await volume(part(90), 'a quarter'); await edit('v'); await H.waitFor(() => handle('angle'), 8000, 'angle handle');
    const cond = () => feature('v').dir1, value = () => (cond().reverse ? -1 : 1) * Number(cond().angle);
    // where the outer lower corner (15, 0) of the profile goes: about y, by the right hand from (15, 0, 0) towards -z
    const at = (deg) => store.viewer.screenPoint([15 * Math.cos(deg * Math.PI / 180), 0, -15 * Math.sin(deg * Math.PI / 180)]);
    const alt = (deg) => store.viewer.screenPoint([15 * Math.cos(deg * Math.PI / 180), 8, -15 * Math.sin(deg * Math.PI / 180)]);
    const spot = [at, alt].find((p) => close(anchor('angle'), p(90), 0.6)); must(spot, `rests on the end of the turn: ${anchor('angle')}, ${at(90)}`); must(handle('angle').textContent === '90°', handle('angle').textContent);
    const go = async (to, end) => { const p = spot(value()), q = spot(to); await drag('angle', [q[0] - p[0], q[1] - p[1]], end); };
    await go(150, 'hold'); must(Math.abs(value() - 150) < 0.2, `live ${value()}`); await volume(part(Math.abs(value())), 'the model follows before the button is up');
    await window.__shot?.('revolve-dragging');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); await H.wait(100); must(value() === 90, 'Esc'); await volume(part(90), 'as it was');
    await go(20); must(Math.abs(value() - 20) < 0.2, `down ${value()}`);
    await go(-50); must(Math.abs(value() + 50) < 0.2 && cond().reverse, `through the sketch plane ${value()}`); await volume(part(Math.abs(value())), 'the other way');
    for (const to of [-130, -210, -290, -355]) await go(to);
    must(Math.abs(value() + 355) < 0.5, `round to ${value()}`);
    await go(-380); must(value() === -360, `stops at the full turn: ${value()}`); await volume(full, 'whole');
    store.execute({ type: 'setRevolveCondition', featureId: 'v', value: { type: 'midPlane', angle: '100' } }); await idle();
    must(close(anchor('angle'), spot(50), 0.6), 'split about the sketch: half the angle');
    { const p = spot(50), q = spot(80); await drag('angle', [q[0] - p[0], q[1] - p[1]]); }
    must(cond().type === 'midPlane' && Math.abs(Number(cond().angle) - 160) < 1.2, `split ${JSON.stringify(cond())}`);
    const a = Number(cond().angle); await apply(); await volume(part(a), 'split turn is made');
    store.undo(); await volume(part(90), 'one undo');
    store.execute({ type: 'setRevolveCondition', featureId: 'v', value: { type: 'blind', angle: '45+45' } }); await idle(); await edit('v');
    must((await H.waitFor(() => handle('angle'), 5000, 'handle')).disabled, 'an expression keeps its handle locked');
    return { pass: true, split: a };
  },
};
