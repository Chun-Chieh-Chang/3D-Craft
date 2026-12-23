// An IGES file the native engine read is on trial until WASM has rebuilt the document (ADR 1003), in the app's page (1280×720). Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/phase8-iges-native.js?' + Date.now());   // after a fresh load of the page
//   await __igesNative.run();   // -> { ..., failures, pass }
//
// The browser has no native engine, so its answer is put in the place where it arrives; the importing, the rebuilds and the taking back are real. The four
// broken files are ones that the native engine really reads and WASM refuses (tests/native-parity/iges.probe.ts found them).

const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'phase1-demo-parts.js?' + Date.now());
const H = window.__ui;
const { store } = H;
const root = new URL(here).pathname.replace(/tests\/e2e\/$/, '');
const { CRASH_NAME } = await import(root + 'apps/web/src/worker/crash.ts');
const T = (window.__igesNative = {});
const BROKEN = ['broken-047-v-block-brep', 'broken-080-v-block-brep', 'broken-129-torus-faces', 'broken-404-torus-faces'];
const failures = [];
const check = (ok, what) => (ok ? null : failures.push(what));
const fixture = async (name) => {
  const r = await fetch(`${root}tests/fixtures/iges/${name}.igs`);
  if (!r.ok) throw new Error(`${name}: ${r.status}`);
  const text = await r.text();
  if (text.startsWith('<') || text.length < 10_000) throw new Error(`${name} is not an IGES file`);
  return text;
};
const doc = () => store.history.doc;
const imports = () => doc().features.filter((f) => f.type === 'importedBody');
const volume = () => store.getState().result?.mass?.volume ?? NaN;
const notice = () => store.getState().notice?.text ?? '';

let answers = 0;
let native = 'reads';
/** 「輸入 STEP／IGES／STL」 with `text`, the native engine answering `native`. */
async function importFile(name, text) {
  window.showOpenFilePicker = async () => [{ kind: 'file', name, getFile: async () => new File([text], name) }];
  await H.action('特徵', '輸入 STEP／IGES／STL');
}
const quiet = () => H.waitFor(() => !store.getState().rebuilding && !/正在讀取/.test(notice()), 60000, 'the import to end');

