// Motion study S4 in the browser (ADR 0301 §3.8). Run it in a freshly loaded app page (http://127.0.0.1:5391, viewport 1280×720):
//
//   await import('/@fs/<checkout>/tests/e2e/phase4-motion.js?' + Date.now());
//   await __motion.run();
//
// The 定位板 (fixed) and a 削邊銷 with its shank in the left hole (concentric) and its flange 10 mm above the plate (a distance mate 「升降」), and a
// second 定位板 (fixed) high above it as a stop, in an OPFS project folder. The pin seated in its hole touches the plate from the start, so that pair
// is not asked about (ADR 0058); the stop is what the rising pin runs into. Every step the user takes is a pointer or keyboard event: the menu, the panel's fields and buttons, the drag in the view, the
// faces of a turn picked in the view. The truth is the plate's geometry: the left hole's axis at x = −40, its top at y = 15, so the flange is at
// y = 15 + the lift (as tests/phase4/motion-study.test.ts). The pin is 31 mm tall from its flange's plane 15 mm below it, so its top is at
// y = lift + 31; the stop's underside is at y = 120, shifted 20 along x so that its own holes are not over the pin: they touch at lift 89.

const here = new URL(import.meta.url).pathname;
const root = here.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2;
const { store } = H;
const model = await import(`${root}packages/model/src/index.ts`);
const io = await import(`${root}packages/io/src/index.ts`);
const motion = (window.__motion = {});

const face = (name) => ({ kind: 'face', name });
const TOP = 'extrude1:cap:end';
const HOLE = 'cut1:side:sketch2.ci6';
const SIDE = 'extrude1:side:sketch1.l4';
const SHANK = 'revolve1:side:sketch1.l3#1';
const FLANGE_UNDERSIDE = 'revolve1:side:sketch1.l4';
const FLAT = 'cut1:cap:start';

const at = (position, rotation = [0, 0, 0, 1]) => ({ position, rotation });
const STOP_Y = 120;
const PIN_TOP = 31; // the pin's height above its own origin, which is 15 mm below its flange: its top is at y = lift + 31
const CONTACT_LIFT = STOP_Y - PIN_TOP;
const panel = () => document.querySelector('.property-manager[data-help="motion"]');
const button = (action) => {
  const b = panel()?.querySelector(`[data-action="${action}"]`);
  if (!b) throw new Error(`no button ${action} in the motion study panel`);
  return b;
};
const field = (name) => {
  const f = panel()?.querySelector(`[data-field="${name}"]`);
  if (!f) throw new Error(`no field ${name} in the motion study panel`);
  return f;
};
const click = async (action) => {
  button(action).click();
  await H.wait(120);
};
/** Types into a value box and leaves it (Enter), as a user does. */
const type = async (name, text) => {
  const f = field(name);
  f.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, text);
  f.dispatchEvent(new Event('input', { bubbles: true }));
  f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  f.blur();
  await H.wait(120);
};
const draft = () => H.asm().motion;
const placements = () => JSON.stringify(H.asm().doc.components.map((c) => c.placement));
const mates = () => JSON.stringify(H.asm().doc.mates);
const transform = (pose, [px, py, pz]) => {
  const m = H.poseMatrix(pose);
  return [m[0] * px + m[4] * py + m[8] * pz + m[12], m[1] * px + m[5] * py + m[9] * pz + m[13], m[2] * px + m[6] * py + m[10] * pz + m[14]];
};
/** The lift the pin shows (mm): its flange above the plate top. */
const liftShown = () => {
  const lift = transform(store.assembly.poseOf('pin'), [0, 15, 0])[1] - 15;
  if (store.viewer.instances.has('pin')) {
    const drawn = store.viewer.instances.get('pin').group.matrix.elements;
    const y = drawn[1] * 0 + drawn[5] * 15 + drawn[9] * 0 + drawn[13] - 15;
    // what is on the screen, not only where the assembly says it is (until 2026-12-22 the timeline moved the one and not the other)
    H.check(Math.abs(y - lift) < 1e-6, `the pin is drawn where it is: drawn at lift ${y.toFixed(6)}, it is at ${lift.toFixed(6)}`);
  }
  return lift;
};
const collided = () => [...store.viewer.collidedInstances, ...store.viewer.collidedParts].sort().join(',');
const runAndWait = async () => {
  await click('motionRun');
  await H.waitFor(() => draft()?.run && draft().run.status !== 'running', 120000, 'the study to run');
  return draft().run;
};

