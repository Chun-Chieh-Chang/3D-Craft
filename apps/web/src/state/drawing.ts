import { getLocale, t, withLocale } from '@3db/i18n';
import {
  CommandError,
  DrawingHistory,
  IdAllocator,
  dirName,
  drawingIdsInUse,
  joinPath,
  relocateDrawing,
  ASSEMBLY_AXES,
  axesOf,
  buildBom,
  isDerived,
  leafName,
  leavesOf,
  mirrorKey,
  patternLeavesOf,
  sectionCut,
  type SectionCut,
  sourceOf,
  sourceHolds,
  viewById,
  serializeDrawing,
  type DrawingCommand,
  type DrawingDoc,
  type DrawingView,
  type Id,
  type Leaf,
  type Dimension,
  type DimensionOrientation,
  type DimensionPatch,
  type ElementFacts,
  type Ref,
  type SectionDrawingView,
  type AuxiliaryDrawingView,
  type LocalSectionDrawingView,
  type SurfaceFinish,
  type SurfaceFinishPatch,
  type TitleField,
  type ViewAxes,
  type ViewFeature,
  type ViewEdgeSet,
  sameDrawingRef,
  type DrawingRef,
  type DrawingSketchCircle,
  type ClosedOutline,
  placementRows,
  placeElementFacts,
  type ViewName,
  type ViewSide,
  viewVectors,
  DATUM_LABEL,
  type Annotation,
  type AnnotationPatch, dimensionRefs,
  displayOf,
  drawingPageForOutput,
  rightOf,
  sheetUp,
  applyDrawingCommand,
  calloutText,
  hostsCallout,
  unsaidCallouts,
  withModelWords,
  type FeatureCallout,
  currentDrawingRevision,
  allViews,
  isShaded,
  page,
  type ViewCorner } from '@3db/model';
import { drawingFileName, writeDrawingFile } from '@3db/io';
import { alignCollinear, arrangeDimensions, attachedAnnotations, FontError, SHADE_SHEET_PX, type PreviewMesh, readTrueType, resolveLines, revisionTableOverlaps, sectionMissed, toDxf, toPdf, turnLines, visibleElements, type DxfMode, type PresetFontId, type TrueTypeFont, type VisibleElements } from '@3db/drawing';
import { clutterOf, drawingSheetMetrics, factsOf, itemsBounds, noteAway, NOTE_REACHES, noteSpots, sheetItems, TEXT_CLEARANCE, textsOnPart, toView } from '@3db/drawing';
import { autoDimensions, withoutRepeats, repeatedDimensions, type RepeatMember, type ViewOfModel, buildScene, type DimensionDraft, type DimensionMode, type Pickable, FIRST_OFFSET, OFFSET_STEP, ratio, scaleOf, STANDARD_SCALES, centreViews, fitViews, toSvg, type AutoDimensionOptions, type DimensionOutcome, type ElementsResult, type HoleRow, type PlacedView, type ViewBom, type Scene, type ViewLines } from '@3db/drawing';
import type { Remote } from 'comlink';
import { download, fileIn, pathIn, pickDrawingSaveTarget, pickDwgExportTarget, pickFontFile, writeFile } from '../files';
import type { KernelApi } from '../worker/protocol';
import type { AssemblyData } from './assemblySource';
import { buildSource, type SourceStatus } from './partSource';
import { fontManager } from '../fonts/fontManager';
import { exportDwg, installDwgEngine } from '../dwg';

/**
 * One open drawing (B1.1, C16): the document, the parts its views show (read from the project folder and built in the worker, once per content), and the
 * lines of every view (exact hidden-line removal in the worker). Nothing derived is stored: the lines are asked for again whenever a part or a view changes.
 */

export interface DrawingHost {
  api: Remote<KernelApi>;
  changed(state: DrawingState): void;
  notify(text: string, kind?: 'info' | 'error'): void;
  /** The project folder; when there is none yet the user is asked, with `reason`. Null if they cancel. */
  projectFolder(reason: string): Promise<FileSystemDirectoryHandle | null>;
}

export interface DrawingSource {
  doc: DrawingDoc;
  handle: FileSystemFileHandle | null;
  fileName: string | null;
  /** Where the drawing's file is, in the project folder ("" is the folder itself); the sources of its views are relative to it. */
  folder: string;
  untitled: string;
  project: FileSystemDirectoryHandle | null;
  /** The scale is chosen from the views once their lines are known (a new drawing). */
  autoScale?: boolean;
  /**
   * The part (or assembly) a new, empty drawing is of, relative to the drawing (D-V2): what the palette shows before any view is placed. Not kept in the file —
   * once a view is placed, its source is what the palette shows.
   */
  paletteSource?: string;
}

/**
 * What the pointer is being used for on the sheet, when it is not choosing and moving what is there. `dimension`: the elements pointed at so far (none, one or two), each with
 * the view it is of (the second is of the same view as the first); the next point on the sheet puts the dimension. `section`, `detail`: the pointer is pressed where the cut
 * is to be (and dragged along it) or where the middle of the circle is (and dragged out to its edge), on the view it is over. `surface`: the next point on the sheet puts a
 * surface finish symbol on the view under it (C16.5).
 */
/** What an element of a view is to a dimension, from the view alone (`factsOf`); a cylinder seen from the side by its axis. */
function seenAs(f: ViewFeature | undefined, axes: ViewAxes): ElementFacts | null {
  if (!f || f.type === 'centre') return null;
  if (f.type !== 'axis') return factsOf(f, axes);
  if (f.cone) return null;
  const l = Math.hypot(f.to[0] - f.from[0], f.to[1] - f.from[1]) || 1;
  const [r, u] = [rightOf(axes), sheetUp(axes)];
  const at = (x: number, y: number): [number, number, number] => [r[0] * x + u[0] * y, r[1] * x + u[1] * y, r[2] * x + u[2] * y];
  return { kind: 'face', type: 'cylinder', point: at(f.from[0], f.from[1]), dir: at((f.to[0] - f.from[0]) / l, (f.to[1] - f.from[1]) / l), radius: f.radius };
}

/**
 * One thing chosen on the sheet (D-I1a, ADR 0130). Several can be chosen at once (Ctrl and a click, or a box dragged over the paper); what is done to the
 * choice — a tolerance, deleting it — is one step of the history.
 */
export type DrawingPick = { kind: 'view' | 'dimension' | 'finish' | 'table' | 'annotation' | 'cad'; id: Id };
export type PickMode = 'replace' | 'toggle' | 'add';

const samePick = (a: DrawingPick, b: DrawingPick) => a.kind === b.kind && a.id === b.id;

/** Whether what a pick names is in the document. */
const pickExists = (doc: DrawingDoc, p: DrawingPick, pageIndex = 0): boolean => {
  const pg = page(doc, pageIndex);
  if (p.kind === 'cad') return !!pg.cad?.entities.some((e) => e.id === p.id);
  return p.kind === 'view'
    ? pg.views.some((v) => v.id === p.id)
    : p.kind === 'dimension'
      ? pg.dimensions.some((d) => d.id === p.id)
      : p.kind === 'finish'
        ? pg.surfaceFinishes.some((f) => f.id === p.id)
        : p.kind === 'annotation'
          ? (pg.annotations ?? []).some((a) => a.id === p.id)
          : pg.tables.some((x) => x.id === p.id);
};

/** What an annotation tool makes (D-I3). */
export type AnnotateWhat = Annotation['kind'];

/** Omit over each member of a union (the plain Omit merges them). */
type DistributiveOmit<T, K extends keyof never> = T extends unknown ? Omit<T, K> : never;

/** An element of a view pointed at for a dimension. */
export type DimensionSeed = { view: Id; feature: Pickable };

export type DrawingTool =
  /** The dimension tool: what has been pointed at so far, and the kind asked for (none: 智慧型尺寸, worked out from what is pointed at; ADR 0177). */
  | { kind: 'dimension'; picks: DimensionSeed[]; mode?: Exclude<DimensionMode, 'smart'> }
  | { kind: 'section'; vertical?: boolean; slant?: boolean; path?: 'stepped' | 'aligned' }
  /** A local (partial) section of `parent` inside a closed outline (B1); the depth is how far the cut goes. */
  | { kind: 'sectionLocal'; outlineKind: 'rectangle' | 'circle' | 'polygon'; depth: number }
  /** A cropped view (B2.7) of a local section: the part inside a closed outline, set out as a view of its own. */
  | { kind: 'crop'; outlineKind: 'rectangle' | 'circle' | 'polygon' }
  /** An auxiliary view (B2.7): the model seen square to a fold line drawn on a view, so a slanted face is shown true size. */
  | { kind: 'auxiliary' }
  | { kind: 'detail' }
  | { kind: 'surface' }
  /** Hide an edge of a view by pointing at it (B2.2): the tool stays until Esc, for the next one. */
  | { kind: 'hideEdge' }
  /**
   * A view from the palette (D-V, ADR 0131) on its way to the sheet: it follows the pointer and the next click puts it there. `dragged`: it was pressed on in the
   * palette and is being dragged, so letting go over the sheet puts it there too.
   */
  | { kind: 'placeView'; direction: ViewName; source: string; dragged?: boolean }
  /**
   * Projected views of `parent`, as SolidWorks makes them: the view the pointer is beside is shown where it would go, in line with the parent, and a click puts it
   * there; the pointer off a corner shows the isometric view. The tool stays until Esc, for the next one.
   */
  | { kind: 'project'; parent: Id }
  /** An ordinate dimension (D-I4): the origin first, then the elements; a click on the paper puts the row there. */
  | { kind: 'ordinate'; picks: { view: Id; feature: Pickable }[] }
  /** A baseline dimension tool (E5): creates parallel linear dimensions sharing a common baseline. */
  | {
      kind: 'baseline';
      view?: Id;
      baseRef?: DrawingRef;
      base?: DimensionSeed;
      second?: DimensionSeed;
      lastOffset?: number;
      orientation?: DimensionOrientation;
      stepIndex?: number;
    }
  /**
   * An annotation (D-I3): a note, a frame or a datum takes two clicks (the feature it is about, then where it goes; for a note or a frame the same place twice
   * means no leader); a centre line two points; a centre mark one circle. `first` is the first click, in the view it was made on.
   */
  | { kind: 'annotate'; what: AnnotateWhat; betweenEdges?: boolean; first?: { view: Id; at: [number, number]; attach?: { ref: DrawingRef; u: number }; edge?: [[number, number], [number, number]] } };

/** The view directions the palette offers (the flat pattern is not one: only a sheet metal part has it, and it is added from the list). */
export const PALETTE_DIRECTIONS: readonly ViewName[] = ['front', 'top', 'right', 'back', 'bottom', 'left', 'isometric'];

export interface DrawingState {
  doc: DrawingDoc;
  activePageIndex: number;
  canUndo: boolean;
  canRedo: boolean;
  fileName: string | null;
  untitled: string;
  dirty: boolean;
  folder: string;
  /** The parts the views show, by project path. */
  sources: Map<string, SourceStatus>;
  /** The lines of each view at full size, by view id; null while they are not known. */
  lines: Map<Id, ViewLines | null>;
  /** Why a view has no lines. */
  problems: Map<Id, string>;
  /** What each view can be dimensioned from (C16.4), by view id; a detail has its parent's. Absent while not known. */
  features: Map<Id, ViewFeature[]>;
  /** Explicit theoretical circle choices, kept separate from visible solid features. */
  sketchCircles: Map<Id, DrawingSketchCircle[]>;
  /** The edges and vertices of the part each view shows, by name (D-I2); absent while not known, and for a view of an assembly. */
  edges: Map<Id, ViewEdgeSet>;
  /** What the elements each dimension points at are, by dimension id; absent while not known. */
  elements: Map<Id, ElementsResult>;
  /** For each view of an assembly: its parts list and the parts it was made of (C16.6). */
  boms: Map<Id, ViewBom>;
  /** The name of the font file the PDF embeds for the characters the standard font does not have; null: none. */
  pdfFont: string | null;
  selected: Id | null;
  /** The dimension chosen on the sheet (or in the panel): it can be moved, edited and deleted. */
  dimension: Id | null;
  /** The surface finish chosen on the sheet (or in the panel), as a dimension is (C16.5). */
  finish: Id | null;
  /**
   * Everything chosen, in the order it was chosen. `selected`, `dimension` and `finish` are the last view, dimension and symbol chosen (or the view a dimension
   * is on): the one the panel shows and the one a drag moves, as SolidWorks's PropertyManager shows the last thing picked.
   */
  selection: DrawingPick[];
  /** The part of the assembly chosen in a section view (ADR 0321), by its hatching on the sheet or in the panel's list; that view is chosen with it. */
  hatchPart: { view: Id; component: string } | null;
  /** 「重複的尺寸」 (ADR 0322): the list of the dimensions that say what another says is shown in the panel. */
  repeatsShown: boolean;
  /** The annotation chosen last (D-I3): the one the annotations panel edits. */
  annotation: Id | null;
  /** The lines of the palette's views (D-V): the part the drawing's first model view shows, from each direction; null while there is no part. */
  palette: { source: string; lines: Partial<Record<ViewName, ViewLines | null>> } | null;
  tool: DrawingTool | null;
  /** The lines are being worked out. */
  computing: boolean;
  fitRequest: number;
}

/** A dimension in the list of repeats (ADR 0322): what it reads, and where it is. */
export interface RepeatRow extends RepeatMember {
  pageIndex: number;
  view: string;
  text: string;
}
/** The groups of dimensions that say the same; `lost` as in `repeatedDimensions`; `incomplete`: something is not known (yet), so there may be more. */
export interface DrawingRepeats {
  groups: { rows: RepeatRow[]; differ: boolean }[];
  lost: (deleted: readonly Id[]) => Id[];
  incomplete: boolean;
}

/** What a view of an assembly is made of: the parts and where they are. */
interface AssemblyView {
  leaves: Leaf[];
  problems: ReadonlyMap<Id, string>;
}

const IDENTITY = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] };

/** How far from the corner the first angle dimension's arc is drawn (mm on the sheet). */
const FIRST_ARC = 18;

