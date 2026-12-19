// ADR 0280 / ADR 0296: turning an axonometric view by hand. Each isometric view has a turn button embedded in its upper right corner. Pressed, it is on:
// a drag anywhere in the view turns it (Shift: in the sheet), previewed from the part's mesh without a projection, and the turn stays the mode's. Pressed again
// (or Enter), the turn is written as one step of undo and the exact lines are asked for once; Esc lets it go. The right-click menu takes the turn back. The
// orthographic views and a locked view have no button, and the properties panel has no angle controls. Replayed in the app's page (http://127.0.0.1:5391,
// 1280×720; `npm run verify:ui` does it). Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/manual-drawing-rotate.js?' + Date.now());   // in a freshly loaded page
//   await __manualDrawingRotate.run();   // -> { name, steps: [{ name, pass }], pass }

const here = new URL(import.meta.url).pathname;
const root = here.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2;
const { store } = H;
const M = (window.__manualDrawingRotate = {});

const steps = [];
const step = async (name, fn) => {
  let r;
  try {
    r = await fn();
  } catch (e) {
    r = { pass: false, error: String(e?.message ?? e) };
  }
  await window.__shot?.(name);
  steps.push({ name, pass: r?.pass === true, detail: r?.pass === true ? undefined : r });
  return r;
};
const drw = () => store.getState().drw;
const page = () => H.page(drw()?.doc);
const d = () => store.drawingStore;
const placed = (id) => d().scene().placed.get(id);
const view = (id) => page().views.find((v) => v.id === id);
const canvas = () => document.querySelector('[data-drawing-canvas]');
const toggle = (id) => document.querySelector(`[data-rotate-toggle="${id}"]`);
const frame = (id) => document.querySelector(`[data-orbit-frame="${id}"]`);
const isOn = (id) => toggle(id)?.getAttribute('aria-pressed') === 'true';
const preview = () => document.querySelector('[data-rotate-preview]');
const toClient = ([x, y]) => {
  const r = document.querySelector('[data-svg] svg').getBoundingClientRect();
  return [r.left + (x / 420) * r.width, r.top + ((297 - y) / 297) * r.height];
};
const send = (target, type, [clientX, clientY], init = {}) => {
  target.dispatchEvent(new PointerEvent(type, { clientX, clientY, bubbles: true, cancelable: true, pointerId: 53, button: 0, buttons: type === 'pointerup' ? 0 : 1, ...init }));
};
const click = async (at) => {
  const c = toClient(at);
  send(canvas(), 'pointerdown', c);
  await H.wait(60);
  send(canvas(), 'pointerup', c);
  await H.wait(200);
};
const middleOf = (el) => {
  const r = el.getBoundingClientRect();
  return [r.left + r.width / 2, r.top + r.height / 2];
};
/** Presses in the view at (fx, fy) of its size from its middle and moves the pointer by (dx, dy) screen px in steps; the pointer is still down when it returns. */
const take = async (id, dx, dy, init = {}, [fx, fy] = [-0.3, 0.25]) => {
  const pv = placed(id);
  const from = toClient([pv.at[0] + fx * pv.w, pv.at[1] + fy * pv.h]);
  const target = document.elementFromPoint(from[0], from[1]) ?? canvas();
  send(target, 'pointerdown', from, init);
  await H.wait(60);
  for (let i = 1; i <= 8; i++) {
    send(canvas(), 'pointermove', [from[0] + (dx * i) / 8, from[1] + (dy * i) / 8], init);
    await H.wait(30);
  }
  return [from[0] + dx, from[1] + dy];
};
const press = async (id) => {
  toggle(id).click();
  await H.wait(200);
};
const letGo = async (at) => {
  send(canvas(), 'pointerup', at);
  await H.wait(300);
};
const painted = (el) => {
  const data = el.getContext('2d').getImageData(0, 0, el.width, el.height).data;
  let n = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i]) n++;
  return n;
};
const near = (a, b) => Math.abs(a - b) <= 0.15;
/** The angles in the readout of the chosen view (the state of the turn so far, whatever is in the document). */
const readAngles = () => {
  const n = (document.querySelector('[data-rotate-readout]')?.textContent ?? '').match(/-?\d+(?:\.\d+)?/g)?.map(Number) ?? [];
  return n.length === 3 ? { azimuth: n[0], elevation: n[1], roll: n[2] } : null;
};
/**
 * Where what faced the viewer in `was` is on the screen of `now`, as (right, up): from the spherical formulas, not through the app's own helpers. A turn that
 * follows the pointer (a trackball) slides it the way the pointer went, whatever the roll and the elevation.
 */
