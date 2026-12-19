// await __menuLayout.part();
// await __menuLayout.narrow();
// await __menuLayout.sketchTab();
// await __menuLayout.documents();
// await __menuLayout.customize();
//
// The regrouped CommandManager (docs/design/menu-redesign/plan.md, 2026-12-03), as a person uses it in the app's page: the tabs of each kind of document
// with 檔案 as the top bar's menu; the commands under headings; Ctrl+K finds a command by its name or where it is, shows the ones that cannot be used now
// and runs the one chosen; the keyboard walks the menus and Esc folds up only the top layer; tabs that do not fit are under 更多, and a menu opened from
// there stays inside the window; a sketch shows the 草圖 tab and gives back the tab it was on. Not a Vitest test (`npm run verify:ui` runs it).
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2, { store } = H, B = await import(`${root}tests/phase1/builders.ts`), io = await import(`${root}packages/io/src/index.ts`);
const M = (window.__menuLayout = {});
const state = () => store.getState();
const must = (v, why) => {
  if (!v) throw new Error(why);
};
const key = (k, extra = {}) => (document.activeElement ?? window).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...extra }));
/** The tab names in order, those under 更多 too. */
const allTabs = async () => {
  const names = [...document.querySelectorAll('.tabs .menu > .tab:not(.more-tab)')].map((x) => x.textContent);
  const more = document.querySelector('.tabs [data-menu="more"] > .tab');
  if (more) {
    more.click();
    await H.wait(100);
    names.push(...[...document.querySelectorAll('[data-more-tab]')].map((b) => b.textContent));
    more.click();
    await H.wait(80);
  }
  return names;
};
const fits = (el) => {
  const r = el.getBoundingClientRect();
  return r.left >= 0 && r.right <= innerWidth + 1;
};
async function part(body = false) {
  H.ready();
  await H.project({});
  const fs = [B.sketch('s', B.front, B.rectangle('r', 0, 0, 30, 20))];
  if (body) fs.push(B.extrude('e', 's', 'boss', { type: 'blind', depth: '10' }));
  await H.writeAt('選單驗收.3dbx', await io.writePartFile(B.build(...fs)));
  await H.open('選單驗收.3dbx');
  await H.waitFor(() => !state().rebuilding && state().result, 20000, 'native result');
}

