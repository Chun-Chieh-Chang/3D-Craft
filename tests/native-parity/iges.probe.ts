/**
 * `probeIges` by the two engines, file by file (M2). The desktop version tries an IGES file natively before it is put in the document, but the document
 * is still rebuilt by WASM. A file that WASM then refuses is taken out again (ADR 1003); one that WASM loops on costs the whole time limit first, so
 * none of these may pass natively.
 *
 * The files: the golden parts and others written both ways, the 200 broken files of iges-fuzz.test.ts, and broken files of the real parts. WASM reads
 * them in child processes, which are killed when a file loops; the native engine reads each in a sandboxed file job of its own.
 *
 * Needs `cargo build --release --manifest-path native/Cargo.toml -p craft-worker -p craft-host --example iges_probe`; run with
 * `npx vitest run --config tests/native-parity/vitest.probe.config.ts tests/native-parity/iges.probe.ts`.
 */
import { spawn, spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { Kernel, KernelError, type Frame, type Region, type ShapeId } from '@3db/kernel';
import { readPartFile } from '@3db/io';
import { Regenerator } from '@3db/regen';
import { PlaneGcsSolver } from '@3db/sketch';
import { breakers, random } from '../phase8/iges-breakers';

const ROOT = resolve(import.meta.dirname, '../..');
const STALL_S = 15;
const CHILDREN = 4;
const MORE_BROKEN = Number(process.env.IGES_PARITY_MORE ?? 120);
/** Another seed gives other broken files of the real parts. */
const SEED = Number(process.env.IGES_PARITY_SEED ?? 20261223);

interface Found { solids: number; faces: number; facesAfter: number; looseFaces: number; validBefore: boolean; healed: boolean; sewn: boolean; validAfter: boolean; volume: number }
interface Answer { file: string; ms?: number; found?: Found; refused?: string; stopped?: string }

const childDir = process.env.IGES_PARITY_DIR;

it.runIf(!!childDir)('a child: what WASM says of its share of the files', async () => {
  const share = Number(process.env.IGES_PARITY_SHARE);
  const log = join(childDir!, `wasm-${share}.txt`);
  const done = new Set(existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => (JSON.parse(l) as Answer).file) : []);
  const k = await Kernel.load();
  const files = readdirSync(childDir!).filter((f) => f.endsWith('.igs')).sort();
  for (const [i, f] of files.entries()) {
    const file = f.slice(0, -4);
    if (i % CHILDREN !== share || done.has(file)) continue;
    writeFileSync(join(childDir!, `now-${share}.txt`), file);
    let answer: Answer;
    try {
      const r = k.importIges(readFileSync(join(childDir!, f)));
      const { solids, faces, looseFaces, validBefore, healed, sewn, validAfter } = r.diagnostics;
      const volume = k.massProps(r.shape, { adaptive: false }).volume;
      answer = { file, found: { solids, faces, facesAfter: k.topology(r.shape).faces.length, looseFaces, validBefore, healed, sewn, validAfter, volume } };
      k.release(r.shape);
    } catch (e) {
      if (!(e instanceof KernelError)) throw e;
      answer = { file, refused: e.message };
    }
    appendFileSync(log, `${JSON.stringify(answer)}\n`);
  }
  writeFileSync(join(childDir!, `now-${share}.txt`), 'end');
});

