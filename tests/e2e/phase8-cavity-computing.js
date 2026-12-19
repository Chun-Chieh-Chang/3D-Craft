// The cavity distribution's computing line (ADR 0267): while a run computes, the panel shows an elapsed timer and, when the discovery
// path faces many free-form faces, a hint that the computation may take minutes. Stage one holds the run for a few seconds by delaying
// `runCavityDistribution` (a real simple part computes in under a second, too fast to watch), so the timer's format and tick and the
// hint's absence are checked on every round. Stage two needs a part whose discovery takes minutes, which no committed fixture has:
// put a complex import (e.g. 3D_R1-10134.STEP) in tests/fixtures/step/cavity-complex.step to also check the hint itself; without the
// sample that stage is left out.
//
//   await import('/@fs/<checkout>/tests/e2e/phase8-cavity-computing.js?' + Date.now());
//   const r = await __cavityComputing.run();
//
// Not a Vitest test: the buttons are clicked and the store is only read (the one override is put back).

const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'phase1-demo-parts.js?' + Date.now());
const H = window.__ui;
const { store } = H;
const CC = (window.__cavityComputing = {});

const ANALYTIC = ['plane', 'cylinder', 'cone', 'sphere', 'torus'];
const check = (ok, what) => {
  if (!ok) throw new Error(`check failed: ${what}`);
};
const panel = () => document.querySelector('[data-cavity-panel]');
const computing = () => panel()?.querySelector('[data-field="computing"]')?.textContent ?? null;
const seconds = (text) => Number(/已經過 (\d+) 秒/.exec(text ?? '')?.[1] ?? -1);

CC.run = async (base = globalThis.__samplesOrigin ?? 'http://127.0.0.1:5393/') => {
  const files = window.__samplesFiles ?? [];
  if (!files.includes('plate-with-hole.step')) return { name: 'cavity computing line', skipped: 'the sample server is not running' };
  await H.waitFor(() => store.getState().bootMs !== null, 90000, 'kernel boot');
  store.newPart();
  if (store.getState().unsaved) await store.answerUnsaved('discard');
  await H.settle();

  // stage one: hold the running window on a simple part, and watch the timer (no hint: the part is analytic)
  const real = store.runCavityDistribution.bind(store);
  store.runCavityDistribution = async () => {
    await H.wait(4000);
    await real();
  };
  try {
    const bytes = new Uint8Array(await (await fetch(base + 'plate-with-hole.step')).arrayBuffer());
    await store.importData('plate-with-hole.step', bytes);
    await H.waitFor(() => store.getState().result !== null, 60000, 'the import');
    await H.settle();
    await H.action('檢視', '空腔分布');
    await H.waitFor(() => panel() !== null, 5000, 'the cavity panel');
    const first = await H.waitFor(() => computing(), 5000, 'the computing line');
    check(/計算中（已經過 \d+ 秒）/.test(first ?? ''), `the timer shows: ${first}`);
    check(!(first ?? '').includes('此零件含多個自由曲面'), `no hint on an analytic part: ${first}`);
    await H.wait(2100);
    const second = computing();
    check(seconds(second) >= seconds(first) + 2, `the timer ticks: ${first} -> ${second}`);
    check(store.getState().cavityDistribution?.status === 'running', `still running: ${store.getState().cavityDistribution?.status}`);
    await H.waitFor(() => store.getState().cavityDistribution?.status === 'done', 30000, 'the run to finish');
    check(computing() === null, `the computing line is gone when done: ${computing()}`);

    // the solid can be taken away, leaving the cavities alone: neither drawn nor picked, and back when the box is cleared
    const box = await H.waitFor(() => panel()?.querySelector('[data-field="only"] input'), 5000, 'the cavities-only box');
    const v = store.viewer;
    const layers = () => [v.body.layers.mask, v.edges.layers.mask].join();
    check(layers() === '1,1', `the solid is drawn at first: ${layers()}`);
    box.click();
    await H.waitFor(() => layers() === '2,2', 5000, 'the solid to be hidden');
    const r = v.renderer.domElement.getBoundingClientRect();
    const hit = v.elementsAt(r.left + r.width / 2, r.top + r.height / 2);
    check(hit.face < 0 && hit.edge < 0, `the hidden solid is not picked: ${JSON.stringify(hit)}`);
    await window.__shot?.('cavity-only');
    box.click();
    await H.waitFor(() => layers() === '1,1', 5000, 'the solid to come back');
    box.click();
    store.stopCavityDistribution();
    await H.waitFor(() => layers() === '1,1', 5000, 'closing the window brings the solid back');
  } finally {
    delete store.runCavityDistribution;
  }

  // stage two: the hint on a part with many free-form faces (its discovery really takes minutes, so the window is long)
  let complexBytes = null;
  if (files.includes('cavity-complex.step')) complexBytes = new Uint8Array(await (await fetch(base + 'cavity-complex.step')).arrayBuffer());
  if (complexBytes) {
    if (store.getState().cavityDistribution) store.stopCavityDistribution(); // the view action toggles: close before reopening
    await H.settle();
    store.newPart();
    if (store.getState().unsaved) await store.answerUnsaved('discard');
    await H.settle();
    await store.importData('cavity-complex.step', complexBytes);
    await H.waitFor(() => store.getState().result !== null, 120000, 'the complex import');
    await H.settle();
    const freeForm = store.getState().result.faceFingerprints.filter((f) => !ANALYTIC.includes(f.type)).length;
    check(freeForm >= 8, `the sample carries enough free-form faces for the hint: ${freeForm}`);
    await H.action('檢視', '空腔分布');
    await H.waitFor(() => computing() !== null, 5000, 'the computing line');
    const line = computing();
    check((line ?? '').includes('此零件含多個自由曲面'), `the complexity hint shows: ${line}`);
    check(store.getState().cavityDistribution?.complex === true, 'the state says complex');
    store.stopCavityDistribution();
    await H.settle();
    check(panel() === null, 'the panel closes on stop');
  }

  return { name: 'cavity computing line', pass: true, hintStage: complexBytes ? 'run' : 'no complex sample in the fixtures folder' };
};