export class DrawingStore {
  private history: DrawingHistory;
  private handle: FileSystemFileHandle | null;
  private savedText: string;
  private project: FileSystemDirectoryHandle | null;
  private folder: string;
  private state: DrawingState;
  private closed = false;
  /** A new drawing's 最適比例 is still to come (`autoScaleWhenReady`): a save waits for it, so the file holds the drawing as it is meant to start (ADR 0147). */
  private autoScalePending: boolean;
  /** The parts being read and built now: the lines, and so the 最適比例, may still come from them. */
  private loadingSources = 0;
  /** Those waiting for the 最適比例 to have come, or for nothing more to be on its way (`fitSettled`). */
  private fitWaiters: (() => void)[] = [];
  /** The part a drawing was made of, before any view shows it (D-V2). */
  private initialSource: string | null;
  /** The worker could not say what the views are dimensioned from: a new drawing's 最適比例 does not wait for it. */
  private featuresFailed = false;
  /** The lines of a view of a part as built, by the part's key, where it looks from and the cutting plane: asked for once. */
  private cache = new Map<string, ViewLines | { error: string }>();
  private computing = false;
  private computeAgain = false;
  private sceneCache: { pageIndex: number; doc: DrawingDoc; lines: DrawingState['lines']; elements: DrawingState['elements']; features: DrawingState['features']; boms: DrawingState['boms']; edges: DrawingState['edges']; sources: DrawingState['sources']; value: { scene: Scene; placed: Map<Id, PlacedView>; dimensions: Map<Id, DimensionOutcome>; tables: Map<Id, HoleRow[]> } } | null = null;
  /** What a view can be dimensioned from, by the part's key and where it looks from; and what an element is, by the part's key and the reference. */
  private featureCache = new Map<string, { features: ViewFeature[]; edges?: ViewEdgeSet; sketchCircles?: DrawingSketchCircle[] } | { error: string }>();
  private elementCache = new Map<string, ElementFacts | { error: string }>();
  /** The font the PDF embeds (read from the file the user chose; not part of the drawing). */
  private font: TrueTypeFont | null = null;
  /** Counts the choices of a PDF font, so that a slow download does not undo a later choice. */
  private fontChoice = 0;
  private featuring = false;
  private featureAgain = false;

  constructor(
    private readonly host: DrawingHost,
    source: DrawingSource,
  ) {
    this.history = new DrawingHistory(source.doc);
    this.handle = source.handle;
    this.project = source.project;
    this.folder = source.folder;
    this.savedText = source.handle ? serializeDrawing(source.doc) : '';
    this.autoScalePending = !!source.autoScale;
    this.initialSource = source.paletteSource ?? null;
    this.state = {
      doc: source.doc,
      activePageIndex: 0,
      canUndo: false,
      canRedo: false,
      fileName: source.fileName,
      untitled: source.untitled,
      dirty: !source.handle,
      folder: source.folder,
      sources: new Map(),
      lines: new Map(),
      problems: new Map(),
      features: new Map(),
      sketchCircles: new Map(),
      edges: new Map(),
      elements: new Map(),
      boms: new Map(),
      pdfFont: page(source.doc).sheet.pdfFont ?? 'sans',
      selected: null,
      hatchPart: null,
      repeatsShown: false,
      dimension: null,
      finish: null,
      selection: [],
      annotation: null,
      palette: null,
      tool: null,
      computing: false,
      fitRequest: 1,
    };
    if (this.state.pdfFont) {
      void fontManager.resolveFont(this.state.pdfFont).then((f) => {
        if (f && !this.font) this.font = f;
      });
    }
    this.history.subscribe(() => this.onDocChanged());
    this.loadSources();
  }

  getState = (): DrawingState => this.state;

  close(): void {
    this.closed = true;
    this.wakeFitWaiters();
  }

  /** The file the drawing is saved in; null while it has never been saved. */
  file(): FileSystemFileHandle | null {
    return this.handle;
  }

  /** The project path of the part (or assembly) a view shows (D-I7): what 「開啟零件」 opens. */
  viewSourcePath(viewId: Id): string | null {
    const view = allViews(this.history.doc).find((v) => v.id === viewId);
    return view ? this.pathOf(view) : null;
  }

  /**
   * What 「開啟零件」 of the drawing opens (ADR 0146): the part (or assembly) of the view chosen, else of the drawing's first view — a drawing is most often of one
   * part. Null when there is no view.
   */
  partToOpen(): string | null {
    const views = allViews(this.history.doc);
    const chosen = this.chosen('view').map((id) => this.viewSourcePath(id)).find((p) => p !== null);
    return chosen ?? views.map((v) => this.pathOf(v)).find((p) => p !== null) ?? null;
  }

  /** The project path of a part of the assembly a view shows, by its leaf id (as a picked element's `in` names it); null when not known. */
  leafPath(viewId: Id, leafId: string): string | null {
    const doc = this.history.doc;
    const view = allViews(doc).find((v) => v.id === viewId);
    const asm = view ? this.assemblyOf(this.ancestor(allViews(doc), view) ?? view) : null;
    const file = asm?.leaves.find((l) => l.id === leafId)?.file;
    return file ?? null;
  }

  /** The parts a section view cuts, by the name the assembly's tree has for them, with their place in the order the automatic hatching goes by; none for a part's own drawing. */
  cutParts(viewId: Id): { id: string; name: string; order: number }[] {
    const views = allViews(this.state.doc);
    const view = viewById(views, viewId);
    const own = view ? this.ancestor(views, view) : null;
    const data = own ? this.assemblyData(own) : null;
    const regions = own ? (this.state.lines.get(own.id)?.cutRegions ?? []) : [];
    if (!data) return [];
    return regions.filter((r) => r.cut.length > 0).map((r) => ({ id: r.component, order: r.order, name: leafName(data.doc, data.trees, r.component) }));
  }

  name(): string {
    const activePg = page(this.state.doc, this.state.activePageIndex);
    return activePg.title.drawingName ?? page(this.state.doc).title.drawingName ?? this.state.fileName?.replace(/\.3dbd$/i, '') ?? this.state.untitled;
  }

  private set(patch: Partial<DrawingState>): void {
    if (this.closed) return;
    this.state = { ...this.state, ...patch };
    this.host.changed(this.state);
  }

  private onDocChanged(): void {
    const doc = this.history.doc;
    const activePageIndex = Math.max(0, Math.min(this.state.activePageIndex ?? 0, doc.pages.length - 1));
    const activePg = page(doc, activePageIndex);
    const selected = this.state.selected;
    const dimension = this.state.dimension;
    const finish = this.state.finish;
    const annotation = this.state.annotation;
    const selection = this.state.selection.filter((p) => pickExists(doc, p, activePageIndex));
    this.set({
      ...(selection.length !== this.state.selection.length ? { selection } : {}),
      doc,
      activePageIndex,
      folder: this.folder,
      canUndo: this.history.canUndo,
      canRedo: this.history.canRedo,
      dirty: !this.handle || serializeDrawing(doc) !== this.savedText,
      selected: selected && activePg.views.some((v) => v.id === selected) ? selected : null,
      ...(this.state.hatchPart && !activePg.views.some((v) => v.id === this.state.hatchPart!.view) ? { hatchPart: null } : {}),
      dimension: dimension && activePg.dimensions.some((d) => d.id === dimension) ? dimension : null,
      finish: finish && activePg.surfaceFinishes.some((f) => f.id === finish) ? finish : null,
      annotation: annotation && (activePg.annotations ?? []).some((a) => a.id === annotation) ? annotation : null,
      pdfFont: activePg.sheet.pdfFont ?? this.state.pdfFont ?? 'sans',
    });
    this.loadSources();
    this.refreshBoms();
    void this.computeLines();
    void this.computeDimensionData();
  }

  execute(cmd: DrawingCommand): boolean {
    try {
      const pageIndex = this.state.activePageIndex ?? 0;
      const withPage = ('pageIndex' in cmd || 'pageId' in cmd)
        ? cmd
        : ({ pageIndex, ...cmd } as DrawingCommand);
      this.history.execute(withPage);
      return true;
    } catch (e) {
      this.host.notify(e instanceof CommandError ? e.message : String(e), 'error');
      return false;
    }
  }

  /** The page a view is on; the page shown when it is on none. */
  private pageOf(viewId: Id) {
    const { doc } = this.history;
    return doc.pages.find((p) => p.views.some((v) => v.id === viewId)) ?? page(doc, this.state.activePageIndex);
  }

  setActivePage(index: number): void {
    const maxIdx = this.history.doc.pages.length - 1;
    const clamped = Math.max(0, Math.min(maxIdx, index));
    if (clamped === this.state.activePageIndex) return;
    this.set({
      activePageIndex: clamped,
      selected: null,
      hatchPart: null,
      dimension: null,
      finish: null,
      annotation: null,
      selection: [],
      tool: null,
    });
  }

  addPage(name?: string): void {
    const ok = this.execute({ type: 'insertPage', page: name ? { name } : undefined });
    if (ok) {
      this.setActivePage(this.history.doc.pages.length - 1);
    }
  }

  deletePage(index: number = this.state.activePageIndex): void {
    if (this.history.doc.pages.length <= 1) {
      this.host.notify(t('drawing.cannotDeleteLastPage'), 'error');
      return;
    }
    const targetIdx = Math.max(0, Math.min(this.history.doc.pages.length - 1, index));
    const ok = this.execute({ type: 'deletePage', pageIndex: targetIdx });
    if (ok) {
      const nextIdx = Math.max(0, Math.min(targetIdx, this.history.doc.pages.length - 1));
      this.setActivePage(nextIdx);
    }
  }

  renamePage(index: number, name: string): void {
    this.execute({ type: 'setPage', pageIndex: index, patch: { name } });
  }

  moveViewToPage(viewId: Id, targetPageIndex: number, at?: [number, number]): void {
    const ok = this.execute({ type: 'moveViewToPage', viewId, targetPageIndex, at });
    if (ok) {
      const targetPage = this.history.doc.pages[targetPageIndex];
      const sheetName = targetPage?.name || t('drawingUi.sheetTabs.sheetDefault', { n: targetPageIndex + 1 });
      this.host.notify(t('drawingUi.movedToSheet', { sheet: sheetName }));
    }
  }

  undo(): void {
    this.history.undo();
  }

  redo(): void {
    this.history.redo();
  }

  /** Chooses a view (and only it); null lets go of every view chosen. The panel is about the view chosen. */
  select(id: Id | null): void {
    if (id === null) return this.set({ selected: null, hatchPart: null, selection: this.state.selection.filter((p) => p.kind !== 'view') });
    this.pick([{ kind: 'view', id }], 'replace');
  }

  /** Chooses a section view and one of the parts it cuts (ADR 0321). False, and nothing is chosen, when the view does not have that part to choose among others. */
  selectHatchPart(view: Id, component: string): boolean {
    const parts = this.cutParts(view);
    if (parts.length < 2 || !parts.some((p) => p.id === component)) return false;
    this.set({ ...this.primaryOf([{ kind: 'view', id: view }]), hatchPart: { view, component } });
    return true;
  }

  /** Chooses a dimension (and the view it is on, which the dimensions panel is about); null lets go of every dimension chosen. */
  selectDimension(id: Id | null): void {
    if (id === null) return this.set({ dimension: null, selection: this.state.selection.filter((p) => p.kind !== 'dimension') });
    this.pick([{ kind: 'dimension', id }], 'replace');
  }

  /** Chooses a surface finish (and the view it is on, which the annotations panel is about); null lets go of every one chosen. */
  selectSurfaceFinish(id: Id | null): void {
    if (id === null) return this.set({ finish: null, selection: this.state.selection.filter((p) => p.kind !== 'finish') });
    this.pick([{ kind: 'finish', id }], 'replace');
  }

  /**
   * Chooses things (D-I1a): `replace` makes them the whole choice, `add` adds them, `toggle` adds each that was not chosen and takes away each that was (Ctrl and a
   * click). Ids that are not in the document are left out. The last one chosen that is still chosen becomes the one the panel shows.
   */
  pick(items: readonly DrawingPick[], mode: PickMode): void {
    const doc = this.history.doc;
    const real = items.filter((p) => pickExists(doc, p, this.state.activePageIndex));
    let next: DrawingPick[];
    if (mode === 'replace') next = real.filter((p, i) => real.findIndex((q) => samePick(p, q)) === i);
    else {
      next = [...this.state.selection];
      for (const p of real) {
        const at = next.findIndex((q) => samePick(p, q));
        if (at < 0) next.push(p);
        else if (mode === 'toggle') next.splice(at, 1);
      }
    }
    this.set(this.primaryOf(next));
  }

  /** Lets go of everything chosen. */
  clearSelection(): void {
    this.set({ selection: [], selected: null, hatchPart: null, dimension: null, finish: null, annotation: null });
  }

  /** The choice and, from it, the last view, dimension and symbol chosen; a dimension, symbol or table makes the view it is on the panel's. */
  private primaryOf(selection: DrawingPick[]): Pick<DrawingState, 'selection' | 'selected' | 'hatchPart' | 'dimension' | 'finish' | 'annotation'> {
    const doc = this.history.doc;
    const last = (kind: DrawingPick['kind']) => [...selection].reverse().find((p) => p.kind === kind)?.id ?? null;
    const curPage = page(doc, this.state.activePageIndex);
    const tail = selection[selection.length - 1];
    const viewOfTail =
      tail?.kind === 'dimension' ? curPage.dimensions.find((d) => d.id === tail.id)?.view : tail?.kind === 'finish' ? curPage.surfaceFinishes.find((f) => f.id === tail.id)?.view : tail?.kind === 'table' ? curPage.tables.find((x) => x.id === tail.id)?.view : tail?.kind === 'annotation' ? (curPage.annotations ?? []).find((a) => a.id === tail.id)?.view : undefined;
    const selected = tail?.kind === 'view' ? tail.id : (viewOfTail ?? last('view') ?? (selection.length === 0 ? null : this.state.selected));
    return { selection, selected, hatchPart: null, dimension: last('dimension'), finish: last('finish'), annotation: last('annotation') };
  }

  /** The ids of what is chosen, of one kind. */
  chosen(kind: DrawingPick['kind']): Id[] {
    return this.state.selection.filter((p) => p.kind === kind).map((p) => p.id);
  }

