// An arc between two Béziers, joined with 「重合＋相切」 from the screen, runs on into both and does not turn back into a cusp (ADR 0318).
// await __smoothTangency.arc();
const here = import.meta.url.slice(0, import.meta.url.lastIndexOf('/') + 1);
await import(here + 'phase1-demo-parts.js?' + Date.now());
const H = window.__ui, { store } = H;
const check = (ok, message) => { if (!ok) throw new Error(message); };
const geometry = () => store.getState().sketchSolve.geometry;
const settled = async () => { await store.sketcher.settled(); await H.solved(); };
const joins = () => H.sketch().constraints.filter((c) => c.type === 'endpointTangent');
/** The end of a curve and the unit way into it. */
const end = (id, which) => {
  const g = geometry().get(id), first = which === 'start';
  if (g.type === 'arc') { const a = first ? g.a0 : g.a1, s = first ? 1 : -1; return { at: [g.c[0] + g.r * Math.cos(a), g.c[1] + g.r * Math.sin(a)], into: [-Math.sin(a) * s, Math.cos(a) * s] }; }
  const q = first ? g.points : [...g.points].reverse(), l = Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]);
  return { at: q[0], into: [(q[1][0] - q[0][0]) / l, (q[1][1] - q[0][1]) / l] };
};
/** For each join: -1 the curves run on, 1 they turn back. */
const turns = () => joins().map((c) => { const [a, b] = [end(c.a, c.aEnd), end(c.b, c.bEnd)]; check(Math.hypot(a.at[0] - b.at[0], a.at[1] - b.at[1]) < 1e-6, 'they meet'); return a.into[0] * b.into[0] + a.into[1] * b.into[1]; });
window.__smoothTangency = {
  arc: async () => {
    H.ready(); await H.action('檔案', '新零件'); await H.treeClick('前基準面'); await H.action('草圖', '草圖'); await H.frameSketch(0, 0, 16); store.setOptions({ automaticRelations: false });
    const at = { a0: [-12, 3.14], a1: [-8, -3.41], a2: [-4, 0.47], b0: [12, 2.8], b1: [8, -1.64], b2: [4, 0.12], c: [0.04, 5], s: [-4, 0], t: [4, 0] };
    store.execute({ type: 'addSketchItems', featureId: H.sketch().id, entities: [...Object.entries(at).map(([id, [x, y]]) => ({ id, type: 'point', x, y })),
      { id: 'a', type: 'spline', points: ['a0', 'a1', 'a2'], bezier: true }, { id: 'b', type: 'spline', points: ['b0', 'b1', 'b2'], bezier: true }, { id: 'm', type: 'arc', center: 'c', start: 's', end: 't' }],
      constraints: ['a0', 'a1', 'b0', 'b1'].map((p) => ({ id: `f${p}`, type: 'fix', point: p })) });
    await H.waitFor(() => geometry()?.get('m'), 5000, 'the solve'); await settled(); await H.selectTool();
    for (const pair of [['a', 'm'], ['m', 'b']]) {
      store.sketcher.select(pair); await H.wait(120);
      const button = [...document.querySelectorAll('.relation-buttons button')].find((b) => b.textContent === '最近端點重合＋相切'); check(button, 'the relation is offered'); button.click(); await settled();
    }
    check(joins().length === 2 && joins().every((c) => c.smooth === true), `both are marked: ${JSON.stringify(joins())}`);
    check(turns().every((d) => d < -1 + 1e-6), `they run on: ${turns()}`);
    store.sketcher.select([]); await H.wait(80); await window.__shot?.('smooth');
    // the middle of the arc dragged to the other side, where it would turn back: both joins still run on
    const c = geometry().get('c').p, [from, to] = [H.toClient(...c), H.toClient(c[0], -c[1])];
    H.ptr('pointerdown', from.x, from.y); for (let i = 1; i <= 8; i++) { H.ptr('pointermove', from.x + ((to.x - from.x) * i) / 8, from.y + ((to.y - from.y) * i) / 8, { buttons: 1 }); await H.wait(50); } H.ptr('pointerup', to.x, to.y); await settled();
    check(Math.hypot(geometry().get('c').p[0] - c[0], geometry().get('c').p[1] - c[1]) > 0.5, 'the center moved');
    check(turns().every((d) => d < -1 + 1e-6), `they run on after the drag: ${turns()}`); await window.__shot?.('dragged');
    return { pass: true };
  },
};
