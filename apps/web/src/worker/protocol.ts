import type { Locale } from '@3db/i18n';
import type { DrawingDoc, DrawingStandard, FeatureCallout, GeneralTolerance, InterferenceComponent, MeasureReport, MeasureTarget, PartMass, ElementFacts, SectionCut, ViewAxes, ViewEdgeSet, ViewFeature, DrawingRef, DrawingSketchCircle, ViewName } from '@3db/model';
import type { AssemblyDoc, Axis3, CoordSystem, Feature, Fingerprint, Id, MotionStudy, PartDoc, PlaneFrame, Pose, Ref, SketchFeature, SourceTree, Vec3 } from '@3db/model';
import type { DraftReport, ThicknessReport, UndercutReport, GeometryReport, MassProps, MeshData } from '@3db/kernel';
import type { AssemblyMotionChecked, AssemblyResult, AssemblySolveOptions, ClearanceRow, Converted, FeatureResult, FlatReport, MatePart, SheetCheck, SheetCheckLimits, SnapItem, SweepResult, CosmeticThreadInfo } from '@3db/regen';
import type { MateGeometry, MotionComponent } from '@3db/assembly';
import type { StepAssemblyPlan, StepInstance, StepSub } from '@3db/io';
import type { ShadeImage } from '@3db/drawing';
import type { EntityFreedom, EntityStatus, SketchStatus, SolvedGeometry, SolveOptions } from '@3db/sketch';

export interface CavityGraphic {
  id: string;
  name?: string;
  volume: number;
  anchor: Vec3;
  mesh: MeshData;
}

/**
 * Where a part file is on its way in (2F): read from the project folder (the app), then rebuilt (a STEP
 * file is imported and named here, the longest stage), then meshed. Reported only while the worker
 * really does the work: a part it already has is answered at once, without any.
 */
export type PartStage = 'reading' | 'building' | 'meshing';

/** An assembly to write as STEP: the rebuilt parts it uses (by content key, named after their files) and where each component is. */
export interface AssemblyStepRequest {
  name: string;
  parts: { key: string; name: string }[];
  /** Sub-assemblies (C15.4), each once, in the order a later one may use the earlier ones. */
  subs: StepSub[];
  instances: StepInstance[];
}

/** What the user chose for a part's file (F1.3, C3.4): the STEP schema, whether faces carry their colors, and a coordinate system the part is written in. */
export interface PartExportOptions {
  schema?: 'AP214' | 'AP242';
  /** Colors in the file; on unless `false`. */
  colors?: boolean;
  /** A coordinate system feature: the part is moved so that its origin and axes are the file's. Absent: the part's own. */
  coordSys?: Id | null;
}

/** The worker that tries an IGES file before it is imported (probe.worker.ts, F2.2). */
/** The worker of a job (`job.ts`), used once. */
export interface JobApi {
  /** Loads its kernel and solver, its messages in `locale`. */
  init(locale: 'zh-TW' | 'en'): Promise<void>;
  /**
   * 「辨識特徵」 (F2.4): the commands that replace imported body `featureId` of `doc` by the features that build the same solid, checked against the body they replace, with
   * what was made and how near it is. Rejects with the reason the user is told when the body cannot be rebuilt the same, or the job went past its limits.
   */
  recognizeFeatures(doc: PartDoc, featureId: Id, blobs: Map<string, Uint8Array>, options?: { approximateSplines?: boolean }): Promise<{ commands: import('@3db/model').Command[]; report: import('@3db/regen').ReconstructReport }>;
  /**
   * A motion study swept with its collisions checked (ADR 0301 §3.5–§3.7): `parts` are what the kernel worker gave for each part key (`motionParts`),
   * `components` the units compared. `progress` hears each frame's driver value as it is found. Rejects with a `MotionError`'s message when the study
   * cannot run.
   */
  motionSweep(request: MotionSweepRequest, progress?: (value: number) => void): Promise<AssemblyMotionChecked>;
}

/** A part as a motion study's job needs it: what its mates are bound to, and its solid as OCCT binary B-rep (`Kernel.shapeBytes`). */
export interface MotionPartData {
  part: MatePart;
  shape: Uint8Array;
}

