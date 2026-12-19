// ADR 0279: the PCD of a bolt circle from the dimension panel. Replayed in the app's page (http://127.0.0.1:5391, 1280×720; `npm run verify:ui` does it).
// Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/manual-drawing-pcd.js?' + Date.now());   // in a freshly loaded page
//   await __drawingPcd.run();   // -> { pass, steps: [{ name, pass }] }
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(root + 'tests/e2e/phase2-assembly.js?' + Date.now());
const H = window.__ui2, { store } = H;
const M = await import(root + 'packages/model/src/index.ts');
const IO = await import(root + 'packages/io/src/index.ts');
const s = () => store.getState().drw, d = () => store.drawingStore, pg = () => H.page(s().doc);
const must = (ok, text) => { if (!ok) throw new Error(text); };
const close = (a, b) => Math.abs(a - b) < 1e-6;
const field = (name) => document.querySelector(`[data-field="${name}"]`);
const outcome = (id) => d().scene().dimensions.get(id);
const pitchDim = () => pg().dimensions.find((x) => x.kind === 'diameter' && x.pitch);

/** A round flange 3 mm thick with a Ø10 bore and six Ø3 holes on a Ø36 circle, the first of them at `start` degrees. */
function flange(start) {
  const circle = (id, x, y, radius) => [{ id: `${id}p`, type: 'point', x, y }, { id, type: 'circle', center: `${id}p`, radius }];
  const entities = [...circle('outer', 0, 0, 25), ...circle('bore', 0, 0, 5)];
  for (let i = 0; i < 6; i++) {
    const a = ((start + 60 * i) * Math.PI) / 180;
    entities.push(...circle(`h${i}`, 18 * Math.cos(a), 18 * Math.sin(a), 1.5));
  }
  let part = M.createEmptyPart();
  part = M.applyCommand(part, { type: 'insertFeature', index: 0, feature: { id: 's', name: 'profile', type: 'sketch', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities, constraints: [] } });
  return M.applyCommand(part, { type: 'insertFeature', index: 1, feature: { id: 'e', name: 'flange', type: 'extrude', suppressed: false, sketch: 's', op: 'boss', dir1: { type: 'blind', depth: '3' } } });
}

/** A new drawing of that flange with its front view chosen and the panel's element lists open. */
async function drawingOfFlange(name, start) {
  await H.writeAt(name, await IO.writePartFile(flange(start)));
  await H.open(name);
  await H.waitFor(() => store.getState().result?.mesh && !store.getState().rebuilding, 20000, 'the flange');
  await H.newDrawing(['front']);
  await H.waitFor(() => pg().views.length === 1 && s().features.has(pg().views[0].id), 30000, 'the front view and its features');
  const view = pg().views[0];
  d().select(view.id);
  await H.wait(200);
  const group = document.querySelector('[data-group="dimensions"]');
  if (!group.querySelector(':scope > .sw-group-body')?.offsetParent) group.querySelector('button').click();
  await H.waitFor(() => document.querySelector('[data-group="dimByList"]'), 10000, 'the dimension panel');
  document.querySelector('[data-group="dimByList"]').open = true;
  await H.wait(100);
  return view;
}