  /**
   * Deletes everything chosen, as one step. The dimensions, symbols and tables go first and the views last: a view takes its derived views and what is drawn on
   * them with it, so what is chosen on a view that goes anyway is not asked for twice.
   */
  deleteSelection(): boolean {
    const doc = this.history.doc;
    const curPage = page(doc, this.state.activePageIndex);
    const gone = new Set(this.chosen('view'));
    for (let grew = true; grew; ) {
      grew = false;
      for (const v of curPage.views) if (isDerived(v) && gone.has(v.parent) && !gone.has(v.id)) grew = !!gone.add(v.id);
    }
    const onKept = <T extends { id: Id; view: Id }>(ids: Id[], all: readonly T[]) => ids.filter((id) => !gone.has(all.find((x) => x.id === id)?.view ?? ''));
    const dims = onKept(this.chosen('dimension'), curPage.dimensions);
    const finishes = onKept(this.chosen('finish'), curPage.surfaceFinishes);
    const tables = onKept(this.chosen('table'), curPage.tables);
    const annotations = onKept(this.chosen('annotation'), curPage.annotations ?? []);
    const views = this.chosen('view');
    const commands: DrawingCommand[] = [];
    const cad = this.chosen('cad');
    if (cad.length) commands.push({ type: 'deleteCadEntities', pageIndex: this.state.activePageIndex, ids: cad });
    // the annotations before the views: a datum deleted with the frames that refer to it goes, which deleting its view first would refuse
    if (annotations.length) commands.push({ type: 'deleteAnnotations', annotationIds: annotations });
    if (dims.length) commands.push({ type: 'deleteDimensions', dimensionIds: dims });
    if (finishes.length) commands.push({ type: 'deleteSurfaceFinishes', finishIds: finishes });
    if (tables.length) commands.push({ type: 'deleteTables', tableIds: tables });
    if (views.length) commands.push({ type: 'deleteViews', viewIds: views });
    if (commands.length === 0) return false;
    const ok = this.execute(commands.length === 1 ? commands[0]! : { type: 'batch', commands });
    if (ok) this.clearSelection();
    return ok;
  }

  /**
   * A change worked out for each dimension in `ids` from what it is (null: leave that one alone), as one step. For the limits: the upper limit typed for five
   * dimensions keeps each one's own lower limit.
   */
  setDimensionsEach(ids: readonly Id[], patchOf: (d: Dimension) => DimensionPatch | null): boolean {
    const doc = this.history.doc;
    const allDims = doc.pages.flatMap((p) => p.dimensions);
    const commands = ids.flatMap((id): DrawingCommand[] => {
      const dim = allDims.find((x) => x.id === id);
      const patch = dim ? patchOf(dim) : null;
      return patch ? [{ type: 'setDimension', dimensionId: id, patch }] : [];
    });
    if (commands.length === 0) return false;
    return this.execute(commands.length === 1 ? commands[0]! : { type: 'batch', commands });
  }

  /**
   * 「自動排列尺寸」 (D-I4): the linear dimensions in `ids` stacked outward from their views, the shortest nearest, as one step; no number changes. Returns how
   * many moved.
   */
  arrangeDimensions(ids: readonly Id[]): number {
    const changes = arrangeDimensions(page(this.history.doc, this.state.activePageIndex).dimensions, this.scene().dimensions, new Set(ids));
    if (changes.length === 0) return 0;
    const commands: DrawingCommand[] = changes.map((c) => ({ type: 'setDimension', dimensionId: c.id, patch: c.patch }));
    return this.execute(commands.length === 1 ? commands[0]! : { type: 'batch', commands }) ? changes.length : 0;
  }

  /** 「共線對正」 (D-I4): the dimensions in `ids` on the first one's line, as one step; those that cannot be (another view, way or side) are said. */
  alignCollinear(ids: readonly Id[]): void {
    const { changes, skipped } = alignCollinear(page(this.history.doc, this.state.activePageIndex).dimensions, ids);
    if (changes.length > 0) {
      const commands: DrawingCommand[] = changes.map((c) => ({ type: 'setDimension', dimensionId: c.id, patch: c.patch }));
      this.execute(commands.length === 1 ? commands[0]! : { type: 'batch', commands });
    }
    if (skipped.length > 0) this.host.notify(t('drawingUi.alignSkipped', { n: skipped.length }));
  }

  /** The same change to every dimension in `ids`, as one step: wholly or, if one of them refuses it, not at all. */
  setDimensions(ids: readonly Id[], patch: DimensionPatch): boolean {
    if (ids.length === 0) return false;
    if (ids.length === 1) return this.execute({ type: 'setDimension', dimensionId: ids[0]!, patch });
    return this.execute({ type: 'batch', commands: ids.map((id) => ({ type: 'setDimension', dimensionId: id, patch })) });
  }

  /** Starts or ends a tool of the pointer (Esc, or the tool done). */
  setTool(tool: DrawingTool | null): void {
    // a new kind of tool lets go of what was chosen; the same one asking again (the picks start over) keeps what it has just made
    const changed = tool && this.state.tool?.kind !== tool.kind;
    this.set({ tool, ...(changed ? { dimension: null, finish: null, annotation: null, selection: this.state.selection.filter((p) => p.kind === 'view') } : {}) });
  }

  /** A dimension made on the sheet from elements pointed at and a place pointed at (`planDimension`), as one step: it is chosen when it is there. */
  addDimension(viewId: Id, draft: DimensionDraft): Id | null {
    const doc = this.history.doc;
    const id = new IdAllocator(doc.idCounters, drawingIdsInUse(doc)).take('dim');
    if (!this.execute({ type: 'insertDimensions', dimensions: [{ id, view: viewId, ...draft } as Dimension] })) return null;
    this.set({ dimension: id, selected: viewId, hatchPart: null, selection: [{ kind: 'dimension', id }] });
    return id;
  }

  // ------------------------------------------------------------ the parts the views show

  /** The project path of a view's source. */
  private pathOf(view: DrawingView, views: readonly DrawingView[] = page(this.history.doc, this.state.activePageIndex).views): string | null {
    const source = sourceOf(views, view);
    return source === null ? null : joinPath(this.folder, source);
  }

  /**
   * What the model value a dimension was made from is called in its part (ADR 0293): null when it records none, was pointed elsewhere since, or the part's names are
   * not at hand; `gone` when the part no longer has it.
   */
  dimensionSource(dim: Dimension): { name: string; label?: string } | 'gone' | null {
    if (!sourceHolds(dim)) return null;
    const views = allViews(this.history.doc);
    const view = views.find((v) => v.id === dim.view);
    const path = view ? this.pathOf(view, views) : null;
    const status = path === null ? undefined : this.state.sources.get(path);
    const values = status?.status === 'ok' ? status.info?.values : undefined;
    if (!values) return null;
    return values[dim.source.constraint ? `${dim.source.feature}/${dim.source.constraint}` : dim.source.feature] ?? 'gone';
  }

  /** What the part a view shows needs said in words (ADR 0309); null while the part is not read, or for a view of an assembly or of a flat pattern. */
  calloutsOf(viewId: Id): readonly FeatureCallout[] | null {
    const views = allViews(this.history.doc);
    const view = views.find((v) => v.id === viewId);
    const path = view ? this.pathOf(view, views) : null;
    const status = path === null ? undefined : this.state.sources.get(path);
    return status?.status === 'ok' ? (status.info?.callouts ?? null) : null;
  }

  /** `doc` with the words linked to the part written out as the part says them now: what is drawn, measured and put out (ADR 0309). */
  worded(doc: DrawingDoc): DrawingDoc {
    return withModelWords(doc, (view) => this.calloutsOf(view));
  }

  /** A note as it reads now: one linked to a feature with what the part says of it, any other as it is. */
  noteAsRead(a: Annotation): Annotation {
    if (a.kind !== 'note' || a.modelText === undefined) return a;
    const c = this.calloutsOf(a.view)?.find((x) => x.key === a.modelText);
    const sheet = this.history.doc.pages.find((p) => p.views.some((v) => v.id === a.view))?.sheet;
    return c ? { ...a, text: withLocale(sheet?.language ?? getLocale(), () => calloutText(c)) } : a;
  }

  private loadSources(): void {
    const project = this.project;
    const docViewsAll = allViews(this.history.doc);
    const wanted = new Set(docViewsAll.flatMap((v) => this.pathOf(v, docViewsAll) ?? []));
    // the part of an empty drawing, for its palette
    if (this.initialSource && this.history.doc.pages.every((p) => p.views.length === 0)) wanted.add(joinPath(this.folder, this.initialSource));
    // Nothing to read (an imported 2D CAD drawing, an empty sheet): no project folder is needed, so none is asked for.
    if (wanted.size === 0) return;
    if (!project) {
      // Asked once: after a cancel the question is not repeated on every edit; it comes back when a view needs a part.
      if (this.projectDeclined === wanted.size) return;
      void this.askProject(wanted.size);
      return;
    }
    for (const path of wanted) {
      if (this.state.sources.has(path)) continue;
      this.set({ sources: new Map(this.state.sources).set(path, { status: 'loading' }) });
      this.loadingSources++;
      void buildSource(this.host.api, project, path, { missing: (p) => t('drawing.sourceMissing', { path: p }), assembly: (p) => t('drawing.sourceAssembly', { path: p }), cycle: (p) => t('drawing.sourceCycle', { path: p }), notAssembly: (p) => t('drawing.sourceNotAssembly', { path: p }) })
        .then((status) => {
          if (this.closed) return;
          this.set({ sources: new Map(this.state.sources).set(path, status) });
          this.refreshBoms();
          void this.computeLines();
          void this.computeDimensionData();
        })
        .finally(() => {
          this.loadingSources--;
          this.wakeFitWaiters();
        });
    }
  }

  /** How many parts were wanted when the project-folder question was last cancelled. */
  private projectDeclined = -1;

  private async askProject(wanted = 0): Promise<void> {
    const project = await this.host.projectFolder(t('drawing.askProject'));
    if (!project) { this.projectDeclined = wanted; return; }
    if (this.closed) return;
    this.project = project;
    this.loadSources();
  }

  /** The parts are read again (the window came back): one saved since is built again, and its views redrawn. */
  async refresh(): Promise<void> {
    const project = this.project;
    if (!project || this.closed) return;
    const changed: string[] = [];
    for (const [path, status] of this.state.sources) {
      if (status.status !== 'ok') continue;
      for (const [file, stamp] of status.stamps) {
        try {
          const f = await (await fileIn(project, file)).getFile();
          if (`${f.lastModified}:${f.size}` !== stamp) changed.push(path);
        } catch {
          changed.push(path);
        }
        if (changed.includes(path)) break;
      }
    }
    if (changed.length === 0) return;
    const next = new Map(this.state.sources);
    for (const path of changed) next.delete(path);
    this.set({ sources: next });
    this.loadSources();
  }

  // ------------------------------------------------------------ the lines of the views

  private keyOf(view: DrawingView): string | null {
    const path = this.pathOf(view);
    const s = path === null ? undefined : this.state.sources.get(path);
    return s?.status === 'ok' ? s.key : null;
  }

  /**
   * What the worker is asked for a view: the part, where it looks from and for a section the plane that cuts it. A detail is asked for nothing (it is cut from its
   * parent's lines in the layout); a view whose part is not built or whose chain of parents is broken, nothing yet.
   */
  private requestOf(view: DrawingView): { id: string; featureId?: string; key: string; parts: { part: string; mirrored: boolean; pose: typeof IDENTITY; leaf?: string }[]; anchors: boolean; flat?: boolean; axes: ViewAxes; cut?: SectionCut; shade?: { px: number }; hidden?: DrawingRef[] } | null {
    if (view.kind === 'detail' || view.kind === 'crop') return null;
    const doc = this.history.doc;
    const docViewsAll = allViews(doc);
    const key = this.keyOf(view);
    const pageOfV = doc.pages.find((p) => p.views.some((v) => v.id === view.id)) ?? page(doc, this.state.activePageIndex);
    const axes = axesOf(docViewsAll, pageOfV.sheet.projection, view);
    if (!key || !axes) return null;
    let cut: SectionCut | undefined;
    if (view.kind === 'section' || view.kind === 'sectionLocal') {
      const parent = viewById(docViewsAll, view.parent);
      const parentAxes = parent ? axesOf(docViewsAll, pageOfV.sheet.projection, parent) : null;
      if (!parentAxes) return null;
      cut = sectionCut(parentAxes, view);
    }
    // a shaded view (or one whose details are shaded) asks for its faces' image too, as finely as the largest of them is drawn (ADR 0146)
    const px = this.shadePx(view);
    const shade = px === null ? {} : { shade: { px } };
    // the edges the view hides (B2.2) are part of what its lines are: the lines are asked for again when they change
    const hidden = view.hiddenEdges?.length ? view.hiddenEdges : undefined;
    const hideId = hidden ? `|hide:${JSON.stringify(hidden)}` : '';
    const id = `${key}|${JSON.stringify(axes)}|${cut ? JSON.stringify(cut) : ''}${px === null ? '' : `|shade:${px}`}${hideId}`;
    const assembly = this.assemblyOf(view);
    if (assembly) {
      // the parts of the assembly where they are (a mirror is the file's part reflected); the balloons need to know where each is
      const unmirror = (k: string) => k.slice(0, -mirrorKey('').length);
      const parts = assembly.leaves.map((l) => ({ part: l.mirrored ? unmirror(l.key) : l.key, mirrored: !!l.mirrored, pose: l.pose, leaf: l.id }));
      return { id, key, parts, anchors: true, axes, ...(cut ? { cut } : {}), ...shade, ...(hidden ? { hidden } : {}) };
    }
    // the flat pattern of a sheet metal part: not a projection, so nothing of the folded part can be dimensioned in it (nor shaded: it has no faces to light)
    if (view.kind === undefined || view.kind === 'model') if (view.direction === 'flat') return { id: `${key}|flat`, featureId: `${key}|flat-features`, key, parts: [{ part: key, mirrored: false, pose: IDENTITY }], anchors: false, flat: true, axes };
    return { id, featureId: `${key}|${JSON.stringify(axes)}`, key, parts: [{ part: key, mirrored: false, pose: IDENTITY }], anchors: false, axes, ...(cut ? { cut } : {}), ...shade, ...(hidden ? { hidden } : {}) };
  }

  /**
   * How finely a view's faces are shaded (ADR 0146): `SHADE_SHEET_PX` pixels a millimetre of paper at the largest scale it or a detail of it is drawn at and shaded,
   * so that neither is coarser than the other; null when neither is shaded.
   */
  private shadePx(view: DrawingView): number | null {
    const doc = this.history.doc;
    const shaded = [view, ...allViews(doc).filter((v) => v.kind === 'detail' && v.parent === view.id)].filter((v) => isShaded(displayOf(v)));
    if (shaded.length === 0) return null;
    const most = Math.max(...shaded.map((v) => ratio(scaleOf(doc, v))));
    return Math.round(SHADE_SHEET_PX * most * 100) / 100;
  }

