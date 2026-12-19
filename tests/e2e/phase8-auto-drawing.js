// ADR 0283: 「自動產生工程圖」 in the File menu makes a whole drawing of the saved part in the kernel worker and opens it unsaved: views with their lines, dimensions that
// draw, a section where the plan wants one; saved, it opens again as any drawing. Grayed for a part with changes. It first asks which way the main view looks
// (ADR 0292): the directions best first, the suggestion chosen; a chosen direction and turn are what the drawing is made with, and Cancel makes none. Replayed in the app's page
// (http://127.0.0.1:5391, 1280×720; `npm run verify:ui` does it). Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/phase8-auto-drawing.js?' + Date.now());   // in a freshly loaded page
//   await __autoDrawing.run();   // -> { name, steps: [{ name, pass }], pass }

const here = new URL(import.meta.url).pathname;
const root = here.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2;
const { store } = H;
const M = (window.__autoDrawing = {});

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
const views = () => drw()?.doc.pages.flatMap((p) => p.views) ?? [];
const dimensions = () => drw()?.doc.pages.flatMap((p) => p.dimensions) ?? [];
/** Every view of the page on the screen has its lines. */
const drawn = () => {
  const page = drw() && H.page(drw().doc);
  return page?.views.length > 0 && page.views.every((v) => drw().lines.get(v.id));
};

/**
 * ADR 0292: answers the main view dialog — keeps the suggestion, or first picks the direction `main` and the turn `turn` — and gives the choices it listed.
 */
const answerMain = async (pick) => {
  await H.waitFor(() => store.getState().dialog === 'autoDrawing' && document.querySelector('[data-dialog="auto-drawing"]'), 60000, 'the main view dialog');
  const choices = store.getState().mainViewChoices;
  if (pick?.main) document.querySelector(`[data-dialog="auto-drawing"] [data-main="${pick.main}"] input`).click();
  if (pick?.turn) {
    const select = document.querySelector('[data-option="auto-drawing-turn"]');
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, pick.turn);
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
  await H.wait(100);
  await window.__shot?.(pick ? 'main view dialog, chosen' : 'main view dialog');
  await H.modalButton(pick?.cancel ? '取消' : '產生工程圖');
  return choices;
};
/** The main view: the first model view (the isometric is a model view too, inserted after it). */
const mainView = () => views().find((v) => !v.kind);

