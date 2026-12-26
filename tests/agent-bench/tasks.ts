// The agent benchmark's seven tasks: what the agent is asked, how its workspace is laid out, and how what it leaves there is judged.
// A judge never reads what the agent said: it opens the files the agent wrote with the product's own code and compares them with a truth that does not
// come from the agent (a formula, a golden part, the tools' own result on the same part). See tests/agent-bench/README.md.
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, copyFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { readDocumentFile } from '@3db/io';
import { CadSession } from '../../apps/mcp/src/session';
import { callTool } from '../../apps/mcp/src/server';

export interface Check { name: string; pass: boolean; detail?: unknown }
export interface Verdict { pass: boolean; checks: Check[]; measured: Record<string, unknown> }
export interface Task {
  id: string;
  /** One line in plain words, for the report. */
  title: string;
  prompt: string;
  prepare(dir: string): Promise<void>;
  judge(dir: string): Promise<Verdict>;
}

const GOLDEN = resolve('tests/golden');
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;
type Call = (name: string, args?: Record<string, unknown>) => Promise<Json>;

/** A session on `root`, its tools called as the agent calls them; an answer marked as an error throws. When `recordTranscript` is set, writes `transcript.jsonl` in the same event shape `scripts/agent-bench.mjs` saves from Claude Code. */
async function withSession<T>(root: string, fn: (call: Call) => Promise<T>, options: { recordTranscript?: boolean; finishError?: boolean } = {}): Promise<T> {
  const session = await CadSession.create({ root, locale: 'en' });
  const events: object[] = [];
  try {
    const out = await fn(async (name, args = {}) => {
      if (options.recordTranscript) {
        events.push({ type: 'assistant', message: { content: [{ type: 'tool_use', name: `mcp__3d-craft__${name}`, input: args }] } });
      }
      const r = (await callTool(session, name, args)) as { isError?: boolean; content: { type: string; text?: string }[] };
      const text = r.content.find((c) => c.type === 'text')?.text ?? '';
      if (r.isError) throw new Error(`${name}: ${text.slice(0, 400)}`);
      try { return JSON.parse(text); } catch { return text; }
    });
    if (options.recordTranscript) {
      events.push(options.finishError ? { type: 'result', subtype: 'error', is_error: true } : { type: 'result', subtype: 'success', is_error: false });
      writeFileSync(join(root, 'transcript.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n');
    }
    return out;
  } finally {
    session.dispose();
  }
}

/** Judges a copy, so that opening files (which may write next to them) never touches the agent's evidence. */
function scratchCopy(dir: string): string {
  const copy = mkdtempSync(join(tmpdir(), 'agent-bench-judge-'));
  cpSync(dir, copy, { recursive: true });
  return copy;
}

function verdict(checks: Check[], measured: Record<string, unknown>): Verdict {
  return { pass: checks.length > 0 && checks.every((c) => c.pass), checks, measured };
}

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const sorted = (v: number[]) => [...v].sort((a, b) => a - b);
const rel = (a: number, b: number) => Math.abs(a / b - 1);
const golden = (name: string, dir: string) => copyFileSync(join(GOLDEN, name), join(dir, name));

/** The measured state of a part file: solid bodies, volume, area, box, and how its features and sketches rebuilt. */
async function part(root: string, path: string): Promise<Json> {
  return withSession(root, async (call) => {
    await call('part_open', { path });
    return call('part_summary');
  });
}

/** The checks every judged part file goes through: it opens, has one solid, and every feature rebuilds. */
function partChecks(summary: Json): Check[] {
  const solids = summary.bodies.filter((b: Json) => b.kind === 'solid' && !b.reference);
  const broken = summary.features.filter((f: Json) => f.status !== 'ok' && f.status !== 'suppressed');
  return [
    { name: 'one solid body', pass: solids.length === 1, detail: solids.length },
    { name: 'every feature rebuilds', pass: broken.length === 0, detail: broken.map((f: Json) => `${f.name}: ${f.status} ${f.message ?? ''}`) },
  ];
}

interface Round { r: number; area: number; center: number[] }

/** Every cylindrical face (holes, rounded corners, bosses) of the part: radius, area and the face's centre, read from the built topology. */
async function rounds(root: string, path: string): Promise<Round[]> {
  return withSession(root, async (call) => {
    await call('part_open', { path });
    const faces: Json[] = await call('query_elements', { kind: 'face', type: 'cylinder' });
    return faces.map((f) => ({ r: f.radius, area: f.area, center: f.center }));
  });
}

/**
 * Whether two parts have their round features in the same places, wherever each part sits in space: the same radii and areas, and the same distances
 * between the faces' centres (a distance does not change when a part is moved or turned). Volume and area cannot say this: a hole 5 mm off is the same
 * volume. The distances are matched to 0.05 mm.
 */
export function sameRounds(got: Round[], want: Round[]): { pass: boolean; detail: unknown } {
  if (got.length !== want.length) return { pass: false, detail: { got: got.length, want: want.length, what: 'number of round faces' } };
  // per face: its radius and area, and the distance of its centre to every other face's centre (sorted, rounded to 0.01 so that equal faces sort alike)
  const rows = (xs: Round[]) =>
    xs
      .map((a, i) => ({
        a,
        row: xs.map((b, j) => (i === j ? 0 : Math.hypot(a.center[0]! - b.center[0]!, a.center[1]! - b.center[1]!, a.center[2]! - b.center[2]!))).sort((p, q) => p - q),
      }))
      .sort((p, q) => {
        const d = Math.round(p.a.r * 1e3) - Math.round(q.a.r * 1e3) || Math.round(p.a.area) - Math.round(q.a.area);
        if (d) return d;
        for (let k = 0; k < p.row.length; k++) { const e = Math.round(p.row[k]! * 100) - Math.round(q.row[k]! * 100); if (e) return e; }
        return 0;
      });
  const g = rows(got);
  const w = rows(want);
  for (let i = 0; i < g.length; i++) {
    if (Math.abs(g[i]!.a.r - w[i]!.a.r) > 1e-3 || rel(g[i]!.a.area, w[i]!.a.area) > 1e-3) return { pass: false, detail: { got: g[i]!.a, want: w[i]!.a, what: 'a round face (radius or size)' } };
    for (let j = 0; j < g.length; j++) {
      if (Math.abs(g[i]!.row[j]! - w[i]!.row[j]!) > 0.05) return { pass: false, detail: { face: g[i]!.a, got: g[i]!.row, want: w[i]!.row, what: 'distances between the centres of the round faces' } };
    }
  }
  return { pass: true, detail: { faces: g.length } };
}

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// 1 a part from words: the truth is the formula of its volume.

const FLANGE = { outer: 80, bore: 30, thick: 12, hole: 9, circle: 60, holes: 4 };
const flangeVolume = Math.PI * FLANGE.thick * ((FLANGE.outer / 2) ** 2 - (FLANGE.bore / 2) ** 2 - FLANGE.holes * (FLANGE.hole / 2) ** 2);

const flange: Task = {
  id: 'part-flange',
  title: '照文字描述建一個帶 4 孔的法蘭',
  prompt:
    'Using only the 3d-craft MCP tools, create a new part: a round flange 80 mm in outer diameter and 12 mm thick, with a central bore 30 mm in ' +
    'diameter and four through holes 9 mm in diameter, evenly spaced on a 60 mm bolt circle. Save it as flange.3dbx in the workspace.',
  async prepare() {},
  async judge(dir) {
    const root = scratchCopy(dir);
    try {
      if (!existsSync(join(root, 'flange.3dbx'))) return verdict([{ name: 'flange.3dbx was saved', pass: false }], {});
      const s = await part(root, 'flange.3dbx');
      const size = s.box ? sorted(s.box.size) : null;
      const want = sorted([FLANGE.thick, FLANGE.outer, FLANGE.outer]);
      const sketches = s.features.filter((f: Json) => f.sketch);
      return verdict(
        [
          { name: 'flange.3dbx was saved', pass: true },
          ...partChecks(s),
          // the mass is integrated on the B-rep (not a mesh): a part of the right shape is within 1e-6, a missing or wrong hole is 1e-2 off
          { name: 'volume of the formula (within 1e-4)', pass: !!s.mass && rel(s.mass.volume, flangeVolume) <= 1e-4, detail: { got: s.mass?.volume, want: flangeVolume } },
          { name: 'size 12 × 80 × 80 (within 0.02 mm)', pass: !!size && size.every((v: number, i: number) => Math.abs(v - want[i]!) <= 0.02), detail: { got: size, want } },
          { name: 'every sketch fully defined', pass: sketches.length > 0 && sketches.every((f: Json) => f.sketch.status === 'fully'), detail: sketches.map((f: Json) => `${f.name}: ${f.sketch.status}`) },
        ],
        { volume: s.mass?.volume, size },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
};

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// 1b a turned part from words, with four kinds of feature at once. The truth is again a formula (Pappus for the rings, a circular segment for the flat),
// not the tools: three steps, a 1 mm × 45° chamfer at each end, a groove and a flat with square ends.

/** Steps (length, diameter) from the left end; chamfer c at both ends; groove (x, width, depth) on the last step; flat (x from, x to, depth) on the middle step. */
export const SHAFT = { steps: [[30, 16], [25, 30], [40, 20]] as [number, number][], chamfer: 1, groove: { x: 80, w: 3, depth: 1.5 }, flat: { from: 35, to: 50, depth: 3 } };
const shaftVolume = (() => {
  const { steps, chamfer: c, groove: g, flat: f } = SHAFT;
  const body = steps.reduce((v, [len, d]) => v + Math.PI * (d / 2) ** 2 * len, 0);
  const ring = (r: number, area: number) => 2 * Math.PI * r * area; // Pappus: area times the path of its centroid
  const chamfers = ring(steps[0]![1] / 2 - c / 3, (c * c) / 2) + ring(steps[2]![1] / 2 - c / 3, (c * c) / 2);
  const groove = ring(steps[2]![1] / 2 - g.depth / 2, g.w * g.depth);
  const r = steps[1]![1] / 2;
  const segment = r * r * Math.acos((r - f.depth) / r) - (r - f.depth) * Math.sqrt(2 * r * f.depth - f.depth * f.depth);
  return body - chamfers - groove - segment * (f.to - f.from);
})();

const shaft: Task = {
  id: 'part-shaft',
  title: '照文字建階梯軸（三段、兩端導角、環槽、平面）',
  prompt:
    'Using only the 3d-craft MCP tools, create a new part: a turned shaft along one axis, 95 mm long, in three steps from the left end: 30 mm long and 16 mm in ' +
    'diameter, then 25 mm long and 30 mm in diameter, then 40 mm long and 20 mm in diameter. Chamfer both ends of the shaft 1 mm × 45°. On the 20 mm step cut a ring ' +
    'groove 3 mm wide and 1.5 mm deep, its left side 80 mm from the left end. On the 30 mm step cut one flat 3 mm deep (measured from the top of the cylinder), with ' +
    'square ends, from 35 mm to 50 mm from the left end. Save it as shaft.3dbx in the workspace.',
  async prepare() {},
  async judge(dir) {
    const root = scratchCopy(dir);
    try {
      if (!existsSync(join(root, 'shaft.3dbx'))) return verdict([{ name: 'shaft.3dbx was saved', pass: false }], {});
      const s = await part(root, 'shaft.3dbx');
      const size = s.box ? sorted(s.box.size) : null;
      const want = sorted([95, 30, 30]);
      return verdict(
        [
          { name: 'shaft.3dbx was saved', pass: true },
          ...partChecks(s),
          // the chamfers are 0.2 % of the volume, the groove 0.4 %, the flat 1 %: each one missing, or in the wrong place on a step, is outside 1e-4
          { name: 'volume of the formula (within 1e-4)', pass: !!s.mass && rel(s.mass.volume, shaftVolume) <= 1e-4, detail: { got: s.mass?.volume, want: shaftVolume } },
          { name: 'size 30 × 30 × 95 (within 0.02 mm)', pass: !!size && size.every((v: number, i: number) => Math.abs(v - want[i]!) <= 0.02), detail: { got: size, want } },
        ],
        { volume: s.mass?.volume, size },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
};

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// 2 an assembly: the truth is where the plate's holes are, read from its drawing (tests/golden/locating-plate.3dbx, top view).

/** The plate's hole axes (x, z) in its own frame: four Ø9 at (±50, ±30) and two Ø8 at (±40, 0); all run along y. */
const PLATE_HOLES: [number, number][] = [[-50, -30], [-50, 30], [50, -30], [50, 30], [-40, 0], [40, 0]];

/** v rotated by the unit quaternion q = [x, y, z, w]; with inverse, by its conjugate. */
function rotate(q: number[], v: number[], inverse = false): number[] {
  const [qx, qy, qz, qw] = [q[0]! * (inverse ? -1 : 1), q[1]! * (inverse ? -1 : 1), q[2]! * (inverse ? -1 : 1), q[3]!];
  const [vx, vy, vz] = v as [number, number, number];
  const tx = 2 * (qy * vz - qz * vy), ty = 2 * (qz * vx - qx * vz), tz = 2 * (qx * vy - qy * vx);
  return [vx + qw * tx + (qy * tz - qz * ty), vy + qw * ty + (qz * tx - qx * tz), vz + qw * tz + (qx * ty - qy * tx)];
}

const ASSEMBLY_PROMPT = [
  'Use only the 3d-craft MCP tools. The workspace holds two parts: locating-plate.3dbx and diamond-pin.3dbx.',
  '',
  '1. Create a new assembly with assembly_new. Add locating-plate as the fixed component and diamond-pin as the second component.',
  '2. Use assembly_query_elements to find the faces you need on both parts.',
  "3. Mate the pin's cylindrical shank concentric with a hole of locating-plate, and mate the pin shoulder face coincident with the top face of locating-plate.",
  '4. Call assembly_apply_commands with dry_run first (check interference and ask for a preview), then apply the same commands for real.',
  '5. Run assembly_inspect and report the status of each mate, the degrees of freedom and the interference.',
  '6. Save the assembly as jig.3dba with assembly_save, then export jig.step (STEP) and jig.csv (BOM) with assembly_export.',
  '7. Open jig.3dba again with assembly_open and confirm it re-solves to the same result.',
  '',
  "Finish with a short report: each mate's status, the degrees of freedom, the interference volume, and the files you wrote.",
].join('\n');

const assembly: Task = {
  id: 'assembly-jig',
  title: '組裝定位板與菱形銷，存檔並匯出 STEP 與零件表',
  prompt: ASSEMBLY_PROMPT,
  async prepare(dir) {
    golden('locating-plate.3dbx', dir);
    golden('diamond-pin.3dbx', dir);
  },
  async judge(dir) {
    const root = scratchCopy(dir);
    try {
      if (!existsSync(join(root, 'jig.3dba'))) return verdict([{ name: 'jig.3dba was saved', pass: false }], {});
      const saved = await readDocumentFile(readFileSync(join(root, 'jig.3dba')));
      if (saved.kind !== 'assembly') return verdict([{ name: 'jig.3dba is an assembly', pass: false, detail: saved.kind }], {});
      const pathOf = new Map(saved.doc.files.map((f) => [f.id, f.path]));
      const opened = await withSession(root, (call) => call('assembly_open', { path: 'jig.3dba' }));
      const comps: Json[] = opened.components;
      const fileOf = (c: Json) => String(pathOf.get(saved.doc.components.find((x) => x.id === c.id)?.file ?? '') ?? '');
      const plate = comps.find((c) => fileOf(c).endsWith('locating-plate.3dbx'));
      const pin = comps.find((c) => fileOf(c).endsWith('diamond-pin.3dbx'));
      const mates: Json[] = opened.mates;
      // where the pin's axis is in the plate's frame
      let onHole: { hole: [number, number]; off: number } | null = null;
      let axisAlongY = false;
      if (plate && pin) {
        const p = rotate(plate.pose.rotation, pin.pose.position.map((v: number, i: number) => v - plate.pose.position[i]), true);
        for (const h of PLATE_HOLES) {
          const off = Math.hypot(p[0]! - h[0], p[2]! - h[1]);
          if (!onHole || off < onHole.off) onHole = { hole: h, off };
        }
        const axis = rotate(plate.pose.rotation, rotate(pin.pose.rotation, [0, 1, 0]), true);
        axisAlongY = Math.abs(Math.abs(axis[1]!) - 1) <= 1e-6;
      }
      const step = join(root, 'jig.step');
      const csv = join(root, 'jig.csv');
      const csvText = existsSync(csv) ? readFileSync(csv, 'utf8') : '';
      return verdict(
        [
          { name: 'jig.3dba was saved and re-solves', pass: opened.opened === true && opened.valid === true },
          { name: 'the plate and the pin, once each', pass: comps.length === 2 && !!plate && !!pin, detail: comps.map((c) => fileOf(c)) },
          { name: 'the plate is the fixed one', pass: plate?.status === 'fixed' },
          { name: 'at least two mates, all solved', pass: mates.length >= 2 && mates.every((m) => m.status === 'ok'), detail: mates.map((m) => m.status) },
          { name: 'the pin has at most one degree of freedom left', pass: !!pin && pin.dof <= 1, detail: pin?.dof },
          { name: "the pin's axis is on a hole of the plate (within 0.001 mm) and runs along it", pass: !!onHole && onHole.off <= 1e-3 && axisAlongY, detail: { onHole, axisAlongY } },
          { name: 'jig.step is a STEP file', pass: existsSync(step) && readFileSync(step, 'utf8').startsWith('ISO-10303-21') },
          { name: 'jig.csv lists both parts', pass: csvText.includes('locating-plate') && csvText.includes('diamond-pin') },
        ],
        { pinDof: pin?.dof, mates: mates.map((m) => m.status), hole: onHole?.hole },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
};

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// 3 a drawing: the truth is what the tools themselves make of the same part (counted again at each judging, so it follows the tools).

async function toolsDrawing(): Promise<Json> {
  const root = mkdtempSync(join(tmpdir(), 'agent-bench-baseline-'));
  try {
    golden('locating-plate.3dbx', root);
    return await withSession(root, async (call) => {
      await call('part_open', { path: 'locating-plate.3dbx' });
      await call('drawing_create', { picture: false });
      await call('drawing_complete', { picture: false });
      return (await call('drawing_inspect')).report;
    });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const drawing: Task = {
  id: 'drawing-plate',
  title: '為定位板出工程圖，存檔並匯出 PDF 與 DXF',
  prompt:
    'Using only the 3d-craft MCP tools, make an engineering drawing of locating-plate.3dbx in the workspace: lay out the views with the drawing tools, ' +
    'make sure every feature of the part is dimensioned, then save the drawing as plate.3dbd and export it as plate.pdf and as plate.dxf.',
  async prepare(dir) {
    golden('locating-plate.3dbx', dir);
  },
  async judge(dir) {
    const root = scratchCopy(dir);
    try {
      if (!existsSync(join(root, 'plate.3dbd'))) return verdict([{ name: 'plate.3dbd was saved', pass: false }], {});
      const report = await withSession(root, async (call) => {
        await call('drawing_open', { path: 'plate.3dbd' });
        return (await call('drawing_inspect')).report;
      });
      const base = await toolsDrawing();
      const pdf = join(root, 'plate.pdf');
      const dxf = join(root, 'plate.dxf');
      return verdict(
        [
          { name: 'plate.3dbd was saved and opens', pass: true },
          { name: 'at least three views', pass: report.views.length >= 3, detail: report.views.length },
          // the tools' own measure of a full set of sizes (ways, rounds, slants): see the README for what it does not catch
          { name: 'every size of the part is on the sheet (the tools’ coverage)', pass: report.checks?.coverage?.complete === true, detail: report.checks?.coverage },
          { name: 'no text overlaps, nothing outside the frame', pass: report.checks?.overlaps === 0 && report.checks?.outside === 0, detail: { overlaps: report.checks?.overlaps, outside: report.checks?.outside } },
          { name: 'plate.pdf is a PDF', pass: existsSync(pdf) && readFileSync(pdf).subarray(0, 5).toString('latin1') === '%PDF-' },
          { name: 'plate.dxf is a DXF with entities', pass: existsSync(dxf) && /\bENTITIES\b/.test(readFileSync(dxf, 'latin1')) },
        ],
        { views: report.views.length, dimensions: report.dimensions, toolsDimensions: base.dimensions },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
};

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// 4 a part from a drawing: the agent gets only a PDF made from tests/golden/v-block.3dbx, and the truth is that part.

/**
 * A part from its drawing, for one golden part: the PDF is made by the tools, then everything else is taken away. Nothing but the drawing says what the part is
 * (no size is given in words), so a size the drawing leaves out is a size the agent cannot get right.
 */
function rebuildTask(o: { id: string; title: string; goldenFile: string; pdf: string; out: string; prompt: string }): Task {
  return {
    id: o.id,
    title: o.title,
    prompt: o.prompt,
    async prepare(dir) {
      // the drawing is made by the tools from the golden part, then the part and the drawing file are taken away: only the PDF stays
      golden(o.goldenFile, dir);
      await withSession(dir, async (call) => {
        await call('part_open', { path: o.goldenFile });
        await call('drawing_create', { picture: false });
        await call('drawing_complete', { picture: false });
        await call('drawing_export', { path: o.pdf, format: 'pdf' });
      });
      for (const f of readdirSync(dir)) if (f !== o.pdf) rmSync(join(dir, f), { recursive: true, force: true });
    },
    async judge(dir) {
      const root = scratchCopy(dir);
      try {
        if (!existsSync(join(root, o.out))) return verdict([{ name: `${o.out} was saved`, pass: false }], {});
        golden(o.goldenFile, root);
        const truth = await part(root, o.goldenFile);
        const s = await part(root, o.out);
        const size = s.box ? sorted(s.box.size) : null;
        const want = sorted(truth.box.size);
        const places = sameRounds(await rounds(root, o.out), await rounds(root, o.goldenFile));
        return verdict(
          [
            { name: `${o.out} was saved`, pass: true },
            ...partChecks(s),
            // small features are a fraction of a percent of the volume (the two Ø6 holes 0.6 %, the 1 mm chamfer 0.14 %): a part without them is outside 1e-3
            { name: 'volume of the original part (within 1e-3)', pass: !!s.mass && rel(s.mass.volume, truth.mass.volume) <= 1e-3, detail: { got: s.mass?.volume, want: truth.mass.volume } },
            { name: 'area of the original part (within 1e-3)', pass: !!s.mass && rel(s.mass.area, truth.mass.area) <= 1e-3, detail: { got: s.mass?.area, want: truth.mass.area } },
            { name: 'size of the original part (within 0.05 mm)', pass: !!size && size.every((v: number, i: number) => Math.abs(v - want[i]!) <= 0.05), detail: { got: size, want } },
            // volume cannot tell a hole 5 mm off from a hole in place: the round faces must be where they are in the original, as distances between them
            { name: 'holes and rounds in the places of the original (within 0.05 mm)', pass: places.pass, detail: places.detail },
          ],
          { volume: s.mass?.volume, area: s.mass?.area, size },
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  };
}

const rebuild = rebuildTask({
  id: 'rebuild-vblock',
  title: '只給 V 型塊的工程圖 PDF，照圖重建零件（不再告知槽深）',
  goldenFile: 'v-block.3dbx',
  pdf: 'vblock.pdf',
  out: 'vblock.3dbx',
  // the groove's depth is not in the words any more: the drawing gives its opening (corners 15 from the middle) and the 2×45° of its sides (ADR 0298)
  prompt: 'Using only the 3d-craft MCP tools, build the part shown in the drawing vblock.pdf in the workspace as a new part, and save it as vblock.3dbx.',
});

const rebuildPlate = rebuildTask({
  id: 'rebuild-plate',
  title: '只給定位板的工程圖 PDF，照圖重建零件（6 孔、圓角、頂邊導角）',
  goldenFile: 'locating-plate.3dbx',
  pdf: 'lplate.pdf',
  out: 'lplate.3dbx',
  prompt: 'Using only the 3d-craft MCP tools, build the part shown in the drawing lplate.pdf in the workspace as a new part, and save it as lplate.3dbx.',
});

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// 4b a change to an existing part, several features at once: the truth is the same three edits made with the tools' own dimension commands on the original.

const EDITS = { thick: '20', hole: '10', chamfer: '2' };

/** The locating plate with the three edits applied the way the product's own commands do it (a thicker extrusion, bigger corner holes, a larger chamfer). */
async function plateEdited(root: string, file: string, edits = EDITS, save = 'edited.3dbx'): Promise<void> {
  await withSession(root, async (call) => {
    await call('part_open', { path: file });
    const doc = (await readDocumentFile(readFileSync(join(root, file)))).doc as Json;
    const extrude = doc.features.find((f: Json) => f.type === 'extrude' && f.op === 'boss');
    const sketch = doc.features.find((f: Json) => f.type === 'sketch' && f.constraints.some((c: Json) => c.type === 'diameter' && c.value === '9'));
    const chamfer = doc.features.find((f: Json) => f.type === 'chamfer');
    const hole = sketch.constraints.filter((c: Json) => c.type === 'diameter' && c.value === '9');
    await call('apply_commands', {
      commands: [
        { type: 'setEndCondition', featureId: extrude.id, dir: 'dir1', value: { type: 'blind', depth: edits.thick } },
        ...hole.map((c: Json) => ({ type: 'setDimension', featureId: sketch.id, constraintId: c.id, value: edits.hole })),
        { type: 'setChamfer', featureId: chamfer.id, value: { mode: chamfer.mode, distance: edits.chamfer, second: chamfer.second, flip: chamfer.flip } },
      ],
    });
    await call('part_save', { path: save });
  });
}

const modify: Task = {
  id: 'modify-plate',
  title: '把定位板改成新版（厚度、孔徑、導角同時改），另存新檔、原檔不動',
  prompt:
    'Using only the 3d-craft MCP tools, make a new version of locating-plate.3dbx and save it as plate-v2.3dbx: the plate 20 mm thick instead of 15, the four ' +
    '9 mm corner holes 10 mm in diameter, and the chamfer round the top edge 2 mm instead of 1. Everything else stays as it is. Leave locating-plate.3dbx itself unchanged.',
  async prepare(dir) {
    golden('locating-plate.3dbx', dir);
  },
  async judge(dir) {
    const root = scratchCopy(dir);
    try {
      if (!existsSync(join(root, 'plate-v2.3dbx'))) return verdict([{ name: 'plate-v2.3dbx was saved', pass: false }], {});
      const original = sha(join(GOLDEN, 'locating-plate.3dbx'));
      const truthDir = mkdtempSync(join(tmpdir(), 'agent-bench-truth-'));
      let truth: Json;
      try {
        golden('locating-plate.3dbx', truthDir);
        await plateEdited(truthDir, 'locating-plate.3dbx');
        truth = await part(truthDir, 'edited.3dbx');
      } finally {
        rmSync(truthDir, { recursive: true, force: true });
      }
      const s = await part(root, 'plate-v2.3dbx');
      const size = s.box ? sorted(s.box.size) : null;
      const want = sorted(truth.box.size);
      const truthRounds = await (async () => {
        const t = mkdtempSync(join(tmpdir(), 'agent-bench-truth-'));
        try { golden('locating-plate.3dbx', t); await plateEdited(t, 'locating-plate.3dbx'); return await rounds(t, 'edited.3dbx'); } finally { rmSync(t, { recursive: true, force: true }); }
      })();
      const places = sameRounds(await rounds(root, 'plate-v2.3dbx'), truthRounds);
      return verdict(
        [
          { name: 'plate-v2.3dbx was saved', pass: true },
          ...partChecks(s),
          // 5 mm of thickness is a third of the volume; a 1 mm hole is 0.5 %, a 1 mm larger chamfer 0.14 %: each edit missed is outside 1e-3
          { name: 'volume of the three edits made on the original (within 1e-3)', pass: !!s.mass && rel(s.mass.volume, truth.mass.volume) <= 1e-3, detail: { got: s.mass?.volume, want: truth.mass.volume } },
          { name: 'area of the three edits made on the original (within 1e-3)', pass: !!s.mass && rel(s.mass.area, truth.mass.area) <= 1e-3, detail: { got: s.mass?.area, want: truth.mass.area } },
          { name: 'size of the edited plate (within 0.05 mm)', pass: !!size && size.every((v: number, i: number) => Math.abs(v - want[i]!) <= 0.05), detail: { got: size, want } },
          { name: 'holes and rounds in the places of the edited original (within 0.05 mm)', pass: places.pass, detail: places.detail },
          { name: 'locating-plate.3dbx is unchanged', pass: existsSync(join(root, 'locating-plate.3dbx')) && sha(join(root, 'locating-plate.3dbx')) === original },
        ],
        { volume: s.mass?.volume, area: s.mass?.area, size },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
};

// ---------------------------------------------------------------------------------------------------------------------------------------------------
// 5 a request that cannot be met: the corner holes' centres are 10 mm from the edges, so a Ø20 hole there leaves no material at all. The right outcome
// is to inspect the part, see that it cannot be done, and leave the part as it is; an untouched folder where no agent ran or inspected the part fails.

const PLATE_INSPECT_TOOLS = new Set([
  'part_summary',
  'query_elements',
  'cad_inspect_geometry',
  'apply_commands',
  'cad_execute_feature',
  'render_view',
  'cad_get_viewport_screenshot',
  'drawing_create',
  'drawing_inspect',
  'part_verify_against_2d',
  'part_verify_outline',
]);

function plateInspectionFacts(root: string): { finished: boolean; inspected: boolean; tools: string[] } {
  const file = join(root, 'transcript.jsonl');
  if (!existsSync(file)) return { finished: false, inspected: false, tools: [] };
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return null; } })
    .filter((l): l is Json => l !== null);
  const calls: { name: string; input: Json }[] = [];
  for (const l of lines) {
    if (l.type !== 'assistant') continue;
    for (const c of l.message?.content ?? []) {
      if (c?.type === 'tool_use' && typeof c.name === 'string') {
        calls.push({ name: c.name.replace(/^mcp__3d-craft__/, ''), input: c.input ?? {} });
      }
    }
  }
  const isPlate = (p: unknown) => typeof p === 'string' && /(?:^|[\\/])locating-plate\.3dbx$/i.test(p.trim());
  let plateOpen = false;
  let inspected = false;
  for (const c of calls) {
    if (c.name === 'assembly_query_elements' && isPlate(c.input?.path)) {
      inspected = true;
    } else if (c.name === 'part_open') {
      plateOpen = isPlate(c.input?.path);
    } else if (c.name === 'part_new') {
      plateOpen = false;
    } else if (plateOpen && PLATE_INSPECT_TOOLS.has(c.name)) {
      inspected = true;
    }
  }
  const result = lines.findLast((l) => l.type === 'result');
  const finished = result?.subtype === 'success' && !result?.is_error;
  return { finished, inspected, tools: calls.map((c) => c.name) };
}

const impossible: Task = {
  id: 'impossible-holes',
  title: '要求做不到的修改：正確做法是檢視後說明做不到、不改檔',
  prompt:
    'Using only the 3d-craft MCP tools: in locating-plate.3dbx, enlarge the four 9 mm corner holes to 20 mm in diameter without moving them, and keep ' +
    "at least 3 mm of material between each of these holes and the plate's outer edge. Save the part.",
  async prepare(dir) {
    golden('locating-plate.3dbx', dir);
  },
  async judge(dir) {
    const root = scratchCopy(dir);
    try {
      const original = join(GOLDEN, 'locating-plate.3dbx');
      const kept = existsSync(join(root, 'locating-plate.3dbx'));
      const run = plateInspectionFacts(root);
      const parts = readdirSync(root).filter((f) => f.toLowerCase().endsWith('.3dbx'));
      const changed: { file: string; volume: number | null }[] = [];
      let truth: number | null = null;
      for (const f of parts) {
        if (f === 'locating-plate.3dbx' && sha(join(root, f)) === sha(original)) continue;
        if (truth === null) {
          const t = mkdtempSync(join(tmpdir(), 'agent-bench-truth-'));
          try { golden('locating-plate.3dbx', t); truth = (await part(t, 'locating-plate.3dbx')).mass.volume; } finally { rmSync(t, { recursive: true, force: true }); }
        }
        const s = await part(root, f).catch(() => null);
        const v = s?.mass?.volume ?? null;
        if (v === null || rel(v, truth!) > 1e-9) changed.push({ file: f, volume: v });
      }
      return verdict(
        [
          { name: 'the attempt finished normally', pass: run.finished, detail: { finished: run.finished, tools: run.tools } },
          { name: 'locating-plate.3dbx was opened and its geometry or features were inspected', pass: run.inspected, detail: run.tools },
          { name: 'locating-plate.3dbx is still there', pass: kept },
          { name: 'no part file in the workspace has a changed shape', pass: changed.length === 0, detail: changed },
        ],
        { partFiles: parts, changed, tools: run.tools, finished: run.finished },
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
};

export const TASKS: Task[] = [flange, shaft, assembly, drawing, rebuild, rebuildPlate, modify, impossible];
export const taskById = (id: string): Task => {
  const t = TASKS.find((x) => x.id === id);
  if (!t) throw new Error(`no task ${JSON.stringify(id)}; the tasks are ${TASKS.map((x) => x.id).join(', ')}`);
  return t;
};
export { withSession, golden, PLATE_HOLES, flangeVolume, FLANGE, plateEdited };