T.run = async () => {
  H.ready();
  const asked = store.transport.tryIges;
  store.transport.tryIges = async () => (answers++, native);
  const limit = store.rebuildLimitMs;
  const out = {};
  try {
    const plate = await fixture('plate');

    // a good file stays, and is one undo step
    await H.action('檔案', '新零件');
    const empty = doc();
    await importFile('板子.igs', plate);
    await H.waitFor(() => imports().length === 1 && Math.abs(volume() / 12000 - 1) < 1e-6, 60000, 'the plate');
    await H.settle();
    out.good = { features: imports().length, trial: store.importTrial === null, answers };
    check(out.good.features === 1 && out.good.trial && answers === 1, `good file: ${JSON.stringify(out.good)}`);

    // something to redo: it must still be there after a file is taken back
    store.execute({ type: 'setAppearance', target: { kind: 'part' }, color: '#3366cc' });
    store.undo();
    await H.settle();
    const before = doc();
    const blobs = store.blobs.size;
    out.refused = {};
    for (const name of BROKEN) {
      const had = answers;
      await importFile(`${name}.igs`, await fixture(name));
      await H.waitFor(() => /無法輸入/.test(notice()), 60000, `${name} to be taken back`);
      const why = notice();
      await quiet();
      await H.settle();
      const s = store.getState();
      out.refused[name] = why;
      check(answers === had + 1, `${name}: the native engine was not asked`);
      check(doc() === before, `${name}: the document is not the one before the import`);
      check(s.canUndo && s.canRedo && store.blobs.size === blobs && s.selected === null, `${name}: left behind ${JSON.stringify({ undo: s.canUndo, redo: s.canRedo, blobs: store.blobs.size - blobs, selected: s.selected })}`);
      check(Math.abs(volume() / 12000 - 1) < 1e-6 && s.result.features.every((f) => f.status === 'ok'), `${name}: the part is not rebuilt: ${volume()}`);
      store.set({ notice: null });
    }

    // an edit made before the answer: the import goes, the edit stays
    const broken = await fixture(BROKEN[2]);
    const wait = H.waitFor(() => imports().length === 2, 30000, 'the import');
    void importFile('壞掉.igs', broken);
    await wait;
    store.execute({ type: 'addVariable', variable: { id: 'edit', name: 'EDIT', expr: '1' } });
    await H.waitFor(() => /無法輸入/.test(notice()), 60000, 'the import to go after an edit');
    await quiet();
    await H.settle();
    out.edited = { imports: imports().length, variable: doc().variables.some((v) => v.name === 'EDIT') };
    check(out.edited.imports === 1 && out.edited.variable, `edited meanwhile: ${JSON.stringify(out.edited)}`);
    store.undo(); // the deletion
    await H.waitFor(() => imports().length === 2, 5000, 'undo to work after it');
    store.undo();
    store.undo();
    await H.settle();
    check(imports().length === 1 && doc().variables.length === before.variables.length, 'undoing past the import');

    // undone before the answer and done again: still on trial
    store.set({ notice: null });
    const again = H.waitFor(() => imports().length === 2, 30000, 'the import');
    void importFile('壞掉.igs', broken);
    await again;
    store.undo();
    store.redo();
    await H.waitFor(() => /無法輸入/.test(notice()), 60000, 'the import to go after undo and redo');
    await quiet();
    await H.settle();
    check(imports().length === 1, 'undone and done again: the import stayed');

    // the geometry code stops while rebuilding the import
    store.set({ notice: null });
    const call = store.transport.call.bind(store.transport);
    const sane = doc();
    let crashed = 0;
    store.transport.call = (method, args) => {
      if (method === 'rebuild' && imports().length === 2 && crashed++ === 0) return Promise.reject(Object.assign(new Error('unreachable'), { name: CRASH_NAME }));
      return call(method, args);
    };
    try {
      await importFile('當掉.igs', plate);
      await H.waitFor(() => /無法輸入/.test(notice()), 60000, 'the import to go after a crash');
      await H.waitFor(() => store.getState().bootMs !== null, 60000, 'the new worker');
      await quiet();
      await H.settle();
    } finally {
      delete store.transport.call;
    }
    out.crash = { crashed, back: doc() === sane, volume: volume() };
    check(crashed === 1 && out.crash.back && Math.abs(volume() / 12000 - 1) < 1e-6, `crash: ${JSON.stringify(out.crash)}`);

    // a file WASM loops on: stopped at the limit and taken back
    const lines = plate.split('\n');
    const plane = lines.findIndex((l) => l.startsWith('108,'));
    if (plane < 0) throw new Error('the plate has no plane to break');
    lines[plane] = '108,0.;'.padEnd(64) + lines[plane].slice(64);
    store.set({ notice: null });
    store.rebuildLimitMs = 8000;
    await importFile('轉圈.igs', lines.join('\n'));
    await H.waitFor(() => /秒內沒有讀完/.test(notice()), 40000, 'the loop to be stopped');
    out.loop = notice();
    await H.waitFor(() => store.getState().bootMs !== null, 60000, 'the new worker');
    store.rebuildLimitMs = limit;
    await quiet();
    await H.settle();
    check(doc() === sane && Math.abs(volume() / 12000 - 1) < 1e-6, 'the loop: not as before');

    // unsure: WASM has the last word; stalled: refused at once
    store.set({ notice: null });
    native = 'unsure';
    await importFile('壞掉.igs', broken);
    await H.waitFor(() => /無法輸入/.test(notice()), 60000, 'WASM to refuse');
    out.unsure = notice();
    check(doc() === sane && out.unsure === out.refused[BROKEN[2]], `the message differs: ${out.unsure}`);
    native = 'stalled';
    store.set({ notice: null });
    await importFile('板子.igs', plate);
    await H.waitFor(() => /秒內沒有讀完/.test(notice()), 5000, 'the stall');
    check(doc() === sane, 'stalled: added all the same');
    native = 'reads';
    await importFile('板子.igs', plate);
    await H.waitFor(() => imports().length === 2 && store.importTrial === null, 60000, 'the next good import');
    check(empty.features.length === 0, 'the empty part was changed in place');
  } finally {
    store.transport.tryIges = asked;
    store.rebuildLimitMs = limit;
  }
  return { ...out, failures, pass: failures.length === 0 };
};
