// Measuring an STL reference mesh (ADR 0268) in the browser, with the pointer. Run it in a freshly loaded app page (http://127.0.0.1:5391, viewport 1280×720):
//
//   await import('/@fs/<checkout>/tests/e2e/phase8-mesh-measure.js?' + Date.now());
//   await __meshMeasure.part();       // the open part: a mesh plane, a mesh circle, the hole's centre, a body vertex
//   await __meshMeasure.assembly();   // the same part as a turned component and as a mirrored one
//
// The part is a 10 mm box (the body) and a plate 40 × 30 × 10 with a hole of radius 5 at (100, 0), made here as a binary STL of 48 sides (the mesh). Every
// pick is a click in the view: where to click is the place on the mesh put through the view (the hole's rim is found by asking the view what is under
// the pointer there, as a click would); every number is checked against the plate as it was made here and the poses put on it, nothing from the program.

const here = new URL(import.meta.url).pathname;
const root = here.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2;
const { store } = H;
const model = await import(`${root}packages/model/src/index.ts`);
const io = await import(`${root}packages/io/src/index.ts`);
const B = await import(`${root}tests/phase1/builders.ts`);
const T = (window.__meshMeasure = {});

const OX = 100; // the plate's middle and the hole's axis
const R = 5;
const N = 48;
const HOLE_AREA = 0.5 * N * R * R * Math.sin((2 * Math.PI) / N); // the 48-sided hole, not the circle
const TOP_AREA = 40 * 30 - HOLE_AREA;

/** The plate with its hole as triangles (outward, as a file of it is), in a binary STL. */
function plateStl() {
  const tris = [];
  const ring = (z) => Array.from({ length: N }, (_, i) => [OX + R * Math.cos((2 * Math.PI * i) / N + 0.1), R * Math.sin((2 * Math.PI * i) / N + 0.1), z]);
  // the outer outline: where each ray from the axis through a hole point meets the rectangle, and the four corners in their places
  const onRect = ([x, y]) => {
    const [dx, dy] = [x - OX, y];
    const s = Math.min(20 / Math.abs(dx || 1e-12), 15 / Math.abs(dy || 1e-12));
    return [OX + dx * s, dy * s];
  };
  const corners = [[OX + 20, 15], [OX - 20, 15], [OX - 20, -15], [OX + 20, -15]].map(([x, y]) => [x, y, Math.atan2(y, x - OX)]);
  const angle = (i) => (2 * Math.PI * i) / N + 0.1;
  const between = (a, b) => corners.filter(([, , c]) => {
    const u = (c - a + 4 * Math.PI) % (2 * Math.PI);
    return u > 0 && u < (b - a + 4 * Math.PI) % (2 * Math.PI);
  });
  const outline = []; // the outer outline in order, with the corners
  for (const z of [10, 0]) {
    const inner = ring(z);
    const at = (p) => [p[0], p[1], z];
    for (let i = 0; i < N; i++) {
      const [c, d] = [inner[i], inner[(i + 1) % N]];
      const [a, b] = [at(onRect(c)), at(onRect(d))];
      const add = (p, q, r) => tris.push(z === 10 ? [p, q, r] : [p, r, q]);
      add(c, a, b);
      add(c, b, d);
      for (const [x, y] of between(angle(i), angle(i + 1))) add(a, [x, y, z], b);
      if (z === 10) outline.push(a, ...between(angle(i), angle(i + 1)).map(([x, y]) => [x, y, z]));
    }
  }
  // the walls: the outer outline and the hole, from z 0 to 10
  for (let i = 0; i < outline.length; i++) {
    const [p, q] = [outline[i], outline[(i + 1) % outline.length]];
    const [pb, qb] = [[p[0], p[1], 0], [q[0], q[1], 0]];
    tris.push([pb, qb, q], [pb, q, p]);
  }
  const [top, bottom] = [ring(10), ring(0)];
  for (let i = 0; i < N; i++) {
    const [pb, qb, pt, qt] = [bottom[i], bottom[(i + 1) % N], top[i], top[(i + 1) % N]];
    tris.push([pb, qt, qb], [pb, pt, qt]);
  }
  const out = new DataView(new ArrayBuffer(84 + 50 * tris.length));
  out.setUint32(80, tris.length, true);
  tris.forEach((t, k) => t.forEach((p, j) => p.forEach((v, c) => out.setFloat32(84 + 50 * k + 12 + 12 * j + 4 * c, v, true))));
  return new Uint8Array(out.buffer);
}