const facing = (was, now) => {
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const unit = (a) => a.map((x) => x / Math.hypot(...a));
  const basis = (o) => {
    const az = (o.azimuth * Math.PI) / 180;
    const el = (o.elevation * Math.PI) / 180;
    const roll = (o.roll * Math.PI) / 180;
    const eye = [Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)];
    const dir = eye.map((x) => -x);
    const r0 = unit(cross(dir, [0, 1, 0]));
    const s0 = unit(cross(dir.map((x) => -x), r0));
    const up = s0.map((x, i) => x * Math.cos(roll) + r0[i] * Math.sin(roll));
    return { eye, up, right: cross(dir, up) };
  };
  const a = basis(was);
  const b = basis(now);
  const dot = (u, v) => u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
  return [dot(a.eye, b.right), dot(a.eye, b.up)];
};
/** Whether the turn from `was` to `now` went the way the pointer did (dx right, dy down, px). */
const wentWith = (was, now, dx, dy) => {
  const [x, y] = facing(was, now);
  const len = Math.hypot(x, y);
  return len > 0.05 && (x * dx + y * -dy) / (len * Math.hypot(dx, dy)) > 0.99;
};
const size = (id) => {
  const box = drw().lines.get(id)?.box;
  return box ? [box.max[0] - box.min[0], box.max[1] - box.min[1]] : null;
};
const settled = async (id) => H.waitFor(() => !preview() && !drw().computing && drw().lines.get(id), 30000, 'the lines of the turned view');

