// Q3 P4: the Web outline-check panel. Run in a freshly loaded page (http://127.0.0.1:5391):
//
//   await import('/@fs/<checkout>/tests/e2e/outline-p4-ui.js?' + Date.now());
//   await __outlineUi.run();
//
// A 100 × 50 mm plate is drawn from a PNG of a black rectangle. Two pixel-to-model point pairs calibrate it,
// then the panel compares it against the exact HLR outer contour of the part in the front view and reports a pass.

const here = new URL(import.meta.url).pathname;
const root = here.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2;
const { store } = H;
const io = await import(`${root}packages/io/src/index.ts`);
const { build, extrude, front, rectangle, sketch } = await import(`${root}tests/phase1/builders.ts`);
const g = (window.__outlineUi = {});

const panel = () => document.querySelector('[data-outline-check]');
const state = () => store.getState().outlineCheck;
const result = () => store.getState().result;

async function pngOfRectangle() {
  const canvas = document.createElement('canvas');
  canvas.width = 400;
  canvas.height = 300;
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 400, 300);
  context.fillStyle = '#000000';
  context.fillRect(100, 100, 201, 101);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
  return new Uint8Array(await blob.arrayBuffer());
}

g.run = async () => {
  H.ready();
  await H.project({});
  const part = build(
    sketch('sk', front, rectangle('r', 0, 0, 100, 50)),
    { id: 'boss', type: 'extrude', name: 'boss', suppressed: false, sketch: 'sk', op: 'boss', dir1: { type: 'blind', depth: '10' } },
  );
  await H.writeAt('輪廓.3dbx', await io.writePartFile(part));
  await H.open('輪廓.3dbx');
  await H.waitFor(() => result()?.features?.every((f) => f.status === 'ok') && result().mesh, 20000, 'the 100 × 50 plate');

  store.openOutlineCheck();
  await H.waitFor(() => panel(), 5000, 'the outline check panel');
  await store.loadOutlineCheckReference({ name: 'ref.png', bytes: await pngOfRectangle(), handle: null });
  await H.waitFor(() => state()?.status === 'ready' && state()?.reference?.candidates.length === 1, 10000, 'one candidate contour from the PNG');
  H.check(panel().querySelectorAll('[data-candidate]').length >= 1, 'the candidate is drawn on the preview');

  store.setOutlineCheckView('front');
  store.applyOutlineCheckCalibration([
    { pixel: [100, 200], model: [0, 0] },
    { pixel: [300, 100], model: [100, 50] },
  ]);
  await H.waitFor(() => state()?.status === 'calibrated', 5000, 'the reference is calibrated');
  H.check(state().selectedIds.length === 1, 'the only candidate is selected');

  await store.verifyOutlineCheck();
  await H.waitFor(() => state()?.status === 'done' || state()?.status === 'error', 20000, 'the outline check report');
  if (state().status === 'error') throw new Error(state().error ?? 'the outline check failed');
  const report = state().report;
  H.check(!!report && report.accepted, `the plate matches the reference: ${report?.reason ?? ''}; Hausdorff=${report?.maxHausdorff}; excess=${report?.referenceExcessLength}/${report?.actualExcessLength}; clusters=${report?.mismatchClusterCount}`);
  H.check(report.matches.length === 1 && report.matches[0].hausdorff < 0.5, `one match within tolerance: ${report.matches[0]?.hausdorff}`);
  H.check(!!panel().querySelector('[data-field="report"]'), 'the report is shown in the panel');
  await window.__shot?.('outline-check-pass');

  panel().querySelector('button.primary').click();
  await H.settle();
  H.check(!panel(), 'the panel closes');
  await H.tidy();
  console.log('outline-p4-ui: all checks passed');
  return true;
};
