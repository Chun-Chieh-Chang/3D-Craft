// await __clippedButtons.run();
// Found by working in the installed desktop program (M5 item 3): the words under the pictures of the command bar had their lower edge cut off, and in the
// drawing panel the buttons at the right of 「輸出」 ran out of the panel. Measured here in the page, for every tab of a part and of a drawing.
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2, { store } = H;
const check = (ok, why) => { if (!ok) throw new Error(why); };

/** The labels that do not show their whole height (or, in Chinese, the whole of a name of up to 8 characters; a longer one ends in …). */
const cut = (width) => [...document.querySelectorAll('.ribbon-tile .tool-label')].filter((e) => e.getClientRects().length).flatMap((e) => {
  const words = document.createRange();
  words.selectNodeContents(e);
  const w = words.getBoundingClientRect(), box = e.getBoundingClientRect(), tile = e.closest('.ribbon-tile').getBoundingClientRect();
  const bad = e.scrollHeight > e.clientHeight || box.bottom > tile.bottom || w.height > box.height + 1 || (width && e.textContent.length <= 8 && e.scrollWidth > e.clientWidth);
  return bad ? [`${e.textContent} (${e.clientWidth}×${e.clientHeight} for ${e.scrollWidth}×${e.scrollHeight})`] : [];
});
const everyTab = async (what, width = true) => {
  let seen = 0;
  for (const name of H.tabNames().filter((n) => n !== '檔案' && n !== 'File')) {
    H.tab(name);
    await H.wait(150);
    seen += document.querySelectorAll('.ribbon-tile .tool-label').length;
    const bad = cut(width);
    check(bad.length === 0, `${what}, ${name}: words cut off: ${bad.join(', ')}`);
    const bar = document.querySelector('.ribbon-bar');
    // the English modeling tab is wider than a 1280 window, and has a scroll bar in the strip: that one is not looked at here
    check(!bar || bar.scrollWidth > bar.clientWidth || bar.scrollHeight <= bar.clientHeight, `${what}, ${name}: the bar is higher than its strip`);
  }
  check(seen > 10, `${what}: labels were looked at (${seen})`);
  return seen;
};

window.__clippedButtons = { run: async () => {
  H.ready();
  const out = {};
  await H.project({ '定位板.3dbx': `${H.GOLDEN}locating-plate.3dbx` });
  await H.open('定位板.3dbx');
  out.part = await everyTab('a part');
  await store.setLanguage('en');
  try {
    await H.wait(200);
    out.english = await everyTab('a part in English', false);
  } finally {
    await store.setLanguage('zh-TW');
  }
  await H.wait(200);
  await H.newDrawing();
  await H.waitFor(() => H.page()?.views.length === 3, 30000, 'the three views');
  out.drawing = await everyTab('a drawing');
  await window.__shot?.('ribbon-labels');

  const button = document.querySelector('[data-drawing-panel] [data-action="exportPdf"]');
  if (!button.getClientRects().length) button.closest('.sw-group').querySelector('.sw-group-head').click();
  // with a font chosen the row has one more button, ✕: the widest it gets
  store.drawingStore.set({ pdfFont: 'kai' });
  await H.wait(200);
  button.scrollIntoView({ block: 'center' });
  const group = button.closest('.sw-group-body').getBoundingClientRect();
  const parts = [...button.closest('.sw-group-body').querySelectorAll('button, select')].filter((e) => e.getClientRects().length);
  check(parts.length >= 7, `the buttons of the export group: ${parts.length}`);
  const over = parts.filter((e) => e.getBoundingClientRect().right > group.right + 0.5).map((e) => e.textContent.slice(0, 20));
  check(over.length === 0, `buttons run out of the panel: ${over.join(', ')}`);
  await window.__shot?.('export-buttons');
  store.drawingStore.clearFont();
  return { pass: true, ...out };
} };