M.run = async () => {
  await step('1 the saved plate: 檔案 → 自動產生工程圖 opens an unsaved drawing with views, lines and dimensions', async () => {
    H.ready();
    await H.project({ '定位板.3dbx': `${H.GOLDEN}locating-plate.3dbx` });
    await H.open('定位板.3dbx');
    await H.waitFor(() => store.getState().result?.mesh, 20000, 'the part');
    await H.action('檔案', '自動產生工程圖');
    // without a project folder remembered from an earlier run the app asks for it, and the stand-in answers
    if (store.getState().folderRequest) await H.modalButton('選擇資料夾…');
    const choices = await answerMain();
    await H.waitFor(() => drw(), 120000, 'the drawing');
    await H.waitFor(drawn, 30000, 'the lines of its views');
    await H.waitFor(() => store.drawingStore.scene().dimensions.size > 0, 20000, 'the dimensions drawn');
    const failed = [...store.drawingStore.scene().dimensions.values()].filter((o) => 'error' in o);
    // the suggestion kept: the main view looks from the first of the six directions listed
    const facts = { views: views().length, dimensions: dimensions().length, failed, dirty: drw().dirty, file: drw().fileName, choices: choices.map((c) => c.direction), main: mainView()?.direction };
    return { pass: facts.views >= 3 && facts.dimensions >= 6 && failed.length === 0 && facts.dirty && facts.file === null && choices.length === 6 && facts.main === choices[0].direction, ...facts };
  });
  await step('1b a dimension taken from the part says which value it came from when selected (ADR 0293)', async () => {
    const d = store.drawingStore;
    const dim = dimensions().find((x) => x.source && !x.source.constraint);
    if (!dim) return { pass: false, error: 'no dimension records an extrusion depth', sources: dimensions().map((x) => x.source) };
    d.select(dim.view);
    d.selectDimension(dim.id);
    const line = await H.waitFor(() => document.querySelector('[data-field="dimSource"]'), 10000, 'the source line');
    await window.__shot?.('dimension source');
    const text = line.textContent;
    return { pass: text.startsWith('來自模型：') && text.endsWith('的深度') && d.dimensionSource(dim)?.name !== undefined, text };
  });
  await step('2 saved as 定位板.3dbd it is clean', async () => {
    H.next.save = '定位板.3dbd';
    await H.action('檔案', '儲存檔案');
    await H.waitFor(() => !drw().dirty && drw().fileName === '定位板.3dbd', 10000, 'the save');
    return { pass: true };
  });
  // ADR 0288: the general tolerance of the options goes into the title block; blank leaves it blank
  const made = async (saveAs) => {
    await H.open('定位板.3dbx');
    await H.waitFor(() => !drw() && store.getState().result?.mesh, 20000, 'the part again');
    await H.action('檔案', '自動產生工程圖');
    if (store.getState().folderRequest) await H.modalButton('選擇資料夾…');
    await answerMain();
    await H.waitFor(() => drw(), 120000, 'the drawing');
    await H.waitFor(drawn, 30000, 'the lines of its views');
    const title = { ...(H.page(drw().doc).title ?? {}) };
    H.next.save = saveAs;
    await H.action('檔案', '儲存檔案');
    await H.waitFor(() => !drw().dirty && drw().fileName === saveAs, 10000, 'the save');
    return title;
  };
  await step('2b with 通則公差 set in 選項, the drawing\'s title block has it', async () => {
    store.setOptions({ drawingGeneralTolerance: '  ISO 2768-m  ' });
    const title = await made('定位板-公差.3dbd');
    return { pass: title.generalTolerance === 'ISO 2768-m', title };
  });
  await step('2c with it blank, the title block field stays empty', async () => {
    store.setOptions({ drawingGeneralTolerance: '' });
    const title = await made('定位板-空白.3dbd');
    return { pass: !title.generalTolerance, title };
  });
  await step('2d the second direction listed, upright: the drawing is made from it, not turned', async () => {
    await H.open('定位板.3dbx');
    await H.waitFor(() => !drw() && store.getState().result?.mesh, 20000, 'the part again');
    await H.action('檔案', '自動產生工程圖');
    if (store.getState().folderRequest) await H.modalButton('選擇資料夾…');
    const listed = store.getState().mainViewChoices ?? (await H.waitFor(() => store.getState().mainViewChoices, 60000, 'the choices'));
    const second = listed[1].direction;
    await answerMain({ main: second, turn: 'upright' });
    await H.waitFor(() => drw(), 120000, 'the drawing');
    await H.waitFor(drawn, 30000, 'the lines of its views');
    const v = mainView();
    const facts = { second, main: v?.direction, orientation: v?.orientation ?? null };
    H.next.save = '定位板-主視.3dbd';
    await H.action('檔案', '儲存檔案');
    await H.waitFor(() => !drw().dirty && drw().fileName === '定位板-主視.3dbd', 10000, 'the save');
    return { pass: facts.main === second && facts.orientation === null, ...facts };
  });
  await step('2e Cancel makes no drawing', async () => {
    await H.open('定位板.3dbx');
    await H.waitFor(() => !drw() && store.getState().result?.mesh, 20000, 'the part again');
    await H.action('檔案', '自動產生工程圖');
    if (store.getState().folderRequest) await H.modalButton('選擇資料夾…');
    await answerMain({ cancel: true });
    await H.wait(1500);
    return { pass: !drw() && store.getState().dialog === null && store.getState().mainViewChoices === null };
  });
  await step('3 the saved part back with a change: the command is grayed, and says nothing was made', async () => {
    await H.open('定位板.3dbx');
    await H.waitFor(() => !drw() && store.getState().result?.mesh, 20000, 'the part again');
    const first = store.history.doc.features[0];
    store.execute({ type: 'renameFeature', featureId: first.id, name: `${first.name} 2` });
    await H.waitFor(() => store.getState().dirty, 10000, 'the change');
    await H.findCommand('檔案', '自動產生工程圖');
    let said = '';
    try {
      H.btn('自動產生工程圖');
    } catch (e) {
      said = e.message;
    }
    return { pass: said.startsWith('button disabled') && !drw(), said };
  });
  M.result = { name: 'phase8-auto-drawing', steps, pass: steps.every((s) => s.pass) };
  return M.result;
};
