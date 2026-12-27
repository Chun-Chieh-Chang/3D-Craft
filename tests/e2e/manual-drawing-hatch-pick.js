// A part of an assembly chosen by a click on its hatching in a section view (ADR 0321): the panel, what is lit, a drag, a hole, the detail, a locked view.
// await __hatchPick.run();
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(root + 'tests/e2e/phase2-assembly.js?' + Date.now());
const H = window.__ui2, { store } = H;
const M = await import(root + 'packages/model/src/index.ts');
const IO = await import(root + 'packages/io/src/index.ts');
const state = () => store.getState().drw, pg = () => H.page(state().doc), d = () => store.drawingStore;
const check = (ok, why) => { if (!ok) throw new Error(why); };
const view = (id) => pg().views.find((v) => v.id === id);
const field = (f) => document.querySelector(`[data-field="${f}"]`);
async function edit(f, value) {
  const el = field(f); check(el, `missing ${f}`);
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true })); await H.wait(60);
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await H.wait(200);
}
const canvas = () => document.querySelector('[data-drawing-canvas]');
function client(p) {
  const svg = document.querySelector('[data-overlay]'), r = svg.getBoundingClientRect(), box = svg.viewBox.baseVal;
  return [r.left + (p[0] / box.width) * r.width, r.top + ((box.height - p[1]) / box.height) * r.height];
}
const send = (type, [x, y], init = {}) => canvas().dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1, button: 0, buttons: type === 'pointerup' ? 0 : 1, ...init }));
async function click(p) {
  const at = client(p), r = canvas().getBoundingClientRect();
  check(at[0] > r.left && at[0] < r.right && at[1] > r.top && at[1] < r.bottom, `(${p}) is outside the window`);
  send('pointermove', at, { buttons: 0 }); send('pointerdown', at); send('pointerup', at); await H.wait(250);
}
/** The hatch lines the page really shows in a view's box, on the sheet: their middles and slopes. The lines of the thinnest pen that are not square to the sheet. */
function hatching(id) {
  const p = d().scene().placed.get(id), h = d().scene().scene.height, all = [...document.querySelectorAll('[data-svg] svg polyline')];
  const thin = Math.min(...all.map((e) => Number(e.getAttribute('stroke-width'))));
  return all.filter((e) => Number(e.getAttribute('stroke-width')) === thin).map((e) => e.getAttribute('points').trim().split(/[ ,]+/).map(Number)).filter((q) => q.length === 4)
    .map((q) => ({ at: [(q[0] + q[2]) / 2, h - (q[1] + q[3]) / 2], length: Math.hypot(q[2] - q[0], q[3] - q[1]), slope: Math.round((Math.atan2(q[1] - q[3], q[2] - q[0]) * 180 / Math.PI + 360) % 180) }))
    .filter((l) => l.slope % 90 && Math.abs(l.at[0] - p.at[0]) < p.w / 2 && Math.abs(l.at[1] - p.at[1]) < p.h / 2);
}
/** The middle of the longest line of a slope, moved a little off the line: between two hatch lines counts too. */
const onHatch = (id, slope, off = 0.8) => { const l = hatching(id).filter((x) => x.slope === slope).sort((a, b) => b.length - a.length)[0]; check(l, `no line at ${slope} in ${id}`); return [l.at[0] + off, l.at[1]]; };
const lit = () => { const g = document.querySelector('[data-hatch-part]'); return g && { part: g.getAttribute('data-hatch-part'), n: g.querySelectorAll('polyline').length }; };
/** What the panel shows, and whether a user sees it: the fields within the window. */
function panel() {
  const el = field('hatchPart'); if (!el) return null;
  const inSight = ['hatchPart', 'hatchPartSpacing', 'hatchPartAngle'].every((f) => { const r = field(f).getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.width > 0 && at && (at === field(f) || field(f).contains(at)); });
  return { name: el.selectedOptions[0].textContent, angle: field('hatchPartAngle').value, inSight };
}
const expectPart = (viewId, part, name) => {
  const s = state(), p = panel();
  check(s.selected === viewId && s.hatchPart?.view === viewId && s.hatchPart.component === part, `chosen: ${s.selected} ${JSON.stringify(s.hatchPart)} instead of ${viewId} ${part}`);
  check(p?.name === name && p.inSight, `panel: ${JSON.stringify(p)} instead of ${name}`); check(lit()?.part === part && lit().n > 4, `lit: ${JSON.stringify(lit())}`);
};
window.__hatchPick = { run: async () => {
  const steps = [];
  const step = async (name, fn) => { try { await fn(); steps.push({ name, pass: true }); await window.__shot?.(name); } catch (error) { steps.push({ name, pass: false, error: String(error?.stack ?? error) }); await window.__shot?.('failed'); throw error; } };
  try {
    await step('1 two plates cut by a section, with a detail', async () => {
      H.ready(); await H.project({ 'plate.3dbx': H.GOLDEN + 'locating-plate.3dbx' });
      let asm = M.createEmptyAssembly();
      for (let i = 0; i < 2; i++) asm = M.applyAssemblyCommand(asm, { type: 'insertComponent', ...(i === 0 ? { file: { id: 'file1', path: 'plate.3dbx' } } : {}), component: { id: `part${i + 1}`, file: 'file1', instance: i + 1, fixed: true, placement: { position: [130 * i, 0, 0], rotation: [0, 0, 0, 1] } } });
      await H.writeAt('assembly.3dba', await IO.writeAssemblyFile(asm)); await H.open('assembly.3dba'); await H.loaded();
      await H.newDrawing(['top']); await H.waitFor(() => pg().views.length === 1 && state().lines.get(pg().views[0].id), 30000, 'top view');
      const top = pg().views[0]; d().setView(top.id, { at: [140, 230] });
      const box = state().lines.get(top.id).box, mid = (box.min[1] + box.max[1]) / 2;
      check(d().execute({ type: 'insertViews', views: [{ id: 'cut', name: 'cut', kind: 'section', parent: top.id, line: [[box.min[0] - 5, mid], [box.max[0] + 5, mid]], label: 'A', at: [140, 150] }] }), 'section');
      await H.waitFor(() => state().lines.get('cut')?.cutRegions?.length === 2, 30000, 'native cut');
      const c = state().lines.get('cut').box;
      check(d().execute({ type: 'insertViews', views: [{ id: 'detail', name: 'detail', kind: 'detail', parent: 'cut', centre: [(c.min[0] + c.max[0]) / 2, (c.min[1] + c.max[1]) / 2], radius: 30, label: 'C', at: [330, 150] }] }), 'detail');
      await H.wait(300); d().clearSelection(); await H.wait(100);
      check(!lit(), 'nothing lit at first');
    });
    await step('2 a click on the right plate chooses it, from another tab of the panel too', async () => {
      document.querySelector('[data-tab="tree"]').click(); await H.wait(100);
      await click(onHatch('cut', 135)); expectPart('cut', 'part2', 'plate<2>');
      await edit('hatchPartAngle', '20');
      check(JSON.stringify(view('cut').hatchParts) === JSON.stringify([{ component: 'part2', angle: 20 }]), `stored: ${JSON.stringify(view('cut').hatchParts)}`);
      check([...new Set(hatching('cut').map((l) => l.slope))].sort((a, b) => a - b).join() === '20,45', 'only the right plate turned');
      expectPart('cut', 'part2', 'plate<2> *');
    });
    await step('3 the left plate, with the view chosen already and the tree open', async () => {
      document.querySelector('[data-tab="tree"]').click(); await H.wait(100);
      await click(onHatch('cut', 45, -0.8)); expectPart('cut', 'part1', 'plate<1>');
    });
    await step('4 where nothing is hatched the view alone is chosen, and Esc or empty paper lets go', async () => {
      // the view's box is a little larger than the part, and the plate's hole is not cut material: look for a place in the box away from every line
      const p = d().scene().placed.get('cut'), lines = hatching('cut');
      let hole = null;
      for (let x = p.at[0] - p.w / 2 + 2; x < p.at[0] + p.w / 2 && !hole; x += 0.5) if (lines.every((l) => Math.abs(l.at[0] - x) > l.length / 2 + 3)) hole = [x, p.at[1]];
      check(hole, 'the plate has a hole on the line'); await click(hole);
      check(state().selected === 'cut' && !state().hatchPart && !lit(), 'the view alone');
      await click(onHatch('cut', 45)); check(lit(), 'chosen again');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); await H.wait(100);
      check(!state().selected && !lit(), 'let go');
    });
    await step('5 pressed and dragged, the view moves as before', async () => {
      const from = client(onHatch('cut', 45)), at = [...d().scene().placed.get('cut').at], px = client([1, 0])[0] - client([0, 0])[0];
      send('pointermove', from, { buttons: 0 }); send('pointerdown', from);
      for (let i = 1; i <= 5; i++) { send('pointermove', [from[0], from[1] + 3 * i * px], {}); await H.wait(30); }
      send('pointerup', [from[0], from[1] + 15 * px]); await H.wait(300);
      const now = d().scene().placed.get('cut').at;
      check(Math.abs(now[1] - at[1] + 15) < 0.5 && Math.abs(now[0] - at[0]) < 0.5, `moved from ${at} to ${now}`);
      // what is lit is where the view is now
      const g = document.querySelector('[data-hatch-part]').getBoundingClientRect(), [, y] = client(now);
      check(Math.abs((g.top + g.bottom) / 2 - y) < 6 * px, 'lit where the view is');
      d().undo(); await H.wait(200);
    });
    await step('6 in the detail, for the detail alone', async () => {
      await click(onHatch('detail', 20)); expectPart('detail', 'part2', 'plate<2> *'); check(panel().angle === '20', 'as its section has it');
      await edit('hatchPartAngle', '70');
      check(view('detail').hatchParts[0].angle === 70 && view('cut').hatchParts[0].angle === 20, 'the detail alone');
    });
    await step('7 a locked view keeps its place, and its parts can be chosen', async () => {
      d().setView('cut', { locked: true }); await H.wait(100);
      await click(onHatch('cut', 45)); expectPart('cut', 'part1', 'plate<1>');
      await edit('hatchPartSpacing', '1.5'); check(view('cut').hatchParts.some((h) => h.component === 'part1' && h.spacing === 1.5), 'set');
      d().setView('cut', { locked: false }); await H.wait(100);
    });
    await step('8 with a tool in hand the click is the tool\'s', async () => {
      d().clearSelection(); d().setTool({ kind: 'dimension', picks: [] }); await H.wait(100);
      await click(onHatch('cut', 45, 0.4)); check(!state().hatchPart && !lit(), 'no part chosen');
      d().setTool(null); await H.wait(100);
      await click(onHatch('cut', 20)); expectPart('cut', 'part2', 'plate<2> *');
    });
    return { pass: true, steps };
  } catch (error) { return { pass: false, steps, error: String(error?.message ?? error) }; }
}};
