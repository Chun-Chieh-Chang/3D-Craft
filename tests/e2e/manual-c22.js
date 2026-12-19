// Manual checklist C22 (docs/manual-verification.html): 「系統選項…」: the language (English and back), 自動存檔 and its seconds, the template of 「新零件」 (鋁件 gives 鋁合金 6061),
// the pick filter a new part starts with (radio since ADR 0145: seeded to 邊線 only), and, in English, a walk through the screens of part editing looking for Chinese text that is still there; replayed the way
// a person does it in the app's page (http://127.0.0.1:5391, 1280×720; `npm run verify:ui` does it). Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/manual-c22.js?' + Date.now());   // in a freshly loaded page
//   await __manualC22.run();   // -> { name, steps: [{ name, pass }], pass }
//   after loading the page again:  await import(...);  await __manualC22.optionOff();
//   after loading the page again:  await import(...);  await __manualC22.startedOff();

const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'manual-support.js?' + Date.now());
const S = window.__man;
const { H, store, step, state, near, shot } = S;
const M = (window.__manualC22 = {});

const CJK = /[㐀-鿿＀-￯　-〿]+/g;
const HAS_CJK = new RegExp(CJK.source); // without the g flag: `test` of a global pattern keeps a position between calls
const dialog = () => document.querySelector('.modal');
const grid = () => dialog().querySelector('.options-grid');
const optionsRow = (label) => {
  const labels = [...grid().querySelectorAll(':scope > label')];
  const l = labels.find((x) => x.textContent === label) ?? labels.find((x) => x.textContent.startsWith(label));
  return l?.nextElementSibling;
};
/** 「檔案」→「新零件」 the way a person presses it (the unsaved part is not kept). */
const newPart = async () => {
  await H.action('檔案', '新零件');
  if (store.getState().unsaved) await store.answerUnsaved('discard');
  await H.settle();
};
const openOptions = async () => {
  await H.action('工具', '系統選項…');
  return dialog();
};
const closeDialog = async () => {
  [...dialog().querySelectorAll('button')].find((b) => b.classList.contains('primary') || /關閉|Close/.test(b.textContent)).click();
  await H.wait(200);
};
/** The names of the document's tabs in order, those under 更多 too (the bar keeps as many as fit beside the rest; 2026-12-03). */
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
/** What is Chinese in the visible parts of the page: the ribbon, the tree, the panel, the dialog, the status bar. */
const chinese = () => {
  const found = new Map();
  for (const sel of ['.tabs', '.tools', '.feature-tree', '.property-manager', '.modal', '.status-bar', '.view-options', '.heads-up', '.tree-part']) {
    for (const el of document.querySelectorAll(sel)) {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const text = n.textContent.trim();
        if (!text || n.parentElement?.closest('code, .mono')) continue;
        const hit = text.match(CJK);
        if (hit) found.set(text.slice(0, 60), sel);
      }
      for (const a of el.querySelectorAll('[title], [aria-label], [placeholder]')) {
        for (const k of ['title', 'aria-label', 'placeholder']) {
          const v = a.getAttribute(k);
          if (v && HAS_CJK.test(v)) found.set(`@${k}: ${v.slice(0, 50)}`, sel);
        }
      }
    }
  }
  return [...found.entries()].map(([text, where]) => `${where}: ${text}`);
};