/** The part file: the box and the mesh. */
async function partFile() {
  const stl = plateStl();
  const sha = await io.sha256Hex(stl);
  let doc = B.build(B.sketch('s', B.front, B.rectangle('r', 0, 0, 10, 10)), B.extrude('e', 's', 'boss', { type: 'blind', depth: '10' }));
  doc = model.applyCommand(doc, { type: 'importBody', blob: { id: 'blob1', sha256: sha, kind: 'stl', fileName: 'plate.stl' }, feature: { id: 'mesh1', type: 'importedMesh', name: '網格1', suppressed: false, blob: 'blob1' }, index: doc.features.length });
  return io.writePartFile(doc, new Map([[sha, stl]]));
}

const field = (name, n) => document.querySelectorAll(`[data-measure] [data-field="${name}"]`)[n ?? 0]?.textContent ?? null;
const numbers = (text) => (text ?? '').trim().split(/\s+/).map(Number);
const near = (a, b, tol) => Math.abs(a - b) <= tol;
const nearAll = (a, b, tol) => a.length === b.length && a.every((v, i) => near(v, b[i], tol));
const settled = async (count) => {
  await H.waitFor(() => {
    const m = store.getState().measure;
    return m && m.picks.length === count && (m.report || m.error);
  }, 10000, `${count} measured`);
  await H.wait(150);
  return store.getState().measure;
};
/** Where a place of the scene is on the screen (client coordinates). */
const screen = (P) => {
  const rect = store.viewer.renderer.domElement.getBoundingClientRect();
  const p = store.viewer.screenOf({ origin: P, xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] }, [0, 0]); // the camera as it is now
  return { x: rect.left + p.x, y: rect.top + p.y };
};
const click = async ({ x, y }) => {
  const c = store.viewer.renderer.domElement;
  const r = c.getBoundingClientRect();
  if (x < r.left + 2 || x > r.right - 2 || y < r.top + 2 || y > r.bottom - 2) throw new Error(`click outside the canvas at (${x.toFixed(0)}, ${y.toFixed(0)})`);
  const ev = (type) => c.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, bubbles: true, pointerId: 1, button: 0, buttons: type === 'pointerdown' ? 1 : 0 }));
  ev('pointermove');
  ev('pointerdown');
  ev('pointerup');
  c.dispatchEvent(new MouseEvent('click', { clientX: x, clientY: y, bubbles: true }));
  await H.wait(80);
};
/** The view is ready to pick on the meshes: their picks are worked out in a worker the first time, so the view is asked until it answers. */
const meshReady = (P) => H.waitFor(() => store.viewer.referenceMeshAt(screen(P).x, screen(P).y), 15000, 'the mesh to be ready to pick');
/** A place on the rim of the hole (world, by `place`) where the view would take the circle. */
function rimPoint(place) {
  for (let k = 0; k < 24; k++) {
    const a = (2 * Math.PI * k) / 24;
    const p = screen(place([OX + R * Math.cos(a), R * Math.sin(a), 10]));
    const hit = store.viewer.referenceMeshAt(p.x, p.y);
    if (hit && hit.circle >= 0) return p;
  }
  const seen = Array.from({ length: 6 }, (_, k) => {
    const a = (2 * Math.PI * k) / 6;
    const p = screen(place([OX + R * Math.cos(a), R * Math.sin(a), 10]));
    return `(${p.x.toFixed(0)}, ${p.y.toFixed(0)}) ${JSON.stringify(store.viewer.referenceMeshAt(p.x, p.y))}`;
  });
  throw new Error(`no place on the rim where the view takes the circle: ${seen.join('; ')}`);
}
/** 「全部顯示」: everything in the view. */
async function fitAll() {
  const b = [...document.querySelectorAll('button')].find((x) => /^全部顯示/.test(x.getAttribute('aria-label') ?? x.title ?? x.textContent ?? ''));
  if (!b) throw new Error('no 全部顯示 button');
  b.click();
  await H.wait(400);
}
async function openMeasure(tab) {
  await fitAll();
  await H.action(tab, '測量');
  await H.waitFor(() => document.querySelector('[data-measure]'), 5000, 'the measure window');
}
const setMode = async (name) => {
  document.querySelector(`[data-measure] [data-field="${name}"]`).click();
  await H.wait(150);
};

