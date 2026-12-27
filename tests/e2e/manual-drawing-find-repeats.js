// ADR 0322: 「重複的尺寸」 lists the dimensions a saved drawing gives twice, on any page; the user ticks the ones to delete. Replayed in the app's page
// (`npm run verify:ui` does it). Not a Vitest test.
//   await __findRepeats.run();   // -> { pass, steps: [{ name, pass }] }
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(root + 'tests/e2e/phase2-assembly.js?' + Date.now());
const H = window.__ui2, { store } = H;
const M = await import(root + 'packages/model/src/index.ts');
const IO = await import(root + 'packages/io/src/index.ts');
const s = () => store.getState().drw, d = () => store.drawingStore, dims = () => s().doc.pages.flatMap((p) => p.dimensions);
const must = (ok, text) => { if (!ok) throw new Error(text); };
const notice = () => store.getState().notice?.text ?? '';
const known = () => H.waitFor(() => s().doc.pages.every((p) => p.views.every((v) => s().features.has(v.id) && s().lines.get(v.id))) && dims().every((x) => s().elements.has(x.id)), 30000, 'what the views show');
const visible = (el) => { if (!el) return false; const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return r.width > 0 && !!at && (el === at || el.contains(at) || at.contains(el)); };
const list = () => document.querySelector('[data-field="repeats"]');
/** The list as a user reads it: a group per entry, a row as [text, where, kept, can be ticked]. */
const read = () => [...list().querySelectorAll('[data-repeat-group]')].map((g) => [...g.querySelectorAll('[data-repeat]')].map((r) => [r.querySelector('.repeat-text').textContent, r.querySelector('.repeat-what .muted').textContent, !!r.querySelector('[data-keep]'), !r.querySelector('input').disabled]));
const row = (id) => { const r = list().querySelector(`[data-repeat="${id}"]`); must(r, `no row of ${id}`); return r; };
const tick = async (id) => { row(id).querySelector('input').click(); await H.wait(80); };
const del = () => document.querySelector('[data-action="deleteRepeats"]');
/** The command of the 註記 tab. */
async function press() {
  [...document.querySelectorAll('.command-bar .tabs > .menu > .tab')].find((b) => b.textContent === '註記').click(); await H.wait(100);
  const b = [...document.querySelectorAll('.command-bar button')].find((x) => x.textContent.includes('重複的尺寸'));
  must(b && visible(b), 'the button is on the Annotation tab'); must(!b.disabled, 'the button can be pressed');
  b.click(); await H.wait(250);
}
/** A plate 40 × 30, 20 deep, with one Ø6 hole through it. */
const plate = () => {
  const pts = [['a', 0, 0], ['b', 40, 0], ['c', 40, 30], ['d', 0, 30], ['h', 12, 10]];
  return [
    { id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities: [...pts.map(([id, x, y]) => ({ id, type: 'point', x, y })), ...['a', 'b', 'c', 'd'].map((id, i) => ({ id: `l${i}`, type: 'line', p1: id, p2: ['b', 'c', 'd', 'a'][i] })), { id: 'c1', type: 'circle', center: 'h', radius: 3 }], constraints: pts.map(([id]) => ({ id: `f${id}`, type: 'fix', point: id })) },
    { id: 'e1', type: 'extrude', name: 'Plate', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '20' } },
  ].reduce((p, feature, index) => M.applyCommand(p, { type: 'insertFeature', index, feature }), M.createEmptyPart());
};
const planes = (view, axis) => s().features.get(view).filter((f) => f.type === 'plane' && f.axis === axis).sort((a, b) => a.coord - b.coord).map((f) => f.ref);
const round = (view) => s().features.get(view).find((f) => f.type === 'circle').ref;

