import { cleanGeneralTolerance, DEFAULT_DRAWING_STANDARD, DRAWING_STANDARDS, generalToleranceProblem, PART_TEMPLATES, type DrawingStandard, type GeneralTolerance, type PartTemplateId } from '@3db/model';
import { DEFAULT_SNAPS, parseSnapSettings, type SnapSettings } from '@3db/sketch/snaps';

/**
 * System options (D8.1): what belongs to this browser and the person using it, not to the part — kept in the browser like the shortcuts. The language
 * is one of them but has its own place (`LOCALE_KEY`), since the worker needs it before anything else.
 */
export interface SystemOptions {
  /** Keep a copy of a part with unsaved changes (B9.3). */
  autosave: boolean;
  /** How long after the last change the copy is made. */
  autosaveSeconds: number;
  /** What 「新零件」 makes (B1.4). */
  defaultTemplate: PartTemplateId;
  /** The drafting standard a new drawing is made to (ADR 0260); at first the system's (`DEFAULT_DRAWING_STANDARD`). */
  drawingStandard: DrawingStandard;
  /** The general tolerance an automatic drawing writes in its title block (ADR 0288), for example `ISO 2768-m`. Blank leaves the field empty, which the drawing's self-check reports. */
  drawingGeneralTolerance: string;
  /**
   * The unspecified tolerances and general roughness a new drawing (「新建工程圖」 and 「自動產生工程圖」) starts with (ADR 0299): written in a table beside the
   * title block, and what a dimension without its own tolerance takes. Each drawing may change its own afterwards. Null: none.
   */
  drawingUnspecifiedTolerance: GeneralTolerance | null;
  /** Which kinds of element the graphics area lets be picked (D5.4): model faces, edges and vertices, and the reference planes (ADR 0127). What 「選項」 sets takes effect at once and is kept for the next page. */
  pickFilter: { faces: boolean; edges: boolean; vertices: boolean; planes: boolean };
  /** Whether the graphics area shows the selection filter bar (ADR 0145; SolidWorks hides its Selection Filter toolbar until asked). */
  pickFilterBar: boolean;
  /** What 「基準面」 and 「偏移草圖」 put in 偏移距離 next time: the last plain number that was confirmed (ADR 0127). */
  datumOffset: string;
  /** The sketch snaps (D5.3c): 「啟用抓取」 and the choices under it. */
  snap: SnapSettings;
  automaticRelations: boolean;
  /** Reference grid in model and sketch viewports; independent of grid snapping. */
  showGrid: boolean;
  /** Where a feature's parameters are edited (ADR 0300): docked on the right of the graphics area, or in a card floating over it. The left panel no longer holds them. */
  parameterPanel: ParameterPanel;
  /** 「依零件配色」: an assembly shows each part in its own color, over any color of the part file. Display only. */
  colorByPart: boolean;
  /** How far an arrow key (and Alt+Left/Right) turns the view, in degrees (SolidWorks: System Options > View > Arrow keys, 15 at first). */
  viewArrowStep: number;
  /** How far an arrow of the view cube turns or rolls the view, in degrees (FreeCAD's NaviCube: 8 steps a turn, 45 at first). */
  viewCubeStep: number;
}

/** The longest general tolerance the title block's cell is asked to hold. The text is kept as typed (a trim here would eat the space typed between two words); the drawing writes it trimmed. */
export const PARAMETER_PANELS = ['right', 'float'] as const;
export type ParameterPanel = (typeof PARAMETER_PANELS)[number];

export const GENERAL_TOLERANCE_MAX = 80;
export const AUTOSAVE_SECONDS = { min: 2, max: 600 } as const;
export const VIEW_ARROW_STEP = { min: 1, max: 90 } as const;

export const DEFAULT_OPTIONS: SystemOptions = {
  autosave: true,
  autosaveSeconds: 5,
  defaultTemplate: 'blank',
  drawingStandard: DEFAULT_DRAWING_STANDARD,
  drawingGeneralTolerance: '',
  drawingUnspecifiedTolerance: null,
  pickFilter: { faces: true, edges: true, vertices: true, planes: true },
  pickFilterBar: false,
  datumOffset: '10',
  snap: DEFAULT_SNAPS,
  automaticRelations: true,
  showGrid: true,
  parameterPanel: 'right',
  colorByPart: false,
  viewArrowStep: 15,
  viewCubeStep: 45,
};