T.part = async () => {
  H.ready();
  await H.project({});
  await H.writeAt('mesh.3dbx', await partFile());
  await H.open('mesh.3dbx');
  const r = store.getState().result;
  H.check(r.meshes.length === 1 && !!r.mesh, `the part has its body and its mesh: ${r.meshes.length}`);
  await openMeasure('工具');
  const id = (P) => P;
  // 1. the top of the plate, away from the hole and the outline: a mesh plane, its normal +z, its area the plate's less the 48-sided hole
  const onTop = [OX + 12, 9, 10];
  await meshReady(onTop);
  await click(screen(onTop));
  let m = await settled(1);
  H.check(!m.error, `no error: ${m.error}`);
  const e1 = m.report.elements[0];
  H.check(m.picks[0].mesh?.ref.kind === 'plane' && /網格平面/.test(m.picks[0].label), `a mesh plane: ${JSON.stringify(m.picks[0])}`);
  H.check(e1.type === 'plane' && nearAll(e1.direction.map(Math.abs), [0, 0, 1], 1e-6), `normal ${e1.direction}`);
  H.check(near(e1.area, TOP_AREA, 1e-3), `area ${e1.area} against ${TOP_AREA}`);
  H.check(nearAll(numbers(field('normal')).map(Math.abs), [0, 0, 1], 1e-4) && /角點/.test(field('fit') ?? ''), `the table: ${field('normal')} / ${field('fit')}`);
  H.check(store.viewer.scene.getObjectByName('reference-mesh-mark') !== undefined, 'the plane is marked on the mesh');
  // 2. the rim of the hole: a mesh circle, radius 5 (its points are on the circle), centre on the axis at the top; with the plane, 0 apart and parallel
  await click(rimPoint(id));
  m = await settled(2);
  const e2 = m.report.elements[1];
  H.check(m.picks[1].mesh?.ref.kind === 'circle', `a mesh circle: ${JSON.stringify(m.picks[1])}`);
  H.check(e2.type === 'circle' && near(e2.radius, R, 1e-4) && nearAll(e2.round.centre, [OX, 0, 10], 1e-4), `circle ${e2.radius} at ${e2.round?.centre}`);
  H.check(near(Number(field('diameter', 0)), 2 * R, 1e-3) && nearAll(numbers(field('centre', 0)), [OX, 0, 10], 1e-3), `the table: ${field('diameter', 0)} / ${field('centre', 0)}`);
  H.check(near(m.report.distance.value, 0, 1e-4) && near(m.report.angle, 0, 1e-6), `plane and circle: ${m.report.distance.value}, ${m.report.angle}°`);
  // 3. by places: the hole's centre (snapped on the mesh) and the box's far corner (on the body)
  store.clearMeasure();
  await setMode('pickPoint');
  await click(screen([OX, 0, 10]));
  m = await settled(1);
  H.check(/網格/.test(m.picks[0].label) && nearAll(m.picks[0].point, [OX, 0, 10], 1e-4) && !m.picks[0].anchor, `the hole's centre: ${JSON.stringify(m.picks[0])}`);
  await click(screen([10, 10, 10]));
  m = await settled(2);
  const want = Math.hypot(OX - 10, -10, 0);
  H.check(near(m.report.distance.value, want, 1e-3), `centre to the box's corner: ${m.report.distance.value} against ${want}`);
  document.querySelector('[data-measure] .primary').click();
  await H.wait(200);
  H.check(store.getState().measure === null && store.viewer.scene.getObjectByName('reference-mesh-mark') === undefined, 'done: nothing left marked');
  return { top: e1.area, radius: e2.radius, distance: m.report.distance.value };
};