M.run = async () => {
  let iso, front;
  const calls = [];
  /** How long a projection is held back, ms: as a part whose hidden-line removal is slow. */
  let hold = 0;
  const asked = () => calls.filter((c) => c === 'drawingViews').length;

  await step('1 an isometric view has the turn button in its corner, off, without being chosen; the front has none; the panel has no angle controls', async () => {
    H.ready();
    await H.project({ '定位板.3dbx': `${H.GOLDEN}locating-plate.3dbx` });
    await H.open('定位板.3dbx');
    await H.waitFor(() => store.getState().result?.mesh, 20000, 'the part');
    await H.newDrawing();
    await H.waitFor(() => drw() && page()?.views.length === 3 && [...drw().lines.values()].filter(Boolean).length === 3, 30000, 'the three views');
    front = page().views.find((v) => v.direction === 'front').id;
    iso = d().placeModelView(view(front).source, 'isometric', [330, 215]);
    d().setTool(null);
    await H.waitFor(() => drw().lines.get(iso) && !drw().computing, 30000, 'the isometric');
    await H.wait(300);
    const real = d().host.api;
    d().host.api = new Proxy({}, { get: (_, key) => async (...args) => {
      calls.push(key);
      if (key === 'drawingViews') await H.wait(hold);
      return real[key](...args);
    } });
    d().clearSelection();
    await H.wait(150);
    const offered = !!toggle(iso) && !isOn(iso);
    const noneOnFront = !toggle(front);
    // embedded: the button lies inside the view's box, at its upper right corner
    const b = toggle(iso).getBoundingClientRect();
    const f = frame(iso).getBoundingClientRect();
    const inside = b.left >= f.left - 0.5 && b.right <= f.right + 0.5 && b.top >= f.top - 0.5 && b.bottom <= f.bottom + 0.5 && f.right - b.right < 12 && b.top - f.top < 12;
    await click(placed(iso).at);
    const panel = document.querySelector('[data-drawing-panel]');
    const gone = !panel.querySelector('[data-section="viewOrientation"], [data-field="viewAzimuth"], [data-preset-orientation], input[type="range"]');
    const scale = !!panel.querySelector('[data-field="viewScale"]');
    return { pass: offered && noneOnFront && inside && gone && scale && drw().selected === iso, offered, noneOnFront, inside, gone, scale };
  });

  await step('2 off, a drag in the view does not turn it; pressed, the button is on and the view framed', async () => {
    const before = d().history.doc;
    const at = await take(iso, 60, 0);
    await letGo(at);
    const notTurned = view(iso).orientation === undefined && !preview();
    // the view was moved by that drag, as a drag on a view does: take it back
    if (d().history.doc !== before) {
      d().undo();
      await H.wait(300);
    }
    await press(iso);
    const on = isOn(iso) && frame(iso).classList.contains('active') && !!document.querySelector('[data-rotate-readout]');
    M.start = readAngles();
    return { pass: notTurned && on && !!M.start, notTurned, on, start: M.start };
  });

  await step('3 on, a press that goes nowhere changes nothing', async () => {
    const before = d().history.doc;
    const at = await take(iso, 0, 0);
    await letGo(at);
    return { pass: d().history.doc === before && view(iso).orientation === undefined && !preview() && isOn(iso) };
  });

  let wasSize;
  await step('4 on, a drag anywhere in the view: a painted preview follows the pointer, the document and the projection wait', async () => {
    wasSize = size(iso);
    calls.length = 0;
    const at = await take(iso, 40, 0, {}, [0.2, -0.2]);
    await H.waitFor(() => preview() && preview().width > 1 && painted(preview()) > 500, 10000, 'the preview');
    const first = preview().dataset.drawn;
    send(canvas(), 'pointermove', [at[0] + 20, at[1]]);
    await H.wait(120);
    const followed = preview().dataset.drawn !== first;
    const readout = document.querySelector('[data-rotate-readout]')?.textContent ?? '';
    await window.__shot?.('4 mid-drag');
    send(canvas(), 'pointermove', at);
    await H.wait(60);
    await letGo(at);
    const waiting = view(iso).orientation === undefined && asked() === 0;
    const stays = !!preview() && painted(preview()) > 500 && isOn(iso);
    M.after1 = readAngles();
    // a trackball: what faced the viewer went to the right with the pointer, from wherever the view began
    const goesWith = !!M.after1 && wentWith(M.start, M.after1, 40, 0);
    return { pass: followed && waiting && stays && goesWith && readout.includes('°'), followed, waiting, stays, goesWith, readout, calls, start: M.start, after1: M.after1 };
  });

  await step('5 a second drag goes on from where the first stopped; still nothing written', async () => {
    const at = await take(iso, 40, 30, {}, [-0.2, 0.1]);
    await letGo(at);
    M.after2 = readAngles();
    // right and down: what faced the viewer went right and down, from where the first drag stopped (not from where the view began)
    const goesWith = !!M.after2 && wentWith(M.after1, M.after2, 40, 30);
    return { pass: view(iso).orientation === undefined && asked() === 0 && !!preview() && isOn(iso) && goesWith, goesWith, after1: M.after1, after2: M.after2 };
  });

  let turnedTo;
  await step('6 pressed again: the two drags’ turn is written once, the exact lines are asked for once, and the preview gives way to them', async () => {
    hold = 1500;
    const before = d().history.doc;
    await press(iso);
    turnedTo = view(iso).orientation;
    const off = !isOn(iso) && !frame(iso).classList.contains('active');
    // the projection has not come: the preview stays rather than the lines of the old direction
    const stays = !!preview() && painted(preview()) > 500;
    await settled(iso);
    hold = 0;
    const now = size(iso);
    const changed = Math.hypot(now[0] - wasSize[0], now[1] - wasSize[1]) > 0.5;
    // what was written is what the turn had come to, the angles the readout showed (to the tenth)
    const right = !!M.after2 && near(turnedTo?.azimuth, M.after2.azimuth) && near(turnedTo?.elevation, M.after2.elevation) && near(turnedTo?.roll ?? 0, M.after2.roll);
    d().undo();
    await H.wait(200);
    // one undo puts the whole document back as it was before the button was pressed (a new object, the same content)
    const oneStep = view(iso).orientation === undefined && JSON.stringify(d().history.doc) === JSON.stringify(before);
    d().redo();
    await H.wait(200);
    await settled(iso);
    const redone = JSON.stringify(view(iso).orientation) === JSON.stringify(turnedTo);
    return { pass: right && off && stays && asked() === 1 && changed && oneStep && redone, turnedTo, off, stays, asked: asked(), changed, oneStep, redone };
  });

  await step('7 Esc lets a turn go unwritten and ends the mode', async () => {
    const before = d().history.doc;
    await press(iso);
    const at = await take(iso, -50, 20);
    await letGo(at);
    const previewed = !!preview();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await H.wait(200);
    return { pass: previewed && !isOn(iso) && !preview() && d().history.doc === before && JSON.stringify(view(iso).orientation) === JSON.stringify(turnedTo), previewed };
  });

  await step('8 on, Shift turns it in the sheet only; Enter writes it', async () => {
    await press(iso);
    // the truth is the pointer's own geometry on the screen (y down, so up is -y), not the app's helpers: the view turns by the angle the pointer went round its middle
    const pv = placed(iso);
    const centre = toClient(pv.at);
    const startAt = toClient([pv.at[0] + 0.3 * pv.w, pv.at[1] + 0.3 * pv.h]);
    const endAt = [startAt[0] - 60, startAt[1] + 60];
    const screenAngle = (c) => (Math.atan2(-(c[1] - centre[1]), c[0] - centre[0]) * 180) / Math.PI;
    const wrap = (a) => ((((a + 180) % 360) + 360) % 360) - 180;
    const expected = wrap(screenAngle(endAt) - screenAngle(startAt));
    const at = await take(iso, -60, 60, { shiftKey: true }, [0.3, 0.3]);
    await letGo(at);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await H.wait(200);
    await settled(iso);
    const now = view(iso).orientation;
    const turned = wrap((now.roll ?? 0) - (turnedTo.roll ?? 0));
    // counter-clockwise on the sheet is positive; the size of the turn is the pointer's, to the tenth the angles are written in
    const sameWay = Math.sign(turned) === Math.sign(expected) && Math.abs(expected) > 5;
    const sameSize = Math.abs(turned - expected) <= 0.2;
    return { pass: !isOn(iso) && now.azimuth === turnedTo.azimuth && now.elevation === turnedTo.elevation && sameWay && sameSize, now, expected, turned };
  });

  await step('9 on, a click on another view works as it does, and the mode stays; an undo of the view’s turn ends it', async () => {
    await press(iso);
    await click(placed(front).at);
    const chosen = drw().selected === front && isOn(iso);
    d().undo(); // the Shift turn
    await H.wait(300);
    const ended = !isOn(iso);
    d().redo();
    await H.wait(200);
    await settled(iso);
    return { pass: chosen && ended, chosen, ended };
  });

  await step('10 the right-click menu takes the turn back, in one step of undo; a view not turned is not offered it', async () => {
    const menu = async (id) => {
      d().clearSelection();
      const c = toClient(placed(id).at);
      send(canvas(), 'pointerdown', c, { button: 2, buttons: 2 });
      send(canvas(), 'pointerup', c, { button: 2 });
      await H.waitFor(() => document.querySelector(`[data-view-menu="${id}"]`), 5000, 'the menu');
      return document.querySelector('[data-view-menu] [data-action="menuResetOrientation"]');
    };
    const none = !(await menu(front));
    window.dispatchEvent(new PointerEvent('pointerdown'));
    await H.wait(150);
    const item = await menu(iso);
    const offered = !!item;
    const had = JSON.stringify(view(iso).orientation);
    item?.click();
    await H.wait(200);
    const reset = view(iso).orientation === undefined;
    d().undo();
    await H.wait(200);
    return { pass: none && offered && reset && JSON.stringify(view(iso).orientation) === had, none, offered, reset };
  });

  await step('11 a locked isometric has no button, and locking it while on ends the mode', async () => {
    await press(iso);
    const before = isOn(iso);
    d().lockView(iso);
    await H.wait(200);
    const locked = !toggle(iso);
    d().unlockView(iso);
    await H.wait(200);
    return { pass: before && locked && !!toggle(iso) && !isOn(iso), before, locked };
  });

  return { name: 'drawing-rotate', steps, pass: steps.every((s) => s.pass) };
};
