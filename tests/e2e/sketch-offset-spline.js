// The offset of a spline (ADR 0315): made with the tool, then following its dimension and its spline.
// await __offsetSpline.open();
// await __offsetSpline.closed();
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'phase1-demo-parts.js?' + Date.now());
const H = window.__ui, { store } = H;
const check = (ok, message) => { if (!ok) throw new Error(message); };
const geometry = () => store.getState().sketchSolve.geometry;
const curves = () => H.sketch().entities.filter((e) => e.type === 'offsetCurve');
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const at = (ps, t) => { let q = ps; while (q.length > 1) q = q.slice(1).map((p, i) => [q[i][0] * (1 - t) + p[0] * t, q[i][1] * (1 - t) + p[1] * t]); return q[0]; };
const begin = async (w) => { H.ready(); await H.action('檔案', '新零件'); await H.treeClick('前基準面'); await H.action('草圖', '草圖'); await H.frameSketch(10, 6, w); store.setOptions({ automaticRelations: false }); };
const p = (id) => geometry().get(id).p;
const notice = () => store.getState().notice?.text ?? '';
/** The distance from the start of the spline to the start of its offset, and whether the curve starts there. */
const gap = (e) => { const g = geometry().get(e.id), s = geometry().get(e.source); check(g && g.offsetOf === e.source && dist(g.points[0], p(e.start)) < 1e-9, 'the curve starts on its point'); return dist(p(e.start), s.points[0]); };
const set = async (id, value) => { store.execute({ type: 'setDimension', featureId: H.sketch().id, constraintId: id, value }); await H.solved(); };
const near = (a, b, what) => check(Math.abs(a - b) < 1e-6, `${what}: ${a}, not ${b}`);
window.__offsetSpline = {
  open: async () => {
    await begin(16);
    await H.tool('三次 Bézier 曲線'); for (const [x, y] of [[0, 2], [5, 11], [13, 10], [20, 1]]) await H.sk(x, y);
    await H.solved(); await H.selectTool();
    const sp = H.sketch().entities.find((e) => e.type === 'spline'), poles = () => sp.points.map(p), before = H.sketch().entities.length;
    await H.sk(...at(poles(), 0.4)); 
    store.sketcher.setOption('offsetDistance', 2);
    await H.tool('偏移圖元');
    { const c = H.toClient(10, 13); H.ptr('pointermove', c.x, c.y); await H.wait(150); }
    await window.__shot?.('preview');
    await H.sk(10, 13); await H.solved();
    const [oc] = curves(); check(oc && oc.source === sp.id && oc.end, `made: ${notice()}`);
    near(gap(oc), 2, 'the distance'); check(geometry().get(oc.id).points.some((q) => q[1] > 9), 'on the side that was clicked');
    const d = H.sketch().constraints.find((c) => c.type === 'distance' && c.a === oc.id); check(d && d.b === undefined, 'one dimension on the curve');
    await window.__shot?.('open');
    await set(d.id, '3.5'); near(gap(oc), 3.5, 'the dimension changed');
    // the spline dragged by one of its poles: the offset goes along
    const old = geometry().get(oc.id).points.map((q) => [...q]), [x, y] = p(sp.points[2]);
    const [from, to] = [H.toClient(x, y), H.toClient(x + 2, y - 3)];
    H.ptr('pointerdown', from.x, from.y); for (let i = 1; i <= 5; i++) { H.ptr('pointermove', from.x + (to.x - from.x) * i / 5, from.y + (to.y - from.y) * i / 5, { buttons: 1 }); await H.wait(60); } H.ptr('pointerup', to.x, to.y); await store.sketcher.settled(); await H.solved();
    check(dist(p(sp.points[2]), [x, y]) > 2, 'the pole moved'); near(gap(oc), 3.5, 'after the drag');
    const now = geometry().get(oc.id).points; check(now.length !== old.length || now.some((q, i) => dist(q, old[i]) > 0.5), 'the offset moved with it');
    await window.__shot?.('dragged');
    // more than fits: said, and gone from the drawing; back with a distance that does
    await set(d.id, '0.5'); near(gap(oc), 0.5, 'a small distance');
    store.undo(); await H.solved(); near(gap(oc), 3.5, 'one undo');
    store.execute({ type: 'removeSketchItems', featureId: H.sketch().id, ids: [sp.id] }); await H.solved();
    check(curves().length === 0, 'it goes with its spline');
    store.undo(); await H.solved(); check(curves().length === 1 && H.sketch().entities.length === before + 3, 'undo brings both back');
    return { pass: true };
  },
  closed: async () => {
    await begin(24);
    const f = H.sketch(), ps = [[0, 0], [14, -2], [22, 8], [10, 15], [-3, 10]];
    store.execute({ type: 'addSketchItems', featureId: f.id, entities: [...ps.map((q, i) => ({ id: `p${i + 1}`, type: 'point', x: q[0], y: q[1] })), { id: 'sp1', type: 'spline', points: ps.map((_, i) => `p${i + 1}`), closed: true }], constraints: [] });
    await H.waitFor(() => geometry()?.get('sp1'), 5000, 'the solve'); await H.solved();
    const mid = (a, b, c, d) => [(9 * b[0] + 9 * c[0] - a[0] - d[0]) / 16, (9 * b[1] + 9 * c[1] - a[1] - d[1]) / 16];
    await H.sk(...mid(ps[0], ps[1], ps[2], ps[3])); store.sketcher.setOption('offsetDistance', 1.5);
    await H.tool('偏移圖元'); await H.sk(9, 6); await H.solved();
    const [oc] = curves(); check(oc && oc.end === undefined, `made inside: ${notice()}`); near(gap(oc), 1.5, 'the distance');
    const d = H.sketch().constraints.find((c) => c.a === oc.id);
    await window.__shot?.('closed');
    // the distance is too much for the bends: the sketch says why and draws no wrong curve
    store.execute({ type: 'setDimension', featureId: f.id, constraintId: d.id, value: '9' });
    await H.waitFor(() => store.getState().sketchSolve?.status === 'failed', 5000, 'the failure');
    check(!geometry().has(oc.id) && /偏移/.test(store.getState().sketchSolve.message ?? ''), store.getState().sketchSolve.message);
    await window.__shot?.('too-far');
    store.undo(); await H.solved(); near(gap(oc), 1.5, 'back');
    // the ring between the two is a solid
    check(H.sketch().entities.find((e) => e.id === oc.id) && !('points' in H.sketch().entities.find((e) => e.id === oc.id)), 'kept as a definition');
    const name = H.sketch().name; await H.selectTool(); await H.exitSketch(); await H.treeClick(name);
    await H.action('特徵', '伸長填料/基材'); await H.pmInput('深度', '5'); await H.pmOk();
    const r = store.getState().result; check(r.bodies.length === 1 && Object.values(r.status ?? {}).every((x) => x.state !== 'failed'), 'one solid');
    const box = r.bodies.length; check(box === 1, 'one body');
    await window.__shot?.('ring');
    return { pass: true };
  },
};