M.part = async () => {
  await part(true);
  const tabs = await allTabs();
  must(tabs.join() === '檔案,建模,草圖,曲面,鈑金,檢查,管理,檢視', `part tabs: ${tabs}`);
  must(document.querySelector('.tabs .tab.active')?.textContent === '建模', 'a part opens on 建模');
  // every group of 建模 has its heading, and the commands are under it
  H.tab('建模');
  await H.wait(150);
  const panel = document.querySelector('[data-panel="modeling"]:not(.folded)');
  const groups = [...panel.querySelectorAll('.menu-group-title')].map((x) => x.textContent);
  must(groups.join() === '草圖,建立,除料,修飾,排列,參考幾何,實體操作,孔與機械,塑膠結構', `modeling groups: ${groups}`);
  must(panel.querySelector('[data-group="modify"] [data-help="fillet"]') && !panel.querySelector('[data-help="fillet"]').disabled, 'fillet under 修飾, usable on a body');
  must(fits(panel), 'the menu is inside the window');
  await window.__shot?.('menu-modeling');

  // Esc in the Ribbon gives focus back to the active tab name; the model's own Esc is not reached
  panel.querySelector('[data-help="fillet"]').focus();
  key('Escape');
  await H.wait(100);
  must(!document.querySelector('.menu.open'), 'Esc leaves no open dropdown');
  must(document.activeElement?.textContent === '建模', `the focus is back on 建模: ${document.activeElement?.textContent}`);

  // Ribbon group popover opens compactly inside viewport and Esc closes it back to the group trigger
  const modifyTrigger = document.querySelector('[data-group-trigger="modify"]');
  must(modifyTrigger, 'modify group has a Ribbon overflow trigger');
  modifyTrigger.click();
  await H.wait(80);
  const popover = document.querySelector('[data-group-popover="modify"].open');
  must(popover && fits(popover) && popover.querySelector('[data-help="draft"]'), 'modify group popover opens inside viewport with overflow commands');
  key('Escape');
  await H.wait(80);
  must(!document.querySelector('.ribbon-group-popover.open'), 'Esc closes group popover');

  // the keyboard: Enter on 檔案 opens its compact dropdown (with unavailable items folded), ↓ to next, ← back to name, → switches to 建模 Ribbon
  document.querySelector('[data-menu="file"] > .tab').focus();
  key('Enter');
  await H.wait(80);
  must(document.querySelector('[data-panel="file"]:not(.folded) [data-disabled-toggle]'), 'File menu folds unavailable commands behind toggle');
  await window.__shot?.('menu-file-compact');
  must(document.activeElement?.dataset.help === 'new-part', `Enter: the first command of 檔案: ${document.activeElement?.dataset.help}`);
  key('ArrowDown');
  await H.wait(30);
  must(document.activeElement?.dataset.help === 'new-part-template', `↓: ${document.activeElement?.dataset.help}`);
  key('ArrowUp');
  key('ArrowLeft');
  await H.wait(30);
  must(document.activeElement?.textContent === '檔案', '← on the first command: back to 檔案');
  key('ArrowRight');
  await H.wait(80);
  must(document.activeElement?.textContent === '建模' && document.querySelector('.ribbon-bar[data-panel="modeling"]'), '→ moves to 建模 and shows its Ribbon');
  key('Escape');
  await H.wait(80);

  // Ribbon collapse/expand toggle persists and restores cleanly
  const ribbonToggle = document.querySelector('[data-ribbon-toggle]');
  must(ribbonToggle && ribbonToggle.getAttribute('aria-expanded') === 'true', 'ribbon toggle starts expanded');
  ribbonToggle.click();
  await H.wait(80);
  must(!document.querySelector('.ribbon-bar') && ribbonToggle.getAttribute('aria-expanded') === 'false', 'ribbon collapses cleanly');
  ribbonToggle.click();
  await H.wait(80);
  must(document.querySelector('.ribbon-bar') && ribbonToggle.getAttribute('aria-expanded') === 'true', 'ribbon expands cleanly');

  // Ctrl+K: by name; one that cannot be used now is listed, greyed, with its reason; Enter runs the one chosen and closes the search
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
  await H.wait(150);
  const input = document.querySelector('.command-search-input');
  must(input && document.activeElement === input, 'Ctrl+K opens the search with the keyboard in it');
  const type = async (text) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await H.wait(120);
  };
  await type('除料');
  const results = () => [...document.querySelectorAll('.command-search-result')];
  const cut = results().find((r) => r.dataset.help === 'extrude-cut');
  must(cut && cut.querySelector('.command-search-path').textContent === '建模 › 除料', 'found by name, with where it is');
  must(results().some((r) => r.dataset.help === 'cut-with-surface'), 'a command of another tab is found too');
  await type('鈑金 邊線');
  must(results()[0]?.dataset.help === 'edge-flange', `found by where it is and its name: ${results().map((r) => r.dataset.help)}`);
  // 返回組合件 needs a part opened from an assembly; this one was opened by itself
  await type('返回組合件');
  must(state().returnTo === null, 'the part was not opened from an assembly');
  const back = results().find((r) => r.dataset.help === 'return-assembly');
  must(back?.classList.contains('disabled') && back.querySelector('.command-search-why') && back.title.length > '返回組合件'.length, `one that cannot be used now: greyed, with its usage tip: ${back?.className} / ${back?.title}`);
  must(document.querySelector('.command-search-result.chosen')?.dataset.help === 'return-assembly', 'it is the one chosen');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await H.wait(150);
  must(document.querySelector('.command-search') && state().active === 'part', 'Enter on one that cannot be used does nothing; the search stays open');
  await type('沒有這個指令xyz');
  must(results().length === 0 && /沒有符合/.test(document.querySelector('.command-search-count').textContent), 'nothing found says so');
  await type('系統選項');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await H.wait(250);
  must(state().dialog === 'options' && !document.querySelector('.command-search'), 'Enter runs it and the search closes');
  store.openDialog(null);
  await H.wait(150);
  // Esc in the search closes the search only
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
  await H.wait(150);
  document.querySelector('.command-search-input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  await H.wait(120);
  must(!document.querySelector('.command-search') && state().result, 'Esc closes the search, the part is still there');
  return { pass: true, tabs, groups: groups.length };
};