M.run = async () => {
  await step('1 a block, 工具 → 系統選項…: the language is changed to English: the ribbon, the buttons and the dialog are English', async () => {
    await S.box(20, 20, 20);
    await openOptions();
    const select = optionsRow('介面語言');
    await S.select(select, 'en');
    await H.wait(500);
    const tabs = await allTabs();
    const title = dialog().querySelector('h3').textContent;
    await shot('1-english-options');
    // the name of the language itself stays in its own language
    const text = dialog().textContent.replace('繁體中文', '');
    return { tabs, title, cjk: text.match(CJK), pass: tabs.join() === 'File,Modeling,Sketch,Surfaces,Sheet Metal,Evaluate,Manage,View' && !HAS_CJK.test(title) && !HAS_CJK.test(text) };
  });
  await step('2 English: every command of the ribbon and the dialogs of part editing: what is still Chinese is listed', async () => {
    await closeDialog();
    const left = new Map();
    const note = (where) => chinese().forEach((c) => left.set(c, where));
    for (const [i, name] of (await allTabs()).entries()) {
      H.tab(name);
      await H.wait(120);
      note(`tab ${i}`);
    }
    // the dialogs
    for (const dlg of ['equations', 'properties', 'appearance', 'stepOptions', 'shortcuts', 'template', 'options']) {
      store.openDialog(dlg);
      await H.wait(250);
      note(`dialog ${dlg}`);
      store.openDialog(null);
      await H.wait(150);
    }
    // the features opened one by one from the ribbon: the panel, then cancelled (the 建模 and 鈑金 menus, as 特徵 and 鈑金 were before the regrouping)
    const names = [];
    const slow = [];
    for (const [i, [id, name]] of [['modeling', 'Modeling'], ['sheet', 'Sheet Metal']].entries()) {
      H.tab(name);
      await H.wait(120);
      const count = document.querySelectorAll(`[data-panel="${id}"] button`).length;
      for (let k = 0; k < count; k++) {
        H.tab(name);
        await H.wait(80);
        const b = document.querySelectorAll(`[data-panel="${id}"] button`)[k];
        if (!b || b.disabled) continue;
        b.click();
        await H.wait(450);
        names.push(b.textContent);
        note(`${i}:${b.textContent}`);
        for (let e = 0; e < 3; e++) {
          document.querySelector('.property-manager .pm-cancel')?.click();
          document.querySelector('.modal .primary, .modal-actions button')?.click();
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
          await H.wait(150);
        }
        // A preview the cancelled command began still runs in the worker: the next one waits for it, so no step starts on a busy worker.
        // 壓花 with its defaults on this block once kept the worker 27–43 s after cancel (fixed by ADR 0271); any such wait is reported.
        const t0 = performance.now();
        await H.waitFor(() => !store.getState().rebuilding, 120000, `the preview of ${b.dataset.help} to end`);
        const ms = performance.now() - t0;
        if (ms > 2000) slow.push(`${b.dataset.help} ${Math.round(ms / 1000)} s`);
      }
    }
    // The names the document itself carries (零件1, 草圖1, 伸長1, … were made when the part was begun in Chinese) and the name of the language are data, not text of the program.
    const NAMES = /(零件|伸長|草圖|圓角|導角|薄殼|拔模|實體|基準面|基準軸|參考點|座標系統|鏡射|複製排列|異型孔|掃出|疊層拉伸|肋材|繁體中文)\d*/g;
    const list = [...left.entries()].map(([c, w]) => `${c}  <- ${w}`).filter((c) => HAS_CJK.test(c.replace(NAMES, '')));
    return { buttons: names.length, left: list, slow, pass: names.length > 20 && list.length === 0 };
  });
  await step('3 back to 繁體中文: the ribbon is Chinese again', async () => {
    store.openDialog('options');
    await H.wait(250);
    await S.select(optionsRow('Interface language') ?? optionsRow('Language'), 'zh-TW');
    await H.wait(400);
    const tabs = await allTabs();
    await closeDialog();
    return { tabs, pass: tabs.join() === '檔案,建模,草圖,曲面,鈑金,檢查,管理,檢視' };
  });
  await step('4 自動存檔 unticked and ticked again, the seconds made 10 and back to 5 (the options take effect at once)', async () => {
    await openOptions();
    const box = optionsRow('自動存檔');
    box.click();
    await H.wait(150);
    const off = store.getState().options.autosave;
    box.click();
    await H.wait(150);
    const on = store.getState().options.autosave;
    await S.type(optionsRow('最後一次變更後幾秒存檔'), '10', { enter: false });
    const ten = store.getState().options.autosaveSeconds;
    await S.type(optionsRow('最後一次變更後幾秒存檔'), '5', { enter: false });
    const five = store.getState().options.autosaveSeconds;
    return { off, on, ten, five, pass: off === false && on === true && ten === 10 && five === 5 };
  });
  await step('5 「新零件」 使用的範本 鋁件: 「新零件」 makes aluminium 6061; back to 空白', async () => {
    await S.select(optionsRow('「新零件」使用的範本'), 'aluminium');
    await closeDialog();
    await newPart();
    await H.action('工具', '檔案屬性');
    const mat = dialog().querySelector('.props-material select').selectedOptions[0].textContent;
    await S.modalButton('關閉');
    await openOptions();
    await S.select(optionsRow('「新零件」使用的範本'), 'blank');
    await closeDialog();
    return { mat, pass: /鋁合金 6061/.test(mat) && store.getState().options.defaultTemplate === 'blank' };
  });
  return S.result('C22');
};

// 開始時可以點選的元素 is what the filter is when the program STARTS (it is read once, when the page loads); the checklist (before 2026-10-08) said a 「新零件」 does it. Radio since
// ADR 0145: the seed is a single kind (or 全部), so 邊線 stands for it — the point is unchanged: the option must not move the live filter of the page that is open. Two loads:
// the option is changed (邊線 chosen), and the page loaded again starts with only 邊線 on; then the option is put back to 全部.
M.optionOff = async () => {
  H.ready();
  await openOptions();
  const row = optionsRow('開始時可以點選的元素');
  [...row.querySelectorAll('label')].find((l) => l.textContent.trim() === '邊線').querySelector('input').click();
  await H.wait(150);
  const seeded = { ...store.getState().options.pickFilter };
  await closeDialog();
  await newPart();
  const live = { ...store.getState().pickFilter };
  return {
    name: '「開始時…」seeded to 邊線 only; a 「新零件」 does not change the filter of the page that is open',
    seeded, live,
    pass: seeded.edges === true && seeded.faces === false && seeded.vertices === false && seeded.planes === false && live.faces === true && live.edges === true && live.vertices === true && live.planes === true,
  };
};
M.startedOff = async () => {
  H.ready();
  const started = { ...store.getState().pickFilter };
  await openOptions();
  const row = optionsRow('開始時可以點選的元素');
  [...row.querySelectorAll('label')].find((l) => l.textContent.trim() === '全部').querySelector('input').click();
  await H.wait(150);
  const restored = { ...store.getState().options.pickFilter };
  await closeDialog();
  return {
    name: 'loaded again: the filter starts as the option said (邊線 only); the option is put back to 全部',
    started, restored,
    pass: started.edges === true && started.faces === false && started.vertices === false && started.planes === false && restored.faces === true && restored.edges === true,
  };
};