export interface MotionSweepRequest {
  doc: AssemblyDoc;
  trees: Record<Id, SourceTree>;
  studyId: Id;
  /** By part key; null for a part that is not built or has no solid. */
  parts: Record<string, MotionPartData | null>;
  components: MotionComponent[];
  /** What each unit is called, for the message of a contact. */
  names: Record<string, string>;
}

export interface ProbeApi {
  /** Reads the IGES file as an import does, with messages in `locale`; resolves when it reads, rejects with why when it is refused. */
  probeIges(data: Uint8Array, locale: 'zh-TW' | 'en'): Promise<void>;
}

/** What the user chose for a part's IGES file (F1.4): trimmed surfaces or a B-rep solid, the unit, and as for STEP the colors and a coordinate system. */
export interface PartIgesOptions extends Omit<PartExportOptions, 'schema'> {
  mode?: 'faces' | 'brep';
  unit?: 'MM' | 'INCH';
}

/**
 * What the user chose for an STL (F4.1, ADR 0221): binary or ASCII, the unit, how fine the mesh is (the document's quality when absent), and one file
 * for each body of a part or each component of an assembly instead of one for all. A coordinate system applies to a part only.
 */
export interface StlExportOptions extends Pick<PartExportOptions, 'coordSys'> {
  format?: 'binary' | 'ascii';
  unit?: 'mm' | 'inch';
  quality?: 'coarse' | 'normal' | 'fine';
  split?: boolean;
}

/** STL files written (ADR 0221): one, or one for each body or component, named after it (without `.stl`), and how many triangles there are in all. */
export interface StlOutput {
  files: { name: string; data: Uint8Array }[];
  triangles: number;
}

/** What the user chose for an OBJ or GLB file (ADR 0281): `unit` is for OBJ only (glTF is in metres). */
export interface MeshExportOptions extends Pick<PartExportOptions, 'coordSys'> {
  unit?: 'mm' | 'inch';
  quality?: 'coarse' | 'normal' | 'fine';
}

/** The files written: the GLB, or the OBJ and, when faces have colors, its material file (names with their extension). */
export interface MeshOutput {
  files: { name: string; data: Uint8Array }[];
  triangles: number;
}

/** A part file a derived body reads (C7.5), read by the app from the project folder, with the files it reads in turn. */
export interface SourceFileData {
  /** The path as the derived body writes it (relative to the file that reads it). */
  ref: string;
  /** The file in the project folder: what tells a cycle. */
  path: string;
  bytes: Uint8Array;
  sources?: SourceFileData[];
}

export interface RebuildRequest {
  seq: number;
  doc: PartDoc;
  /** The master files of the document's derived bodies (C7.5); absent when it has none. */
  sources?: SourceFileData[];
  /** Edit sessions evaluate features [0, until). */
  until?: number;
}

/** A body of the part (C7.1) as the FeatureManager shows it: derived from the features, with what the document says of it. */
export interface BodyPayload {
  id: Id;
  name: string;
  reference: boolean;
  /** No feature changes it (ADR 0236). */
  locked?: boolean;
  /** A surface body (4b): no solid, not a part. */
  surface: boolean;
  /** A curve body (C8.3 helix): edges and no faces. */
  curve?: boolean;
  /** Whether it is drawn (D4.6): a hidden body has no faces in mesh, so it cannot be picked either. */
  shown: boolean;
  /** Its faces are numbers face0 … face0 + faces - 1 of the names and fingerprints below. */
  face0: number;
  faces: number;
  volume: number;
}

/** Everything the UI needs from one rebuild; all derived data (never written back into the document). */
/** A STEP file and what was said about writing it (4b-5): a shape written as it is when it could not be made portable. */
export interface StepOutput {
  text: string;
  warnings: string[];
}

