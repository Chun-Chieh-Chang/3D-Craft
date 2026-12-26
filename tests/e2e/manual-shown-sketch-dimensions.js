// A sketch that is shown but not being edited draws its dimensions as read-only labels (1f35fa6d): they follow the sketch's visibility (hidden, absorbed by a
// feature, shown again), give way to the editing overlay while the sketch is open, and do not move what 「全部顯示」 frames.
//
//   await import('/@fs/<checkout>/tests/e2e/manual-shown-sketch-dimensions.js?' + Date.now());
//   await __manualShownDims.run();

const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'manual-support.js?' + Date.now());
const { H, store, ...S } = window.__man;
const T = (window.__manualShownDims = {});

const shown = () => [...document.querySelectorAll('.overlay-label.dimension.shown-sketch-dim')];
const texts = () => shown().map((el) => el.textContent).sort();
const isBoth = () => JSON.stringify(texts()) === JSON.stringify(['16', '24']);
/** On screen: laid out inside the canvas, and the two labels not on the same spot. */
const placed = () => {
  const c = H.rect();
  const at = shown().map((el) => el.getBoundingClientRect()).map((r) => [r.left + r.width / 2, r.top + r.height / 2, r.width, r.height]);
  const inside = at.every(([x, y, w, h]) => w > 0 && h > 0 && x > c.left && x < c.right && y > c.top && y < c.bottom);
  return { inside, apart: at.length === 2 && Math.hypot(at[0][0] - at[1][0], at[0][1] - at[1][1]) > 5, at };
};
const eye = (name) => {
  const row = [...document.querySelectorAll('.tree-row')].find((x) => x.querySelector('.name')?.textContent.replace(/^\([-+?]\) /, '') === name);
  const button = row?.querySelector('.vis-toggle');
  if (!button) throw new Error(`no visibility button for ${name}`);
  return button;
};
const toggle = async (name) => {
  eye(name).click();
  await H.settle();
};
const framing = async () => {
  store.viewer.fitAll();
  await H.wait(200);
  const { camera, controls } = store.viewer;
  return [camera.left, camera.right, camera.top, camera.bottom, camera.zoom, ...controls.target.toArray()];
};

T.run = async () => {
  S.steps.length = 0;
  H.ready();
  await S.fresh();
  const sketch = await S.rectSketch('上基準面', 24, 16);

  await S.step('a shown sketch draws its two dimensions', async () => {
    await S.iso();
    const p = placed();
    return { pass: isBoth() && p.inside && p.apart, texts: texts(), ...p };
  });

  // With no 3D body yet, 「全部顯示」 must frame the shown 24×16 sketch (radius √(12²+8²) ≈ 14.42 → half ≈ 16.6, centre (12, 0, -8))
  // rather than falling back to the ±50 box (half ≈ 99.6, centre (0, 0, 0)). Do not toggle visibility here: an explicit eye click outlives S.extrude below.
  await S.step('「全部顯示」 frames a sketch-only part tightly around the shown sketch', async () => {
    const f = await framing();
    const halfY = f[2]; // camera.top
    const wantHalf = Math.hypot(12, 8) * 1.15;
    const centerErr = Math.hypot(f[5] - 12, f[6], f[7] + 8);
    return { pass: Math.abs(halfY - wantHalf) < 1.5 && centerErr < 1 && isBoth(), halfY, wantHalf, centerErr, target: f.slice(5) };
  });

  // Once rebuilt, the edited sketch has no geometry in the result, so this holds without Viewport's own `editing` check: that one only covers the moment before.
  await S.step('while the sketch is edited its read-only labels give way to the editable ones', async () => {
    await S.treeEdit(sketch);
    await H.waitFor(() => store.editedSketch(), 5000, 'editing the sketch');
    await H.wait(150);
    const during = { shown: shown().length, editable: document.querySelectorAll('.overlay-label.dimension').length };
    await H.exitSketch();
    await H.wait(150);
    return { pass: during.shown === 0 && during.editable === 2 && isBoth(), during, after: texts() };
  });

  // Before any click on the eye: a chosen visibility outlives being absorbed (model/visibility.ts).
  await S.step('a sketch absorbed by a feature has no labels until it is shown', async () => {
    await S.extrude(sketch, 10);
    await H.wait(150);
    const absorbed = shown().length;
    await toggle(sketch);
    return { pass: absorbed === 0 && isBoth(), absorbed, on: texts() };
  });

  await S.step('hiding the sketch removes the labels, showing it brings them back', async () => {
    await toggle(sketch);
    const hidden = shown().length;
    await toggle(sketch);
    return { pass: hidden === 0 && isBoth(), hidden, back: texts() };
  });

  // The viewer's fit now includes shown sketches: dimension lines carry `fit: false`, so showing the absorbed sketch on the 24×16×10 block does not push the framing out.
  await S.step('「全部顯示」 frames the same with and without the labels', async () => {
    const withLabels = await framing();
    await toggle(sketch);
    const without = await framing();
    const count = shown().length;
    await toggle(sketch);
    const same = withLabels.every((v, i) => Math.abs(v - without[i]) < 1e-8);
    return { pass: count === 0 && same && isBoth(), withLabels, without };
  });

  await S.step('a new part keeps no label of the old one', async () => {
    await S.fresh();
    await H.wait(150);
    return { pass: shown().length === 0, left: texts() };
  });

  return S.result('manual-shown-sketch-dimensions');
};
