// ADR 0309: the words of a feature (a modelled thread, a long taper) come with 自動加入尺寸 of one view, and follow the part when it is saved again. Replayed in
// the app's page (http://127.0.0.1:5391, 1280×720; `npm run verify:ui` does it). Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/manual-drawing-model-words.js?' + Date.now());   // in a freshly loaded page
//   await __drawingModelWords.run();   // -> { pass, steps: [{ name, pass }] }
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(root + 'tests/e2e/phase2-assembly.js?' + Date.now());
const H = window.__ui2, { store } = H;
const M = await import(root + 'packages/model/src/index.ts');
const IO = await import(root + 'packages/io/src/index.ts');
const { clutterOf, TEXT_CLEARANCE } = await import(root + 'packages/drawing/src/index.ts');
const s = () => store.getState().drw, d = () => store.drawingStore, pg = () => H.page(s().doc);
const must = (ok, text) => { if (!ok) throw new Error(text); };
const field = (name) => document.querySelector(`[data-field="${name}"]`);
const front = { kind: 'datum', name: 'plane:front' };

const part = (features) => features.reduce((p, feature, index) => M.applyCommand(p, { type: 'insertFeature', index, feature }), M.createEmptyPart());
/** An M6 shaft 20 mm long, threaded over `length`. */
const shaft = (length) => part([
  { id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: front, entities: [{ id: 'o', type: 'point', x: 0, y: 0 }, { id: 'c1', type: 'circle', center: 'o', radius: 3 }], constraints: [{ id: 'f', type: 'fix', point: 'o' }] },
  { id: 'e1', type: 'extrude', name: 'Bar', suppressed: false, sketch: 's1', op: 'new', dir1: { type: 'blind', depth: '20' } },
  ...(length ? [{ id: 't1', type: 'thread', name: 'Thread', suppressed: false, profileMode: 'standard', standardDesignation: 'M6', standardTarget: 'external', axis: { kind: 'face', name: 'e1:side:s1.c1' }, op: 'cut', hand: 'right', length }] : []),
]);
/** A pin tapered from Ø4.4 to Ø4 over `length`, about the vertical axis. */
const pin = (length) => {
  const pts = [['a', 0, 0], ['b', 2.2, 0], ['c', 2, length], ['d', 0, length]];
  return part([
    { id: 's1', type: 'sketch', name: 'Profile', suppressed: false, plane: front, entities: [...pts.map(([id, x, y]) => ({ id, type: 'point', x, y })), ...pts.map(([id], i) => ({ id: `l${i}`, type: 'line', p1: id, p2: pts[(i + 1) % 4][0] }))], constraints: pts.map(([id]) => ({ id: `f${id}`, type: 'fix', point: id })) },
    { id: 'r1', type: 'revolve', name: 'Pin', suppressed: false, sketch: 's1', op: 'new', axis: 'l3', dir1: { type: 'blind', angle: '360' } },
  ]);
};
/** The words on the sheet, as the page draws them. */
const sheet = () => [...document.querySelectorAll('[data-svg] svg text')].map((x) => x.textContent).join(' | ');
/** The part written again under the same name, and the window coming back to the front. */
async function saveAgain(name, doc) {
  await H.wait(20);
  await H.writeAt(name, await IO.writePartFile(doc));
  await d().refresh();
  await H.waitFor(() => [...s().sources.values()].every((x) => x.status !== 'loading'), 30000, 'the part built again');
}
async function drawingOf(name, doc) {
  await H.writeAt(name, await IO.writePartFile(doc));
  await H.open(name);
  await H.waitFor(() => store.getState().result?.mesh && !store.getState().rebuilding, 20000, name);
  await H.newDrawing(['front']);
  await H.waitFor(() => pg().views.length === 1 && s().features.has(pg().views[0].id) && s().lines.get(pg().views[0].id), 30000, 'the front view');
  d().select(pg().views[0].id);
  await H.wait(200);
  const group = document.querySelector('[data-group="dimensions"]');
  if (!group.querySelector(':scope > .sw-group-body')?.offsetParent) group.querySelector('button').click();
  const button = await H.waitFor(() => { const b = document.querySelector('[data-action="autoDimension"]'); return b && !b.disabled ? b : null; }, 10000, 'the automatic dimensions');
  const details = button.closest('details');
  if (details) details.open = true;
  return button;
}