async function setUp() {
  await H.project({ '定位板.3dbx': `${H.GOLDEN}locating-plate.3dbx`, '削邊銷.3dbx': `${H.GOLDEN}diamond-pin.3dbx` });
  let doc = model.createEmptyAssembly();
  doc = model.applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: 'file1', path: '定位板.3dbx' }, component: { id: 'plate', file: 'file1', instance: 1, fixed: true, placement: at([0, 0, 0]) } });
  doc = model.applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: 'file2', path: '削邊銷.3dbx' }, component: { id: 'pin', file: 'file2', instance: 1, fixed: false, placement: at([-30, 40, 12]) } });
  doc = model.applyAssemblyCommand(doc, { type: 'insertComponent', component: { id: 'stop', file: 'file1', instance: 2, fixed: true, placement: at([20, STOP_Y, 0]) } });
  const mate = (id, name, type, a, b, extra) => ({ id, name, type, a: { component: 'plate', ref: face(a) }, b: { component: 'pin', ref: face(b) }, suppressed: false, ...extra });
  doc = model.applyAssemblyCommand(doc, { type: 'insertMate', mate: mate('shank', '同軸心', 'concentric', HOLE, SHANK, { align: 'aligned' }) });
  doc = model.applyAssemblyCommand(doc, { type: 'insertMate', mate: mate('lift', '升降', 'distance', TOP, FLANGE_UNDERSIDE, { value: '10', align: 'antiAligned' }) });
  await H.writeAt('升降.3dba', await io.writeAssemblyFile(doc));
  document.querySelector('.status-bar .notice')?.click();
  H.next.open = '升降.3dba';
  await H.action('檔案', '開啟舊檔');
  await H.wait(300);
  if (store.getState().folderRequest) await H.modalButton('選擇資料夾…');
  await H.waitFor(() => store.getState().notice?.text === '已開啟 升降.3dba', 20000, 'the assembly to open');
  await H.loaded();
  await H.waitFor(() => H.asm().solution && store.viewer.instances.size === 3, 20000, 'the parts drawn and the mates solved');
  H.check([...H.asm().solution.mates.values()].every((m) => m.status === 'ok'), 'the mates hold');
  H.check(Math.abs(liftShown() - 10) < 1e-6, `the flange is 10 mm above the plate: ${liftShown()}`);
}