window.__drawingPcd = { run: async () => {
  const steps = [];
  let view;
  async function step(name, fn) { await fn(); steps.push({ name, pass: true }); await window.__shot?.(name); }
  try {
    await step('1 the panel lists the bolt circle of the view', async () => {
      H.ready();
      await H.project({});
      view = await drawingOfFlange('flange.3dbx', 0);
      const options = [...(field('dimPitch')?.options ?? [])].map((o) => o.textContent);
      must(options.length === 1 && options[0] === 'PCD Ø36 · 6×Ø3（x 0, y 0）', `one bolt circle: ${JSON.stringify(options)}`);
      must(field('dimPitchHelp').textContent.startsWith('PCD 只定孔的位置'), 'the help of a circle that has a hole on a centre line');
      field('dimPitch').scrollIntoView({ block: 'center' });
      must(field('dimPitch').getBoundingClientRect().height > 0, 'the row is on screen');
      const side = document.querySelector('[data-drawing-panel]').getBoundingClientRect(), add = document.querySelector('[data-action="addPitch"]').getBoundingClientRect();
      must(field('dimPitchHelp').getBoundingClientRect().right <= side.right, 'the hint wraps inside the sidebar');
      must(add.width > 0 && add.left >= side.left && add.right <= side.right, `the button is inside the sidebar: ${add.right} of ${side.right}`);
    });
    await step('2 its button writes PCD Ø36 on the sheet, once', async () => {
      const button = document.querySelector('[data-action="addPitch"]');
      must(button.textContent === 'PCD 節圓直徑', button.textContent);
      button.click();
      await H.waitFor(() => pitchDim() && outcome(pitchDim().id)?.value !== undefined, 10000, 'the pitch circle diameter');
      const o = outcome(pitchDim().id);
      must(close(o.value, 36) && o.text === 'PCD Ø36', `value ${o.value}, text ${o.text}`);
      must([...document.querySelectorAll('[data-svg] svg text')].some((t) => t.textContent === 'PCD Ø36'), 'the text is on the sheet');
      await H.waitFor(() => document.querySelector('[data-action="addPitch"]').disabled, 5000, 'the button off once it is there');
    });
    await step('3 a PCD offers no callout, count or radius', async () => {
      d().selectDimension(pitchDim().id);
      await H.waitFor(() => field('dimAngle'), 5000, 'the properties of the dimension');
      for (const name of ['dimCallout', 'dimCount', 'dimDisplayKind']) must(!field(name), `${name} is not offered`);
    });
    await step('4 automatic dimensions still size the holes; a mixed choice offers no diameter / radius switch', async () => {
      d().selectDimension(null);
      d().autoDimension(view.id, { overall: false, holes: true, positions: false });
      await H.waitFor(() => pg().dimensions.some((x) => x.kind === 'diameter' && !x.pitch && close(outcome(x.id)?.value ?? 0, 3)), 15000, 'the diameter of the holes');
      const hole = pg().dimensions.find((x) => x.kind === 'diameter' && !x.pitch && close(outcome(x.id)?.value ?? 0, 3));
      d().pick([{ kind: 'dimension', id: hole.id }]);
      d().pick([{ kind: 'dimension', id: pitchDim().id }], 'toggle');
      await H.waitFor(() => field('batchPrecision'), 5000, 'the properties of two dimensions');
      must(!field('batchDisplayKind'), 'no switch for a choice with a PCD in it');
      const at = outcome(pitchDim().id).items.find((i) => i.kind === 'text').at;
      d().selectDimension(pitchDim().id);
      await H.wait(150);
      const r = document.querySelector('[data-svg] svg').getBoundingClientRect();
      const [x, y] = [r.left + (at[0] / 420) * r.width, r.top + ((297 - at[1]) / 297) * r.height];
      for (const type of ['pointermove', 'pointerdown', 'pointerup']) {
        document.querySelector('[data-drawing-canvas]').dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 31, button: type === 'pointermove' ? 0 : 2, buttons: type === 'pointerdown' ? 2 : 0, bubbles: true }));
        await H.wait(80);
      }
      const menu = await H.waitFor(() => document.querySelector('[data-drawing-menu]'), 5000, 'the menu of the dimension');
      must(menu.querySelector('[data-action="menuReference"]') && !menu.querySelector('[data-action="menuDisplayRadius"]'), 'the dimension menu, without a radius choice');
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await step('5 it is still there after saving and reopening', async () => {
      H.next.save = 'flange.3dbd';
      await H.action('檔案', '儲存檔案');
      await H.waitFor(() => !s().dirty, 10000, 'saved drawing');
      await H.action('檔案', '新零件');
      await H.open('flange.3dbd');
      await H.waitFor(() => s()?.fileName === 'flange.3dbd' && pitchDim() && outcome(pitchDim().id)?.value !== undefined, 30000, 'the reopened PCD');
      must(outcome(pitchDim().id).text === 'PCD Ø36', outcome(pitchDim().id).text);
    });
    await step('6 with no hole on a centre line the panel says a start angle is needed', async () => {
      await H.action('檔案', '新零件');
      await drawingOfFlange('turned.3dbx', 15);
      must(field('dimPitchHelp').textContent.startsWith('這個螺栓圓沒有孔在中心線上'), field('dimPitchHelp').textContent);
    });
    return { pass: true, steps };
  } catch (error) {
    return { pass: false, steps, error: String(error?.stack ?? error) };
  }
} };
