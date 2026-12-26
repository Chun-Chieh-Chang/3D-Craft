// Cutting splines with the split tool (ADR 0314): a Bézier drawn on the screen, and a closed curve through its points.
// await __splineSplit.bezier();
// await __splineSplit.closed();
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'phase1-demo-parts.js?' + Date.now());
const H = window.__ui, { store } = H;
const check = (ok, message) => { if (!ok) throw new Error(message); };
const splines = () => H.sketch().entities.filter((e) => e.type === 'spline');
const geometry = () => store.getState().sketchSolve.geometry;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const at = (ps, t) => { let q = ps; while (q.length > 1) q = q.slice(1).map((p, i) => [q[i][0] * (1 - t) + p[0] * t, q[i][1] * (1 - t) + p[1] * t]); return q[0]; };
const begin = async (w = 14) => { H.ready(); await H.action('檔案', '新零件'); await H.treeClick('前基準面'); await H.action('草圖', '草圖'); await H.frameSketch(10, 6, w); store.setOptions({ automaticRelations: false }); };
const settled = async () => { await store.sketcher.settled(); await H.solved(); };
window.__splineSplit = {
  bezier: async () => {
    await begin();
    await H.tool('直線'); await H.sk(9, 0); await H.sk(9, 12); await H.solved(); await H.selectTool();
    await H.tool('三次 Bézier 曲線'); for (const [x, y] of [[0, 2], [5, 11], [13, 10], [20, 1]]) await H.sk(x, y);
    await H.solved(); await H.selectTool();
    const old = splines()[0], poles = geometry().get(old.id).points, count = H.sketch().entities.length, meet = (() => { let [a, b] = [0, 1]; for (let i = 0; i < 60; i++) { const m = (a + b) / 2; if (at(poles, m)[0] < 9) a = m; else b = m; } return a; })();
    await H.tool('分割圖元');
    await H.sk(...at(poles, 0.15)); check(splines().length === 1, 'choosing the curve changes nothing');
    // a little off the crossing: the cut snaps onto it
    const [x, y] = at(poles, meet); { const p = H.toClient(x + 0.05, y); H.ptr('pointermove', p.x, p.y); await H.wait(150); } await window.__shot?.('preview'); await H.sk(x + 0.05, y); await settled();
    const [a, b] = [splines().find((e) => e.id === old.id), splines().find((e) => e.id !== old.id)];
    check(a && b && a.bezier && b.bezier && a.points.at(-1) === b.points[0] && a.points[0] === old.points[0] && b.points.at(-1) === old.points[3], JSON.stringify(splines()));
    check(!H.sketch().entities.some((e) => e.id === old.points[1] || e.id === old.points[2]), 'the poles that shape neither piece are gone');
    const [ga, gb] = [geometry().get(a.id).points, geometry().get(b.id).points]; let off = 0;
    for (let i = 0; i <= 20; i++) off = Math.max(off, dist(at(ga, i / 20), at(poles, meet * i / 20)), dist(at(gb, i / 20), at(poles, meet + (1 - meet) * i / 20)));
    check(off < 1e-6 && Math.abs(gb[0][0] - 9) < 1e-6, `the same curve, cut on the line: ${off}, ${gb[0]}`);
    await window.__shot?.('cut');
    store.undo(); await H.solved(); check(splines().length === 1 && H.sketch().entities.length === count && splines()[0].points.length === 4, 'one undo brings it back');
    store.redo(); await H.solved(); check(splines().length === 2, 'redo');
    return { pass: true, off };
  },
  closed: async () => {
    await begin(20);
    const f = H.sketch(), ps = [[0, 0], [14, -2], [22, 8], [10, 15], [-3, 10]];
    store.execute({ type: 'addSketchItems', featureId: f.id, entities: [...ps.map((p, i) => ({ id: `p${i + 1}`, type: 'point', x: p[0], y: p[1] })), { id: 'sp1', type: 'spline', points: ps.map((_, i) => `p${i + 1}`), closed: true }], constraints: [{ id: 'd1', type: 'distance', a: 'p1', b: 'p2', value: '14.5' }] });
    await H.waitFor(() => geometry()?.get('p1') && geometry().get('sp1'), 5000, 'the solve'); await H.solved();
    const g = () => geometry(), p = (id) => g().get(id).p, drawn = () => splines().length;
    await H.tool('分割圖元');
    await H.sk(...p('p2')); // on a point the point is what is under the cursor
    if (store.getState().notice) store.dismissNotice?.();
    const q = [(p('p3')[0] * 9 + p('p2')[0] * 9 - p('p1')[0] - p('p4')[0]) / 16, (p('p3')[1] * 9 + p('p2')[1] * 9 - p('p1')[1] - p('p4')[1]) / 16]; // the middle of that span
    await H.sk(...q); check(drawn() === 1, 'chosen');
    await H.sk(p('p1')[0] + 0.05, p('p1')[1]); check(drawn() === 1, 'a closed curve takes two cuts');
    await H.sk(...q); await settled();
    check(drawn() === 2, 'two pieces');
    const [a, b] = [splines().find((e) => e.id === 'sp1'), splines().find((e) => e.id !== 'sp1')];
    check(a.points[0] === 'p1' && b.points.at(-1) === 'p1' && a.points.includes('p2') && ['p3', 'p4', 'p5'].every((id) => b.points.includes(id)) && a.points.at(-1) === b.points[0], JSON.stringify([a, b]));
    check(H.sketch().constraints.some((c) => c.id === 'd1') && Math.abs(dist(p('p1'), p('p2')) - 14.5) < 1e-6, 'the dimension on its points holds');
    check(store.getState().notice?.text.includes('形狀不變'), store.getState().notice?.text);
    await window.__shot?.('closed');
    return { pass: true };
  },
};
