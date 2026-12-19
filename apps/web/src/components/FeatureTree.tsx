import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactElement } from 'react';
import { t } from '@3db/i18n';
import { absorbedSketches, bodyKey, formatQuantity, isHideable, isShown, Parameters, type Feature, type Id } from '@3db/model';
import { ownerFeatures } from '@3db/naming';
import { dependencies } from '@3db/regen/dag';
import type { FeatureResult } from '@3db/regen';
import { store, useDocumentName, useStore } from '../state/store';
import { DATUM_ITEMS, featureLabel, SKETCH_STATUS_PREFIX } from '../strings';
import { Icon } from './Icon';
import { ContextMenu } from './ContextMenu';
import { treeFilterMatches, treeNeedle } from './treeFilter';
import { command, type MenuEntry } from '../contextMenus';
import { MenuEntries } from './GraphicsMenu';

/** A line the tree shows only when it can be done now (editing above the rollback bar, hiding what can be hidden), as it always has. */
const enabledEntry = (e: MenuEntry) => e.kind !== 'command' || !e.disabled;

/** Selects variant artwork (e.g. red minus cut badge, pattern mode, partial unfold) where the schema distinguishes it. */
function featureAction(f: Feature): string | undefined {
  if ((f.type === 'extrude' || f.type === 'revolve' || f.type === 'sweep' || f.type === 'loft') && f.op === 'cut') {
    return `${f.type}-cut`;
  }
  if (f.type === 'pattern') {
    return f.def.mode === 'circular' ? 'circular-pattern' : f.def.mode === 'curve' ? 'curve-pattern' : 'linear-pattern';
  }
  if (f.type === 'sheetUnfold' && f.bends?.length) {
    return 'sheet-unfold-selected';
  }
  return undefined;
}

interface Menu {
  x: number;
  y: number;
  feature: Feature;
}

/** The context menu of a body (C7.1). */
interface BodyMenu {
  x: number;
  y: number;
  id: Id;
}

/**
 * FeatureManager design tree (D1.1–D1.8): history order, status and warnings, rollback bar,
 * hierarchical absorbed sketches, dynamic reference visualization (parent/child highlighting),
 * and boundary-safe context menus.
 */
