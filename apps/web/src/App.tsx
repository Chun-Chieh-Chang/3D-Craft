import { getLocale, subscribeLocale } from '@3db/i18n';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { installShortcuts } from './actions';
import { store, useStore, useWindowTitle } from './state/store';
import { AssemblyTree } from './components/AssemblyTree';
import { AssemblyViewport } from './components/AssemblyViewport';
import { CommandBar } from './components/CommandBar';
import { AppearanceDialog, AutoDrawingDialog, EquationsDialog, OptionsDialog, IgesOptionsDialog, MeshOptionsDialog, PropertiesDialog, ShortcutsDialog, StepOptionsDialog, StlImportDialog, StlOptionsDialog, TemplateDialog } from './components/ParametersDialogs';
import { BrowserProjectsDialog, ProjectFileDialog } from './components/BrowserProjects';
import { DeleteComponentsDialog, DeleteDialog, DxfImportDialog, FolderDialog, MissingFilesDialog, DetachFileDialog, RecoveryDialog, UnpackDialog, UnsavedDialog, WhatsWrongDialog } from './components/Dialogs';
import { FeatureTree } from './components/FeatureTree';
import { HelpPanel } from './components/HelpPanel';
import { currentTopicId, topicOf } from './help/context';
import { installHelp } from './help/install';
import { InsertComponentPanel } from './components/InsertComponentPanel';
import { MatePanel } from './components/MatePanel';
import { MovePanel } from './components/MovePanel';
import { PatternPanel } from './components/PatternPanel';
import { BomDialog } from './components/BomDialog';
import { PhysicalDialog } from './components/PhysicalDialog';
import { AiControlDialog } from './components/AiControlDialog';
import { CheckDialog } from './components/CheckDialog';
import { DrawingPanel, DrawingTaskPane } from './components/DrawingPanel';
import { DrawingViewport } from './components/DrawingViewport';
import { ExplodePanel } from './components/ExplodePanel';
import { MotionPanel } from './components/MotionPanel';
import { FormSubPanel } from './components/FormSubPanel';
import { PropertyManager } from './components/PropertyManager';
import { SelectionPanel } from './components/SelectionPanel';
import { assemblySelection, pickKey } from './state/selectionFacts';
import { NoticeToast } from './components/NoticeToast';
import { ShutdownOverlay } from './components/ShutdownOverlay';
import { StatusBar } from './components/StatusBar';
import { Viewport } from './components/Viewport';
import { ViewOrientationDialog } from './components/ViewOrientationDialog';
import { WorkspaceLayout } from './components/WorkspaceLayout';