M.narrow = async () => {
  await part(true);
  const bar = document.querySelector('.command-bar');
  try {
    // a bar too narrow for every tab: as many as fit, the rest under 更多 — none cut off, nothing scrolls sideways
    bar.style.width = '720px';
    await H.waitFor(() => document.querySelector('.tabs [data-menu="more"]'), 3000, '更多 appears');
    const visible = [...document.querySelectorAll('.tabs .menu > .tab:not(.more-tab)')];
    must(visible.every((b) => b.getBoundingClientRect().right <= bar.getBoundingClientRect().right + 1), 'no tab is cut off');
    const tabs = await allTabs();
    must(tabs.join() === '檔案,建模,草圖,曲面,鈑金,檢查,管理,檢視', `every tab is still there: ${tabs}`);
    // a tab under 更多 opens its menu there, inside the window, and its commands run
    const more = document.querySelector('.tabs [data-menu="more"] > .tab');
    more.click();
    await H.wait(120);
    const last = [...document.querySelectorAll('[data-more-tab]')].pop();
    const name = last.textContent;
    last.click();
    await H.wait(200);
    must(more.classList.contains('active'), '更多 shows the tab chosen in it is the one on');
    const panel = document.querySelector('.menu-panel:not(.folded)');
    must(panel && fits(panel), `the menu of ${name} is inside the window`);
    await window.__shot?.('menu-narrow-more');
    const fit = panel.querySelector('[data-help="fit"]');
    must(name === '檢視' && fit && !fit.disabled, `the last tab is 檢視 and its commands work: ${name}`);
    fit.click();
    await H.wait(150);
    must(!document.querySelector('.menu.open'), 'running a command folds the menu up');
  } finally {
    bar.style.width = '';
  }
  await H.waitFor(() => !document.querySelector('.tabs [data-menu="more"]'), 3000, 'with room again every tab is back on the bar');
  return { pass: true };
};

M.sketchTab = async () => {
  await part(false);
  // on 曲面, a sketch is begun from the search: the 草圖 tab while it is open, 曲面 again when it is closed
  H.tab('曲面');
  await H.wait(100);
  key('Escape');
  await H.treeClick('前基準面');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
  await H.wait(150);
  const input = document.querySelector('.command-search-input');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '草圖');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await H.wait(120);
  must(document.querySelector('.command-search-result.chosen')?.dataset.help === 'sketch', 'the first result for 草圖 is the 草圖 command');
  input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
  await H.waitFor(() => state().editing?.kind === 'sketch', 10000, 'the sketch is open');
  await H.wait(150);
  must(document.querySelector('.tabs .tab.active')?.textContent === '草圖', 'a sketch shows the 草圖 tab');
  await H.action('草圖', '離開草圖');
  await H.waitFor(() => !state().editing, 10000, 'the sketch is closed');
  await H.wait(150);
  const now = document.querySelector('.tabs .tab.active')?.textContent;
  must(now === '曲面', `the tab it was on is back: ${now}`);
  return { pass: true };
};

M.documents = async () => {
  await part(true);
  await H.newDrawing();
  await H.waitFor(() => state().drw && H.page(state().drw.doc).views.length === 3, 20000, 'drawing views');
  const drawing = await allTabs();
  must(drawing.join() === '檔案,視圖配置,註記,表格', `drawing tabs: ${drawing}`);
  must(document.querySelector('.tabs .tab.active')?.textContent === '視圖配置', 'a drawing opens on 視圖配置');
  must(![...document.querySelectorAll('.quick-actions [data-help]')].some((b) => b.dataset.help === 'rebuild'), 'a drawing has no 重新計算, as before');
  H.tab('表格');
  await H.wait(120);
  must(document.querySelector('[data-panel="tables"] [data-help="drw-hole-table"]'), '孔表 is under 表格');
  key('Escape');
  await H.action('檔案', '新組合件');
  // the new drawing is unsaved: the app asks first, as it always has
  await H.modalButton('不儲存');
  if (state().folderRequest) await H.modalButton('選擇資料夾…');
  await H.waitFor(() => state().active === 'assembly', 10000, 'the new assembly');
  await H.wait(200);
  const assembly = await allTabs();
  must(assembly.join() === '檔案,組合件,檢查,管理,檢視', `assembly tabs: ${assembly}`);
  must(document.querySelector('.tabs .tab.active')?.textContent === '組合件', 'an assembly opens on 組合件');
  return { pass: true, drawing, assembly };
};

