/**
 * `readStepAssembly` by the two engines, file by file (M2, roadmap §4). The desktop version reads an assembly STEP natively and writes each part's
 * shape out as a STEP file of its own; those files go into the part files of the import and are rebuilt by WASM. So the native plan must be the
 * WASM plan: the same products, names, components and motions, the same colors, and part files WASM reads as the same shapes.
 *
 * The files: assemblies made here (nested, turned, colored, the golden jig of 15 components, a part without a name), a file that is one part, a
 * whole torus written without its seam cut (as other programs write it, a face of the torus and one of a box next to it colored), names as raw Big5, Windows-1252 and UTF-8 bytes, and broken files.
 *
 * Needs `cargo build --release --manifest-path native/Cargo.toml -p craft-worker -p craft-host --example step_asm_probe`; run with
 * `npx vitest run --config tests/native-parity/vitest.probe.config.ts tests/native-parity/step-assembly.probe.ts`.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { t, withLocale, type Locale } from '@3db/i18n';
import { Kernel, KernelError, type ShapeId } from '@3db/kernel';
import { readPartFile, stepAssemblyPlan, type StepAssemblyPlan } from '@3db/io';
import { axisAngle } from '@3db/model';
import { Regenerator } from '@3db/regen';
import { PlaneGcsSolver } from '@3db/sketch';

const ROOT = resolve(import.meta.dirname, '../..');
const LEGACY: Record<Locale, string> = { 'zh-TW': 'big5', en: 'windows-1252' };

type NativePlan = Omit<StepAssemblyPlan, 'prototypes'> & { prototypes: (Omit<StepAssemblyPlan['prototypes'][number], 'part'> & { part?: { step: number; faceCount: number; faceColors?: (string | null)[]; color?: string } })[] };
interface NativeAnswer { file: string; ms: number; plan?: NativePlan; refused?: string; stopped?: string }

/** The files, as bytes. */
async function files(k: Kernel): Promise<Record<string, Uint8Array>> {
  const solver = await PlaneGcsSolver.create();
  const built: Record<string, ShapeId> = {};
  for (const [key, file] of [['plate', 'locating-plate'], ['pin', 'diamond-pin'], ['vblock', 'v-block']] as const) {
    const doc = (await readPartFile(new Uint8Array(readFileSync(join(ROOT, `tests/golden/${file}.3dbx`))))).doc;
    built[key] = k.copy(new Regenerator(k, solver).rebuild(doc).body!.shape);
  }
  const oc = k.oc;
  const put = (shape: unknown) => (k as unknown as { put(s: unknown): ShapeId }).put(shape);
  const torus = new oc.BRepPrimAPI_MakeTorus(20, 5).Shape();
  const enc = (s: string) => new TextEncoder().encode(s);
  const out: Record<string, Uint8Array> = {};
  const I: [number, number, number, number] = [0, 0, 0, 1];

  out.nested = enc(k.exportAssemblyStep(
    '夾具',
    [{ shape: built.plate!, name: '定位板' }, { shape: built.pin!, name: '削邊銷' }],
    [
      { sub: 0, name: '定位組<1>', position: [30, 12, -20], rotation: axisAngle([0.6, 0.8, 0], 0.7) },
      { sub: 0, name: '定位組<2>', position: [150, 5, -3], rotation: I },
      { part: 1, name: '削邊銷<1>', position: [0, 40, 0], rotation: I },
    ],
    'MM',
    [{ name: '定位組', instances: [{ part: 0, name: '定位板<1>', position: [0, 0, 0], rotation: I }, { part: 1, name: '削邊銷<1>', position: [-40, 0, 0], rotation: [0, 0.7071067811865476, 0, 0.7071067811865476] }] }],
  ));
  const n = k.topology(built.pin!).faces.length;
  out.colored = enc(k.exportAssemblyStep(
    '夾具',
    [{ shape: built.plate!, name: '定位板' }, { shape: built.pin!, name: '削邊銷', faceColors: Array.from({ length: n }, (_, i) => (i === 2 ? '#ff0000' : i === 5 ? '#00aa33' : null)) }, { shape: put(torus), name: '環', faceColors: ['#3366cc'] }],
    [{ part: 0, name: '定位板<1>', position: [0, 0, 0], rotation: I }, { part: 1, name: '削邊銷<1>', position: [-40, 0, 0], rotation: I }, { part: 2, name: '環<1>', position: [0, 80, 0], rotation: axisAngle([0, 0, 1], 0.3) }],
  ));
  const station = (x: number) => [
    { part: 0, name: '定位板<1>', position: [x, 0, 0] as [number, number, number], rotation: I },
    { part: 1, name: '削邊銷<1>', position: [x - 40, 0, 0] as [number, number, number], rotation: I },
    { part: 1, name: '削邊銷<2>', position: [x + 40, 0, 0] as [number, number, number], rotation: I },
    { part: 2, name: 'V型塊<1>', position: [x, 15, 0] as [number, number, number], rotation: I },
    { part: 2, name: 'V型塊<2>', position: [x, 55, 0] as [number, number, number], rotation: I },
  ];
  out.jig15 = enc(k.exportAssemblyStep('金樣夾具', [{ shape: built.plate!, name: '定位板' }, { shape: built.pin!, name: '削邊銷' }, { shape: built.vblock!, name: 'V型塊' }], [0, 120, 240].flatMap(station)));
  out.part = enc(k.exportStep(built.vblock!, 'V型塊'));
  // a product without a name: its name taken out of the file
  out.noname = enc(k.exportAssemblyStep('A', [{ shape: built.pin!, name: 'QQQ' }], [{ part: 0, name: 'QQQ<1>', position: [0, 0, 0], rotation: I }]).replaceAll("'QQQ'", "''"));

  // a whole torus, with a color, written without its seam cut (the library's writer as such, which other programs use)
  {
    const doc = new oc.TDocStd_Document(new oc.TCollection_ExtendedString('XmlXCAF', false));
    const tool = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
    const colors = oc.XCAFDoc_DocumentTool.ColorTool(doc.Main());
    const box = new oc.BRepPrimAPI_MakeBox(new oc.gp_Pnt(40, 0, 0), 10, 10, 10).Shape();
    const compound = new oc.TopoDS_Compound();
    const builder = new oc.BRep_Builder();
    builder.MakeCompound(compound);
    builder.Add(compound, torus);
    builder.Add(compound, box);
    const label = tool.AddShape(compound, false, true);
    oc.TDataStd_Name.Set(label, new oc.TCollection_ExtendedString('環與塊', true));
    const face = new oc.TopExp_Explorer(torus, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE).Current();
    const sub = tool.AddSubShape(label, face);
    colors.SetColor(sub, new oc.Quantity_Color(0.2, 0.4, 0.8, oc.Quantity_TypeOfColor.Quantity_TOC_sRGB), oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
    // and one face of the box, which comes after the torus: its number changes when the torus is cut
    const last = new oc.TopExp_Explorer(box, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
    last.Next();
    last.Next();
    colors.SetColor(tool.AddSubShape(label, last.Current()), new oc.Quantity_Color(1, 0, 0, oc.Quantity_TypeOfColor.Quantity_TOC_sRGB), oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
    const w = new oc.STEPCAFControl_Writer();
    w.SetNameMode(true);
    w.SetColorMode(true);
    if (!w.Perform(doc, '/whole-torus.step', new oc.Message_ProgressRange())) throw new Error('not written');
    out.wholeTorus = oc.FS.readFile('/whole-torus.step') as Uint8Array;
  }

  // names as raw bytes (step-names-codepage.test.ts): 夾具A 夾具B 許A
  const big5: Record<string, number[]> = { 夾: [0xa7, 0xa8], 具: [0xa8, 0xe3], 許: [0xb3, 0x5c] };
  const raw = (text: string, encode: (s: string) => number[]) => {
    const bytes: number[] = [];
    let at = 0;
    for (const m of text.matchAll(/\\X2\\((?:[0-9A-F]{4})+)\\X0\\/g)) {
      for (const c of text.slice(at, m.index)) bytes.push(c.charCodeAt(0));
      bytes.push(...encode(m[1]!.match(/.{4}/g)!.map((h) => String.fromCharCode(parseInt(h, 16))).join('')));
      at = m.index! + m[0].length;
    }
    for (const c of text.slice(at)) bytes.push(c.charCodeAt(0));
    return Uint8Array.from(bytes);
  };
  const codepage = k.exportAssemblyStep('夾具', [{ shape: built.pin!, name: '夾具A' }, { shape: built.plate!, name: '夾具B' }, { shape: built.vblock!, name: '許A' }], [
    { part: 0, name: '夾具A<1>', position: [0, 0, 0], rotation: I },
    { part: 1, name: '夾具B<1>', position: [10, 0, 0], rotation: I },
    { part: 2, name: '許A<1>', position: [20, 0, 0], rotation: I },
  ]);
  out.rawBig5 = raw(codepage, (s) => [...s].flatMap((c) => big5[c]!));
  out.rawUtf8 = raw(codepage, (s) => [...new TextEncoder().encode(s)]);
  out.utf8Bom = Uint8Array.from([0xef, 0xbb, 0xbf, ...out.rawUtf8]);

  out.truncated = out.nested.subarray(0, Math.floor(out.nested.length / 2));
  out.notStep = enc('ISO-10303-21;\nHEADER;\nnot a step file at all\n');

  return out;
}

const data = (text: string) => text.slice(text.indexOf('\nDATA;'));

it('the native plan is the WASM plan, and its part files are the same shapes to WASM', async () => {
  const release = join(ROOT, 'native/target/release');
  const exe = join(release, 'examples/step_asm_probe.exe');
  if (!existsSync(exe)) throw new Error('step_asm_probe.exe not found: build it first (see the top of this file)');
  const k = await Kernel.load();
  const all = await files(k);
  const dir = mkdtempSync(join(tmpdir(), '3dc-stepasm-parity-'));
  const report: string[] = [];
  try {
    for (const locale of ['zh-TW', 'en'] as const) {
      const here = join(dir, locale);
      mkdirSync(here);
      for (const [name, bytes] of Object.entries(all)) writeFileSync(join(here, `${name}.step`), bytes);
      const unnamed = withLocale(locale, () => t('stepasm.unnamed', { n: '{n}' }));
      const run = spawnSync(exe, [join(release, 'craft-worker.exe'), here, LEGACY[locale], unnamed], { encoding: 'utf8', maxBuffer: 1 << 28 });
      const native = new Map(run.stdout.split('\n').filter(Boolean).map((l) => JSON.parse(l) as NativeAnswer).map((a) => [a.file, a]));
      expect(native.size, run.stderr).toBe(Object.keys(all).length);
      for (const [name, bytes] of Object.entries(all)) {
        const n = native.get(name)!;
        let w: StepAssemblyPlan | string;
        const t0 = performance.now();
        try {
          w = withLocale(locale, () => stepAssemblyPlan(k, bytes));
        } catch (e) {
          if (!(e instanceof KernelError)) throw e;
          w = e.message;
        }
        const wasmMs = performance.now() - t0;
        if (typeof w === 'string') {
          report.push(`${locale} ${name}: WASM refuses (${w}); native ${n.plan ? 'READS' : n.refused !== undefined ? `refuses (${n.refused})` : `stops ${n.stopped}`}`);
          expect(n.plan, `${locale} ${name}: refused by WASM, read natively`).toBeUndefined();
          continue;
        }
        expect(n.plan, `${locale} ${name}: ${JSON.stringify(n)}`).toBeDefined();
        const plan = n.plan!;
        // everything but the part files, exactly (numbers to 1e-12)
        const shape = (p: StepAssemblyPlan | NativePlan) => JSON.parse(JSON.stringify({ ...p, prototypes: p.prototypes.map((q) => ({ ...q, part: q.part && { ...q.part, step: 0 } })) }), (_, v) => (typeof v === 'number' ? Math.round(v * 1e12) / 1e12 + 0 : v));
        expect(shape(plan), `${locale} ${name}`).toEqual(shape(w));
        let worst = 0;
        let sameData = 0;
        let parts = 0;
        for (const [i, proto] of w.prototypes.entries()) {
          if (!proto.part) continue;
          parts += 1;
          const ours = new TextDecoder().decode(proto.part.step);
          const theirs = readFileSync(join(here, `${name}.part${plan.prototypes[i]!.part!.step}.step`), 'latin1');
          expect(/[^\x00-\x7f]/.test(theirs), `${name}: native part file is ASCII`).toBe(false);
          if (data(ours) === data(theirs)) sameData += 1;
          const a = k.importStep(ours);
          const b = k.importStep(theirs);
          const [ma, mb] = [k.massProps(a.shape), k.massProps(b.shape)];
          expect(k.topology(b.shape).faces.length, `${name} part ${i}`).toBe(k.topology(a.shape).faces.length);
          worst = Math.max(worst, Math.abs(ma.volume - mb.volume) / ma.volume, Math.abs(ma.area - mb.area) / ma.area);
          k.release(a.shape);
          k.release(b.shape);
        }
        expect(worst, `${locale} ${name}`).toBeLessThanOrEqual(1e-9);
        report.push(`${locale} ${name}: same plan; ${parts} parts, DATA section identical in ${sameData}, worst volume/area difference ${worst}; native ${n.ms.toFixed(1)} ms, WASM ${wasmMs.toFixed(1)} ms`);
      }
    }
    const out = join(ROOT, 'out');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'step-assembly-parity.txt'), `${report.join('\n')}\n`);
    console.log(report.join('\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 600_000);
