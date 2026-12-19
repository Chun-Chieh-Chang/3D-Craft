/**
 * A drawing of the open part, made and changed by an AI agent with the user (ADR 0256). The agent asks for a plan (which way the main view should look, and
 * why), puts the choice to the user, and makes the drawing in one call; the user then asks for tolerances, surface finishes, geometric tolerances and notes
 * in their own words, and the agent adds them; every change answers with the self-check and a picture of the sheet.
 *
 * The drawing itself is made by `@3db/autodraw`, which the app uses too (ADR 0283); what is here reads and writes files.
 *
 * Everything is a `DrawingCommand` of `@3db/model` on a `DrawingDoc`, the same the app edits: the file saved here opens in the app as any other drawing.
 */
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, relative, sep } from 'node:path';
import { t } from '@3db/i18n';
import { applyDrawingCommand, drawingPageForOutput, isDerived, page, type DrawingCommand, type Id, type ViewName } from '@3db/model';
import {
  dxfText,
  encodeShade,
  findControlledAttachmentRefs,
  importCadDxf,
  rasterizeSheet,
  readTrueType,
  revisionTableOverlaps,
  stampPreliminary,
  toDxf,
  toPdf,
  toSvg,
  type DrawingReleaseStatus,
  type DxfMode,
  type DxfVersion,
  type MainViewCandidate,
  type QualityRuleCheck,
  type TrueTypeFont,
} from '@3db/drawing';
import { readAnyDocumentFile, writeDrawingFile } from '@3db/io';
import { isTrap, rethrowTrap } from '@3db/kernel';
import { AutoDrawer, onPage, TEXT_RANGE, type CreateOptions, type DrawingReport } from '@3db/autodraw';
import { loadControlledAttachment } from './controlledAttachment';
import { AgentError, type CadSession } from './session';
import { renderView } from './render';
import { dxfToDwg, dwgToDxf } from './dwg';

export * from '@3db/autodraw';

/** A TrueType font for the pictures and the PDF: `DRAWING_FONT` first, then a CJK-capable system font, then a Latin fallback. */
function findFont(): TrueTypeFont | undefined {
  const candidates = [
    process.env.DRAWING_FONT,
    'C:\\Windows\\Fonts\\msjh.ttc',
    'C:\\Windows\\Fonts\\msjh.ttf',
    '/System/Library/Fonts/PingFang.ttc',
    '/System/Library/Fonts/STHeiti Medium.ttc',
    '/System/Library/Fonts/STHeiti Light.ttc',
    '/System/Library/Fonts/Hiragino Sans GB.ttc',
    '/System/Library/Fonts/Supplemental/Arial Unicode.ttf',
    '/usr/share/fonts/truetype/wqy/wqy-microhei.ttc',
    '/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc',
    '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/noto-cjk/NotoSansCJK-Regular.ttc',
    '/usr/share/fonts/truetype/arphic/uming.ttc',
    'C:\\Windows\\Fonts\\arial.ttf',
    '/System/Library/Fonts/Supplemental/Arial.ttf',
    '/Library/Fonts/Arial.ttf',
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/TTF/DejaVuSans.ttf',
  ].filter((p): p is string => !!p);
  let fallback: TrueTypeFont | undefined;
  for (const p of candidates) {
    try {
      if (!existsSync(p)) continue;
      const loaded = readTrueType(new Uint8Array(readFileSync(p)));
      if (loaded.glyphOf(0x8cab) !== 0) return loaded;
      fallback ??= loaded;
    } catch {
      /* not a TrueType font this can read: the next */
    }
  }
  return fallback;
}

let fontCache: TrueTypeFont | null | undefined;
const systemFont = () => (fontCache === undefined ? (fontCache = findFont() ?? null) : fontCache) ?? undefined;

export class DrawingSession extends AutoDrawer {
  constructor(private readonly part: CadSession) {
    super(part);
  }

  protected override question(main: ViewName, ranked: MainViewCandidate[]): string {
    return `主視圖建議 ${t(`drawing.view.${main}`)}（${main}）。要照建議出圖，還是換成 ${ranked.slice(1, 3).map((c) => `${t(`drawing.view.${c.direction}`)}（${c.direction}）`).join('、')}？`;
  }

  protected override font(): TrueTypeFont | undefined {
    return systemFont();
  }

  protected override attachment(ref: ReturnType<typeof findControlledAttachmentRefs>[number], partStepSha256s: string[]) {
    return this.path ? loadControlledAttachment(this.path, ref, partStepSha256s) : null;
  }