  // ------------------------------------------------------------ the view palette (D-V, ADR 0131)

  /** The source the palette shows: that of the first model view (relative to the drawing). */
  private paletteSource(): string | null {
    const v = allViews(this.history.doc).find((x) => !isDerived(x));
    return v && !isDerived(v) ? v.source : this.initialSource;
  }

  /** The part the next view is of: the first model view's, else the one the drawing was made of. */
  sourceForViews(): string | null {
    return this.paletteSource() ?? this.state.palette?.source ?? null;
  }

  /**
   * 「標準三視圖」 (SolidWorks's Standard 3 View, C16.2): the front, top and right views at once, laid out in the projection of the sheet. On an empty sheet the
   * scale is then chosen to fit, as a new drawing's used to be.
   */
  addStandardViews(): void {
    const source = this.sourceForViews();
    if (!source) return this.host.notify(t('drawing.noSource'), 'error');
    if (page(this.history.doc, this.state.activePageIndex).views.length === 0) this.autoScalePending = true;
    const doc = this.history.doc;
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const views = (['front', 'top', 'right'] as const).map((direction): DrawingView => ({ id: ids.take('view'), name: t(`drawing.view.${direction}`), source, direction }));
    this.execute({ type: 'insertViews', views });
  }

  /** A model view of `source` from `direction` that is not in the document: what the worker is asked for the palette and the previews. */
  private probe(source: string, direction: ViewName): DrawingView {
    return { id: `palette:${direction}`, name: '', source, direction };
  }

  /**
   * The palette's lines (and so the previews of the views placed from it), worked out once per part: the same requests the views make, kept in the same cache, so a
   * view placed from the palette is drawn at once.
   */
  private async ensurePalette(): Promise<void> {
    // with every view deleted the palette keeps the part it showed: that is what the drawing is of, and what the next view is placed from
    const source = this.paletteSource() ?? this.state.palette?.source ?? null;
    if (!source) return;
    const wanted = PALETTE_DIRECTIONS.flatMap((direction) => {
      const r = this.requestOf(this.probe(source, direction));
      return r && !this.cache.has(r.id) ? [r] : [];
    });
    if (wanted.length > 0) {
      const results = await this.host.api.drawingViews(wanted.map((w) => ({ parts: w.parts, axes: w.axes, ...(w.anchors ? { anchors: true } : {}) })));
      if (this.closed) return;
      wanted.forEach((w, i) => {
        const r = results[i]!;
        this.cache.set(w.id, 'error' in r ? { error: r.error } : r.anchors ? { ...r.lines, anchors: r.anchors } : r.lines);
      });
    }
    const lines: Partial<Record<ViewName, ViewLines | null>> = {};
    for (const direction of PALETTE_DIRECTIONS) {
      const r = this.requestOf(this.probe(source, direction));
      const found = r ? this.cache.get(r.id) : undefined;
      lines[direction] = found && !('error' in found) ? found : null;
    }
    const was = this.state.palette;
    if (!was || was.source !== source || PALETTE_DIRECTIONS.some((k) => was.lines[k] !== lines[k])) this.set({ palette: { source, lines } });
  }

  /**
   * The lines of the part seen from these axes, for a preview: those of the palette's view that looks the same way, turned in the sheet to the axes' up (a view
   * projected or cut from the top view looks along a standard direction with the top view's up, which no palette view has). Null when no palette view looks
   * that way.
   */
  linesForAxes(axes: ViewAxes): ViewLines | null {
    const pal = this.state.palette;
    if (!pal) return null;
    for (const direction of PALETTE_DIRECTIONS) {
      const lines = pal.lines[direction];
      const turned = lines ? turnLines(lines, viewVectors(direction), axes) : null;
      if (turned) return turned;
    }
    // a direction no palette view looks along (a slanted section, D-I5): the part projected that way, asked of the worker once and kept with the views' lines;
    // null until it comes, and then the preview is drawn again
    const base = this.requestOf(this.probe(pal.source, 'front'));
    if (!base) return null;
    const id = `${base.key}|${JSON.stringify(axes)}|`;
    const found = this.cache.get(id);
    if (found) return 'error' in found ? null : found;
    if (!this.asked.has(id)) {
      this.asked.add(id);
      void this.host.api.drawingViews([{ parts: base.parts, axes }]).then(([r]) => {
        if (this.closed || !r) return;
        this.cache.set(id, 'error' in r ? { error: r.error } : r.lines);
        if (this.state.palette) this.set({ palette: { ...this.state.palette } });
      });
    }
    return null;
  }

  /** The meshes the turning of axonometric views is previewed with (ADR 0280), by what they show. */
  private readonly previews = new Map<string, Promise<PreviewMesh | null>>();

  /** The mesh of what a view shows, asked of the worker once for each part (or assembly as placed); null when it cannot be made (the view then has no preview). */
  previewMesh(viewId: Id): Promise<PreviewMesh | null> {
    const view = viewById(allViews(this.history.doc), viewId);
    const r = view ? this.requestOf(view) : null;
    if (!r) return Promise.resolve(null);
    const key = JSON.stringify(r.parts);
    let found = this.previews.get(key);
    if (!found) {
      found = this.host.api.drawingPreviewMesh(r.parts).catch((e: unknown) => {
        this.previews.delete(key);
        this.host.notify(t('drawing.computeFailed', { why: e instanceof Error ? e.message : String(e) }), 'error');
        return null;
      });
      this.previews.set(key, found);
    }
    return found;
  }

  /** Whether the lines of a view as the document now has it have been worked out (or refused). */
  isProjected(viewId: Id): boolean {
    const view = viewById(allViews(this.history.doc), viewId);
    const r = view ? this.requestOf(view) : null;
    return !r || this.cache.has(r.id);
  }

  /** The previews of a direction asked of the worker and not yet come (`linesForAxes`). */
  private readonly asked = new Set<string>();

  /** A view from the palette put where the pointer let it go (sheet mm); then projected views of it are offered, as SolidWorks does. */
  placeModelView(source: string, direction: ViewName, at: [number, number]): Id | null {
    const doc = this.history.doc;
    const id = new IdAllocator(doc.idCounters, drawingIdsInUse(doc)).take('view');
    // an isometric is shaded with its edges, as SolidWorks's drawing templates have it (ADR 0146); the others show their hidden lines
    const display = direction === 'isometric' ? { display: 'shadedEdges' as const } : {};
    if (!this.execute({ type: 'insertViews', views: [{ id, name: t(`drawing.view.${direction}`), source, direction, at, ...display }] })) return null;
    this.select(id);
    this.setTool(direction === 'isometric' ? null : { kind: 'project', parent: id });
    return id;
  }

  /**
   * The isometric projected off a corner of `parent` (ADR 0146), placed at `at` (sheet mm): SolidWorks's view dragged off a view on a slant. It stays the parent's,
   * so it turns when the parent does; it is shaded with its edges, as a new isometric is.
   */
  placeCorner(parent: Id, corner: ViewCorner, at: [number, number]): Id | null {
    const doc = this.history.doc;
    if (this.isFlat(parent)) {
      this.host.notify(t('drawing.flatNoDerived'), 'error');
      return null;
    }
    const id = new IdAllocator(doc.idCounters, drawingIdsInUse(doc)).take('view');
    const view: DrawingView = { id, name: t('drawing.view.isoProjected'), kind: 'projected', parent, side: corner, at, display: 'shadedEdges' };
    if (!this.execute({ type: 'insertViews', views: [view] })) return null;
    this.select(id);
    return id;
  }

  /**
   * 「解除對齊」 (ADR 0146): a projected or section view is given the place it is drawn at now, so that it no longer follows its parent's line and can be dragged
   * anywhere; 「預設對齊」 (`setView` with `at: null`) puts it back in line.
   */
  breakAlignment(id: Id): boolean {
    const view = viewById(allViews(this.history.doc), id);
    const placed = this.scene().placed.get(id);
    if (!view || !placed || view.at || (view.kind !== 'projected' && view.kind !== 'section')) return false;
    const done = this.execute({ type: 'setView', viewId: id, patch: { at: [Math.round(placed.at[0] * 100) / 100, Math.round(placed.at[1] * 100) / 100], slide: null } });
    if (done) this.notifyInfo(t('drawingUi.breakAlignmentDone'));
    return done;
  }

  /**
   * 「鎖定」 (B2.1): the view is given the place and the scale it is drawn at now, so that it keeps them. Locked, it no longer follows the arrangement's
   * centring, the sheet's shift or the sheet's (or its parent's) scale, and moving or rescaling it is refused; the dimensions and annotations on it stay
   * editable. 「解鎖」 keeps the place and the scale it had: the lock only stops them from changing.
   */
  lockView(id: Id): boolean {
    const view = viewById(allViews(this.history.doc), id);
    const placed = this.scene().placed.get(id);
    if (!view || !placed || view.locked) return false;
    const done = this.execute({ type: 'setView', viewId: id, patch: { at: [Math.round(placed.at[0] * 100) / 100, Math.round(placed.at[1] * 100) / 100], slide: null, scale: scaleOf(this.history.doc, view), locked: true } });
    if (done) this.notifyInfo(t('drawingUi.viewLockedDone'));
    return done;
  }

  unlockView(id: Id): boolean {
    const view = viewById(allViews(this.history.doc), id);
    if (!view || !view.locked) return false;
    const done = this.execute({ type: 'setView', viewId: id, patch: { locked: null } });
    if (done) this.notifyInfo(t('drawingUi.viewUnlockedDone'));
    return done;
  }

  /**
   * Hides an edge of a view (B2.2): its line is taken out of what the view shows, by the edge's persistent name (in a view of an assembly, `in` says
   * which part's it is), so the part may change and the edge stays hidden as long as the change keeps it. Hiding an edge that is already hidden changes
   * nothing.
   */
  hideEdge(viewId: Id, ref: DrawingRef): boolean {
    const view = viewById(allViews(this.history.doc), viewId);
    if (!view) return false;
    const hidden = view.hiddenEdges ?? [];
    if (hidden.some((h) => h.name === ref.name && (h.in ?? null) === (ref.in ?? null))) return false;
    const done = this.execute({ type: 'setView', viewId, patch: { hiddenEdges: [...hidden, ref] } });
    if (done) this.notifyInfo(t('drawingUi.edgeHidden'));
    return done;
  }

  /** Shows a hidden edge of a view again (B2.2): it is taken out of the view's `hiddenEdges`, and its line comes back. */
  unhideEdge(viewId: Id, name: string, inPart?: string): boolean {
    const view = viewById(allViews(this.history.doc), viewId);
    if (!view?.hiddenEdges) return false;
    const next = view.hiddenEdges.filter((h) => !(h.name === name && (h.in ?? null) === (inPart ?? null)));
    if (next.length === view.hiddenEdges.length) return false;
    const done = this.execute({ type: 'setView', viewId, patch: { hiddenEdges: next.length > 0 ? next : null } });
    if (done) this.notifyInfo(t('drawingUi.edgeShown'));
    return done;
  }

  /** A projected view of `parent` on `side`, slid `slide` mm along its line from where it would be laid out (C16.3). */
  placeProjected(parent: Id, side: ViewSide, slide: number, shift: [number, number] | null = null): Id | null {
    const doc = this.history.doc;
    if (this.isFlat(parent)) {
      this.host.notify(t('drawing.flatNoDerived'), 'error');
      return null;
    }
    const id = new IdAllocator(doc.idCounters, drawingIdsInUse(doc)).take('view');
    const view: DrawingView = { id, name: t('drawing.view.projected'), kind: 'projected', parent, side, ...(Math.abs(slide) > 0.005 ? { slide: Math.round(slide * 100) / 100 } : {}) };
    // with the shift that keeps the other views where they are (the arrangement is centred again when a view is added), as one step
    const insert: DrawingCommand = { type: 'insertViews', views: [view] };
    if (!this.execute(shift ? { type: 'batch', commands: [insert, { type: 'setSheet', sheet: { shift } }] } : insert)) return null;
    this.select(id);
    return id;
  }

  // ------------------------------------------------------------ assemblies as the source of a view (C16.6)

  private assemblyViews = new WeakMap<AssemblyData, AssemblyView>();

  /** The assembly a view shows, when its source is one that has been read. */
  private assemblyData(view: DrawingView): AssemblyData | null {
    const path = this.pathOf(view);
    const s = path === null ? undefined : this.state.sources.get(path);
    return s?.status === 'ok' && s.assembly ? s.assembly : null;
  }

  /** The parts an assembly view is made of: every part of the assembly (and of its patterns and mirrors) that is shown and that counts, where the mates put it. */
  private assemblyOf(view: DrawingView): AssemblyView | null {
    const data = this.assemblyData(view);
    if (!data) return null;
    const known = this.assemblyViews.get(data);
    if (known) return known;
    const base = leavesOf(data.doc, data.trees, (id) => data.solution.poses.get(id) ?? data.doc.components.find((c) => c.id === id)?.placement ?? null, data.solution.inner);
    // a pattern whose axis is an element of a component cannot be placed here: the parts list says it has no instances (it is the same rule for the count and the drawing)
    const made = patternLeavesOf(data.doc, base, (axis) => (axis.kind === 'axis' ? ASSEMBLY_AXES[axis.axis] : null));
    const unmirror = (k: string) => k.slice(0, -mirrorKey('').length);
    const counts = (l: Leaf) => {
      const info = data.parts.get(l.mirrored ? unmirror(l.key) : l.key);
      return !l.hidden && !info?.referenceOnly && !info?.empty;
    };
    const view2: AssemblyView = { leaves: [...base, ...made.leaves].filter(counts), problems: made.problems };
    this.assemblyViews.set(data, view2);
    return view2;
  }

  /** The parts lists and the parts of the views of assemblies (derived: kept in the state so that the scene is made from the state alone). */
  private refreshBoms(): void {
    const boms = new Map<Id, ViewBom>();
    for (const p of this.history.doc.pages) {
      for (const v of p.views) {
        const data = this.assemblyData(v);
        const own = this.assemblyOf(v);
        if (!data || !own) continue;
        const rows = buildBom({
          doc: data.doc,
          trees: data.trees,
          propsOf: (key) => data.parts.get(key)?.properties,
          isReference: (key) => data.parts.get(key)?.referenceOnly === true,
          problems: own.problems,
        }).flat;
        boms.set(v.id, { rows, parts: own.leaves.map((l) => ({ ...(l.file ? { file: l.file } : {}), mirrored: !!l.mirrored })) });
      }
    }
    const same = boms.size === this.state.boms.size && [...boms].every(([id, b]) => JSON.stringify(b) === JSON.stringify(this.state.boms.get(id)));
    if (!same) this.set({ boms });
  }

