import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { imageBitmapOf } from '../state/pictures';
import { t } from '@3db/i18n';
import { ModelDimensions } from './ModelDimensions';
import { ExtrudePreviewHandle } from './ExtrudePreviewHandle';
import { InstantDepthHandle } from './InstantDepthHandle';
import { DATUM_PLANES, findFeature, isDimension, isShown, ORIGIN_KEY, Parameters, settingsOf, type DatumPlaneName, type Id, type Feature, type PlaneFrame, type Ref } from '@3db/model';
import { ownerFeatures } from '@3db/naming';
import { cubeFacets, Viewer, type DatumDisplay, type DisplayMode, type OverlayFill, type PlaneDisplay, type SectionPlane, type SketchOverlay, type StandardView } from '@3db/render';
import { ACTIONS, shortcutOf } from '../actions';
import { chosen, pickable, prompt } from '../state/datumSlots';
import { layoutSketchDimensions, measuredText, sample } from '@3db/sketch/interact';
import { sameContour } from '@3db/sketch/profiles';
import { buildOverlay, dimensionLabel, SKETCH_COLORS } from '../sketcher/overlay';
import type { EntryView } from '../sketcher/controller';
import type { P2 } from '@3db/sketch';
import { store, useSketcherView, useStore } from '../state/store';
import { resolveActiveRotationAxis } from '../state/axisPreview';
import { FEATURE_LABEL, PICK_FILTER_LABEL } from '../strings';
import type { RebuildPayload } from '../worker/protocol';
import { topologyOf } from '../state/selectionSets';
import { entry, partMenu, sketchMenu, withGrid, type MenuEntry, type PartTarget } from '../contextMenus';
import { GraphicsMenu } from './GraphicsMenu';
import { Icon } from './Icon';
import { draftColors, thicknessColors, undercutColors, CAVITY_COLORS, CAVITY_LEADERS } from '../state/analysis';
import { DraftPanel } from './DraftPanel';
import { ThicknessPanel } from './ThicknessPanel';
import { FlatPanel } from './FlatPanel';
import { OutlineCheckPanel } from './OutlineCheckPanel';
import { UndercutPanel } from './UndercutPanel';
import { MeasurePanel } from './MeasurePanel';
import { CavityPanel } from './CavityPanel';

/**
 * The radio state of a filter kind (ADR 0145): it alone is on. All on (nothing filtered) or a mixed combo left over from the old checkbox UI: no kind
 * is "the" one, so nothing shows pressed — the first click snaps to radio.
 */
const aloneOn = (f: { faces: boolean; edges: boolean; vertices: boolean; planes: boolean }, k: 'faces' | 'edges' | 'vertices' | 'planes') =>
  f[k] && (Object.keys(f) as ('faces' | 'edges' | 'vertices' | 'planes')[]).every((o) => o === k || !f[o]);


/**
 * What the graphics area picks during a PropertyManager session, what it shows as already picked
 * (the SolidWorks selection boxes), and the prompt. Outside sessions faces are picked for selection.
 */
function picking(feature: Feature | undefined, editing: boolean, modelTool: 'convert' | 'pierce' | 'intersect' | 'silhouette' | null = null, measuring = false, attaching = false) {
  // reference geometry (C3.2–C3.5): what its empty selection boxes take, and what they hold
  // a sketch whose plane is being edited takes the vertex or point and the edge or axis its attachment is made from (ADR 0181)
  const datum = attaching && feature?.type === 'sketch' ? feature : feature?.type === 'refPlane' || feature?.type === 'refAxis' || feature?.type === 'refPoint' || feature?.type === 'coordSys' || feature?.type === 'pattern' || feature?.type === 'mirror' || feature?.type === 'helix' ? feature : undefined;
  // what the empty boxes take (kinds) and what they already hold (the elements) — the two are different shapes, so they are kept apart
  const want = datum ? pickable(datum) : null;
  const slots = datum ? { ...chosen(datum), prompt: prompt(datum) } : null;
  // the end of an extrusion that is a face, a vertex or a body: what is clicked on the model goes to the direction that is waiting for it
  const sectionClearance = feature?.type === 'sectionClearance';
  const ends = feature?.type === 'extrude' || sectionClearance ? [feature.dir1, feature.dir2].flatMap((d) => (d ? [d] : [])) : [];
  const endFaces = ends.flatMap((d) => (d.type === 'upToFace' || d.type === 'offsetFromFace' ? [d.face] : []));
  const endVertices = ends.flatMap((d) => (d.type === 'upToVertex' ? [d.vertex] : []));
  const endBody = ends.some((d) => d.type === 'upToBody');
  const upTo = endFaces.length > 0 || endVertices.length > 0 || endBody ? ends : null;
  const edgeFeature = feature?.type === 'fillet' || feature?.type === 'chamfer' || feature?.type === 'fillSurface' || feature?.type === 'flatSurface' || feature?.type === 'extendSurface' || feature?.type === 'edgeFlange' || feature?.type === 'hem' ? feature : null;
  /** A face fillet or a full round fillet takes groups of faces, not edges. */
  const byGroups = feature?.type === 'fillet' && !!feature.kind && feature.kind !== 'constant';
  const faceFeature = feature?.type === 'deleteFace' || feature?.type === 'moveFace' || feature?.type === 'shell' || feature?.type === 'draft' || feature?.type === 'offsetSurface' || feature?.type === 'splitLine' || feature?.type === 'trimSurface' || feature?.type === 'mutualTrim' || feature?.type === 'lipGroove' ? feature : null;
  const surfaceEdges=feature?.type==='ruledSurface'||feature?.type==='radiatedSurface';
  const surfaceFaces=sectionClearance||feature?.type==='gear'||feature?.type==='rack'||feature?.type==='replaceFace'||feature?.type==='radiatedSurface';
  const projection = feature?.type === 'projectedCurve' && feature.mode === 'sketchOnFaces' ? feature : null;
  const combine = feature?.type === 'combine' || feature?.type === 'knit' || feature?.type === 'thicken' || feature?.type === 'cutWithSurface';
  const axisRef: Ref | null =
    feature?.type === 'thread' || feature?.type === 'knurl'
      ? typeof feature.axis === 'object' && feature.axis.name
        ? feature.axis
        : null
      : feature?.type === 'moveCopyBody' && typeof feature.rotationAxis === 'object' && feature.rotationAxis.name
        ? feature.rotationAxis
        : null;
  const prompt_ = combine
    ? t(feature?.type === 'knit' ? 'pick.knit' : feature?.type === 'thicken' ? 'pick.thicken' : feature?.type === 'cutWithSurface' ? 'pick.cutWithSurface' : 'pick.combine')
    : faceFeature
    ? t(faceFeature.type === 'deleteFace' ? 'pick.deleteFace' : faceFeature.type === 'shell' ? 'pick.shell' : faceFeature.type === 'draft' ? 'pick.draft' : faceFeature.type === 'offsetSurface' ? 'pick.offsetSurface' : faceFeature.type === 'splitLine' ? 'pick.splitLine' : faceFeature.type === 'trimSurface' ? 'pick.trimSurface' : faceFeature.type === 'mutualTrim' ? 'pick.mutualTrim' : faceFeature.type === 'lipGroove' ? 'pick.lipGroove' : 'pick.moveFace')
    : edgeFeature
    ? byGroups
      ? t('pick.filletGroups')
      : t(edgeFeature.type === 'fillet' || edgeFeature.type === 'chamfer' ? 'pick.edgesOrFaces' : 'pick.edges', { what: FEATURE_LABEL[edgeFeature.type] })
    : upTo
      ? t('pick.extrudeEnd')
      : (slots?.prompt ?? null);
  return {
    // with nothing being edited, edges and vertices can be picked too (ADR 0117): they are what the next command starts with
    edges: surfaceEdges || !!projection || (!!edgeFeature && !byGroups) || !!want?.edges || modelTool !== null || measuring || !editing,
    faces: surfaceFaces || !!projection || !editing || modelTool === 'convert' || (modelTool === 'intersect' || modelTool === 'silhouette') || !!upTo || !!faceFeature || combine || !!want?.faces || measuring || edgeFeature?.type === 'fillet' || edgeFeature?.type === 'chamfer',
    vertices: !!want?.vertices || endVertices.length > 0 || measuring || !editing || modelTool === 'convert',
    pickedEdges: [
      ...(byGroups ? [] : edgeFeature ? (edgeFeature.type === 'edgeFlange' || edgeFeature.type === 'hem' ? (edgeFeature.edge.name ? [edgeFeature.edge] : []) : edgeFeature.edges) : (slots?.edges ?? [])),
      ...(axisRef?.kind === 'edge' ? [axisRef] : []),
    ],
    pickedFaces: [
      ...(projection ? (projection.faces ?? []) : edgeFeature?.type === 'fillet' ? [...(edgeFeature.faces ?? []), ...(edgeFeature.faces2 ?? []), ...(edgeFeature.center ?? [])] : edgeFeature?.type === 'chamfer' ? (edgeFeature.faces ?? []) : faceFeature ? (faceFeature.type === 'shell' ? [...faceFeature.faces, ...(faceFeature.faceThickness ?? []).map((x) => x.face)] : faceFeature.type === 'deleteFace' || faceFeature.type === 'offsetSurface' ? faceFeature.faces : faceFeature.type === 'draft' ? [faceFeature.neutral, ...faceFeature.faces] : faceFeature.type === 'mutualTrim' ? (faceFeature.discard ?? []) : [faceFeature.face]) : upTo ? endFaces : (slots?.faces ?? [])),
      ...(axisRef?.kind === 'face' ? [axisRef] : []),
    ],
    pickedVertices: slots ? slots.vertices : endVertices,
    /** Default and reference planes, axes and points the geometry being defined is based on: they are drawn while they are used. */
    referenceDatums: slots?.datums ?? [],
    /** A shown plane takes the click when nothing is being edited or measured (it becomes the selection), or when a box of a reference geometry wants one (ADR 0127). */
    planes: sectionClearance || (!editing && !measuring) || (want?.planes ?? false) || modelTool === 'convert',
    /** The same for an axis, a point or a coordinate system: their boxes, or nothing going on at all (ADR 0127). */
    datums: (!editing && !measuring) || (want?.edges ?? false) || (want?.vertices ?? false) || modelTool === 'convert',
    prompt: projection ? t('projection.hint') : measuring ? t('measure.prompt') : prompt_,
  };
}