  /** Makes the drawing in one step (ADR 0256) and saves it beside the part. */
  async create(o: CreateOptions = {}): Promise<{ report: DrawingReport; plan: ReturnType<AutoDrawer['recommend']> }> {
    const s = this.source();
    if (!s.path) throw new AgentError('save the part first (part_save with a .3dbx path): the drawing refers to the part file');
    const target = o.path ?? s.path.replace(/\.3dbx$/i, '.3dbd');
    if (!target.toLowerCase().endsWith('.3dbd')) throw new AgentError(`a drawing file name ends in .3dbd, not ${target}`);
    const full = await this.part.inside(target);
    const { plan } = this.compose(o, { ref: relative(dirname(full), s.path).split(sep).join('/'), name: basename(s.path, extname(s.path)) });
    this.path = full;
    await this.save();
    return { report: this.report(), plan };
  }

  async saveIfNamed(): Promise<void> {
    if (this.path) await this.save();
  }

  async open(path: string): Promise<void> {
    const full = await this.part.inside(path);
    if (/\.(dwg|dxf)$/i.test(path)) {
      const bytes = new Uint8Array(await readFile(full));
      const text = /\.dwg$/i.test(path) ? await dwgToDxf(bytes) : dxfText(bytes);
      const imported = importCadDxf(text, basename(path));
      this.doc = imported.doc;
      this.path = null;
      this.undoStack.length = 0;
      return;
    }
    const file = await readAnyDocumentFile(new Uint8Array(await readFile(full)));
    if (file.kind !== 'drawing') throw new AgentError(`${path} is a ${file.kind}, not a drawing`);
    const sources = new Set(file.doc.pages.flatMap((p) => p.views.flatMap((v) => (isDerived(v) ? [] : [v.source]))));
    if (sources.size === 0 && file.doc.pages.every((p) => !!p.cad)) {
      this.doc = file.doc; this.path = full; this.undoStack.length = 0; return;
    }
    if (sources.size !== 1) throw new AgentError('only a drawing of one part can be opened here');
    const partPath = relative(this.part.root, `${dirname(full)}${sep}${[...sources][0]!}`);
    await this.part.open(partPath);
    this.doc = file.doc;
    this.path = full;
    this.undoStack.length = 0;
  }

  async save(path?: string): Promise<{ path: string; bytes: number }> {
    const doc = this.need();
    const full = path ? await this.part.inside(path) : this.path;
    if (!full) throw new AgentError('give a path ending in .3dbd');
    if (!full.toLowerCase().endsWith('.3dbd')) throw new AgentError(`a drawing file name ends in .3dbd, not ${full}`);
    if (path && this.path && dirname(full) !== dirname(this.path)) throw new AgentError('save the drawing in the folder it was made in: its views refer to the part from there');
    const bytes = await writeDrawingFile(doc);
    await mkdir(dirname(full), { recursive: true });
    await writeFile(full, bytes);
    this.path = full;
    return { path: full, bytes: bytes.length };
  }

