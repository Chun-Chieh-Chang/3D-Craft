// 「壓花」 opened on a part with no cylinder (ADR 0271), replayed in the app's page (`npm run verify:ui` does it). Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/knurl-preview.js?' + Date.now());
//   await __knurlPreview.run();   // -> { name, steps: [{ name, pass }], pass }
//
// Before ADR 0271 the defaults (axis z, Ø20, diamond, 20 a hand) on a 30×20×10 block buried the cutters in the block: the preview took ~60 s, was asked for
// twice (the new feature's document change and the dialog each asked), and each round grew the heap ~800 MiB, so the worker was recycled and the same
// preview computed again for as long as the dialog stayed open. Here: one rebuild that refuses with the reason at once, one rebuild for Cancel, and a
// document that by itself grows the heap past the limit recycles the worker once, not forever.

const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'manual-support.js?' + Date.now());
const S = window.__man;
const { H, store, step } = S;
const B = await import(here + '../phase1/builders.ts');
const M = (window.__knurlPreview = {});

/** Calls `fn` with `store.run` counted (the real one still runs). */
const counting = async (fn) => {
  const run = store.run;
  let runs = 0;
  store.run = function (...a) {
    runs += 1;
    return run.apply(this, a);
  };
  try {
    const t0 = performance.now();
    await fn();
    await H.settle();
    return { runs, seconds: (performance.now() - t0) / 1000 };
  } finally {
    store.run = run;
  }
};

M.run = async () => {
  S.steps.length = 0;
  await S.fresh();
  store.execute({ type: 'insertFeature', index: 0, feature: B.sketch('s', B.front, B.rectangle('r', -15, -10, 30, 20)) });
  store.execute({ type: 'insertFeature', index: 1, feature: B.extrude('e', 's', 'boss', { type: 'blind', depth: '10' }) });
  await H.settle();

  await step('壓花 on a block: opens with diamond 8 a hand, one rebuild, refused at once with the reason', async () => {
    const r = await counting(() => store.newKnurl());
    const id = S.state().editing?.featureId;
    const f = S.state().result.features.find((x) => x.id === id);
    const said = f?.message ?? '';
    const shown = S.pmText().includes('Ø20.000 之外');
    const opened = store.history.doc.features.find((x) => x.id === id); // the default the dialog opened with (diamond 8 a hand since 2026-12-04, ADR 0271 §6)
    const defaults = [opened?.pattern, opened?.count].join();
    return { pass: r.runs === 1 && r.seconds < 10 && f?.status === 'error' && said.includes('Ø20.000 之外') && shown && !S.state().rebuilding && defaults === 'diamond,8', ...r, status: f?.status, said, shown, defaults };
  });

  await step('Long diamond knurl shows gentle slow hint banner without blocking and hides on straight', async () => {
    const id = S.state().editing?.featureId;
    const beforeHint = document.querySelector('[data-knurl-slow-hint]');
    store.execute({ type: 'setKnurl', featureId: id, knurl: { length: '30' } });
    await H.settle();
    const slow = document.querySelector('[data-knurl-slow-hint="diamond"]');
    const slowText = slow?.textContent?.trim() ?? '';
    store.execute({ type: 'setKnurl', featureId: id, knurl: { pattern: 'straight' } });
    await H.settle();
    const afterStraight = document.querySelector('[data-knurl-slow-hint]');
    // the banner must carry the substituted numbers (a digit) and leave no `{token}` behind
    const textOk = /\d/.test(slowText) && !/[{}]/.test(slowText);
    return {
      pass: !beforeHint && !!slow && slowText.length > 0 && textOk && !afterStraight,
      beforeHint: !!beforeHint,
      slowShown: !!slow,
      textOk,
      slowText,
      afterStraight: !!afterStraight,
    };
  });

  await step('Cancel: one rebuild, back to the block', async () => {
    const r = await counting(() => store.cancelEdit());
    const ids = S.state().result.features.map((f) => f.id);
    return { pass: r.runs === 1 && r.seconds < 10 && S.state().editing === null && ids.join() === 's,e' && !S.state().rebuilding, ...r, ids };
  });

  await step('a document that grows the heap past the limit by itself recycles the worker once, not again for the same document', async () => {
    const restart = store.restartWorker;
    const run = store.run;
    let restarts = 0;
    let runs = 0;
    store.restartWorker = () => (restarts += 1);
    store.run = async () => void (runs += 1);
    try {
      const high = { trapsAbsorbed: 0, heapBase: 128 * 2 ** 20, heapBytes: 2048 * 2 ** 20 };
      store.recycleIfHeapHigh(high);
      store.recycleIfHeapHigh(high);
      const sameDoc = { restarts, runs };
      // an edit is a new document: it may recycle again
      store.execute({ type: 'insertFeature', index: 2, feature: B.extrude('e2', 's', 'boss', { type: 'blind', depth: '3' }) });
      await H.settle();
      const before = restarts;
      store.recycleIfHeapHigh(high);
      return { pass: sameDoc.restarts === 1 && sameDoc.runs === 1 && restarts === before + 1, sameDoc, afterEdit: restarts - before };
    } finally {
      store.restartWorker = restart;
      store.run = run;
      store.recycledFor = null;
    }
  });

  return S.result('knurl-preview');
};