/**
 * Graphics area (D4, D5): viewer, heads-up view toolbar, face selection, reference planes, element
 * picking for the feature being edited (edges of a fillet or chamfer, the end face of 「成形至某一面」,
 * faces, edges and vertices of a reference plane), and the sketch overlay with its tools while a
 * sketch is being edited.
 * Picked indices are resolved against the payload whose mesh is on screen — never against a newer
 * or older result — so an index can only ever name the element the user actually clicked.
 */

export function Viewport() {
  const host = useRef<HTMLDivElement>(null);
  const displayed = useRef<RebuildPayload | null>(null);
  const overlay = useRef<SketchOverlay | null>(null);
  /** The overlay the dimension box reads while it is open: state, since the ref is built after the render and the box would otherwise be one build behind (ADR 0212). */
  const [editorOverlay, setEditorOverlay] = useState<SketchOverlay | null>(null);
  const sketchingRef = useRef(false);
  /** The fitRequest the view was last fitted for: a new or opened part is fitted once its model arrives. */
  const fittedFor = useRef(-1);
  const result = useStore((s) => s.result);
  const editing = useStore((s) => s.editing);
  const doc = useStore((s) => s.doc);
  const selectedFace = useStore((s) => s.selectedFace);
  const selectedElements = useStore((s) => s.selectedElements);
  const selected = useStore((s) => s.selected);
  const sketchSolve = useStore((s) => s.sketchSolve);
  const dimensionEdit = useStore((s) => s.dimensionEdit);
  const bootMs = useStore((s) => s.bootMs);
  const bootError = useStore((s) => s.bootError);
  const fitRequest = useStore((s) => s.fitRequest);
  const view = useSketcherView();
  const contourPick = useStore((s) => s.contourPick);
  const contourHover = useStore((s) => s.contourHover);
  const gridVisible = useStore(s => s.options.showGrid);
  const gridSpacing = useStore(s => s.options.snap.gridSpacing);
  const documentSerial=useStore(s=>s.documentSerial);
  useEffect(()=>{setModelDimensions(null);store.viewer?.setGridPlane(null);},[documentSerial]);
  const [modelDimensions,setModelDimensions] = useState<{id:string;faceName:string}|null>(null);
  const [hover, setHover] = useState(-1);
  const [hoverFace, setHoverFace] = useState(-1);
  const [hoverVertex, setHoverVertex] = useState(-1);
  const [viewTick, setViewTick] = useState(0);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuEntry[]; what: string } | null>(null);
  const closeMenu = useCallback(() => setMenu(null), []);
  const pickFilter = useStore((s) => s.pickFilter);
  const sketching = editing?.kind === 'sketch';
  sketchingRef.current = sketching;

  useEffect(() => { store.viewer?.setGridVisible(gridVisible && !sketching, gridSpacing); }, [gridVisible, gridSpacing, sketching, bootMs]);

  useEffect(() => {
    const edgeRef = (edge: number): Ref | null => {
      const r = displayed.current;
      const name = r?.edgeNames[edge];
      const fingerprint = r?.edgeFingerprints[edge];
      return name && fingerprint ? { kind: 'edge', name, fingerprint } : null;
    };
    const faceRef = (face: number): Ref | null => {
      const r = displayed.current;
      const name = r?.faceNames[face];
      const fingerprint = r?.faceFingerprints[face];
      return name && fingerprint ? { kind: 'face', name, fingerprint } : null;
    };
    const vertexRef = (vertex: number): Ref | null => {
      const r = displayed.current;
      const name = r?.vertexNames[vertex];
      const fingerprint = r?.vertexFingerprints[vertex];
      return name && fingerprint ? { kind: 'vertex', name, fingerprint } : null;
    };
    const idOf = (key: string) => key.slice(key.indexOf(':') + 1);
    const clickFace = (face: number, additive = false) => {
      if (store.getState().measure) return store.measurePick('face', face, null);
      const ref = faceRef(face);
      if (store.getState().editing) {
        if (ref) store.pick(ref);
      } else if (additive && ref) store.selectElement(ref, true);
      else store.selectFace(ref);
    };
    const viewer = new Viewer(host.current!, {
      onEdgeHover: setHover,
      onEdgeClick: (edge, additive) => {
        if (store.getState().measure) return store.measurePick('edge', edge, null);
        const ref = edgeRef(edge);
        if (store.getState().editing) {
          if (ref) store.pick(ref);
        } else store.selectElement(ref, additive);
      },
      onFaceHover: setHoverFace,
      onFaceClick: clickFace,
      onFaceDoubleClick: face => {
        if(store.getState().editing || store.getState().measure)return;
        const name=displayed.current?.faceNames[face];
        const id=name&&ownerFeatures(name).find(id=>store.getState().doc.features.some(f=>f.id===id));
        if(id&&name)setModelDimensions({id,faceName:name});
      },
      onBoxSelect: (box, additive) => store.selectElements([
        ...box.faces.flatMap(i=>{const ref=faceRef(i);return ref?[ref]:[];}),
        ...box.edges.flatMap(i=>{const ref=edgeRef(i);return ref?[ref]:[];}),
        ...box.vertices.flatMap(i=>{const ref=vertexRef(i);return ref?[ref]:[];}),
      ],additive),
      // A plane clicked in the graphics area is the selection, or goes into the box of the plane being defined (ADR 0127)
      onPlaneClick: (key) => store.treeClick(key),
      onDatumClick: (key) => store.treeClick(key),
      onContextMenu: (x, y) => {
        const rect = host.current?.getBoundingClientRect();
        if (!rect) return;
        const r = displayed.current;
        const topo = r && topologyOf(r);
        const el = r && topo ? viewer.elementsAt(x, y) : { vertex: -1, edge: -1, face: -1 };
        // the selection tools of a PropertyManager session (D5.6): the loop, the tangent chain, the faces behind
        const selection: MenuEntry[] = [];
        if (r && topo) {
          const kind = store.multiPickKind();
          const refs = (indices: number[], of: 'edge' | 'face') => indices.flatMap((i) => { const ref = of === 'edge' ? edgeRef(i) : faceRef(i); return ref ? [ref] : []; });
          const add = (list: Ref[]) => () => void store.pickMany(list);
          if (kind === 'edge' && el.edge >= 0) {
            selection.push(entry('select-tangent-edges', t('select.tangentEdges'), add(refs(topo.tangentEdges(el.edge), 'edge'))));
            for (const f of topo.edgeFaces[el.edge] ?? []) selection.push(entry(`select-loop-${f}`, t('select.loopOf', { name: r.faceNames[f] ?? '' }), add(refs(topo.loop(f, el.edge), 'edge'))));
          }
          if (kind === 'face' && el.face >= 0) selection.push(entry('select-tangent-faces', t('select.tangentFaces'), add(refs(topo.tangentFaces(el.face), 'face'))));
          const stack = el.face >= 0 ? viewer.facesAt(x, y) : [];
          if (stack.length > 1) selection.push({ kind: 'submenu', id: 'select-other', label: t('select.other', { count: stack.length }), items: stack.map((f, i) => entry(`select-other-${i}`, t('select.otherFace', { n: i + 1, name: r.faceNames[f] ?? '' }), () => clickFace(f))) });
        }
        // what is under the pointer is chosen first (ADR 0176), unless it already is among what is chosen; the commands work on it
        const s = store.getState();
        const at: PartTarget = el.vertex >= 0 ? { kind: 'vertex', index: el.vertex } : el.edge >= 0 ? { kind: 'edge', index: el.edge } : el.face >= 0 ? { kind: 'face', index: el.face } : null;
        if (at && s.editing === null && !s.measure) {
          const ref = at.kind === 'face' ? faceRef(at.index) : at.kind === 'edge' ? edgeRef(at.index) : vertexRef(at.index);
          if (ref && at.kind === 'face' && s.selectedFace?.name !== ref.name) store.selectFace(ref);
          else if (ref && at.kind !== 'face' && !s.selectedElements.some((x) => x.kind === ref.kind && x.name === ref.name)) store.selectElement(ref, false);
        }
        const items = withGrid(partMenu(store.getState(), at, selection), store.getState().options.showGrid);
        if (items.length > 0) setMenu({ x: x - rect.left, y: y - rect.top, items, what: at?.kind ?? 'empty' });
        else setMenu(null);
      },
      // While a sketch is edited a tool owns the left button: the right click is the sketch's menu (ADR 0176) — what is under the pointer chosen first with
      // the select tool, else 結束目前的工具 and the 快速抓取 (S-4)
      onToolContextMenu: (x, y) => {
        const sketcher = store.sketcher;
        const sketch = store.editedSketch();
        const frame = sketch && store.frameOf(sketch);
        const rect = host.current?.getBoundingClientRect();
        if (!sketcher || !sketch || !frame || !rect) return setMenu(null);
        const p = viewer.planePoint(x, y, frame);
        const hit = p && sketcher.getView().tool === 'select' ? sketcher.contextPick({ p, px: viewer.pixelSize(), ctrl: false, shift: false }) : null;
        const items = withGrid(sketchMenu(store.getState(), sketcher, sketch, hit), store.getState().options.showGrid);
        setMenu({ x: x - rect.left, y: y - rect.top, items, what: sketcher.getView().tool !== 'select' ? 'sketch-tool' : hit ? 'sketch-entity' : 'sketch-empty' });
      },
      onVertexHover: setHoverVertex,
      // a reference mesh clicked while measuring (ADR 0268)
      onReferenceMeshClick: (hit) => store.measurePickMesh(hit),
      onVertexClick: (vertex, additive) => {
        if (store.getState().measure) return store.measurePick('vertex', vertex, null);
        const ref = vertexRef(vertex);
        if (store.getState().editing) {
          if (ref) store.pick(ref);
        } else store.selectElement(ref, additive);
      },
      // Screen-sized parts of the sketch overlay (dimension offsets, arrows) follow the zoom.
      onViewChange: () => sketchingRef.current && setViewTick((t) => t + 1),
      onLabelClick: (key, additive) => {
        if (key.startsWith('dim:') || key.startsWith('rel:')) store.sketcher?.select([idOf(key)], additive);
      },
      onLabelDoubleClick: (key) => {
        if (key.startsWith('dim:')) store.editDimension(idOf(key));
      },
      onLabelDrag: (key, x, y) => {
        if (!key.startsWith('dim:')) return;
        const sketch = store.editedSketch();
        const frame = sketch && store.frameOf(sketch);
        const p = frame ? viewer.planePoint(x, y, frame) : null;
        if (p) store.sketcher?.moveDimensionLabel(idOf(key), p);
      },
    });
    store.viewer = viewer;
    const gridOptions = store.getState().options;
    viewer.setGridVisible(gridOptions.showGrid && !sketchingRef.current, gridOptions.snap.gridSpacing);
    return () => {
      viewer.dispose();
      store.viewer = null;
    };
  }, []);

  const feature = editing ? findFeature(doc, editing.featureId) : undefined;
  // 「轉換實體引用」, 「貫穿」 and 「相交曲線」 pick the model, not points on the sketch plane (C1.18)
  const modelTool = sketching && (view?.tool === 'convert' || view?.tool === 'pierce' || (view?.tool === 'intersect' || view?.tool === 'silhouette')) ? view.tool : null;
  const measure = useStore((s) => s.measure);
  const draftReport = useStore((s) => s.draft?.report ?? null);
  const undercutReport = useStore((s) => s.undercut?.report ?? null);
  const faceCount = result?.faceNames.length ?? -1;
  const thicknessReport = useStore((s) => s.thickness?.report ?? null);
  const analysisColors =
    draftReport && draftReport.faces.length === faceCount
      ? draftColors(draftReport)
      : undercutReport && undercutReport.faces.length === faceCount
        ? undercutColors(undercutReport)
        : thicknessReport && thicknessReport.faces.length === faceCount
          ? thicknessColors(thicknessReport)
          : null;
  const pick = picking(feature, !!editing, modelTool, measure !== null, editing?.kind === 'sketchPlane');
  const activeAxis = useMemo(() => (editing?.kind === 'feature' ? resolveActiveRotationAxis(feature, result) : null), [editing?.kind, feature, result]);
  const dofMotion = useStore((s) => s.dofMotion);
  const fixPreview = useStore((s) => s.fixPreview);

  // the flat pattern shown in the place of the folded part (ADR 0115): nothing of the model's names fits its faces, so nothing is picked and no colors are painted
  const flatMesh = useStore((s) => (s.flat?.show3d ? s.flat.mesh : null));
  useEffect(() => {
    const v = store.viewer;
    if (!v) return;
    const fit = !!(flatMesh ?? result?.mesh) && (fittedFor.current !== fitRequest || flatMesh !== null);
    v.setMesh(flatMesh ?? result?.mesh ?? null, fit);
    v.setFaceColors(flatMesh ? [] : (analysisColors ?? result?.faceColors ?? []));
    v.setVertices(flatMesh ? new Float32Array(0) : (result?.vertexPoints ?? new Float32Array(0)));
    displayed.current = result;
    if (fit && !flatMesh) fittedFor.current = fitRequest;
  }, [result, flatMesh]);

  // what an analysis colors replaces the colors of the part while it is open, if it is of the model on show
  useEffect(() => {
    store.viewer?.setFaceColors(analysisColors ?? result?.faceColors ?? []);
  }, [analysisColors]);

  useEffect(() => {
    const v = store.viewer;
    if (!v) return;
    const p = picking(feature, !!editing, modelTool, measure !== null, editing?.kind === 'sketchPlane');
    v.setEdgePicking(p.edges);
    v.setFacePicking(p.faces);
    v.setVertexPicking(p.vertices);
    v.setPlanePicking(p.planes);
    v.setDatumPicking(p.datums);
    v.setPickFilter(flatMesh ? { faces: false, edges: false, vertices: false, planes: false } : pickFilter); // the user's filter (what can be picked) holds for measuring too
    v.setBoxSelectionEnabled(!editing && !measure && !modelTool && !flatMesh);
    if (flatMesh) {
      v.setSelectedEdges([]);
      v.setSelectedFaces([]);
      v.setSelectedVertices([]);
      return;
    }
    const r = displayed.current;
    if (measure) {
      // what is measured is shown as picked (by the numbers the mesh has), nothing else
      const of = (kind: 'face' | 'edge' | 'vertex') => measure.picks.filter((x) => x.kind === kind && !x.point && !x.mesh).map((x) => x.index);
      v.setSelectedFaces(of('face'));
      v.setSelectedEdges(of('edge'));
      v.setSelectedVertices(of('vertex'));
      return;
    }
    const indices = (names: string[] | undefined, refs: Ref[]) => refs.map((x) => names?.indexOf(x.name) ?? -1).filter((i) => i >= 0);
    // with nothing being edited, the edges and vertices that were clicked are what is selected
    v.setSelectedEdges(indices(r?.edgeNames, editing ? p.pickedEdges : selectedElements.filter((x) => x.kind === 'edge')));
    v.setSelectedVertices(indices(r?.vertexNames, editing ? p.pickedVertices : selectedElements.filter((x) => x.kind === 'vertex')));
    /** The faces of bodies, by the ranges the rebuild gave them (C7.1). */
    const ofBodies = (ids: string[]) => (r?.bodies ?? []).filter((b) => ids.includes(b.id)).flatMap((b) => Array.from({ length: b.faces }, (_, k) => b.face0 + k));
    if (editing && feature?.type === 'combine') v.setSelectedFaces(ofBodies([feature.main.name, ...feature.tools.map((x) => x.name)]));
    else if (!editing && selected?.startsWith('body:')) v.setSelectedFaces(ofBodies([selected.slice('body:'.length)]));
    else if (editing) v.setSelectedFaces(indices(r?.faceNames, p.pickedFaces));
    else if (selectedFace?.kind === 'face') v.setSelectedFaces(indices(r?.faceNames, [selectedFace]));
    else if (selectedElements.some(ref=>ref.kind==='face')) v.setSelectedFaces(indices(r?.faceNames,selectedElements.filter(ref=>ref.kind==='face')));
    // D1.2: a feature selected in the FeatureManager shows the faces it made.
    else v.setSelectedFaces(selected ? (r?.faceNames ?? []).flatMap((n, i) => (ownerFeatures(n)[0] === selected ? [i] : [])) : []);
  }, [feature, editing, selectedFace, selectedElements, selected, result, modelTool, pickFilter, measure, flatMesh]);

  // Reference planes show like new planes in SolidWorks; default planes only when selected or referenced (D4.6).
  useEffect(() => {
    const v = store.viewer;
    if (!v) return;
    const reference = picking(feature, !!editing, null, false, editing?.kind === 'sketchPlane').referenceDatums;
    const planes: PlaneDisplay[] = [];
    const show = (key: string, frame: PlaneFrame | undefined, highlighted: boolean) => frame && planes.push({ key, frame, highlighted });
    for (const name of Object.keys(DATUM_PLANES) as DatumPlaneName[]) {
      if (selected === name || reference.includes(name) || isShown(doc, name)) show(name, DATUM_PLANES[name], selected === name);
    }
    for (const f of doc.features) {
      if (f.type === 'refPlane' && (isShown(doc, f.id) || selected === f.id || editing?.featureId === f.id)) show(f.id, result?.frames.get(f.id), selected === f.id || editing?.featureId === f.id);
      // A coordinate system that is picked for a sketch shows the plane the sketch will lie in (ADR 0127).
      else if (f.type === 'coordSys' && (selected === f.id || editing?.featureId === f.id || reference.includes(f.id))) show(f.id, result?.frames.get(f.id), selected === f.id || editing?.featureId === f.id);
    }
    v.setPlanes(planes);
  }, [feature, editing, selected, doc, result]);

  // Reference axes, points and coordinate systems (D4.6): shown, or being defined, or used by what is being defined.
  useEffect(() => {
    const v = store.viewer;
    if (!v) return;
    const reference = picking(feature, !!editing, null, false, editing?.kind === 'sketchPlane').referenceDatums;
    const lit = (id: Id) => selected === id || editing?.featureId === id;
    const datums: DatumDisplay = { axes: [], points: [], systems: [] };
    for (const f of doc.features) {
      if (!(isShown(doc, f.id) || lit(f.id) || reference.includes(f.id))) continue;
      if (f.type === 'refAxis') {
        const a = result?.axes.get(f.id);
        if (a) datums.axes.push({ key: f.id, origin: a.origin, dir: a.dir, highlighted: lit(f.id) });
      } else if (f.type === 'refPoint') {
        const p = result?.points.get(f.id);
        if (p) datums.points.push({ key: f.id, p, highlighted: lit(f.id) });
      } else if (f.type === 'coordSys') {
        const c = result?.systems.get(f.id);
        if (c) datums.systems.push({ key: f.id, ...c, highlighted: lit(f.id) });
      }
    }
    if (activeAxis) {
      const span = activeAxis.span ? { span: activeAxis.span } : {};
      if (activeAxis.datumId) {
        const existing = datums.axes.findIndex((a) => a.key === activeAxis.datumId);
        if (existing >= 0) {
          datums.axes[existing] = { ...datums.axes[existing]!, highlighted: true, emphasized: true, ...span };
        } else {
          datums.axes.push({ key: activeAxis.datumId, origin: activeAxis.origin, dir: activeAxis.dir, highlighted: true, emphasized: true, ...span });
        }
      } else {
        datums.axes.push({ key: '__activeRotationAxis__', origin: activeAxis.origin, dir: activeAxis.dir, highlighted: true, emphasized: true, ...span, pickable: false });
      }
    }
    v.setDatums(datums);
  }, [feature, editing, selected, doc, result, activeAxis]);

  // Cosmetic threads (C4.9, ADR 0156): lightweight 3D annotation curves
  useEffect(() => {
    const v = store.viewer;
    if (!v) return;
    v.setCosmeticThreads(result?.cosmeticThreads ?? []);
  }, [result?.cosmeticThreads]);

  // which imported meshes are shown is the document's choice (D4.6), so hiding or showing one needs no rebuild; the geometry is made again only when that changes
  const shownMeshes = (result?.meshes ?? []).filter((m) => isShown(doc, m.featureId)).map((m) => m.featureId).join(' ');
  useEffect(() => {
    const shown = new Set(shownMeshes.split(' '));
    store.viewer?.setReferenceMeshes((result?.meshes ?? []).filter((m) => shown.has(m.featureId)).map((m) => ({ key: m.featureId, positions: m.positions, indices: m.indices })));
  }, [result?.meshes, shownMeshes]);

  // Shown sketches and the origin (D4.6). The sketch being edited is drawn by its own overlay.
  const zoomBand = store.viewer ? Math.round(Math.log2(store.viewer.pixelSize())) : 0;
  useEffect(() => {
    const v = store.viewer;
    if (!v) return;
    v.setOrigin(isShown(doc, ORIGIN_KEY));
    const px = v.pixelSize();
    const overlays: SketchOverlay[] = [];
    // 「在畫布選取輪廓」 (G10, P3): its sketch is shown (even when a feature has hidden it) and its closed regions are filled —
    // the one under the cursor, the chosen ones and the rest — with the same choices the list shows.
    const pickedFeature = contourPick ? doc.features.find((f) => f.id === contourPick.featureId) : undefined;
    const pickedContours = pickedFeature && 'contours' in pickedFeature ? pickedFeature.contours ?? null : null;
    const params = new Parameters(doc);
    const precision = settingsOf(doc).dimensionPrecision;
    for (const [id, geometry] of result?.sketchGeometry ?? []) {
      const frame = result?.frames.get(id);
      const forced = id === contourPick?.sketchId || activeAxis?.sketchId === id;
      if (!frame || id === editing?.featureId || (!forced && !isShown(doc, id))) continue;
      const status = result?.features.find((f) => f.id === id)?.sketch?.status;
      const color = status === 'over' ? SKETCH_COLORS.over : status === 'fully' ? SKETCH_COLORS.fully : SKETCH_COLORS.under;
      const curves: SketchOverlay['curves'] = [];
      for (const [eid, g] of geometry) {
        if (g.type !== 'point') {
          const curveColor = activeAxis?.sketchId === id && activeAxis.sketchLineId === eid ? SKETCH_COLORS.hover : color;
          curves.push({ points: sample(g, px), color: curveColor, dashed: g.construction });
        }
      }
      const labels: SketchOverlay['labels'] = [];
      const sketchFeature = !forced ? doc.features.find((f) => f.id === id) : undefined;
      if (sketchFeature?.type === 'sketch' && sketchFeature.constraints.some(isDimension)) {
        const pts = [...geometry.values()].flatMap((g) => (g.type === 'point' ? [g.p] : []));
        const center: P2 = pts.length ? [pts.reduce((s, p) => s + p[0], 0) / pts.length, pts.reduce((s, p) => s + p[1], 0) / pts.length] : [0, 0];
        const layouts = layoutSketchDimensions(sketchFeature.constraints, geometry, px, center);
        for (const c of sketchFeature.constraints) {
          if (!isDimension(c)) continue;
          const layout = layouts.get(c.id);
          if (!layout) continue;
          const evaluated = params.dimensionValue(sketchFeature, c);
          const value = evaluated && 'value' in evaluated ? evaluated.value : undefined;
          for (const [a, b] of layout.segments) curves.push({ points: [a, b], color: SKETCH_COLORS.dimension, fit: false });
          labels.push({
            key: `shown-dim:${id}:${c.id}`,
            p: layout.text,
            text: dimensionLabel(c, value, measuredText(c, geometry), precision),
            className: `dimension shown-sketch-dim${c.driving === false ? ' driven' : ''}`,
            interactive: false,
            title: c.label ?? undefined,
          });
        }
      }
      const fills: OverlayFill[] = [];
      if (forced && contourPick) {
        contourPick.outlines.forEach((o, i) => {
          const c = contourPick.choices[i];
          const on = pickedContours === null || (c !== undefined && pickedContours.some((w) => sameContour(w, c.ids)));
          const hovered = contourHover === i;
          fills.push({ outer: o.outer, holes: o.holes, color: hovered ? SKETCH_COLORS.hover : on ? SKETCH_COLORS.selected : SKETCH_COLORS.preview, opacity: hovered ? 0.3 : on ? 0.26 : 0.14 });
        });
      }
      overlays.push({ frame, curves, points: [], labels, ...(fills.length > 0 ? { fills } : {}) });
    }
    v.setSketches(overlays);
  }, [doc, result, editing?.featureId, zoomBand, contourPick, contourHover, activeAxis]);

  // The pictures of the sketch being edited, under its curves (ADR 0116): decoded once per image, and drawn again when a picture changes.
  const pictureCount = useRef(0);
  const pictures = useMemo(() => (sketching ? (store.editedSketch()?.pictures ?? []) : []), [sketching, doc]);
  useEffect(() => {
    const v = store.viewer;
    if (!v) return;
    const frame = sketching ? (store.editedSketch() ? store.frameOf(store.editedSketch()!) : null) : null;
    if (!frame || pictures.length === 0) {
      v.setPictures([]);
      return;
    }
    let live = true;
    const grew = pictures.length > pictureCount.current;
    pictureCount.current = pictures.length;
    void Promise.all(
      pictures.map(async (p) => {
        const blob = doc.blobs.find((b) => b.id === p.blob);
        const bytes = blob ? store.imageBytes(blob.sha256) : undefined;
        if (!blob || !bytes) return null;
        const image = await imageBitmapOf(blob.sha256, bytes, blob.kind === 'jpg' ? 'image/jpeg' : 'image/png');
        return image ? { frame, x: p.x, y: p.y, width: p.width, height: p.height, angle: p.angle, opacity: p.opacity, image } : null;
      }),
    ).then((list) => {
      if (!live) return;
      v.setPictures(list.filter((x): x is NonNullable<typeof x> => x !== null));
      if (grew) v.fitAll(); // a picture just added: the whole of it in view
    });
    return () => {
      live = false;
    };
  }, [pictures, sketching]);

  // Sketch tools own the left mouse button while a sketch is being edited.
  useEffect(() => {
    const v = store.viewer;
    const sketcher = store.sketcher;
    const sketch = store.editedSketch();
    const frame = sketch && store.frameOf(sketch);
    if (!v || !sketching || !sketcher || !frame || modelTool) return;
    v.setToolHandler((e) => {
      const p = v.planePoint(e.clientX, e.clientY, frame);
      if (!p && e.type !== 'leave') return;
      // setting the scale of a picture from two points of it: the clicks are the points, and the sketch tools are not used
      if (store.getState().pictureScale) {
        if (e.type === 'down' && p) store.pictureScaleClick(p);
        return;
      }
      const input = { p: p ?? [0, 0], px: v.pixelSize(), ctrl: e.ctrl, shift: e.shift } as const;
      if (e.type === 'down') sketcher.pointerDown(input);
      else if (e.type === 'move') sketcher.pointerMove(input, e.pressed);
      else if (e.type === 'up') sketcher.pointerUp(input);
      else if (e.type === 'dblclick') sketcher.doubleClick(input);
      else sketcher.leave();
    });
    return () => v.setToolHandler(null);
  }, [sketching, editing?.featureId, modelTool]);

  // 「在畫布選取輪廓」 (G10, P3): while picking, the left button chooses a closed region of the sketch and the cursor lights it.
  // The view is still turned with the middle button, which a tool handler does not take.
  useEffect(() => {
    const v = store.viewer;
    const frame = contourPick ? result?.frames.get(contourPick.sketchId) : undefined;
    if (!v || !contourPick || !frame || sketching) return;
    v.setToolHandler((e) => {
      if (e.type === 'leave') return void store.setContourHover(null);
      const p = v.planePoint(e.clientX, e.clientY, frame);
      if (!p) return;
      if (e.type === 'move') return void store.setContourHover(store.contourAt(p));
      if (e.type === 'down') {
        store.setContourHover(store.contourAt(p));
        store.contourPickClick(p, e.ctrl || e.shift);
      }
    });
    return () => v.setToolHandler(null);
  }, [contourPick, result, sketching]);

  useEffect(() => {
    const v = store.viewer;
    const sketcher = store.sketcher;
    const sketch = store.editedSketch();
    const frame = sketch && store.frameOf(sketch);
    if (!v) return;
    if (!sketching || !sketcher || !sketch || !frame || !view) {
      overlay.current = null;
      v.setOverlay(null);
      return;
    }
    const params = new Parameters(doc);
    const values = new Map<Id, number>();
    for (const c of sketch.constraints) {
      const r = isDimension(c) ? params.dimensionValue(sketch, c) : null;
      if (r && 'value' in r) values.set(c.id, r.value);
    }
    // the part of the sketch plane on the screen (its four corners on the plane), for the grid
    const box = host.current?.getBoundingClientRect();
    const corners = box ? [v.planePoint(box.left, box.top, frame), v.planePoint(box.right, box.top, frame), v.planePoint(box.left, box.bottom, frame), v.planePoint(box.right, box.bottom, frame)] : [];
    const onPlane = corners.filter((c): c is [number, number] => c !== null);
    const visible = onPlane.length === 4 ? { min: [Math.min(...onPlane.map((c) => c[0])), Math.min(...onPlane.map((c) => c[1]))] as [number, number], max: [Math.max(...onPlane.map((c) => c[0])), Math.max(...onPlane.map((c) => c[1]))] as [number, number] } : undefined;
    overlay.current = buildOverlay(frame, sketch, sketchSolve, { ...view, grid: gridVisible ? gridSpacing : null }, v.pixelSize(), { showRelations: true, values, dimensionPreview: sketcher.dimensionPreview(), precision: settingsOf(doc).dimensionPrecision, visible, dofMotion: dofMotion && dofMotion.point ? { at: dofMotion.at, probes: dofMotion.probes } : null, fixPreview });
    v.setOverlay(overlay.current);
    // a dimension that brings a point of its own (a crossing, ADR 0212) has no label until the solver has answered with that point: the box is shown then
    setEditorOverlay(store.getState().dimensionEdit ? overlay.current : null);
  }, [sketching, doc, sketchSolve, view, viewTick, gridVisible, gridSpacing, dofMotion, fixPreview]);

  const shown = displayed.current;
  const hoverName =
    (pick.vertices && hoverVertex >= 0 ? shown?.vertexNames[hoverVertex] : undefined) ??
    (pick.edges && hover >= 0 ? shown?.edgeNames[hover] : undefined) ??
    (pick.faces && hoverFace >= 0 ? shown?.faceNames[hoverFace] : undefined);
  const hoverFaceName = pick.faces && hoverFace >= 0 ? shown?.faceNames[hoverFace] : undefined;
  const planar = selectedFace?.fingerprint?.type === 'plane';

  // the heads-up bar wraps as the view narrows and has grown with the commands it carries: the cube, when it has to go below the bar, goes below it as it is
  // now (the bar's own height, not a number written in the stylesheet)
  const mainRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const main = mainRef.current;
    const bar = barRef.current;
    if (!main || !bar || typeof ResizeObserver === 'undefined') return;
    const measure = () => main.style.setProperty('--heads-up-bottom', `${Math.ceil(bar.getBoundingClientRect().bottom - main.getBoundingClientRect().top + 8)}px`);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(bar);
    watch.observe(main);
    return () => watch.disconnect();
  }, []);

  return (
    <main ref={mainRef} className="viewport">
      <div ref={host} className="viewport-canvas" data-help={sketching ? 'concept.sketch-snaps' : 'concept.selection'} />
      <ViewCube />
      <ViewOptions />
      {!sketching && !editing && <MatingBar />}
      {!sketching && <InstantDepthHandle />}
      {!sketching && <ExtrudePreviewHandle />}
      <div ref={barRef} className="heads-up">
        {ACTIONS.filter((a) => a.group === 'view').map((a) => (
          <button key={a.id} onClick={a.run} disabled={!a.enabled(store.getState())} title={shortcutOf(a) ? `${a.label} (${shortcutOf(a)})` : a.label}>
            {a.label}
          </button>
        ))}
      </div>
      {sketching && (
        <div className="confirm-corner">
          <button className="pm-ok" title={t('sketch.exitKeep')} onClick={() => store.commitEdit()}>
            <Icon name="ok" />
          </button>
          <button className="pm-cancel" title={t('sketch.exitDiscard')} onClick={() => store.cancelEdit()}>
            <Icon name="cancel" />
          </button>
        </div>
      )}
      {sketching && dimensionEdit && <DimensionEditor id={dimensionEdit} overlay={editorOverlay ?? overlay.current} key={dimensionEdit} />}
      {sketching && !dimensionEdit && view?.entry && <EntryBoxes typed={view.entry} at={view.snap?.p ?? view.cursor} overlay={overlay.current} />}
      {!bootMs && (
        <div className="boot-overlay">{bootError ? t('boot.failed', { why: bootError }) : t('boot.loading')}</div>
      )}
      {pick.prompt && (
        <div className="pick-hint">
          {hoverName ? (
            <>
              {t('hover.name')} <code title={hoverName}>{hoverName}</code>
            </>
          ) : (
            pick.prompt
          )}
        </div>
      )}
      {!editing && !hoverFaceName && !selectedFace && selectedElements.length > 0 && (
        <div className="pick-hint">
          {t('hover.selectedElements', { n: selectedElements.length })} <code title={selectedElements.map((x) => x.name).join(' ')}>{selectedElements.map((x) => x.name).join(' ')}</code>
        </div>
      )}
      {!editing && !hoverFaceName && !selectedFace && selectedElements.length === 0 && hoverName && (
        <div className="pick-hint">
          {t('hover.name')} <code title={hoverName}>{hoverName}</code>
        </div>
      )}
      {!editing && (hoverFaceName || selectedFace) && (
        <div className="pick-hint">
          {hoverFaceName ? (
            <>
              {t('hover.face')} <code title={hoverFaceName}>{hoverFaceName}</code>
            </>
          ) : (
            <>
              {t('hover.selected')} <code title={selectedFace!.name}>{selectedFace!.name}</code> {planar ? t('hover.canSketch') : t('hover.notPlanar')}
            </>
          )}
        </div>
      )}
      {sketching && view && <div className="pick-hint">{view.hint}</div>}
      {modelDimensions && <ModelDimensions {...modelDimensions} onClose={()=>setModelDimensions(null)} />}
      <MeasurePanel />
      <DraftPanel />
      <UndercutPanel />
      <FlatPanel />
      <OutlineCheckPanel />
      <ThicknessPanel />
      <CavityPanel />
      {menu && <GraphicsMenu x={menu.x} y={menu.y} items={menu.items} what={menu.what} onClose={closeMenu} />}
    </main>
  );
}

