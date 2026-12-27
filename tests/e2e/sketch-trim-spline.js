// Trimming and extending splines (ADR 0319), drawn and clicked on the screen.
// await __splineTrim.trim();
// await __splineTrim.extend();
// await __splineTrim.profile();
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'phase1-demo-parts.js?' + Date.now());
const H = window.__ui, { store } = H;
const check = (ok, message) => { if (!ok) throw new Error(message); };
const of = (type) => H.sketch().entities.filter((e) => e.type === type);
const geometry = () => store.getState().sketchSolve.geometry;
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const at = (ps, t) => { let q = ps; while (q.length > 1) q = q.slice(1).map((p, i) => [q[i][0] * (1 - t) + p[0] * t, q[i][1] * (1 - t) + p[1] * t]); return q[0]; };
const crossX = (ps, x) => { let [a, b] = [0, 1]; for (let i = 0; i < 60; i++) { const m = (a + b) / 2; if (at(ps, m)[0] < x) a = m; else b = m; } return a; };
const begin = async (w = 14) => { H.ready(); await H.action('檔案', '新零件'); await H.treeClick('前基準面'); await H.action('草圖', '草圖'); await H.frameSketch(10, 4, w); store.setOptions({ automaticRelations: false }); };
const settled = async () => { await store.sketcher.settled(); await H.solved(); };
const hover = async (x, y) => { const p = H.toClient(x, y); H.ptr('pointermove', p.x, p.y); await H.wait(150); };
const line = async (...ps) => { await H.tool('直線'); for (const p of ps) await H.sk(...p); await H.solved(); await H.selectTool(); };
const bezier = async (ps) => { await H.tool('三次 Bézier 曲線'); for (const p of ps) await H.sk(...p); await H.solved(); await H.selectTool(); };
window.__splineTrim = {
  trim: async () => {
    await begin();
    await line([14, -3], [14, 12]);
    await bezier([[0, 1], [5, 11], [13, 10], [20, 1]]);
    const id = of('spline')[0].id, poles = geometry().get(id).points, u = crossX(poles, 14), count = H.sketch().entities.length;
    await H.tool('修剪');
    await hover(...at(poles, 0.9)); await window.__shot?.('preview');
    await H.sk(...at(poles, 0.9)); await settled();
    const left = geometry().get(id).points; let off = 0;
    for (let i = 0; i <= 20; i++) off = Math.max(off, dist(at(left, i / 20), at(poles, (u * i) / 20)));
    check(off < 1e-6 && Math.abs(left.at(-1)[0] - 14) < 1e-6, `what is left is the curve it was, up to the line: ${off}`);
    const end = of('spline')[0].points.at(-1), l1 = of('line')[0];
    check(H.sketch().constraints.some((c) => c.type === 'pointOnCurve' && c.point === end && c.curve === l1.id), 'its end is held on the line');
    await window.__shot?.('trimmed');
    store.undo(); await H.solved(); check(H.sketch().entities.length === count && geometry().get(id).points.length === 4, 'one undo brings it back');
    store.redo(); await H.solved(); check(Math.abs(geometry().get(id).points.at(-1)[0] - 14) < 1e-6, 'redo');
    return { pass: true, off };
  },
  extend: async () => {
    await begin();
    await line([22, -9], [22, 14]);
    await bezier([[0, 1], [5, 9], [11, 10], [17, 5]]);
    const id = of('spline')[0].id, poles = geometry().get(id).points, before = JSON.stringify(of('spline'));
    await H.tool('延伸');
    await hover(...at(poles, 0.97)); await window.__shot?.('preview');
    await H.sk(...at(poles, 0.97)); await settled();
    check(JSON.stringify(of('spline')) === before && dist(geometry().get(id).points[2], poles[2]) < 1e-9, 'the spline is not touched');
    const added = of('line').at(-1), g = geometry().get(added.id), way = [poles[3][0] - poles[2][0], poles[3][1] - poles[2][1]], run = [g.b[0] - g.a[0], g.b[1] - g.a[1]];
    check(of('line').length === 2 && Math.abs(way[0] * run[1] - way[1] * run[0]) < 1e-6 * Math.hypot(...way) * Math.hypot(...run) && way[0] * run[0] > 0, 'straight on along the tangent');
    check(dist(g.a, poles[3]) < 1e-9 && Math.abs(g.b[0] - 22) < 1e-6, `from its end to the line: ${JSON.stringify(g)}`);
    check(store.getState().notice?.text.includes('切線'), store.getState().notice?.text);
    await window.__shot?.('extended');
    store.undo(); await H.solved(); check(of('line').length === 1, 'one undo');
    return { pass: true };
  },
  // a base line trimmed on both sides at a spline that ends on it: a closed profile that can be extruded
  profile: async () => {
    await begin(18);
    const f = H.sketch(), ps = [[0, 0], [6, 9], [14, 5], [20, 0]];
    store.execute({ type: 'addSketchItems', featureId: f.id, entities: [...ps.map((p, i) => ({ id: `p${i + 1}`, type: 'point', x: p[0], y: p[1] })), { id: 'sp1', type: 'spline', points: ['p1', 'p2', 'p3', 'p4'] }, { id: 'p5', type: 'point', x: -4, y: 0 }, { id: 'p6', type: 'point', x: 25, y: 0 }, { id: 'l1', type: 'line', p1: 'p5', p2: 'p6' }], constraints: [{ id: 'c1', type: 'pointOnCurve', point: 'p1', curve: 'l1' }, { id: 'c2', type: 'pointOnCurve', point: 'p4', curve: 'l1' }] });
    await H.waitFor(() => geometry()?.get('sp1'), 5000, 'the solve'); await H.solved();
    await H.tool('修剪');
    await H.sk(-3, 0); await settled(); await H.sk(23, 0); await settled();
    const l = of('line')[0];
    check(l.p1 === 'p1' && l.p2 === 'p4' && !H.sketch().constraints.length, `the line runs from end to end of the spline: ${JSON.stringify([l, H.sketch().constraints])}`);
    check(store.getState().sketchSolve.status === 'under' && store.getState().sketchSolve.problems.length === 0, `a closed profile: ${store.getState().sketchSolve.problems}`);
    await window.__shot?.('profile');
    return { pass: true };
  },
};