export interface RebuildPayload {
  seq: number;
  features: FeatureResult[];
  bodies: BodyPayload[];
  mesh: MeshData | null;
  faceNames: string[];
  faceFingerprints: Fingerprint[];
  edgeNames: string[];
  edgeFingerprints: Fingerprint[];
  vertexNames: string[];
  /** xyz per vertex, in the order of vertexNames. */
  vertexPoints: Float32Array;
  vertexFingerprints: Fingerprint[];
  /** The color of each face, "#rrggbb" or null, in the order of faceNames (C14.2). */
  faceColors: (string | null)[];
  /** Plane of each sketch (datum or model face), including the sketch being edited, and of each reference plane. */
  frames: Map<Id, PlaneFrame>;
  /** The reference axes, points and coordinate systems that were built (C3.3–C3.5). */
  axes: Map<Id, Axis3>;
  points: Map<Id, Vec3>;
  systems: Map<Id, CoordSystem>;
  /**
   * Solved geometry of every sketch that was evaluated. Which of them are drawn is the document's choice
   * (D4.6, `isShown`), so hiding or showing one does not need a rebuild.
   */
  sketchGeometry: Map<Id, Map<Id, SolvedGeometry>>;
  /** Cosmetic threads (C4.9, ADR 0156). */
  cosmeticThreads: CosmeticThreadInfo[];
  /** The STL meshes imported as references (F2.3, ADR 0221), shown or not (the page draws the ones the document shows): copies, so sending them leaves the worker's own read files whole. */
  meshes: { featureId: Id; positions: Float32Array; indices: Uint32Array }[];
  mass: MassProps | null;
  totalMs: number;
  /**
   * The kernel's Emscripten heap now, and its size when this worker booted (bytes). The heap only grows, and a boolean on a B-spline operand leaks 2.5–8.3
   * MiB of it per call (AGENTS.md §3.5), so the page replaces a worker whose heap has grown past `HEAP_GROWTH_LIMIT`. `null` when it cannot be read.
   */
  heapBytes: number | null;
  /** Traps the kernel took as a refusal since it was loaded (ADR 0242): it should be left behind when that costs little. */
  trapsAbsorbed: number;
  heapBase: number | null;
}

/**
 * A part file rebuilt for an assembly (2A). The worker keeps the rebuilt model, keyed by the file's
 * content, for as long as the assembly uses it.
 */
export interface PartBuildPayload {
  /** SHA-256 of the part file's bytes. */
  key: string;
  mesh: MeshData | null;
  /** What went wrong inside the part: features that failed, imported data the file lacks. */
  problems: string[];
  // The part's elements in the mesh's order, for picking them on a component (2C): persistent names,
  // fingerprints, and the geometry a mate can use (null where it cannot).
  faceNames: string[];
  faceFingerprints: Fingerprint[];
  faceGeometry: (MateGeometry | null)[];
  edgeNames: string[];
  edgeFingerprints: Fingerprint[];
  edgeGeometry: (MateGeometry | null)[];
  /** Adjacent faces, for a circular SmartMate's physical seating faces. */
  edgeFaces?: number[][];
  vertexNames: string[];
  /** xyz per vertex, in the order of vertexNames. */
  vertexPoints: Float32Array;
  vertexFingerprints: Fingerprint[];
  /** The part's reference planes (its default planes are the same in every part). */
  planes: { id: Id; name: string; frame: PlaneFrame }[];
  /** Built coordinate systems exposed to measurement in the assembly. */
  systems: { id: Id; name: string; system: CoordSystem }[];
  /** The part's features in history order, listed under its component in the assembly's FeatureManager; editing opens the source part (see `partFeatures`). */
  features: { id: Id; name: string; type: Feature['type']; status: 'ok' | 'error' | 'suppressed'; sketches?: Id[] }[];
  /** Every body it has is a reference body (C7.1): a design aid, not a part to count (C15.16). */
  referenceOnly: boolean;
  /** The part file's properties (B8.3): the parts list reads the vendor and the part number from them (C15.16). */
  properties: Record<string, string>;
  /** Its mass properties (E1.2): the bodies that count, for a density of one, and the density of its material in g/cm³ (null: none chosen). Null when it has no body. */
  mass: PartMass | null;
  /** What a drawing says in words of its features (ADR 0309); absent for a mirrored part. */
  callouts?: FeatureCallout[];
  /** The STL references the part shows (ADR 0221), in its own frame (mirrored with it): drawn with each component and measured on it (ADR 0268). */
  referenceMeshes?: { featureId: string; positions: Float32Array; indices: Uint32Array }[];
  ms: number;
}

