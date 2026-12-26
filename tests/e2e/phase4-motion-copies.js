// Copies of patterns and mirrors in a motion study, in the browser (ADR 0301 §12). Run it in a freshly loaded app page (http://127.0.0.1:5391, viewport 1280×720):
//
//   await import('/@fs/<checkout>/tests/e2e/phase4-motion-copies.js?' + Date.now());
//   await __motionCopies.run();
//
// The set-up of phase4-motion.js: a 定位板 (fixed), a 削邊銷 in its left hole (x = −40) whose flange is 「升降」 above the plate, and a second 定位板
// (fixed) as a stop. The pin is 31 mm tall from its origin, so its top is at y = lift + 31; the stop's underside is at y = 120: what is under it
// touches it at lift 89. The stop is never over the pin itself, only over its copy: with the copy left out the study would run to its end at 100.
//   1. a linear pattern, 200 along x: the copy's axis is at x = 160, the stop's middle at x = 220, as far from it as in phase4-motion.js;
//   2. a mirror in 右基準面 (x = 0): the reflection's axis is at x = +40, the stop's middle at x = 100.

const here = new URL(import.meta.url).pathname;
const root = here.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2;
const { store } = H;
const model = await import(`${root}packages/model/src/index.ts`);
const io = await import(`${root}packages/io/src/index.ts`);
const copies = (window.__motionCopies = {});