/** Modify box (D6.1): the dimension's value, applied with Enter, dismissed with Esc. */
function DimensionEditor({ id, overlay }: { id: string; overlay: SketchOverlay | null }) {
  const sketch = store.editedSketch();
  const c = sketch?.constraints.find((x) => x.id === id);
  const [text, setText] = useState(c && isDimension(c) ? c.value : '');
  const [invalid, setInvalid] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const label = overlay?.labels.find((l) => l.key === `dim:${id}`);
  const shown = !!label;
  useEffect(() => {
    if (!shown) return;
    input.current?.focus();
    input.current?.select();
  }, [shown]);
  const v = store.viewer;
  if (!c || !isDimension(c) || !label || !v || !overlay) return null;
  const at = v.screenOf(overlay.frame, label.p);
  return (
    <div className="modify-box" style={{ left: at.x, top: at.y }} onPointerDown={(e) => e.stopPropagation()}>
      <input
        ref={input}
        className={invalid ? 'invalid' : ''}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setInvalid(false);
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) {
            e.stopPropagation();
            return;
          }
          if (e.key === 'Enter') setInvalid(!store.setDimensionValue(id, text.trim()));
          if (e.key === 'Escape') store.editDimension(null);
          e.stopPropagation();
        }}
        onBlur={() => store.editDimension(null)}
      />
      <span className="suffix">{c.type === 'angle' ? '°' : 'mm'}</span>
    </div>
  );
}