/** Solving the sketch being edited, without rebuilding the model (like SolidWorks inside a sketch). */
export interface SketchSolveRequest extends SolveOptions {
  seq: number;
  sketch: SketchFeature;
}

export interface SketchSolvePayload {
  seq: number;
  geometry: Map<Id, SolvedGeometry>;
  status: SketchStatus;
  dof: number;
  conflicting: Id[];
  redundant: Id[];
  entityStatus?: Map<Id, EntityStatus>;
  entityFreedom?: Map<Id, EntityFreedom>;
  /** Why the sketch cannot make a closed profile yet (open ends, branches); empty when it can. */
  problems: string[];
  message?: string;
  /** The lines the relations could only be met by shrinking to a point (ADR 0211): the solve is then `failed`, with `message` saying so. */
  collapsed?: Id[];
  ms: number;
}

/** Edges (and faces, by their outlines) of the model to turn into sketch entities, or into pierce points (C1.18, C1.26). */
export interface ConvertRequest {
  sketchId: Id;
  /** Edges, and (to convert, ADR 0171) vertices: each becomes a point that follows it. */
  edges: Ref[];
  faces: Ref[];
  /** A whole earlier sketch to convert (ADR 0175): its lines, circles, arcs and free points. */
  sketch?: Id;
  mode: 'convert' | 'pierce' | 'intersect' | 'silhouette';
}

export interface ConvertPayload {
  items: Converted[];
  /** Why the others could not be converted. */
  errors: string[];
}

/**
 * What interference found (E2.1): where components share volume (each overlap meshed, in the assembly's frame, with its centre of mass and box, ADR 0180),
 * and what could not be compared.
 */
export interface InterferenceResult {
  overlaps: { a: string; b: string; volume: number; center: Vec3; min: Vec3; max: Vec3; regions: { volume: number; center: Vec3; min: Vec3; max: Vec3; anchor: Vec3 }[]; mesh: MeshData }[];
  /** Pairs of parts the kernel was asked about. */
  checked: number;
  /** Components with a part that is not built. */
  unknown: string[];
  failed: { a: string; b: string; message: string }[];
  ms: number;
}

/** What the clearance check found (E2.2): the pairs of components closer than the least clearance asked for, the closest first. */
export interface ClearanceResult {
  rows: ClearanceRow[];
  checked: number;
  unknown: string[];
  failed: { a: string; b: string; message: string }[];
  ms: number;
}

/** Room to take a component out (E2.2): see `sweepClearance`. */
export interface SweepOutcome extends SweepResult {
  ms: number;
}

/** What a component that moves runs into (A3.6): the pairs of components that share volume, one of them a component that moves. */
export interface CollisionResult {
  pairs: { a: string; b: string }[];
  ms: number;
}

/** A view of a drawing asked for (C16.2): the parts it shows, as built for the app (by key), where each is, and the direction it is seen from. */
export interface DrawingViewRequest {
  parts: { part: string; mirrored: boolean; pose: Pose; /** A view of an assembly (B2.2): the leaf's id, which says which part of it an edge of the view is in. */ leaf?: string }[];
  /** Where it is seen from: the direction it looks along and the sheet's up. */
  axes: ViewAxes;
  /** A section (C16.3): the plane that cuts it, its normal toward the viewer (the side taken away); a stepped or aligned one's whole line too (D-I5). */
  cut?: SectionCut;
  /** Also where each part is in the view (C16.6): what the balloons of an assembly drawing point at. */
  anchors?: boolean;
  /** The flat pattern of the (first) part, not a projection of it (S-1): its outline and bend lines. */
  flat?: boolean;
  /** Also the image of its faces (ADR 0146), `px` pixels a millimetre of the view at full size: a shaded view's. */
  shade?: { px: number };
  /** The edges this view hides (B2.2): their lines are taken out of what it shows. */
  hiddenEdges?: DrawingRef[];
}

