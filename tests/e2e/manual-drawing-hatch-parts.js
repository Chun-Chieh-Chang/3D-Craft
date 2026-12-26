// The hatching of one part in one section view of an assembly (ADR 0311): the panel, the lines on the page, other sections, the detail, save and reopen.
// await __hatchParts.run();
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
  el.scrollIntoView({ block: 'nearest' });
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true })); await H.wait(60);
  el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); await H.wait(150);
}
async function choose(index) {
  const el = field('hatchPart'); check(el, 'the part list is shown');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, el.options[index].value);
  el.dispatchEvent(new Event('change', { bubbles: true })); await H.wait(100);
}
/** The slopes of the two-point lines the page really shows inside a view's box, left and right of its middle. */
function slopes(id) {
  const p = d().scene().placed.get(id), h = d().scene().scene.height;
  const out = [new Set(), new Set()];
  const thin = Math.min(...[...document.querySelectorAll('[data-svg] svg polyline')].map((e) => Number(e.getAttribute('stroke-width'))));
  for (const e of document.querySelectorAll('[data-svg] svg polyline')) {
    const q = e.getAttribute('points').trim().split(/[ ,]+/).map(Number);
    if (q.length !== 4 || Number(e.getAttribute('stroke-width')) !== thin) continue; // the plate's own chamfers are at 45 degrees too, in thick lines
    const mx = (q[0] + q[2]) / 2, my = h - (q[1] + q[3]) / 2;
    if (Math.abs(mx - p.at[0]) > p.w / 2 || Math.abs(my - p.at[1]) > p.h / 2) continue;
    const a = Math.round((Math.atan2(q[1] - q[3], q[2] - q[0]) * 180 / Math.PI + 360) % 180);
    if (a % 90) out[mx < p.at[0] ? 0 : 1].add(a);
  }
  return out.map((s) => [...s].sort((a, b) => a - b).join());
}
const expectSlopes = (id, left, right) => { const s = slopes(id); check(s[0] === left && s[1] === right, `${id}: ${JSON.stringify(s)} instead of ${left} | ${right}`); };
async function select(id) { d().select(id); await H.wait(150); }
window.__hatchParts = { run: async () => {
  const steps = [];
  const step = async (name, fn) => { try { await fn(); steps.push({ name, pass: true }); await window.__shot?.(name); } catch (error) { steps.push({ name, pass: false, error: String(error?.stack ?? error) }); throw error; } };
  try {
    await step('1 an assembly of two plates with two sections and a detail', async () => {
      H.ready(); await H.project({ 'plate.3dbx': H.GOLDEN + 'locating-plate.3dbx' });
      let asm = M.createEmptyAssembly();
      for (let i = 0; i < 2; i++) asm = M.applyAssemblyCommand(asm, { type: 'insertComponent', ...(i === 0 ? { file: { id: 'file1', path: 'plate.3dbx' } } : {}), component: { id: `part${i + 1}`, file: 'file1', instance: i + 1, fixed: true, placement: { position: [130 * i, 0, 0], rotation: [0, 0, 0, 1] } } });
      await H.writeAt('assembly.3dba', await IO.writeAssemblyFile(asm)); await H.open('assembly.3dba'); await H.loaded();
      await H.newDrawing(['top']); await H.waitFor(() => pg().views.length === 1 && state().lines.get(pg().views[0].id), 30000, 'top view');
      const top = pg().views[0]; d().setView(top.id, { at: [140, 230] });
      const box = state().lines.get(top.id).box, mid = (box.min[1] + box.max[1]) / 2;
      const cut = (id, y, at) => ({ id, name: id, kind: 'section', parent: top.id, line: [[box.min[0] - 5, y], [box.max[0] + 5, y]], label: id === 'cut' ? 'A' : 'B', at });
      check(d().execute({ type: 'insertViews', views: [cut('cut', mid, [140, 150]), cut('other', mid + 2, [140, 80])] }), 'two sections');
      await H.waitFor(() => ['cut', 'other'].every((id) => state().lines.get(id)?.cutRegions?.length === 2), 30000, 'native cuts');
      const c = state().lines.get('cut').box;
      check(d().execute({ type: 'insertViews', views: [{ id: 'detail', name: 'detail', kind: 'detail', parent: 'cut', centre: [(c.min[0] + c.max[0]) / 2, (c.min[1] + c.max[1]) / 2], radius: 30, label: 'C', at: [340, 150] }] }), 'detail');
      await H.wait(200);
      for (const id of ['cut', 'other', 'detail']) expectSlopes(id, '45', '135');
    });
    await step('2 the panel names both parts and changes only the chosen one, only here', async () => {
      await select('cut');
      const names = [...field('hatchPart').options].map((o) => o.textContent);
      check(names.join() === 'plate<1>,plate<2>', `names: ${names}`);
      await choose(1);
      check(field('hatchPartAngle').value === '135' && field('hatchPartSpacing').value === '3', 'starts from what is drawn');
      await edit('hatchPartAngle', '20');
      check(JSON.stringify(view('cut').hatchParts) === JSON.stringify([{ component: 'part2', angle: 20 }]), 'only what was typed is stored');
      await edit('hatchPartSpacing', '1.5');
      check(JSON.stringify(view('cut').hatchParts) === JSON.stringify([{ component: 'part2', angle: 20, spacing: 1.5 }]), 'stored for that part alone');
      expectSlopes('cut', '45', '20'); expectSlopes('detail', '45', '20'); expectSlopes('other', '45', '135');
      check(field('hatchPart').selectedOptions[0].textContent === 'plate<2> *', 'marked in the list');
    });
    await step('3 a wrong value is refused where it is typed', async () => {
      await edit('hatchPartSpacing', '0');
      check(field('hatchPartSpacing').getAttribute('aria-invalid') === 'true' && store.getState().notice?.kind === 'error' && view('cut').hatchParts[0].spacing === 1.5, 'refused, nothing changed');
      await edit('hatchPartSpacing', '1.5');
      check(field('hatchPartSpacing').getAttribute('aria-invalid') === 'false', 'recovered');
    });
    await step('4 the detail may differ, and goes back to its section', async () => {
      await select('detail'); await choose(1);
      check(field('hatchPartAngle').value === '20' && document.querySelector('[data-action="resetHatchPart"]').disabled, 'has its section\'s');
      await edit('hatchPartAngle', '70');
      expectSlopes('detail', '45', '70'); expectSlopes('cut', '45', '20');
      document.querySelector('[data-action="resetHatchPart"]').click(); await H.wait(150);
      expectSlopes('detail', '45', '20');
    });
    await step('5 saved and opened again', async () => {
      H.next.save = 'parts.3dbd'; await H.action('檔案', '儲存檔案'); await H.waitFor(() => !state().dirty, 10000, 'save'); await H.open('parts.3dbd');
      await H.waitFor(() => ['cut', 'other'].every((id) => state()?.lines.get(id)?.cutRegions?.length === 2), 30000, 'cuts again');
      await H.wait(300);
      expectSlopes('cut', '45', '20'); expectSlopes('detail', '45', '20'); expectSlopes('other', '45', '135');
    });
    await step('6 automatic again, one undo brings it back', async () => {
      await select('cut'); await choose(1);
      document.querySelector('[data-action="resetHatchPart"]').click(); await H.wait(150);
      check(!view('cut').hatchParts, 'nothing left in the file'); expectSlopes('cut', '45', '135');
      d().undo(); await H.wait(150); expectSlopes('cut', '45', '20');
    });
    return { pass: true, steps };
  } catch (error) { return { pass: false, steps, error: String(error?.message ?? error) }; }
}};