  /** Whether the view shows an assembly (its parts list and balloons can be had). */
  isAssemblyView(viewId: Id): boolean {
    return this.state.boms.has(viewId);
  }

  /** Asks the worker for the lines of every view whose part is built and whose lines are not known; one request at a time, the newest wanted last. */
  private async computeLines(): Promise<void> {
    if (this.computing) {
      this.computeAgain = true;
      return;
    }
    this.computing = true;
    try {
      do {
        this.computeAgain = false;
        const views = allViews(this.history.doc);
        const wanted = views.flatMap((v) => {
          const r = this.requestOf(v);
          return r && !this.cache.has(r.id) ? [r] : [];
        });
        const unique = [...new Map(wanted.map((w) => [w.id, w])).values()];
        if (unique.length > 0) {
          this.set({ computing: true });
          const results = await this.host.api.drawingViews(unique.map((w) => ({ parts: w.parts, axes: w.axes, ...(w.anchors ? { anchors: true } : {}), ...(w.cut ? { cut: w.cut } : {}), ...(w.flat ? { flat: true } : {}), ...(w.shade ? { shade: w.shade } : {}), ...(w.hidden ? { hiddenEdges: w.hidden } : {}) })));
          if (this.closed) return;
          unique.forEach((w, i) => {
            const r = results[i]!;
            if ('error' in r) return this.cache.set(w.id, { error: r.error });
            // a view whose shading could not be made is drawn with its lines, and that is said
            if (r.shade && 'error' in r.shade) this.host.notify(t('drawing.shadeFailed', { why: r.shade.error }), 'error');
            const shade = r.shade && !('error' in r.shade) ? { shade: r.shade } : {};
            this.cache.set(w.id, { ...r.lines, ...(r.anchors ? { anchors: r.anchors } : {}), ...shade });
          });
        }
        const lines = new Map<Id, ViewLines | null>();
        const problems = new Map<Id, string>();
        for (const p of this.history.doc.pages) {
          for (const v of p.views) {
            const r = this.requestOf(v);
            const found = r ? this.cache.get(r.id) : undefined;
            const path = this.pathOf(v, views);
            const source = path === null ? undefined : this.state.sources.get(path);
            if (isDerived(v) && !axesOf(views, p.sheet.projection, v)) problems.set(v.id, t('drawing.noParent', { id: v.parent }));
            else if (found && 'error' in found) problems.set(v.id, found.error);
            else if (source && (source.status === 'missing' || source.status === 'error')) problems.set(v.id, source.message);
            // a section whose line misses the part cuts nothing: said, not drawn as if it were a section (D-I5)
            else if (v.kind === 'section' && found && sectionMissed(found)) problems.set(v.id, t('drawing.sectionMisses', { label: v.label }));
            lines.set(v.id, found && !('error' in found) ? found : null);
          }
        }
        this.set({ lines, problems, computing: false });
        await this.ensurePalette();
        this.autoScaleWhenReady();
      } while (this.computeAgain && !this.closed);
    } catch (e) {
      this.set({ computing: false });
      this.host.notify(t('drawing.computeFailed', { why: e instanceof Error ? e.message : String(e) }), 'error');
    } finally {
      this.computing = false;
      this.wakeFitWaiters();
    }
  }

  /**
   * What the dimensions need from the worker (C16.4): what each view can be dimensioned from, and what the elements the dimensions point at are. One request at a
   * time, the newest wanted last; each is asked for once per part content.
   */
  private async computeDimensionData(): Promise<void> {
    if (this.featuring) {
      this.featureAgain = true;
      return;
    }
    this.featuring = true;
    try {
      do {
        this.featureAgain = false;
        const doc = this.history.doc;
        const allDocViews = allViews(doc);
        const allDocDims = doc.pages.flatMap((p) => p.dimensions);
        // what the views can be dimensioned from
        const wantedFeatures = allDocViews.flatMap((v) => {
          const r = this.requestOf(v);
          if (!r || !r.featureId || this.featureCache.has(r.featureId)) return [];
          return [{ id: r.featureId, part: r.key, axes: r.axes, ...(r.flat ? { flat: true } : {}) }];
        });
        const uniqueFeatures = [...new Map(wantedFeatures.map((w) => [w.id, w])).values()];
        if (uniqueFeatures.length > 0) {
          const results = await this.host.api.drawingFeatures(uniqueFeatures.map((w) => ({ part: w.part, axes: w.axes, ...(w.flat ? { flat: true } : {}) })));
          if (this.closed) return;
          uniqueFeatures.forEach((w, i) => {
            const r = results[i]!;
            this.featureCache.set(w.id, 'error' in r ? { error: r.error } : { features: r.features, ...(r.edges ? { edges: r.edges } : {}), ...(r.sketchCircles ? { sketchCircles: r.sketchCircles } : {}) });
          });
        }
        // what the elements are
        const need = new Map<string, Map<string, DrawingRef>>();
        const refsOf = (d: Dimension): DrawingRef[] => dimensionRefs(d);
        const factsKey = (part: string, ref: DrawingRef): string => ref.crossing
          ? JSON.stringify([part, ref.kind, ref.name, ref.fingerprint, ref.crossing.edge])
          : `${part}|${ref.kind}|${ref.name}`;
        const keyOfDim = (d: Dimension): string | null => {
          const view = allDocViews.find((v) => v.id === d.view);
          return view && !this.assemblyData(view) ? this.keyOf(view) : null;
        };
        /** The part an element of a view of an assembly is in (D-I2): its leaf, by the reference's `in`, and the part's key as built. */
        const leafOf = (d: Dimension, ref: DrawingRef): { leaf: Leaf; key: string } | null => {
          const view = allDocViews.find((v) => v.id === d.view);
          const p = doc.pages.find((pg) => pg.views.some((v) => v.id === d.view));
          const asm = view && p ? this.assemblyOf(this.ancestor(p.views, view) ?? view) : null;
          const leaf = asm?.leaves.find((l) => l.id === ref.in);
          if (!leaf) return null;
          return { leaf, key: leaf.mirrored ? leaf.key.slice(0, -mirrorKey('').length) : leaf.key };
        };
        for (const d of allDocDims) {
          const key = keyOfDim(d);
          for (const ref of refsOf(d)) {
            if (ref.kind === 'projection') continue;
            // in a view of an assembly the element is its part's, asked of that part
            const part = key ?? (ref.in ? leafOf(d, ref)?.key : null);
            if (!part) continue;
            const id = factsKey(part, ref);
            const request: DrawingRef = { kind: ref.kind, name: ref.name, ...(ref.fingerprint ? { fingerprint: ref.fingerprint } : {}), ...(ref.crossing ? { point: 'intersection', crossing: ref.crossing } : {}) };
            if (!this.elementCache.has(id)) need.set(part, (need.get(part) ?? new Map()).set(id, request));
          }
        }
        // the edges and vertices of the parts of each view of an assembly (D-I2)
        const wantedAsm = allDocViews.flatMap((v) => {
          const asm = this.assemblyOf(v);
          const r = asm && v.kind !== 'detail' ? this.requestOf(v) : null;
          if (!asm || !r || this.featureCache.has(`asm|${r.id}`)) return [];
          const unmirror = (k: string) => k.slice(0, -mirrorKey('').length);
          return [{ id: `asm|${r.id}`, axes: r.axes, parts: asm.leaves.map((l) => ({ part: l.mirrored ? unmirror(l.key) : l.key, mirrored: !!l.mirrored, pose: l.pose, leaf: l.id })) }];
        });
        if (wantedAsm.length > 0) {
          const results = await this.host.api.drawingAssemblyEdges(wantedAsm.map((w) => ({ parts: w.parts, axes: w.axes })));
          if (this.closed) return;
          wantedAsm.forEach((w, i) => {
            const r = results[i]!;
            this.featureCache.set(w.id, 'error' in r ? { error: r.error } : { features: r.features ?? [], edges: r.edges });
          });
        }
        if (need.size > 0) {
          const parts = [...need];
          const results = await this.host.api.drawingElements(parts.map(([part, refs]) => ({ part, refs: [...refs.values()] })));
          if (this.closed) return;
          parts.forEach(([, refs], i) => {
            const r = results[i]!;
            [...refs.keys()].forEach((id, j) => this.elementCache.set(id, 'error' in r ? { error: r.error } : r.elements[j]!));
          });
        }
        // the answers, by view and by dimension
        const features = new Map<Id, ViewFeature[]>();
        const sketchCircles = new Map<Id, DrawingSketchCircle[]>();
        const edges = new Map<Id, ViewEdgeSet>();
        for (const p of doc.pages) {
          for (const v of p.views) {
            const own = v.kind === 'detail' || v.kind === 'crop' ? this.ancestor(allDocViews, v) : v;
            const r = own ? this.requestOf(own) : null;
            const asmFound = own && this.assemblyOf(own) && r ? this.featureCache.get(`asm|${r.id}`) : undefined;
            const found = asmFound ?? (r?.featureId ? this.featureCache.get(r.featureId) : undefined);
            if (found && !('error' in found)) {
              features.set(v.id, found.features);
              if (found.sketchCircles && !asmFound) sketchCircles.set(v.id, found.sketchCircles);
              if (found.edges) edges.set(v.id, found.edges);
            }
          }
        }
        const elements = new Map<Id, ElementsResult>();
        for (const p of doc.pages) {
          for (const d of p.dimensions) {
            const view = p.views.find((v) => v.id === d.view);
            if (view && this.assemblyData(this.ancestor(allDocViews, view) ?? view)) {
              // a view of an assembly (D-I2): each element is its part's, put where the assembly has the part
              const got = refsOf(d).map((ref): ElementFacts | null | { error: string } | undefined => {
                if (ref.kind === 'projection') return null;
                const at = ref.in ? leafOf(d, ref) : null;
                if (!at) return { error: t('drawing.dimNoPart', { name: ref.name }) };
                const facts = this.elementCache.get(factsKey(at.key, ref));
                return facts && !('error' in facts) ? placeElementFacts(facts, placementRows(at.leaf.pose, !!at.leaf.mirrored)) : facts;
              });
              if (got.some((g) => g === undefined)) continue;
              const bad = got.find((g) => g && 'error' in g) as { error: string } | undefined;
              elements.set(d.id, bad ? { error: bad.error } : { elements: got as (ElementFacts | null)[] });
              continue;
            }
            const key = keyOfDim(d);
            if (!key) continue;
            const got = refsOf(d).map((ref) => ref.kind === 'projection' ? null : this.elementCache.get(factsKey(key, ref)));
            if (got.some((g) => g === undefined)) continue;
            const bad = got.find((g) => g && 'error' in g) as { error: string } | undefined;
            elements.set(d.id, bad ? { error: bad.error } : { elements: got as (ElementFacts | null)[] });
          }
        }
        this.set({ features, sketchCircles, edges, elements });
        this.autoScaleWhenReady();
      } while (this.featureAgain && !this.closed);
    } catch (e) {
      this.featuresFailed = true; // a new drawing is still scaled and centred, on what is known
      this.host.notify(t('drawing.computeFailed', { why: e instanceof Error ? e.message : String(e) }), 'error');
      this.autoScaleWhenReady();
    } finally {
      this.featuring = false;
      this.wakeFitWaiters();
    }
  }

  /**
   * A new drawing's 最適比例, once what it measures is all there: the lines of every view, and what each view is dimensioned from (the centre marks of its holes are
   * drawn from that, and they take room). Waiting for the lines only centred it on views without their marks, a millimetre or so off once they came.
   */
  private autoScaleWhenReady(): void {
    if (!this.autoScalePending || this.closed) return;
    const { views } = page(this.history.doc, this.state.activePageIndex);
    const { lines, problems } = this.state;
    if (views.length === 0) return;
    const drawn = views.every((v) => v.kind === 'detail' || v.kind === 'crop' || lines.get(v.id) || problems.has(v.id));
    const known = this.featuresFailed || views.every((v) => {
      if (v.kind === 'detail' || v.kind === 'crop' || problems.has(v.id)) return true;
      const id = this.requestOf(v)?.featureId;
      return !id || this.featureCache.has(id);
    });
    if (!drawn || !known) return;
    this.autoScalePending = false;
    // part of the step that made the views (or of the new drawing), not a step of its own: SolidWorks chooses the scale as the first view is placed (ADR 0147)
    const sheet = this.fitSheet();
    if (sheet) {
      try {
        this.history.amend({ type: 'setSheet', pageIndex: this.state.activePageIndex, sheet });
      } catch (e) {
        this.host.notify(e instanceof CommandError ? e.message : String(e), 'error');
      }
    }
    this.wakeFitWaiters();
  }

  /**
   * Resolves once a new drawing's 最適比例 has come, or once nothing that could bring it is on its way any more (no part being read, no lines or features being
   * asked for: a kernel that failed, or a sheet with no views) — never a wait for something that will not come. A save waits for this, so what it writes is the
   * drawing as it is meant to start, and the 最適比例 does not come after it and leave the drawing changed (ADR 0147).
   */
  fitSettled(): Promise<void> {
    if (this.fitDone()) return Promise.resolve();
    return new Promise((resolve) => this.fitWaiters.push(resolve));
  }

  private fitDone(): boolean {
    return this.closed || !this.autoScalePending || page(this.history.doc, this.state.activePageIndex).views.length === 0 || (!this.computing && !this.featuring && this.loadingSources === 0);
  }

  private wakeFitWaiters(): void {
    if (this.fitWaiters.length === 0 || !this.fitDone()) return;
    const waiting = this.fitWaiters;
    this.fitWaiters = [];
    for (const resolve of waiting) resolve();
  }

  /** The nearest view up the parents that is not a detail or crop (details and crops are measured in their parent's coordinates). */
  private ancestor(views: readonly DrawingView[], view: DrawingView): DrawingView | null {
    let v: DrawingView | undefined = view;
    for (let i = 0; i < 64 && v && (v.kind === 'detail' || v.kind === 'crop'); i++) v = viewById(views, v.parent);
    return v ?? null;
  }

