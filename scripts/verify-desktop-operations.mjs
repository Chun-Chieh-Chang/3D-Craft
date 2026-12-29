/**
 * Works in the installed desktop program the way a person does (M5 item 3), with real mouse and keyboard input: draws and extrudes a part, saves it,
 * makes a drawing with a Chinese note, chooses the regular-script font (楷體) and exports a PDF, exports a STEP file and opens it again.
 *
 *   node scripts/verify-desktop-operations.mjs <desktop.exe> <x.y.z> <output folder> [port]
 *
 * The folder gets a picture of every step, the PDF, the STEP file and report.json. What this cannot show: the system's own open and save dialogs (files
 * go into a project kept in the program, downloads into the folder, and the file to open is answered over the debugging port), and the question whether
 * the program may use the computer's fonts, which is answered 「允許」 here; report.json says whether it would have been asked.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { rolldown } from 'rolldown';
import { withInstalledDesktop } from './verify-installed-desktop.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const NOTE = '未注倒角 C0.5，表面處理：染黑';
const [exeArg, version, outArg, portArg] = process.argv.slice(2);
assert.ok(exeArg && /^\d+\.\d+\.\d+$/.test(version ?? '') && outArg, 'Usage: node scripts/verify-desktop-operations.mjs <desktop.exe> <x.y.z> <output folder> [port]');
const out = resolve(outArg);
mkdirSync(out, { recursive: true });
const report = { exe: resolve(exeArg), version, ok: false, steps: [] };

// Node cannot run the TypeScript of the PDF reader as it is
const built = await (await rolldown({ input: fileURLToPath(new URL('../packages/drawing/src/pdfRead.ts', import.meta.url)), platform: 'node' })).generate({ format: 'esm' });
const { readPdf } = await import('data:text/javascript;base64,' + Buffer.from(built.output[0].code).toString('base64'));

async function operate({ send, events }) {
  const js = async (f, ...args) => {
    const r = await send('Runtime.evaluate', { expression: `(${f})(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
    return r.result.value;
  };
  const until = async (f, what, ms = 20_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
      const v = await f();
      if (v) return v;
    }
    throw new Error(`waited ${ms / 1000} s for ${what}; the program says: ${await status()}`);
  };
  const mouse = (type, x, y, more = {}) => send('Input.dispatchMouseEvent', { type, x, y, ...more });
  const at = async (x, y) => {
    await mouse('mouseMoved', x - 9, y - 6);
    await sleep(40);
    await mouse('mouseMoved', x, y);
    await sleep(60);
    await mouse('mousePressed', x, y, { button: 'left', buttons: 1, clickCount: 1 });
    await sleep(60);
    await mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 });
    await sleep(300);
  };
  /** The middle of a visible, enabled element that the mouse would really hit there. */
  const find = (selector, text = null) => js((s, t) => {
    const e = [...document.querySelectorAll(s)].find((x) => x.getClientRects().length && !x.disabled && (t === null || x.textContent.trim() === t));
    if (!e) return null;
    e.scrollIntoView({ block: 'nearest' });
    const r = e.getBoundingClientRect();
    const p = { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    const top = document.elementFromPoint(p.x, p.y);
    return top && (e.contains(top) || top.contains(e)) ? p : null;
  }, selector, text);
  const click = async (selector, text) => {
    const p = await until(() => find(selector, text), `「${text ?? selector}」 to be there to click`);
    await at(p.x, p.y);
  };
  const key = async (k, vk, modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: k, code: k.length === 1 ? `Key${k.toUpperCase()}` : k, windowsVirtualKeyCode: vk, modifiers });
    await sleep(150);
  };
  const fill = async (selector, text) => {
    await click(selector);
    await key('a', 65, 2);
    await send('Input.insertText', { text });
    await sleep(150);
  };
  const tab = (name) => click('.tabs .menu > .tab', name);
  /** A command of the 檔案 menu, which may be open or not. */
  const file = async (id) => {
    const button = `button[data-help="${id}"]`;
    if (!(await find(button))) await click('.file-tab');
    await sleep(300);
    if (!(await find(button))) await click('.file-tab');
    await click(button);
  };
  const status = () => js(() => document.querySelector('.status-bar')?.innerText.replaceAll('\n', ' | '));
  const said = (text) => until(async () => (await status()).includes(text), `「${text}」`);
  const volume = async () => Number(/體積 ([\d.]+) mm/.exec(await status())?.[1]);
  const near = (a, b) => Math.abs(a - b) <= 1e-6 * Math.abs(b) + 0.001;
  const downloaded = async (name) => {
    await until(() => events.some((e) => e.method === 'Browser.downloadProgress' && e.params.state === 'completed') && existsSync(join(out, name)), `${name} to be written`);
    events.length = 0;
    return readFileSync(join(out, name));
  };
  const step = async (name, f) => {
    const started = Date.now();
    const entry = { name, ok: false };
    report.steps.push(entry);
    try {
      Object.assign(entry, await f());
      entry.ok = true;
    } finally {
      entry.ms = Date.now() - started;
      const { data } = await send('Page.captureScreenshot', { format: 'png' });
      writeFileSync(join(out, `${String(report.steps.length).padStart(2, '0')}-${name}.png`), Buffer.from(data, 'base64'));
    }
  };

  await send('Page.enable');
  await send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: out, eventsEnabled: true });
  // the window's own size differs between computers; the same one everywhere keeps every command in the bar
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await sleep(500);
  let solid;

  await step('sketch-and-extrude', async () => {
    await click('.tree-row .name', '前基準面');
    await tab('建模');
    await click('.tools button', '草圖');
    await said('正在編輯：草圖1');
    await sleep(1000); // the view turns to face the plane
    await click('.tools button', '中心矩形');
    const c = await js(() => { const r = document.querySelector('.viewport-canvas canvas').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
    await at(c.x, c.y);
    await at(c.x + 150, c.y - 80);
    await key('Escape', 27);
    await click('.tools button', '離開草圖');
    await tab('建模');
    await click('.tools button', '伸長填料/基材');
    const first = await until(volume, 'the preview of the extrusion');
    const depth = await until(() => js(() => { const r = [...document.querySelectorAll('.property-manager .pm-row')].find((x) => x.querySelector('span')?.textContent === '深度'); const i = r?.querySelector('input'); i?.setAttribute('data-check', 'depth'); return i?.value; }), 'the depth');
    await fill('[data-check="depth"]', String(Number(depth) * 2));
    await key('Enter', 13);
    await until(async () => near(await volume(), first * 2), 'twice the depth to give twice the volume');
    if (await find('.property-manager button, button', '套用')) await click('button', '套用');
    await until(async () => (await find('.property-manager button', '套用')) === null, 'the extrusion to be applied');
    solid = await volume();
    assert.ok(near(solid, first * 2), `the volume after applying: ${solid}`);
    return { volume: solid };
  });

  await step('save-part', async () => {
    await file('browser-projects');
    await fill('[data-new-name]', '王小明的案子');
    await click('[data-create]');
    await file('save');
    await fill('[data-project-file="save"] [data-file-name]', '底板');
    await click('[data-project-file="save"] [data-save]');
    await said('已儲存 底板.3dbx');
  });

  await step('drawing-chinese-note', async () => {
    await file('new-drawing');
    await click('[data-action="standardViews"]');
    await tab('註記');
    await click('button[data-help="drw-note"]');
    const sheet = await js(() => { const r = document.querySelector('[data-svg] svg').getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; });
    const spot = [sheet.x + sheet.w * 0.13, sheet.y + sheet.h * 0.12]; // twice in the same place: a note without a leader
    await at(...spot);
    await at(...spot);
    await fill('[data-field="noteText"]', NOTE);
    await at(sheet.x + sheet.w * 0.9, sheet.y + sheet.h * 0.1);
    await until(() => js((t) => [...document.querySelectorAll('[data-svg] text')].some((x) => x.textContent === t), NOTE), 'the note on the sheet');
  });

  await step('kai-font-pdf', async () => {
    const asks = await js(async () => (await navigator.permissions.query({ name: 'local-fonts' })).state);
    await send('Browser.grantPermissions', { origin: 'http://tauri.localhost', permissions: ['localFonts'] });
    await until(() => find('[data-field="pdfFontSelect"]'), 'the list of fonts');
    await js(() => document.querySelector('[data-field="pdfFontSelect"]').focus());
    await key('ArrowDown', 40);
    await said('已選用字型 楷體');
    await click('[data-action="exportPdf"]');
    const bytes = await downloaded('底板.pdf');
    const pdf = readPdf(new Uint8Array(bytes));
    const texts = pdf.pages.flatMap((p) => p.texts.map((t) => t.text));
    assert.ok(texts.includes(NOTE) && texts.includes('底板'), `the Chinese in the PDF: ${texts.join(' / ')}`);
    const fonts = [...new Set([...bytes.toString('latin1').matchAll(/\/BaseFont \/([^\s/]+)/g)].map((m) => m[1]))];
    assert.ok(fonts.some((f) => /kai/i.test(f)), `no regular-script font in the PDF: ${fonts.join(', ')}`);
    return { fontPermissionBefore: asks, fonts };
  });

  await step('save-drawing', async () => {
    await file('save');
    await click('[data-project-file="save"] [data-save]');
    await said('已儲存 底板.3dbd');
  });

  await step('step-export-and-open', async () => {
    await file('open');
    await click('[data-project-file="open"] [data-file="底板.3dbx"]');
    await said('已開啟 底板.3dbx');
    await file('export-step');
    events.length = 0;
    await click('.modal button', '輸出');
    const text = (await downloaded('底板.step')).toString('latin1');
    assert.ok(text.startsWith('ISO-10303-21;') && text.includes('MANIFOLD_SOLID_BREP'), 'the STEP file has a solid');
    await send('Page.setInterceptFileChooserDialog', { enabled: true });
    await file('open');
    await click('[data-outside]');
    const chooser = await until(() => events.find((e) => e.method === 'Page.fileChooserOpened'), 'the file chooser');
    await send('DOM.setFileInputFiles', { files: [join(out, '底板.step')], backendNodeId: chooser.params.backendNodeId });
    await until(() => js(() => [...document.querySelectorAll('.tree-row')].every((r) => !/草圖1/.test(r.textContent)) && !!document.querySelector('.tree-row')), 'the STEP file to replace the part');
    await until(async () => near(await volume(), solid), `the imported solid to have the same volume ${solid}`, 30_000);
    return { volume: await volume(), tree: await js(() => [...document.querySelectorAll('.tree-row .name')].map((r) => r.textContent)) };
  });
}

try {
  await withInstalledDesktop(report.exe, version, portArg === undefined ? null : Number(portArg), operate);
  report.ok = true;
} catch (error) {
  report.error = error.message;
  process.exitCode = 1;
}
writeFileSync(join(out, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify(report));