motion.run = async () => {
  await setUp();
  const a = store.assembly;
  const placed = placements();
  const mated = mates();

  // ---- the panel opens from the menu, driven by the first mate that can drive
  await H.action('組合件', '運動研究');
  await H.waitFor(() => panel(), 5000, 'the motion study panel');
  H.check(draft().driver.kind === 'mate' && draft().driver.mate === 'lift' && field('motionDriver').value === 'lift', `the driver is 升降: ${JSON.stringify(draft().driver)}`);

  // ---- while it is open nothing else changes the assembly
  const notices = [];
  const notify = store.notify.bind(store);
  store.notify = (text, kind) => (notices.push(text), notify(text, kind));
  a.startMate();
  a.execute({ type: 'setMate', mate: { ...H.asm().doc.mates[1], value: '20' } });
  a.requestDelete(['pin']);
  store.notify = notify;
  H.check(!H.asm().mate && !H.asm().confirmDelete && mates() === mated && placements() === placed, 'a mate cannot be started, a mate not changed, nothing deleted');
  H.check(notices.filter((n) => /運動研究開啟中/.test(n)).length === 3, `and it is said why, each time: ${notices.join(' | ')}`);

  // ---- a drag in the study: the driving mate let go, nothing written; then 「設為終點」 reads the lift where the drag left the pin
  const from = H.onComponent('pin', (pts) => pts.filter((p) => p[1] > 12).sort((p, q) => q[1] - p[1]));
  await H.drag(H.line(from, { x: from.x, y: from.y - 70 }));
  await H.waitFor(() => draft().preview, 5000, 'the preview of the drag');
  const dragged = liftShown();
  H.check(dragged > 12 && dragged < CONTACT_LIFT, `the drag lifted the pin past the mate's 10 mm, short of the stop: the flange is ${dragged.toFixed(3)} mm above the plate`);
  const flange = transform(store.assembly.poseOf('pin'), [0, 15, 0]);
  H.check(Math.abs(flange[0] + 40) < 1e-6 && Math.abs(flange[2]) < 1e-6, `the concentric mate still holds in the preview: flange at ${flange.map((v) => v.toFixed(6))}`);
  H.check(placements() === placed && mates() === mated, 'the drag wrote nothing: placements and mates are the same bytes');
  H.check(/預覽/.test(panel().textContent), 'the panel says the view shows a preview');
  await click('motionSetTo');
  await H.waitFor(() => draft().to !== '10', 5000, 'the end value');
  H.check(Math.abs(Number(draft().to) - dragged) < 1e-4 && field('motionTo').value === draft().to, `「設為終點」 reads the lift shown: ${draft().to} (truth ${dragged.toFixed(6)})`);
  await type('motionFrom', '2');
  H.check(draft().from === '2', 'the start is typed');

  // ---- 執行: the study goes into the document; the frames run from 2 to the end; the last is shown
  const run1 = await runAndWait();
  H.check(run1.status === 'done' && run1.result.stop.reason === 'done', `the run finished: ${run1.status} ${run1.error ?? ''} ${run1.result?.stop.reason}`);
  H.check(H.asm().doc.motions?.length === 1 && H.asm().doc.motions[0].to === draft().to, 'the study is in the document');
  H.check(placements() === placed && mates() === mated, 'running wrote nothing else');
  const frames = run1.result.frames;
  H.check(Math.abs(liftShown() - Number(draft().to)) < 1e-6, `the last frame is shown: lift ${liftShown().toFixed(6)}`);
  H.check(document.querySelector('[data-motion-stop="done"]') && document.querySelector('[data-motion-timeline]'), 'the report and the timeline are shown');
  // the timeline: scrubbing to the first frame shows the start
  const slider = field('motionFrame');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(slider, '0');
  slider.dispatchEvent(new Event('input', { bubbles: true }));
  slider.dispatchEvent(new Event('change', { bubbles: true }));
  await H.wait(150);
  H.check(draft().run.frame === 0 && Math.abs(liftShown() - 2) < 1e-6, `frame 0 shows the start: lift ${liftShown().toFixed(6)}`);
  // play: the frames go to the end and it stops there
  await click('motionPlay');
  const seen = new Set();
  const t0 = performance.now();
  while (draft().run.playing && performance.now() - t0 < 8000) {
    seen.add(draft().run.frame);
    await H.wait(50);
  }
  H.check(!draft().run.playing && draft().run.frame === frames.length - 1 && seen.size > 5, `play ran through ${seen.size} frames to the end and stopped`);
  // 往返: back and forth until paused
  field('motionPingPong').click();
  await H.wait(100);
  H.check(draft().pingPong, '往返 is on');
  await click('motionPlay');
  let max = 0;
  let back = false;
  const t1 = performance.now();
  while (performance.now() - t1 < 7000) {
    const f = draft().run.frame;
    if (f > max) max = f;
    // sampled every 50 ms the exact last frame may fall between samples: past nine tenths, a frame going down again is the turn at the end
    if (max > 0.9 * (frames.length - 1) && f < max - 2) back = true;
    if (back && f < frames.length / 2) break;
    await H.wait(50);
  }
  H.check(draft().run.playing && back, `with 往返 it reached the end (${max}) and came back, still playing`);
  await click('motionPause');
  H.check(!draft().run.playing, 'paused');
  H.check(placements() === placed && mates() === mated, 'playing changed no placement or mate');
  await window.__shot?.('motion-played');

  // the pin in its hole touches the plate from the start: that pair is listed as such and not asked about after (ADR 0058)
  H.check(JSON.stringify(run1.result.clearance.startContacts.map((c) => [c.a, c.b].sort())) === '[["pin","plate"]]', `the seated pair is a start contact: ${JSON.stringify(run1.result.clearance.startContacts)}`);

  // ---- a run into contact: raising the pin from 10 to 100 brings its top against the stop at lift 89; the last frame marks both red
  await type('motionFrom', '10');
  await type('motionTo', '100');
  const run2 = await runAndWait();
  const stop = run2.result?.stop;
  H.check(run2.status === 'done' && stop?.reason === 'contact', `the run stopped at contact: ${run2.status} ${stop?.reason} ${stop?.message ?? run2.error}`);
  // contact is a distance within CONTACT_DISTANCE (0.01 mm): the first value found there is at most that far short of the geometry's 89
  H.check(stop.value <= CONTACT_LIFT + 1e-6 && stop.value > CONTACT_LIFT - 0.02, `it stops where the pin's top reaches the stop: driver ${stop.value}, geometry ${CONTACT_LIFT}`);
  H.check([stop.a, stop.b].sort().join(',') === 'pin,stop', `the two that touch are the pin and the stop: ${stop.a}, ${stop.b}`);
  H.check(/接觸/.test(document.querySelector('[data-motion-stop="contact"]')?.textContent ?? ''), 'the report says which two touch');
  await H.wait(150);
  H.check(collided() === 'pin,stop', `the last frame marks both components red: ${collided()}`);
  await window.__shot?.('motion-contact-red');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field('motionFrame'), '0');
  field('motionFrame').dispatchEvent(new Event('input', { bubbles: true }));
  await H.wait(150);
  H.check(collided() === '', `another frame is not red: ${collided()}`);

  // ---- 重新計算 with the parts as they are keeps the results; a part changed on disk and read again voids them (undo is off while a panel is open)
  a.setMotionFrame(run2.result.frames.length - 1);
  await H.ctrl('b');
  await H.wait(1500);
  H.check(draft().run?.status === 'done', `重新計算 with unchanged parts keeps the results: ${draft().run?.status}`);
  const pinFile = await io.readPartFile(await H.readAt('削邊銷.3dbx'));
  const changed = { ...pinFile.doc, features: [...pinFile.doc.features, { id: 'motionStaleCoordSys', type: 'coordSys', name: '座標系-運動', suppressed: false, x: { kind: 'datum', name: 'plane:right' }, y: { kind: 'datum', name: 'plane:top' } }] };
  await H.writeAt('削邊銷.3dbx', await io.writePartFile(changed, pinFile.blobs));
  await H.ctrl('b');
  await H.waitFor(() => draft().run?.status === 'stale', 20000, 'the results to be void');
  H.check(/零件在運動研究之後已變更/.test(document.querySelector('[data-motion-error]')?.textContent ?? ''), 'the panel says why the results are void');
  H.check(!document.querySelector('[data-motion-timeline]') && collided() === '', 'no timeline and nothing red');
  H.check(placements() === placed && mates() === mated, 'and nothing was written');
  await H.solved();
  H.check(Math.abs(liftShown() - 10) < 1e-6, `the view shows the assembly as solved: lift ${liftShown().toFixed(6)}`);

  // ---- a new study driven by a turn, its three faces picked in the view: the pin turns 90° about the hole axis
  await H.pmSelect('運動研究', '');
  H.check(draft().editing === null && draft().id !== H.asm().doc.motions[0].id, `a new study: ${draft().id}`);
  await H.pmSelect('驅動', 'turn');
  H.check(draft().driver.kind === 'turn' && draft().picking === 'axis', 'a turn asks for its axis first');
  await H.pickOn('plate', 'face', HOLE);
  await H.pickOn('plate', 'face', SIDE);
  await H.pickOn('pin', 'face', FLAT);
  const d = draft().driver;
  H.check(d.axis?.ref.name === HOLE && d.a?.ref.name === SIDE && d.b?.ref.name === FLAT && draft().picking === null, `the three faces were picked in order: ${JSON.stringify(d)}`);
  await type('motionFrom', '0');
  await type('motionTo', '90');
  await click('motionSetFrom');
  await H.waitFor(() => draft().from !== '0', 3000, 'the start read').catch(() => {});
  const read = Number(draft().from);
  H.check(Number.isFinite(read) && read >= -180 && read <= 180, `「設為起點」 reads the turn the pin shows (−180° to 180°): ${draft().from}`);
  await type('motionFrom', '0');
  const run3 = await runAndWait();
  H.check(run3.status === 'done' && run3.result.stop.reason === 'done', `the turn ran: ${run3.status} ${run3.error ?? ''} ${run3.result?.stop.reason} ${run3.result?.stop.message ?? ''}`);
  const first = run3.result.frames[0].poses.get('pin');
  const last = run3.result.frames.at(-1).poses.get('pin');
  const dir = (pose) => {
    const o = transform(pose, [0, 0, 0]);
    const x = transform(pose, [1, 0, 0]);
    return [x[0] - o[0], x[2] - o[2]];
  };
  const [u, v] = [dir(first), dir(last)];
  const turned = (Math.atan2(u[0] * v[1] - u[1] * v[0], u[0] * v[0] + u[1] * v[1]) * 180) / Math.PI;
  H.check(Math.abs(Math.abs(turned) - 90) < 1e-4, `the pin turned 90° about the hole axis: ${turned.toFixed(6)}°`);
  H.check(H.asm().doc.motions.length === 2, 'a second study is in the document');

  // ---- deleting a saved study via the panel button; disabled on an unsaved new draft; undo after closing restores it
  H.check(!button('deleteMotion').disabled, 'delete button is enabled for a saved study');
  const deletedId = draft().editing;
  await click('deleteMotion');
  H.check(H.asm().doc.motions.length === 1 && !H.asm().doc.motions.some((m) => m.id === deletedId), 'deleteMotion removes the open study');
  H.check(draft().editing === H.asm().doc.motions[0].id, `panel switches to the remaining study: ${draft().editing}`);
  await H.pmSelect('運動研究', '');
  H.check(draft().editing === null && button('deleteMotion').disabled, 'delete button is disabled on a new unsaved draft');

  // ---- closing: Esc; the view shows the assembly as solved, and nothing but the studies was written
  await H.key('Escape');
  await H.wait(200);
  H.check(!H.asm().motion && !panel(), 'Esc closes the panel');
  H.check(placements() === placed && mates() === mated, 'placements and mates are the same bytes as before the study was opened');
  H.check(Math.abs(liftShown() - 10) < 1e-6, 'the view shows the assembly as solved');
  await H.ctrl('z');
  await H.wait(200);
  H.check(H.asm().doc.motions.length === 2 && H.asm().doc.motions.some((m) => m.id === deletedId), 'Ctrl+Z after closing restores the deleted study');
  return { frames: frames.length, contact: stop.value, turned };
};