  /** The drawing as a scene (the sheet and every view's lines where they are), kept while the document and what it is drawn from are the same. */
  scene(pageIndex: number = this.state.activePageIndex): { scene: Scene; placed: Map<Id, PlacedView>; dimensions: Map<Id, DimensionOutcome>; tables: Map<Id, HoleRow[]> } {
    const pIndex = Math.max(0, Math.min(this.state.doc.pages.length - 1, pageIndex));
    const c = this.sceneCache;
    if (c && c.pageIndex === pIndex && c.doc === this.state.doc && c.lines === this.state.lines && c.elements === this.state.elements && c.features === this.state.features && c.boms === this.state.boms && c.edges === this.state.edges && c.sources === this.state.sources) return c.value;
    // the annotations fastened to the model are drawn where the model has their elements now (D-I2)
    const targetPage = page(this.state.doc, pIndex);
    const { annotations, lost } = attachedAnnotations(targetPage.annotations ?? [], this.viewsSeen(pIndex));
    const singleDoc = this.worded(drawingPageForOutput(this.state.doc, pageIndex, { ...targetPage, annotations }));
    const value = buildScene(singleDoc, this.state.lines, this.state.elements, this.state.features, this.state.boms);
    this.lostCache = lost;
    this.sceneCache = { pageIndex: pIndex, doc: this.state.doc, lines: this.state.lines, elements: this.state.elements, features: this.state.features, boms: this.state.boms, edges: this.state.edges, sources: this.state.sources, value };
    return value;
  }

  private lostCache = new Set<Id>();

  /** The annotations whose fastened element is not in the model any more (they are drawn where they were last). */
  attachmentsLost(): ReadonlySet<Id> {
    this.scene();
    return this.lostCache;
  }

  /** What each view shows of the model's edges and vertices, and its features (D-I2): what the attachments are worked out from. */
  viewsSeen(pageIndex: number = this.state.activePageIndex): Map<Id, { seen: VisibleElements; features: ViewFeature[] }> {
    const pIndex = Math.max(0, Math.min(this.state.doc.pages.length - 1, pageIndex));
    const targetPage = page(this.state.doc, pIndex);
    const singleDoc = drawingPageForOutput(this.state.doc, pageIndex, targetPage);
    const lines = resolveLines(singleDoc, this.state.lines);
    return new Map(targetPage.views.map((v) => [v.id, { seen: visibleElements(lines.get(v.id), this.state.edges.get(v.id), this.state.features.get(v.id) ?? []), features: this.state.features.get(v.id) ?? [] }]));
  }

  // ------------------------------------------------------------ editing

  setSheet(sheet: Extract<DrawingCommand, { type: 'setSheet' }>['sheet']): void {
    this.execute({ type: 'setSheet', sheet });
  }

  setTitle(field: TitleField, value: string): void {
    const { doc, activePageIndex } = this.state;
    const current = (field === 'revision' ? currentDrawingRevision(doc) : undefined) ?? page(doc, activePageIndex).title[field] ?? '';
    if (current !== value.trim()) this.execute({ type: 'setTitle', field, value });
  }

  /** Views of the part the first view shows (or `source`, relative to the drawing), from these directions. */
  addViews(directions: readonly ViewName[], source?: string): void {
    const doc = this.history.doc;
    const from = source ?? [...page(doc, this.state.activePageIndex).views, ...allViews(doc)].flatMap((v) => (isDerived(v) ? [] : [v.source]))[0] ?? this.initialSource ?? undefined;
    if (!from) return this.host.notify(t('drawing.noSource'), 'error');
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const views = directions.map((direction): DrawingView => ({ id: ids.take('view'), name: t(`drawing.view.${direction}`), source: from, direction }));
    if (this.execute({ type: 'insertViews', views })) this.select(views[0]?.id ?? null);
  }

  /** Whether a view is the flat pattern of a part (S-1): the folded part is not seen in it, so views projected or cut from it would show nothing true. */
  private isFlat(id: Id): boolean {
    const v = viewById(allViews(this.history.doc), id);
    return !!v && (v.kind === undefined || v.kind === 'model') && v.direction === 'flat';
  }

  /** A view projected from `parent` onto one of its sides (C16.3). */
  addProjected(parent: Id, side: ViewSide): void {
    const doc = this.history.doc;
    if (this.isFlat(parent)) return this.host.notify(t('drawing.flatNoDerived'), 'error');
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const id = ids.take('view');
    if (this.execute({ type: 'insertViews', views: [{ id, name: t('drawing.view.projected'), kind: 'projected', parent, side }] })) this.select(id);
  }

  /** A section of `parent` cut along a line in the parent's coordinates (C16.3; slanted, stepped or `aligned`, D-I5); the letter is the next free one. */
  addSection(parent: Id, line: SectionDrawingView['line'], at?: [number, number], options: { flip?: boolean; slide?: number; shift?: [number, number] | null; aligned?: boolean } = {}): void {
    const doc = this.history.doc;
    if (this.isFlat(parent)) return this.host.notify(t('drawing.flatNoDerived'), 'error');
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const id = ids.take('view');
    const label = this.nextLabel();
    const slide = !at && options.slide !== undefined && Math.abs(options.slide) > 0.005 ? { slide: Math.round(options.slide * 100) / 100 } : {};
    const insert: DrawingCommand = { type: 'insertViews', views: [{ id, name: t('drawing.view.section', { label }), kind: 'section', parent, line, label, ...(options.flip ? { flip: true } : {}), ...(options.aligned ? { aligned: true } : {}), ...slide, ...(at ? { at } : {}) }] };
    const shift = !at && options.shift ? options.shift : null;
    if (this.execute(shift ? { type: 'batch', commands: [insert, { type: 'setSheet', sheet: { shift } }] } : insert)) this.select(id);
  }

  /** A local (partial) section of `parent` inside `outline` (closed polyline in the parent's view coordinates) cut to `depth` mm. */
  addLocalSection(parent: Id, outline: LocalSectionDrawingView['outline'], depth: number, at?: [number, number]): void {
    const doc = this.history.doc;
    if (this.isFlat(parent)) return this.host.notify(t('drawing.flatNoDerived'), 'error');
    const docViewsAll = allViews(doc);
    const p = viewById(docViewsAll, parent);
    const parentAxes = p ? axesOf(docViewsAll, this.pageOf(parent).sheet.projection, p) : null;
    if (!parentAxes) return;
    sectionCut(parentAxes, {
      id: '',
      kind: 'sectionLocal',
      name: '',
      parent,
      outline,
      depth,
      label: '',
    } as unknown as LocalSectionDrawingView);
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const id = ids.take('view');
    const label = this.nextLabel();
    const insert: DrawingCommand = {
      type: 'insertViews',
      views: [{ id, name: t('drawing.view.section', { label }), kind: 'sectionLocal', parent, outline, depth, label, ...(at ? { at } : {}) }],
    };
    if (this.execute(insert)) this.select(id);
  }

  /** A cropped view (B2.7) of `parent`: what the parent shows inside `outline` (a closed outline in the parent's view coordinates), set out as a view of its own. Its parent must be a local (partial) section. */
  addCrop(parent: Id, outline: ClosedOutline, at?: [number, number]): void {
    const doc = this.history.doc;
    const p = viewById(allViews(doc), parent);
    if (!p || p.kind !== 'sectionLocal') return this.host.notify(t('drawing.cropNeedsLocalSection'), 'error');
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const id = ids.take('view');
    if (this.execute({ type: 'insertViews', views: [{ id, name: t('drawing.view.crop'), kind: 'crop', parent, outline, ...(at ? { at } : {}) }] })) this.select(id);
  }

  /**
   * An auxiliary view (B2.7) of `parent`: the model seen square to the fold line `line` (two points in the parent's view coordinates), so that a slanted face is
   * shown true size. Nothing is cut — the material is all there. It is placed on the fold line's side as a section is (unless `at` says where); the letter is the
   * next free one.
   */
  addAuxiliary(parent: Id, line: AuxiliaryDrawingView['line'], at?: [number, number], options: { flip?: boolean; slide?: number; shift?: [number, number] | null } = {}): void {
    const doc = this.history.doc;
    if (this.isFlat(parent)) return this.host.notify(t('drawing.flatNoDerived'), 'error');
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const id = ids.take('view');
    const label = this.nextLabel();
    const slide = !at && options.slide !== undefined && Math.abs(options.slide) > 0.005 ? { slide: Math.round(options.slide * 100) / 100 } : {};
    const insert: DrawingCommand = { type: 'insertViews', views: [{ id, name: t('drawing.view.auxiliary', { label }), kind: 'auxiliary', parent, line, label, ...(options.flip ? { flip: true } : {}), ...slide, ...(at ? { at } : {}) }] };
    const shift = !at && options.shift ? options.shift : null;
    if (this.execute(shift ? { type: 'batch', commands: [insert, { type: 'setSheet', sheet: { shift } }] } : insert)) this.select(id);
  }

  /** The letter the next section or detail will have. */
  peekLabel(): string {
    return this.nextLabel();
  }

  /** A detail of `parent` in a circle (C16.3), at twice the scale the parent is drawn at, rounded up to a standard scale. */
  addDetail(parent: Id, centre: [number, number], radius: number, at?: [number, number]): void {
    const doc = this.history.doc;
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const id = ids.take('view');
    const label = this.nextLabel();
    const on = this.pageOf(parent);
    const p = viewById(on.views, parent);
    const base = p ? scaleOf(drawingPageForOutput(doc, doc.pages.indexOf(on)), p) : on.sheet.scale;
    const scale = STANDARD_SCALES.slice().reverse().find((s) => ratio(s) >= 2 * ratio(base)) ?? STANDARD_SCALES[0]!;
    if (this.execute({ type: 'insertViews', views: [{ id, name: t('drawing.view.detail', { label }), kind: 'detail', parent, centre, radius, label, scale, ...(at ? { at } : {}) }] })) this.select(id);
  }

  /** The first capital letter no section or detail of the drawing has yet, on any page. */
  private nextLabel(): string {
    const used = new Set(allViews(this.history.doc).flatMap((v) => (v.kind === 'section' || v.kind === 'detail' ? [v.label] : [])));
    for (let i = 0; i < 26; i++) {
      const c = String.fromCharCode(65 + i);
      if (!used.has(c)) return c;
    }
    return 'A';
  }

  // ------------------------------------------------------------ dimensions (C16.4)

  /** What a view can be dimensioned from (a detail: what its parent can), or null while it is not known. */
  featuresOf(viewId: Id): ViewFeature[] | null {
    return this.state.features.get(viewId) ?? null;
  }

  /**
   * Every dimension of the view that asks for (overall size, holes, where the holes are), added in one step; the ones it already has, and those another view of the model has, are not made again. With the
   * callouts, also the words no dimension says (ADR 0309): linked to a dimension of the view, or a note with a leader to the feature. Returns how many
   * dimensions were added; what was added, and what this view cannot show, is said to the user.
   */
  autoDimension(viewId: Id, options: AutoDimensionOptions): number {
    const features = this.featuresOf(viewId);
    if (!features) {
      this.host.notify(t('drawing.featuresPending'), 'error');
      return 0;
    }
    const doc = this.history.doc;
    const same = sameDrawingRef;
    const pageIndex = Math.max(0, doc.pages.findIndex((p) => p.views.some((v) => v.id === viewId)));
    const have = page(doc, pageIndex).dimensions.filter((d) => d.view === viewId);
    // a pitch circle diameter names one hole but does not say its size, so it does not stand for that hole's diameter (ADR 0279)
    const said = have.filter((h) => !(h.kind === 'diameter' && h.pitch));
    const isNew = (d: ReturnType<typeof autoDimensions>[number]) =>
      !said.some(
        (h) =>
          (h.kind === d.kind || ((h.kind === 'diameter' || h.kind === 'radius') && (d.kind === 'diameter' || d.kind === 'radius'))) &&
          (h.kind === 'linear' && d.kind === 'linear'
            ? h.orientation === d.orientation && same(h.a, d.a) && same(h.b, d.b)
            : h.kind === 'ordinate' && d.kind === 'ordinate'
              ? h.axis === d.axis && same(h.origin, d.origin)
              : (h.kind === 'diameter' || h.kind === 'radius') && (d.kind === 'diameter' || d.kind === 'radius') && same(h.ref, d.ref)),
      );
    const { drafts, repeats } = this.notElsewhere(viewId, features, autoDimensions(features, options).filter(isNew));
    // the offsets continue outside the dimension lines the view has already
    const taken = (o: DimensionOrientation, sign: number) => have.filter((h) => h.kind === 'linear' && h.orientation === o && Math.sign(h.offset) === sign).length;
    const stacked = { horizontal: taken('horizontal', -1), vertical: taken('vertical', 1) };
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const dimensions = drafts.map((d): Dimension => {
      const shifted = d.kind === 'linear' && d.orientation !== 'aligned' ? { ...d, offset: d.offset + Math.sign(d.offset) * stacked[d.orientation] * OFFSET_STEP } : d;
      return { ...shifted, id: ids.take('dim'), view: viewId } as Dimension;
    });
    const words = options.callouts ? this.wordsFor(viewId, pageIndex, dimensions, ids) : { commands: [], added: 0, elsewhere: 0 };
    const commands: DrawingCommand[] = [...(dimensions.length ? [{ type: 'insertDimensions' as const, pageIndex, dimensions }] : []), ...words.commands];
    if (commands.length > 0 && !this.execute(commands.length === 1 ? commands[0]! : { type: 'batch', commands })) return 0;
    // one notice for all of it: a second would take the place of the first
    this.host.notify(
      [
        ...(dimensions.length > 0 ? [t('drawingUi.dimAdded', { n: dimensions.length })] : words.added === 0 && repeats === 0 ? [t('drawingUi.dimNothingNew')] : []),
        ...(repeats > 0 ? [t('drawingUi.dimElsewhere', { n: repeats })] : []),
        ...(words.added > 0 ? [t('drawingUi.modelWordsAdded', { n: words.added })] : []),
        ...(words.elsewhere > 0 ? [t('drawingUi.modelWordsElsewhere', { n: words.elsewhere })] : []),
      ].join(t('drawingUi.noticeJoin')),
    );
    return dimensions.length;
  }

  /** Which model a view shows: the same file, and the flat pattern apart from the folded part, which is another shape. */
  private modelOf(views: readonly DrawingView[], v: DrawingView): string {
    let root: DrawingView | undefined = v;
    for (let i = 0; root && isDerived(root) && i < 64; i++) root = viewById(views, root.parent);
    return `${sourceOf(views, v)}|${!!root && this.isFlat(root.id)}`;
  }