window.__findRepeats = { run: async () => {
  const steps = [];
  const step = async (name, fn) => { await fn(); steps.push({ name, pass: true }); await window.__shot?.(name); };
  let front, top, back;
  try {
    await step('1 a drawing of two pages that gives the width three times and the hole twice, saved and opened again', async () => {
      H.ready(); await H.project({});
      await H.writeAt('plate.3dbx', await IO.writePartFile(plate())); await H.open('plate.3dbx');
      await H.waitFor(() => store.getState().result?.mesh && !store.getState().rebuilding, 20000, 'the plate');
      await H.newDrawing(['front', 'top', 'back']); await H.waitFor(() => H.page(s().doc).views.length === 3, 30000, 'three views');
      await known(); await d().fitSettled?.();
      [front, top, back] = ['front', 'top', 'back'].map((x) => H.page(s().doc).views.find((v) => v.direction === x).id);
      d().addPage(); d().moveViewToPage(back, 1, [200, 150]); d().setActivePage(0); await known();
      const wide = (view, offset) => { const [a, b] = planes(view, 'x'); return { kind: 'linear', a, b, orientation: 'horizontal', offset }; };
      const [lo, hi] = planes(front, 'y');
      const make = (id, view, x) => ({ id, view, ...x });
      const add = (pageIndex, dimensions) => must(d().execute({ type: 'insertDimensions', pageIndex, dimensions }), `inserted: ${notice()}`);
      add(0, [make('dim101', front, wide(front, -10)), make('dim102', front, { kind: 'diameter', ref: round(front), angle: 45 }), make('dim103', front, { kind: 'linear', a: lo, b: hi, orientation: 'vertical', offset: 10 }), make('dim104', top, wide(top, -10))]);
      add(1, [make('dim105', back, { ...wide(back, -10), tolerance: { type: 'bilateral', upper: 0.1, lower: -0.1 } }), make('dim106', back, { kind: 'diameter', ref: round(back), angle: 45 })]);
      await known();
      H.next.save = 'old.3dbd'; await H.action('檔案', '儲存檔案'); await H.waitFor(() => !s().dirty, 10000, 'the save');
      await H.open('plate.3dbx'); await H.waitFor(() => !s(), 10000, 'the drawing closed');
      await H.open('old.3dbd'); await H.waitFor(() => s() && dims().length === 6, 20000, 'the drawing'); await known();
      must(!list(), 'nothing is shown until it is asked for');
    });
    await step('2 the button lists two groups, with where each is and which to keep; nothing is ticked and nothing changed', async () => {
      const before = JSON.stringify(s().doc);
      await press();
      must(visible(list()?.querySelector('[data-repeat]')), 'the list is in sight');
      const got = read(); must(got.length === 2, `groups: ${JSON.stringify(got)}`);
      const [w, h] = got;
      must(w.length === 3 && w[0][0] === '40' && w[2][0].startsWith('40') && w[2][0] !== '40', `width: ${JSON.stringify(w)}`);
      must(JSON.stringify(w.map((r) => r[2])) === '[false,false,true]', `the one with the tolerance is kept: ${JSON.stringify(w)}`);
      must(h.length === 2 && h.every((r) => r[0].startsWith('Ø6')) && h[0][2] && !h[1][2], `hole: ${JSON.stringify(h)}`);
      const pageName = (i) => s().doc.pages[i].name ?? '';
      must(w[0][1] !== w[2][1] && w[2][1].includes(pageName(1) || '2'), `where: ${JSON.stringify(w)}`);
      must(list().querySelectorAll('input:checked').length === 0 && del().disabled, 'nothing ticked');
      must(list().querySelectorAll('[data-field="repeatsDiffer"]').length === 1, 'the tolerance is pointed out');
      must(!list().querySelector('[data-field="repeatsIncomplete"]'), 'all is known');
      must(JSON.stringify(s().doc) === before && !s().dirty, 'nothing changed');
    });
    await step('3 a click on a row goes to its page and lights the dimension; the list stays', async () => {
      row('dim105').click(); await H.wait(400);
      must(s().activePageIndex === 1 && s().dimension === 'dim105', `page ${s().activePageIndex}, ${s().dimension}`);
      must(row('dim105').classList.contains('selected') && visible(row('dim105')), 'the row is marked and in sight');
      must(list().querySelectorAll('input:checked').length === 0, 'a click on a row ticks nothing');
      must(!s().dirty, 'nothing changed');
    });
    await step('4 all of a group ticked cannot be deleted', async () => {
      await tick('dim102'); await tick('dim106');
      must(list().querySelector('[data-field="repeatsLost"]') && del().disabled, 'refused');
      must(!d().deleteRepeats(['dim102', 'dim106']) && dims().length === 6, 'nor by asking the store');
      await tick('dim102');
      must(!list().querySelector('[data-field="repeatsLost"]') && !del().disabled, 'one left: it may go');
    });
    await step('5 those ticked, on both pages, go as one step; undo brings them back', async () => {
      await tick('dim101'); await tick('dim104');
      must(del().textContent.includes('3'), del().textContent);
      del().click(); await H.wait(400);
      must(JSON.stringify(dims().map((x) => x.id)) === JSON.stringify(['dim102', 'dim103', 'dim105']), `left: ${dims().map((x) => x.id)}`);
      must(notice().includes('3'), notice());
      must(list().querySelector('[data-field="repeatsNone"]') && read().length === 0, 'none left');
      d().undo(); await known(); await H.wait(200);
      must(dims().length === 6 && read().length === 2, 'one undo brings all three back');
      must(list().querySelectorAll('input:checked').length === 0, 'and none is ticked');
      d().redo(); await H.wait(300); must(dims().length === 3, 'redone');
    });
    await step('6 closed by its button, and by the command pressed again', async () => {
      document.querySelector('[data-action="closeRepeats"]').click(); await H.wait(150); must(!list(), 'closed');
      await press(); must(list(), 'open'); await press(); must(!list(), 'closed again');
      H.next.save = 'old.3dbd'; await H.action('檔案', '儲存檔案'); await H.waitFor(() => !s().dirty, 10000, 'the save');
    });
    return { pass: true, steps };
  } catch (e) {
    await window.__shot?.('failed'); steps.push({ name: `failed: ${e?.message ?? e}`, pass: false });
    return { pass: false, steps };
  }
} };