const KEY = '3db.options';

/** A step of the view in degrees, within VIEW_ARROW_STEP; one that is not a number is the default. */
const angle = (v: unknown, fallback: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(VIEW_ARROW_STEP.max, Math.max(VIEW_ARROW_STEP.min, v)) : fallback);

/** What was stored, taken as far as it can be trusted: a value that is missing or not what it should be is the default. */
export function parseOptions(raw: unknown): SystemOptions {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const seconds = typeof o.autosaveSeconds === 'number' && Number.isFinite(o.autosaveSeconds) ? o.autosaveSeconds : DEFAULT_OPTIONS.autosaveSeconds;
  const filter = o.pickFilter && typeof o.pickFilter === 'object' ? (o.pickFilter as Record<string, unknown>) : {};
  const on = (v: unknown) => (typeof v === 'boolean' ? v : true);
  return {
    autosave: typeof o.autosave === 'boolean' ? o.autosave : DEFAULT_OPTIONS.autosave,
    autosaveSeconds: Math.min(AUTOSAVE_SECONDS.max, Math.max(AUTOSAVE_SECONDS.min, Math.round(seconds))),
    defaultTemplate: PART_TEMPLATES.some((x) => x.id === o.defaultTemplate) ? (o.defaultTemplate as PartTemplateId) : DEFAULT_OPTIONS.defaultTemplate,
    drawingStandard: DRAWING_STANDARDS.includes(o.drawingStandard as DrawingStandard) ? (o.drawingStandard as DrawingStandard) : DEFAULT_OPTIONS.drawingStandard,
    drawingGeneralTolerance: typeof o.drawingGeneralTolerance === 'string' ? o.drawingGeneralTolerance.slice(0, GENERAL_TOLERANCE_MAX) : DEFAULT_OPTIONS.drawingGeneralTolerance,
    // a stored table that is no longer valid is none, not a corrected one: the user is shown the empty choice rather than values they never set
    drawingUnspecifiedTolerance: o.drawingUnspecifiedTolerance != null && generalToleranceProblem(o.drawingUnspecifiedTolerance) === null ? cleanGeneralTolerance(o.drawingUnspecifiedTolerance as GeneralTolerance) : null,
    pickFilter: { faces: on(filter.faces), edges: on(filter.edges), vertices: on(filter.vertices), planes: on(filter.planes) },
    pickFilterBar: typeof o.pickFilterBar === 'boolean' ? o.pickFilterBar : DEFAULT_OPTIONS.pickFilterBar,
    datumOffset: typeof o.datumOffset === 'string' && Number.isFinite(Number(o.datumOffset)) && o.datumOffset.trim() !== '' ? o.datumOffset.trim() : DEFAULT_OPTIONS.datumOffset,
    snap: parseSnapSettings(o.snap),
    showGrid: typeof o.showGrid === 'boolean' ? o.showGrid : DEFAULT_OPTIONS.showGrid,
    // the old boolean `floatingParameters` is not read: its `false` was the left panel, which is gone (ADR 0300)
    parameterPanel: PARAMETER_PANELS.includes(o.parameterPanel as ParameterPanel) ? (o.parameterPanel as ParameterPanel) : DEFAULT_OPTIONS.parameterPanel,
    colorByPart: typeof o.colorByPart === 'boolean' ? o.colorByPart : DEFAULT_OPTIONS.colorByPart,
    automaticRelations: typeof o.automaticRelations === 'boolean' ? o.automaticRelations : true,
    viewArrowStep: angle(o.viewArrowStep, DEFAULT_OPTIONS.viewArrowStep),
    viewCubeStep: angle(o.viewCubeStep, DEFAULT_OPTIONS.viewCubeStep),
  };
}

export function loadOptions(storage: Pick<Storage, 'getItem'> | undefined = safeStorage()): SystemOptions {
  try {
    const raw = storage?.getItem(KEY);
    return parseOptions(raw ? JSON.parse(raw) : {});
  } catch {
    return parseOptions({});
  }
}

export function saveOptions(options: SystemOptions, storage: Pick<Storage, 'setItem'> | undefined = safeStorage()): void {
  try {
    storage?.setItem(KEY, JSON.stringify(options));
  } catch {
    // no storage (a private window): the choice lasts until the page is closed
  }
}

function safeStorage(): Storage | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}
