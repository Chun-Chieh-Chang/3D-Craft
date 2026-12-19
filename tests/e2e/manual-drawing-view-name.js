// ADR 0297: the name of a model view and of a projected view is drawn only when its switch (「顯示視圖名稱」 in the properties panel) is on; it is off by default.
// A new drawing from a part has no names under its views; the switch brings one back for that view alone, and takes it away again; the name text (and its place) is
// kept while it is off. Replayed in the app's page (http://127.0.0.1:5391, 1280×720; `npm run verify:ui` does it). Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/manual-drawing-view-name.js?' + Date.now());   // in a freshly loaded page
//   await __manualDrawingViewName.run();   // -> { name, steps: [{ name, pass }], pass }

const here = new URL(import.meta.url).pathname;
const root = here.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2;
const { store } = H;
const M = (window.__manualDrawingViewName = {});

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
const view = (id) => page().views.find((v) => v.id === id);
/** The names drawn in the sheet's SVG: view id -> text. */
const names = () => Object.fromEntries([...document.querySelectorAll('[data-svg] [data-view-caption]')].map((el) => [el.getAttribute('data-view-caption'), el.textContent]));
const toggle = () => document.querySelector('[data-field="viewCaptionShow"]');
const textField = () => document.querySelector('[data-field="viewCaptionText"]');
const press = async () => {
  toggle().click();
  await H.wait(300);
};

M.run = async () => {
  let front, iso;
  await step('1 a new drawing has no names under its views', async () => {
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
    const none = Object.keys(names()).length === 0;
    return { pass: none && page().views.every((v) => !v.caption?.show), shown: names() };
  });

  await step('2 a chosen view has the switch, off, and no name field while it is off', async () => {
    d().select(front);
    await H.wait(300);
    return { pass: !!toggle() && !toggle().checked && !textField(), has: !!toggle(), checked: toggle()?.checked, field: !!textField() };
  });

  await step('3 switched on: that view’s name is drawn, and no other’s; the name field appears', async () => {
    await press();
    const n = names();
    return { pass: toggle().checked && Object.keys(n).join() === front && n[front] === view(front).name && !!textField() && view(front).caption?.show === true, n };
  });

  await step('4 the isometric view has its own switch', async () => {
    d().select(iso);
    await H.wait(300);
    const off = !!toggle() && !toggle().checked;
    await press();
    const n = names();
    return { pass: off && Object.keys(n).sort().join() === [front, iso].sort().join(), off, n };
  });

  await step('5 switched off: the name goes, and its text and place stay for when it is switched on again', async () => {
    d().select(front);
    await H.wait(300);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(textField(), '我的 <NAME>');
    textField().dispatchEvent(new Event('input', { bubbles: true }));
    await H.wait(60);
    textField().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await H.wait(300);
    const edited = names()[front] === `我的 ${view(front).name}`;
    await press();
    const gone = !(front in names()) && view(front).caption?.show === false && view(front).caption?.text === '我的 <NAME>';
    await press();
    const back = names()[front] === `我的 ${view(front).name}`;
    return { pass: edited && gone && back, edited, gone, back, n: names(), caption: view(front).caption };
  });

  await step('6 one switch is one step of undo, and redo puts it back', async () => {
    const was = JSON.stringify(view(front).caption);
    d().undo();
    await H.wait(300);
    const undone = view(front).caption?.show === false && !(front in names());
    d().redo();
    await H.wait(300);
    const redone = JSON.stringify(view(front).caption) === was && front in names();
    return { pass: undone && redone, undone, redone };
  });

  return { name: 'drawing-view-name', steps, pass: steps.every((s) => s.pass) };
};
