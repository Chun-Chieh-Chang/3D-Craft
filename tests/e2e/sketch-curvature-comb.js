// Curvature combs (ADR 0320), turned on from the ribbon and the right-click menu and read off the screen.
// await __comb.join();
// await __comb.panel();
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'phase1-demo-parts.js?' + Date.now());
const H = window.__ui, { store } = H;
const check = (ok, message) => { if (!ok) throw new Error(message); };
const view = () => store.sketcher.getView();
const geometry = () => store.getState().sketchSolve.geometry;
const box = () => document.querySelector('[data-sketch-comb]');
const marks = () => [...document.querySelectorAll('.overlay-label.comb')].map((e) => e.textContent);
const begin = async (x, y, w) => { H.ready(); await H.action('檔案', '新零件'); await H.treeClick('前基準面'); await H.action('草圖', '草圖'); await H.frameSketch(x, y, w); store.setOptions({ automaticRelations: false }); };
const add = async (points, entities, constraints = []) => { store.execute({ type: 'addSketchItems', featureId: H.sketch().id, entities: [...points.map((p, i) => ({ id: `p${i + 1}`, type: 'point', x: p[0], y: p[1] })), ...entities], constraints }); await H.waitFor(() => geometry()?.get(entities[0].id), 5000, 'the solve'); await H.solved(); };
const slide = async (name, value) => { const e = box().querySelector(`input[name=${name}]`); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(e, String(value)); e.dispatchEvent(new Event('input', { bubbles: true })); await H.wait(100); };
/** How many pixels of the view are of the comb's colour. */
const purple = async () => {
  const image = await createImageBitmap(await store.viewer.snapshot()), c = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }), x = c.getContext('2d');
  x.drawImage(image, 0, 0);
  const d = x.getImageData(0, 0, c.width, c.height).data; let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] > 80 && d[i] < 170 && d[i + 1] < 110 && d[i + 2] > 170) n++;
  return n;
};
window.__comb = {
  // an arc and a Bézier: tangent they meet with teeth of two lengths, with equal curvature with one
  join: async () => {
    await begin(8, 4, 22);
    await add([[0, 0], [0, 10], [-10, 0], [0, 10], [5, 10], [12, 8], [16, 0]], [{ id: 'a1', type: 'arc', center: 'p1', start: 'p2', end: 'p3' }, { id: 'sp1', type: 'spline', points: ['p2', 'p5', 'p6', 'p7'], bezier: true }]);
    store.sketcher.select(['a1', 'sp1']); await H.wait(100);
    await H.action('草圖', '曲率梳'); await H.wait(150);
    check(view().comb?.ids.length === 2 && box(), `two combs: ${JSON.stringify(view().comb)}`);
    check(marks().length === 1 && /^R [\d.]+$/.test(marks()[0]), `the spline's smallest radius is marked: ${marks()}`);
    check(box().textContent.includes('最小半徑 R 10'), box().textContent);
    store.sketcher.select([]); await H.wait(100);
    await window.__shot?.('tangent');
    const scale = view().comb.scale;
    store.sketcher.select(['a1', 'sp1']); await H.wait(300);
    [...document.querySelectorAll('.relation-buttons button')].find((b) => b.textContent.includes('曲率連續')).click(); await store.sketcher.settled(); await H.solved();
    check(H.sketch().constraints.some((c) => c.type === 'endpointCurvature'), `equal curvature was added: ${store.getState().notice?.text}`);
    check(view().comb.scale === scale, 'the scale stays while the curve changes');
    store.sketcher.select([]); await H.wait(100);
    await window.__shot?.('equal curvature');
    return { pass: true, marks: marks() };
  },
  panel: async () => {
    await begin(16, 4, 26);
    await add([[0, 0], [8, 8], [16, 1], [24, 8], [32, 0]], [{ id: 'sp1', type: 'spline', points: ['p1', 'p2', 'p3', 'p4', 'p5'] }]);
    const doc = store.getState().doc;
    const none = await purple();
    const curve = geometry().get('sp1'); // halfway between two points, on the curve
    const mid = [(9 * (curve.points[1][0] + curve.points[2][0]) - curve.points[0][0] - curve.points[3][0]) / 16, (9 * (curve.points[1][1] + curve.points[2][1]) - curve.points[0][1] - curve.points[3][1]) / 16];
    const p = H.toClient(...mid);
    H.ptr('pointermove', p.x, p.y); await H.wait(80);
    H.canvas().dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: p.x, clientY: p.y, button: 2 })); await H.wait(200);
    const item = document.querySelector('[data-graphics-menu] button[data-action="sketch-curvature"]');
    check(item, 'the right-click menu of a spline has it'); item.click(); await H.wait(200);
    check(view().comb?.ids[0] === 'sp1', 'on from the menu');
    const some = await purple(); await window.__shot?.('spline');
    check(some > none + 300, `the comb is drawn: ${none} → ${some}`);
    await slide('combScale', 0.4); check(Math.abs(view().comb.factor - 10 ** 0.4) < 1e-6, `longer teeth: ${view().comb.factor}`);
    await slide('combTeeth', 200); check(view().comb.teeth === 200, 'more teeth');
    const more = await purple(); check(more > some, `more is drawn: ${some} → ${more}`); await window.__shot?.('more');
    // a point is dragged: the comb follows while it moves
    const before = marks()[0], a = H.toClient(8, 8), b = H.toClient(8, 13);
    H.ptr('pointermove', a.x, a.y); H.ptr('pointerdown', a.x, a.y); for (let i = 1; i <= 6; i++) { H.ptr('pointermove', a.x + ((b.x - a.x) * i) / 6, a.y + ((b.y - a.y) * i) / 6, { buttons: 1 }); await H.wait(60); }
    const during = marks()[0]; H.ptr('pointerup', b.x, b.y); await H.solved();
    check(during !== before, `the smallest radius follows the drag: ${before} → ${during}`);
    store.undo(); await H.solved(); check(store.getState().doc.features.length === doc.features.length && marks()[0] === before, 'the drag is one step, the comb none');
    box().querySelector('[name=hideCombs]').click(); await H.wait(150);
    check(!view().comb && !box() && marks().length === 0 && (await purple()) <= none + 20, 'all off');
    store.sketcher.select([]); await H.action('草圖', '曲率梳'); await H.wait(100);
    check(view().message?.includes('直線沒有彎曲'), `says what to select: ${view().message}`);
    return { pass: true, none, some, more };
  },
};