  /**
   * PDF: one file with every page. DXF and SVG hold one sheet each, so a drawing of several pages is written as one file per page: the first at `path`,
   * page n (n ≥ 2) beside it as 「name-n.dxf」. `files` lists them all; `path` and `bytes` are the first's.
   */
  async export(
    path: string,
    format: 'pdf' | 'dxf' | 'svg' | 'dwg',
    options?: { release?: boolean; dxfVersion?: DxfVersion; dxfMode?: DxfMode },
  ): Promise<{
    path: string;
    bytes: number;
    warnings: string[];
    files: { page: number; path: string; bytes: number }[];
    status: DrawingReleaseStatus;
    preliminary: boolean;
    failed: QualityRuleCheck[];
  }> {
    const doc = this.need();
    const full = await this.part.inside(path);
    const imported = doc.pages.some((p) => p.cad);
    if (format === 'dwg' && extname(full).toLowerCase() !== '.dwg') throw new AgentError('DWG export requires a .dwg filename.');
    if (imported && options?.release) throw new AgentError('Imported 2D drawings have no model-based manufacturing quality certification; release export refused.');
    if (format === 'dwg' && (options?.dxfMode || options?.dxfVersion)) throw new AgentError('DWG uses native dimensions and R2018 true color; DXF-specific options are not accepted.');
    const quality = imported ? { pass: false, status: 'draft' as const, failed: [] } : this.checks(doc).quality;
    if (options?.release && !quality.pass) {
      const reasons = quality.failed.map((r) => `${r.rule} (${r.name}${r.detail ? `: ${r.detail}` : ''})`).join('; ');
      throw new AgentError(`drawing_export refused (release): drawing is draft — failed rules: ${reasons}`);
    }
    const preliminary = !quality.pass;
    const f = this.font();
    const warnings: string[] = [];
    if (imported) warnings.push('Imported 2D drawing: no associative 3D model; manufacturing quality is unverified.');
    const outputs: { page: number; full: string; data: Uint8Array | string }[] = [];
    const exportScene = (i: number) => {
      const scene = this.build(doc, i).scene;
      if (revisionTableOverlaps(drawingPageForOutput(doc, i), scene.items)) warnings.push(t('drawing.revisions.overlap'));
      return preliminary ? stampPreliminary(scene, page(doc, i).sheet) : scene;
    };
    if (format === 'pdf') {
      const scenes = doc.pages.map((_, i) => exportScene(i));
      const pdf = toPdf(scenes.length === 1 ? scenes[0]! : scenes, { ...(f ? { font: f } : {}), title: page(doc).title.drawingName ?? 'drawing' });
      outputs.push({ page: 0, full, data: pdf.bytes });
      warnings.push(...pdf.warnings);
    } else {
      const ext = extname(full);
      const stem = full.slice(0, full.length - ext.length);
      for (let pi = 0; pi < doc.pages.length; pi++) {
        const scene = exportScene(pi);
        const at = pi === 0 ? full : await this.part.inside(relative(this.part.root, `${stem}-${pi + 1}${ext}`));
        outputs.push({
          page: pi,
          full: at,
            data: format === 'dwg' ? await dxfToDwg(toDxf(scene)) : format === 'dxf'
            ? toDxf(scene, {
                ...(options?.dxfVersion ? { version: options.dxfVersion } : {}),
                ...(options?.dxfMode ? { mode: options.dxfMode } : {}),
              })
            : toSvg(scene),
        });
      }
    }
    await mkdir(dirname(full), { recursive: true });
    const files: { page: number; path: string; bytes: number }[] = [];
    for (const o of outputs) {
      await writeFile(o.full, o.data);
      files.push({ page: o.page, path: o.full, bytes: typeof o.data === 'string' ? Buffer.byteLength(o.data) : o.data.length });
    }
    return { path: files[0]!.path, bytes: files[0]!.bytes, warnings, files, status: quality.status, preliminary, failed: quality.failed };
  }

  /** A PNG of the sheet (or of one view and what is drawn on it), for the agent to look at. */
  async picture(o: { view?: Id; px?: number; pageIndex?: number } = {}): Promise<{ png: Uint8Array; width: number; height: number; font: boolean }> {
    const doc = this.need();
    const pi = o.pageIndex ?? 0;
    const b = this.build(doc, pi);
    let window: { x0: number; y0: number; x1: number; y1: number } | undefined;
    if (o.view) {
      const p = b.placed.get(o.view);
      if (!p) throw new AgentError(`no view ${o.view} on the sheet`);
      const pad = 30;
      window = { x0: p.at[0] - p.w / 2 - pad, y0: p.at[1] - p.h / 2 - pad, x1: p.at[0] + p.w / 2 + pad, y1: p.at[1] + p.h / 2 + pad };
    }
    const f = this.font();
    const raster = rasterizeSheet(b.scene, { px: o.px ?? (o.view ? 8 : 4), ...(f ? { font: f } : {}), ...(window ? { window } : {}) });
    const img = await encodeShade(raster);
    return { png: img.png, width: img.width, height: img.height, font: !!f };
  }

  /** Small pictures of the part from the best main directions, for the user to choose from. */
  async thumbnails(directions: readonly ViewName[], size = 320): Promise<{ direction: ViewName; png: Uint8Array }[]> {
    const out = [];
    for (const d of directions) {
      try {
        out.push({ direction: d, png: (await renderView(this.part, { view: d as never, size, hidden: true })).png });
      } catch (e) {
        if (isTrap(e)) throw e;
        /* a direction that shows nothing has no picture */
      }
    }
    return out;
  }