/** Runs one child, and again after each file it loops on. */
async function wasmShare(dir: string, share: number): Promise<void> {
  const now = join(dir, `now-${share}.txt`);
  const log = join(dir, `wasm-${share}.txt`);
  for (;;) {
    const child = spawn(process.execPath, [join(ROOT, 'node_modules/vitest/vitest.mjs'), 'run', '--config', 'tests/native-parity/vitest.probe.config.ts', 'tests/native-parity/iges.probe.ts'], {
      cwd: ROOT, env: { ...process.env, IGES_PARITY_DIR: dir, IGES_PARITY_SHARE: String(share) }, stdio: 'ignore',
    });
    const exited = new Promise<void>((r) => child.on('exit', () => r()));
    let running = true;
    void exited.then(() => (running = false));
    let last = '';
    let since = Date.now();
    while (running) {
      await Promise.race([exited, new Promise((r) => setTimeout(r, 250))]);
      const file = existsSync(now) ? readFileSync(now, 'utf8') : '';
      if (file !== last) (last = file), (since = Date.now());
      if (running && file && file !== 'end' && Date.now() - since > STALL_S * 1000) {
        if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F']);
        else child.kill('SIGKILL');
        await exited;
        appendFileSync(log, `${JSON.stringify({ file, stopped: `looped for ${STALL_S} s` })}\n`);
      }
    }
    const file = readFileSync(now, 'utf8');
    if (file === 'end') return;
    const answers = existsSync(log) ? readFileSync(log, 'utf8') : '';
    if (!answers.includes(`"file":"${file}"`)) appendFileSync(log, `${JSON.stringify({ file, stopped: 'the process ended' })}\n`);
  }
}

const front: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
const loop = (pts: [number, number][], tag: string): Region['outer'] => pts.map((a, i) => ({ kind: 'line' as const, a, b: pts[(i + 1) % pts.length]!, source: `${tag}${i}` }));
const plateRegion: Region = { outer: loop([[0, 0], [40, 0], [40, 30], [0, 30]], 'o'), holes: [loop([[15, 10], [15, 20], [25, 20], [25, 10]], 'h')] };

/** Writes the files; the names of the good ones. */
async function writeFiles(dir: string): Promise<string[]> {
  const k = await Kernel.load();
  const regen = new Regenerator(k, await PlaneGcsSolver.create());
  const oc = k.oc;
  const put = (shape: unknown) => (k as unknown as { put(s: unknown): ShapeId }).put(shape);
  const good: [string, string][] = [];
  const add = (name: string, id: ShapeId) => {
    for (const mode of ['faces', 'brep'] as const) good.push([`good-${name}-${mode}`, k.exportIges(id, 'P', 'MM', { mode })]);
  };
  add('plate', k.extrude(front, [plateRegion], [0, 0, 10]).shape);
  for (const name of ['locating-plate', 'v-block', 'diamond-pin']) {
    const part = await readPartFile(new Uint8Array(readFileSync(join(ROOT, `tests/golden/${name}.3dbx`))));
    add(name, k.copy(regen.rebuild(part.doc).body!.shape));
  }
  add('ball', put(new oc.BRepAlgoAPI_Fuse(new oc.BRepPrimAPI_MakeBox(new oc.gp_Pnt(0, 0, 0), 40, 30, 20).Shape(), new oc.BRepPrimAPI_MakeSphere(new oc.gp_Pnt(20, 15, 20), 10).Shape(), new oc.Message_ProgressRange()).Shape()));
  add('torus', put(new oc.BRepPrimAPI_MakeTorus(20, 5).Shape()));
  good.push(['good-inch', k.exportIges(k.extrude(front, [plateRegion], [0, 0, 10]).shape, 'P', 'INCH')]);
  regen.dispose();
  const write = (name: string, text: string) => writeFileSync(join(dir, `${name}.igs`), text);
  for (const [name, text] of good) write(name, text);
  writeFileSync(join(dir, 'damaged-box.igs'), readFileSync(join(ROOT, 'native/crates/craft-host/tests/fixtures/damaged-box.igs')));
  // the files of iges-fuzz.test.ts, made the same way from the same seed
  const plates = [good[0]![1], good[1]![1]];
  let ways = breakers(random(20261029));
  for (let i = 0; i < 200; i++) write(`broken-plate-${String(i).padStart(3, '0')}`, ways[i % ways.length]![1](plates[i % 2]!));
  ways = breakers(random(SEED));
  const others = good.slice(2);
  for (let i = 0; i < MORE_BROKEN; i++) {
    const [name, text] = others[i % others.length]!;
    write(`broken-${String(i).padStart(3, '0')}-${name.slice(5)}`, ways[Math.floor(i / others.length + i) % ways.length]![1](text));
  }
  return good.map(([name]) => name);
}

