// 「依零件配色」 in the real interface: a plate and two copies of a pin, the switch of the view bar. Run it in a freshly loaded app page
// (http://127.0.0.1:5391, viewport 1280×720):
//
//   await __colorByPart.run();

const here = new URL(import.meta.url).pathname;
const root = here.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2;
const { store } = H;
const model = await import(`${root}packages/model/src/index.ts`);
const io = await import(`${root}packages/io/src/index.ts`);
const T = (window.__colorByPart = {});

const PLATE = '定位板.3dbx';
const PIN = '削邊銷.3dbx';
const chip = () => document.querySelector('.view-options [data-action="color-by-part"]');
const colors = () => Object.fromEntries([...store.viewer.instances].map(([id, i]) => [id, i.body.material.color.getHexString()]));
const mode = async (value) => {
  const select = document.querySelector('.view-options select');
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, value);
  select.dispatchEvent(new Event('change', { bubbles: true }));
  await H.wait(150);
};
/** How many pixels of the rendered picture are strongly colored (the grey body, the edges and the background are not). */
const saturated = async () => {
  const image = await createImageBitmap(await store.viewer.snapshot());
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const d = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
  let n = 0;
  for (let i = 0; i < d.length; i += 4) if (Math.max(d[i], d[i + 1], d[i + 2]) - Math.min(d[i], d[i + 1], d[i + 2]) > 45) n++;
  return n;
};

T.run = async () => {
  H.ready();
  store.setOptions({ colorByPart: false });
  await H.project({ [PLATE]: `${H.GOLDEN}locating-plate.3dbx`, [PIN]: `${H.GOLDEN}diamond-pin.3dbx` });
  const at = (position) => ({ position, rotation: model.IDENTITY_ROTATION });
  let doc = model.createEmptyAssembly();
  doc = model.applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: 'f1', path: PLATE }, component: { id: 'plate', file: 'f1', instance: 1, fixed: true, placement: at([0, 0, 0]) } });
  doc = model.applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: 'f2', path: PIN }, component: { id: 'pin1', file: 'f2', instance: 1, fixed: false, placement: at([-90, 40, 0]) } });
  doc = model.applyAssemblyCommand(doc, { type: 'insertComponent', component: { id: 'pin2', file: 'f2', instance: 2, fixed: false, placement: at([90, 40, 0]) } });
  await H.writeAt('colors.3dba', await io.writeAssemblyFile(doc));
  await H.open('colors.3dba');
  await H.waitFor(() => store.viewer.instances.size === 3, 20000, 'three components in the view');
  store.viewer.fitAll();
  await H.wait(300);

  H.check(chip()?.textContent === '依零件配色' && chip().getAttribute('aria-pressed') === 'false', 'the switch is in the view bar, off at first');
  const grey = colors();
  H.check(new Set(Object.values(grey)).size === 1, `all one color at first: ${JSON.stringify(grey)}`);
  const greyPixels = await saturated();

  chip().click();
  await H.wait(200);
  const on = colors();
  H.check(chip().getAttribute('aria-pressed') === 'true' && chip().classList.contains('active'), 'the switch shows it is on');
  H.check(on.pin1 === on.pin2 && on.plate !== on.pin1 && on.plate !== grey.plate && on.pin1 !== grey.pin1, `one color a part: ${JSON.stringify(on)}`);
  const colorPixels = await saturated();
  H.check(colorPixels > greyPixels + 2000, `the picture is colored: ${greyPixels} → ${colorPixels}`);
  if (window.__shot) await window.__shot('color-by-part');

  // what marks a state still shows over the part's color, and gives it back
  store.assembly.select('pin1');
  await H.wait(150);
  H.check(colors().pin1 !== on.pin1 && colors().pin2 === on.pin2, `the selected one is marked: ${JSON.stringify(colors())}`);
  store.assembly.select(null);
  await H.wait(150);
  H.check(colors().pin1 === on.pin1, 'and has its color again');

  // 塗彩 draws no edges: none in grey over the colors; 移除隱藏線 is paper; back again
  const edges = () => store.viewer.instances.get('plate').edges.material;
  await mode('shaded');
  H.check(!edges().visible && colors().plate === on.plate, 'shaded: colored, no edges drawn');
  await mode('hiddenRemoved');
  H.check(edges().visible && colors().plate === grey.plate, 'hidden lines removed: no part colors');
  await mode('shadedEdges');
  H.check(edges().visible && colors().plate === on.plate, 'shaded with edges: colors and edges');

  H.check(!H.asm().dirty && H.asm().doc.components.length === 3, 'display only: the assembly is not changed');
  chip().click();
  await H.wait(200);
  H.check(JSON.stringify(colors()) === JSON.stringify(grey), 'off: as before');
  await mode('shaded');
  H.check(edges().visible, 'off, shaded: the edges are drawn in the body color as before');
  await mode('shadedEdges');
  return { on, greyPixels, colorPixels };
};
