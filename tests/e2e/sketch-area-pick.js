// The areas between crossing curves of a sketch (ADR 0316): a 40 × 20 rectangle, its diagonal and a circle over its right side make no closed contour, so the
// boss says how many areas there are; they are picked on the canvas and in the list, one or several, side by side as one; the choice follows the sketch,
// is in the file, and can be undone. Replayed in the app's page (`npm run verify:ui`). Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/sketch-area-pick.js?' + Date.now());   // in a freshly loaded page
//   await __areaPick.run();   // -> { name, steps: [{ name, pass }], pass }

const here = new URL(import.meta.url).pathname;
const root = here.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/manual-support.js?` + Date.now());
const { H, store, step } = window.__man;
const P = (window.__areaPick = {});

const state = () => store.getState();
const pm = () => document.querySelector('.property-manager');
const near = (a, b, tol = 1e-3) => a !== null && a !== undefined && Math.abs(a - b) <= tol * Math.max(1, Math.abs(b));
const failed = () => state().result.features.filter((f) => f.status !== 'ok' && f.status !== 'suppressed').map((f) => `${f.id}:${f.message}`);
const extrude = () => state().doc.features.find((f) => f.type === 'extrude');
const volume = () => state().result.mass?.volume ?? null;
/** The closed regions of the sketch, as the contour list numbers them (the same order the fills are made in). */
const choices = () => state().contourPick?.choices ?? [];
const picked = () => state().contourPick ?? null;
const rows = () => [...pm().querySelectorAll('.pm-row[data-contour]')];

/** The sketch plane's frame of the feature being made, and a point of it on the screen (client pixels). */
const frame = () => state().result.frames.get(extrude().sketch);
const at = (u, v) => {
  const r = H.canvas().getBoundingClientRect();
  const p = store.viewer.screenOf(frame(), [u, v]);
  return { x: r.left + p.x, y: r.top + p.y };
};
const clickAt = async (u, v, extra = {}) => {
  await H.clickXY(at(u, v), extra);
  await H.settle();
};
const moveTo = async (u, v) => {
  const p = at(u, v);
  H.ptr('pointermove', p.x, p.y);
  await H.wait(120);
};
/** The picture on the screen, and how many pixels changed in a small square around a point of the sketch plane. */
const picture = async () => {
  const blob = await store.viewer.snapshot();
  if (!blob) throw new Error('no picture of the view');
  const image = await createImageBitmap(blob);
  const c = document.createElement('canvas');
  c.width = image.width;
  c.height = image.height;
  const ctx = c.getContext('2d');
  ctx.drawImage(image, 0, 0);
  image.close();
  return { data: ctx.getImageData(0, 0, c.width, c.height).data, w: c.width, h: c.height };
};
const squareAt = (img, u, v, half = 5) => {
  const r = H.canvas().getBoundingClientRect();
  const p = store.viewer.screenOf(frame(), [u, v]);
  const x = Math.round((p.x * img.w) / r.width);
  const y = Math.round((p.y * img.h) / r.height);
  return { x0: x - half, y0: y - half, x1: x + half, y1: y + half };
};
const changed = (a, b, box) => {
  let n = 0;
  for (let y = box.y0; y <= box.y1; y++) {
    for (let x = box.x0; x <= box.x1; x++) {
      const i = (y * a.w + x) * 4;
      if (Math.abs(a.data[i] - b.data[i]) + Math.abs(a.data[i + 1] - b.data[i + 1]) + Math.abs(a.data[i + 2] - b.data[i + 2]) > 8) n++;
    }
  }
  return n;
};
/**
 * Looks straight at the sketch, and moves it to the part of the view the parameters do not cover: every region is in plain sight. Docked on the right
 * (ADR 0300) they cover nothing, the view itself is narrower, so the sketch goes in the middle; a floating card covers the right of the view.
 */
const topView = async () => {
  store.viewer.setView('top');
  await H.wait(200);
  const r = H.rect();
  const p = at(30, 15);
  const share = document.querySelector('[data-parameter-editor="floating"]') ? 0.32 : 0.5;
  await H.dragView(r.left + r.width * share - p.x, r.top + r.height / 2 - p.y, { ctrlKey: true });
};


const areaAt = (u, v) => store.contourAt([u, v]);
const checked = () => rows().map((r) => r.querySelector('input').checked);
const cells = () => extrude()?.cells ?? null;
// a circle of radius 5 about (40, 10): half of it is in the rectangle, clear of the diagonal
const HALF = (25 * Math.PI) / 2;

P.run = async () => {
  let name;
  await step('1 a rectangle, its diagonal and a circle over its side: the boss cannot take the whole sketch, says there are 4 areas, and lists them with none checked', async () => {
    await window.__man.fresh();
    await H.treeClick('上基準面');
    await H.action('草圖', '草圖');
    await H.frameSketch(20, 10, 10);
    await H.tool('邊角矩形');
    await H.sk(0, 0);
    await H.sk(40, 20);
    await H.solved();
    await H.tool('直線');
    await H.sk(0, 0);
    await H.sk(40, 20);
    await H.key('Escape');
    await H.solved();
    await H.tool('圓');
    await H.sk(40, 10);
    await H.sk(45, 10);
    await H.solved();
    name = H.sketch().name;
    await H.selectTool();
    await H.exitSketch();
    await H.treeClick(name);
    await H.action('特徵', '伸長填料/基材');
    await H.pmInput('深度', '10');
    await H.waitFor(() => rows().length === 4, 20000, 'the four areas in the list');
    const message = state().result.features.find((f) => f.id === extrude().id)?.message ?? '';
    return { pass: checked().every((c) => !c) && /4 個區域/.test(message), message, listed: rows().map((r) => r.textContent) };
  });

  await step('2 on the canvas every area is filled, and the one under the cursor is lit in the list', async () => {
    await topView();
    window.__man.pmButton('在畫布選取').click();
    await H.waitFor(() => picked()?.choices.length === 4, 10000, 'picking');
    H.ptr('pointerleave', 0, 0);
    await H.wait(150);
    const filled = await picture();
    await moveTo(10, 14);
    const lit = rows().findIndex((r) => r.classList.contains('contour-hover'));
    window.__man.pmButton('結束選取').click();
    await H.waitFor(() => !picked(), 5000, 'picking to end');
    await H.wait(200);
    const bare = await picture(), n = [[10, 14], [20, 4], [42, 10], [38, 10]].map(([u, v]) => changed(filled, bare, squareAt(filled, u, v)));
    window.__man.pmButton('在畫布選取').click();
    await H.waitFor(() => picked() !== null, 10000, 'picking again');
    return { pass: n.every((x) => x > 50) && lit === areaAt(10, 14) && lit >= 0, n, lit };
  });

  await step('3 a click takes the upper triangle alone (4000), Ctrl adds the lower one less the circle (8000 less half the circle)', async () => {
    await clickAt(10, 14);
    await H.waitFor(() => near(volume(), 4000), 20000, 'the triangle');
    const one = checked();
    await clickAt(20, 4, { ctrlKey: true });
    await H.waitFor(() => near(volume(), 10 * (800 - HALF)), 20000, 'the two');
    // side by side they are one: six faces round it and the two ends — the diagonal is gone
    const faces = state().result.bodies[0].names?.faces?.length ?? null;
    return { pass: one.filter(Boolean).length === 1 && one[areaAt(10, 14)] && checked().filter(Boolean).length === 2 && failed().length === 0, volume: volume(), faces };
  });

  await step('4 the list adds the half circle inside: the whole rectangle (8000); taking it away on the canvas and undoing brings it back', async () => {
    rows()[areaAt(38, 10)].querySelector('input').click();
    await H.waitFor(() => near(volume(), 8000), 20000, 'the rectangle');
    await clickAt(38, 10, { ctrlKey: true });
    await H.waitFor(() => near(volume(), 10 * (800 - HALF)), 20000, 'less the half circle');
    store.undo();
    await H.settle();
    await H.waitFor(() => near(volume(), 8000), 20000, 'the rectangle again');
    return { pass: cells().length === 3 && failed().length === 0, volume: volume() };
  });

  await step('5 kept with 確定, saved and opened again it is the same choice', async () => {
    window.__man.pmButton('結束選取').click();
    await H.waitFor(() => !picked(), 5000, 'picking to end');
    const text = () => JSON.stringify(cells().map((c) => [c.at, c.edges.map((e) => [e.id, e.side, e.from ?? null, e.to ?? null])])); // the file orders the keys its own way
    const before = text();
    await H.pmOk();
    const file = await H.saveAs('areas.3dbx');
    const bytes = Uint8Array.from(atob(file), (c) => c.charCodeAt(0));
    window.showOpenFilePicker = async () => [{ name: 'areas.3dbx', kind: 'file', getFile: async () => new File([bytes], 'areas.3dbx') }];
    await H.action('檔案', '開啟舊檔');
    await H.waitFor(() => state().fileName === 'areas.3dbx', 20000, 'the part to open');
    await H.settle();
    return { pass: text() === before && near(volume(), 8000) && failed().length === 0, volume: volume(), before, after: text() };
  });

  await step('6 the circle made larger: the areas follow; the diagonal deleted: the boss says it cannot tell them any more', async () => {
    const s = () => state().doc.features.find((f) => f.type === 'sketch'), ids = s().entities;
    const circle = ids.find((e) => e.type === 'circle'), diagonal = ids.filter((e) => e.type === 'line' && !e.construction).at(-1);
    store.execute({ type: 'setSketchGeometry', featureId: s().id, points: [], radii: [{ id: circle.id, radius: 7 }] });
    await H.settle();
    const larger = { volume: volume(), failed: failed() };
    store.execute({ type: 'removeSketchItems', featureId: s().id, ids: [diagonal.id] });
    await H.settle();
    const gone = failed();
    return { pass: near(larger.volume, 8000) && larger.failed.length === 0 && gone.length === 1 && /找不到/.test(gone[0]), larger, gone };
  });

  return window.__man.result('area-pick');
};