/** What a view of a drawing looks like: its lines at full size (and, when asked, its shading), or why they could not be made. */
export type DrawingViewResult = { lines: import('@3db/regen').DrawingProjection & { bends?: import('@3db/drawing').ViewLines['bends'] }; /** Where each part is, in the order asked, when asked for. */ anchors?: [number, number][]; shade?: ShadeImage | { error: string }; ms: number } | { error: string };

/** What a view of a drawing can be dimensioned from, or why not (C16.4). */
/** What a view can be dimensioned from: its features, and (D-I2) the edges and vertices of the part by name, projected, for the drawing to see which are drawn. */
export type DrawingFeaturesResult = { features: ViewFeature[]; edges?: ViewEdgeSet; sketchCircles?: DrawingSketchCircle[] } | { error: string };

/** What the elements a drawing's dimensions point at are, one for each reference asked, or why one could not be told (it is gone, or not something to dimension). */
export interface AutoDrawingRequest {
  /** The key of a part built with `buildPart`. */
  part: string;
  /** The part file as the drawing refers to it (from the drawing's folder), and the drawing's name. */
  source: string;
  name: string;
  standard: DrawingStandard;
  material?: string;
  /** The general tolerance for the title block (ADR 0288); absent leaves it blank. */
  generalTolerance?: string;
  /** The unspecified tolerances (ADR 0299); absent: none. */
  unspecifiedTolerance?: GeneralTolerance;
  /** The direction the main view looks from, and how it is turned (ADR 0292); absent: as the maker ranks them. */
  main?: ViewName;
  turn?: 'auto' | 'flat' | 'upright';
}

/** The directions a part's main view can look from, best first, as the automatic drawing ranks them (ADR 0292): for the user to choose from. */
export interface MainViewChoice {
  direction: ViewName;
  /** 0 to 1, the higher the better. */
  score: number;
  /** Round elements seen in their true shape, and the share of the lines that are hidden. */
  trueShapes: number;
  hiddenRatio: number;
  /** Whether 'auto' lays the part flat in this view (it is clearly taller than wide there). */
  turnsFlat: boolean;
}

export interface AutoDrawingResult {
  doc: DrawingDoc;
  /** Whether the self-check found everything the part needs written, and how many things it did not. */
  complete: boolean;
  missing: number;
}

export type DrawingElementsResult = { elements: (ElementFacts | { error: string })[] } | { error: string };