export function FeatureTree() {
  const doc = useStore((s) => s.doc);
  const result = useStore((s) => s.result);
  const selected = useStore((s) => s.selected);
  const selectedFace = useStore((s) => s.selectedFace);
  const selectedElements = useStore((s) => s.selectedElements);
  const editing = useStore((s) => s.editing);
  const name = useDocumentName();
  const returnTo = useStore((s) => s.returnTo);
  /** The part being edited in place in the assembly (ADR 0274 §4): the way back to the assembly is a bar of its own. */
  const editingPart = useStore((s) => s.editingPart);
  const partDirty = useStore((s) => s.dirty);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [bodyMenu, setBodyMenu] = useState<BodyMenu | null>(null);
  /** The body whose name is being typed. */
  const [renaming, setRenaming] = useState<Id | null>(null);
  const [relations, setRelations] = useState<Feature | null>(null);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  /** The feature being dragged to a new place (B2.5, D1.5), and where it would land: before a row, or after it. */
  const [moving, setMoving] = useState<Id | null>(null);
  const [dropAt, setDropAt] = useState<{ id: Id; after: boolean } | null>(null);
  /** Filter text (D1.7), the folders closed, the feature being renamed, the feature whose note is open. */
  const [filter, setFilter] = useState<string | null>('');
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [renamingFeature, setRenamingFeature] = useState<Id | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<string | null>(null);
  const [noting, setNoting] = useState<Feature | null>(null);
  const [folderMenu, setFolderMenu] = useState<{ x: number; y: number; folder: string } | null>(null);
  /** View mode: 'hierarchy' (absorbed sketches nested under features) vs 'flat' (chronological). */
  const [treeMode, setTreeMode] = useState<'hierarchy' | 'flat'>('hierarchy');
  /** Features whose child sketches are collapsed in hierarchy mode. */
  const [collapsedFeatures, setCollapsedFeatures] = useState<ReadonlySet<Id>>(new Set());
  /** Hovered feature/datum ID for Dynamic Reference Visualization (D1.8). */
  const [hovered, setHovered] = useState<Id | null>(null);
  /** Whether the parameters (the part's variables) are listed under their node, folded by default as SolidWorks folds its equations (ADR 0254). */
  const [paramsOpen, setParamsOpen] = useState(false);
  const listRef = useRef<HTMLOListElement>(null);

  useEffect(() => {
    if (!menu && !bodyMenu && !folderMenu) return;
    const close = () => {
      setMenu(null);
      setBodyMenu(null);
      setFolderMenu(null);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [menu, bodyMenu, folderMenu]);

  const deps = dependencies(doc);
  const activeRefId = hovered ?? selected ?? null;
  const activeParents = new Set(activeRefId ? (deps.parents.get(activeRefId) ?? []) : []);
  const activeChildren = new Set(activeRefId ? (deps.children.get(activeRefId) ?? []) : []);

  const featureNameOf = (id: Id): string => {
    if (id === 'plane:front') return t('tree.datumFront');
    if (id === 'plane:top') return t('tree.datumTop');
    if (id === 'plane:right') return t('tree.datumRight');
    if (id === '@origin') return t('tree.datumOrigin');
    const f = doc.features.find((x) => x.id === id);
    if (f) return f.name;
    const b = result?.bodies.find((x) => x.id === id);
    if (b) return b.name;
    return id;
  };

  // In hierarchy mode a sketch is shown under the feature that uses it, but only when both are in the same folder (or neither is in one): a folder
  // keeps what it holds, so a sketch in a folder whose feature is outside it stays in the folder, and folding the folder hides it.
  const byId = new Map(doc.features.map((x) => [x.id, x] as const));
  // Only sketches: a sweep's path can be a helix or another curve feature, which stays in the history where it is, once, as SolidWorks shows it (ADR 0254)
  const sketchesUnder = (f: Feature): Id[] => absorbedSketches(f).filter((sid) => byId.get(sid)?.type === 'sketch' && byId.get(sid)?.folder === f.folder);
  const absorbedSketchSet = new Set<Id>();
  for (const f of doc.features) {
    for (const sid of sketchesUnder(f)) absorbedSketchSet.add(sid);
  }

  const statusOf = (id: Id): FeatureResult | undefined => result?.features.find((f) => f.id === id);
  const rollback = doc.rollbackIndex ?? doc.features.length;
  const barIndex = dragIndex ?? rollback;
  const selectedName = (selectedFace ?? selectedElements[0])?.name;
  const owner = selectedName ? ownerFeatures(selectedName).find((id) => doc.features.some((f) => f.id === id)) : undefined;

  // Rollback bar drag (B2.4 / D1.4): the bar snaps between top-level rows. In hierarchy mode a sketch is shown under the feature that uses it, so the
  // order on screen is not the history order: the bar lands at the history index of the first top-level row below it (the end when there is none).
  const onBarDown = (e: ReactPointerEvent) => {
    if (editing) return;
    e.preventDefault();
    const rows = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-bar-slot]') ?? [])];
    const indexAt = (y: number) => {
      const below = rows.find((r) => r.getBoundingClientRect().top + r.offsetHeight / 2 >= y);
      return below ? Number(below.dataset.barSlot) : doc.features.length;
    };
    const move = (ev: PointerEvent) => setDragIndex(indexAt(ev.clientY));
    const up = (ev: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setDragIndex(null);
      store.execute({ type: 'setRollback', index: indexAt(ev.clientY) });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  /** Set while the history rows are built, once the bar has been placed among them. */
  let barPlaced = false;
  const bar = (
    <li key="rollback" className={dragIndex !== null ? 'rollback-bar dragging' : 'rollback-bar'} onPointerDown={onBarDown} title={t('tree.rollbackBar')}>
      <span />
    </li>
  );

  /** Eye button (D4.6): hides or shows a sketch, reference plane, default plane or the origin. */
  const eye = (key: string) => {
    if (!isHideable(doc, key)) return null;
    const shown = isShown(doc, key);
    return (
      <button
        className={shown ? 'vis-toggle shown' : 'vis-toggle'}
        title={shown ? t('tree.hide') : t('tree.show')}
        aria-label={shown ? t('tree.hide') : t('tree.show')}
        disabled={!!editing}
        onClick={(e) => {
          e.stopPropagation();
          store.setVisibility([key], !shown);
        }}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <Icon name={shown ? 'eye' : 'eyeOff'} />
      </button>
    );
  };

  const bodies = result?.bodies ?? [];
  const estimates = doc.features.filter((f) => f.estimate).length + doc.variables.filter((v) => v.estimate).length;
  const estimatesOnly = filter === null && estimates > 0;
  const needle = treeNeedle(filter ?? '');
  const filtering = estimatesOnly || !!needle;
  const matches = (f: Feature) => estimatesOnly ? f.estimate === true : treeFilterMatches(needle, [f.name, featureLabel(f), f.tag ?? '', f.comment ?? '', f.estimate ? t('tree.estimateWord') : '']);
  const canDrag = !editing && !filtering;
  /** The id of the feature a dragged one lands before (null: at the end). */
  const landing = (): Id | null => {
    if (!dropAt) return null;
    const i = doc.features.findIndex((f) => f.id === dropAt.id);
    return dropAt.after ? (doc.features[i + 1]?.id ?? null) : dropAt.id;
  };
  const endDrag = () => {
    setMoving(null);
    setDropAt(null);
  };

  const act = (fn: () => void) => () => {
    setMenu(null);
    fn();
  };

  const renderRow = (f: Feature, i: number, isAbsorbed = false, parentFeature?: Feature) => {
    const r = statusOf(f.id);
    const rolledBack = i >= barIndex || (parentFeature ? doc.features.indexOf(parentFeature) >= barIndex : false);
    const incomplete = f.type === 'sectionClearance' && !!f.incomplete;
    const warned = incomplete || (r?.status === 'ok' && !!r.warnings?.length);
    const isParent = activeParents.has(f.id);
    const isChild = activeChildren.has(f.id);
    const isActive = activeRefId === f.id;
    const cls = [
      'tree-row',
      selected === f.id ? 'selected' : '',
      owner === f.id ? 'owner' : '',
      r?.status === 'error' ? 'error' : '',
      warned ? 'warning' : '',
      f.suppressed ? 'suppressed' : '',
      rolledBack ? 'rolled-back' : '',
      editing?.featureId === f.id ? 'editing' : '',
      f.folder && !filtering ? 'in-folder' : '',
      moving === f.id ? 'moving' : '',
      dropAt?.id === f.id ? (dropAt.after ? 'drop-after' : 'drop-before') : '',
      isAbsorbed ? 'absorbed-sketch' : '',
      isParent ? 'is-parent' : '',
      isChild ? 'is-child' : '',
      isActive ? 'active-ref' : '',
    ]
      .filter(Boolean)
      .join(' ');

    const prefix = f.type === 'sketch' && r?.sketch ? SKETCH_STATUS_PREFIX[r.sketch.status] : '';
    const tip = [r?.message, ...(r?.unresolved?.map((u) => t('tree.notFound', { name: u.ref.name })) ?? []), ...(r?.warnings ?? [])].filter(Boolean).join('\n');
    const pIds = deps.parents.get(f.id) ?? [];
    const childSketches = sketchesUnder(f);
    const hasChildren = treeMode === 'hierarchy' && !filtering && childSketches.length > 0;
    const isCollapsed = collapsedFeatures.has(f.id);
    // the first parent, unless it is shown right under the row (an absorbed sketch, unfolded): the tree does not say the same thing twice (ADR 0254)
    const parentShownBelow = hasChildren && !isCollapsed && !!pIds[0] && childSketches.includes(pIds[0]);
    const parentHint = !isAbsorbed && f.type !== 'sketch' && pIds[0] && !parentShownBelow ? featureNameOf(pIds[0]) : null;
    const parentHintTitle = pIds.length && !isAbsorbed && f.type !== 'sketch' ? t('tree.builtFrom', { parents: pIds.map(featureNameOf).join(', ') }) : '';
    // The bar dropped above a feature also rolls back the sketches shown under it that come right before it in the history (the usual 草圖1, 伸長1),
    // so nothing drawn below the bar is still built. A sketch further back stays: rolling back to it would take the features between with it.
    let slot = i;
    while (hasChildren && slot > 0 && childSketches.includes(doc.features[slot - 1]!.id)) slot--;

    return (
      <li
        key={isAbsorbed ? `${parentFeature?.id}:${f.id}` : f.id}
        data-feature-row
        data-bar-slot={isAbsorbed ? undefined : slot}
        className={cls}
        draggable={canDrag && !rolledBack}
        title={[tip || `${featureLabel(f)}: ${f.name}`, parentHintTitle, f.comment].filter(Boolean).join('\n')}
        onClick={() => store.treeClick(f.id)}
        onDoubleClick={() => !rolledBack && store.beginEdit(f.id)}
        onPointerEnter={() => setHovered(f.id)}
        onPointerLeave={() => setHovered(null)}
        onDragStart={(e) => {
          setMoving(f.id);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', f.id);
        }}
        onDragOver={(e) => {
          if (!moving || moving === f.id) return;
          e.preventDefault();
          const box = e.currentTarget.getBoundingClientRect();
          const after = e.clientY > box.top + box.height / 2;
          if (dropAt?.id !== f.id || dropAt.after !== after) setDropAt({ id: f.id, after });
        }}
        onDrop={(e) => {
          e.preventDefault();
          e.stopPropagation();
          if (moving && moving !== f.id) {
            const inside = f.folder !== undefined && (dropAt?.after || doc.features[i - 1]?.folder === f.folder);
            store.moveFeature(moving, landing(), f.folder === undefined ? undefined : inside ? f.folder : null);
          }
          endDrag();
        }}
        onDragEnd={endDrag}
        onContextMenu={(e) => {
          e.preventDefault();
          if (editing) return;
          store.select(f.id);
          setMenu({ x: e.clientX, y: e.clientY, feature: f });
        }}
      >
        {isAbsorbed ? (
          <span className="tree-branch-guide" aria-hidden>
            └──
          </span>
        ) : hasChildren ? (
          <span
            className="twisty"
            onClick={(e) => {
              e.stopPropagation();
              setCollapsedFeatures((prev) => {
                const next = new Set(prev);
                if (next.has(f.id)) next.delete(f.id);
                else next.add(f.id);
                return next;
              });
            }}
            title={isCollapsed ? t('tree.expandSketches') : t('tree.collapseSketches')}
          >
            {isCollapsed ? '▸' : '▾'}
          </span>
        ) : null}
        <Icon name={f.type} action={featureAction(f)} />
        {renamingFeature === f.id ? (
          <input
            className="rename"
            autoFocus
            defaultValue={f.name}
            onClick={(e) => e.stopPropagation()}
            onDoubleClick={(e) => e.stopPropagation()}
            onBlur={(e) => {
              const v = e.target.value.trim();
              if (v && v !== f.name) store.execute({ type: 'renameFeature', featureId: f.id, name: v });
              setRenamingFeature(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
              if (e.key === 'Escape') setRenamingFeature(null);
              e.stopPropagation();
            }}
          />
        ) : (
          <span className="name">
            {prefix}
            {f.name}
          </span>
        )}
        {parentHint && (
          <span className="tree-parent-hint" title={parentHintTitle}>
            {`↳ ${parentHint}`}
          </span>
        )}
        {f.tag && <span className="tag">{f.tag}</span>}
        {f.estimate && (
          <span className="estimate-mark" data-estimate title={t('tree.estimateTip')}>
            {t('tree.estimateBadge')}
          </span>
        )}
        {f.comment && (
          <span className="note-mark" aria-hidden>
            ✎
          </span>
        )}
        {isParent && (
          <span className="dep-badge parent-badge" title={t('relations.parents')}>
            {t('tree.parentBadge')}
          </span>
        )}
        {isChild && (
          <span className="dep-badge child-badge" title={t('relations.children')}>
            {t('tree.childBadge')}
          </span>
        )}
        {r?.status === 'error' && <Icon name="error" className="status-error" />}
        {warned && <Icon name="warning" className="status-warning" />}
        {eye(f.id)}
      </li>
    );
  };

  // Curves are not bodies (ADR 0254): the bodies folder counts the solids and surfaces, the curves have their own
  const solids = bodies.filter((b) => !b.curve);
  const curves = bodies.filter((b) => b.curve);
  const variables = doc.variables.filter((v) => estimatesOnly ? v.estimate === true : treeFilterMatches(needle, [v.name, v.expr, v.estimate ? t('tree.estimateWord') : '']));
  const showVariables = paramsOpen || (filtering && variables.length > 0);
  const params = showVariables && variables.length > 0 ? new Parameters(doc) : null;
  const renderBody = (b: (typeof bodies)[number]) => {
    const key = bodyKey(b.id);
    const isParent = activeParents.has(b.id);
    const tip = t('tree.bodyTip', { name: b.name, volume: Math.round(b.volume * 1000) / 1000 });
    const cls = `tree-row body ${selected === key ? 'selected' : ''} ${b.shown ? '' : 'suppressed'} ${isParent ? 'is-parent' : ''}`;
    return (
      <li
        key={key}
        className={cls}
        data-body={b.id}
        title={b.reference ? `${tip}\n${t('tree.referenceTip')}` : tip}
        onClick={() => store.select(key)}
        onDoubleClick={() => !editing && setRenaming(b.id)}
        onPointerEnter={() => setHovered(b.id)}
        onPointerLeave={() => setHovered(null)}
        onContextMenu={(e) => {
          e.preventDefault();
          if (editing) return;
          store.select(key);
          setBodyMenu({ x: e.clientX, y: e.clientY, id: b.id });
        }}
      >
        <Icon name="body" />
        {renaming === b.id ? (
          <input
            className="rename"
            autoFocus
            defaultValue={b.name}
            onClick={(e) => e.stopPropagation()}
            onBlur={(e) => {
              store.setBody(b.id, { name: e.target.value });
              setRenaming(null);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                store.setBody(b.id, { name: e.currentTarget.value });
                setRenaming(null);
              }
              if (e.key === 'Escape') setRenaming(null);
              e.stopPropagation();
            }}
          />
        ) : (
          <span className="name">
            {b.name}
            {b.reference && t('tree.reference')}
            {b.locked && <span title={t('tree.lockedTip')}>{t('tree.locked')}</span>}
            {!b.curve && b.surface && t('tree.surface')}
          </span>
        )}
        {isParent && <span className="dep-badge parent-badge">{t('tree.bodyBadge')}</span>}
        {eye(key)}
      </li>
    );
  };

  return (
    <div className="feature-tree">
      {returnTo && (
        <button className="return-bar" data-action="returnBack" onClick={() => store.returnToAssembly()} title={t(returnTo.kind === 'drawing' ? 'tree.returnDrawingTip' : 'tree.returnTip')}>
          <Icon name="assembly" />
          {t(returnTo.kind === 'drawing' ? 'tree.returnToDrawing' : 'tree.returnTo', { name: returnTo.name })}
        </button>
      )}
      {editingPart && (
        /* the part is edited in place in the assembly (ADR 0274 §4): the assembly is locked until this is pressed */
        <button className="return-bar" data-action="finishPartEdit" onClick={() => store.finishPartEdit()} title={t('assembly.finishPartEditTip')}>
          <Icon name="assembly" />
          {t('assembly.finishPartEdit')}
          {partDirty && <span className="muted"> {t('assembly.partEditDirty')}</span>}
        </button>
      )}
      <div className="tree-part">
        <Icon name="part" />
        <span>{name}</span>
      </div>
      <div className="tree-filter">
        <label className="search-field">
          <Icon name="search" />
          <input type="search" value={filter ?? ''} placeholder={t('tree.filter')} onChange={(e) => setFilter(e.target.value)} onKeyDown={(e) => e.stopPropagation()} aria-label={t('tree.filter')} />
        </label>
        <button
          type="button"
          className={`tree-mode-toggle ${treeMode === 'hierarchy' ? 'active' : ''}`}
          onClick={() => setTreeMode((m) => (m === 'hierarchy' ? 'flat' : 'hierarchy'))}
          title={treeMode === 'hierarchy' ? t('tree.toggleToFlat') : t('tree.toggleToHierarchy')}
          aria-label={t('tree.toggleModeAria')}
        >
          {treeMode === 'hierarchy' ? `🌿 ${t('tree.viewHierarchy')}` : `⏱ ${t('tree.viewFlat')}`}
        </button>
        {estimates > 0 && (
          <button type="button" className="estimate-filter" data-action="filter-estimates" aria-pressed={estimatesOnly} onClick={() => setFilter(estimatesOnly ? '' : null)} title={t('tree.estimateFilterTip')}>
            {estimatesOnly ? t('tree.estimateFilterClear') : t('tree.estimateFilter', { n: estimates })}
          </button>
        )}
        {filtering && doc.features.every((f) => !matches(f)) && variables.length === 0 && <span className="muted">{t('tree.filterNone')}</span>}
      </div>
      {bodies.some(b => !isShown(doc, bodyKey(b.id))) && <button className="show-hidden" data-action="show-hidden-bodies" disabled={!!editing} onClick={() => store.showHiddenBodies()}>{t('tree.showHiddenBodies')}</button>}
      <ol
        ref={listRef}
        className="tree-list"
        title={canDrag ? t('tree.dragHint') : undefined}
        onDragOver={(e) => moving && e.preventDefault()}
        onDrop={(e) => {
          // dropped below the last row: to the end of the history
          if (moving && e.target === e.currentTarget) store.moveFeature(moving, null);
          endDrag();
        }}
      >
        {DATUM_ITEMS.map((d) => {
          const isParent = activeParents.has(d.id);
          const cls = `tree-row datum ${selected === d.id ? 'selected' : ''} ${isParent ? 'is-parent' : ''}`;
          return (
            <li
              key={d.id}
              className={cls}
              title={d.icon === 'plane' ? t('tree.sketchOnPlane') : undefined}
              onClick={() => d.icon === 'plane' && store.treeClick(d.id)}
              onPointerEnter={() => setHovered(d.id)}
              onPointerLeave={() => setHovered(null)}
            >
              <Icon name={d.icon} />
              <span className="name">{d.label}</span>
              {isParent && <span className="dep-badge parent-badge">{t('tree.datumBadge')}</span>}
              {eye(d.id)}
            </li>
          );
        })}
        {variables.length > 0 && (
          <li key="parameters" className="tree-row folder parameters" data-tree-parameters onClick={() => setParamsOpen((o) => !o)} onDoubleClick={() => store.openDialog('equations')} title={t('tree.parametersTip')}>
            <span className="twisty">{showVariables ? '▾' : '▸'}</span>
            <span className="fx-icon" aria-hidden>
              ƒx
            </span>
            <span className="name">{t('tree.parameters', { n: doc.variables.length })}</span>
          </li>
        )}
        {params &&
          variables.map((v) => {
            const r = params.variableValue(v);
            return (
              <li key={`var:${v.id}`} className="tree-row variable" data-variable={v.name} onDoubleClick={() => store.openDialog('equations')} title={`${v.name} = ${v.expr}`}>
                <span className="tree-branch-guide" aria-hidden>
                  └──
                </span>
                <span className="name mono">
                  {v.name} = {'value' in r ? formatQuantity(r.value) : r.error}
                </span>
                {v.estimate && (
                  <span className="estimate-mark" data-estimate title={t('tree.estimateTip')}>
                    {t('tree.estimateBadge')}
                  </span>
                )}
              </li>
            );
          })}
        {solids.length > 0 && (
          <li key="bodies" className="tree-row folder">
            <Icon name="body" />
            <span className="name">{t('tree.bodies', { n: solids.length })}</span>
          </li>
        )}
        {solids.map(renderBody)}
        {curves.length > 0 && (
          <li key="curves" className="tree-row folder" data-tree-curves>
            <Icon name="helix" />
            <span className="name">{t('tree.curves', { n: curves.length })}</span>
          </li>
        )}
        {curves.map(renderBody)}
        {doc.features.flatMap((f, i) => {
          if (!matches(f)) return [];
          const startsFolder = !filtering && f.folder !== undefined && doc.features[i - 1]?.folder !== f.folder;
          const hidden = !filtering && f.folder !== undefined && closed.has(f.folder);
          const head = startsFolder ? (
            <li
              key={`folder:${f.folder}`}
              data-bar-slot={i}
              className="tree-row folder-head"
              onClick={() => setClosed((c) => (c.has(f.folder!) ? new Set([...c].filter((x) => x !== f.folder)) : new Set([...c, f.folder!])))}
              onDoubleClick={() => !editing && setRenamingFolder(f.folder!)}
              onDragOver={(e) => moving && e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                if (moving) {
                  // dropped on the name of a folder: the feature joins it, at the end of what it holds (one that is already there only goes to the end)
                  const last = doc.features.reduce((n, g, j) => (g.folder === f.folder ? j : n), -1);
                  store.moveFeature(moving, doc.features.slice(last + 1).find((g) => g.id !== moving)?.id ?? null, f.folder);
                }
                endDrag();
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                if (!editing) setFolderMenu({ x: e.clientX, y: e.clientY, folder: f.folder! });
              }}
            >
              <span className="twisty">{closed.has(f.folder!) ? '▸' : '▾'}</span>
              {renamingFolder === f.folder ? (
                <input
                  className="rename"
                  autoFocus
                  defaultValue={f.folder}
                  onClick={(e) => e.stopPropagation()}
                  onBlur={(e) => {
                    if (e.target.value.trim() && e.target.value.trim() !== f.folder) store.renameFolder(f.folder!, e.target.value.trim());
                    setRenamingFolder(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                    if (e.key === 'Escape') setRenamingFolder(null);
                    e.stopPropagation();
                  }}
                />
              ) : (
                <span className="name">{f.folder}</span>
              )}
            </li>
          ) : null;

          // The bar goes before the first row shown at or after its index. The feature at the index itself may not be shown on its own (a sketch
          // drawn under the feature that uses it, or a feature in a closed folder); placing the bar only there would make it vanish.
          const withBar = (rows: ReactElement[]) => {
            if (barPlaced || filtering || i < barIndex || rows.length === 0) return rows;
            barPlaced = true;
            return [bar, ...rows];
          };

          if (hidden) return withBar(head ? [head] : []);

          // In hierarchy mode, absorbed sketches are rendered under their consuming features
          if (treeMode === 'hierarchy' && !filtering && f.type === 'sketch' && absorbedSketchSet.has(f.id)) {
            return withBar(head ? [head] : []);
          }

          const mainRow = renderRow(f, i);
          const childSketches =
            treeMode === 'hierarchy' && !filtering && !collapsedFeatures.has(f.id)
              ? doc.features.filter((x) => sketchesUnder(f).includes(x.id))
              : [];
          const childRows = childSketches.map((sk) => renderRow(sk, doc.features.indexOf(sk), true, f));

          return withBar([...(head ? [head] : []), mainRow, ...childRows]);
        })}
        {!barPlaced && !filtering && bar}
      </ol>

      {/* Dynamic Reference Visualization (D1.8) Status Bar */}
      {activeRefId && (
        <div className="tree-dependency-bar" aria-live="polite">
          <div className="dep-bar-header">
            <span className="dep-bar-title">{t('tree.depBarTitle')}</span>
            <span className="dep-bar-active">{featureNameOf(activeRefId)}</span>
          </div>
          <div className="dep-bar-groups">
            <div className="dep-group">
              <span className="dep-group-label">{t('tree.depParentsLabel')}</span>
              {activeParents.size === 0 ? (
                <span className="dep-empty">{t('tree.depNoneRoot')}</span>
              ) : (
                [...activeParents].map((pid) => (
                  <button key={pid} type="button" className="dep-chip parent-chip" onClick={() => store.treeClick(pid)} title={t('tree.selectParent', { name: featureNameOf(pid) })}>
                    {featureNameOf(pid)}
                  </button>
                ))
              )}
            </div>
            <div className="dep-group">
              <span className="dep-group-label">{t('tree.depChildrenLabel')}</span>
              {activeChildren.size === 0 ? (
                <span className="dep-empty">{t('tree.depNone')}</span>
              ) : (
                [...activeChildren].map((cid) => (
                  <button key={cid} type="button" className="dep-chip child-chip" onClick={() => store.treeClick(cid)} title={t('tree.selectChild', { name: featureNameOf(cid) })}>
                    {featureNameOf(cid)}
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onPointerDown={(e) => e.stopPropagation()}>
          {/* the commands a right click on the feature's faces offers too (ADR 0176): the feature is the one selected, so they work on it */}
          <MenuEntries items={[{ ...command(store.getState(), 'edit-feature'), ...(menu.feature.type === 'sketch' ? { label: t('tree.editSketch') } : {}) } as MenuEntry].filter(enabledEntry)} onClose={() => setMenu(null)} />
          {menu.feature.type === 'sketch' && doc.features.indexOf(menu.feature) < rollback && (
            <li onClick={act(() => store.beginEditSketchPlane(menu.feature.id))}>{t('tree.editSketchPlane')}</li>
          )}
          {/* Recognize Features (F2.4, ADR 0239): the same as the button of the imported body panel */}
          {menu.feature.type === 'importedBody' && !menu.feature.suppressed && doc.features.indexOf(menu.feature) < rollback && (
            <li data-action="recognize-features" onClick={act(() => void store.recognizeFeatures(menu.feature.id))}>{t('recognize.run')}</li>
          )}
          {menu.feature.suppressed ? (
            <>
              <li onClick={act(() => store.suppress(menu.feature.id, 'unsuppress'))}>{t('tree.unsuppress')}</li>
              <li onClick={act(() => store.suppress(menu.feature.id, 'unsuppressWithDependents'))}>{t('tree.unsuppressDeps')}</li>
            </>
          ) : (
            <MenuEntries items={[command(store.getState(), 'suppress-feature')]} onClose={() => setMenu(null)} />
          )}
          <MenuEntries items={[command(store.getState(), 'toggle-visibility')].filter(enabledEntry)} onClose={() => setMenu(null)} />
          <li onClick={act(() => setRenamingFeature(menu.feature.id))}>{t('tree.renameFeature')}</li>
          <li onClick={act(() => setNoting(menu.feature))}>{t('tree.editNote')}</li>
          <li data-action="toggle-estimate" onClick={act(() => store.execute({ type: 'setFeatureNote', featureId: menu.feature.id, estimate: !menu.feature.estimate }))}>
            {t(menu.feature.estimate ? 'tree.unmarkEstimate' : 'tree.markEstimate')}
          </li>
          {menu.feature.folder ? <li onClick={act(() => store.leaveFolder(menu.feature.id))}>{t('tree.leaveFolder')}</li> : <li onClick={act(() => store.newFolder(menu.feature.id))}>{t('tree.intoFolder')}</li>}
          <MenuEntries items={[command(store.getState(), 'delete-feature')]} onClose={() => setMenu(null)} />
          <li className="separator" />
          <li onClick={act(() => store.rollTo(menu.feature.id))}>{t('tree.rollHere')}</li>
          {doc.rollbackIndex !== null && <li onClick={act(() => store.rollTo(null))}>{t('tree.rollEnd')}</li>}
          <li className="separator" />
          <li onClick={act(() => setRelations(menu.feature))}>{t('tree.relations')}</li>
          {(statusOf(menu.feature.id)?.status === 'error' || statusOf(menu.feature.id)?.warnings) && <li onClick={act(() => store.showWhatsWrong(true))}>{t('tree.whatsWrong')}</li>}
        </ContextMenu>
      )}

      {bodyMenu &&
        (() => {
          const b = bodies.find((x) => x.id === bodyMenu.id);
          if (!b) return null;
          const done = (fn: () => void) => () => {
            setBodyMenu(null);
            fn();
          };
          return (
            <ContextMenu x={bodyMenu.x} y={bodyMenu.y} onPointerDown={(e) => e.stopPropagation()}>
              <MenuEntries items={[command(store.getState(), 'toggle-visibility')]} onClose={() => setBodyMenu(null)} />
              <li onClick={done(() => setRenaming(b.id))}>{t('tree.rename')}</li>
              <li onClick={done(() => store.setBody(b.id, { reference: !b.reference }))}>{t(b.reference ? 'tree.unmakeReference' : 'tree.makeReference')}</li>
              {b.locked ? (
                <li onClick={done(() => store.setBody(b.id, { locked: false }))}>{t('tree.unlock')}</li>
              ) : (
                !b.surface && !b.curve && <li data-action="design-mating" onClick={done(() => void store.designMatingPart(b.id))}>{t('tree.designMating')}</li>
              )}
            </ContextMenu>
          );
        })()}

      {folderMenu && (
        <ContextMenu x={folderMenu.x} y={folderMenu.y} onPointerDown={(e) => e.stopPropagation()}>
          <li
            onClick={() => {
              setRenamingFolder(folderMenu.folder);
              setFolderMenu(null);
            }}
          >
            {t('tree.renameFolder')}
          </li>
          <li
            onClick={() => {
              store.renameFolder(folderMenu.folder, null);
              setFolderMenu(null);
            }}
          >
            {t('tree.dissolveFolder')}
          </li>
        </ContextMenu>
      )}

      {noting && <NoteDialog feature={noting} onClose={() => setNoting(null)} />}
      {relations && <Relations feature={relations} onClose={() => setRelations(null)} />}
    </div>
  );
}

/** Parent/child dialog (B2.3, D1.3). Relations are derived from references, never stored. */
function Relations({ feature, onClose }: { feature: Feature; onClose: () => void }) {
  const doc = useStore((s) => s.doc);
  const deps = dependencies(doc);
  const name = (id: Id) => doc.features.find((f) => f.id === id)?.name ?? id;
  const parents = deps.parents.get(feature.id) ?? [];
  const children = deps.children.get(feature.id) ?? [];
  return (
    <div className="modal-backdrop" onPointerDown={onClose}>
      <div className="modal" role="dialog" aria-label={t('relations.title')} onPointerDown={(e) => e.stopPropagation()}>
        <h3>{t('relations.titleFor', { name: feature.name })}</h3>
        <div className="relations">
          <section>
            <h4>{t('relations.parents')}</h4>
            <ul>{parents.length ? parents.map((p) => <li key={p}>{name(p)}</li>) : <li className="muted">{t('relations.none')}</li>}</ul>
          </section>
          <section>
            <h4>{t('relations.children')}</h4>
            <ul>{children.length ? children.map((c) => <li key={c}>{name(c)}</li>) : <li className="muted">{t('relations.none')}</li>}</ul>
          </section>
        </div>
        <div className="modal-actions">
          <button onClick={onClose}>{t('relations.close')}</button>
        </div>
      </div>
    </div>
  );
}

/** Comment and tag of a feature (D1.7). */
function NoteDialog({ feature, onClose }: { feature: Feature; onClose: () => void }) {
  const [comment, setComment] = useState(feature.comment ?? '');
  const [tag, setTag] = useState(feature.tag ?? '');
  const save = () => {
    store.execute({ type: 'setFeatureNote', featureId: feature.id, comment, tag });
    onClose();
  };
  return (
    <div className="modal-backdrop" onPointerDown={onClose}>
      <div className="modal" role="dialog" aria-label={t('note.title')} onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <h3>{t('note.titleFor', { name: feature.name })}</h3>
        <label className="pm-row">
          <span>{t('note.tag')}</span>
          <input value={tag} autoFocus onChange={(e) => setTag(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        </label>
        <label className="pm-row">
          <span>{t('note.comment')}</span>
          <textarea rows={4} value={comment} onChange={(e) => setComment(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
        </label>
        <div className="modal-actions">
          <button className="primary" onClick={save}>
            {t('note.save')}
          </button>
          <button onClick={onClose}>{t('note.cancel')}</button>
        </div>
      </div>
    </div>
  );
}
