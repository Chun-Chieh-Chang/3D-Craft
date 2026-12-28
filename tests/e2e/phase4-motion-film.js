// The film of a motion study (ADR 0313): exported from the panel, then opened by the browser's own player and compared with the timeline.
//   await __motionFilm.run(); await __motionFilm.guards();
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2, { store } = H;
const model = await import(`${root}packages/model/src/index.ts`), io = await import(`${root}packages/io/src/index.ts`);
const must = (ok, why) => { if (!ok) throw new Error(why); };
const face = (name) => ({ kind: 'face', name }), at = (position) => ({ position, rotation: [0, 0, 0, 1] });
const panel = () => document.querySelector('.property-manager[data-help="motion"]');
const field = (n) => panel().querySelector(`[data-field="${n}"]`), button = (n) => panel().querySelector(`[data-action="${n}"]`);
const set = async (n, v) => { const f = field(n), select = f.tagName === 'SELECT'; Object.getOwnPropertyDescriptor((select ? HTMLSelectElement : HTMLInputElement).prototype, 'value').set.call(f, v); f.dispatchEvent(new Event(select ? 'change' : 'input', { bubbles: true })); f.focus(); f.blur(); await H.wait(60); };
const draft = () => H.asm().motion;
const pinY = () => store.viewer.instances.get('pin').group.matrix.elements[13];

/** 定位板 with a 削邊銷 in its hole that is lifted from 2 to `to` mm, below a second plate it would touch at 89 (as phase4-motion.js). */
async function ready(to) {
  await H.project({ '定位板.3dbx': `${H.GOLDEN}locating-plate.3dbx`, '削邊銷.3dbx': `${H.GOLDEN}diamond-pin.3dbx` });
  let doc = model.createEmptyAssembly();
  const put = (c) => { doc = model.applyAssemblyCommand(doc, c); };
  put({ type: 'insertComponent', file: { id: 'file1', path: '定位板.3dbx' }, component: { id: 'plate', file: 'file1', instance: 1, fixed: true, placement: at([0, 0, 0]) } });
  put({ type: 'insertComponent', file: { id: 'file2', path: '削邊銷.3dbx' }, component: { id: 'pin', file: 'file2', instance: 1, fixed: false, placement: at([-30, 40, 12]) } });
  put({ type: 'insertComponent', component: { id: 'stop', file: 'file1', instance: 2, fixed: true, placement: at([20, 120, 0]) } });
  const mate = (id, name, type, a, b, extra) => ({ id, name, type, a: { component: 'plate', ref: face(a) }, b: { component: 'pin', ref: face(b) }, suppressed: false, ...extra });
  put({ type: 'insertMate', mate: mate('shank', '同軸心', 'concentric', 'cut1:side:sketch2.ci6', 'revolve1:side:sketch1.l3#1', { align: 'aligned' }) });
  put({ type: 'insertMate', mate: mate('lift', '升降', 'distance', 'extrude1:cap:end', 'revolve1:side:sketch1.l4', { value: '10', align: 'antiAligned' }) });
  await H.writeAt('升降.3dba', await io.writeAssemblyFile(doc));
  H.next.open = '升降.3dba'; await H.action('檔案', '開啟舊檔'); await H.wait(300);
  if (store.getState().folderRequest) await H.modalButton('選擇資料夾…');
  await H.loaded(); await H.waitFor(() => H.asm().solution && store.viewer.instances.size === 3, 20000, 'the assembly');
  await H.action('組合件', '運動研究'); await H.waitFor(panel, 5000, 'the panel');
  store.assembly.setMotionValue('from', '2'); store.assembly.setMotionValue('to', String(to)); await H.wait(60);
  button('motionRun').click(); await H.waitFor(() => draft().run && draft().run.status !== 'running', 120000, 'the run');
  must(draft().run.status === 'done', draft().run.error); await H.waitFor(() => button('motionFilm'), 5000, 'the film fields');
}
/** The files the page hands to the browser while `f` runs. */
async function downloads(f) {
  const files = [], click = HTMLAnchorElement.prototype.click, make = URL.createObjectURL, blobs = new Map();
  URL.createObjectURL = (b) => { const u = make.call(URL, b); blobs.set(u, b); return u; };
  HTMLAnchorElement.prototype.click = function () { if (this.download) files.push({ name: this.download, blob: blobs.get(this.href) }); else click.call(this); };
  try { await f(); } finally { URL.createObjectURL = make; HTMLAnchorElement.prototype.click = click; }
  return files;
}
const pixels = (source, w, h) => { const c = new OffscreenCanvas(w, h).getContext('2d'); c.drawImage(source, 0, 0, w, h); return c.getImageData(0, 0, w, h).data; };
/** The mean difference of two pictures (0..255), and how many of their pixels differ by more than 40. */
const compare = (a, b) => { let sum = 0, far = 0; for (let i = 0; i < a.length; i += 4) { const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2])); sum += d; if (d > 40) far++; } return { mean: sum / (a.length / 4), far }; };
async function player(blob) { const v = document.createElement('video'); v.muted = true; v.src = URL.createObjectURL(blob); await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new Error(`the player refuses it: ${v.error?.message}`)); }); return v; }
const seek = (v, t) => new Promise((ok) => { v.onseeked = () => ok(); v.currentTime = t; });
const nearest = (values, x) => values.reduce((b, v, i) => (Math.abs(v - x) < Math.abs(values[b] - x) ? i : b), 0);