M.customize = async () => {
  localStorage.removeItem('3db.menuPrefs');
  await part(true);
  // Open from 檔案 footer
  H.tab('檔案');
  await H.wait(120);
  const trigger = document.querySelector('[data-menu-customize]');
  must(trigger && trigger.textContent.includes('自訂選單'), 'customize entry in File menu footer');
  trigger.click();
  await H.wait(150);
  const dlg = document.querySelector('.menu-customize');
  must(dlg && fits(dlg), 'customize dialog opens inside viewport');

  // Filter and pin fillet & measure-part
  const filter = dlg.querySelector('[data-customize-filter]');
  const setFilter = async (val) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(filter, val);
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    await H.wait(80);
  };
  await setFilter('圓角');
  const pinFillet = dlg.querySelector('[data-pin-add="fillet"]');
  must(pinFillet, 'filter finds fillet');
  pinFillet.click();
  await H.wait(80);
  await setFilter('');
  const pinMeasure = dlg.querySelector('[data-pin-add="measure-part"]');
  must(pinMeasure, 'measure-part available to pin');
  pinMeasure.click();
  await H.wait(80);

  // Move measure-part up before fillet
  dlg.querySelector('[data-pin-up="measure-part"]').click();
  await H.wait(80);
  const pinnedButtons = () => [...document.querySelectorAll('.quick-actions [data-pinned]')];
  must(pinnedButtons().map((b) => b.dataset.pinned).join() === 'measure-part,fillet', 'quick bar reflects reordered pins');
  must(pinnedButtons().every((b) => b.querySelector('.action-icon') && b.querySelector('.tool-label')?.textContent.trim()), 'pinned quick buttons show icon + text');

  // Reorder tab: move 檢視 up once
  dlg.querySelector('[data-tab-up="view"]').click();
  await H.wait(80);
  const stored = JSON.parse(localStorage.getItem('3db.menuPrefs') ?? '{}');
  must(stored.part?.pinned?.join() === 'measure-part,fillet' && Array.isArray(stored.part?.tabOrder), 'menuPrefs saved in localStorage');

  // Close and verify pinned button works, and tab order updated
  dlg.querySelector('[data-customize-close]').click();
  await H.wait(120);
  must(!document.querySelector('.menu-customize'), 'Done closes customize dialog');
  const reorderedTabs = await allTabs();
  must(reorderedTabs.join() === '檔案,建模,草圖,曲面,鈑金,檢查,檢視,管理', `tabs reflect custom order: ${reorderedTabs}`);
  document.querySelector('.quick-actions [data-pinned="fillet"]').click();
  await H.waitFor(() => state().editing?.kind === 'feature' && state().doc.features.some((f) => f.id === state().editing?.featureId && f.type === 'fillet') && document.querySelector('.property-manager'), 4000, 'pinned fillet opens tool');
  store.cancelEdit();
  await H.waitFor(() => !state().editing, 4000, 'fillet cancelled');

  // Re-open via CommandSearch footer and reset all defaults
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
  await H.wait(150);
  const fromSearch = document.querySelector('[data-menu-customize-search]');
  must(fromSearch, 'CommandSearch offers Customize entry');
  fromSearch.click();
  await H.wait(120);
  const dlg2 = document.querySelector('.menu-customize');
  must(dlg2, 'customize dialog reopens from search');
  dlg2.querySelector('[data-customize-reset-all]').click();
  await H.wait(100);
  dlg2.querySelector('[data-customize-close]').click();
  await H.wait(120);
  must(localStorage.getItem('3db.menuPrefs') === null, 'reset-all clears localStorage key');
  must(pinnedButtons().length === 0, 'pinned buttons cleared on reset');
  const restoredTabs = await allTabs();
  must(restoredTabs.join() === '檔案,建模,草圖,曲面,鈑金,檢查,管理,檢視', `default tabs restored: ${restoredTabs}`);
  return { pass: true };
};
