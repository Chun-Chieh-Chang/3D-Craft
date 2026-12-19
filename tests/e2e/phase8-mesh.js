// OBJ and GLB export through the UI (ADR 0281), in the app's page (1280×720). Not a Vitest test.
//
//   await import('/@fs/<checkout>/tests/e2e/phase8-mesh.js?' + Date.now());   // after a fresh load of the page
//   await __mesh.run();   // -> { failures, part, assembly, pass }
//
// A plate 60 × 20 × 5: 「輸出 GLB」 (one file, metres) and 「輸出 OBJ」 (one file without colors; with the top face red a ZIP of .obj and .mtl). The same
// plate saved and used twice in an assembly: GLB shares one mesh between two nodes, OBJ writes two objects where the components are.

const here = new URL(import.meta.url).pathname;
const root = here.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase1-demo-parts.js?` + Date.now());
const H = window.__ui;
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const A = window.__ui2;
const { store } = A;
const model = await import(`${root}packages/model/src/index.ts`);
const io = await import(`${root}packages/io/src/index.ts`);
const M = (window.__mesh = {});
const failures = [];
const check = (ok, what) => (ok ? null : failures.push(what));

async function caught(go) {
  let got = null;
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    got = { href: this.href, name: this.download };
  };
  try {
    await go();
    await H.waitFor(() => got, 60000, 'download');
  } finally {
    HTMLAnchorElement.prototype.click = click;
  }
  return { name: got.name, bytes: new Uint8Array(await (await fetch(got.href)).arrayBuffer()) };
}

/** 「輸出 OBJ」／「輸出 GLB」: the dialog, the unit set when given, then 「輸出」. */
const exportAs = (label, unit) =>
  caught(async () => {
    await H.action('檔案', label);
    const dialog = await H.waitFor(() => document.querySelector(`[aria-label="${label}"]`), 5000, label);
    if (unit) {
      const select = dialog.querySelector('select');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, unit);
      select.dispatchEvent(new Event('change', { bubbles: true }));
      await H.wait(100);
    }
    dialog.querySelector('.modal-actions button').click();
  });

const glbJson = (bytes) => JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + new DataView(bytes.buffer).getUint32(12, true))));
/** The box of a GLB's first mesh, as its accessors say it. */
const extentOf = (json) => {
  const a = json.accessors[json.meshes[0].primitives[0].attributes.POSITION];
  return a.max.map((x, i) => +(x - a.min[i]).toFixed(6));
};
const vertices = (text) => text.split('\n').filter((l) => l.startsWith('v ')).map((l) => l.split(' ').slice(1).map(Number));
const span = (points, axis) => +(Math.max(...points.map((p) => p[axis])) - Math.min(...points.map((p) => p[axis]))).toFixed(4);
const text = (bytes) => new TextDecoder().decode(bytes);

M.run = async () => {
  H.ready();
  await H.action('檔案', '新零件');
  await H.treeClick('上基準面');
  await H.action('草圖', '草圖');
  await H.frameSketch(0, 0, 8);
  await H.tool('邊角矩形');
  await H.sk(-30, -10);
  await H.sk(30, 10);
  await H.solved();
  const sketch = H.sketch().name;
  await H.exitSketch();
  await H.treeClick(sketch);
  await H.action('特徵', '伸長填料/基材');
  await H.pmInput('深度', '5');
  await H.pmOk();
  await H.settle();

  const glb = await exportAs('輸出 GLB');
  const plain = await exportAs('輸出 OBJ');
  const inch = await exportAs('輸出 OBJ', 'inch');
  const top = store.history.doc.features.at(-1).id;
  store.execute({ type: 'setAppearance', target: { kind: 'face', ref: { kind: 'face', name: `${top}:cap:end` } }, color: '#ff0000' });
  await H.settle();
  const zip = await exportAs('輸出 OBJ');
  const entries = await io.readZip(zip.bytes);
  const files = Object.fromEntries(entries.map((e) => [e.name, e.data]));
  const names = Object.keys(files);
  const colored = await exportAs('輸出 GLB');
  const part = {
    glb: glb.name,
    metres: extentOf(glbJson(glb.bytes)),
    materials: glbJson(glb.bytes).materials.length,
    coloredMaterials: glbJson(colored.bytes).materials.length,
    plain: plain.name,
    plainMtl: text(plain.bytes).includes('mtllib'),
    mm: [0, 1, 2].map((i) => span(vertices(text(plain.bytes)), i)),
    inchX: span(vertices(text(inch.bytes)), 0),
    zip: zip.name,
    names,
    red: names.some((n) => n.endsWith('.mtl') && text(files[n]).includes('newmtl color_ff0000')),
    notice: store.getState().notice?.text,
  };
  check(/\.glb$/.test(part.glb) && JSON.stringify(part.metres) === '[0.06,0.005,0.02]' && part.materials === 1 && part.coloredMaterials === 2, `glb: ${JSON.stringify(part)}`);
  check(/\.obj$/.test(part.plain) && !part.plainMtl && JSON.stringify(part.mm) === '[60,5,20]' && Math.abs(part.inchX - 60 / 25.4) < 1e-3, `obj: ${JSON.stringify(part)}`);
  check(/\.zip$/.test(part.zip) && names.length === 2 && part.red, `zip: ${JSON.stringify(part)}`);

  // the plate twice in an assembly, the second 100 mm along x
  await A.project({});
  await A.writeAt('板.3dbx', await io.writePartFile(store.history.doc, new Map()));
  let doc = model.createEmptyAssembly();
  for (const [i, x] of [0, 100].entries())
    doc = model.applyAssemblyCommand(doc, {
      type: 'insertComponent',
      ...(i === 0 ? { file: { id: 'file1', path: '板.3dbx' } } : {}),
      component: { id: `c${i + 1}`, file: 'file1', instance: i + 1, fixed: true, placement: { position: [x, 0, 0], rotation: [0, 0, 0, 1] } },
    });
  await A.writeAt('兩片.3dba', await io.writeAssemblyFile(doc));
  A.next.open = '兩片.3dba';
  await A.action('檔案', '開啟舊檔');
  await A.wait(300);
  if (store.getState().unsaved) void store.answerUnsaved('discard'); // not awaited: the opening it resumes waits for the folder button below
  await A.wait(300);
  if (store.getState().folderRequest) await A.modalButton('選擇資料夾…');
  await A.waitFor(() => store.getState().notice?.text === '已開啟 兩片.3dba', 20000, 'the assembly to open');
  await A.loaded();
  const asmGlb = await exportAs('輸出 GLB');
  const asmZip = await exportAs('輸出 OBJ', 'mm'); // the dialog keeps the unit last chosen
  const asmEntries = await io.readZip(asmZip.bytes);
  const asmFiles = Object.fromEntries(asmEntries.map((e) => [e.name, e.data]));
  const obj = text(asmFiles[Object.keys(asmFiles).find((n) => n.endsWith('.obj'))]);
  const json = glbJson(asmGlb.bytes);
  const assembly = {
    meshes: json.meshes.length,
    nodes: json.nodes.map((n) => n.translation),
    objects: (obj.match(/^o /gm) ?? []).length,
    x: span(vertices(obj), 0),
    materials: json.materials.length,
  };
  check(assembly.meshes === 1 && JSON.stringify(assembly.nodes) === '[[0,0,0],[0.1,0,0]]' && assembly.materials === 2, `assembly glb: ${JSON.stringify(assembly)}`);
  check(assembly.objects === 2 && assembly.x === 160, `assembly obj: ${JSON.stringify(assembly)}`);

  return { failures, part, assembly, pass: failures.length === 0 };
};