/**
 * The values typed while drawing (P1, G01), next to the cursor: one box per value, the cursor's value shown in a box nothing is typed in. Typing in the
 * sketch moves the keyboard here; Tab goes to the next box, Enter makes what they say, Esc drops what was typed (a second Esc is the sketch's own).
 */
function EntryBoxes({ typed, at, overlay }: { typed: EntryView; at: P2 | null; overlay: SketchOverlay | null }) {
  const inputs = useRef<(HTMLInputElement | null)[]>([]);
  const sketcher = store.sketcher;
  // only when typing or Tab asks for it: a box made active otherwise (the next segment after Enter) leaves the keyboard with the sketch
  useLayoutEffect(() => {
    const input = inputs.current[typed.active];
    if (typed.focus === 0 || !input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [typed.focus]); // eslint-disable-line react-hooks/exhaustive-deps
  const v = store.viewer;
  if (!sketcher || !v || !overlay || !at) return null;
  const screen = v.screenOf(overlay.frame, at);
  const error = typed.fields.find((f) => f.error)?.error;
  const tool = sketcher.getView().tool;
  // the size box whose way of saying it can be switched: a circle's diameter / radius, a polygon's radius / edge length (G16)
  const circle = tool !== 'polygon' ? typed.fields.find((f) => f.key === 'diameter' || f.key === 'radius') : undefined;
  const polygon = tool === 'polygon' ? typed.fields.find((f) => f.key === 'radius' || f.key === 'edge') : undefined;
  return (
    <div className="entry-box" data-sketch-entry style={{ left: screen.x, top: screen.y }} onPointerDown={(e) => e.stopPropagation()} title={t('sketch.entry.help')}>
      <div className="entry-fields">
        {typed.fields.map((f, i) => (
          <label key={f.key} className={i === typed.active ? 'active' : ''}>
            <span>{f.label}</span>
            <input
              ref={(el) => void (inputs.current[i] = el)}
              data-entry={f.key}
              className={f.error ? 'invalid' : f.locked ? 'locked' : ''}
              value={f.text}
              placeholder={f.live}
              aria-invalid={!!f.error}
              onChange={(e) => sketcher.setEntry(f.key, e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.nativeEvent.isComposing || e.keyCode === 229) return; // the IME's own Enter and Esc
                if (e.key === 'Tab') {
                  e.preventDefault();
                  sketcher.nextEntry(e.shiftKey);
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  if (sketcher.commitEntry()) e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  e.currentTarget.blur();
                  if (!sketcher.cancelEntry()) sketcher.escape();
                }
              }}
            />
            <span className="suffix">{f.key === 'angle' ? '°' : 'mm'}</span>
          </label>
        ))}
        {circle && (
          <button type="button" data-entry-mode title={t('sketch.entry.circleMode')} onClick={() => sketcher.setCircleEntry(circle.key === 'diameter' ? 'radius' : 'diameter')}>
            {circle.key === 'diameter' ? 'Ø→R' : 'R→Ø'}
          </button>
        )}
        {polygon && (
          <button type="button" data-entry-mode title={t('sketch.entry.polygonMode')} onClick={() => sketcher.setPolygonEntry(polygon.key === 'radius' ? 'edge' : 'radius')}>
            {polygon.key === 'radius' ? 'R→L' : 'L→R'}
          </button>
        )}
      </div>
      {error && <div className="entry-error" role="alert">{error}</div>}
    </div>
  );
}

type V3 = [number, number, number];
/**
 * The sides of the view cube (D4.3): the standard view each shows, and in the world its direction and the directions of its own right (`u`) and down (`v`),
 * the way its name is written on it.
 */
const CUBE_SIDES: { view: StandardView; label: string; n: V3; u: V3; v: V3 }[] = [
  { view: 'front', label: 'cube.front', n: [0, 0, 1], u: [1, 0, 0], v: [0, -1, 0] },
  { view: 'back', label: 'cube.back', n: [0, 0, -1], u: [-1, 0, 0], v: [0, -1, 0] },
  { view: 'right', label: 'cube.right', n: [1, 0, 0], u: [0, 0, -1], v: [0, -1, 0] },
  { view: 'left', label: 'cube.left', n: [-1, 0, 0], u: [0, 0, 1], v: [0, -1, 0] },
  { view: 'top', label: 'cube.top', n: [0, 1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { view: 'bottom', label: 'cube.bottom', n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, -1] },
];
/** The 26 faces of the cube, worked out once. */
const CUBE_FACETS = cubeFacets();
/** Pixels to half the cube's side; the cube is drawn in a square of CUBE_BOX pixels about its middle. */
const CUBE_PX = 33;
const CUBE_BOX = 92;
/** The colour of a side and of an edge or corner face looked at straight; one turned away is darker, as if lit from the viewer. */
const CUBE_FILL = { face: [240, 244, 250], edge: [205, 217, 233], corner: [205, 217, 233] } as const;
/** The cube's words for the sides a direction is toward, front/back first, then top/bottom, then right/left (「前、上、右」). */
const sidesOf = ([x, y, z]: V3): string[] =>
  [z === 1 ? 'cube.front' : z === -1 ? 'cube.back' : null, y === 1 ? 'cube.top' : y === -1 ? 'cube.bottom' : null, x === 1 ? 'cube.right' : x === -1 ? 'cube.left' : null]
    .filter((k): k is string => k !== null)
    .map((k) => t(k as 'cube.front'));

/**
 * 視角選擇方塊 (D4.3), as FreeCAD's NaviCube has it: a cube that turns with the model, its edges and corners cut off (cubeFacets): a click on a side looks
 * from that side, on an edge face from halfway between two sides (45°), on a corner face along the cube's diagonal: 26 directions. It is drawn flat (SVG)
 * from the camera's turn, and only the faces toward the viewer, so a face is a single shape to point at. Arrows around it turn the model about the
 * screen's axes and roll it, by the step of the options (45° at first), the way the arrow keys do. The part's and the assembly's graphics areas both have it.
 */
export function ViewCube() {
  const step = useStore((s) => s.options.viewCubeStep);
  const [matrix, setMatrix] = useState<number[] | null>(null);
  useEffect(() => {
    let stop = () => {};
    // the viewer is made after the first render: look for it until it is there
    const wait = setInterval(() => {
      const v = store.viewer;
      if (!v) return;
      clearInterval(wait);
      setMatrix(v.cubeMatrix());
      stop = v.subscribeView(() => setMatrix(v.cubeMatrix()));
    }, 100);
    return () => {
      clearInterval(wait);
      stop();
    };
  }, []);
  if (!matrix) return null;
  const m = matrix;
  // cubeMatrix turns a point given in CSS's frame (the world's y turned over) to the screen's: x right, y down, z toward the viewer
  const screen = ([x, y, z]: readonly number[]): V3 => [m[0]! * x! - m[4]! * y! + m[8]! * z!, m[1]! * x! - m[5]! * y! + m[9]! * z!, m[2]! * x! - m[6]! * y! + m[10]! * z!];
  const facing = (d: readonly number[]) => screen(d)[2] / Math.hypot(d[0]!, d[1]!, d[2]!);
  const look = (d: V3) => t('cube.look', { face: sidesOf(d).join(t('cube.and')) });
  const go = (d: V3) => {
    const side = CUBE_SIDES.find((s) => s.n.join() === d.join());
    if (side) store.viewer?.setView(side.view);
    else store.viewer?.lookFrom(...d);
  };
  const arrow =(key: string, label: string, run: (v: NonNullable<typeof store.viewer>) => void) => (
    <button key={key} className={`cube-arrow cube-arrow-${key}`} data-cube-arrow={key} title={label} aria-label={label} onClick={() => store.viewer && run(store.viewer)}>
      {CUBE_ARROW_GLYPH[key]}
    </button>
  );
  return (
    <div className="view-cube" aria-label={t('cube.title')}>
      {arrow('up', t('cube.turnUp', { step }), (v) => v.orbit('vertical', step))}
      {arrow('down', t('cube.turnDown', { step }), (v) => v.orbit('vertical', -step))}
      {arrow('left', t('cube.turnLeft', { step }), (v) => v.orbit('horizontal', -step))}
      {arrow('right', t('cube.turnRight', { step }), (v) => v.orbit('horizontal', step))}
      {arrow('rollLeft', t('cube.rollLeft', { step }), (v) => v.roll(-step))}
      {arrow('rollRight', t('cube.rollRight', { step }), (v) => v.roll(step))}
      {arrow('flip', t('cube.flip'), (v) => v.orbit('horizontal', 180))}
      <button className="cube-arrow" data-cube-arrow="home" style={{ left: 2, bottom: 2 }} title={t('cube.home')} aria-label={t('cube.home')} onClick={() => store.viewer?.setView('iso')}>⌂</button>
      <svg className="cube" width={CUBE_BOX} height={CUBE_BOX} viewBox={`${-CUBE_BOX / 2} ${-CUBE_BOX / 2} ${CUBE_BOX} ${CUBE_BOX}`}>
        {/* a convex solid: the faces toward the viewer never cover each other, so they need no order */}
        {CUBE_FACETS.filter((f) => facing(f.dir) > 1e-6).map((f) => {
          const shade = 0.78 + 0.22 * facing(f.dir);
          return (
            <polygon
              key={f.dir.join()}
              className={`cube-facet cube-${f.kind}`}
              data-cube-dir={f.dir.join()}
              data-cube-kind={f.kind}
              points={f.points.map((p) => screen(p.toArray()).slice(0, 2).map((c) => (c * CUBE_PX).toFixed(2)).join(',')).join(' ')}
              fill={`rgb(${CUBE_FILL[f.kind].map((c) => Math.round(c * shade)).join(',')})`}
              role="button"
              tabIndex={0}
              aria-label={look(f.dir)}
              onClick={() => go(f.dir)}
              onKeyDown={(e) => {
                // pressed like a button: Enter or the space bar (which must not also scroll the page)
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                go(f.dir);
              }}
            >
              <title>{look(f.dir)}</title>
            </polygon>
          );
        })}
        {CUBE_SIDES.filter((s) => facing(s.n) > 1e-6).map((s) => {
          // the name lies on the side: its right and down on the screen (an orthographic view keeps a plane's shape up to this linear map)
          const [o, u, v] = [screen(s.n), screen(s.u), screen(s.v)];
          return (
            <text key={s.view} className="cube-label" transform={`matrix(${[u[0], u[1], v[0], v[1], o[0] * CUBE_PX, o[1] * CUBE_PX].map((c) => c.toFixed(4)).join(' ')})`}>
              {t(s.label as 'cube.front')}
            </text>
          );
        })}
      </svg>
    </div>
  );
}

/** What each arrow around the cube shows. */
const CUBE_ARROW_GLYPH: Record<string, string> = { up: '▲', down: '▼', left: '◀', right: '▶', rollLeft: '↺', rollRight: '↻', flip: '⇄' };

/**
 * The position of the cut as a number the user can type (mm): the slider is hard to stop at a size. Enter or leaving the box sets it, Esc puts the old number back;
 * something that is not a number is put back too. The value is not held to the slider's range: a cut beyond the model just leaves all of it or none.
 */
function SectionValue({ value, onCommit }: { value: number; onCommit: (at: number) => void }) {
  const [draft, setDraft] = useState<string | null>(null);
  /** Esc leaves the box, and leaving it would commit what was typed: this says it was given up. */
  const cancelled = useRef(false);
  const commit = () => {
    const n = Number(draft?.trim().replace(/,/g, ''));
    if (!cancelled.current && draft !== null && draft.trim() !== '' && Number.isFinite(n)) onCommit(n);
    cancelled.current = false;
    setDraft(null);
  };
  return (
    <input
      className="section-value"
      type="text"
      inputMode="decimal"
      aria-label={t('view.sectionAt')}
      title={t('view.sectionValueTip')}
      value={draft ?? value.toFixed(2)}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.keyCode === 229) {
          e.stopPropagation();
          return;
        }
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') {
          cancelled.current = true;
          e.currentTarget.blur();
        }
        e.stopPropagation(); // typing is not a shortcut (Delete, Esc, letters of the tools)
      }}
    />
  );
}