  /** `drafts` without what another view of the same model says already, on any page (ADR 0310). */
  private notElsewhere(viewId: Id, features: readonly ViewFeature[], drafts: DimensionDraft[]): { drafts: DimensionDraft[]; repeats: number } {
    const doc = this.history.doc;
    const views = allViews(doc);
    const target = viewById(views, viewId);
    if (!target) return { drafts, repeats: 0 };
    const own = this.modelOf(views, target);
    const seen = doc.pages.flatMap((p) =>
      p.views.flatMap((v) => {
        const axes = v.id === viewId || this.modelOf(views, v) === own ? axesOf(views, p.sheet.projection, v) : null;
        return axes ? [{ viewId: v.id, axes, features: v.id === viewId ? features : (this.featuresOf(v.id) ?? []) }] : [];
      }),
    );
    const here = seen.find((v) => v.viewId === viewId);
    return here ? withoutRepeats(drafts, here, seen, doc.pages.flatMap((p) => p.dimensions), this.state.elements) : { drafts, repeats: 0 };
  }

  private repeatsCache: { doc: DrawingDoc; features: DrawingState['features']; elements: DrawingState['elements']; lines: DrawingState['lines']; sources: DrawingState['sources']; value: DrawingRepeats } | null = null;

  /** 「重複的尺寸」 (ADR 0322): the dimensions of every page that say what another of the same model says, with what each reads and where it is. Nothing is changed. */
  repeats(): DrawingRepeats {
    const { doc, features, elements, lines, sources } = this.state;
    const c = this.repeatsCache;
    if (c && c.doc === doc && c.features === features && c.elements === elements && c.lines === lines && c.sources === sources) return c.value;
    const views = allViews(doc);
    const models = new Map<string, ViewOfModel[]>();
    for (const p of doc.pages)
      for (const v of p.views) {
        const axes = axesOf(views, p.sheet.projection, v);
        const key = this.modelOf(views, v);
        if (axes) models.set(key, [...(models.get(key) ?? []), { viewId: v.id, axes, features: features.get(v.id) ?? [] }]);
      }
    const written = doc.pages.flatMap((p) => p.dimensions);
    const { groups, lost } = repeatedDimensions([...models.values()], written, elements);
    const wanted = new Set(groups.flatMap((g) => g.members.map((m) => m.id)));
    // what each reads, from the page it is on; the page shown keeps the drawing that was made of it
    const shown = { scene: this.sceneCache, lost: this.lostCache };
    const place = new Map<Id, Pick<RepeatRow, 'pageIndex' | 'view' | 'text'>>();
    doc.pages.forEach((p, pageIndex) => {
      const mine = p.dimensions.filter((d) => wanted.has(d.id));
      if (mine.length === 0) return;
      const { dimensions } = this.scene(pageIndex);
      for (const d of mine) {
        const o = dimensions.get(d.id);
        place.set(d.id, { pageIndex, view: p.views.find((v) => v.id === d.view)?.name ?? '', text: o && !('error' in o) ? o.text : t(`drawingUi.tree.dimKind.${d.kind}`) });
      }
    });
    this.sceneCache = shown.scene;
    this.lostCache = shown.lost;
    const dimensioned = new Set(written.map((d) => d.view));
    const value: DrawingRepeats = {
      groups: groups.map((g) => ({ differ: g.differ, rows: g.members.map((m) => ({ ...m, ...place.get(m.id)! })) })),
      lost,
      // a view whose part is not read, or what a dimension points at not known: a repeat there would not be found
      incomplete: [...dimensioned].some((id) => !features.has(id)) || written.some((d) => !elements.has(d.id)),
    };
    this.repeatsCache = { doc, features, elements, lines, sources, value };
    return value;
  }

  showRepeats(shown: boolean): void {
    this.set({ repeatsShown: shown });
  }

  /** Shows a dimension where it is: its page brought forward, the sheet in sight as a whole, and the dimension chosen. */
  goToDimension(id: Id): void {
    const pageIndex = this.history.doc.pages.findIndex((p) => p.dimensions.some((d) => d.id === id));
    if (pageIndex < 0) return;
    this.setActivePage(pageIndex);
    this.setTool(null);
    this.selectDimension(id);
    this.set({ fitRequest: this.state.fitRequest + 1 });
  }

  /** Deletes the dimensions ticked in the list of repeats, on whichever pages, as one step. Refused, and nothing deleted, when what one says would be nowhere any more. */
  deleteRepeats(ids: readonly Id[]): boolean {
    if (ids.length === 0) return false;
    if (this.repeats().lost(ids).length > 0) {
      this.host.notify(t('drawingUi.repeats.lost'), 'error');
      return false;
    }
    const commands = this.history.doc.pages.flatMap((p, pageIndex): DrawingCommand[] => {
      const dimensionIds = p.dimensions.filter((d) => ids.includes(d.id)).map((d) => d.id);
      return dimensionIds.length > 0 ? [{ type: 'deleteDimensions', pageIndex, dimensionIds }] : [];
    });
    if (commands.length === 0 || !this.execute(commands.length === 1 ? commands[0]! : { type: 'batch', commands })) return false;
    this.host.notify(t('drawingUi.repeats.deleted', { n: ids.length }));
    return true;
  }

  /**
   * The commands that make the drawing say the callouts of the view's part that no page says yet (ADR 0309): after a diameter or radius of this view (`added` are
   * those just made), else as a note pointing at the feature. One this view does not show is counted in `elsewhere`; one of no face is a general note.
   */
  private wordsFor(viewId: Id, pageIndex: number, added: readonly Dimension[], ids: IdAllocator): { commands: DrawingCommand[]; added: number; elsewhere: number } {
    const none = { commands: [], added: 0, elsewhere: 0 };
    const callouts = this.calloutsOf(viewId);
    const features = this.featuresOf(viewId);
    if (!callouts?.length || !features) return none;
    const commands: DrawingCommand[] = [];
    let trial = this.history.doc;
    // tried on copies: what is put in a document is frozen with it, and the dimensions here are still to be changed in the batch that adds them
    const run = (cmd: DrawingCommand) => {
      trial = applyDrawingCommand(trial, structuredClone(cmd));
    };
    if (added.length) run({ type: 'insertDimensions', pageIndex, dimensions: [...added] });
    let elsewhere = 0;
    for (const c of callouts) {
      if (unsaidCallouts(this.worded(trial), [c]).length === 0) continue;
      const pg = page(trial, pageIndex);
      const text = withLocale(pg.sheet.language ?? getLocale(), () => calloutText(c));
      const host = pg.dimensions.find((d) => d.view === viewId && hostsCallout(d, c));
      let cmd: DrawingCommand | null;
      if (host) cmd = { type: 'setDimension', pageIndex, dimensionId: host.id, patch: { modelWords: [...(host.modelWords ?? []), { key: c.key, text }] } } as DrawingCommand;
      else cmd = this.noteFor(trial, viewId, pageIndex, c, text, () => ids.take('ann'));
      if (!cmd) {
        elsewhere++;
        continue;
      }
      run(cmd);
      commands.push(cmd);
    }
    return { commands, added: commands.length, elsewhere };
  }