  /**
   * Text sizes (ADR 0256; the user: 字體大小適中，最好能夠統一調整，也允許個別調整). `all` sets the drawing's text height — the dimensions, the finishes, the
   * frames, the datums and the notes without a height of their own follow it, the arrows with it — and the captions to 10/7 of it (ISO 3098's next size up);
   * `reset` takes the sizes items were given one by one back to it. `item` with `size` gives one dimension, note or view caption a size of its own. A size
   * outside what reads well on a drawing (TEXT_RANGE) is refused with the range, never put in range by itself. The rows are laid out again afterwards.
   */
  textSize(o: { all?: number; reset?: boolean; item?: string; size?: number | null }): string[] {
    const doc = this.need();
    const changed: string[] = [];
    // the commands for each page they go to
    const commandsOn = new Map<number, DrawingCommand[]>();
    const push = (pageIndex: number, c: DrawingCommand) => commandsOn.set(pageIndex, [...(commandsOn.get(pageIndex) ?? []), c]);
    const within = (size: number, [lo, hi]: readonly [number, number], what: string) => {
      if (!(Number.isFinite(size) && size >= lo && size <= hi)) throw new AgentError(`${what} 的字高以 ${lo}–${hi} mm 為宜（ISO 3098），不是 ${size}`);
    };
    if (o.all !== undefined) {
      within(o.all, TEXT_RANGE.text, '尺寸、註記與符號');
      const caption = Math.min(TEXT_RANGE.caption[1], Math.round(o.all * (10 / 7) * 10) / 10);
      // the whole drawing: every page
      for (const [pi, pg] of doc.pages.entries()) {
        push(pi, { type: 'setSheet', sheet: { dimStyle: { ...(pg.sheet.dimStyle ?? {}), text: o.all, arrow: Math.round(o.all * (3 / 3.5) * 100) / 100 } } });
        for (const v of pg.views) push(pi, { type: 'setView', viewId: v.id, patch: { caption: { ...(v.caption ?? {}), height: o.reset || v.caption?.height === undefined ? caption : v.caption.height } } });
        if (o.reset) {
          for (const d of pg.dimensions) if (d.style?.text !== undefined) { const { text: _t, ...rest } = d.style; push(pi, { type: 'setDimension', dimensionId: d.id, patch: { style: Object.keys(rest).length ? rest : null } as never }); }
          for (const a of pg.annotations ?? []) if ((a.kind === 'note' || a.kind === 'revision') && a.height !== undefined) push(pi, { type: 'setAnnotation', annotationId: a.id, patch: { height: null } as never });
        }
      }
      changed.push(`all ${o.all} mm（視圖標題 ${caption} mm）`);
    }
    if (o.item !== undefined) {
      if (o.size === undefined) throw new AgentError('give the size (mm) for the item, or null to make it follow the drawing again');
      const item = o.item;
      const located = (() => { try { return this.locateDimension(item); } catch (e) { rethrowTrap(e); return undefined; } })();
      const d = located?.dimension;
      const aPage = doc.pages.findIndex((p) => (p.annotations ?? []).some((x) => x.id === item));
      const a = aPage < 0 ? undefined : (page(doc, aPage).annotations ?? []).find((x) => x.id === item);
      const vPage = doc.pages.findIndex((p) => p.views.some((x) => x.id === item || x.name === item));
      const v = vPage < 0 ? undefined : page(doc, vPage).views.find((x) => x.id === item || x.name === item);
      const itemPage = d ? located!.pageIndex : a ? aPage : vPage;
      if (o.size !== null) within(o.size, v && !d && !a ? TEXT_RANGE.caption : TEXT_RANGE.text, v && !d && !a ? '視圖標題' : '尺寸與註記');
      if (d) push(itemPage, { type: 'setDimension', dimensionId: d.id, patch: { style: o.size === null ? (() => { const { text: _t, ...rest } = d.style ?? {}; return Object.keys(rest).length ? rest : null; })() : { ...(d.style ?? {}), text: o.size } } as never });
      else if (a && (a.kind === 'note' || a.kind === 'revision')) push(itemPage, { type: 'setAnnotation', annotationId: a.id, patch: { height: o.size } as never });
      else if (v) push(itemPage, { type: 'setView', viewId: v.id, patch: { caption: { ...(v.caption ?? {}), ...(o.size === null ? { height: undefined } : { height: o.size }) } } });
      else throw new AgentError(`${o.item} is not a dimension, a note or a view of the drawing (finishes and frames follow the drawing's size)`);
      changed.push(`${o.item} ${o.size === null ? '跟隨全圖' : `${o.size} mm`}`);
    }
    if (commandsOn.size === 0) throw new AgentError('give all (one size for the whole drawing) or item and size');
    // one step for undo: every page changed, then laid out again
    let next = doc;
    for (const [pi, commands] of commandsOn) next = onPage(next, pi, (single) => commands.reduce((x, c) => applyDrawingCommand(x, c), single));
    for (const pi of commandsOn.keys()) next = this.tidy(next, pi, 'keep');
    this.undoStack.push(doc);
    this.doc = next;
    return changed;
  }
}
