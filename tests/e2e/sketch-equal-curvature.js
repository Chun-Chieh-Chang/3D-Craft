// Curves that meet with equal curvature (G2, ADR 0317): a Bézier to an arc, and the two pieces of a split spline.
// await __equalCurvature.arc();
// await __equalCurvature.pieces();
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'phase1-demo-parts.js?' + Date.now());
const H = window.__ui, { store } = H;
const check = (ok, message) => { if (!ok) throw new Error(message); };
const G2 = '最近端點重合＋曲率連續 (G2)';
const geometry = () => store.getState().sketchSolve.geometry;
const p = (id) => geometry().get(id).p;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const relation = () => H.sketch().constraints.find((c) => c.type === 'endpointCurvature');
const settled = async () => { await store.sketcher.settled(); await H.solved(); };
const begin = async (w) => { H.ready(); await H.action('檔案', '新零件'); await H.treeClick('前基準面'); await H.action('草圖', '草圖'); await H.frameSketch(6, 5, w); store.setOptions({ automaticRelations: false }); };
const buttons = () => [...document.querySelectorAll('.relation-buttons button')].map((b) => b.textContent);
const press = async (ids, label) => { store.sketcher.select(ids); await H.wait(120); const b = [...document.querySelectorAll('.relation-buttons button')].find((x) => x.textContent === label); check(b, `${label} is offered: ${buttons()}`); b.click(); await settled(); };
/** The end of a curve: where, the way into it, and its curvature vector (three poles of a piece of B-spline; its first two knot spans in `c`). */
const end = (id, which) => {
  const g = geometry().get(id);
  if (g.type === 'arc') { const a = which === 'start' ? g.a0 : g.a1, s = which === 'start' ? 1 : -1, n = [Math.cos(a), Math.sin(a)]; return { at: [g.c[0] + g.r * n[0], g.c[1] + g.r * n[1]], into: [-n[1] * s, n[0] * s], k: [-n[0] / g.r, -n[1] / g.r] }; }
  const q = which === 'start' ? g.points : [...g.points].reverse(), L = dist(q[0], q[1]), into = [(q[1][0] - q[0][0]) / L, (q[1][1] - q[0][1]) / L];
  const n = g.nurbs, flat = n && n.knots.flatMap((k, i) => Array(n.mults[i]).fill(k)), from = (i) => Math.abs((which === 'start' ? flat[i] : flat.at(-1 - i)) - (which === 'start' ? flat[0] : flat.at(-1)));
  const d = n ? n.degree : q.length - 1, c = ((d - 1) / d) * (n ? from(d + 1) / from(d + 2) : 1), k = (c * (into[0] * (q[2][1] - q[0][1]) - into[1] * (q[2][0] - q[0][0]))) / L ** 2;
  return { at: q[0], into, k: [-into[1] * k, into[0] * k] };
};
const smooth = (what) => {
  const c = relation(), [a, b] = [end(c.a, c.aEnd), end(c.b, c.bEnd)];
  check(!['over', 'failed'].includes(store.getState().sketchSolve.status), `${what}: ${store.getState().sketchSolve.status}`);
  check(dist(a.at, b.at) < 1e-7 && dist(a.into, [-b.into[0], -b.into[1]]) < 1e-6 && dist(a.k, b.k) < 1e-6, `${what}: ${JSON.stringify([a, b])}`);
};
const drag = async (id, dx, dy) => {
  const [x, y] = p(id), [from, to] = [H.toClient(x, y), H.toClient(x + dx, y + dy)];
  H.ptr('pointerdown', from.x, from.y); for (let i = 1; i <= 6; i++) { H.ptr('pointermove', from.x + ((to.x - from.x) * i) / 6, from.y + ((to.y - from.y) * i) / 6, { buttons: 1 }); await H.wait(50); } H.ptr('pointerup', to.x, to.y); await settled();
  check(dist(p(id), [x, y]) > 0.5, `${id} moved`);
};
window.__equalCurvature = {
  arc: async () => {
    await begin(16);
    await H.tool('中心點圓弧'); await H.sk(0, 6); await H.sk(-6, 6); await H.sk(0, 0); await H.solved(); await H.selectTool();
    await H.tool('三次 Bézier 曲線'); for (const [x, y] of [[1, 0.5], [4, 0], [8, 3], [13, 4]]) await H.sk(x, y);
    await H.solved(); await H.selectTool();
    const [arc, curve] = ['arc', 'spline'].map((type) => H.sketch().entities.find((e) => e.type === type)), before = JSON.stringify([...geometry()]);
    await press([arc.id, curve.id], G2); check(relation(), 'the relation is in the sketch'); smooth('joined');
    store.sketcher.select([]); await H.wait(80); await window.__shot?.('joined');
    store.undo(); await settled(); check(!relation() && JSON.stringify([...geometry()]) === before, 'one undo takes it back');
    store.redo(); await settled(); smooth('redone');
    // the radius changed: the curve follows
    store.execute({ type: 'addSketchItems', featureId: H.sketch().id, entities: [], constraints: [{ id: 'rr', type: 'radius', circle: arc.id, value: '6' }] }); await settled();
    for (const r of ['3', '11']) { store.execute({ type: 'setDimension', featureId: H.sketch().id, constraintId: 'rr', value: r }); await settled(); check(Math.abs(geometry().get(arc.id).r - Number(r)) < 1e-6, 'the radius'); smooth(`radius ${r}`); }
    store.undo(); await settled();
    await drag(curve.points[2], 1.5, 2); smooth('dragged'); await window.__shot?.('dragged');
    // the tangency beside it is no repetition
    await press([arc.id, curve.id], '最近端點重合＋相切'); smooth('with the tangency');
    return { pass: true };
  },
  pieces: async () => {
    await begin(16);
    const ps = [[-2, 2], [3, 9], [9, 6], [14, 1]]; // the screen has no tool for a spline through points: it comes from imports and older files
    store.execute({ type: 'addSketchItems', featureId: H.sketch().id, entities: [...ps.map((q, i) => ({ id: `p${i + 1}`, type: 'point', x: q[0], y: q[1] })), { id: 'sp1', type: 'spline', points: ps.map((_, i) => `p${i + 1}`) }], constraints: [] });
    await H.waitFor(() => geometry()?.get('sp1'), 5000, 'the solve'); await H.solved();
    const whole = H.sketch().entities.find((e) => e.type === 'spline'); check(whole && !whole.bezier, 'a spline through points');
    await H.tool('直線'); await H.sk(-9, 2); await H.sk(-2.8, 2); await H.solved(); await H.selectTool();
    const line = H.sketch().entities.find((e) => e.type === 'line');
    store.sketcher.select([line.id, whole.id]); await H.wait(120); check(!buttons().includes(G2), 'not offered for a spline through points');
    store.sketcher.select([]); const g = geometry().get(whole.id), [a, b, c, d] = g.points, mid = [(9 * b[0] + 9 * c[0] - a[0] - d[0]) / 16, (9 * b[1] + 9 * c[1] - a[1] - d[1]) / 16];
    await H.tool('分割圖元'); await H.sk(...mid); await H.sk(...mid); await settled(); await H.selectTool();
    const two = H.sketch().entities.filter((e) => e.type === 'spline'); check(two.length === 2, `two pieces: ${store.getState().notice?.text}`);
    const old = two.map((e) => geometry().get(e.id).points);
    await press(two.map((e) => e.id), G2); smooth('the pieces');
    const moved = Math.max(...two.flatMap((e, i) => geometry().get(e.id).points.map((q, j) => dist(q, old[i][j])))); check(moved < 1e-6, `they were one curve, so nothing moves: ${moved}`);
    const c0 = relation(), pole = two.find((e) => e.id === c0.b).points.at(c0.bEnd === 'start' ? 2 : -3);
    await drag(pole, 1, 2); smooth('dragged'); await window.__shot?.('pieces');
    await press([line.id, whole.id], G2); check(H.sketch().constraints.filter((k) => k.type === 'endpointCurvature').length === 2, 'and to a line');
    check(!['over', 'failed'].includes(store.getState().sketchSolve.status), 'both hold');
    await window.__shot?.('line');
    return { pass: true };
  },
};