const face = (name) => ({ kind: 'face', name });
const at = (position) => ({ position, rotation: [0, 0, 0, 1] });
const STOP_Y = 120;
const CONTACT_LIFT = STOP_Y - 31;
const draft = () => H.asm().motion;
const panel = () => document.querySelector('.property-manager[data-help="motion"]');
/** The instances drawn in the color of a collision, by their own keys: read from the materials on the screen, not from what they were asked to be. */
const redNow = () => {
  const colors = new Map([...store.viewer.instances].map(([key, inst]) => [key, inst.body.material.color.getHex()]));
  return [...colors].filter(([, c]) => ((c >> 16) & 255) > 150 && (c & 255) < 120).map(([key]) => key).sort();
};
/** How high an instance is drawn (mm, its own origin): from the scene, not from where the assembly says it is. */
const drawnAt = (key) => store.viewer.instances.get(key).group.matrix.elements[13];
const type = async (name, text) => {
  const f = panel().querySelector(`[data-field="${name}"]`);
  f.focus();
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, text);
  f.dispatchEvent(new Event('input', { bubbles: true }));
  f.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  f.blur();
  await H.wait(120);
};
const toFrame = async (n) => {
  const f = panel().querySelector('[data-field="motionFrame"]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, String(n));
  f.dispatchEvent(new Event('input', { bubbles: true }));
  await H.wait(150);
};

async function open(name, stopX, pattern) {
  let doc = model.createEmptyAssembly();
  const add = (cmd) => (doc = model.applyAssemblyCommand(doc, cmd));
  add({ type: 'insertComponent', file: { id: 'file1', path: '定位板.3dbx' }, component: { id: 'plate', file: 'file1', instance: 1, fixed: true, placement: at([0, 0, 0]) } });
  add({ type: 'insertComponent', file: { id: 'file2', path: '削邊銷.3dbx' }, component: { id: 'pin', file: 'file2', instance: 1, fixed: false, placement: at([-40, 10, 0]) } });
  add({ type: 'insertComponent', component: { id: 'stop', file: 'file1', instance: 2, fixed: true, placement: at([stopX, STOP_Y, 0]) } });
  const mate = (id, label, kind, a, b, extra) => ({ id, name: label, type: kind, a: { component: 'plate', ref: face(a) }, b: { component: 'pin', ref: face(b) }, suppressed: false, ...extra });
  add({ type: 'insertMate', mate: mate('shank', '同軸心', 'concentric', 'cut1:side:sketch2.ci6', 'revolve1:side:sketch1.l3#1', { align: 'aligned' }) });
  add({ type: 'insertMate', mate: mate('lift', '升降', 'distance', 'extrude1:cap:end', 'revolve1:side:sketch1.l4', { value: '10', align: 'antiAligned' }) });
  add({ type: 'insertPattern', pattern });
  await H.writeAt(`${name}.3dba`, await io.writeAssemblyFile(doc));
  document.querySelector('.status-bar .notice')?.click();
  H.next.open = `${name}.3dba`;
  await H.action('檔案', '開啟舊檔');
  await H.wait(300);
  // the study run before is in the assembly that is open: it is let go
  if (document.querySelector('.modal')?.textContent.includes('要儲存變更嗎')) await H.modalButton('不儲存');
  await H.wait(300);
  if (store.getState().folderRequest) await H.modalButton('選擇資料夾…');
  await H.waitFor(() => store.getState().notice?.text === `已開啟 ${name}.3dba`, 20000, 'the assembly to open');
  await H.loaded();
  await H.waitFor(() => H.asm().solution && store.viewer.instances.size === 4, 20000, 'the parts and the copy drawn, the mates solved');
}

/** Lifts the pin from 10 to 100: its copy meets the stop at 89, and only those two are red, only in that frame. */
async function study(copy, shot) {
  const keys = [...store.viewer.instances.keys()].sort();
  H.check(keys.join() === ['pin', copy, 'plate', 'stop'].sort().join(), `drawn: ${keys}`);
  await H.action('組合件', '運動研究');
  await H.waitFor(() => panel(), 5000, 'the motion study panel');
  await type('motionFrom', '10');
  await type('motionTo', '100');
  panel().querySelector('[data-action="motionRun"]').click();
  await H.waitFor(() => draft()?.run && draft().run.status !== 'running', 120000, 'the study to run');
  const { status, result, error } = draft().run;
  H.check(status === 'done' && result.stop.reason === 'contact', `it stops at a contact: ${status} ${error ?? ''} ${result?.stop.reason}`);
  H.check(result.unchecked.length === 0 && result.unknown.length === 0, `every copy is checked: ${JSON.stringify([result.unchecked, result.unknown])}`);
  const { a, b, value, message } = result.stop;
  H.check([a, b].sort().join() === [copy, 'stop'].sort().join(), `the copy and the stop touch, not the pin: ${a}, ${b}`);
  H.check(value <= CONTACT_LIFT + 1e-6 && value > CONTACT_LIFT - 0.02, `where the copy's top reaches the stop: ${value}, geometry ${CONTACT_LIFT}`);
  // the panel names the copy as the assembly does, not by its id
  const said = panel().querySelector('[data-motion-stop="contact"]')?.textContent ?? '';
  H.check(/接觸/.test(said) && said.includes(result.names[copy]) && result.names[copy] !== copy && !said.includes(copy), `the panel names the copy: ${said} (${message})`);
  H.check(!/未做碰撞檢查/.test(panel().textContent), 'nothing is said to be unchecked');
  await H.wait(200);
  const red = redNow();
  H.check(red.join() === [copy, 'stop'].sort().join(), `only the copy and the stop are drawn red, not the pin it was made from: ${red}`);
  // the pin and its copy are drawn where the driver took them, the copy's top (31 over its origin) at the stop's underside
  const last = result.frames.at(-1).value;
  H.check(Math.abs(drawnAt('pin') - last) < 1e-5 && Math.abs(drawnAt(copy) - last) < 1e-5, `drawn at the last frame's lift ${last}: the pin ${drawnAt('pin')}, its copy ${drawnAt(copy)}`);
  await window.__shot?.(shot);
  await toFrame(0);
  H.check(Math.abs(drawnAt('pin') - 10) < 1e-5 && Math.abs(drawnAt(copy) - 10) < 1e-5, `the first frame draws both at lift 10: ${drawnAt('pin')}, ${drawnAt(copy)}`);
  H.check(redNow().length === 0, `nothing is red in the first frame: ${redNow()}`);
  await toFrame(result.frames.length - 1);
  H.check(redNow().length === 2, `and the two again in the last: ${redNow()}`);
  await H.key('Escape');
  await H.wait(300);
  H.check(!H.asm().motion && redNow().length === 0, `closed, nothing is red: ${redNow()}`);
  return { value, frames: result.frames.length, name: result.names[copy] };
}

copies.run = async () => {
  await H.project({ '定位板.3dbx': `${H.GOLDEN}locating-plate.3dbx`, '削邊銷.3dbx': `${H.GOLDEN}diamond-pin.3dbx` });
  await open('陣列升降', 220, { id: 'row', name: '線性陣列1', kind: 'linear', seed: 'pin', axis1: { kind: 'axis', axis: 'x' }, count1: 2, spacing1: '200' });
  const linear = await study('pin@row#2', 'motion-copy-linear');
  await open('鏡射升降', 100, { id: 'm', name: '鏡射1', kind: 'mirror', seed: 'pin', plane: 'plane:right' });
  const mirror = await study('pin@m', 'motion-copy-mirror');
  return { linear, mirror };
};