  /** A note of a callout pointing at the feature where the view shows it, in the place that leaves the sheet least cluttered; null where the view does not show it. */
  private noteFor(doc: DrawingDoc, viewId: Id, pageIndex: number, c: FeatureCallout, text: string, id: () => Id): DrawingCommand | null {
    const features = this.featuresOf(viewId) ?? [];
    const single = drawingPageForOutput(doc, pageIndex);
    // the dimensions just made are not known to the worker yet: what they point at is read from the view's features, as for the preview of a dimension, so that the
    // note stays clear of them too
    const views = allViews(doc);
    const view = views.find((v) => v.id === viewId);
    const axes = view && axesOf(views, page(doc, pageIndex).sheet.projection, view);
    const elements = new Map(this.state.elements);
    if (axes)
      for (const x of page(doc, pageIndex).dimensions) {
        if (x.view !== viewId || elements.has(x.id)) continue;
        elements.set(x.id, { elements: dimensionRefs(x).map((ref) => seenAs(features.find((y) => sameDrawingRef(y.ref, ref) && y.type !== 'centre'), axes)) });
      }
    const drawnWith = (next: DrawingDoc) => buildScene(this.worded(drawingPageForOutput(next, pageIndex)), this.state.lines, elements, this.state.features, this.state.boms);
    const placed = drawnWith(doc).placed.get(viewId);
    if (!placed) return null;
    const r2 = (p: readonly [number, number]): [number, number] => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100];
    const annId = id();
    const insert = (note: Omit<Extract<Annotation, { kind: 'note' }>, 'id' | 'view' | 'kind' | 'text' | 'modelText'>): DrawingCommand => ({
      type: 'insertAnnotations',
      pageIndex,
      annotations: [{ id: annId, view: viewId, kind: 'note', text, modelText: c.key, ...note }],
    });
    if (c.hosts.length === 0) {
      const area = drawingSheetMetrics(single).area;
      const rows = (page(doc, pageIndex).annotations ?? []).filter((a) => a.kind === 'note' && !a.leader).length;
      return insert({ at: r2(toView(placed, [area.x + 2, area.y + 2 + rows * 6])) });
    }
    const feature = c.hosts.flatMap((name) => features.find((f) => f.ref.name === name && noteSpots(f, null).length > 0) ?? [])[0];
    if (!feature) return null;
    const frame = drawingSheetMetrics(single).frame;
    const skip = sheetItems(single).length;
    const viewOfDimension = new Map(page(doc, pageIndex).dimensions.map((x) => [x.id, x.view]));
    let best: { cmd: DrawingCommand; score: number } | null = null;
    for (const reach of NOTE_REACHES)
      for (const spot of noteSpots(feature, resolveLines(single, this.state.lines).get(viewId)?.box)) {
        // fastened to a hole or a boss seen as a circle, the leader follows its middle (`attachedAnnotations`): pointed there from the start
        const on = feature.type === 'circle' ? feature.centre : spot.on;
        const cmd = insert({ at: r2(noteAway(spot, reach, placed.scale)), leader: r2(on), ...(feature.type === 'circle' ? { attach: { ref: feature.ref, u: 0.5 } } : {}) });
        const items = drawnWith(applyDrawingCommand(doc, cmd)).scene.items.slice(skip);
        const box = itemsBounds(items);
        const outside = box !== null && (box.x0 < frame.x || box.y0 < frame.y || box.x1 > frame.x + frame.w || box.y1 > frame.y + frame.h);
        const score = clutterOf(items, TEXT_CLEARANCE, viewOfDimension).count + textsOnPart(items, annId) + (outside ? 100 : 0);
        if (!best || score < best.score) best = { cmd, score };
        if (score === 0) return cmd;
      }
    return best?.cmd ?? null;
  }

  /** A dimension between two elements of the view (planes, circles, …), the next line out on its side. */
  addLinear(viewId: Id, a: Ref, b: Ref, orientation: DimensionOrientation): void {
    const doc = this.history.doc;
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const sign = orientation === 'horizontal' ? -1 : 1;
    const n = this.pageOf(viewId).dimensions.filter((d) => d.view === viewId && d.kind === 'linear' && d.orientation === orientation && Math.sign(d.offset) === sign).length;
    const id = ids.take('dim');
    this.execute({ type: 'insertDimensions', dimensions: [{ id, view: viewId, kind: 'linear', a, b, orientation, offset: sign * (FIRST_OFFSET + n * OFFSET_STEP) }] });
  }

  /** The angle between two elements seen as lines in the view (planes edge-on, slanted ones too). */
  addAngle(viewId: Id, a: Ref, b: Ref): void {
    const doc = this.history.doc;
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    const n = this.pageOf(viewId).dimensions.filter((d) => d.view === viewId && d.kind === 'angle').length;
    this.execute({ type: 'insertDimensions', dimensions: [{ id: ids.take('dim'), view: viewId, kind: 'angle', a, b, arc: FIRST_ARC + n * OFFSET_STEP }] });
  }

  /** The diameter or radius of a circle of the view. */
  addRound(viewId: Id, kind: 'diameter' | 'radius', ref: Ref, angle = 45): void {
    const doc = this.history.doc;
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    this.execute({ type: 'insertDimensions', dimensions: [{ id: ids.take('dim'), view: viewId, kind, ref, angle }] });
  }

  /**
   * The pitch circle diameter of the bolt circle `ref` is a hole of (ADR 0279). The holes' own diameter stays a dimension of its own. The prefix is what tells
   * the two apart on the sheet; it is an ordinary prefix the user can change.
   */
  addPitch(viewId: Id, ref: Ref, angle = 45): void {
    const doc = this.history.doc;
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    this.execute({ type: 'insertDimensions', dimensions: [{ id: ids.take('dim'), view: viewId, kind: 'diameter', ref, angle, pitch: true, prefix: 'PCD ' }] });
  }

  /** A model-linked specification leader on a side-view cylindrical surface. */
  addThreadLeader(viewId: Id, ref: Ref): void {
    const doc = this.history.doc;
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    this.execute({ type: 'insertDimensions', dimensions: [{ id: ids.take('dim'), view: viewId,
      kind: 'diameter', ref, angle: 45, leader: 15, callout: true, threadLeader: true }] });
  }

  setDimension(id: Id, patch: DimensionPatch): void {
    this.execute({ type: 'setDimension', dimensionId: id, patch });
  }

  deleteDimensions(ids: Id[]): void {
    if (ids.length > 0) this.execute({ type: 'deleteDimensions', dimensionIds: ids });
  }

  // ------------------------------------------------------------ surface finishes (C16.5)

  /** The surface finishes of the view, in the order they are in the document. */
  surfaceFinishesOf(viewId: Id): SurfaceFinish[] {
    return this.pageOf(viewId).surfaceFinishes.filter((f) => f.view === viewId);
  }

  /** A surface finish (C16.5, ISO 1302) whose symbol's point is at a point of the view's coordinates (full size); it is chosen when it is there. */
  addSurfaceFinish(viewId: Id, at: [number, number]): Id | null {
    const doc = this.history.doc;
    const id = new IdAllocator(doc.idCounters, drawingIdsInUse(doc)).take('fin');
    if (!this.execute({ type: 'insertSurfaceFinishes', finishes: [{ id, view: viewId, at }] })) return null;
    this.set({ finish: id, selected: viewId, hatchPart: null, selection: [{ kind: 'finish', id }] });
    return id;
  }

  setSurfaceFinish(id: Id, patch: SurfaceFinishPatch): void {
    this.execute({ type: 'setSurfaceFinish', finishId: id, patch });
  }

  deleteSurfaceFinishes(ids: Id[]): void {
    if (ids.length > 0) this.execute({ type: 'deleteSurfaceFinishes', finishIds: ids });
  }

  // ------------------------------------------------------------ annotations (D-I3, ADR 0132)

  /** The annotations of the view, in the order they are in the document. */
  annotationsOf(viewId: Id): Annotation[] {
    return (this.pageOf(viewId).annotations ?? []).filter((a) => a.view === viewId);
  }

  /** The first letter no datum of the drawing has (ISO 5459: not I, O or Q). */
  nextDatumLabel(): string {
    const used = new Set(this.history.doc.pages.flatMap((p) => p.annotations ?? []).flatMap((a) => (a.kind === 'datum' ? [a.label] : [])));
    for (let i = 0; i < 26; i++) {
      const c = String.fromCharCode(65 + i);
      if (!'IOQ'.includes(c) && !used.has(c)) return c;
    }
    for (let i = 0; i < 26; i++) for (let j = 0; j < 26; j++) {
      const c = String.fromCharCode(65 + i) + String.fromCharCode(65 + j);
      if (DATUM_LABEL.test(c) && !used.has(c)) return c;
    }
    return 'A';
  }

  /** An annotation made with a tool (the id is the next free one); it is chosen when it is there. */
  addAnnotation(a: DistributiveOmit<Annotation, 'id'>): Id | null {
    const doc = this.history.doc;
    const id = new IdAllocator(doc.idCounters, drawingIdsInUse(doc)).take('ann');
    if (!this.execute({ type: 'insertAnnotations', annotations: [{ ...a, id } as Annotation] })) return null;
    this.pick([{ kind: 'annotation', id }], 'replace');
    return id;
  }

  setAnnotation(id: Id, patch: AnnotationPatch): boolean {
    return this.execute({ type: 'setAnnotation', annotationId: id, patch });
  }

  deleteAnnotations(ids: Id[]): void {
    if (ids.length > 0) this.execute({ type: 'deleteAnnotations', annotationIds: ids });
  }

  // ------------------------------------------------------------ tables (C16.6)

  /** A hole table for the view; the next free id. */
  addHoleTable(viewId: Id): void {
    const doc = this.history.doc;
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    this.execute({ type: 'insertTables', tables: [{ id: ids.take('tbl'), kind: 'holes', view: viewId }] });
  }

  /** A parts list for the view of an assembly, with the balloons by its parts. */
  addBomTable(viewId: Id): void {
    const doc = this.history.doc;
    const ids = new IdAllocator(doc.idCounters, drawingIdsInUse(doc));
    this.execute({ type: 'insertTables', tables: [{ id: ids.take('tbl'), kind: 'bom', view: viewId, balloons: true }] });
  }

  setTable(id: Id, patch: Extract<DrawingCommand, { type: 'setTable' }>['patch']): void {
    this.execute({ type: 'setTable', tableId: id, patch });
  }

  deleteTables(ids: Id[]): void {
    if (ids.length > 0) this.execute({ type: 'deleteTables', tableIds: ids });
  }

  /** A message for the user (the panel's own: nothing went wrong). */
  notifyInfo(text: string): void {
    this.host.notify(text);
  }

  deleteViews(ids: Id[]): void {
    if (ids.length > 0) this.execute({ type: 'deleteViews', viewIds: ids });
  }

  setView(id: Id, patch: Extract<DrawingCommand, { type: 'setView' }>['patch']): void {
    this.execute({ type: 'setView', viewId: id, patch });
  }

  /** 「最適比例」: the largest standard scale at which the views, with their dimensions and marks, fit the sheet, and the arrangement moved to the middle of the area with them. */
  autoScale(): void {
    const sheet = this.fitSheet();
    if (sheet) this.execute({ type: 'setSheet', sheet });
  }

  /** What 「最適比例」 changes of the sheet; null when nothing (it fits already, or nothing is drawn to fit). */
  private fitSheet(): Extract<DrawingCommand, { type: 'setSheet' }>['sheet'] | null {
    const { doc, lines, elements, features, boms, activePageIndex } = this.state;
    const curDoc = this.worded(drawingPageForOutput(doc, activePageIndex));
    const fit = fitViews(curDoc, lines, elements, features, boms);
    if (!fit) return null;
    const curSheet = page(doc, activePageIndex).sheet;
    const sheet: Extract<DrawingCommand, { type: 'setSheet' }>['sheet'] = {};
    if (fit.scale[0] !== curSheet.scale[0] || fit.scale[1] !== curSheet.scale[1]) sheet.scale = fit.scale;
    const was = curSheet.shift;
    if ((fit.shift?.[0] ?? 0) !== (was?.[0] ?? 0) || (fit.shift?.[1] ?? 0) !== (was?.[1] ?? 0)) sheet.shift = fit.shift;
    return Object.keys(sheet).length > 0 ? sheet : null;
  }

  /** The shift that puts the arrangement in the middle at the scale it has, the way a new drawing is put there (with the names under the views, the dimensions, the marks). */
  private centredShift(): [number, number] | null {
    const { doc, lines, elements, features, boms, activePageIndex } = this.state;
    const curDoc = this.worded(drawingPageForOutput(doc, activePageIndex));
    return centreViews(curDoc, lines, elements, features, boms);
  }

  /** Whether the arrangement is in the middle already: 「自動排版」 of the front view has nothing to do then. */
  arrangementCentred(): boolean {
    const want = this.centredShift();
    const was = page(this.state.doc, this.state.activePageIndex).sheet.shift;
    return (want?.[0] ?? 0) === (was?.[0] ?? 0) && (want?.[1] ?? 0) === (was?.[1] ?? 0);
  }

  /** 「自動排版」 of the front view: the whole arrangement back in the middle — where a new drawing puts it, not only where the boxes of the views would be. */
  centreArrangement(): void {
    if (!this.arrangementCentred()) this.execute({ type: 'setSheet', sheet: { shift: this.centredShift() } });
  }

  // ------------------------------------------------------------ output and saving

  /** The drawing as SVG, handed to the browser as a download (the page shown: an SVG holds one sheet). */
  exportSvg(): void {
    this.exportSheet('svg', (scene) => toSvg(scene), 'image/svg+xml');
  }

  /** The drawing as DXF (AC1021 UTF-8), handed to the browser as a download (the page shown: a DXF holds one sheet). */
  exportDxf(mode: DxfMode = 'standard'): void {
    this.exportSheet(
      'dxf',
      (scene) => toDxf(scene, mode === 'compat' ? { mode: 'compat' } : undefined),
      'application/dxf',
      mode === 'compat' ? '-compat' : '',
    );
  }

  /** Native desktop conversion, with read-back verification before offering any download. */
  async exportDwg(): Promise<void> {
    try {
      const pi = this.state.activePageIndex;
      const suggested = `${this.name()}${this.state.doc.pages.length > 1 ? `-${pi + 1}` : ''}.dwg`;
      // Asked first, while the click is still fresh: the save dialog needs it. The user decides where the file goes, so it is never left in a folder they do not know.
      const target = await pickDwgExportTarget(suggested);
      if (target === null) return;
      const dxf = toDxf(this.scene(pi).scene);
      this.host.notify(t('drawingUi.dwgWorking'));
      const bytes = await exportDwg(dxf);
      if (target === 'download') download(suggested, bytes as BlobPart, 'image/vnd.dwg');
      else await writeFile(target, bytes);
      const file = target === 'download' ? suggested : target.name;
      this.host.notify(this.state.doc.pages.length > 1 ? t('drawing.exportedPage', { name: file, page: pi + 1, pages: this.state.doc.pages.length }) : t('drawing.exported', { name: file }));
    } catch (e) { this.host.notify(t('drawing.exportFailed', { why: e instanceof Error ? e.message : String(e) }), 'error'); }
  }

  async setupDwg(): Promise<void> {
    this.host.notify(t('drawingUi.dwgWorking'));
    try { await installDwgEngine(); this.host.notify(t('drawingUi.dwgInstalled')); }
    catch (e) { this.host.notify(t('drawing.exportFailed', { why: e instanceof Error ? e.message : String(e) }), 'error'); }
  }

  /**
   * A one-sheet format of the page shown. A drawing of several pages names the file by its page (「name-2.dxf」, as the MCP export does) and says which page
   * it is and how to get the others, so a page is never left out without a word.
   */
  private exportSheet(ext: 'svg' | 'dxf', write: (scene: Scene) => string, mime: string, suffix = ''): void {
    const name = this.name();
    const pages = this.state.doc.pages.length;
    const pageIndex = Math.max(0, Math.min(pages - 1, this.state.activePageIndex));
    const file = pages > 1 ? `${name}-${pageIndex + 1}${suffix}.${ext}` : `${name}${suffix}.${ext}`;
    const { scene } = this.scene(pageIndex);
    download(file, write(scene), mime);
    this.host.notify(pages > 1 ? t('drawing.exportedPage', { name: file, page: pageIndex + 1, pages }) : t('drawing.exported', { name: file }));
    if (revisionTableOverlaps(drawingPageForOutput(this.state.doc, pageIndex), scene.items)) this.host.notify(t('drawing.revisions.overlap'), 'error');
  }

  /** The drawing as a PDF, with the font chosen for the characters Helvetica does not have; what could not be written is said. */
  async exportPdf(): Promise<void> {
    const name = this.name();
    try {
      const currentFontId = this.state.pdfFont ?? page(this.history.doc).sheet.pdfFont ?? 'sans';
      if (!this.font && currentFontId) {
        this.font = await fontManager.resolveFont(currentFontId);
      }
      const scenes = this.history.doc.pages.map((_, i) => this.scene(i).scene);
      const { bytes, warnings } = toPdf(scenes, { title: name, font: this.font });
      download(`${name}.pdf`, bytes as BlobPart, 'application/pdf');
      this.host.notify(t('drawing.exported', { name: `${name}.pdf` }));
      for (const w of warnings) this.host.notify(w, 'error');
      if (scenes[0] && revisionTableOverlaps(drawingPageForOutput(this.history.doc, 0), scenes[0].items)) this.host.notify(t('drawing.revisions.overlap'), 'error');
    } catch (e) {
      this.host.notify(e instanceof FontError ? e.message : t('drawing.exportFailed', { why: e instanceof Error ? e.message : String(e) }), 'error');
    }
  }

  /** Selects a preset PDF font and saves it into the active sheet; one that cannot be loaded is refused. */
  async selectPdfFont(fontId: PresetFontId): Promise<void> {
    const choice = ++this.fontChoice;
    const font = await fontManager.resolveFont(fontId);
    if (choice !== this.fontChoice || this.closed) return;
    if (!font) {
      // the sheet keeps the font it had: saying that this one is used would write ? for every Chinese character without a word until the export
      this.host.notify(t('drawing.fontUnavailable', { name: t(`drawingUi.fontPreset.${fontId}`) }), 'error');
      return;
    }
    this.font = font;
    this.setSheet({ pdfFont: fontId });
    this.set({ pdfFont: fontId });
    this.host.notify(t('drawing.fontChosen', { name: t(`drawingUi.fontPreset.${fontId}`) }));
  }

  /** 「PDF 字型」: the user chooses a TrueType font file; it is read now so that a file that cannot be used is said at once. */
  async chooseFont(): Promise<void> {
    try {
      const file = await pickFontFile();
      if (!file) return;
      const font = readTrueType(file.bytes);
      if (!font.embeddable) throw new FontError(t('font.restricted'));
      this.fontChoice++;
      this.font = font;
      fontManager.set(file.name, font);
      this.setSheet({ pdfFont: file.name });
      this.set({ pdfFont: file.name });
      this.host.notify(t('drawing.fontChosen', { name: file.name }));
    } catch (e) {
      this.host.notify(e instanceof Error ? e.message : String(e), 'error');
    }
  }

  clearFont(): void {
    this.fontChoice++;
    this.font = null;
    this.setSheet({ pdfFont: null });
    this.set({ pdfFont: null });
  }

  async save(): Promise<boolean> {
    return this.handle ? this.write(this.handle) : this.saveAs();
  }

  /** 「另存新檔」: inside the project folder, so the parts can be found by relative path; saved into another folder the paths are rewritten to reach the same files. */
  async saveAs(): Promise<boolean> {
    try {
      const project = (this.project ??= await this.host.projectFolder(t('drawing.askProject')));
      if (!project) return false;
      const handle = await pickDrawingSaveTarget(project, drawingFileName(this.name()));
      if (!handle) return false;
      const path = await pathIn(project, handle);
      if (path === null) {
        this.host.notify(t('drawing.notInProject', { folder: project.name }), 'error');
        return false;
      }
      const from = this.folder;
      const to = dirName(path);
      this.moveTo(from, to);
      if (await this.write(handle)) return true;
      this.moveTo(to, from);
      return false;
    } catch (e) {
      this.host.notify(t('drawing.saveFailed', { why: e instanceof Error ? e.message : String(e) }), 'error');
      return false;
    }
  }

  /** The project folder this document reads its files from (null until one is chosen). */
  projectHandle(): FileSystemDirectoryHandle | null {
    return this.project;
  }

  private moveTo(from: string, to: string): void {
    if (from === to) return;
    this.folder = to;
    this.history.rebase((doc) => relocateDrawing(doc, from, to));
    this.set({ sources: new Map(), folder: to }); // the paths are other paths now: the parts are looked for again (what is built stays, by its key)
  }

  private async write(handle: FileSystemFileHandle): Promise<boolean> {
    // the file is chosen first (the dialog needs the click that asked for it); what is written waits for a new drawing's 最適比例 (ADR 0147)
    await this.fitSettled();
    const doc = this.history.doc;
    try {
      await writeFile(handle, await writeDrawingFile(doc));
      this.handle = handle;
      this.savedText = serializeDrawing(doc);
      this.set({ fileName: handle.name, dirty: serializeDrawing(this.history.doc) !== this.savedText });
      this.host.notify(t('drawing.saved', { name: handle.name }));
      return true;
    } catch (e) {
      this.host.notify(t('drawing.saveFailed', { why: e instanceof Error ? e.message : String(e) }), 'error');
      return false;
    }
  }
}
