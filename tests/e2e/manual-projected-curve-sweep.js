// await __curveSweep.run();
// ADR 0269: a projected curve as a sweep's path, through the PropertyManager. Two sketches meet in a straight line in space (front: y = 5 + 0.2·x;
// top, whose sketch y is −z: z = 0.4·x); a circle of radius 1 on the front plane where the line leaves it, (0, 5). The slanted cylinder holds π·1²·Δz = 8π.
// 「掃出填料/基材」 with the circle selected takes the latest path, the curve. The path is then changed to a sketch in the panel's list and back to the
// curve: once the curve is not the path, it can be chosen again only if the list offers it.
const root = new URL(import.meta.url).pathname.replace(/tests\/e2e\/[^/]*$/, '');
await import(`${root}tests/e2e/phase2-assembly.js?` + Date.now());
const H = window.__ui2,
  { store } = H;
const state = () => store.getState();
const point = (id, x, y) => ({ id, type: 'point', x, y });
const lineSketch = (id, plane, a, b) => ({ id, name: id, type: 'sketch', suppressed: false, plane: { kind: 'datum', name: plane }, entities: [point(id + 'p', ...a), point(id + 'q', ...b), { id: id + 'l', type: 'line', p1: id + 'p', p2: id + 'q' }], constraints: [] });
const statusOf = (id) => state().result?.features.find((f) => f.id === id);
window.__curveSweep = {
  run: async () => {
    H.ready();
    await H.action('檔案', '新零件');
    const features = [
      lineSketch('csA', 'plane:front', [0, 5], [20, 9]),
      lineSketch('csB', 'plane:top', [0, 0], [20, -8]),
      { id: 'csCurve', name: 'csCurve', type: 'projectedCurve', suppressed: false, mode: 'sketchOnSketch', sketch: 'csA', secondSketch: 'csB' },
      { id: 'csProf', name: 'csProf', type: 'sketch', suppressed: false, plane: { kind: 'datum', name: 'plane:front' }, entities: [point('csPc', 0, 5), { id: 'csPr', type: 'circle', center: 'csPc', radius: 1 }], constraints: [] },
    ];
    for (const feature of features) store.execute({ type: 'insertFeature', index: state().doc.features.length, feature });
    await H.waitFor(() => statusOf('csCurve')?.status === 'ok' && state().result?.frames.has('csProf'), 20000, 'the curve and the profile');
    store.select('csProf');
    await H.action('特徵', '掃出填料/基材');
    await H.waitFor(() => document.querySelector('.property-manager select'), 5000, 'sweep panel');
    const sweep = () => state().doc.features.find((f) => f.type === 'sweep');
    const select = () => document.querySelector('.property-manager select');
    const choose = (value) => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select(), value);
      select().dispatchEvent(new Event('change', { bubbles: true }));
    };
    H.check(sweep().path === 'csCurve', `the latest path is the curve (got ${sweep().path})`);
    // away to a sketch: a line on the front plane, along the profile's plane, is not a path the sweep takes
    choose('csA');
    await H.waitFor(() => sweep().path === 'csA' && statusOf(sweep().id)?.status === 'error', 20000, 'the sketch as path, refused');
    H.check([...select().options].some((o) => o.value === 'csCurve'), 'the list offers the projected curve');
    choose('csCurve');
    await H.waitFor(() => sweep().path === 'csCurve' && statusOf(sweep().id)?.status === 'ok', 20000, 'the curve as path, made');
    document.querySelector('.pm-ok').click();
    await H.waitFor(() => !state().editing, 5000, 'accept');
    const volume = state().result.mass.volume;
    H.check(Math.abs(volume - 8 * Math.PI) <= 1e-6 * 8 * Math.PI, `volume ${volume} is 8π`);
    const id = sweep().id;
    store.undo();
    await H.waitFor(() => !sweep(), 5000, 'one undo takes the sweep away');
    store.redo();
    await H.waitFor(() => statusOf(id)?.status === 'ok', 20000, 'redo makes it again');
    return { pass: true, volume };
  },
};
