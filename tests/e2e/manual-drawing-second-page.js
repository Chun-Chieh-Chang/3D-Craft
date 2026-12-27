// What is done to several things at once, and the commands of the ribbon, on the second page of a drawing: they worked on the first page whatever page was shown.
//   await __secondPage.run();   // -> { pass, steps: [{ name, pass }] }
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(root + 'tests/e2e/phase2-assembly.js?' + Date.now());
const H = window.__ui2, { store } = H;
const s = () => store.getState().drw, d = () => store.drawingStore, on = (i) => s().doc.pages[i];
const must = (ok, text) => { if (!ok) throw new Error(text); };
const notice = () => store.getState().notice?.text ?? '';
const tab = async (name) => { [...document.querySelectorAll('.command-bar .tabs > .menu > .tab')].find((b) => b.textContent === name).click(); await H.wait(120); };
const command = (text) => { const b = [...document.querySelectorAll('.command-bar button')].find((x) => x.textContent.includes(text)); must(b, `no ${text}`); return b; };
const ready = () => H.waitFor(() => s().doc.pages.every((p) => p.views.every((v) => s().features.has(v.id) && s().lines.get(v.id)) && p.dimensions.every((x) => s().elements.has(x.id))), 30000, 'the views');
const offsets = () => on(1).dimensions.map((x) => x.offset);
const pickAll = (ids) => d().pick(ids.map((id) => ({ kind: 'dimension', id })), 'replace');

window.__secondPage = { run: async () => {
  const steps = [];
  const step = async (name, fn) => { await fn(); steps.push({ name, pass: true }); await window.__shot?.(name); };
  let view, first;
  try {
    await step('1 a drawing whose first page is empty and whose second has a view with three dimensions', async () => {
      H.ready(); await H.project({ 'plate.3dbx': H.GOLDEN + 'locating-plate.3dbx' }); await H.open('plate.3dbx');
      await H.waitFor(() => store.getState().result?.mesh && !store.getState().rebuilding, 20000, 'the plate');
      await H.newDrawing(['top']); await H.waitFor(() => on(0).views.length === 1, 30000, 'the view'); await ready(); await d().fitSettled?.();
      view = on(0).views[0].id; d().addPage(); d().moveViewToPage(view, 1, [200, 150]); d().setActivePage(1); await ready();
      const x = s().features.get(view).filter((f) => f.type === 'plane' && f.axis === 'x').sort((a, b) => a.coord - b.coord), holes = s().features.get(view).filter((f) => f.type === 'circle' && f.full).sort((a, b) => a.centre[0] - b.centre[0]);
      // the longest is nearest the view: there is something to arrange
      for (const [b, offset] of [[x.at(-1).ref, -10], [holes.at(-1).ref, -17], [holes[0].ref, -24]]) must(d().addDimension(view, { kind: 'linear', a: x[0].ref, b, orientation: 'horizontal', offset }), notice());
      await ready(); first = JSON.stringify(on(0)); must(on(1).dimensions.length === 3 && on(0).views.length === 0, 'as meant');
    });
    await step('2 the commands that need a view can be pressed, though the first page has none', async () => {
      d().select(view); await H.wait(150); await tab('註記');
      for (const x of ['智慧型尺寸', '座標尺寸', '自動排列尺寸']) must(!command(x).disabled, `${x} is off`);
      await tab('視圖配置'); must(!command('投影').disabled, 'projected view is off');
    });
    await step('3 arranged by the button: the shortest is nearest now', async () => {
      await tab('註記'); const before = offsets(); command('自動排列尺寸').click(); await H.wait(250);
      const o = offsets(); must(JSON.stringify(o) !== JSON.stringify(before) && o[2] > o[1] && o[1] > o[0], `${before} -> ${o}: ${notice()}`);
    });
    await step('4 two changed at once, two deleted at once with Delete, and undone in one step', async () => {
      const ids = on(1).dimensions.map((x) => x.id);
      must(d().setDimensions(ids.slice(0, 2), { reference: true }), notice());
      must(on(1).dimensions.map((x) => !!x.reference).join() === 'true,true,false', 'both changed');
      pickAll(ids.slice(0, 2)); await H.wait(150);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true })); await H.wait(250);
      must(on(1).dimensions.length === 1 && on(1).dimensions[0].id === ids[2], `left: ${on(1).dimensions.map((x) => x.id)}: ${notice()}`);
      d().undo(); await H.wait(150); must(on(1).dimensions.length === 3, 'one undo brings both back');
    });
    await step('5 a view projected with its shift lands on this page; a section and a datum take letters no page has', async () => {
      const box = s().lines.get(view).box, mid = (box.min[1] + box.max[1]) / 2;
      d().addSection(view, [[box.min[0] - 5, mid], [box.max[0] + 5, mid]], undefined, { shift: [3, 0] }); await ready();
      must(on(1).views.length === 2 && on(1).sheet.shift?.[0] === 3, `the section: ${notice()}`);
      must(d().peekLabel() === 'B', 'the next letter from this page');
      must(d().addAnnotation({ view, kind: 'datum', label: d().nextDatumLabel(), at: [box.min[0], mid], angle: 180 }), notice());
      must(d().nextDatumLabel() === 'B', 'the next datum'); must(d().annotationsOf(view).length === 1, 'listed');
      d().setActivePage(0); must(d().peekLabel() === 'B' && d().nextDatumLabel() === 'B', 'and seen from the other page');
      must(JSON.stringify(on(0)) === first, 'nothing was done to the first page');
      H.next.save = 'plate.3dbd'; await H.action('檔案', '儲存檔案'); await H.waitFor(() => !s().dirty, 10000, 'the save');
    });
    return { pass: true, steps };
  } catch (e) {
    await window.__shot?.('failed'); steps.push({ name: `failed: ${e?.message ?? e}`, pass: false });
    return { pass: false, steps };
  }
} };
