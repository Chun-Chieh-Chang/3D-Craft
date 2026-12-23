// serial vs a pool of warm processes for one drawing: front, top, right, shaded isometric, one section. argv: engine out; children: engine child
import { fork, type ChildProcess } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Kernel } from '@3db/kernel';
import { readPartFile } from '@3db/io';
import { Regenerator } from '@3db/regen';
import { PlaneGcsSolver } from '@3db/sketch';
import { loadNativeOc } from './native-oc';
const [engine, role, only] = process.argv.slice(2) as [string, string, string?];
const kernel: any = engine === 'native' ? new (Kernel as any)(loadNativeOc().oc) : await Kernel.load();
const JOBS = 5;
const run = (id: any, c: number[], j: number): unknown => {
  if (j === 0) return kernel.sectionView(id, { origin: c, normal: [0, 0, 1] }, [0, 1, 0]);
  if (j === 1) return kernel.projectView(id, { dir: [-1, -1, -1], up: [0, 1, 0] }, { mesh: true });
  return kernel.projectView(id, [ { dir: [0, 0, -1], up: [0, 1, 0] }, { dir: [0, -1, 0], up: [0, 0, -1] }, { dir: [-1, 0, 0], up: [0, 1, 0] } ][j - 2]);
};
if (role === 'child') {
  let id: any, read = 0, c: number[];
  process.on('message', (m: any) => {
    if (m.bytes) { if (id !== undefined) kernel.release(id); const t = performance.now(); id = kernel.shapeFromBytes(new Uint8Array(m.bytes)); read = performance.now() - t; c = m.c; }
    const t = performance.now(); const out = run(id, c, m.job);
    process.send!({ job: m.job, out, ms: performance.now() - t, read, rss: process.memoryUsage().rss });
  });
  process.send!('ready');
} else {
  const kids: ChildProcess[] = await Promise.all(Array.from({ length: 5 }, () => new Promise<ChildProcess>((ok) => { const k = fork(fileURLToPath(import.meta.url), [engine, 'child'], { serialization: 'advanced' }); k.once('message', () => ok(k)); })));
  const pooled = (id: any, c: number[], n: number) => {
    const t0 = performance.now(); const bytes = kernel.shapeBytes(id); const write = performance.now() - t0;
    return new Promise<any>((ok, bad) => {
      const res: any[] = []; let next = 0, done = 0, read = 0, rss = 0;
      for (const k of kids.slice(0, n)) {
        const give = (first: boolean) => { if (next < JOBS) k.send(first ? { bytes, c, job: next++ } : { job: next++ }); else k.off('message', on); };
        const on = (m: any) => { res[m.job] = m; read = Math.max(read, m.read); rss = Math.max(rss, m.rss); done++; give(false); if (done === JOBS) ok({ ms: performance.now() - t0, out: res.map((r) => r.out), jobs: res.map((r) => r.ms), write, read, rss, size: bytes.length }); };
        k.on('message', on); k.once('exit', () => bad(new Error('child died'))); give(true);
      }
    });
  };
  const hash = (o: unknown) => createHash('sha1').update(JSON.stringify(o, (_, v) => (ArrayBuffer.isView(v) ? Array.from(v as any) : v))).digest('hex').slice(0, 10);
  const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
  const solver = await PlaneGcsSolver.create(); const rows: any[] = [];
  const parts = (only ? only.split(',') : ['locating-plate', 'diamond-pin', 'mounting-bracket', 'upper-sheet-metal-enclosure', 'astm-d695-mold', 'sds-plus-bit']);
  for (const name of parts) {
    let id: any, regen: any;
    if (['locating-plate', 'diamond-pin', 'sds-plus-bit'].includes(name)) { regen = new Regenerator(kernel, solver); id = regen.rebuild((await readPartFile(new Uint8Array(readFileSync(`tests/golden/${name}.3dbx`)))).doc).body.shape; }
    else id = kernel.importStep(new Uint8Array(readFileSync(`tests/fixtures/public-cad/osf-sheet-press/${name}.step`))).shape;
    kernel.mesh(id);
    const b = kernel.bounds(id), c = b.min.map((v: number, i: number) => (v + b.max[i]) / 2), reps = name === 'sds-plus-bit' ? 1 : 7;
    const one = () => { const t = performance.now(); const jobs: number[] = []; const out = Array.from({ length: JOBS }, (_, j) => { const s = performance.now(); const r = run(id, c, j); jobs.push(performance.now() - s); return r; }); return { ms: performance.now() - t, out, jobs }; };
    if (reps > 1) { one(); await pooled(id, c, 5); await pooled(id, c, 4); }
    const S: any[] = [], P4: any[] = [], P5: any[] = [];
    for (let i = 0; i < reps; i++) { S.push(one()); P4.push(await pooled(id, c, 4)); P5.push(await pooled(id, c, 5)); }
    const s0 = S[0], p0 = P4.at(-1);
    rows.push({ name, serial: med(S.map((x) => x.ms)), p4: med(P4.map((x) => x.ms)), p5: med(P5.map((x) => x.ms)), jobs: s0.jobs.map(Math.round), pjobs: p0.jobs.map(Math.round), write: p0.write, read: p0.read, size: p0.size, rss: p0.rss,
      same: s0.out.map((o: unknown, j: number) => hash(o) === hash(p0.out[j])), counts: [s0.out, p0.out].map((os) => os.map((o: any) => `${o.visible.length}/${o.hidden.length}`).join(' ')) });
    console.log(engine, JSON.stringify(rows.at(-1)));
    if (regen) regen.dispose(); else kernel.release(id);
  }
  writeFileSync(role, JSON.stringify(rows)); for (const k of kids) { k.removeAllListeners('exit'); k.kill(); } process.exit(0);
}