T.assembly = async () => {
  H.ready();
  await H.project({});
  await H.writeAt('mesh.3dbx', await partFile());
  // one component as the file is, one turned (its top facing +y) and moved, and the mirror of the first in the right plane
  const turned = { position: [0, 60, 0], rotation: model.axisAngle([1, 0, 0], -Math.PI / 2) };
  let doc = model.createEmptyAssembly();
  doc = model.applyAssemblyCommand(doc, { type: 'insertComponent', file: { id: 'f1', path: 'mesh.3dbx' }, component: { id: 'a', file: 'f1', instance: 1, fixed: true, placement: { position: [0, 0, 0], rotation: [0, 0, 0, 1] } } });
  doc = model.applyAssemblyCommand(doc, { type: 'insertComponent', component: { id: 'b', file: 'f1', instance: 2, fixed: true, placement: turned } });
  doc = model.applyAssemblyCommand(doc, { type: 'insertPattern', pattern: { id: 'm', name: '鏡射1', kind: 'mirror', seed: 'a', plane: 'plane:right' } });
  await H.writeAt('mesh.3dba', await io.writeAssemblyFile(doc));
  await H.open('mesh.3dba');
  await H.waitFor(() => store.assembly.leaves().some((l) => l.mirrored) && [...store.viewer.instances.values()].length === 3, 20000, 'three components drawn');
  const leaves = store.assembly.leaves();
  const b = leaves.find((l) => l.top === 'b');
  const mx = leaves.find((l) => l.mirrored);
  H.check(!!b && !!mx, `the turned and the mirrored components: ${leaves.map((l) => l.id)}`);
  const drawn = [...store.viewer.instances.values()].filter((i) => i.references.length === 1).length;
  H.check(drawn === 3, `each component draws the part's mesh: ${drawn}`);
  // where a place of the part is in the assembly: the pose, and for the mirror the part's x → −x first (as the view draws it)
  const onB = (p) => model.transformPoint(b.pose, p);
  const onMx = (p) => model.transformPoint(mx.pose, [-p[0], p[1], p[2]]);
  await openMeasure('組合件');
  // 1. the hole's rim on the turned component and on the mirrored one: each centre where its pose puts the part's (100, 0, 10), axes square to each other
  await meshReady(onB([OX + 12, 9, 10]));
  await click(rimPoint(onB));
  let m = await settled(1);
  H.check(!m.error && m.picks[0].leaf === b.id && m.picks[0].mesh?.ref.kind === 'circle', `the turned rim: ${m.error} ${JSON.stringify(m.picks[0])}`);
  await meshReady(onMx([OX + 12, 9, 10]));
  await click(rimPoint(onMx));
  m = await settled(2);
  H.check(!m.error && m.picks[1].leaf === mx.id, `the mirrored rim: ${m.error} ${JSON.stringify(m.picks[1])}`);
  const [cb, cm] = m.report.elements.map((e) => e.round.centre);
  H.check(nearAll(cb, onB([OX, 0, 10]), 1e-3), `turned centre ${cb} against ${onB([OX, 0, 10])}`);
  H.check(nearAll(cm, onMx([OX, 0, 10]), 1e-3), `mirrored centre ${cm} against ${onMx([OX, 0, 10])}`);
  H.check(m.report.elements.every((e) => near(e.radius, R, 1e-4)), `radii ${m.report.elements.map((e) => e.radius)}`);
  H.check(near(m.report.angle, 90, 1e-6), `the axes are square: ${m.report.angle}`);
  const centres = Math.hypot(...cb.map((v, i) => v - cm[i]));
  H.check(near(m.report.round.centre.value, centres, 1e-3), `centre to centre ${m.report.round.centre.value} against ${centres}`);
  // 2. by places on the mirrored component: its hole's centre is where the mirror has it (a place picked on a mirrored part is not mirrored twice)
  store.clearMeasure();
  await setMode('pickPoint');
  await click(screen(onMx([OX, 0, 10])));
  m = await settled(1);
  H.check(m.picks[0].leaf === mx.id && nearAll(m.report.elements[0].point, onMx([OX, 0, 10]), 1e-3), `the mirrored hole's centre: ${m.report.elements[0].point} against ${onMx([OX, 0, 10])}`);
  // and a corner of the mirrored part's body (the box): the place is the corner, not its mirror image
  await click(screen(onMx([10, 10, 10])));
  m = await settled(2);
  H.check(nearAll(m.report.elements[1].point, onMx([10, 10, 10]), 1e-3), `the mirrored box's corner: ${m.report.elements[1].point} against ${onMx([10, 10, 10])}`);
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  await H.wait(200);
  return { centres, turned: cb, mirrored: cm };
};