window.__drawingModelWords = { run: async () => {
  const steps = [];
  async function step(name, fn) { await fn(); steps.push({ name, pass: true }); await window.__shot?.(name); }
  let button;
  try {
    await step('1 自動加入尺寸 of the front view writes the thread after its diameter and says so', async () => {
      H.ready();
      await H.project({});
      button = await drawingOf('shaft.3dbx', shaft('12'));
      button.click();
      await H.waitFor(() => sheet().includes('長 12') || sheet().includes('長度 12'), 10000, `the thread on the sheet: ${sheet()}`);
      const linked = pg().dimensions.filter((x) => x.modelWords);
      must(linked.length === 1 && linked[0].modelWords[0].key === 'thread:t1' && !linked[0].suffix, `linked, not typed: ${JSON.stringify(linked)}`);
      must(sheet().includes('M6') && !d().scene().dimensions.get(linked[0].id).error, sheet());
      const notice = store.getState().notice?.text ?? '';
      must(/已加入 \d+ 個尺寸/.test(notice) && notice.includes('已加入 1 項特徵文字'), notice);
    });
    await step('2 a second time adds nothing; one undo takes the words and the dimensions away', async () => {
      const n = pg().dimensions.length;
      button.click();
      await H.wait(300);
      must(pg().dimensions.length === n && pg().annotations.length === 0, 'nothing twice');
      must(store.getState().notice?.text === '沒有新的尺寸可以加入', store.getState().notice?.text);
      d().undo();
      must(pg().dimensions.length === 0, 'one step');
      d().redo();
      must(pg().dimensions.length === n, 'and back');
    });
    await step('3 the part saved with a shorter thread: the sheet and the panel say the new length', async () => {
      const stored = JSON.stringify(pg().dimensions);
      await saveAgain('shaft.3dbx', shaft('9'));
      await H.waitFor(() => /長度? 9/.test(sheet()), 20000, `the new length: ${sheet()}`);
      must(!/長度? 12/.test(sheet()), sheet());
      must(JSON.stringify(pg().dimensions) === stored, 'the document is as it was');
      d().selectDimension(pg().dimensions.find((x) => x.modelWords).id);
      const row = await H.waitFor(() => field('modelWords'), 5000, 'the line of the panel');
      must(row.textContent.includes('跟隨模型的文字') && /長度? 9/.test(row.textContent), row.textContent);
      row.scrollIntoView({ block: 'center' });
    });
    await step('4 saved and opened again it still follows', async () => {
      H.next.save = 'shaft.3dbd';
      await H.action('檔案', '儲存檔案');
      await H.waitFor(() => !s().dirty, 10000, 'the save');
      await H.action('檔案', '新零件');
      await H.writeAt('shaft.3dbx', await IO.writePartFile(shaft('10')));
      await H.open('shaft.3dbd');
      await H.waitFor(() => /長度? 10/.test(sheet()), 30000, `the length now: ${sheet()}`);
    });
    await step('5 the thread deleted: nothing of it is drawn, the panel says why and takes the link away', async () => {
      await saveAgain('shaft.3dbx', shaft(null));
      await H.waitFor(() => !sheet().includes('M6'), 20000, `no thread: ${sheet()}`);
      const id = pg().dimensions.find((x) => x.modelWords).id;
      d().select(pg().views[0].id);
      d().selectDimension(id);
      await H.waitFor(() => field('modelWords')?.textContent.includes('零件已沒有這個特徵'), 10000, 'the warning');
      field('modelWords').scrollIntoView({ block: 'center' });
      await window.__shot?.('the feature is gone');
      document.querySelector('[data-action="removeModelWords"]').click();
      await H.waitFor(() => !pg().dimensions.some((x) => x.modelWords) && !field('modelWords'), 5000, 'the link taken away');
      H.next.save = 'shaft.3dbd';
      if (s().dirty) await H.action('檔案', '儲存檔案');
      await H.waitFor(() => !s().dirty, 10000, 'the save');
    });
    await step('6 a taper has no diameter to follow: a note points at it, and follows the part', async () => {
      await H.action('檔案', '新零件');
      button = await drawingOf('pin.3dbx', pin(7));
      button.click();
      const note = await H.waitFor(() => pg().annotations.find((a) => a.kind === 'note' && a.modelText), 10000, `the note: ${JSON.stringify(d().calloutsOf(pg().views[0].id))}`);
      const cone = s().features.get(pg().views[0].id).find((f) => f.type === 'axis' && f.cone);
      const half = Math.abs(note.leader[0] - cone.from[0]);
      must(Math.abs(half - 2.1) < 0.02 && Math.abs(note.leader[1] - 3.5) < 0.02, `the leader ends on the taper: ${note.leader}`);
      must(note.leader && note.modelText.startsWith('taper:') && sheet().includes(note.text), JSON.stringify(note));
      // clear of the dimension added with it, whose elements the worker had not answered for yet when the note was placed
      await H.waitFor(() => [...d().scene().dimensions.values()].every((o) => !('error' in o)), 10000, 'the dimensions drawn');
      const clutter = clutterOf(d().scene().scene.items.filter((i) => i.group || i.owner), TEXT_CLEARANCE, new Map(pg().dimensions.map((x) => [x.id, x.view])));
      must(clutter.count === 0, `nothing touches: ${JSON.stringify(clutter)}`);
      await window.__shot?.('the taper note');
      await saveAgain('pin.3dbx', pin(8));
      await H.waitFor(() => /長度? 8/.test(sheet()), 20000, `the new length: ${sheet()}`);
      const drawn = d().scene().scene.items.filter((i) => i.owner === note.id);
      must(drawn.some((i) => i.kind === 'polyline'), 'with its leader');
    });
    await step('7 typed over, the note is the user\'s own and stays', async () => {
      const id = pg().annotations.find((a) => a.modelText).id;
      d().setAnnotation(id, { text: '另見圖 2' });
      must(pg().annotations[0].modelText === undefined, 'the link is gone');
      await saveAgain('pin.3dbx', pin(9));
      await H.waitFor(() => sheet().includes('另見圖 2') && !/長度? 9/.test(sheet()), 10000, sheet());
      H.next.save = 'pin.3dbd';
      await H.action('檔案', '儲存檔案');
      await H.waitFor(() => !s().dirty, 10000, 'the save');
    });
    return { pass: true, steps };
  } catch (e) {
    await window.__shot?.('failed');
    steps.push({ name: `failed: ${e?.message ?? e}`, pass: false });
    return { pass: false, steps };
  }
} };