it.skipIf(!!childDir)('no file passes natively that WASM loops on, and good files read alike', async () => {
  const release = join(ROOT, 'native/target/release');
  const exe = join(release, 'examples/iges_probe.exe');
  if (!existsSync(exe)) throw new Error('iges_probe.exe not found: build it first (see the top of this file)');
  const dir = mkdtempSync(join(tmpdir(), '3dc-iges-parity-'));
  try {
    const good = await writeFiles(dir);
    await Promise.all(Array.from({ length: CHILDREN }, (_, i) => wasmShare(dir, i)));
    const read = (text: string) => text.split('\n').filter(Boolean).map((l) => JSON.parse(l.trim()) as Answer);
    const wasm = new Map(Array.from({ length: CHILDREN }, (_, i) => read(readFileSync(join(dir, `wasm-${i}.txt`), 'utf8'))).flat().map((a) => [a.file, a]));
    const run = spawnSync(exe, [join(release, 'craft-worker.exe'), dir, String(STALL_S)], { encoding: 'utf8', maxBuffer: 1 << 26 });
    const native = new Map(read(run.stdout).map((a) => [a.file, a]));
    const files = readdirSync(dir).filter((f) => f.endsWith('.igs')).map((f) => f.slice(0, -4)).sort();
    expect([wasm.size, native.size], run.stderr).toEqual([files.length, files.length]);

    const kind = (a: Answer) => (a.found ? 'passes' : a.refused !== undefined ? 'refuses' : 'stops');
    const table: Record<string, number> = {};
    const differ: string[] = [];
    let worst = 0;
    const alike = (a: Found, b: Found) => {
      const { volume: va, ...ra } = a;
      const { volume: vb, ...rb } = b;
      const off = Math.abs(va - vb) / Math.max(Math.abs(va), 1e-9);
      worst = Math.max(worst, off);
      return off <= 1e-6 && JSON.stringify(ra) === JSON.stringify(rb);
    };
    const unsafe: string[] = [];
    /** Read natively and refused by WASM: the import is taken back after its first rebuild (ADR 1003), so these may be. */
    const takenBack: string[] = [];
    for (const file of files) {
      const [w, n] = [wasm.get(file)!, native.get(file)!];
      const same = w.found && n.found ? (alike(w.found, n.found) ? ', the same' : ', differently') : '';
      const key = `WASM ${kind(w)}, native ${kind(n)}${same}${n.found ? (n.found.validAfter && n.found.volume > 0 ? ' [native: a valid solid]' : ' [native: not a valid solid]') : ''}`;
      table[key] = (table[key] ?? 0) + 1;
      if (kind(w) !== kind(n) || kind(n) === 'stops' || same === ', differently') differ.push(`${file}\n  WASM   ${JSON.stringify(w)}\n  native ${JSON.stringify(n)}`);
      if (n.found && !w.found) (w.stopped === undefined ? takenBack : unsafe).push(file);
    }
    const out = join(ROOT, 'out/iges-parity');
    rmSync(out, { recursive: true, force: true });
    mkdirSync(out, { recursive: true });
    for (const line of differ) {
      const file = line.split('\n')[0]!;
      writeFileSync(join(out, `${file}.igs`), readFileSync(join(dir, `${file}.igs`)));
    }
    writeFileSync(join(out, 'report.txt'), `${JSON.stringify(table, null, 2)}\nworst volume difference ${worst}\n\n${differ.join('\n')}\n`);
    console.log(table, `worst volume difference ${worst}`);

    console.log('read natively, refused by WASM:', takenBack);

    expect(unsafe, 'passed natively, looped on or crashed by WASM').toEqual([]);
    for (const file of good) {
      const [w, n] = [wasm.get(file)!, native.get(file)!];
      expect(w.found, file).toBeDefined();
      expect(n.found, `${file}: ${JSON.stringify(n)}`).toBeDefined();
      expect(alike(w.found!, n.found!), `${file}: ${JSON.stringify([w.found, n.found])}`).toBe(true);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 900_000);