export interface KernelApi {
  entranceTarget(refs: Ref[], seq: number): Promise<import('@3db/regen').EntranceTarget>;
  /** Where a fillet or a chamfer being edited can be dragged (ADR 0312), on the model of rebuild `seq`; null when that is no longer the model, or when it has no corner. */
  valueCorner(feature: import('@3db/model').FilletFeature | import('@3db/model').ChamferFeature, seq: number): Promise<import('@3db/regen').ValueCorner | null>;
  init(): Promise<{ occtMs: number; gcsMs: number }>;
  /** The language of the messages the worker makes (errors, warnings); what it made before keeps its language. */
  setLocale(locale: Locale): Promise<void>;
  /** Imported data by SHA-256 (F2.1): the whole set when a part is loaded, one more on each import. */
  setBlobs(blobs: Map<string, Uint8Array>): Promise<void>;
  addBlob(sha256: string, data: Uint8Array): Promise<void>;
  rebuild(req: RebuildRequest): Promise<RebuildPayload>;
  solveSketch(req: SketchSolveRequest): Promise<SketchSolvePayload>;
  /** What these model edges and face outlines look like on the plane of the sketch being edited. */
  convertReferences(req: ConvertRequest): Promise<ConvertPayload>;
  /** What the sketch can snap to on the model (modelSnapItems): its edges in the plane, the others projected onto it, where edges pass through it; the model before the sketch, as the last rebuild left it. */
  sketchSnapItems(sketchId: Id, shown?: Id[]): Promise<SnapItem[]>;
  /** STEP of the rebuilt part, its product named `name`. */
  exportStep(doc: PartDoc, name: string, options?: PartExportOptions): Promise<StepOutput>;
  /** IGES of the rebuilt part (F1.4), its product named `name`; the text and what was said about writing it. */
  exportIges(doc: PartDoc, name: string, options?: PartIgesOptions): Promise<StepOutput>;
  /** STL of the bodies that count (F4.1, ADR 0221): reference bodies and imported meshes are not written. */
  exportStl(doc: PartDoc, name: string, options?: StlExportOptions): Promise<StlOutput>;
  /** STL of an assembly (ADR 0221): each part meshed once, placed where each of its components is, down through the sub-assemblies. */
  exportAssemblyStl(request: AssemblyStepRequest, options?: StlExportOptions): Promise<StlOutput>;
  /** OBJ or GLB of a part (ADR 0281): an object for each body but the reference ones, with the colors of its faces. `base` is the file name without extension. */
  exportMesh(doc: PartDoc, base: string, format: 'obj' | 'glb', options?: MeshExportOptions): Promise<MeshOutput>;
  /** OBJ or GLB of an assembly (ADR 0281): each part meshed once, an object for each component where it is. */
  exportAssemblyMesh(request: AssemblyStepRequest, base: string, format: 'obj' | 'glb', options?: MeshExportOptions): Promise<MeshOutput>;
  /** Rebuilds a part file of an assembly, once per content (`key` = SHA-256 of `bytes`). */
  buildPart(key: string, bytes: Uint8Array, onStage?: (stage: PartStage) => void, sources?: SourceFileData[]): Promise<PartBuildPayload>;
  /** STEP of an assembly (F1.2) as the components are placed in `req`; parts are the ones rebuilt for it (`buildPart`). */
  exportAssemblyStep(req: AssemblyStepRequest): Promise<StepOutput>;
  /**
   * The mirror of a part already built (C15.13): its shape mirrored in its own x = 0 plane, meshed. key is the mirror's (mirrorKey);
   * only the mesh is given, a derived copy has no elements to pick. Null when the part has no body or is not built.
   */
  buildMirrorPart(partKey: string): Promise<PartBuildPayload | null>;
  /** The structure of an assembly STEP (F2.8): its products, and each part's shape written as a STEP file of its own. Refuses, saying why, what cannot be used. */
  readStepAssembly(bytes: Uint8Array): Promise<StepAssemblyPlan>;
  /** Measures one or two elements (E1.1): of the part that is open (part null in the targets) or of parts as the assembly places them; see measureTargets. */
  measure(targets: MeasureTarget[], elementsOnly?: boolean): Promise<MeasureReport>;
  /** The interference of components (E2.1): the volume their parts share, each overlap as a mesh. Parts are the ones rebuilt for the assembly (buildPart). */
  interference(components: InterferenceComponent[]): Promise<InterferenceResult>;
  /** Exact HLR outer contours of the open part in a view, as closed flat polylines [x0,y0,x1,y1,...] in mm. */
  outlineContours(dir: Vec3, up: Vec3): Promise<number[][] | null>;
  /** The lines of the views of a drawing (C16.2, A4.4): exact hidden-line removal on parts built for the app (`buildPart`); one result for each request. */
  drawingViews(requests: DrawingViewRequest[]): Promise<DrawingViewResult[]>;
  /** The triangles and edges of what a view shows, in model coordinates: the preview of an axonometric view being turned (ADR 0280). */
  drawingPreviewMesh(parts: DrawingViewRequest['parts']): Promise<import('@3db/drawing').PreviewMesh>;
  /** What each view can be dimensioned from (C16.4): the planes it sees edge-on and the cylinders it sees as circles, of the part built for the app. */
  drawingFeatures(requests: { part: string; axes: ViewAxes; flat?: boolean }[]): Promise<DrawingFeaturesResult[]>;
  /**
   * The edges and vertices of the parts of a view of an assembly, by name (D-I2): each part put where the assembly has it (`pose`, `mirrored`), its references
   * carrying the leaf's id (`leaf`).
   */
  drawingAssemblyEdges(requests: { parts: { part: string; mirrored: boolean; pose: Pose; leaf: string }[]; axes: ViewAxes }[]): Promise<({ edges: ViewEdgeSet; features?: ViewFeature[] } | { error: string })[]>;
  /** What the elements of a part that dimensions point at are (C16.4), by persistent name. */
  autoDrawing(request: AutoDrawingRequest): Promise<AutoDrawingResult>;
  /** The main views a built part can have, best first (ADR 0292). */
  mainViewChoices(part: string): Promise<MainViewChoice[]>;
  drawingElements(requests: { part: string; refs: DrawingRef[] }[]): Promise<DrawingElementsResult[]>;
  /** What a motion study's job needs of each part (ADR 0301 §3.7): its mate data and its solid as bytes; null for one not built or without a solid. */
  motionParts(keys: string[]): Promise<Record<string, MotionPartData | null>>;
  /** The clearance between components (E2.2): the pairs closer than `least` mm, the closest first; with `only`, just those with one of these components. */
  clearance(components: InterferenceComponent[], least: number, only?: string[]): Promise<ClearanceResult>;
  /** How far `mover` can move along `dir` before it meets another component, at most `length` mm (E2.2). */
  sweep(components: InterferenceComponent[], mover: string, dir: Vec3, length: number): Promise<SweepOutcome>;
  /** The collisions of the components that move (A3.6): the pairs with a part that shares volume. */
  collisions(components: InterferenceComponent[], movers: string[]): Promise<CollisionResult>;
  /** The geometry check (E3.1) of parts: each by its key as built for the assembly, or the open part for null. Null for one that has no body or is not built. */
  checkGeometry(parts: (string | null)[]): Promise<(GeometryReport | null)[]>;
  /** The mass properties with the centre and inertia integrated, of a part of the assembly by its key, or of the open part with null (E1.2, ADR 0241). Seconds on spline faces. */
  exactMass(key: string | null): Promise<MassProps | null>;
  cavityVolume(endFaces: readonly string[]): Promise<number>;
  selectionVolumes(seq: number, faces: readonly string[]): Promise<{ id: string; volume: number }[]>;
  cavityGraphics(seq: number): Promise<CavityGraphic[]>;
  /** The draft of every face of the part as it is shown to a mold that opens along `pull` (E3.2); `required` is the angle in radians. */
  analyzeDraft(pull: [number, number, number], required: number): Promise<DraftReport>;
  /** What of every face of the part as it is shown a mold that opens along `pull` can see from either end (E3.3). */
  analyzeUndercut(pull: [number, number, number]): Promise<UndercutReport>;
  /** How thick the wall is at every face of the part as it is shown, and which faces are under `min` or over `max` mm (E3.5). */
  analyzeThickness(limits: { min?: number; max?: number }): Promise<ThicknessReport>;
  /**
   * The flat pattern of the sheet metal part as it is shown (its outline, bend lines and sizes, C11.3) and its manufacturability checks against the limits given (ADR 0090); the
   * pattern is made once for both. `report` is null, and `error` says why, when the pattern cannot be made; the checks are still those that need no pattern.
   */
  flatPattern(limits: SheetCheckLimits): Promise<{ report: FlatReport | null; mesh: MeshData | null; error: string | null; checks: SheetCheck[] }>;
  /** Lets go of every rebuilt part file except these. */
  retainParts(keys: string[]): Promise<void>;
  /**
   * Solves an assembly's mates on the parts rebuilt for it (`trees`: component id → what the component is: a part by
   * its key, or a sub-assembly and what is in it, C15.4); with a goal, moves a component as far as its mates allow
   * (dragging, numeric moves).
   */
  solveAssembly(doc: AssemblyDoc, trees: Record<Id, SourceTree>, options?: AssemblySolveOptions): Promise<AssemblyResult>;
  /** A motion study's driver measured where the components are (ADR 0301 §3.2): mm, or radians (a turn: in (−π, π]). Rejects saying why it cannot be. */
  motionDriverValue(doc: AssemblyDoc, trees: Record<Id, SourceTree>, driver: MotionStudy['driver'], poses: Map<Id, Pose>): Promise<number>;
}
