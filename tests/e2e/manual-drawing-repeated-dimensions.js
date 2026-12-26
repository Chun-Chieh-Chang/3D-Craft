// ADR 0310: 自動加入尺寸 of a view leaves out what another view of the part has already, on any page, and says how many. Replayed in the app's page
// (http://127.0.0.1:5391, 1280×720; `npm run verify:ui` does it). Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/manual-drawing-repeated-dimensions.js?' + Date.now());   // in a freshly loaded page
//   await __drawingRepeats.run();   // -> { pass, steps: [{ name, pass }] }
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(root + 'tests/e2e/phase2-assembly.js?' + Date.now());
const H = window.__ui2, { store } = H;
const M = await import(root + 'packages/model/src/index.ts');
const IO = await import(root + 'packages/io/src/index.ts');
const s = () => store.getState().drw, d = () => store.drawingStore, pg = () => H.page(s().doc);
const must = (ok, text) => { if (!ok) throw new Error(text); };
const notice = () => store.getState().notice?.text ?? '';
const viewOf = (direction) => pg().views.find((v) => v.direction === direction);
const of = (direction) => pg().dimensions.filter((x) => x.view === viewOf(direction).id);

/** A plate 40 × 30, 20 deep, with one Ø6 hole through it. */
const plate = () => {
  const pts = [['a', 0, 0], ['b', 40, 0], ['c', 40, 30], ['d', 0, 30], ['h', 12, 10]];
  return [
    { id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities: [...pts.map(([id, x, y]) => ({ id, type: 'point', x, y })), ...['a', 'b', 'c', 'd'].map((id, i) => ({ id: `l${i}`, type: 'line', p1: id, p2: ['b', 'c', 'd', 'a'][i] })), { id: 'c1', type: 'circle', center: 'h', radius: 3 }], constraints: pts.map(([id]) => ({ id: `f${id}`, type: 'fix', point: id })) },
    { id: 'e1', type: 'extrude', name: 'Plate', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '20' } },
  ].reduce((p, feature, index) => M.applyCommand(p, { type: 'insertFeature', index, feature }), M.createEmptyPart());
};
/** The view chosen and its 自動加入尺寸 pressed, as the panel does it. */
async function auto(direction) {
  d().select(viewOf(direction).id);
  await H.wait(200);
  const group = document.querySelector('[data-group="dimensions"]');
  if (!group.querySelector(':scope > .sw-group-body')?.offsetParent) group.querySelector('button').click();
  const button = await H.waitFor(() => { const b = document.querySelector('[data-action="autoDimension"]'); return b && !b.disabled ? b : null; }, 10000, 'the automatic dimensions');
  const details = button.closest('details');
  if (details) details.open = true;
  const positions = document.querySelector('[data-field="auto-positions"]');
  if (!positions.checked) positions.click();
  await H.wait(100);
  button.click();
  await H.wait(300);
}
const settled = () => H.waitFor(() => pg().dimensions.every((x) => { const o = d().scene().dimensions.get(x.id); return o && !('error' in o); }), 20000, 'every dimension drawn');
const values = (direction) => of(direction).map((x) => d().scene().dimensions.get(x.id).text).sort();

window.__drawingRepeats = { run: async () => {
  const steps = [];
  async function step(name, fn) { await fn(); steps.push({ name, pass: true }); await window.__shot?.(name); }
  try {
    await step('1 the first view gets all of its dimensions', async () => {
      H.ready();
      await H.project({});
      await H.writeAt('plate.3dbx', await IO.writePartFile(plate()));
      await H.open('plate.3dbx');
      await H.waitFor(() => store.getState().result?.mesh && !store.getState().rebuilding, 20000, 'the plate');
      await H.newDrawing(['front', 'top', 'back']);
      await H.waitFor(() => pg().views.length === 3 && pg().views.every((v) => s().features.has(v.id) && s().lines.get(v.id)), 30000, 'the three views');
      await auto('front');
      await settled();
      must(JSON.stringify(values('front').map((x) => x.split(' ')[0])) === JSON.stringify(['10', '12', '30', '40', 'Ø6']), `front: ${values('front')}`);
      must(!notice().includes('已標在其他視圖'), notice());
    });
    await step('2 the top view gets only the depth, and says the width is on the sheet', async () => {
      const before = JSON.stringify(of('front'));
      await auto('top');
      await settled();
      must(values('top').includes('20') && !values('top').includes('40'), `top: ${values('top')}`);
      must(/[1-9]\d* 個尺寸已標在其他視圖/.test(notice()), notice());
      must(JSON.stringify(of('front')) === before, 'the dimensions there already are as they were');
    });
    await step('3 the back view: the hole and both sizes are written; only its place from the other end is new', async () => {
      await auto('back');
      await settled();
      must(!values('back').some((x) => x === '40' || x === '30' || x.startsWith('Ø')), `back: ${values('back')}`);
      must(JSON.stringify(values('back')) === JSON.stringify(['28']), `back: ${values('back')}`);
    });
    await step('4 the width of the front view taken away: the top view gets it now; pressed again nothing is new and nothing is in the way', async () => {
      const width = of('front').find((x) => d().scene().dimensions.get(x.id).text === '40');
      d().deleteDimensions([width.id]);
      await auto('top');
      await settled();
      must(values('top').includes('40'), `top: ${values('top')}`);
      const n = pg().dimensions.length;
      await auto('front');
      must(pg().dimensions.length === n && notice() === '1 個尺寸已標在其他視圖，未重複加入', notice());
    });
    await step('5 a reference dimension does not count as written', async () => {
      const width = of('top').find((x) => d().scene().dimensions.get(x.id).text === '40');
      d().setDimension(width.id, { reference: true });
      await auto('front');
      await settled();
      must(values('front').includes('40'), `front: ${values('front')}`);
      H.next.save = 'plate.3dbd';
      await H.action('檔案', '儲存檔案');
      await H.waitFor(() => !s().dirty, 10000, 'the save');
    });
    return { pass: true, steps };
  } catch (e) {
    await window.__shot?.('failed');
    steps.push({ name: `failed: ${e?.message ?? e}`, pass: false });
    return { pass: false, steps };
  }
} };
