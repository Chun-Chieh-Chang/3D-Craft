/**
 * Where every command of the CommandManager is (docs/design/menu-redesign/plan.md): the tabs of each kind of document, the groups of a tab and the
 * commands of a group, the 檔案 menu of the top bar, and the quick buttons beside it. Data only — the commands themselves (label, enablement, what
 * they do) stay in the action registry (`actions.ts`); a command listed here is found there by its id.
 *
 * The rule this layout keeps (tests/phase8/menu-layout.test.ts): in each kind of document, the commands it offers are exactly the ones the earlier
 * tabs offered. Regrouping moves a command; it never gives a document a command it did not have, nor takes one away. Right-click commands
 * (`menuOnly`) stay in their menus, and the kinds of a command with a drop-down (`parent`) stay under it.
 */

export type DocKind = 'part' | 'assembly' | 'drawing';

/** A heading and the commands under it, in order. */
export interface MenuGroup {
  id: string;
  /** i18n key of the heading. */
  label: string;
  ids: readonly string[];
}

export interface MenuTab {
  id: string;
  /** i18n key of the tab's name. */
  label: string;
  groups: readonly MenuGroup[];
}

export interface DocMenu {
  /** The 檔案 menu of the top bar. */
  file: readonly MenuGroup[];
  tabs: readonly MenuTab[];
  /** Always on the bar, beside the tabs. */
  quick: readonly string[];
  /** The tab a newly opened document shows. */
  home: string;
}

const g = (id: string, ids: readonly string[]): MenuGroup => ({ id, label: `menu.group.${id}`, ids });

const FILE_NEW = g('new', ['new-part', 'new-part-template', 'new-assembly', 'new-drawing', 'auto-drawing', 'new-demo']);
const FILE_OPEN = g('open', ['open', 'save', 'save-as', 'pack-and-go', 'browser-projects']);
const FILE_EXPORT = g('export', ['export-step', 'export-iges', 'export-stl', 'export-obj', 'export-glb', 'export-image', 'export-disassembly', 'drw-pdf', 'drw-dxf', 'drw-dxf-compat', 'drw-dwg', 'drw-dwg-setup', 'drw-svg']);
const FILE_GO = g('go', ['return-assembly', 'finish-part-edit', 'open-drawing-part']);
/** What every document's 檔案 menu has; a part adds importing a STEP body (a feature of the part). */
const fileMenu = (importStep: boolean): MenuGroup[] => [
  FILE_NEW,
  FILE_OPEN,
  g('import', [...(importStep ? ['import-step'] : []), 'generate-assembly', 'import-step-assembly', 'drw-import-cad']),
  FILE_EXPORT,
  FILE_GO,
];

const VIEW: MenuTab = {
  id: 'view',
  label: 'tab.view',
  groups: [
    g('orientation', ['fit', 'view-front', 'view-back', 'view-top', 'view-bottom', 'view-right', 'view-left', 'view-iso', 'view-normal']),
    g('selection', ['filter-bar', 'clear-filters']),
  ],
};

