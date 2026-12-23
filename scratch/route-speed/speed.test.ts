import { readFileSync, writeFileSync } from 'node:fs';
import { it } from 'vitest';
import { readPartFile } from '@3db/io';
import { PlaneGcsSolver } from '@3db/sketch';
import { Kernel } from '@3db/kernel';
import { Regenerator } from '@3db/regen';
const engine = process.env.ENGINE!, run = process.env.RUN!;
const median = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
const views = [ { dir: [0, 0, -1], up: [0, 1, 0] }, { dir: [0, -1, 0], up: [0, 0, -1] }, { dir: [-1, 0, 0], up: [0, 1, 0] }, { dir: [-1, -1, -1], up: [0, 1, 0] } ] as any[];
it('speed', async () => {
  const kernel = await Kernel.load(); const solver = await PlaneGcsSolver.create();
  const rows: any[] = [];
  const time = (part: string, op: string, reps: number, f: () => unknown) => {
    const t: number[] = []; let check: unknown;
    try { for (let i = 0; i <= reps; i++) { const t0 = performance.now(); check = f(); if (i > 0 || reps === 0) t.push(performance.now() - t0); } }
    catch (e) { check = 'ERROR ' + String(e).slice(0, 160); }
    rows.push({ part, op, ms: t.length ? median(t) : null, n: t.length, check });
  };
  const shapeOps = (part: string, id: any, reps: number) => {
    time(part, 'mesh', reps, () => (kernel.mesh(id) as any).positions?.length);
    const b = kernel.bounds(id) as any; const lo = b.min, hi = b.max; const c = lo.map((v: number, i: number) => (v + hi[i]) / 2);
    if (part !== 'sds-plus-bit') time(part, '4 views', reps, () => views.map((v) => { const p = kernel.projectView(id, v) as any; return [p.visible?.length, p.hidden?.length]; }).join('|'));
    time(part, 'section', reps, () => (kernel.sectionView(id, { origin: c, normal: [0, 0, 1] }, [0, 1, 0]) as any).visible?.length);
    time(part, 'mass', reps, () => kernel.massProps(id).volume);
  };
  for (const name of ['locating-plate', 'diamond-pin', 'v-block', 'sds-plus-bit']) {
    const { doc } = await readPartFile(new Uint8Array(readFileSync(`tests/golden/${name}.3dbx`)));
    let last: Regenerator | null = null, body: any;
    time(name, 'rebuild', name === 'sds-plus-bit' ? 3 : 8, () => { last?.dispose(); last = new Regenerator(kernel, solver); body = last.rebuild(doc).body; return body.names.faces.length + ' faces ' + kernel.massProps(body.shape).volume; });
    if (body) shapeOps(name, body.shape, 5);
  }
  for (const name of ['mounting-bracket', 'astm-d695-mold', 'upper-sheet-metal-enclosure']) {
    const bytes = new Uint8Array(readFileSync(`tests/fixtures/public-cad/osf-sheet-press/${name}.step`)); let id: any;
    time(name, 'import STEP', 3, () => { if (id !== undefined) kernel.release(id); id = kernel.importStep(bytes).shape; return kernel.topology(id).faces.length; });
    if (id !== undefined) shapeOps(name, id, 5);
  }
  writeFileSync(`scratch/route-speed/${engine}-${run}.json`, JSON.stringify({ wasm: 'wasmMemory' in (kernel as any).oc, rows }));
}, 280_000);