export function App() {
  // The whole tree is drawn again when the language changes: texts are read when drawn (see strings.ts).
  const locale = useSyncExternalStore(subscribeLocale, getLocale);
  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);
  const assembly = useStore((s) => s.active === 'assembly');
  const drawing = useStore((s) => s.active === 'drawing');
  /** The part being edited in place in the open assembly (ADR 0274 §4): the assembly stays the document and is locked. */
  const editingPart = useStore((s) => s.editingPart);
  const inserting = useStore((s) => !!s.asm?.insert);
  const mating = useStore((s) => !!s.asm?.mate);
  const moving = useStore((s) => !!s.asm?.move);
  const patterning = useStore((s) => !!s.asm?.pattern);
  const exploding = useStore((s) => !!s.asm?.explode);
  const forming = useStore((s) => !!s.asm?.formSub);
  const studying = useStore((s) => !!s.asm?.motion);
  const partEditing = useStore((s) => s.editing);
  const editing = editingPart ? !!partEditing : assembly ? inserting || mating || moving || patterning || exploding || forming || studying : !!partEditing;
  const title = useWindowTitle();
  // The part and assembly panels get the same two tabs as a drawing (ADR 0133). A session opens the PropertyManager tab by itself; the FeatureManager tab
  // stays available, so the tree can be looked at without leaving the session (this relaxes ADR 0034 決定 9, which hid the tree for the whole session).
  const [panel, setPanel] = useState<'tree' | 'properties'>('tree');
  // A feature's parameters are edited outside the left panel (ADR 0300): docked on the right of the graphics area, or in a floating card.
  const parameterPanel = useStore(s => s.options.parameterPanel);
  const floating = (!assembly || editingPart !== null) && partEditing?.kind === 'feature';
  useEffect(() => {
    setPanel(editing && !floating ? 'properties' : 'tree');
  }, [editing, floating]);
  // The docked panel takes its 280 px from the graphics area, and gives them back: the view keeps its left edge across that change, so the model
  // does not jump under the pointer when a session opens or ends (ADR 0300). Set in the commit that moves the column, before the view's resize is seen.
  const docked = floating && parameterPanel === 'right';
  const wasDocked = useRef(docked);
  useLayoutEffect(() => {
    if (wasDocked.current !== docked) store.viewer?.keepLeftEdgeOnNextResize();
    wasDocked.current = docked;
  }, [docked]);
  // What is picked in a part with no session open (plan §2.2): the PropertyManager tab comes alive for it, a pick in the graphics area brings it
  // forward the way a drawing's panel does (a pick in the tree stays in the tree), and letting go of everything goes back to the tree. An assembly
  // is the same story: the component clicked in the view brings it forward, a component or a mate picked in the tree only makes the tab reachable.
  const selectedFace = useStore((s) => s.selectedFace);
  const selectedElements = useStore((s) => s.selectedElements);
  const selected = useStore((s) => s.selected);
  const asm = useStore((s) => s.asm);
  const asmViewPick = useStore((s) => s.asm?.viewPick ?? null);
  const asmFeaturePick = useStore((s) => s.asm?.featurePick ?? null);
  const asmSelected = useStore((s) => s.asm?.selected ?? null);
  const asmPick = assembly ? assemblySelection(asmViewPick, asmSelected, asm!.doc) : { kind: 'none' as const };
  const pick = pickKey(selectedFace, selectedElements);
  const picked = !!pick;
  const partSelection = picked || (!assembly && !!selected);
  const asmPicked = assembly && asmPick.kind !== 'none' && asmPick.fromView; // from the graphics area: brings the properties forward
  const asmReachable = assembly && asmPick.kind !== 'none'; // from the tree: the tab comes alive, the page stays
  useEffect(() => {
    if (editing) return;
    if (asmFeaturePick) setPanel('tree');
    else if (picked || asmPicked) setPanel('properties');
    else if (!selected && !asmReachable) setPanel('tree');
  }, [picked, selected, editing, asmFeaturePick, asmPicked, asmReachable]);
  useEffect(() => installShortcuts(), []);
  useEffect(() => installHelp({ currentTopic: currentTopicId, hasTopic: (id) => topicOf(id) !== null }), []);
  useEffect(() => {
    document.title = title;
  }, [title]);
  return (
    <div className="app">
      <CommandBar />
      <WorkspaceLayout drawing={drawing} editing={editing && !floating} parameters={docked ? <PropertyManager docked /> : undefined} sidebar={<>
          {/* a drawing has tabs of its own, which work (D-I1b, ADR 0133) */}
          {!drawing && (
            <div className="sw-tabs" role="tablist">
              <button type="button" role="tab" aria-selected={panel === 'tree'} className={panel === 'tree' ? 'active' : ''} onClick={() => setPanel('tree')}>
                FeatureManager
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={panel === 'properties'}
                className={panel === 'properties' ? 'active' : ''}
                disabled={!editing && !partSelection && !asmReachable}
                onClick={() => setPanel('properties')}
              >
                PropertyManager
              </button>
            </div>
          )}
          {drawing ? (
            <DrawingPanel />
          ) : (
            <div className="sw-panel">
              {/* Both panes stay in the page and the tab only hides one (the plan's §2.4): the fields of a session, which a script or a test reaches for, are never
                  taken away by looking at the tree. Each pane is the one a drawing lays out (ADR 0133), so the two sidebars look the same. */}
              <div className="sw-pane" hidden={panel !== 'tree'}>
                {/* a part edited in place in the assembly has the part's tree (ADR 0274 §4) */}
                {editingPart ? <FeatureTree /> : assembly ? <AssemblyTree /> : <FeatureTree />}
              </div>
              <div className="sw-pane" hidden={panel !== 'properties'}>
                {editingPart ? (
                  /* the part being edited in place: its own PropertyManager and its own selection */
                  partEditing ? <PropertyManager /> : <SelectionPanel />
                ) : assembly ? (
                  mating ? (
                    <MatePanel />
                  ) : inserting ? (
                    <InsertComponentPanel />
                  ) : moving ? (
                    <MovePanel />
                  ) : patterning ? (
                    <PatternPanel />
                  ) : exploding ? (
                    <ExplodePanel />
                  ) : forming ? (
                    <FormSubPanel />
                  ) : studying ? (
                    <MotionPanel />
                  ) : (
                    /* no session: what is picked in the view or the tree, as in a part (plan §2.2) */
                    <SelectionPanel />
                  )
                ) : partEditing ? (
                  <PropertyManager />
                ) : (
                  <SelectionPanel />
                )}
              </div>
            </div>
          )}
      </>}>
        {/* the assembly stays on the screen while a part of it is edited in place; the part takes the graphics area while
            a feature of it is being edited, because the editing needs the part's own geometry (ADR 0274 §4) */}
        {drawing ? <DrawingViewport /> : editingPart && partEditing ? <Viewport /> : assembly ? <AssemblyViewport /> : <Viewport />}
        {drawing && <DrawingTaskPane />}
      </WorkspaceLayout>
      <StatusBar />
      <NoticeToast />
      <HelpPanel />
      <DeleteDialog />
      <DxfImportDialog />
      <DeleteComponentsDialog />
      <WhatsWrongDialog />
      <EquationsDialog />
      <PropertiesDialog />
      <BomDialog />
      <PhysicalDialog />
      <AiControlDialog />
      <CheckDialog />
      <AppearanceDialog />
      <StepOptionsDialog />
      <IgesOptionsDialog />
      <StlOptionsDialog />
      <AutoDrawingDialog />
      <MeshOptionsDialog />
      <StlImportDialog />
      <TemplateDialog />
      <ShortcutsDialog />
      <OptionsDialog />
      <ViewOrientationDialog />
      <UnsavedDialog />
      <RecoveryDialog />
      <FolderDialog />
      <UnpackDialog />
      <BrowserProjectsDialog />
      <ProjectFileDialog />
      <MissingFilesDialog />
      <DetachFileDialog />
      <ShutdownOverlay />
    </div>
  );
}