const DISPLAY_MODES: DisplayMode[] = ['shadedEdges', 'transparent', 'shaded', 'hiddenRemoved', 'hiddenVisible', 'wireframe'];
/**
 * 「設計配合件…」 (ADR 0236): while the part has a locked body, which body is the reference, and the 「產生組合件」 that turns the mating parts and the
 * reference into an assembly when the user is ready (Q4: a button, not done by itself).
 */
function MatingBar() {
  // a string, not a new array, so the store's snapshot stays the same between renders
  const names = useStore((s) => s.result?.bodies.filter((b) => b.locked).map((b) => b.name).join(t('cmd.listSeparator')) ?? '');
  if (!names) return null;
  return (
    <div className="mating-bar" data-help="design-mating">
      <span title={t('mating.bar', { name: names })}>{t('mating.bar', { name: names })}</span>
      <button type="button" data-action="generate-mating-assembly" onClick={() => void store.generateMatingAssembly()}>
        {t('mating.generate')}
      </button>
    </div>
  );
}

/** The components of an assembly have no dashed hidden edges (yet): the other modes. */
const ASSEMBLY_DISPLAY_MODES = DISPLAY_MODES.filter((m) => m !== 'hiddenVisible');

/** 顯示類型 (A4.3) and 剖面視圖 (D4.4): how the model is drawn, and a cut through it; in an assembly the cut goes through every component. */
export function ViewOptions({ assembly = false }: { assembly?: boolean }) {
  const filter = useStore((s) => s.pickFilter);
  const filterBar = useStore((s) => s.pickFilterBarVisible);
  const colorByPart = useStore((s) => s.options.colorByPart);
  const [mode, setMode] = useState<DisplayMode>('shadedEdges');
  const [opacity,setOpacity]=useState(35);
  const [cut, setCut] = useState<{ axis: 0 | 1 | 2; at: number; flip: boolean } | null>(null);
  const [playDir, setPlayDir] = useState<1 | -1 | 0>(0);
  const [playSpeed, setPlaySpeed] = useState(1);
  const cavity = useStore((s) => s.cavityDistribution);
  const doc = useStore((s) => s.doc);
  const cavities = cavity?.graphics;
  const cavityDisplay = !!cavities?.length;
  const cavityOnly = !assembly && cavityDisplay && !!cavity?.only;
  useEffect(() => store.viewer?.setModelHidden(cavityOnly), [cavityOnly]);
  useEffect(() => {
    if (assembly || !cavities?.length) return;
    const viewer = store.viewer;
    if (!viewer) return;
    viewer.setHighlights(cavities.map(({ mesh }, i) => ({ mesh, color: CAVITY_COLORS[i % CAVITY_COLORS.length]! })));
    viewer.setMarkers(cavities.map(({ id, anchor, volume, name: graphicName }, i) => {
      const label = `${Math.round(volume * 100) / 100} mm³`;
      const name = doc.features.find((f) => f.id === id)?.name ?? graphicName ?? id;
      return { key: id, at: anchor, label, title: `${name} · ${label}`, leader: { color: CAVITY_COLORS[i % CAVITY_COLORS.length]!, offset: CAVITY_LEADERS[i % CAVITY_LEADERS.length]! } };
    }));
    return () => { viewer.setHighlights([]); viewer.setMarkers([]); };
  }, [assembly, cavities, doc.features]);
  // what the model is made of changes: the part's result, or the assembly's parts and placements
  const result = useStore((s) => (assembly ? s.asm?.builds : s.result));
  const placed = useStore((s) => (assembly ? s.asm?.solution : null));
  useEffect(() => store.viewer?.setDisplayMode(cavityDisplay ? 'transparent' : mode), [mode, result, cavityDisplay]);
  useEffect(() => store.viewer?.setTransparencyOpacity(cavityDisplay ? 0.12 : opacity/100), [opacity,result,cavityDisplay]);
  const bounds = store.viewer?.contentBounds() ?? null;
  const range = bounds && cut ? ([bounds.min[cut.axis], bounds.max[cut.axis]] as const) : null;
  useEffect(() => {
    const v = store.viewer;
    if (!v) return;
    if (!cut || !range) return v.setSection(null);
    const normal: [number, number, number] = [0, 0, 0];
    normal[cut.axis] = cut.flip ? -1 : 1;
    const plane: SectionPlane = { normal, offset: cut.flip ? -cut.at : cut.at };
    v.setSection(plane);
  }, [cut, result, placed]);
  // an open cut goes through what the user is taken to (a chosen interference, ADR 0180): its axis stays, its place along it is the point's
  const sectionRequest = useStore((s) => s.sectionRequest);
  useEffect(() => {
    if (sectionRequest) setCut((c) => (c ? { ...c, at: sectionRequest.at[c.axis] } : c));
  }, [sectionRequest]);
  // the cut can be taken hold of in the graphics area (left button on the orange fill) and dragged: the viewer says where it is now
  const cutting = cut !== null;
  useEffect(() => {
    const v = store.viewer;
    if (!v) return;
    v.setSectionDrag(cutting ? (at) => { setPlayDir(0); setCut((c) => (c ? { ...c, at } : c)); } : null);
    return () => v.setSectionDrag(null);
  }, [cutting]);
  useEffect(() => {
    if (!cut || !range || playDir === 0) return;
    const [lo, hi] = range;
    const width = hi - lo;
    if (!(width > 1e-6)) return;
    let raf = 0;
    let last = performance.now();
    const speed = (width / 4.0) * playSpeed;
    const tick = (now: number) => {
      const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
      last = now;
      setCut((c) => {
        if (!c) return null;
        let next = c.at + playDir * speed * dt;
        if (playDir > 0 && next > hi) next = lo + ((next - lo) % width);
        else if (playDir < 0 && next < lo) next = hi - ((hi - next) % width);
        return { ...c, at: next };
      });
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [playDir, playSpeed, cutting, cut?.axis, range?.[0], range?.[1]]);
  const togglePlay = (dir: 1 | -1) => {
    if (!cut || !range) return;
    const [lo, hi] = range;
    const width = Math.max(hi - lo, 1e-6);
    if (playDir === dir) return setPlayDir(0);
    if (dir > 0 && cut.at >= hi - width * 1e-4) setCut({ ...cut, at: lo });
    else if (dir < 0 && cut.at <= lo + width * 1e-4) setCut({ ...cut, at: hi });
    setPlayDir(dir);
  };
  const span = range ? Math.max(range[1] - range[0], 1e-6) : 1;
  return (
    <div className="view-options">
      <select value={mode} aria-label={t('view.mode')} title={t('view.mode')} onChange={(e) => setMode(e.target.value as DisplayMode)}>
        {(assembly ? ASSEMBLY_DISPLAY_MODES : DISPLAY_MODES).map((m) => (
          <option key={m} value={m}>
            {t(`view.mode.${m}`)}
          </option>
        ))}
      </select>
      {assembly && (
        <button type="button" className={`view-chip${colorByPart ? ' active' : ''}`} data-action="color-by-part" data-help="concept.view" aria-pressed={colorByPart} title={t('view.colorByPartTip')} onClick={() => store.setOptions({ colorByPart: !colorByPart })}>
          {t('view.colorByPart')}
        </button>
      )}
      {mode==='transparent'&&<label className="view-opacity" title={t('view.opacityTip')}><span>{t('view.opacity')}</span><input aria-label={t('view.opacity')} type="range" min="10" max="90" step="5" value={opacity} onChange={e=>setOpacity(Number(e.target.value))}/><output>{opacity}%</output></label>}
      {filterBar && (
      <span className="pick-filter" title={t('select.filterTitle')}>
        <button className="view-chip pick-filter-hide" title={t('select.filterHide')} onClick={() => store.togglePickFilterBar()}>✕</button>
        <button className="view-chip pick-filter-clear" title={t('select.filterClearTitle')} onClick={() => store.clearPickFilter()}>{t('select.filterClear')}</button>
        <span className="pick-filter-title">{t('select.filter')}</span>
        {(['faces', 'edges', 'vertices', 'planes'] as const).map((k) => (
          <label key={k} className={aloneOn(filter, k) ? 'on' : ''}>
            <input type="radio" name="pick-filter-kind" checked={aloneOn(filter, k)} onChange={() => store.setPickFilterKind(k)} />
            {PICK_FILTER_LABEL[k]}
          </label>
        ))}
      </span>
      )}
      <button className={`view-chip ${cut ? 'active' : ''}`} aria-pressed={cut !== null} title={t('view.sectionDragTip')} onClick={() => { setPlayDir(0); setCut(cut ? null : { axis: 0, at: ((bounds?.min[0] ?? 0) + (bounds?.max[0] ?? 0)) / 2, flip: false }); }}>
        <Icon name="sectionView" />
        {t('view.section')}
      </button>
      {cut && range && (
        <div className="section-panel">
          <select
            value={cut.axis}
            aria-label={t('view.sectionAxis')}
            onChange={(e) => {
              const axis = Number(e.target.value) as 0 | 1 | 2;
              const b = store.viewer!.contentBounds()!;
              setCut({ ...cut, axis, at: (b.min[axis] + b.max[axis]) / 2 });
            }}
          >
            <option value={0}>{t('view.sectionX')}</option>
            <option value={1}>{t('view.sectionY')}</option>
            <option value={2}>{t('view.sectionZ')}</option>
          </select>
          <input type="range" aria-label={t('view.sectionAt')} min={range[0]} max={range[1]} step={span / 200} value={cut.at} onChange={(e) => { setPlayDir(0); setCut({ ...cut, at: Number(e.target.value) }); }} />
          <SectionValue value={cut.at} onCommit={(at) => { setPlayDir(0); setCut({ ...cut, at }); }} />
          <label>
            <input type="checkbox" checked={cut.flip} onChange={(e) => setCut({ ...cut, flip: e.target.checked })} /> {t('view.sectionFlip')}
          </label>
          <button
            type="button"
            className={`section-play-btn ${playDir === -1 ? 'active' : ''}`}
            data-section-play="reverse"
            aria-pressed={playDir === -1}
            title={playDir === -1 ? t('view.sectionPause') : t('view.sectionPlayReverse')}
            onClick={() => togglePlay(-1)}
          >
            {playDir === -1 ? '⏸' : '◀'}
          </button>
          <button
            type="button"
            className={`section-play-btn ${playDir === 1 ? 'active' : ''}`}
            data-section-play="forward"
            aria-pressed={playDir === 1}
            title={playDir === 1 ? t('view.sectionPause') : t('view.sectionPlayForward')}
            onClick={() => togglePlay(1)}
          >
            {playDir === 1 ? '⏸' : '▶'}
          </button>
          <select
            value={playSpeed}
            aria-label={t('view.sectionPlaySpeed')}
            title={t('view.sectionPlaySpeed')}
            data-section-speed
            onChange={(e) => setPlaySpeed(Number(e.target.value))}
          >
            {[0.25, 0.5, 1, 2, 4].map((s) => (
              <option key={s} value={s}>
                {s}x
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