const PART: DocMenu = {
  home: 'modeling',
  file: fileMenu(true),
  quick: ['undo', 'redo', 'rebuild'],
  tabs: [
    {
      id: 'modeling',
      label: 'menu.tab.modeling',
      groups: [
        g('sketch', ['sketch', 'offset-sketch', 'angle-sketch']),
        g('create', ['extrude', 'revolve', 'sweep', 'loft', 'rib']),
        g('cut', ['extrude-cut', 'revolve-cut', 'sweep-cut', 'loft-cut']),
        g('modify', ['fillet', 'chamfer', 'shell', 'draft']),
        g('pattern', ['linear-pattern', 'circular-pattern', 'curve-pattern', 'mirror']),
        g('reference', ['ref-plane', 'ref-axis', 'ref-point', 'coord-sys', 'projected-curve', 'helix']),
        g('bodies', ['combine', 'split', 'move-copy-body', 'delete-keep-body', 'delete-face', 'move-face', 'section-clearance', 'design-mating']),
        g('mechanical', ['hole', 'thread', 'thread-entrance', 'cosmetic-thread', 'knurl', 'gear', 'rack']),
        g('plastic', ['screw-boss', 'snap-hook', 'snap-catch', 'vent', 'lip-groove']),
      ],
    },
    {
      id: 'sketch',
      label: 'tab.sketch',
      groups: [
        g('draw', ['tool-line', 'tool-centerline', 'tool-rect', 'tool-centerRect', 'tool-circle', 'tool-perimeterCircle', 'tool-arc', 'tool-tangentArc', 'tool-threePointArc', 'tool-slot', 'tool-polygon', 'tool-point', 'tool-text', 'tool-ellipse', 'tool-bezier']),
        g('sketchModify', ['tool-trim', 'tool-split', 'tool-extend', 'tool-sketchFillet', 'tool-sketchChamfer', 'tool-offset']),
        g('transform', ['tool-mirror', 'tool-moveEntities', 'tool-copyEntities', 'tool-rotateEntities', 'tool-scaleEntities', 'tool-stretchEntities', 'tool-linearPattern', 'tool-circularPattern']),
        g('relations', ['tool-dimension', 'tool-autoDimension', 'construction', 'sketch-curvature', 'select-underdefined', 'automatic-relations']),
        g('sketchReference', ['tool-convert', 'tool-pierce', 'tool-intersect', 'tool-silhouette', 'sketch-picture', 'sketch-dxf']),
        g('finish', ['exit-sketch']),
      ],
    },
    {
      id: 'surface',
      label: 'menu.tab.surface',
      groups: [
        g('surfaceCreate', ['flat-surface', 'fill-surface', 'offset-surface', 'ruled-surface', 'radiated-surface']),
        g('trim', ['split-line', 'trim-surface', 'mutual-trim', 'extend-surface']),
        g('knit', ['knit', 'replace-face']),
        g('solidify', ['thicken', 'cut-with-surface']),
      ],
    },
    {
      id: 'sheet',
      label: 'tab.sheet',
      groups: [
        g('flanges', ['base-flange', 'edge-flange', 'mid-bend', 'jog', 'hem']),
        g('corners', ['break-corner']),
        g('unfold', ['sheet-unfold', 'sheet-unfold-selected', 'sheet-refold']),
        g('flat', ['flat-pattern']),
      ],
    },
    {
      id: 'evaluate',
      label: 'menu.tab.evaluate',
      groups: [
        g('measure', ['measure-part', 'physical-part']),
        g('quality', ['check-part', 'draft-analysis', 'undercut-analysis', 'thickness-analysis', 'cavity-distribution', 'outline-check']),
      ],
    },
    {
      id: 'manage',
      label: 'menu.tab.manage',
      groups: [g('properties', ['equations', 'properties']), g('appearance', ['appearance']), g('settings', ['options', 'shortcuts', 'ai-control'])],
    },
    VIEW,
  ],
};

const ASSEMBLY: DocMenu = {
  home: 'assembly',
  file: fileMenu(false),
  quick: ['undo', 'redo', 'rebuild'],
  tabs: [
    {
      id: 'assembly',
      label: 'tab.assembly',
      groups: [
        g('structure', ['insert-component', 'form-sub-assembly']),
        g('mate', ['mate']),
        g('position', ['move-component', 'rotate-component', 'move-with-triad', 'fix-component', 'float-component']),
        g('componentPattern', ['pattern-linear', 'pattern-circular', 'mirror-component']),
        g('presentation', ['explode', 'motion-study', 'bom']),
      ],
    },
    {
      id: 'evaluate',
      label: 'menu.tab.evaluate',
      groups: [g('measure', ['measure-assembly', 'physical-assembly']), g('assemblyCheck', ['interference', 'clearance', 'check-assembly', 'cavity-distribution'])],
    },
    { id: 'manage', label: 'menu.tab.manage', groups: [g('settings', ['options', 'shortcuts'])] },
    VIEW,
  ],
};

const DRAWING: DocMenu = {
  home: 'layout',
  file: fileMenu(false),
  quick: ['undo', 'redo'],
  tabs: [
    {
      id: 'layout',
      label: 'tab.viewLayout',
      groups: [g('views', ['drw-standard', 'drw-projected', 'drw-section', 'drw-detail', 'drw-autoscale']), g('source', ['drw-open-part'])],
    },
    {
      id: 'annotation',
      label: 'tab.annotation',
      groups: [
        g('dimensions', ['drw-dimension']),
        g('dimensionLayout', ['drw-baseline', 'drw-ordinate', 'drw-arrange', 'drw-repeats']),
        g('notes', ['drw-note', 'drw-revision', 'drw-datum', 'drw-fcf', 'drw-surface']),
        g('centres', ['drw-centre-mark', 'drw-centre-line']),
      ],
    },
    { id: 'tables', label: 'menu.tab.tables', groups: [g('tables', ['drw-hole-table', 'drw-bom'])] },
  ],
};

export const MENUS: Readonly<Record<DocKind, DocMenu>> = { part: PART, assembly: ASSEMBLY, drawing: DRAWING };

/** Every command a document offers through its menus and quick buttons, in the order they appear. */
export function offered(menu: DocMenu): string[] {
  return [...menu.quick, ...menu.file.flatMap((x) => x.ids), ...menu.tabs.flatMap((tab) => tab.groups.flatMap((x) => x.ids))];
}