window.__motionFilm = {
  run: async () => {
    await ready(80);
    const v = store.viewer, W = 1280, h = 720, values = draft().run.result.frames.map((f) => f.value);
    field('motionPingPong').click(); await set('filmSeconds', '1'); store.assembly.setMotionFrame(7); await H.wait(150);
    const y0 = pinY(), view = JSON.stringify(v.camera.toJSON().object), canvas = v.renderer.domElement, size = [canvas.width, canvas.height].join();
    const shoot = v.film(W, h); // the view the film begins with, for the comparison
    let turned = false, covered = false;
    const files = await downloads(async () => {
      button('motionFilm').click();
      await H.waitFor(() => draft().video?.done > 10, 60000, 'the film to go on');
      const box = canvas.getBoundingClientRect(); covered = !!document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('[data-film-progress]');
      must(button('motionPlay').disabled && field('motionFrame').disabled && button('motionRun').disabled && field('motionFrom').disabled, 'the study cannot be changed meanwhile');
      await window.__shot?.('exporting');
      v.setView('top'); turned = true; // from the menu or a key: the film keeps its own view
      await H.waitFor(() => !draft().video, 120000, 'the film to end'); await H.wait(100);
    });
    must(turned && covered, 'the view was turned meanwhile, and is covered');
    must(files.length === 1 && files[0].name === '升降-運動1.mp4' && files[0].blob.type === 'video/mp4', JSON.stringify(files.map((f) => f.name)));
    must(draft().run.frame === 7 && Math.abs(pinY() - y0) < 1e-9, 'the timeline is back where it was');
    must([canvas.width, canvas.height].join() === size, 'the canvas has its size back');
    must(store.getState().notice?.text.includes('升降-運動1.mp4'), store.getState().notice?.text);
    // the browser's own player: size, length, and picture by picture against the solved frame that belongs there
    const p = await player(files[0].blob), N = 59; // 30 there, 29 back
    must(p.videoWidth === W && p.videoHeight === h && Math.abs(p.duration - N / 30) < 1e-3, `${p.videoWidth}x${p.videoHeight}, ${p.duration} s`);
    const seen = [];
    for (const i of [0, 9, 20, 29, 40, 58]) {
      await seek(p, (i + 0.5) / 30);
      const step = i < 30 ? i : 58 - i, frame = step === 29 ? values.length - 1 : nearest(values, values[0] + (values.at(-1) - values[0]) * step / 29);
      const got = pixels(p, W, h), of = async (f) => { store.assembly.setMotionFrame(f); await H.wait(150); return compare(got, shoot((c) => pixels(c, W, h))); };
      const right = await of(frame), wrong = await of(frame > values.length / 2 ? 0 : values.length - 1);
      seen.push([i, frame, +right.mean.toFixed(2), right.far, wrong.far]);
      must(right.mean < 4 && right.far * 8 < wrong.far, `picture ${i} is frame ${frame}: ${JSON.stringify({ right, wrong })}`);
    }
    return { pass: true, bytes: files[0].blob.size, seen, view: view.length };
  },
  guards: async () => {
    await ready(120); // runs into the stop at 89
    must(draft().run.result.stop.reason === 'contact', 'the study stops at the contact');
    const last = draft().run.result.frames.length - 1;
    for (const bad of ['', '0', '-1', '61', 'x']) { await set('filmSeconds', bad); must(button('motionFilm').disabled && panel().querySelector('[data-film-error]'), `"${bad}" is refused and said`); }
    await set('filmSeconds', '1');
    const none = async (name, act, said) => {
      store.dismissNotice?.();
      const files = await downloads(async () => { button('motionFilm').click(); await H.waitFor(() => draft()?.video?.done > 2, 60000, 'the film to go on'); await act(); await H.waitFor(() => !draft()?.video && !document.querySelector('[data-film-progress]'), 10000, `${name}: it ends`); await H.wait(400); });
      must(files.length === 0, `${name}: no file`); must(store.getState().notice?.text.includes(said), `${name}: ${store.getState().notice?.text}`);
    };
    await none('cancel', () => document.querySelector('[data-action="cancelFilm"]').click(), '已停止輸出影片');
    must(draft().run.frame === last && draft().run.status === 'done', 'cancelled: the timeline is back, the run kept');
    // a browser that cannot encode says so
    const real = window.VideoEncoder; delete window.VideoEncoder; window.VideoEncoder = undefined;
    try { const files = await downloads(async () => { button('motionFilm').click(); await H.waitFor(() => /H\.264/.test(store.getState().notice?.text ?? '') && !draft().video, 5000, 'the refusal'); }); must(files.length === 0, 'no file'); } finally { window.VideoEncoder = real; }
    // 1080p at 60: the size asked for, and the end is the contact, in red
    await set('filmSize', '1'); await set('filmRate', '60');
    const [film] = await downloads(async () => { button('motionFilm').click(); await H.waitFor(() => draft().video, 5000, 'it begins'); await H.waitFor(() => !draft().video, 170000, 'the film'); await H.wait(100); });
    const p = await player(film.blob); must(p.videoWidth === 1920 && p.videoHeight === 1080 && Math.abs(p.duration - 1) < 1e-3, `${p.videoWidth}x${p.videoHeight} ${p.duration}`);
    const red = (d) => { let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 140 && d[i] > 1.5 * d[i + 1] && d[i] > 1.5 * d[i + 2]) n++; return n; };
    await seek(p, 0.01); const before = red(pixels(p, 960, 540)); await seek(p, 59.5 / 60); const after = red(pixels(p, 960, 540));
    const truth = store.viewer.film(1920, 1080)((c) => red(pixels(c, 960, 540))); // the timeline is on the contact
    must(truth > 500 && Math.abs(after - truth) < 0.1 * truth && before < 0.1 * truth, `the contact is red at the end: ${before} -> ${after}, the timeline shows ${truth}`);
    // and it is the same red: a film whose colours are coded one way and read another is off by 8 or more here
    const shown = store.viewer.film(1920, 1080)((c) => pixels(c, 960, 540)), got = pixels(p, 960, 540), off = [0, 0, 0]; let of = 0;
    for (let i = 0; i < shown.length; i += 4) if (shown[i] > 140 && shown[i] > 1.5 * shown[i + 1] && shown[i] > 1.5 * shown[i + 2]) { of++; for (let k = 0; k < 3; k++) off[k] += got[i + k] - shown[i + k]; }
    must(of === truth && off.every((d) => Math.abs(d / of) < 3), `the red of the film is off by ${off.map((d) => (d / of).toFixed(1))}`);
    await none('closed', () => button('closeMotion').click(), '已停止輸出影片');
    must(!panel(), 'the panel is closed');
    return { pass: true, before, after, truth, off: off.map((d) => +(d / of).toFixed(2)) };
  },
};
