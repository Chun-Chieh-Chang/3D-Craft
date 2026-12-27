import { getLocale, LEGACY_ENCODING, t } from '@3db/i18n';
import type { BRepBuilderAPI_MakeShape, Geom_BSplineCurve, Geom_OffsetCurve, GProp_GProps, NCollection_Array1_gp_Pnt2d, NCollection_List_TopoDS_Shape, TopoDS_Shape, TopoDS_Wire } from 'libcascade/single/init';
import { anyHit, buildBvh, nearestHitAt, triangleNormal } from './rays';
import { forEachSample } from './sampling';
import { escapeStepText, stepBytesAsAscii } from './stepText';

/** The code page a STEP file's raw non-ASCII bytes are read in when they are not UTF-8 (the file does not say): that of the user's language. */
import { inheritBodySurface, sameSurface } from './sameSurface';
import { planSectionPath } from './sectionPath';
import { chainEnds, loopPoints, sweepCurveVolumeFloor, sweepVolumeFloor } from './sweepFloor';

/** Points taken along each edge of a curve a sweep follows (ADR 0269): to join the edges, and for the length and turning of the floor. */
const SWEEP_CURVE_SAMPLES = 200;
import { chainBoundary, signedLoopArea, type Seg } from './section-loops';
import { certifyOffset, type Seg2 } from './section-envelope';
import { outerContoursFromLines } from './outline';
import { lyingOn } from './overlap';
import { alongThread, joinPieces, ontoEdges, type SheetEdge } from './threadView';
import { approximateSection } from './section-approximation';
import { chainCurve, deviation, exactify, inArena, setRoundDeadline, supportOf, type Support } from './exactRound';
import { arcSections, distancesToEdge, rollingBall, sharpCurve } from './roundRecognition';
import { surfaceDeviation, type Deviation } from './surfaceDeviation';
import { coaxialRails, stripSurfaces } from './coaxialStrip';
import { cavityShell, discoverCavitySeals } from './cavity';
import { Arena, letGo, loadOcct, ShapeIndex, type LoadOptions, type OC } from './occt';
import {
  KernelError,
  isTrap,
  rethrowTrap,
  type CurveGeometry,
  type EdgeInfo,
  type FaceInfo,
  type FaceOrigin,
  type Distance,
  type DraftFace,
  type DraftReport,
  type RingSide,
  type ThicknessClass,
  type ThicknessFace,
  type ThicknessReport,
  type ThicknessSpot,
  type UndercutClass,
  type UndercutFace,
  type UndercutReport,
  type GapReport,
  type GeometryReport,
  type ImportDiagnostics,
  type ImportOptions,
  type ImportResult,
  type MassProps,
  type MeshData,
  type StepAssemblyContents,
  type StepAssemblyPrototype,
  type StepComponent,
  type StepExportOptions,
  type IgesExportOptions,
  type MeshOptions,
  type ProjectedView,
  type ViewDirection,
  type OpResult,
  type ShapeId,
  type Topology,
  type Vec3,
  type VertexInfo,
  type SurfaceGeometry,
  type EdgeSample,
  type EdgeCrossing,
  type EdgeNearest,
  type EdgeSamplingResult,
  type HelixCurveSpec,
  type HelixCurveResult,
  type HelixAxisPath,
  type HomogeneousPole,
  type SectionEdge,
  type NurbsSectionEdge,
} from './types';

/** How far a surface made by offsetting may be from the gap asked for (mm): the check of every surface feature (ADR 0067). */
export const SURFACE_TOLERANCE = 0.05;

/** The class of a face from the share of its area seen along +pull, along -pull, and from neither: see `Kernel.undercutAnalysis`. */
function undercutClass(up: number, down: number, blocked: number): Exclude<UndercutClass, 'unknown'> {
  if (blocked >= 0.95) return 'undercut';
  if (blocked > 0.05) return 'partial';
  if (up >= 0.95 && down >= 0.95) return 'both';
  if (up >= 0.95) return 'up';
  if (down >= 0.95) return 'down';
  return 'split';
}

/** The class of a face whose samples run from `min` to `max` (radians) for a required draft: see `Kernel.draftAnalysis`. */
function draftClass(min: number, max: number, required: number): 'positive' | 'negative' | 'required' | 'straddle' {
  if (min >= required) return 'positive';
  if (max <= -required) return 'negative';
  return min < -required && max > required ? 'straddle' : 'required';
}

const round3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * How far an offset is from the gap asked for. With rounded joins (the default) every point of the result is `expected` from the source, so it is the largest
 * difference; with sharp joins the corners are farther by design, so only a result that comes nearer than `expected` is wrong.
 */
const gapError = (gap: GapReport, expected: number, sharp: boolean): number => (sharp ? Math.max(0, expected - gap.min) : gap.deviation);

/** Sketch-plane frame (structurally identical to @3db/model PlaneFrame; the kernel stays dependency-free). */
export interface Frame {
  origin: Vec3;
  xDir: Vec3;
  yDir: Vec3;
  normal: Vec3;
}

type P2 = [number, number];
export type Segment =
  | { kind: 'line'; a: P2; b: P2; source: string }
  | { kind: 'arc'; c: P2; r: number; from: P2; to: P2; ccw: boolean; source: string }
  | { kind: 'circle'; c: P2; r: number; source: string }
  | { kind: 'ellipse'; c: P2; rx: number; ry: number; angle: number; source: string }
  | {
      kind: 'spline';
      points: P2[];
      closed: boolean;
      source: string;
      bezierPoles?: P2[];
      /** Drawn exactly as this clamped (rational) B-spline of `poles`; `points` are then only samples of it. */
      nurbs?: { poles: P2[]; degree: number; knots: number[]; mults: number[]; weights?: number[] };
    };

/** Counter-clockwise outer loop with clockwise holes (as produced by @3db/sketch findProfiles). */
export interface Region {
  outer: Segment[];
  holes: Segment[][];
}

/** What a sweep ends on besides its depth: a face of a shape (up to a face), or the surface of a whole body (up to a body). */
export type Until = { target: ShapeId; face: number } | { body: ShapeId };

/** A screw thread (螺牙): see `Kernel.thread`. */
export interface ThreadSpec {
  /** A point on the axis and the way it runs (any length). */
  axis: { origin: Vec3; dir: Vec3 };
  /** From one thread to the next along the axis; the lead (one turn) is pitch × starts. */
  pitch: number;
  /** How many threads run side by side (a whole number from 1). */
  starts: number;
  hand: 'right' | 'left';
  /** The stretch of the axis the thread covers, from `axis.origin` along `axis.dir`; from < to. */
  from: number;
  to: number;
  /** A tapered thread: the half angle of its cone (radians), the profile moving away from the axis along `axis.dir` (towards it when negative). */
  taper?: number;
  /** The whole thread turned about the axis (radians, counter-clockwise about `axis.dir`). */
  phase?: number;
  /** Fade-in turns at the start (tooth height transitions from 0 to full height). */
  fadeTurnsIn?: number;
  /** Fade-out turns at the end (tooth height transitions from full height to 0). */
  fadeTurnsOut?: number;
}

/** Limits of a thread: more starts, a steeper taper or more turns than these is refused, not tried. */
export const THREAD_MAX_STARTS = 16;
export const THREAD_MAX_TAPER = (30 * Math.PI) / 180;
export const THREAD_MAX_TURNS = 400;

/** A helix curve (C8.3) of more turns than this is refused, not tried: each turn is an edge, and 5000 turns already took 0.7 s and as many shapes. */
export const HELIX_MAX_TURNS = 1000;

/** A knurl (壓花): see `Kernel.knurl`. */
export interface KnurlSpec {
  /** A point on the axis and the way it runs (any length). */
  axis: { origin: Vec3; dir: Vec3 };
  /** The blank's outer radius: the surface the grooves are cut into (half the knurled diameter the drawing gives). */
  radius: number;
  /** How many grooves go round the circumference (a whole number). */
  count: number;
  /** The stretch of the axis the knurl covers, from `axis.origin` along `axis.dir`; from < to. */
  from: number;
  to: number;
  /** How deep a groove cuts in from `radius`. */
  depth: number;
  /** The full angle between a groove's two flanks (radians). */
  included: number;
  /**
   * 'straight' grooves run along the axis; 'helical' runs at `angle` to it, one hand. One call is one hand of grooves: a
   * diamond is both hands, and is cut as two of these in turn — a single tool holding both would have its solids crossing
   * each other, which OCCT does not resolve (see `Kernel.knurl`).
   */
  pattern: 'straight' | 'helical';
  /** The angle of a groove to the axis (radians) for 'helical'; ignored for 'straight'. */
  angle?: number;
  /** Which way a 'helical' groove winds. Default: 'right'. */
  hand?: 'right' | 'left';
  /** The whole pattern turned about the axis (radians, counter-clockwise about `axis.dir`). */
  phase?: number;
}

/** Limits of a knurl: more grooves, a steeper helix, a shallower V or a deeper cut than these is refused, not tried. */
export const KNURL_MIN_GROOVES = 3;
export const KNURL_MAX_GROOVES = 200;
export const KNURL_MAX_ANGLE = (45 * Math.PI) / 180;
export const KNURL_MIN_INCLUDED = (10 * Math.PI) / 180;
export const KNURL_MAX_INCLUDED = (170 * Math.PI) / 180;
/** The most whole turns one groove may be swept over: a knurl needing more is a screw, not a knurl. */
export const KNURL_MAX_TURNS = 40;
/** The most turn-pieces a knurl may be made of (grooves × hands × turns): a finer one is a file, not a knurl. */
export const KNURL_MAX_PIECES = 4000;
/**
 * How far a groove's cutter is carried past the blank, as a share of its depth: the cut has to break the surface, and a
 * cutter that stops exactly on it leaves a face of the tool and a face of the body on the same surface.
 */
export const KNURL_OVERSHOOT = 0.25;

/** One hand of a knurl's grooves, as `Kernel.knurlSet` needs it (everything `Kernel.knurl` has worked out once for both hands). */
interface KnurlSet {
  radius: number;
  count: number;
  from: number;
  to: number;
  depth: number;
  /** Half a groove's width where it leaves the blank (the cutter reaches `KNURL_OVERSHOOT · depth` past it). */
  half: number;
  /** How far out the cutter reaches: `radius` plus the overshoot. */
  reach: number;
  /** The angle of the groove to the axis: 0 for a straight one. */
  angle: number;
  /** +1 for a right hand groove, −1 for a left one. */
  hand: number;
  phase: number;
  /** '' for a single set, 'R' or 'L' for the two hands of a diamond: what tells their faces apart in their names. */
  tag: string;
  /** Whole turns the sweep starts before `from`. */
  back: number;
  /** Whole turns it runs for. */
  turns: number;
}

/** One direction of an extrusion: where it goes, its draft (radians, positive narrows along it) and what it ends on. */
export interface SweepSpec {
  vector: Vec3;
  offset?: number;
  draft?: number;
  until?: Until;
}

const T = {
  FACE: 'TopAbs_FACE',
  EDGE: 'TopAbs_EDGE',
  VERTEX: 'TopAbs_VERTEX',
} as const;

/**
 * An edge tolerance at or below this asks for no allowance (ADR 0249): OCCT's own confusion distance, which every file joined to working precision is
 * within, so recognition of such a file is held to `RECOGNIZE_TOLERANCE` as before.
 */
const FILE_TOLERANCE_FLOOR = 1e-7;
/** How far from the exact draft a wall may be for a section to read its curve exactly at any height (ADR 0255); a wall this program makes is within 1e-9. */
const DRAFTED_WALL_READ = 1e-6;

/**
 * How many pieces one stretch of a variable-radius law (C5.2, ADR 0167) is cut into. OCCT fills its laws smoothly, so the straight line between two
 * control points has to be sampled to come out straight; at this many pieces the fill stays within a few hundredths of a millimetre of it (measured:
 * a law of 2 to 6 over a 40 mm edge comes out with the radius of the line at every position to 1e-5, and its volume to 1e-4 of the integral).
 */
const LAW_STRETCH_SAMPLES = 64;

/**
 * How large the tolerance of a fillet's result may be, as a fraction of the smallest radius it was asked for (ADR 0214). Measured over the 504 fillets of
 * the test suite: a sound result is 1e-7 (median) to 0.025 mm on a 0.5 mm radius, 5 % of it, and meshes without a hole; the one that did not mesh had 18.09 mm,
 * 36 times the radius. A quarter of the radius lies between the two, 5 times above the largest sound one.
 */
/** How long the exact rolling ball may take for one round (one contour of a fillet) before the round keeps OCCT's surface (C2). */
const EXACT_ROUND_MS = 20_000;
const FILLET_TOLERANCE_RATIO = 0.25;
/**
 * Same tolerance gate for chamfers (ADR 0214 §7): 1,219 chamfers across the test corpus stayed at max ratio 6.25e-4 (max tolerance 1e-4 mm),
 * while coincident-edge chamfers explode to 18+ mm (ratio 23–90) and leave open mesh edges.
 */
const CHAMFER_TOLERANCE_RATIO = 0.25;

/**
 * How loose a fillet made on a body cut at its joints (ADR 0265) may be before the uncut body's fillet is made too and the tighter one kept. OCCT's
 * pieces of one round, each approximated on its own, meet with gaps: over the rolling-ball fuzz's 95 cut rounds, 39 came out above 1.5e-4 (edge
 * tolerances 5e-4 to 1.2e-2, vertices ten times that), where the uncut rounds of the same edges were 1e-4 (2026-11-24). Twice OCCT's own 1e-4.
 */
const CUT_FILLET_TOLERANCE = 2e-4;

/** The corner two faces make at a place on their edge (`Kernel.edgeCorners`). */
export interface EdgeCorner { at: Vec3; faces: [number, number]; into: [Vec3, Vec3] }

/** A body cut at its joints below C2 before a fillet (ADR 0265), with each of its faces, edges and vertices followed back to the uncut body's (-1: new). */
interface FilletCut {
  shape: TopoDS_Shape;
  faces: ShapeIndex;
  edges: ShapeIndex;
  verts: ShapeIndex;
  /** The pieces of the edges to fillet, on the cut body. */
  pieces: TopoDS_Shape[];
  faceFrom: number[];
  edgeFrom: number[];
  vertFrom: number[];
}

/**
 * The history of a fillet made on a cut body, told in the uncut body's faces, edges and vertices (ADR 0265 §3.4): a face kept or modified from a piece
 * is kept or modified from the face the piece was cut from (a face cut in two is "modified" either way), a face generated from an edge's piece is
 * generated from that edge. An origin in something the cut itself made (a vertex where it cut an edge, the line where it cut a face) is left out:
 * it was not in the body the fillet was asked of.
 */
function composeOrigins(raw: FaceOrigin[][], cut: FilletCut): FaceOrigin[][] {
  return raw.map((list) => {
    const out: FaceOrigin[] = [];
    for (const o of list) {
      if (!('kind' in o) || !('index' in o) || (o.kind !== 'face' && o.kind !== 'edge' && o.kind !== 'vertex')) { out.push(o); continue; }
      const index = (o.kind === 'face' ? cut.faceFrom : o.kind === 'edge' ? cut.edgeFrom : cut.vertFrom)[o.index] ?? -1;
      if (index < 0) continue;
      const rel = o.rel === 'same' && o.kind === 'face' && cut.faceFrom.filter((i) => i === index).length > 1 ? 'modified' : o.rel;
      const next = { ...o, rel, index } as FaceOrigin;
      if (!out.some((x) => JSON.stringify(x) === JSON.stringify(next))) out.push(next);
    }
    return out;
  });
}

const add = (a: Vec3, b: Vec3, s = 1): Vec3 => [a[0] + b[0] * s, a[1] + b[1] * s, a[2] + b[2] * s];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (a: Vec3): number => Math.hypot(a[0], a[1], a[2]);
const normalize = (a: Vec3): Vec3 => {
  const l = norm(a);
  return l > 0 ? [a[0] / l, a[1] / l, a[2] / l] : [0, 0, 0];
};

/** Area-weighted vertex normals. Vertices are per face, so smoothing never crosses a face boundary. */
function smoothNormals(positions: number[], indices: number[], faceRanges: number[]): Float32Array {
  const n = new Float32Array(positions.length);
  for (let r = 0; r < faceRanges.length; r += 3) {
    const end = faceRanges[r]! + faceRanges[r + 1]!;
    for (let t = faceRanges[r]!; t < end; t += 3) {
      const [a, b, c] = [indices[t]! * 3, indices[t + 1]! * 3, indices[t + 2]! * 3];
      const ux = positions[b]! - positions[a]!, uy = positions[b + 1]! - positions[a + 1]!, uz = positions[b + 2]! - positions[a + 2]!;
      const vx = positions[c]! - positions[a]!, vy = positions[c + 1]! - positions[a + 1]!, vz = positions[c + 2]! - positions[a + 2]!;
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      for (const v of [a, b, c]) {
        n[v] = n[v]! + nx;
        n[v + 1] = n[v + 1]! + ny;
        n[v + 2] = n[v + 2]! + nz;
      }
    }
  }
  for (let i = 0; i < n.length; i += 3) {
    const len = Math.hypot(n[i]!, n[i + 1]!, n[i + 2]!) || 1;
    n[i] = n[i]! / len;
    n[i + 1] = n[i + 1]! / len;
    n[i + 2] = n[i + 2]! / len;
  }
  return n;
}

/** The lines of a view before the hidden ones that lie on seen ones are left out. */
interface ViewPieces {
  visible: number[][];
  hidden: number[][];
  tangent: number[][];
  tangentHidden: number[][];
}

/**
 * Coarse-grained facade over OCCT (A1). Every operation reports face provenance so the naming
 * layer can build persistent names (A1.8). Callers own returned shapes and must release them.
 */
export class Kernel {
  private shapes = new Map<ShapeId, TopoDS_Shape>();
  /**
   * Traps taken as a refusal since this module was loaded (see `refusalWords`). It answered, but it has trapped: whoever holds it should move to a new one when that costs little (ADR 0242).
   */
  trapsAbsorbed = 0;
  /** The finest tolerance each shape has been meshed to (see `mesh`). */
  private meshedTo = new Map<ShapeId, number>();
  private nextId = 1;
  private fileSeq = 0;

  private constructor(readonly oc: OC) {}

  static async load(options: LoadOptions = {}): Promise<Kernel> {
    return new Kernel(await loadOcct(options));
  }

  // ------------------------------------------------------------------ handles

  private put(shape: TopoDS_Shape): ShapeId {
    const id = this.nextId++ as ShapeId;
    this.shapes.set(id, shape);
    return id;
  }

  private get(id: ShapeId): TopoDS_Shape {
    const s = this.shapes.get(id);
    if (!s) throw new KernelError(t('kernel.handleReleased', { id }));
    return s;
  }

  /** A point as a shape (a vertex), so that the exact distance can be measured from it to anything (E1.1); the caller releases it. */
  makeVertex(p: Vec3): ShapeId {
    const arena = new Arena();
    try {
      const made = arena.own(new this.oc.BRepBuilderAPI_MakeVertex(this.pnt(arena, p)));
      const vertex = arena.own(made.Vertex());
      return this.put(vertex.Oriented(vertex.Orientation())); // a handle of its own: the arena lets go of the ones above
    } finally {
      arena.dispose();
    }
  }

  /** A circle as a shape (an edge), so that the exact distance can be measured from a circle found on a reference mesh (ADR 0268); the caller releases it. */
  makeCircleEdge(centre: Vec3, axis: Vec3, radius: number): ShapeId {
    if (!(radius > 0) || !Number.isFinite(radius)) throw new KernelError(t('measure.noElement'));
    const arena = new Arena();
    try {
      const oc = this.oc;
      // any direction square to the axis, for the circle's start
      const helper: Vec3 = Math.abs(axis[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
      const x = normalize(cross(axis, helper));
      const circ = arena.own(new oc.gp_Circ(arena.own(new oc.gp_Ax2(this.pnt(arena, centre), this.dir(arena, axis), this.dir(arena, x))), radius));
      const edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(circ)).Edge());
      return this.put(edge.Oriented(edge.Orientation()));
    } finally {
      arena.dispose();
    }
  }

  /**
   * Triangles as a shape (a compound of flat faces, xyz of three corners each), so that the exact distance can be measured from a flat region of a reference
   * mesh (ADR 0268); a triangle with no area is left out. The caller releases it.
   */
  makeTriangles(corners: ArrayLike<number>): ShapeId {
    const arena = new Arena();
    try {
      const oc = this.oc;
      const compound = arena.own(new oc.TopoDS_Compound());
      const builder = arena.own(new oc.TopoDS_Builder());
      builder.MakeCompound(compound);
      let added = 0;
      for (let i = 0; i + 8 < corners.length; i += 9) {
        const [a, b, c] = [0, 3, 6].map((k): Vec3 => [corners[i + k]!, corners[i + k + 1]!, corners[i + k + 2]!]);
        if (!(norm(cross(sub(b!, a!), sub(c!, a!))) > 0)) continue;
        const poly = arena.own(new oc.BRepBuilderAPI_MakePolygon());
        poly.Add(this.pnt(arena, a!));
        poly.Add(this.pnt(arena, b!));
        poly.Add(this.pnt(arena, c!));
        poly.Close();
        if (!poly.IsDone()) continue;
        const made = arena.own(new oc.BRepBuilderAPI_MakeFace(arena.own(poly.Wire()), true));
        if (!made.IsDone()) continue;
        builder.Add(compound, arena.own(made.Face()));
        added++;
      }
      if (added === 0) throw new KernelError(t('measure.noElement'));
      return this.put(compound.Oriented(compound.Orientation()));
    } finally {
      arena.dispose();
    }
  }

  /** A second handle to the same shape: releasing either leaves the other intact. */
  copy(id: ShapeId): ShapeId {
    const s = this.get(id);
    return this.put(s.Oriented(s.Orientation()));
  }

  release(id: ShapeId): void {
    for (const s of this.supports.get(id)?.values() ?? []) s.release();
    this.supports.delete(id);
    this.drop(this.shapes.get(id));
    this.shapes.delete(id);
    this.meshedTo.delete(id);
    this.madeFrom.delete(id);
    this.drop(this.viewMeshes.get(id)?.shape);
    this.viewMeshes.delete(id);
  }

  /** What a shape was made from by `transformed` or `join`: a view is of moved copies, and the mesh of the part they are copies of will do for each (`meshedForView`). */
  private madeFrom = new Map<ShapeId, { of: ShapeId; m: readonly number[] } | { all: readonly ShapeId[] }>();
  /** For the parts of views along a thread, a copy with the mesh those are drawn from, kept until the part is released. Not the part itself: what it is shown and written with stays as it is. */
  private viewMeshes = new Map<ShapeId, { shape: TopoDS_Shape; tolerance: number }>();

  /** The supports `rollingBall` set up on the faces of each shape, kept until the shape is released. */
  private supports = new Map<ShapeId, Map<number, Support>>();

  get liveShapes(): number {
    return this.shapes.size;
  }

  // ------------------------------------------------------------------ helpers

  /**
   * The words for a refusal at one of the two places where a trap is OCCT's usual answer rather than an accident: the B-spline converter on some faces (a STEP file is then written as it is,
   * with a warning: ADR 0067), and the IGES reader on a broken file (33 of 200 in the fuzz test). The user asked for something that has an answer, so that answer is given, and it is counted so
   * that the module is left behind afterwards. Nowhere else: a trap anywhere else is a crash (ADR 0242), and a test holds this list.
   */
  private refusalWords(e: unknown): string {
    if (!isTrap(e)) return this.errorText(e);
    this.trapsAbsorbed += 1;
    return e instanceof Error ? e.message : String(e);
  }

  /** The words of an OCCT failure. A crash is not one and goes on from here (ADR 0242): that is what lets the sites that ask for its words not swallow it. */
  private errorText(e: unknown): string {
    rethrowTrap(e);
    if (typeof WebAssembly !== 'undefined' && 'Exception' in WebAssembly && e instanceof WebAssembly.Exception) {
      try {
        const [type, message] = this.oc.getExceptionMessage(e);
        return message ? `${type}: ${message}` : type;
      } catch (e) {
        rethrowTrap(e);
        return t('kernel.occtException');
      }
    }
    return e instanceof Error ? e.message : String(e);
  }

  private build(mk: BRepBuilderAPI_MakeShape, label: string, arena: Arena): TopoDS_Shape {
    try {
      mk.Build(arena.own(new this.oc.Message_ProgressRange()));
    } catch (e) {
      throw new KernelError(t('kernel.opFailedWhy', { label, why: this.errorText(e) }));
    }
    if (!mk.IsDone()) throw new KernelError(t('kernel.opFailed', { label }));
    return mk.Shape();
  }

  /** Drains an OCCT list into an array (copy first: the list may alias algorithm-internal storage). */
  private list(list: NCollection_List_TopoDS_Shape): TopoDS_Shape[] {
    const copy = new this.oc.NCollection_List_TopoDS_Shape(list);
    const out: TopoDS_Shape[] = [];
    while (!copy.IsEmpty()) {
      out.push(copy.First());
      copy.RemoveFirst();
    }
    copy.delete();
    list.delete();
    return out;
  }

  private pnt(arena: Arena, p: Vec3) {
    return arena.own(new this.oc.gp_Pnt(p[0], p[1], p[2]));
  }

  private dir(arena: Arena, v: Vec3) {
    return arena.own(new this.oc.gp_Dir(arena.own(new this.oc.gp_Vec(v[0], v[1], v[2]))));
  }

  private xyz(p: { X(): number; Y(): number; Z(): number }): Vec3 {
    return [p.X(), p.Y(), p.Z()];
  }

  // ------------------------------------------------------------------ modelling

  /**
   * A sketch's spline as the very curve the sketch draws (`sampleSpline` of @3db/sketch, ADR 0244): uniform Catmull-Rom through its points, wrapping when closed and mirrored past the ends when
   * open. Each segment is the cubic Bézier P(i), P(i) + (P(i+1) - P(i-1))/6, P(i+1) - (P(i+2) - P(i))/6, P(i+1); the middle points of neighbouring segments have P(i) halfway between them, so
   * a double knot leaves it out and says what the curve is, C1. Clamped, so that a closed curve starts and ends on its first point, as an edge does, with the same tangent both ways.
   */
  private catmullRom(arena: Arena, pts: readonly P2[], closed: boolean, at: (p: P2) => Vec3) {
    const oc = this.oc;
    const n = pts.length;
    const get = (i: number): P2 => {
      if (closed) return pts[((i % n) + n) % n]!;
      if (i < 0) return [2 * pts[0]![0] - pts[1]![0], 2 * pts[0]![1] - pts[1]![1]];
      if (i >= n) return [2 * pts[n - 1]![0] - pts[n - 2]![0], 2 * pts[n - 1]![1] - pts[n - 2]![1]];
      return pts[i]!;
    };
    const segments = closed ? n : n - 1;
    const poles = arena.own(new oc.NCollection_Array1_gp_Pnt(1, 2 * segments + 2));
    const knots = arena.own(new oc.NCollection_Array1_double(1, segments + 1));
    const mults = arena.own(new oc.NCollection_Array1_int(1, segments + 1));
    poles.SetValue(1, this.pnt(arena, at(get(0))));
    poles.SetValue(2 * segments + 2, this.pnt(arena, at(get(segments))));
    for (let i = 0; i < segments; i++) {
      const [a, b, c, d] = [get(i - 1), get(i), get(i + 1), get(i + 2)];
      poles.SetValue(2 * i + 2, this.pnt(arena, at([b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6])));
      poles.SetValue(2 * i + 3, this.pnt(arena, at([c[0] - (d[0] - b[0]) / 6, c[1] - (d[1] - b[1]) / 6])));
    }
    for (let i = 0; i <= segments; i++) {
      knots.SetValue(i + 1, i);
      mults.SetValue(i + 1, i === 0 || i === segments ? 4 : 2);
    }
    return arena.own(new oc.Geom_BSplineCurve(poles, knots, mults, 3, false));
  }

  private wire(arena: Arena, frame: Frame, loop: Segment[], hole: boolean, sources: Map<TopoDS_Shape, string>): TopoDS_Wire {
    const oc = this.oc;
    const at = (p: P2): Vec3 => add(add(frame.origin, frame.xDir, p[0]), frame.yDir, p[1]);
    const circ = (c: P2, r: number) =>
      arena.own(new oc.gp_Circ(arena.own(new oc.gp_Ax2(this.pnt(arena, at(c)), this.dir(arena, frame.normal), this.dir(arena, frame.xDir))), r));
    const mw = arena.own(new oc.BRepBuilderAPI_MakeWire());
    for (const seg of loop) {
      let edge;
      if (seg.kind === 'line') {
        edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(this.pnt(arena, at(seg.a)), this.pnt(arena, at(seg.b)))).Edge());
      } else if (seg.kind === 'circle') {
        edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(circ(seg.c, seg.r))).Edge());
        if (hole) edge = arena.own(oc.TopoDS.Edge(arena.own(edge.Reversed())));
      } else if (seg.kind === 'ellipse') {
        let { rx, ry, angle } = seg;
        if (!(rx > 0 && ry > 0 && Number.isFinite(rx) && Number.isFinite(ry) && Number.isFinite(angle))) {
          throw new KernelError(t('kernel.wireNotClosed', { source: seg.source }));
        }
        if (rx < ry) {
          const tmp = rx;
          rx = ry;
          ry = tmp;
          angle += Math.PI / 2;
        }
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        const majorDirVec: Vec3 = [
          frame.xDir[0] * cos + frame.yDir[0] * sin,
          frame.xDir[1] * cos + frame.yDir[1] * sin,
          frame.xDir[2] * cos + frame.yDir[2] * sin,
        ];
        const ax2 = arena.own(new oc.gp_Ax2(this.pnt(arena, at(seg.c)), this.dir(arena, frame.normal), this.dir(arena, majorDirVec)));
        const elips = arena.own(new oc.gp_Elips(ax2, rx, ry));
        edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(elips)).Edge());
        if (hole) edge = arena.own(oc.TopoDS.Edge(arena.own(edge.Reversed())));
      } else if (seg.kind === 'spline') {
        const pts = seg.points;
        if (pts.length < 2) {
          throw new KernelError(t('kernel.wireNotClosed', { source: seg.source }));
        }
        for (let i = 0; i < pts.length - 1; i++) {
          const pA = pts[i]!;
          const pB = pts[i + 1]!;
          if (Math.hypot(pB[0] - pA[0], pB[1] - pA[1]) < 1e-6) {
            throw new KernelError(t('kernel.wireNotClosed', { source: seg.source }));
          }
        }
        if (seg.closed && pts.length >= 3) {
          const pFirst = pts[0]!;
          const pLast = pts[pts.length - 1]!;
          if (Math.hypot(pLast[0] - pFirst[0], pLast[1] - pFirst[1]) < 1e-6) {
            throw new KernelError(t('kernel.wireNotClosed', { source: seg.source }));
          }
        }
        if (seg.nurbs) {
          const n = seg.nurbs;
          const total = n.mults.reduce((a, b) => a + b, 0);
          const ok =
            !seg.closed && Number.isInteger(n.degree) && n.degree >= 1 && n.degree <= 25 && n.poles.length > n.degree && n.knots.length === n.mults.length && n.knots.length >= 2 &&
            total === n.poles.length + n.degree + 1 && n.mults[0] === n.degree + 1 && n.mults[n.mults.length - 1] === n.degree + 1 &&
            n.knots.every((k, i) => Number.isFinite(k) && (i === 0 || k > n.knots[i - 1]!)) && n.poles.flat().every(Number.isFinite) &&
            (!n.weights || (n.weights.length === n.poles.length && n.weights.every((w) => Number.isFinite(w) && w > 0)));
          if (!ok) throw new KernelError(t('kernel.wireNotClosed', { source: seg.source }));
          const poles = arena.own(new oc.NCollection_Array1_gp_Pnt(1, n.poles.length));
          n.poles.forEach((q, i) => poles.SetValue(i + 1, this.pnt(arena, at(q))));
          const knots = arena.own(new oc.NCollection_Array1_double(1, n.knots.length));
          const mults = arena.own(new oc.NCollection_Array1_int(1, n.mults.length));
          n.knots.forEach((k, i) => knots.SetValue(i + 1, k));
          n.mults.forEach((m, i) => mults.SetValue(i + 1, m));
          let curve: Geom_BSplineCurve;
          if (n.weights) {
            const weights = arena.own(new oc.NCollection_Array1_double(1, n.weights.length));
            n.weights.forEach((w, i) => weights.SetValue(i + 1, w));
            curve = arena.own(new oc.Geom_BSplineCurve(poles, weights, knots, mults, n.degree, false, true));
          } else curve = arena.own(new oc.Geom_BSplineCurve(poles, knots, mults, n.degree, false));
          edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(curve)).Edge());
        } else if (seg.bezierPoles) {
          const poles = seg.bezierPoles;
          if (seg.closed || poles.length < 2 || poles.length > 26 || !poles.flat().every(Number.isFinite)) throw new KernelError(t('gear.invalid'));
          const arr = arena.own(new oc.NCollection_Array1_gp_Pnt(1, poles.length));
          for (let i = 0; i < poles.length; i++) arr.SetValue(i + 1, this.pnt(arena, at(poles[i]!)));
          edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(arena.own(new oc.Geom_BezierCurve(arr)))).Edge());
        } else {
          if (!pts.flat().every(Number.isFinite) || (seg.closed && pts.length < 3)) throw new KernelError(t('kernel.wireNotClosed', { source: seg.source }));
          const curve = this.catmullRom(arena, pts, seg.closed, at);
          edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(curve)).Edge());
        }
        // a hole runs clockwise. The sketch hands its pieces over that way round already, points and poles with them; a whole curve given the other way is turned here
        // (turned whatever its way, a spline hole of a sketch was added, not cut: ADR 0315)
        if (hole && loop.length === 1 && pts.reduce((a, p, i) => { const q = pts[(i + 1) % pts.length]!; return a + p[0] * q[1] - q[0] * p[1]; }, 0) > 0) edge = arena.own(oc.TopoDS.Edge(arena.own(edge.Reversed())));
      } else {
        const [p, q] = seg.ccw ? [seg.from, seg.to] : [seg.to, seg.from];
        edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(circ(seg.c, seg.r), this.pnt(arena, at(p)), this.pnt(arena, at(q)))).Edge());
        if (!seg.ccw) edge = arena.own(oc.TopoDS.Edge(arena.own(edge.Reversed())));
      }
      mw.Add(edge);
      if (!mw.IsDone()) throw new KernelError(t('kernel.wireNotClosed', { source: seg.source }));
      sources.set(arena.own(mw.Edge()), seg.source);
    }
    return arena.own(mw.Wire());
  }

  /** Faces (a compound when several) bounded by the sketch regions; `sources` maps wire edges to sketch entities. */
  private profile(arena: Arena, frame: Frame, regions: Region[], sources: Map<TopoDS_Shape, string>): TopoDS_Shape {
    const oc = this.oc;
    const plane = arena.own(
      new oc.gp_Pln(arena.own(new oc.gp_Ax3(this.pnt(arena, frame.origin), this.dir(arena, frame.normal), this.dir(arena, frame.xDir)))),
    );
    const faces = regions.map((r) => {
      const mf = arena.own(new oc.BRepBuilderAPI_MakeFace(plane, this.wire(arena, frame, r.outer, false, sources), true));
      for (const h of r.holes) mf.Add(this.wire(arena, frame, h, true, sources));
      if (!mf.IsDone()) throw new KernelError(t('kernel.noFace'));
      return arena.own(mf.Face());
    });
    if (faces.length === 1) return faces[0]!;
    const compound = arena.own(new oc.TopoDS_Compound());
    const builder = arena.own(new oc.TopoDS_Builder());
    builder.MakeCompound(compound);
    for (const face of faces) builder.Add(compound, face);
    return compound;
  }

  /** Provenance of a sweep (prism or revolution): side faces from profile edges, caps from the first/last profile. */
  /**
   * `swept` is the sweep's own record of what a profile edge generated. It is needed for full
   * revolutions: there BRepPrimAPI_MakeRevol.Generated returns nothing for edges square to the axis,
   * although the planar faces they sweep are in the result, and those faces would lose their names.
   */
  private sweepOrigins(
    mk: { Generated(s: TopoDS_Shape): NCollection_List_TopoDS_Shape; FirstShape(): TopoDS_Shape; LastShape(): TopoDS_Shape },
    out: TopoDS_Shape,
    sources: Map<TopoDS_Shape, string>,
    arena: Arena,
    swept?: (edge: TopoDS_Shape) => TopoDS_Shape | null,
  ): FaceOrigin[][] {
    const oc = this.oc;
    const outFaces = ShapeIndex.of(oc, out, T.FACE, arena);
    try {
      const origins: FaceOrigin[][] = outFaces.keys.map(() => []);
      const same = (a: FaceOrigin, b: FaceOrigin) => JSON.stringify(a) === JSON.stringify(b);
      const mark = (shapes: TopoDS_Shape[], origin: FaceOrigin) => {
        for (const s of shapes) {
          const i = outFaces.indexOf(s);
          if (i >= 0 && !origins[i]!.some((o) => same(o, origin))) origins[i]!.push(origin);
          s.delete();
        }
      };
      for (const [edge, source] of sources) {
        const origin: FaceOrigin = { rel: 'generated', kind: 'profileEdge', source };
        mark(this.list(mk.Generated(edge)), origin);
        const s = swept?.(edge);
        if (s) mark([s], origin);
      }
      const caps = (shape: TopoDS_Shape, which: 'start' | 'end') => {
        const idx = ShapeIndex.of(oc, shape, T.FACE, arena);
        mark(idx.keys.splice(0), { rel: 'cap', which });
        shape.delete();
      };
      caps(mk.FirstShape(), 'start');
      caps(mk.LastShape(), 'end');
      return origins;
    } finally {
      outFaces.dispose();
    }
  }

  /**
   * One sweep of the profile (C4.1): the tool shape (the caller deletes it) and the origins of its faces. Side faces originate from profile
   * edges (tagged with their sketch entity), caps from start/end. With a draft the side faces lean, then with `until` the sweep, made long
   * enough to pass it, ends on the surface of a face of `until.target` (up to a face) or of the whole body `until.body`
   * (up to a body); what it gains from that surface is the end cap.
   */
  private sweep(frame: Frame, regions: Region[], spec: SweepSpec, arena: Arena): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    if (regions.length === 0) throw new KernelError(t('kernel.noExtrudeRegion'));
    const oc = this.oc;
    const f: Frame = { ...frame, origin: add(frame.origin, frame.normal, spec.offset ?? 0) };
    const sources = new Map<TopoDS_Shape, string>();
    const profile = this.profile(arena, f, regions, sources);
    const vec = arena.own(new oc.gp_Vec(spec.vector[0], spec.vector[1], spec.vector[2]));
    const mk = arena.own(new oc.BRepPrimAPI_MakePrism(profile, vec, false, true));
    // a draft that is no angle is refused, not read as none (NaN is falsy: it used to give a straight extrusion)
    if (spec.draft !== undefined && !(Number.isFinite(spec.draft) && Math.abs(spec.draft) < Math.PI / 2)) throw new KernelError(t('feature.draftInvalid'));
    let out = this.build(mk, t('feature.extrude'), arena);
    let origins = this.sweepOrigins(mk, out, sources, arena);
    if (spec.draft) {
      const sides = origins.flatMap((o, i) => (o.some((x) => x.rel === 'generated' && x.kind === 'profileEdge') ? [i] : []));
      // OCCT's DraftAngle leans planes and cylinders only (a spline's wall: "cannot draft face"); a profile with any other edge is drafted by its wires
      const drafted = this.sidesDraftable(out, sides, arena)
        ? this.draftFaces(out, origins, sides, spec.vector, { origin: f.origin, normal: f.normal }, spec.draft, arena)
        : this.draftWires(profile, sources, spec.vector, spec.draft, arena);
      out.delete();
      out = drafted.shape;
      origins = drafted.origins;
    }
    if (!spec.until) return { shape: out, origins };
    try {
      return 'body' in spec.until ? this.trimAtBody(out, origins, spec.until.body, spec.vector, arena) : this.trimAtFace(out, origins, spec.until, spec.vector, arena);
    } finally {
      out.delete();
    }
  }

  /** Extrudes sketch regions along `vector`, starting `offset` along the plane normal; `draft` leans the walls (radians, positive narrows along the sweep). */
  extrude(frame: Frame, regions: Region[], vector: Vec3, offset = 0, until?: Until, draft?: number): OpResult {
    const arena = new Arena();
    try {
      // passed on whenever given: a draft that is no number is refused by the sweep, not dropped here (0 is no draft)
      const r = this.sweep(frame, regions, { vector, offset, ...(until ? { until } : {}), ...(draft !== undefined ? { draft } : {}) }, arena);
      return { shape: this.put(r.shape), faceOrigins: r.origins };
    } finally {
      arena.dispose();
    }
  }

  /**
   * Two sweeps from the same profile, one each way (direction 2, C4.1): fused into one body, the plane they share gone, coplanar walls merged
   * (and so named by the profile edge both came from).
   */
  extrudeBoth(frame: Frame, regions: Region[], first: SweepSpec, second: SweepSpec): OpResult {
    const oc = this.oc;
    const arena = new Arena();
    const a = this.sweep(frame, regions, first, arena);
    let b: { shape: TopoDS_Shape; origins: FaceOrigin[][] } | null = null;
    try {
      b = this.sweep(frame, regions, second, arena);
      const fa = ShapeIndex.of(oc, a.shape, T.FACE, arena);
      const fb = ShapeIndex.of(oc, b.shape, T.FACE, arena);
      try {
        const mk = this.boolOp('fuse', a.shape, b.shape, t('feature.extrude'), arena);
        const raw = mk.Shape();
        try {
          const sources = this.faceSources(mk, [...fa.keys, ...fb.keys], raw, arena);
          // the second direction's far cap is the start of the feature, as seen from the first
          const swap = (o: FaceOrigin): FaceOrigin => (o.rel === 'cap' ? { rel: 'cap', which: o.which === 'end' ? 'start' : 'end' } : o);
          const all = [...a.origins, ...b.origins.map((o) => o.map(swap))];
          const unified = this.unify(raw, sources.map((s) => s.flatMap((i) => all[i]!)), arena);
          return { shape: this.put(unified.shape), faceOrigins: unified.origins };
        } finally {
          raw.delete();
        }
      } finally {
        fa.dispose();
        fb.dispose();
      }
    } finally {
      a.shape.delete();
      b?.shape.delete();
      arena.dispose();
    }
  }

  /**
   * Leans faces of a shape (draft, C5.5): each of `faces` about its intersection with the neutral plane, pulled along `pull`; a positive angle
   * makes the shape narrower further along `pull`. A face that cannot lean is an error, never skipped. The result is the caller's.
   */
  private draftFaces(
    shape: TopoDS_Shape,
    origins: FaceOrigin[][],
    faces: number[],
    pull: Vec3,
    neutral: { origin: Vec3; normal: Vec3 },
    angle: number,
    arena: Arena,
  ): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    const oc = this.oc;
    const index = ShapeIndex.of(oc, shape, T.FACE, arena);
    try {
      const mk = arena.own(new oc.BRepOffsetAPI_DraftAngle(shape));
      const direction = this.dir(arena, pull);
      const plane = arena.own(new oc.gp_Pln(this.pnt(arena, neutral.origin), this.dir(arena, neutral.normal)));
      for (const i of faces) {
        const face = arena.own(oc.TopoDS.Face(index.keys[i]!));
        mk.Add(face, direction, angle, plane, true);
        if (!mk.AddDone()) throw new KernelError(t('feature.draftFailed', { index: i }));
      }
      const out = this.build(mk, t('feature.draft'), arena);
      if (!this.valid(out)) {
        out.delete();
        throw new KernelError(t('feature.draftInvalid'));
      }
      // a leaned face is a new face: ModifiedShape says which one it became
      const outFaces = ShapeIndex.of(oc, out, T.FACE, arena);
      try {
        const next: FaceOrigin[][] = outFaces.keys.map(() => []);
        index.keys.forEach((f, i) => {
          const m = mk.ModifiedShape(f);
          const j = Math.max(outFaces.indexOf(m), outFaces.indexOf(f));
          m.delete();
          if (j >= 0) next[j]!.push(...(origins[i] ?? []));
        });
        return { shape: out, origins: next };
      } finally {
        outFaces.dispose();
      }
    } finally {
      index.dispose();
    }
  }

  /** Whether every one of `faces` is a plane or a cylinder: what `BRepOffsetAPI_DraftAngle` leans. */
  private sidesDraftable(shape: TopoDS_Shape, faces: number[], arena: Arena): boolean {
    const oc = this.oc;
    const index = ShapeIndex.of(oc, shape, T.FACE, arena);
    try {
      return faces.every((i) => {
        const type = String(arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(index.keys[i]!)), true)).GetType());
        return type.endsWith('Plane') || type.endsWith('Cylinder');
      });
    } finally {
      index.dispose();
    }
  }

  /**
   * A drafted extrusion of a profile whose walls `DraftAngle` cannot lean (a spline's, an ellipse's), edge by edge (the user's rulings of 2026-11-13,
   * ADR 0251). Each profile edge's wall is made here on its own, extended past the edge's ends where it meets its neighbour at a corner (not at a
   * tangent join): a line's as an exact plane, an arc's (or circle's) as an exact cone, any other curve's as the ruled surface between the curve and
   * its offset `top` high (exact to about 1e-9 mm). OCCT's `BRepOffsetAPI_MakeDraft` is not used: drafting a whole wire it traps in
   * `BRepFill_TrimShellCorner::Perform` on about 5% of random spline outlines, and drafting single edges it trapped on some lines and splines too.
   * The walls and two planes, through the start and past the far end, are split into cells (`BOPAlgo_MakerVolume`); the cells whose start face lies
   * inside the profile are the body (fused when more than one). A positive `angle` narrows along `vector`. Volumes equal DraftAngle's to 1e-15 on
   * outlines it can do too (concave corners and holes included). Origins: a wall from its profile edge, the start face the start cap, the far face the
   * end cap. Where a wall leaning into its wire closes it before the far end (a hole, an arc shrinking to its apex, a curve bending tighter than it
   * moves), it is refused before anything is cut (AGENTS §2.2). The Boolean of B-spline walls would keep 4 MiB of heap per call; `emptyCells` drops them.
   */
  private draftWires(profile: TopoDS_Shape, sources: Map<TopoDS_Shape, string>, vector: Vec3, angle: number, arena: Arena): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    const oc = this.oc;
    const height = Math.hypot(...vector);
    if (!(height > 0) || !Number.isFinite(angle) || !(Math.abs(angle) < Math.PI / 2)) throw new KernelError(t('feature.draftInvalid'));
    const up: Vec3 = [vector[0] / height, vector[1] / height, vector[2] / height];
    const dir = this.dir(arena, up);
    const inset = height * Math.tan(Math.abs(angle));
    const sourceOf = (edge: TopoDS_Shape): string | undefined => {
      for (const [e, s] of sources) if (e.IsSame(edge)) return s;
      return undefined;
    };
    // indexes hold shapes the arena does not own: disposed at the end, after the last comparison against them
    const indexes: ShapeIndex[] = [];
    let cells: InstanceType<OC['BOPAlgo_MakerVolume']> | null = null;
    const indexOf = (shape: TopoDS_Shape, type: string) => {
      const i = ShapeIndex.of(oc, shape, type, arena);
      indexes.push(i);
      return i;
    };
    try {
      const regions = indexOf(profile, T.FACE);
      const box = arena.own(new oc.Bnd_Box());
      oc.BRepBndLib.Add(profile, box, false);
      const [lo, hi] = [this.xyz(arena.own(box.CornerMin())), this.xyz(arena.own(box.CornerMax()))];
      const size = Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
      // long enough for the sheets of two neighbouring edges to meet past a corner, short of crossing the whole profile
      const reach = Math.min(size, 4 * inset + 1);
      const base = this.xyz(arena.own(oc.BRep_Tool.Pnt(arena.own(oc.TopoDS.Vertex(arena.own(arena.own(new oc.TopExp_Explorer(profile, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)).Current()))))));
      const level = (p: Vec3) => dot3(sub3(p, base), up);
      // whether a point (put onto the profile's plane) lies inside the profile: in a region, not in a hole
      const inProfile = (p: Vec3): boolean => {
        const q = this.pnt(arena, sub3(p, scale3(up, level(p))));
        return regions.keys.some((key) => {
          const face = arena.own(oc.TopoDS.Face(key));
          const uv = oc.GeomLib_Tool.Parameters(arena.own(oc.BRep_Tool.Surface(face)), q, 1e-6);
          if (!uv.returnValue) return false;
          return String(arena.own(new oc.BRepClass_FaceClassifier(face, arena.own(new oc.gp_Pnt2d(uv.U, uv.V)), 1e-9)).State()).endsWith('_IN');
        });
      };
      const areaOf = (s: TopoDS_Shape) => {
        const p = arena.own(new oc.GProp_GProps());
        oc.BRepGProp.SurfaceProperties(s, p, false, false);
        return p.Mass();
      };
      const faceOf = (wire: TopoDS_Shape) => arena.own(arena.own(new oc.BRepBuilderAPI_MakeFace(arena.own(oc.TopoDS.Wire(wire)), true)).Face());
      // a wire whose walls lean into it must still enclose something at the far end: offset in its plane by the inset, the side that shrinks must
      // leave one closed wire with an area (where neither side can be told, it is let through: the result is checked after)
      const closes = (wire: TopoDS_Shape): boolean => {
        const face = faceOf(wire);
        const whole = areaOf(face);
        for (const sign of [-1, 1]) {
          const mk = arena.own(new oc.BRepOffsetAPI_MakeOffset(face, oc.GeomAbs_JoinType.GeomAbs_Intersection, false));
          try {
            mk.Perform(sign * inset);
          } catch (e) {
            rethrowTrap(e);
            continue;
          }
          if (!mk.IsDone()) continue;
          const wires = indexOf(arena.own(mk.Shape()), 'TopAbs_WIRE');
          if (wires.size === 0) return true;
          if (wires.size !== 1) continue;
          const a = areaOf(faceOf(wires.keys[0]!));
          if (a < whole - 1e-9 * whole) return !(a > 1e-9 * whole);
        }
        return false;
      };
      // how high the walls made here reach: a little past the far end, so the end plane cuts them (not further: a cone that narrows could reach
      // its apex)
      const top = height * 1.05 + 1e-3;
      const nudge = Math.max(1e-6, 1e-4 * size);
      /**
       * A line's wall, exactly: the plane through the line (from `a` to `b`, extended by `before` and `after`) along up − tan(α)·out, out the
       * side of the line away from the material (a positive α leans it toward the material). A quadrilateral reaching `top` high.
       */
      const planeWall = (a: { p: Vec3; t: Vec3 }, b: { p: Vec3; t: Vec3 }, before: number, after: number): TopoDS_Shape => {
        const left = cross3(up, a.t);
        const middle = scale3(add(a.p, b.p), 0.5);
        const out = inProfile(add(middle, left, nudge)) ? scale3(left, -1) : left;
        const rise = add(up, out, -Math.tan(angle));
        const [p, q] = [add(a.p, a.t, -before), add(b.p, b.t, after)];
        const poly = arena.own(new oc.BRepBuilderAPI_MakePolygon(this.pnt(arena, p), this.pnt(arena, q), this.pnt(arena, add(q, rise, top)), this.pnt(arena, add(p, rise, top)), true));
        return arena.own(arena.own(new oc.BRepBuilderAPI_MakeFace(arena.own(poly.Wire()), true)).Face());
      };
      /**
       * An arc's (or a whole circle's) wall, exactly: the cone about the circle's axis whose radius at the profile is the arc's and changes by
       * tan(α) per unit of height toward the material (smaller when the material is inside the circle), over the arc's angle extended by
       * `before` and `after` mm at its own first and last parameter. Refused when it would reach its apex below `top`: the arc closes.
       */
      const coneWall = (e: { ad: InstanceType<OC['BRepAdaptor_Curve']>; from: number; to: number; sign: number }, before: number, after: number, whole = false): TopoDS_Shape => {
        const circ = arena.own(e.ad.Circle());
        const c = this.xyz(arena.own(circ.Location()));
        const r = circ.Radius();
        const [u0, u1] = [e.ad.FirstParameter(), e.ad.LastParameter()];
        e.ad.D0(u0, P);
        const x = sub3([P.X(), P.Y(), P.Z()], c);
        const X: Vec3 = scale3(x, 1 / Math.hypot(...x));
        e.ad.D0((u0 + u1) / 2, P);
        const m = sub3([P.X(), P.Y(), P.Z()], c);
        const radial: Vec3 = scale3(m, 1 / Math.hypot(...m));
        const inside = inProfile(add([P.X(), P.Y(), P.Z()], radial, -nudge));
        const k = inside ? -Math.tan(angle) : Math.tan(angle);
        // a shrinking cone reaches its apex at r / |k|: at or below the far end the arc closes; just past it, the wall stops short of the apex
        const apex = k < 0 ? r / -k : Infinity;
        if (!(apex > height)) throw new KernelError(t('feature.draftCloses', { inset: inset.toFixed(3) }));
        const reachUp = Math.min(top, (height + apex) / 2);
        const ccw = dot3(this.xyz(arena.own(arena.own(circ.Axis()).Direction())), up) > 0;
        const span = u1 - u0;
        const room = (2 * Math.PI - span) / 2 - 1e-3;
        const [m0, m1] = [Math.min(before / r, room), Math.min(after / r, room)];
        const [lo, hi] = whole ? [0, 2 * Math.PI] : ccw ? [-m0, span + m1] : [-span - m1, m0];
        const semi = Math.atan(k);
        const cone = arena.own(new oc.gp_Cone(arena.own(new oc.gp_Ax3(this.pnt(arena, c), dir, this.dir(arena, X))), semi, r));
        return arena.own(arena.own(new oc.BRepBuilderAPI_MakeFace(cone, lo, hi, 0, reachUp / Math.cos(semi))).Face());
      };
      /**
       * Any other curve's wall: the ruled surface (GeomFill) between the curve and, `top` high, the same curve offset in its plane by
       * top·tan(α) toward the material (`Geom_OffsetCurve`, the same parameter as the curve, approximated to 1e-9 mm), so each ruling joins a point
       * of the curve to the point straight above it moved square to the curve: the draft itself. The curve is first carried on past its ends along
       * its tangents where they are corners. Not OCCT's MakeDraft: it traps on some single edges (measured: lines and splines of fuzz parts).
       * Refused where the curve bends toward its move tighter than the move at the far end (the draft closes it there), or the offset cannot be
       * made as one smooth curve.
       */
      const curveWall = (e: { edge: TopoDS_Shape; ad: InstanceType<OC['BRepAdaptor_Curve']>; from: number; to: number; sign: number }, before: number, after: number): TopoDS_Shape => {
        const [u0, u1] = [e.ad.FirstParameter(), e.ad.LastParameter()];
        const raw = oc.BRep_Tool.Curve(arena.own(oc.TopoDS.Edge(e.edge)), 0, 0) as unknown as { returnValue?: unknown };
        const curve = arena.own((raw?.returnValue ?? raw) as never);
        const own = arena.own(oc.GeomConvert.CurveToBSplineCurve(arena.own(new oc.Geom_TrimmedCurve(curve, u0, u1, true, true))));
        // the material's side, seen along the curve's own direction (the wire may run it the other way)
        e.ad.D1((u0 + u1) / 2, P, V);
        const along: Vec3 = scale3([V.X(), V.Y(), V.Z()], 1 / V.Magnitude());
        const left = cross3(up, along);
        const materialLeft = inProfile(add([P.X(), P.Y(), P.Z()], left, nudge));
        // per unit of height the curve moves tan(α) toward the material (a negative α: away from it), to its left when this is positive
        const lean = Math.tan(angle) * (materialLeft ? 1 : -1);
        // a curve moved toward the side it bends to, by more than its radius of curvature there, ties into a loop: at the height where the move
        // reaches the tightest such radius the draft closes the outline (measured: the six fuzz parts refused as invalid all bend tighter than the
        // inset, 0.49 to 1.74 mm against 1.55 to 3.0). At or below the far end it is refused; just past it, the wall stops short of it.
        const D2 = arena.own(new oc.gp_Vec());
        let tightest = Infinity;
        for (let i = 0; i <= 400; i++) {
          e.ad.D2(u0 + ((u1 - u0) * i) / 400, P, V, D2);
          const speed = V.Magnitude();
          const turn = dot3(cross3([V.X(), V.Y(), V.Z()], [D2.X(), D2.Y(), D2.Z()]), up) / speed ** 3;
          if (turn * lean > 0) tightest = Math.min(tightest, 1 / Math.abs(turn));
        }
        const loop = tightest / Math.abs(lean);
        if (!(loop > height)) throw new KernelError(t('feature.draftCloses', { inset: inset.toFixed(3) }));
        const reachUp = Math.min(top, (height + loop) / 2);
        const toward = reachUp * lean;
        // carried on past its ends along its tangents, joined into one B-spline made C1 at the joins (WithRatio): a straight extension does not bend,
        // so moving it never ties it (the curve's own end polynomials, carried on, can bend tight: measured, one fuzz part refused for it)
        const line = (p: Vec3, q: Vec3) => {
          const l = arena.own(arena.own(new oc.GC_MakeLine(this.pnt(arena, p), this.pnt(arena, q))).Value());
          return arena.own(oc.GeomConvert.CurveToBSplineCurve(arena.own(new oc.Geom_TrimmedCurve(l, 0, Math.hypot(...sub3(q, p)), true, true))));
        };
        const ends = (u: number) => {
          e.ad.D1(u, P, V);
          return { p: [P.X(), P.Y(), P.Z()] as Vec3, t: scale3([V.X(), V.Y(), V.Z()], 1 / V.Magnitude()) };
        };
        const [c0, c1] = [ends(u0), ends(u1)];
        const joined = arena.own(new oc.GeomConvert_CompCurveToBSplineCurve(own, oc.Convert_ParameterisationType.Convert_TgtThetaOver2));
        if ((before > 0 && !joined.Add(line(add(c0.p, c0.t, -before), c0.p), 1e-7, false, true, 0)) || (after > 0 && !joined.Add(line(c1.p, add(c1.p, c1.t, after)), 1e-7, true, true, 0))) {
          throw new KernelError(t('kernel.opFailed', { label: t('feature.draft') }));
        }
        const longer = before > 0 || after > 0 ? arena.own(joined.BSplineCurve()) : own;
        // Geom_OffsetCurve moves a curve by d along (curve′ × up) = −left. The C0 check is off: a spline read back exactly from a drafted wall (ADR 0255)
        // carries knots of full multiplicity where it is smooth, which the check refuses; a real kink makes the approximation below miss its bound
        const offset = arena.own(new oc.Geom_OffsetCurve(longer, -toward, dir, true));
        offset.Translate(arena.own(new oc.gp_Vec(up[0] * reachUp, up[1] * reachUp, up[2] * reachUp)));
        let far: Geom_BSplineCurve;
        try {
          // C1, degree at most 5, to 1e-8, taken when within 1e-7 (ADR 0255). Asked for 1e-9 at degree 14, as ADR 0251 had it, the approximation chased the
          // curvature jump where the profile curve turns into its extension at a corner and crowded ~20 knots there, halving down to 0 (multiplicity 13
          // each): OCCT's fillet along the wall's foot then built on 17 of 39 random parts, and no stretch of a section across that join could be
          // approximated again; this way, 37 of 39, the wall within ~1e-8 of the exact draft, its corners where they were (within 1e-9). The knots it does
          // not need are left in: taking them out moves its parameter, which skews the rulings, and put the corners 1e-5 off.
          // Failing that, degree 14 to 1e-9 taken when within 1e-6 (a curve whose curvature jumps at its knots stops near 1.1e-7), and then C0 to 1e-7
          let ap = arena.own(new oc.GeomConvert_ApproxCurve(offset, 1e-8, oc.GeomAbs_Shape.GeomAbs_C1, 200, 5));
          if (!ap.IsDone() || !(ap.MaxError() <= 1e-7)) ap = arena.own(new oc.GeomConvert_ApproxCurve(offset, 1e-9, oc.GeomAbs_Shape.GeomAbs_C1, 200, 14));
          if (!ap.IsDone() || !(ap.MaxError() <= 1e-6)) {
            // to 1e-8 in up to 400 segments: asked for 1e-9 in 200 it chased a curvature jump and came out ~0.06 off (measured on three rebuilt bosses)
            ap = arena.own(new oc.GeomConvert_ApproxCurve(offset, 1e-8, oc.GeomAbs_Shape.GeomAbs_C0, 400, 14));
            if (!ap.IsDone() || !(ap.MaxError() <= 1e-7)) throw new KernelError(t('feature.draftCloses', { inset: inset.toFixed(3) }));
          }
          far = arena.own(ap.Curve());
        } catch (err) {
          rethrowTrap(err);
          if (err instanceof KernelError) throw err;
          throw new KernelError(t('feature.draftCloses', { inset: inset.toFixed(3) }));
        }
        const surface = arena.own(oc.GeomFill.Surface(longer, far));
        return arena.own(arena.own(new oc.BRepBuilderAPI_MakeFace(surface, 1e-7)).Face());
      };
      const mv = (cells = arena.own(new oc.BOPAlgo_MakerVolume()));
      const origin = new Map<TopoDS_Shape, FaceOrigin>();
      const tag = (sheet: TopoDS_Shape, o: FaceOrigin | null) => {
        if (o) for (const f of indexOf(sheet, T.FACE).keys) origin.set(f, o);
        mv.AddArgument(sheet);
      };
      const P = arena.own(new oc.gp_Pnt());
      const V = arena.own(new oc.gp_Vec());
      for (const key of regions.keys) {
        const face = arena.own(oc.TopoDS.Face(key));
        for (const wx = arena.own(new oc.TopExp_Explorer(face, oc.TopAbs_ShapeEnum.TopAbs_WIRE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); wx.More(); wx.Next()) {
          const wire = arena.own(oc.TopoDS.Wire(arena.own(wx.Current())));
          type Edge = { edge: TopoDS_Shape; ad: InstanceType<OC['BRepAdaptor_Curve']>; from: number; to: number; sign: number };
          const edges: Edge[] = [];
          for (const ex = arena.own(new oc.BRepTools_WireExplorer(wire, face)); ex.More(); ex.Next()) {
            const edge = arena.own(ex.Current());
            const ad = arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(edge))));
            const reversed = edge.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
            edges.push({ edge, ad, from: reversed ? ad.LastParameter() : ad.FirstParameter(), to: reversed ? ad.FirstParameter() : ad.LastParameter(), sign: reversed ? -1 : 1 });
          }
          // walls leaning into this wire: the outline of a narrowing draft, a hole of a widening one
          const outer = wire.IsSame(arena.own(oc.BRepTools.OuterWire(face)));
          if (outer === angle > 0 && closes(wire)) throw new KernelError(t('feature.draftCloses', { inset: inset.toFixed(3) }));
          const at = (e: Edge, u: number): { p: Vec3; t: Vec3 } => {
            e.ad.D1(u, P, V);
            const l = V.Magnitude();
            return { p: [P.X(), P.Y(), P.Z()], t: [(e.sign * V.X()) / l, (e.sign * V.Y()) / l, (e.sign * V.Z()) / l] };
          };
          if (edges.length === 1) {
            // one closed edge (a circle, a closed spline): no corner at all; a circle's wall is the whole cone, another curve's drafted as it is
            const e = edges[0]!;
            const s = sourceOf(e.edge);
            const o: FaceOrigin | null = s !== undefined ? { rel: 'generated', kind: 'profileEdge', source: s } : null;
            tag(String(e.ad.GetType()).endsWith('Circle') ? coneWall(e, 0, 0, true) : curveWall(e, 0, 0), o);
            continue;
          }
          // where two edges meet tangent (a round run into a line) there is no corner: neither is extended there, their walls meet along a ruling
          // (extended past a tangent join, the two sheets lie almost on each other and are cut into slivers)
          const corner = (e: Edge, f: Edge) => {
            const [p, q] = [at(e, e.to).t, at(f, f.from).t];
            return 1 - dot3(p, q) > 1e-10;
          };
          edges.forEach((e, i) => {
            const [prev, next] = [edges[(i + edges.length - 1) % edges.length]!, edges[(i + 1) % edges.length]!];
            // how far to extend at the wire's start and end of this edge, and at the curve's own first and last parameter
            const [atFrom, atTo] = [corner(prev, e) ? reach : 0, corner(e, next) ? reach : 0];
            const [first, last] = e.sign > 0 ? [atFrom, atTo] : [atTo, atFrom];
            const [a, b] = [at(e, e.from), at(e, e.to)];
            const type = String(e.ad.GetType());
            const s = sourceOf(e.edge);
            const o: FaceOrigin | null = s !== undefined ? { rel: 'generated', kind: 'profileEdge', source: s } : null;
            if (type.endsWith('Line')) {
              // a line's wall is a plane, made here exactly (MakeDraft traps on some single lines: measured, both ways, on the vertical sides of two
              // fuzz parts): the line, extended, swept along up − tan(α)·(the side away from the material)
              tag(planeWall(a, b, atFrom, atTo), o);
            } else if (type.endsWith('Circle')) {
              tag(coneWall(e, first, last), o);
            } else {
              tag(curveWall(e, first, last), o);
            }
          });
        }
      }
      // the start plane and the end plane, wide enough for every sheet
      const pad = size + reach + inset + 10;
      const across = this.dir(arena, Math.abs(up[2]) < 0.9 ? cross3(up, [0, 0, 1]) : cross3(up, [1, 0, 0]));
      const planeAt = (p: Vec3) => {
        const pln = arena.own(new oc.gp_Pln(arena.own(new oc.gp_Ax3(this.pnt(arena, p), dir, across))));
        return arena.own(arena.own(new oc.BRepBuilderAPI_MakeFace(pln, -pad, pad, -pad, pad)).Face());
      };
      const centre: Vec3 = [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
      const startPlane = planeAt(sub3(centre, scale3(up, level(centre))));
      tag(startPlane, { rel: 'cap', which: 'start' });
      tag(planeAt(add(sub3(centre, scale3(up, level(centre))), up, height)), { rel: 'cap', which: 'end' });
      mv.SetIntersect(true);
      mv.Perform(arena.own(new oc.Message_ProgressRange()));
      if (mv.HasErrors()) throw new KernelError(t('kernel.opFailed', { label: t('feature.draft') }));
      const cellsShape = arena.own(mv.Shape());
      // what each input face became: the face of a cell is one of them
      const images: { face: TopoDS_Shape; origin: FaceOrigin }[] = [];
      for (const [f, o] of origin) {
        const modified = this.list(mv.Modified(f));
        for (const m of modified.length ? modified : [f]) images.push({ face: arena.own(m), origin: o });
      }
      const originOf = (f: TopoDS_Shape) => images.find((x) => x.face.IsSame(f))?.origin ?? null;
      // the cells of the body: those with a start face inside the profile
      const keep: TopoDS_Shape[] = [];
      for (const cell of indexOf(cellsShape, 'TopAbs_SOLID').keys) {
        const inside = indexOf(cell, T.FACE).keys.some((f) => {
          const o = originOf(f);
          if (o?.rel !== 'cap' || o.which !== 'start') return false;
          // a point inside this piece of the start plane
          const face = arena.own(oc.TopoDS.Face(f));
          const ad = arena.own(new oc.BRepAdaptor_Surface(face, true));
          const [u0, u1, v0, v1] = [ad.FirstUParameter(), ad.LastUParameter(), ad.FirstVParameter(), ad.LastVParameter()];
          for (let i = 0; i < 9; i++) {
            for (let j = 0; j < 9; j++) {
              const [u, v] = [u0 + ((u1 - u0) * (i + 0.5)) / 9, v0 + ((v1 - v0) * (j + 0.5)) / 9];
              if (!String(arena.own(new oc.BRepClass_FaceClassifier(face, arena.own(new oc.gp_Pnt2d(u, v)), 1e-9)).State()).endsWith('_IN')) continue;
              ad.D0(u, v, P);
              return inProfile([P.X(), P.Y(), P.Z()]);
            }
          }
          return false;
        });
        if (inside) keep.push(cell);
      }
      if (keep.length === 0) throw new KernelError(t('feature.draftInvalid'));
      let body: { shape: TopoDS_Shape; origins: FaceOrigin[][] } = { shape: keep[0]!, origins: indexOf(keep[0]!, T.FACE).keys.map((f) => [originOf(f)].flatMap((o) => (o ? [o] : []))) };
      for (const cell of keep.slice(1)) {
        const inputs = [...indexOf(body.shape, T.FACE).keys, ...indexOf(cell, T.FACE).keys];
        const all = [...body.origins, ...indexOf(cell, T.FACE).keys.map((f) => [originOf(f)].flatMap((o) => (o ? [o] : [])))];
        const mk = this.boolOp('fuse', body.shape, cell, t('feature.draft'), arena);
        const fused = arena.own(mk.Shape());
        const from = this.faceSources(mk, inputs, fused, arena);
        body = this.unify(fused, from.map((list) => list.flatMap((i) => all[i] ?? [])), arena);
        arena.own(body.shape);
      }
      if (!this.valid(body.shape)) throw new KernelError(t('feature.draftInvalid'));
      const props = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.VolumeProperties(body.shape, props, false, false, false);
      if (!(props.Mass() > 0)) throw new KernelError(t('feature.draftInvalid'));
      // the caller deletes what it is given: a handle of its own, which neither the arena nor an index owns
      return { shape: body.shape.Oriented(body.shape.Orientation()), origins: body.origins };
    } finally {
      for (const i of indexes) i.dispose();
      if (cells) this.emptyCells(cells, arena);
    }
  }

  /**
   * Lets go of the intersections a `BOPAlgo_MakerVolume` keeps, 4 MiB for each drafted spline outline: its `Clear` leaves them, and performing again, on nothing, drops them
   * (ADR 1008 §19). What was taken from it before stays.
   */
  private emptyCells(cells: InstanceType<OC['BOPAlgo_MakerVolume']>, arena: Arena): void {
    try {
      cells.Clear();
      cells.Perform(arena.own(new this.oc.Message_ProgressRange()));
    } catch (e) {
      rethrowTrap(e);
      // only the heap is at stake: the body, or the reason there is none, is what the caller gets
    }
  }

  /** Cuts a sweep off at the (unbounded) surface of a target face; faces it gains from that surface are the end cap. */
  private trimAtFace(tool: TopoDS_Shape, origins: FaceOrigin[][], until: { target: ShapeId; face: number }, vector: Vec3, arena: Arena): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    const oc = this.oc;
    const targetFaces = ShapeIndex.of(oc, this.get(until.target), T.FACE, arena);
    try {
      const key = targetFaces.keys[until.face];
      if (!key) throw new KernelError(t('edit.faceOutOfRange', { index: until.face }));
      const face = arena.own(oc.TopoDS.Face(key));
      const props = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.SurfaceProperties(face, props, false, false);
      const center = this.xyz(arena.own(props.CentreOfMass()));
      const len = Math.hypot(...vector) || 1;
      // A point just beyond the face along the extrusion: the half-space on that side is removed.
      const beyond = add(center, vector, Math.max(1e-3, 1e-5 * len) / len);
      // Bounded by the face's whole underlying surface (a plane is unbounded), not by the face itself:
      // a half-space made from the finite face would only trim profiles lying right under it.
      const surface = arena.own(oc.BRep_Tool.Surface(face));
      const unbounded = arena.own(arena.own(new oc.BRepBuilderAPI_MakeFace(surface, 1e-7)).Face());
      const halfSpace = arena.own(arena.own(new oc.BRepPrimAPI_MakeHalfSpace(unbounded, this.pnt(arena, beyond))).Solid());
      const toolFaces = ShapeIndex.of(oc, tool, T.FACE, arena);
      const cutterFaces = ShapeIndex.of(oc, halfSpace, T.FACE, arena);
      try {
        const cut = this.boolOp('cut', tool, halfSpace, t('feature.upToFace'), arena);
        const out = cut.Shape();
        const n = toolFaces.size;
        const sources = this.faceSources(cut, [...toolFaces.keys, ...cutterFaces.keys], out, arena);
        if (!sources.some((s) => s.some((i) => i >= n))) {
          out.delete();
          throw new KernelError(t('kernel.extrudeNotReached'));
        }
        const trimmed = sources.map((s) => s.flatMap((i): FaceOrigin[] => (i < n ? origins[i]! : [{ rel: 'cap', which: 'end' }])));
        return { shape: out, origins: trimmed };
      } finally {
        toolFaces.dispose();
        cutterFaces.dispose();
      }
    } finally {
      targetFaces.dispose();
    }
  }

  /**
   * Cuts a sweep off at the surface of a whole body (up to a body): the sweep minus the body, and of what is left the piece the sketch is on.
   * What it gains from the body's surface is the end cap.
   */
  private trimAtBody(tool: TopoDS_Shape, origins: FaceOrigin[][], body: ShapeId, vector: Vec3, arena: Arena): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    const oc = this.oc;
    const target = this.get(body);
    const toolFaces = ShapeIndex.of(oc, tool, T.FACE, arena);
    const bodyFaces = ShapeIndex.of(oc, target, T.FACE, arena);
    try {
      const cut = this.boolOp('cut', tool, target, t('feature.upToBody'), arena);
      const raw = cut.Shape();
      const n = toolFaces.size;
      const sources = this.faceSources(cut, [...toolFaces.keys, ...bodyFaces.keys], raw, arena);
      if (!sources.some((s) => s.some((i) => i >= n))) {
        raw.delete();
        throw new KernelError(t('feature.bodyNotReached'));
      }
      const all = sources.map((s) => s.flatMap((i): FaceOrigin[] => (i < n ? origins[i]! : [{ rel: 'cap', which: 'end' }])));
      // beyond the body the cut may leave more pieces: the one nearest the start of the sweep is the feature
      const whole = this.put(raw);
      const pieces = this.splitSolids({ shape: whole, faceOrigins: all });
      this.release(whole);
      const len = Math.hypot(...vector) || 1;
      const along = (id: ShapeId) => {
        const { min, max } = this.bounds(id);
        let near = Infinity;
        for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) near = Math.min(near, (x * vector[0] + y * vector[1] + z * vector[2]) / len);
        return near;
      };
      const chosen = pieces.reduce((best, p) => (along(p.shape) < along(best.shape) - 1e-9 ? p : best));
      for (const p of pieces) if (p !== chosen) this.release(p.shape);
      const piece = this.get(chosen.shape);
      this.shapes.delete(chosen.shape); // the shape is the caller's now
      return { shape: piece, origins: chosen.faceOrigins };
    } finally {
      toolFaces.dispose();
      bodyFaces.dispose();
    }
  }

  /**
   * The face of `target` a sweep meets first (up to the next face, ADR 0017 section 5): the sweep is intersected with the body, and of the faces the
   * intersection takes from the body's, the nearest one beyond the start. Null when there is none in the way.
   */
  nextFace(target: ShapeId, frame: Frame, regions: Region[], vector: Vec3): number | null {
    const oc = this.oc;
    const arena = new Arena();
    const swept = this.sweep(frame, regions, { vector }, arena);
    const body = this.get(target);
    const toolFaces = ShapeIndex.of(oc, swept.shape, T.FACE, arena);
    const bodyFaces = ShapeIndex.of(oc, body, T.FACE, arena);
    try {
      let raw: TopoDS_Shape;
      let sources: number[][];
      try {
        const common = this.boolOp('common', swept.shape, body, t('feature.upToNext'), arena);
        raw = common.Shape();
        sources = this.faceSources(common, [...toolFaces.keys, ...bodyFaces.keys], raw, arena);
      } catch (e) {
        if (e instanceof KernelError) return null; // nothing in common: nothing in the way
        throw e;
      }
      const outFaces = ShapeIndex.of(oc, raw, T.FACE, arena);
      try {
        const len = Math.hypot(...vector) || 1;
        const start = (frame.origin[0] * vector[0] + frame.origin[1] * vector[1] + frame.origin[2] * vector[2]) / len;
        let best: { face: number; at: number } | null = null;
        outFaces.keys.forEach((f, k) => {
          const fromBody = sources[k]!.filter((i) => i >= toolFaces.size).map((i) => i - toolFaces.size);
          if (fromBody.length === 0) return;
          const props = arena.own(new oc.GProp_GProps());
          oc.BRepGProp.SurfaceProperties(f, props, false, false);
          const c = this.xyz(arena.own(props.CentreOfMass()));
          const at = (c[0] * vector[0] + c[1] * vector[1] + c[2] * vector[2]) / len - start;
          if (at > 1e-6 && (!best || at < best.at)) best = { face: fromBody[0]!, at };
        });
        return (best as { face: number } | null)?.face ?? null;
      } finally {
        outFaces.dispose();
        raw.delete();
      }
    } finally {
      swept.shape.delete();
      toolFaces.dispose();
      bodyFaces.dispose();
      arena.dispose();
    }
  }

  /**
   * Revolves sketch regions about an axis by `angle` radians, counter-clockwise about `axis.dir` (C4.3).
   * Naming like an extrusion: side faces from profile edges, caps where the revolution starts and ends.
   */
  revolve(frame: Frame, regions: Region[], axis: { origin: Vec3; dir: Vec3 }, angle: number): OpResult {
    if (regions.length === 0) throw new KernelError(t('kernel.noRevolveRegion'));
    const oc = this.oc;
    const arena = new Arena();
    try {
      const sources = new Map<TopoDS_Shape, string>();
      const profile = this.profile(arena, frame, regions, sources);
      const ax = arena.own(new oc.gp_Ax1(this.pnt(arena, axis.origin), this.dir(arena, axis.dir)));
      // Four arguments on purpose: with three, arity dispatch cannot tell (angle) from (copy).
      const mk = arena.own(new oc.BRepPrimAPI_MakeRevol(profile, ax, angle, false));
      const out = this.build(mk, t('feature.revolve'), arena);
      const sweep = arena.own(mk.Revol());
      const swept = (edge: TopoDS_Shape) => {
        const s = sweep.Shape(edge);
        if (!s.IsNull()) return s;
        s.delete();
        return null; // an edge on the axis sweeps nothing
      };
      return { shape: this.put(out), faceOrigins: this.sweepOrigins(mk, out, sources, arena, swept) };
    } finally {
      arena.dispose();
    }
  }

  /**
   * Sweeps sketch regions along a path of lines and arcs (C4.4, 掃出). `path` is in the plane of `pathFrame`, in the order it is walked; the
   * profile is where it is, on the plane of `frame` at the start of the path, and keeps its angle to the path ("follow path", a corrected Frenet
   * trihedron, which has no twist where the path turns the other way or runs straight). A side face is named for the profile edge and the path
   * edge that made it, `<profile source>@<path source>`; the ends are caps. A region with holes is its outer outline swept, less each hole swept.
   */
  sweepAlongPath(frame: Frame, regions: Region[], pathFrame: Frame, path: Segment[]): OpResult {
    if (regions.length === 0) throw new KernelError(t('feature.sweepNoProfile'));
    if (path.length === 0) throw new KernelError(t('feature.sweepNoPath'));
    const arena = new Arena();
    try {
      const pathSources = new Map<TopoDS_Shape, string>();
      const spine = this.wire(arena, pathFrame, path, false, pathSources);
      const parts = regions.map((region) => this.sweepRegion(frame, region, spine, pathSources, arena));
      // separate regions are separate solids of one compound
      const whole = this.sweptCompound(parts, arena);
      if (!this.valid(whole.shape)) throw new KernelError(t('feature.sweepInvalid'));
      const id = this.put(whole.shape.Oriented(whole.shape.Orientation()));
      if (!(this.massProps(id).volume > 1e-9)) {
        this.release(id);
        throw new KernelError(t('feature.sweepInvalid'));
      }
      // a solid that is "valid" and yet folded over itself holds far less than the profile times the path
      const { floor } = sweepVolumeFloor(frame, regions, pathFrame, path);
      const volume = this.massProps(id).volume;
      if (volume < floor) {
        this.release(id);
        throw new KernelError(t('feature.sweepOverlap', { volume: volume.toFixed(1), floor: floor.toFixed(1) }));
      }
      return { shape: id, faceOrigins: whole.origins };
    } finally {
      arena.dispose();
    }
  }

  /**
   * The profile swept along a helix curve (ADR 0169): a screw motion about the helix's axis, as a thread is made (the binormal held on the axis), so a
   * spring does not twist. One end of the helix must be on the profile's plane and the helix must cross that plane there. Neighbouring turns must not
   * meet and the profile must stay off the axis: both are refused here, from the profile's extent, before OCCT is asked (AGENTS.md §2.1-2) — overlapping
   * helical solids cost hundreds of MB of WASM heap each (see `threadProfileTooWide`). `edgeNames` name the helix's edges in the order of its topology.
   */
  sweepAlongHelix(frame: Frame, regions: Region[], helix: { shape: ShapeId; edgeNames: string[]; path: HelixAxisPath }): OpResult {
    if (regions.length === 0) throw new KernelError(t('feature.sweepNoProfile'));
    const h = helix.path;
    const Z = h.axis;
    const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
    const r0 = len(sub(h.start, h.origin));
    const X0: Vec3 = [(h.start[0] - h.origin[0]) / r0, (h.start[1] - h.origin[1]) / r0, (h.start[2] - h.origin[2]) / r0];
    const Y0 = cross(Z, X0);
    const turn = 2 * Math.PI * h.revolutions;
    const rise = h.spiral ? 0 : h.pitch * h.revolutions;
    // how fast the radius and the height change per radian of turn
    const dr = h.spiral ? h.pitch / (2 * Math.PI) : (h.pitch / (2 * Math.PI)) * Math.tan(h.taper);
    const dz = h.spiral ? 0 : h.pitch / (2 * Math.PI);
    const r1 = r0 + dr * turn;
    const phi = h.hand * turn;
    const X1 = add(add([0, 0, 0], X0, Math.cos(phi)), Y0, Math.sin(phi));
    const Y1 = cross(Z, X1);
    const tangentAt = (r: number, X: Vec3, Y: Vec3): Vec3 => add(add(add([0, 0, 0], Y, r * h.hand), X, dr), Z, dz);

    // which end is on the profile's plane: the sweep starts there
    const scale = Math.max(1, r0, r1, rise);
    const tol = 1e-6 * scale;
    const away = (p: Vec3) => Math.abs(dot(sub(p, frame.origin), frame.normal));
    let reversed = false;
    if (away(h.start) > tol) {
      if (away(h.end) > tol) throw new KernelError(t('feature.sweepPathOffPlane', { a: away(h.start).toFixed(3), b: away(h.end).toFixed(3) }));
      reversed = true;
    }
    const tangent = reversed ? tangentAt(r1, X1, Y1) : tangentAt(r0, X0, Y0);
    if (Math.abs(dot(tangent, frame.normal)) < 1e-3 * len(tangent)) throw new KernelError(t('feature.sweepPathAlongPlane'));

    // the profile in the helix's frame at the end it starts from: along the axis, and out from it (the radial line through that end)
    const O = reversed ? add(h.origin, Z, rise) : h.origin;
    const X = reversed ? X1 : X0;
    const pts: Vec3[] = regions.flatMap((r) => [r.outer, ...r.holes]).flatMap((loop) => loopPoints(loop).map((q) => add(add(frame.origin, frame.xDir, q[0]), frame.yDir, q[1])));
    const along = pts.map((p) => dot(sub(p, O), Z));
    const out = pts.map((p) => dot(sub(p, O), X));
    const width = Math.max(...along) - Math.min(...along);
    const radial = Math.max(...out) - Math.min(...out);
    if (h.spiral && radial >= h.pitch - tol) throw new KernelError(t('feature.sweepSpiralTooWide', { width: radial.toFixed(3), pitch: h.pitch.toFixed(3) }));
    if (!h.spiral && width >= h.pitch - tol) throw new KernelError(t('feature.sweepHelixTooWide', { width: width.toFixed(3), pitch: h.pitch.toFixed(3) }));
    // the radius changes by this much over the run: the profile must stay off the axis at both ends
    const grows = (reversed ? -1 : 1) * (r1 - r0);
    const inner = Math.min(...out);
    if (!(inner > tol && inner + grows > tol)) throw new KernelError(t('feature.sweepHelixCrossesAxis', { inner: Math.min(inner, inner + grows).toFixed(3) }));

    const oc = this.oc;
    const arena = new Arena();
    try {
      const wire = arena.own(oc.TopoDS.Wire(this.get(helix.shape)));
      const pathSources = new Map<TopoDS_Shape, string>();
      const edges = ShapeIndex.of(oc, wire, T.EDGE, arena);
      edges.keys.forEach((edge, i) => pathSources.set(edge, helix.edgeNames[i] ?? `helix:${i}`));
      const spine = reversed ? arena.own(oc.TopoDS.Wire(arena.own(wire.Reversed()))) : wire;
      const parts = regions.map((region) => this.sweepRegion(frame, region, spine, pathSources, arena, Z));
      edges.dispose();
      const whole = this.sweptCompound(parts, arena);
      if (!this.valid(whole.shape)) throw new KernelError(t('feature.sweepInvalid'));
      const id = this.put(whole.shape.Oriented(whole.shape.Orientation()));
      const volume = this.massProps(id).volume;
      // what the motion sweeps: the flux of the profile through it. In the frame that turns with the profile (X out from the axis, Y = Z×X) the profile's
      // area A, normal n and centroid c = O + rc·X + t·Y stay put, but rc changes by ±dr per radian. Per radian the rotation carries h·A·(n·Y·rc − n·X·t),
      // the rise A·dz·(n·Z) and the change of radius A·dr·(n·X); a run from the far end turns, rises and grows the other way (s = −1)
      const props = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.SurfaceProperties(this.profile(arena, frame, regions, new Map()), props, false, false);
      const area = props.Mass();
      const c = this.xyz(arena.own(props.CentreOfMass()));
      const n = frame.normal;
      const Y = cross(Z, X);
      const rc = dot(sub(c, O), X);
      const tc = dot(sub(c, O), Y);
      const sgn = reversed ? -1 : 1;
      const expected = Math.abs(area * (h.hand * (dot(n, Y) * (rc * turn + (sgn * dr * turn * turn) / 2) - dot(n, X) * tc * turn) + dz * turn * dot(n, Z) + dr * turn * dot(n, X)));
      // a cylinder is an exact screw motion; a cone or a spiral turns the profile a little as the radius changes, so it is held to the floor of a sketch path
      const exact = !h.spiral && h.taper === 0;
      if (exact ? Math.abs(volume - expected) > 1e-3 * expected : volume < 0.7 * expected) {
        this.release(id);
        throw new KernelError(t('feature.sweepOverlap', { volume: volume.toFixed(1), floor: (exact ? expected : 0.7 * expected).toFixed(1) }));
      }
      return { shape: id, faceOrigins: whole.origins };
    } finally {
      arena.dispose();
    }
  }

  /** The solids of separate regions as one compound; a face keeps what its own sweep said it was. The shape is the arena's. */
  private sweptCompound(parts: { shape: TopoDS_Shape; origins: FaceOrigin[][] }[], arena: Arena): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    const oc = this.oc;
    if (parts.length === 1) return parts[0]!;
    const compound = arena.own(new oc.TopoDS_Compound());
    const builder = arena.own(new oc.TopoDS_Builder());
    builder.MakeCompound(compound);
    for (const p of parts) builder.Add(compound, p.shape);
    const index = ShapeIndex.of(oc, compound, T.FACE, arena);
    const origins: FaceOrigin[][] = index.keys.map(() => []);
    for (const p of parts) {
      const own = ShapeIndex.of(oc, p.shape, T.FACE, arena);
      own.keys.forEach((face, i) => {
        const j = index.indexOf(face);
        if (j >= 0) origins[j]!.push(...(p.origins[i] ?? []));
      });
      own.dispose();
    }
    index.dispose();
    return { shape: compound, origins };
  }

  /**
   * The profile swept along a curve feature's edges (a projected curve, ADR 0269): they are joined end to end, by where their ends are, into one open
   * run. More than one run (a projection on both sides of a cylinder) or a closed run is refused with what was found, not guessed between. One end must
   * be on the profile's plane and the curve must leave that plane there; the profile follows the curve as along a sketch path (corrected Frenet). A
   * solid folded over itself is refused by the same floor as a sketch path's, from the curve's own length and turning. `edgeNames` name the curve's
   * edges in the order of its topology.
   */
  sweepAlongCurve(frame: Frame, regions: Region[], curve: { shape: ShapeId; edgeNames: string[] }): OpResult {
    if (regions.length === 0) throw new KernelError(t('feature.sweepNoProfile'));
    const oc = this.oc;
    const arena = new Arena();
    const edges = ShapeIndex.of(oc, this.get(curve.shape), T.EDGE, arena);
    try {
      if (edges.size === 0) throw new KernelError(t('feature.sweepNoPath'));
      const pnt = arena.own(new oc.gp_Pnt());
      // each edge as points along it, first to last as the edge runs (its orientation taken into account)
      const polylines = edges.keys.map((e) => {
        const edge = arena.own(oc.TopoDS.Edge(e));
        const ad = arena.own(new oc.BRepAdaptor_Curve(edge));
        const [u0, u1] = [ad.FirstParameter(), ad.LastParameter()];
        const pts: Vec3[] = [];
        for (let i = 0; i <= SWEEP_CURVE_SAMPLES; i++) {
          ad.D0(u0 + ((u1 - u0) * i) / SWEEP_CURVE_SAMPLES, pnt);
          pts.push([pnt.X(), pnt.Y(), pnt.Z()]);
        }
        return e.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? pts.reverse() : pts;
      });
      const all = polylines.flat();
      const lo = [0, 1, 2].map((k) => Math.min(...all.map((p) => p[k]!)));
      const hi = [0, 1, 2].map((k) => Math.max(...all.map((p) => p[k]!)));
      const scale = Math.max(1, Math.hypot(hi[0]! - lo[0]!, hi[1]! - lo[1]!, hi[2]! - lo[2]!));
      // ends closer than the larger of the edges' tolerances and a millionth of the curve's size are one point
      const tol = Math.max(1e-6 * scale, ...edges.keys.map((e) => oc.BRep_Tool.Tolerance(arena.own(oc.TopoDS.Edge(e)))));
      const chain = chainEnds(
        polylines.map((p) => [p[0]!, p[p.length - 1]!] as [Vec3, Vec3]),
        tol,
      );
      if (chain.runs > 1) throw new KernelError(t('feature.sweepCurveRuns', { n: String(chain.runs) }));
      if (chain.closed) throw new KernelError(t('feature.sweepPathClosed'));
      // the run, first to last, as one line of points
      const along = (k: number) => (chain.order[k]!.flip ? [...polylines[chain.order[k]!.edge]!].reverse() : polylines[chain.order[k]!.edge]!);
      let points: Vec3[] = chain.order.flatMap((_, k) => (k === 0 ? along(k) : along(k).slice(1)));
      const away = (p: Vec3) => Math.abs(dot(sub(p, frame.origin), frame.normal));
      let reversed = false;
      if (away(points[0]!) > tol) {
        if (away(points[points.length - 1]!) > tol) throw new KernelError(t('feature.sweepPathOffPlane', { a: away(points[0]!).toFixed(3), b: away(points[points.length - 1]!).toFixed(3) }));
        reversed = true;
        points = points.reverse();
      }
      const len = (v: Vec3) => Math.hypot(v[0], v[1], v[2]);
      const lead = sub(points[1]!, points[0]!);
      if (Math.abs(dot(lead, frame.normal)) < 1e-3 * len(lead)) throw new KernelError(t('feature.sweepPathAlongPlane'));

      // the spine: the edges joined in the order of the run, each named for the curve's edge it is
      const mw = arena.own(new oc.BRepBuilderAPI_MakeWire());
      const pathSources = new Map<TopoDS_Shape, string>();
      for (const { edge } of chain.order) {
        mw.Add(arena.own(oc.TopoDS.Edge(edges.keys[edge]!)));
        if (!mw.IsDone()) throw new KernelError(t('feature.sweepCurveGap'));
        pathSources.set(arena.own(mw.Edge()), curve.edgeNames[edge] ?? `curve:${edge}`);
      }
      const wire = arena.own(mw.Wire());
      const spine = reversed ? arena.own(oc.TopoDS.Wire(arena.own(wire.Reversed()))) : wire;
      const parts = regions.map((region) => this.sweepRegion(frame, region, spine, pathSources, arena, undefined, true));
      const whole = this.sweptCompound(parts, arena);
      if (!this.valid(whole.shape)) throw new KernelError(t('feature.sweepInvalid'));
      const id = this.put(whole.shape.Oriented(whole.shape.Orientation()));
      const volume = this.massProps(id).volume;
      const { floor } = sweepCurveVolumeFloor(frame, regions, points);
      if (!(volume > 1e-9) || volume < floor) {
        this.release(id);
        throw new KernelError(t('feature.sweepOverlap', { volume: volume.toFixed(1), floor: floor.toFixed(1) }));
      }
      return { shape: id, faceOrigins: whole.origins };
    } finally {
      edges.dispose();
      arena.dispose();
    }
  }

  /**
   * One region swept along `spine`: its outline, less its holes (each swept in the same way). The shape is the arena's. Along a sketch path the profile
   * follows the path (corrected Frenet); given a `binormal` (a helix's axis) it keeps its angle to it, a screw motion.
   */
  private sweepRegion(frame: Frame, region: Region, spine: TopoDS_Wire, pathSources: Map<TopoDS_Shape, string>, arena: Arena, binormal?: Vec3, tight = false): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    const oc = this.oc;
    const one = (loop: Segment[], hole: boolean) => {
      const sources = new Map<TopoDS_Shape, string>();
      const wire = this.wire(arena, frame, loop, hole, sources);
      const mk = arena.own(new oc.BRepOffsetAPI_MakePipeShell(spine));
      if (binormal) {
        mk.SetMode(this.dir(arena, binormal));
        mk.SetTolerance(1e-6, 1e-6, 1e-4); // as a thread's: the default 1e-4 mm leaves the volume 1.5e-5 off
      } else {
        mk.SetMode(false); // corrected Frenet
        if (tight) mk.SetTolerance(1e-6, 1e-6, 1e-4);
      }
      mk.Add(wire, false, false);
      try {
        mk.Build(arena.own(new oc.Message_ProgressRange()));
        if (!mk.IsReady() || !mk.MakeSolid()) throw new KernelError(t('feature.sweepFailed', { why: t('feature.sweepNoSolid') }));
      } catch (e) {
        if (e instanceof KernelError) throw e;
        throw new KernelError(t('feature.sweepFailed', { why: this.errorText(e) }));
      }
      const shape = arena.own(mk.Shape());
      return { shape, origins: this.pipeOrigins(mk, shape, sources, pathSources, arena) };
    };
    let acc = one(region.outer, false);
    for (const hole of region.holes) {
      const tool = one(hole, true);
      const fa = ShapeIndex.of(oc, acc.shape, T.FACE, arena);
      const fb = ShapeIndex.of(oc, tool.shape, T.FACE, arena);
      const mk = this.boolOp('cut', acc.shape, tool.shape, t('feature.sweep'), arena);
      const raw = arena.own(mk.Shape());
      const sources = this.faceSources(mk, [...fa.keys, ...fb.keys], raw, arena);
      const all = [...acc.origins, ...tool.origins];
      fa.dispose();
      fb.dispose();
      acc = { shape: raw, origins: sources.map((s) => s.flatMap((i) => all[i]!)) };
    }
    return acc;
  }

  /** Where the faces of a pipe shell came from: a side face from a profile edge and a path edge (both must have made it), the ends from the first and last sections. */
  private pipeOrigins(mk: { Generated(s: TopoDS_Shape): NCollection_List_TopoDS_Shape; FirstShape(): TopoDS_Shape; LastShape(): TopoDS_Shape }, out: TopoDS_Shape, profile: Map<TopoDS_Shape, string>, path: Map<TopoDS_Shape, string>, arena: Arena): FaceOrigin[][] {
    const oc = this.oc;
    const faces = ShapeIndex.of(oc, out, T.FACE, arena);
    const origins: FaceOrigin[][] = faces.keys.map(() => []);
    /** The faces of `out` an edge made. */
    const made = (edge: TopoDS_Shape): Set<number> => {
      const set = new Set<number>();
      for (const s of this.list(mk.Generated(edge))) {
        const i = faces.indexOf(s);
        if (i >= 0) set.add(i);
        s.delete();
      }
      return set;
    };
    const byPath = [...path].map(([edge, source]) => ({ source, faces: made(edge) }));
    for (const [edge, source] of profile) {
      const mine = made(edge);
      for (const i of mine) {
        const along = byPath.filter((p) => p.faces.has(i));
        // a face no path edge claims is named for its profile edge alone: never nameless
        if (along.length === 0) origins[i]!.push({ rel: 'generated', kind: 'profileEdge', source });
        for (const p of along) origins[i]!.push({ rel: 'generated', kind: 'profileEdge', source: `${source}@${p.source}` });
      }
    }
    for (const [shape, which] of [[mk.FirstShape(), 'start'], [mk.LastShape(), 'end']] as const) {
      const ends = ShapeIndex.of(oc, shape, T.FACE, arena);
      for (const f of ends.keys) {
        const i = faces.indexOf(f);
        if (i >= 0) origins[i]!.push({ rel: 'cap', which });
      }
      ends.dispose();
      shape.delete();
    }
    faces.dispose();
    return origins;
  }

  /**
   * The tool of a screw thread (螺牙): the regions of a sketch whose plane holds the axis, carried round the axis in a screw motion (`pitch` × `starts`
   * along the axis per turn), one copy per start turned 360°/`starts` from the next, the whole turned by `phase` (counter-clockwise about `axis.dir`),
   * and cut off square to the axis at `from` and `to` (measured from `axis.origin` along `axis.dir`). The profile is where the sketch has it: the thread
   * runs through it. With `taper` (the half angle of a cone, radians) the profile moves away from the axis by tan(taper) per unit along the axis.
   *
   * How: the profile, moved back whole turns until it lies before `from`, is swept along a helix on a cylinder or cone about the axis with the binormal
   * held along the axis (the profile stays in a plane through the axis), for whole turns until it lies past `to`; a common with a cylinder from `from` to
   * `to` cuts it to length. The helix has one edge per turn, so a side face is one turn of one profile edge, named `<profile source>@helix<start>:<turn>`
   * (turn 0 is the one the profile is drawn in, counting on along the axis); the faces on the planes at `from` and `to` are the start and end caps.
   */
  thread(frame: Frame, regions: Region[], spec: ThreadSpec): OpResult {
    if (regions.length === 0) throw new KernelError(t('feature.threadNoProfile'));
    const { pitch, starts, from, to } = spec;
    const taper = spec.taper ?? 0;
    const phase = spec.phase ?? 0;
    const fadeTurnsIn = spec.fadeTurnsIn ?? 0;
    const fadeTurnsOut = spec.fadeTurnsOut ?? 0;
    if (!(Number.isFinite(pitch) && pitch > 0)) throw new KernelError(t('feature.threadBadPitch'));
    if (!(Number.isInteger(starts) && starts >= 1 && starts <= THREAD_MAX_STARTS)) throw new KernelError(t('feature.threadBadStarts', { max: String(THREAD_MAX_STARTS) }));
    if (!(Number.isFinite(from) && Number.isFinite(to) && to > from)) throw new KernelError(t('feature.threadBadLength'));
    if (!(Number.isFinite(taper) && Math.abs(taper) <= THREAD_MAX_TAPER)) throw new KernelError(t('feature.threadBadTaper', { max: String(Math.round((THREAD_MAX_TAPER * 180) / Math.PI)) }));
    if (!Number.isFinite(phase)) throw new KernelError(t('feature.threadBadPhase'));
    if (!(Number.isFinite(fadeTurnsIn) && fadeTurnsIn >= 0)) throw new KernelError(t('feature.threadBadFade'));
    if (!(Number.isFinite(fadeTurnsOut) && fadeTurnsOut >= 0)) throw new KernelError(t('feature.threadBadFade'));
    const lead = pitch * starts;
    const lIn = fadeTurnsIn * lead;
    const lOut = fadeTurnsOut * lead;
    if (lIn + lOut >= to - from) throw new KernelError(t('feature.threadFadeTooLong'));
    const len = Math.hypot(...spec.axis.dir);
    if (!(len > 0)) throw new KernelError(t('feature.threadNoAxis'));
    const Z: Vec3 = [spec.axis.dir[0] / len, spec.axis.dir[1] / len, spec.axis.dir[2] / len];
    const O = spec.axis.origin;
    const dotv = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

    // where the profile is: its points (arcs and circles sampled) as (along the axis, away from it)
    const at = (p: P2): Vec3 => add(add(frame.origin, frame.xDir, p[0]), frame.yDir, p[1]);
    const samples: Vec3[] = [];
    for (const r of regions)
      for (const s of r.outer) {
        if (s.kind === 'line') samples.push(at(s.a), at(s.b));
        else if (s.kind === 'ellipse') {
          const cosA = Math.cos(s.angle);
          const sinA = Math.sin(s.angle);
          for (let i = 0; i <= 64; i++) {
            const u = (2 * Math.PI * i) / 64;
            const x = s.rx * Math.cos(u);
            const y = s.ry * Math.sin(u);
            samples.push(at([s.c[0] + x * cosA - y * sinA, s.c[1] + x * sinA + y * cosA]));
          }
        } else if (s.kind === 'spline') {
          for (const p of s.points) samples.push(at(p));
        } else {
          const a0 = s.kind === 'circle' ? 0 : Math.atan2(s.from[1] - s.c[1], s.from[0] - s.c[0]);
          let sweep = s.kind === 'circle' ? 2 * Math.PI : Math.atan2(s.to[1] - s.c[1], s.to[0] - s.c[0]) - a0;
          if (s.kind === 'arc') {
            if (s.ccw && sweep <= 0) sweep += 2 * Math.PI;
            if (!s.ccw && sweep >= 0) sweep -= 2 * Math.PI;
          }
          for (let i = 0; i <= 64; i++) samples.push(at([s.c[0] + s.r * Math.cos(a0 + (sweep * i) / 64), s.c[1] + s.r * Math.sin(a0 + (sweep * i) / 64)]));
        }
      }
    const scale = Math.max(1, ...samples.map((p) => Math.hypot(...sub(p, O))));
    if (Math.abs(dotv(frame.normal, Z)) > 1e-7 || Math.abs(dotv(sub(O, frame.origin), frame.normal)) > 1e-7 * scale) throw new KernelError(t('feature.threadAxisOffPlane'));
    const radial = samples.map((p) => {
      const d = sub(p, O);
      return add(d, Z, -dotv(d, Z));
    });
    const mean = radial.reduce((m, w) => add(m, w, 1 / radial.length), [0, 0, 0] as Vec3);
    const mlen = Math.hypot(...mean);
    if (!(mlen > 1e-9 * scale)) throw new KernelError(t('feature.threadCrossesAxis'));
    const X: Vec3 = [mean[0] / mlen, mean[1] / mlen, mean[2] / mlen];
    const rs = radial.map((w) => dotv(w, X));
    const zs = samples.map((p) => dotv(sub(p, O), Z));
    const rMin = Math.min(...rs);
    const rMax = Math.max(...rs);
    const zMin = Math.min(...zs);
    const zMax = Math.max(...zs);
    if (!(rMin > 1e-6 * scale)) throw new KernelError(t('feature.threadCrossesAxis'));
    // a profile as wide as the pitch along the axis overlaps the next thread (of its own start one lead on, or of the next start one pitch on): nothing is
    // left between them, which is no thread; and joining such overlapping helical solids took 100–250 MB of WASM memory and 10 s each, which the heap never
    // gives back, so a run of them crashed the kernel
    if (zMax - zMin >= pitch - 1e-9 * scale) throw new KernelError(t('feature.threadProfileTooWide', { width: (zMax - zMin).toFixed(3), pitch: pitch.toFixed(3) }));

    // whole turns back to before `from`, whole turns on to past `to`
    const back = Math.ceil((zMax - from) / lead) + 1;
    const turns = back + Math.ceil((to - zMin) / lead) + 1;
    if (turns > THREAD_MAX_TURNS) throw new KernelError(t('feature.threadTooManyTurns', { turns: String(turns), max: String(THREAD_MAX_TURNS) }));
    const tan = Math.tan(taper);
    const shift0 = -back * lead; // along the axis, where the sweep starts
    const shift1 = shift0 + turns * lead;
    if (!(rMin + tan * shift0 > 1e-6 * scale && rMin + tan * shift1 > 1e-6 * scale)) throw new KernelError(t('feature.threadCrossesAxis'));

    const oc = this.oc;
    const arena = new Arena();
    try {
      // the helix: a line in the (angle, along the generatrix) parameters of a cylinder or cone through the middle of the profile
      const rRef = (rMin + rMax) / 2 + tan * shift0;
      const zRef = (zMin + zMax) / 2 + shift0;
      const ax3 = arena.own(new oc.gp_Ax3(this.pnt(arena, add(O, Z, zRef)), this.dir(arena, Z), this.dir(arena, X)));
      const surface = arena.own(taper === 0 ? new oc.Geom_CylindricalSurface(ax3, rRef) : new oc.Geom_ConicalSurface(ax3, taper, rRef));
      const dv = lead / Math.cos(taper);
      const hand = spec.hand === 'left' ? -1 : 1;
      const line = arena.own(new oc.Geom2d_Line(arena.own(new oc.gp_Pnt2d(0, 0)), arena.own(new oc.gp_Dir2d(hand * 2 * Math.PI, dv))));
      // one edge per turn: a boolean then meets each face along one turn of a helix, not along all of them, which keeps its intersection curves
      // tight (over 30 turns as one face the edges came out 5e-4 mm loose, enough to move the volume 1e-6 through a STEP file)
      const perTurn = Math.hypot(2 * Math.PI, dv);
      const mw = arena.own(new oc.BRepBuilderAPI_MakeWire());
      const pathSources = new Map<TopoDS_Shape, string>();
      for (let i = 0; i < turns; i++) {
        const edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(line, surface, i * perTurn, (i + 1) * perTurn)).Edge());
        if (!oc.BRepLib.BuildCurves3d(edge, 1e-7, oc.GeomAbs_Shape.GeomAbs_C1, 14, 30)) throw new KernelError(t('feature.threadFailed', { why: 'BuildCurves3d' }));
        mw.Add(edge);
        if (!mw.IsDone()) throw new KernelError(t('feature.threadFailed', { why: 'helix' }));
        pathSources.set(arena.own(mw.Edge()), `helix:${i - back}`); // the turn the profile is drawn in is 0
      }
      const spine = arena.own(mw.Wire());

      // one start: the profile moved back along the screw (a whole number of turns: straight back, and in for a taper), swept, less its holes
      const moved: Frame = { ...frame, origin: add(add(frame.origin, Z, shift0), X, tan * shift0) };
      const binormal = this.dir(arena, Z);
      const pipe = (loop: Segment[], hole: boolean) => {
        const sources = new Map<TopoDS_Shape, string>();
        const wire = this.wire(arena, moved, loop, hole, sources);
        const mk = arena.own(new oc.BRepOffsetAPI_MakePipeShell(spine));
        mk.SetMode(binormal);
        mk.SetTolerance(1e-6, 1e-6, 1e-4); // the default 1e-4 mm left a cut thread's volume 1.5e-5 off; this is 1e-7 for a quarter more time
        mk.Add(wire, false, false);
        try {
          mk.Build(arena.own(new oc.Message_ProgressRange()));
          if (!mk.IsReady() || !mk.MakeSolid()) throw new KernelError(t('feature.threadFailed', { why: t('feature.sweepNoSolid') }));
        } catch (e) {
          if (e instanceof KernelError) throw e;
          throw new KernelError(t('feature.threadFailed', { why: this.errorText(e) }));
        }
        let shape = arena.own(mk.Shape());
        const props = arena.own(new oc.GProp_GProps());
        oc.BRepGProp.VolumeProperties(shape, props, false, false, false);
        if (props.Mass() < 0) shape = arena.own(shape.Reversed());
        return { shape, origins: this.pipeOrigins(mk, shape, sources, pathSources, arena) };
      };
      const oneStart = (region: Region) => {
        let acc = pipe(region.outer, false);
        for (const hole of region.holes) {
          const tool = pipe(hole, true);
          const fa = ShapeIndex.of(oc, acc.shape, T.FACE, arena);
          const fb = ShapeIndex.of(oc, tool.shape, T.FACE, arena);
          const mk = this.boolOp('cut', acc.shape, tool.shape, t('feature.thread'), arena);
          const raw = arena.own(mk.Shape());
          const all = [...acc.origins, ...tool.origins];
          acc = { shape: raw, origins: this.faceSources(mk, [...fa.keys, ...fb.keys], raw, arena).map((s) => s.flatMap((i) => all[i]!)) };
          fa.dispose();
          fb.dispose();
        }
        return acc;
      };
      const base = regions.map(oneStart);

      // every start: the first one turned, its faces renamed for the helix they follow
      const axis1 = arena.own(new oc.gp_Ax1(this.pnt(arena, O), this.dir(arena, Z)));
      const pieces: { shape: TopoDS_Shape; origins: FaceOrigin[][] }[] = [];
      for (let k = 0; k < starts; k++) {
        const trsf = arena.own(new oc.gp_Trsf());
        trsf.SetRotation(axis1, phase + (2 * Math.PI * k) / starts);
        const rename = (o: FaceOrigin): FaceOrigin => (o.rel === 'generated' && o.kind === 'profileEdge' ? { ...o, source: o.source.replace(/@helix:(-?\d+)$/, `@helix${k + 1}:$1`) } : o);
        for (const b of base) {
          const shape = arena.own(this.movedCopy(b.shape, trsf, arena));
          const after = ShapeIndex.of(oc, shape, T.FACE, arena);
          const origins: FaceOrigin[][] = after.keys.map((_, i) => b.origins[i]!.map(rename)); // the faces keep their order
          after.dispose();
          pieces.push({ shape, origins });
        }
      }

      // all starts as one shape, side by side: narrower than the pitch, no two of them touch
      const whole = this.compoundPieces(pieces, arena);

      // cut to length: a common with a cylinder or tapered envelope from `from` to `to`, wider than the thread ever gets
      const rOuter = Math.max(rMax + tan * shift0, rMax + tan * shift1) + Math.abs(zMax - zMin) + 1;
      let box: TopoDS_Shape;
      if (lIn > 0 || lOut > 0) {
        const z0 = from;
        const z1 = from + lIn;
        const z2 = to - lOut;
        const z3 = to;
        const rIn = Math.max(1e-5, rMin + tan * z0);
        const rOut = Math.max(1e-5, rMin + tan * z3);

        const poly = arena.own(new oc.BRepBuilderAPI_MakePolygon());
        poly.Add(this.pnt(arena, add(add(O, Z, z0), X, 0)));
        poly.Add(this.pnt(arena, add(add(O, Z, z0), X, rIn)));
        poly.Add(this.pnt(arena, add(add(O, Z, z1), X, rOuter)));
        poly.Add(this.pnt(arena, add(add(O, Z, z2), X, rOuter)));
        poly.Add(this.pnt(arena, add(add(O, Z, z3), X, rOut)));
        poly.Add(this.pnt(arena, add(add(O, Z, z3), X, 0)));
        poly.Close();

        const wire = arena.own(poly.Wire());
        const mkFace = arena.own(new oc.BRepBuilderAPI_MakeFace(wire, true));
        if (!mkFace.IsDone()) throw new KernelError(t('feature.threadFailed', { why: 'fadeFace' }));
        const face = arena.own(mkFace.Face());

        const ax1 = arena.own(new oc.gp_Ax1(this.pnt(arena, O), this.dir(arena, Z)));
        const revol = arena.own(new oc.BRepPrimAPI_MakeRevol(face, ax1, 2 * Math.PI, false));
        if (!revol.IsDone()) throw new KernelError(t('feature.threadFailed', { why: 'fadeRevol' }));
        box = arena.own(revol.Shape());
      } else {
        box = arena.own(arena.own(new oc.BRepPrimAPI_MakeCylinder(arena.own(new oc.gp_Ax2(this.pnt(arena, add(O, Z, from)), this.dir(arena, Z), this.dir(arena, X))), rOuter, to - from)).Shape());
      }
      const fa = ShapeIndex.of(oc, whole.shape, T.FACE, arena);
      const fb = ShapeIndex.of(oc, box, T.FACE, arena);
      const boxOrigins: FaceOrigin[][] = fb.keys.map((f) => {
        const props = arena.own(new oc.GProp_GProps());
        oc.BRepGProp.SurfaceProperties(f, props, false, false);
        const along = dotv(sub(this.xyz(arena.own(props.CentreOfMass())), O), Z);
        return Math.abs(along - from) < 1e-9 * scale ? [{ rel: 'cap', which: 'start' }] : Math.abs(along - to) < 1e-9 * scale ? [{ rel: 'cap', which: 'end' }] : [];
      });
      const mk = this.boolOp('common', whole.shape, box, t('feature.thread'), arena);
      const out = arena.own(mk.Shape());
      const all = [...whole.origins, ...boxOrigins];
      const origins = this.faceSources(mk, [...fa.keys, ...fb.keys], out, arena).map((s) => s.flatMap((i) => all[i]!));
      fa.dispose();
      fb.dispose();
      if (!this.valid(out)) throw new KernelError(t('feature.threadInvalid'));
      const id = this.put(out.Oriented(out.Orientation()));
      if (!(this.massProps(id).volume > 1e-9)) {
        this.release(id);
        throw new KernelError(t('feature.threadInvalid'));
      }
      return { shape: id, faceOrigins: origins };
    } finally {
      arena.dispose();
    }
  }

  /**
   * The tool of a knurl (壓花): one hand of straight or helical grooves on a cylinder, as one solid to cut from the body. The blank is a cylinder of
   * `radius` about the axis; a groove is a V cut in from it, `depth` deep with `included` between its flanks; `count` of them go round the
   * circumference, so the pattern closes on itself (the pitch along the circumference is 2π·radius/count). Straight grooves run along the axis;
   * helical ones wind about it at `angle`, one hand.
   *
   * How: one groove is built and the rest are copies of it turned 360°/count about the axis, so the expensive sweep happens once. A straight groove is
   * the V (in the plane square to the axis, so its flanks meet the surface at `included`) grown along it; a helical groove is the V (in a plane through
   * the axis, so that is where `included` is read) swept along a helix with the binormal held along the axis and then cut to length by a common with a
   * cylinder — the screw motion `thread` uses, over whole turns only. A side face is one turn of one flank of one groove, named
   * `<flank>@knurl<hand><groove>:<turn>` (turn 0 the turn the profile is drawn in, counting on along the axis; straight grooves have no turn and are
   * named `<flank>@groove<n>`); the faces square to the axis at `from` and `to` are the caps.
   *
   * A diamond is the two hands, so it is two of these cut in turn (see `KnurlFeature`): one tool holding both hands has its solids crossing one another,
   * and OCCT leaves the faces inside the crossing in the result, which then comes back as a body plus a solid per groove rather than one body.
   */
  knurl(spec: KnurlSpec): OpResult {
    const { radius, from, to, depth, included, pattern } = spec;
    const count = spec.count;
    const angle = pattern === 'straight' ? 0 : (spec.angle ?? 0);
    const phase = spec.phase ?? 0;
    const hand = spec.hand === 'left' ? -1 : 1;
    if (!(Number.isFinite(radius) && radius > 0)) throw new KernelError(t('feature.knurlBadRadius'));
    if (!(Number.isInteger(count) && count >= KNURL_MIN_GROOVES && count <= KNURL_MAX_GROOVES))
      throw new KernelError(t('feature.knurlBadCount', { min: String(KNURL_MIN_GROOVES), max: String(KNURL_MAX_GROOVES) }));
    if (!(Number.isFinite(from) && Number.isFinite(to) && to > from)) throw new KernelError(t('feature.knurlBadLength'));
    if (!(Number.isFinite(depth) && depth > 0 && depth < radius)) throw new KernelError(t('feature.knurlBadDepth', { radius: radius.toFixed(3) }));
    if (!(Number.isFinite(included) && included >= KNURL_MIN_INCLUDED && included <= KNURL_MAX_INCLUDED))
      throw new KernelError(
        t('feature.knurlBadIncluded', { min: String(Math.round((KNURL_MIN_INCLUDED * 180) / Math.PI)), max: String(Math.round((KNURL_MAX_INCLUDED * 180) / Math.PI)) }),
      );
    if (pattern !== 'straight' && !(Number.isFinite(angle) && angle > 0 && angle <= KNURL_MAX_ANGLE))
      throw new KernelError(t('feature.knurlBadAngle', { max: String(Math.round((KNURL_MAX_ANGLE * 180) / Math.PI)) }));
    if (!Number.isFinite(phase)) throw new KernelError(t('feature.knurlBadPhase'));
    const len = Math.hypot(...spec.axis.dir);
    if (!(len > 0)) throw new KernelError(t('feature.knurlNoAxis'));
    const Z: Vec3 = [spec.axis.dir[0] / len, spec.axis.dir[1] / len, spec.axis.dir[2] / len];
    const O = spec.axis.origin;

    // the grooves of one hand lie `spacing` apart: round the circumference for a straight one, along the axis for a helical one
    const circumference = 2 * Math.PI * radius;
    const spacing = pattern === 'straight' ? circumference / count : (circumference / count) * Math.tan(angle);
    const reach = radius + KNURL_OVERSHOOT * depth;
    const half = (depth + KNURL_OVERSHOOT * depth) * Math.tan(included / 2); // half a groove's width where it leaves the blank
    if (!(2 * half < spacing)) {
      const deepest = spacing / (2 * (1 + KNURL_OVERSHOOT) * Math.tan(included / 2));
      throw new KernelError(t('feature.knurlTooDeep', { depth: deepest.toFixed(3), spacing: spacing.toFixed(3) }));
    }
    const lead = circumference * Math.tan(angle);
    const back = pattern === 'straight' ? 0 : Math.ceil((half - from) / lead) + 1;
    const turns = pattern === 'straight' ? 0 : back + Math.ceil((to + half) / lead) + 1;
    if (turns > KNURL_MAX_TURNS)
      throw new KernelError(t('feature.knurlTooManyTurns', { turns: String(turns), max: String(KNURL_MAX_TURNS), angle: String(Math.round((angle * 180) / Math.PI)) }));
    const pieces = count * Math.max(1, turns);
    if (pieces > KNURL_MAX_PIECES) throw new KernelError(t('feature.knurlTooFine', { pieces: String(pieces), max: String(KNURL_MAX_PIECES) }));

    // a direction square to the axis, to measure the pattern round from
    let X: Vec3 = Math.abs(Z[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const along = dot3(X, Z);
    X = [X[0] - along * Z[0], X[1] - along * Z[1], X[2] - along * Z[2]];
    const xLen = Math.hypot(...X);
    X = [X[0] / xLen, X[1] / xLen, X[2] / xLen];

    const arena = new Arena();
    try {
      const sets: { shape: TopoDS_Shape; origins: FaceOrigin[][] }[] = [];
      for (const h of pattern === 'helical' ? [hand] : [0]) {
        sets.push(this.knurlSet(O, Z, X, { radius, count, from, to, depth, half, reach, angle, hand: h, phase, tag: angle === 0 ? '' : h < 0 ? 'L' : 'R', back, turns }, arena));
      }
      const whole = this.compoundPieces(sets, arena);
      if (!this.valid(whole.shape)) throw new KernelError(t('feature.knurlInvalid'));
      const id = this.put(whole.shape.Oriented(whole.shape.Orientation()));
      if (!(this.massProps(id).volume > 1e-9)) {
        this.release(id);
        throw new KernelError(t('feature.knurlInvalid'));
      }
      return { shape: id, faceOrigins: whole.origins };
    } finally {
      arena.dispose();
    }
  }

  /** One hand of a knurl's grooves: `count` copies of a single groove turned 360°/count about the axis. */
  private knurlSet(O: Vec3, Z: Vec3, X: Vec3, p: KnurlSet, arena: Arena): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    const oc = this.oc;
    // the V: its point `depth` in from the blank, its flanks out past the surface, so the cut leaves only the two flanks
    const loop: Segment[] = [
      { kind: 'line', a: [p.radius - p.depth, 0], b: [p.reach, p.half], source: 'knurlFlankA' },
      { kind: 'line', a: [p.reach, p.half], b: [p.reach, -p.half], source: 'knurlRoot' },
      { kind: 'line', a: [p.reach, -p.half], b: [p.radius - p.depth, 0], source: 'knurlFlankB' },
    ];
    const straight = p.angle === 0;
    let base: { shape: TopoDS_Shape; origins: FaceOrigin[][] };
    if (straight) {
      // the V in the plane square to the axis: its x is the distance from the axis and its y the way round, and it grows along the axis
      const frame: Frame = { origin: add(O, Z, p.from), xDir: X, yDir: cross3(Z, X), normal: Z };
      const sources = new Map<TopoDS_Shape, string>();
      const wire = this.wire(arena, frame, loop, false, sources);
      const mkFace = arena.own(new oc.BRepBuilderAPI_MakeFace(wire, true));
      if (!mkFace.IsDone()) throw new KernelError(t('feature.knurlFailed', { why: 'face' }));
      const face = arena.own(mkFace.Face());
      const span = p.to - p.from;
      const mk = arena.own(new oc.BRepPrimAPI_MakePrism(face, arena.own(new oc.gp_Vec(Z[0] * span, Z[1] * span, Z[2] * span)), false, true));
      const shape = this.build(mk, t('feature.knurl'), arena);
      base = { shape, origins: this.sweepOrigins(mk, shape, sources, arena) };
    } else {
      base = this.knurlHelix(O, Z, X, loop, p, arena);
    }

    const axis = arena.own(new oc.gp_Ax1(this.pnt(arena, O), this.dir(arena, Z)));
    const copies: { shape: TopoDS_Shape; origins: FaceOrigin[][] }[] = [];
    for (let k = 0; k < p.count; k++) {
      const turn = arena.own(new oc.gp_Trsf());
      turn.SetRotation(axis, p.phase + (2 * Math.PI * k) / p.count);
      const rename = (o: FaceOrigin): FaceOrigin =>
        o.rel === 'generated' && o.kind === 'profileEdge'
          ? { ...o, source: straight ? `${o.source}@groove${k}` : o.source.replace(/@helix:(-?\d+)$/, `@knurl${p.tag}${k}:$1`) }
          : o;
      const shape = arena.own(this.movedCopy(base.shape, turn, arena));
      const after = ShapeIndex.of(oc, shape, T.FACE, arena);
      const origins: FaceOrigin[][] = after.keys.map((_, i) => base.origins[i]!.map(rename)); // the faces keep their order
      after.dispose();
      copies.push({ shape, origins });
    }
    return this.compoundPieces(copies, arena);
  }

  /** One groove swept along a helix about the axis, cut square to the axis at `from` and `to`, with the origins of its faces. */
  private knurlHelix(O: Vec3, Z: Vec3, X: Vec3, loop: Segment[], p: KnurlSet, arena: Arena): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    const oc = this.oc;
    const lead = 2 * Math.PI * p.radius * Math.tan(p.angle);
    const shift = -p.back * lead; // along the axis, where the sweep starts
    const rRef = (p.radius - p.depth + p.reach) / 2;

    // the helix: a line in the (angle, along the generatrix) parameters of the cylinder through the middle of the profile, one edge per turn
    const ax3 = arena.own(new oc.gp_Ax3(this.pnt(arena, add(O, Z, shift)), this.dir(arena, Z), this.dir(arena, X)));
    const surface = arena.own(new oc.Geom_CylindricalSurface(ax3, rRef));
    const line = arena.own(new oc.Geom2d_Line(arena.own(new oc.gp_Pnt2d(0, 0)), arena.own(new oc.gp_Dir2d(p.hand * 2 * Math.PI, lead))));
    const perTurn = Math.hypot(2 * Math.PI, lead);
    const mw = arena.own(new oc.BRepBuilderAPI_MakeWire());
    const pathSources = new Map<TopoDS_Shape, string>();
    for (let i = 0; i < p.turns; i++) {
      const edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(line, surface, i * perTurn, (i + 1) * perTurn)).Edge());
      if (!oc.BRepLib.BuildCurves3d(edge, 1e-7, oc.GeomAbs_Shape.GeomAbs_C1, 14, 30)) throw new KernelError(t('feature.knurlFailed', { why: 'BuildCurves3d' }));
      mw.Add(edge);
      if (!mw.IsDone()) throw new KernelError(t('feature.knurlFailed', { why: 'helix' }));
      pathSources.set(arena.own(mw.Edge()), `helix:${i - p.back}`); // the turn the profile is drawn in is 0
    }
    const spine = arena.own(mw.Wire());

    // the profile, moved back whole turns until it lies before `from`, swept with the binormal held along the axis (so it stays in a plane through it)
    const frame: Frame = { origin: add(O, Z, shift), xDir: X, yDir: Z, normal: cross3(X, Z) };
    const sources = new Map<TopoDS_Shape, string>();
    const wire = this.wire(arena, frame, loop, false, sources);
    const mk = arena.own(new oc.BRepOffsetAPI_MakePipeShell(spine));
    mk.SetMode(this.dir(arena, Z));
    mk.SetTolerance(1e-6, 1e-6, 1e-4);
    mk.Add(wire, false, false);
    try {
      mk.Build(arena.own(new oc.Message_ProgressRange()));
      if (!mk.IsReady() || !mk.MakeSolid()) throw new KernelError(t('feature.knurlFailed', { why: t('feature.sweepNoSolid') }));
    } catch (e) {
      if (e instanceof KernelError) throw e;
      throw new KernelError(t('feature.knurlFailed', { why: this.errorText(e) }));
    }
    let shape = arena.own(mk.Shape());
    const props = arena.own(new oc.GProp_GProps());
    oc.BRepGProp.VolumeProperties(shape, props, false, false, false);
    if (props.Mass() < 0) shape = arena.own(shape.Reversed());
    const origins = this.pipeOrigins(mk, shape, sources, pathSources, arena);

    // cut to length: a common with a cylinder from `from` to `to`, wider than the groove ever reaches
    const box = arena.own(
      arena.own(new oc.BRepPrimAPI_MakeCylinder(arena.own(new oc.gp_Ax2(this.pnt(arena, add(O, Z, p.from)), this.dir(arena, Z), this.dir(arena, X))), p.reach + 1, p.to - p.from)).Shape(),
    );
    const fa = ShapeIndex.of(oc, shape, T.FACE, arena);
    const fb = ShapeIndex.of(oc, box, T.FACE, arena);
    const boxOrigins: FaceOrigin[][] = fb.keys.map((f) => {
      const at = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.SurfaceProperties(f, at, false, false);
      const along = dot3(sub3(this.xyz(arena.own(at.CentreOfMass())), O), Z);
      return Math.abs(along - p.from) < 1e-9 * p.radius
        ? [{ rel: 'cap' as const, which: 'start' as const }]
        : Math.abs(along - p.to) < 1e-9 * p.radius
          ? [{ rel: 'cap' as const, which: 'end' as const }]
          : [];
    });
    const common = this.boolOp('common', shape, box, t('feature.knurl'), arena);
    const out = arena.own(common.Shape());
    const all = [...origins, ...boxOrigins];
    const clipped = this.faceSources(common, [...fa.keys, ...fb.keys], out, arena).map((s) => s.flatMap((i) => all[i]!));
    fa.dispose();
    fb.dispose();
    return { shape: out, origins: clipped };
  }

  /** Several shapes as one compound, keeping for each of its faces the origins of the face it came from. */
  private compoundPieces(pieces: { shape: TopoDS_Shape; origins: FaceOrigin[][] }[], arena: Arena): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    const oc = this.oc;
    let whole = pieces[0]!;
    for (const p of pieces.slice(1)) {
      const compound = arena.own(new oc.TopoDS_Compound());
      const builder = arena.own(new oc.TopoDS_Builder());
      builder.MakeCompound(compound);
      builder.Add(compound, whole.shape);
      builder.Add(compound, p.shape);
      const index = ShapeIndex.of(oc, compound, T.FACE, arena);
      const origins: FaceOrigin[][] = index.keys.map(() => []);
      for (const part of [whole, p]) {
        const own = ShapeIndex.of(oc, part.shape, T.FACE, arena);
        own.keys.forEach((f, i) => {
          const j = index.indexOf(f);
          if (j >= 0) origins[j]!.push(...part.origins[i]!);
        });
        own.dispose();
      }
      index.dispose();
      whole = { shape: compound, origins };
    }
    return whole;
  }

  /**
   * A body through two or more sections (C4.5, 疊層拉伸): each the outer outline of a region on its own frame, first to last. The faces are smooth
   * through all the sections (ruled when there are two); OCCT lines the sections up itself (the corner they start at, the way round, a different
   * number of edges, which it makes alike by splitting). A side face is named for the edge of the first section that made it
   * (`<source>`; the caller puts the first sketch before it), the ends are caps.
   */
  loft(sections: { frame: Frame; outer: Segment[] }[]): OpResult {
    if (sections.length < 2) throw new KernelError(t('feature.loftFewSections'));
    const oc = this.oc;
    const arena = new Arena();
    try {
      const first = new Map<TopoDS_Shape, string>();
      const mk = arena.own(new oc.BRepOffsetAPI_ThruSections(true, false, 1e-6));
      sections.forEach((s, i) => mk.AddWire(this.wire(arena, s.frame, s.outer, false, i === 0 ? first : new Map())));
      let out: TopoDS_Shape;
      try {
        out = arena.own(this.build(mk, t('feature.loft'), arena));
      } catch (e) {
        if (e instanceof KernelError) throw new KernelError(t('feature.loftFailed', { why: e.message }));
        throw e;
      }
      if (!this.valid(out)) throw new KernelError(t('feature.loftInvalid'));
      const id = this.put(out.Oriented(out.Orientation()));
      if (!(this.massProps(id).volume > 1e-9)) {
        this.release(id);
        throw new KernelError(t('feature.loftInvalid'));
      }
      const faces = ShapeIndex.of(oc, out, T.FACE, arena);
      const origins: FaceOrigin[][] = faces.keys.map(() => []);
      for (const [edge, source] of first) {
        for (const s of this.list(mk.Generated(edge))) {
          const i = faces.indexOf(s);
          if (i >= 0 && !origins[i]!.some((o) => o.rel === 'generated' && o.kind === 'profileEdge' && o.source === source)) origins[i]!.push({ rel: 'generated', kind: 'profileEdge', source });
          s.delete();
        }
      }
      for (const [shape, which] of [[mk.FirstShape(), 'start'], [mk.LastShape(), 'end']] as const) {
        const ends = ShapeIndex.of(oc, shape, T.FACE, arena);
        for (const f of ends.keys) {
          const i = faces.indexOf(f);
          if (i >= 0) origins[i]!.push({ rel: 'cap', which });
        }
        ends.dispose();
        shape.delete();
      }
      faces.dispose();
      return { shape: id, faceOrigins: origins };
    } finally {
      arena.dispose();
    }
  }

  private boolOp(op: 'fuse' | 'cut' | 'common', a: TopoDS_Shape, b: TopoDS_Shape, label: string, arena: Arena) {
    const oc = this.oc;
    let mk;
    try {
      // The constructor with arguments performs the operation; Build() would run it again.
      const range = arena.own(new oc.Message_ProgressRange());
      mk = arena.own(op === 'fuse' ? new oc.BRepAlgoAPI_Fuse(a, b, range) : op === 'cut' ? new oc.BRepAlgoAPI_Cut(a, b, range) : new oc.BRepAlgoAPI_Common(a, b, range));
    } catch (e) {
      throw new KernelError(t('kernel.opFailedWhy', { label, why: this.errorText(e) }));
    }
    if (mk.HasErrors() || !mk.IsDone()) throw new KernelError(t('kernel.opFailed', { label }));
    return mk;
  }

  /**
   * Boolean of `tool` into or out of `target` (A1.5), then coplanar faces are merged like SolidWorks
   * does. Face origins index the target's faces followed by the tool's (and likewise edges, vertices),
   * so the naming layer can inherit names from both inputs.
   */
  boolean(op: 'fuse' | 'cut' | 'common', target: ShapeId, tool: ShapeId, options: { mergeFaces?: boolean } = {}): OpResult {
    const oc = this.oc;
    const arena = new Arena();
    const a = this.get(target);
    const b = this.get(tool);
    const index = (s: TopoDS_Shape) => ({ faces: ShapeIndex.of(oc, s, T.FACE, arena), edges: ShapeIndex.of(oc, s, T.EDGE, arena), verts: ShapeIndex.of(oc, s, T.VERTEX, arena) });
    const ia = index(a);
    const ib = index(b);
    try {
      const mk = this.boolOp(op, a, b, op === 'fuse' ? t('body.fuse') : op === 'cut' ? t('kernel.opCut') : t('body.common'), arena);
      const raw = mk.Shape();
      try {
        const origins = this.history(
          mk,
          { faces: [...ia.faces.keys, ...ib.faces.keys], edges: [...ia.edges.keys, ...ib.edges.keys], verts: [...ia.verts.keys, ...ib.verts.keys] },
          raw,
          arena,
        );
        // Drawing sections must retain the boundary between a new cut and an uncut coplanar face.
        if (options.mergeFaces === false) return { shape: this.put(raw.Oriented(raw.Orientation())), faceOrigins: origins };
        const unified = this.unify(raw, origins, arena);
        const shape = this.put(unified.shape);
        // a piece the tool made on the surface of a body face it touches is named after the body face, whether or not the merge joined them (B3.1)
        const nBody = ia.faces.keys.length;
        const isBody = (o: FaceOrigin) => o.rel !== 'cap' && o.rel !== 'imported' && o.kind === 'face' && o.index < nBody;
        return { shape, faceOrigins: inheritBodySurface(unified.origins, this.topology(shape), isBody) };
      } finally {
        raw.delete();
      }
    } finally {
      for (const i of [ia, ib]) for (const x of Object.values(i)) x.dispose();
      arena.dispose();
    }
  }

  /**
   * Merges faces lying on the same surface; a merged face keeps the origins of all its pieces (G4 in ADR 0003).
   * Faces are not merged across an edge in keep: an edit that touches a few faces of a large imported body must not
   * regroup the faces far from it, whose names others may be using.
   */
  private unify(shape: TopoDS_Shape, origins: FaceOrigin[][], arena: Arena, keep: TopoDS_Shape[] = []): { shape: TopoDS_Shape; origins: FaceOrigin[][] } {
    const oc = this.oc;
    const u = arena.own(new oc.ShapeUpgrade_UnifySameDomain(shape, true, true, false));
    for (const e of keep) u.KeepShape(e);
    u.Build();
    const out = u.Shape();
    const history = arena.own(u.History());
    const before = ShapeIndex.of(oc, shape, T.FACE, arena);
    const after = ShapeIndex.of(oc, out, T.FACE, arena);
    try {
      const merged: FaceOrigin[][] = after.keys.map(() => []);
      before.keys.forEach((f, i) => {
        const modified = this.list(history.Modified(f));
        const targets = modified.length > 0 ? modified.map((m) => after.indexOf(m)) : [after.indexOf(f)];
        for (const m of modified) m.delete();
        for (const j of targets) if (j >= 0) merged[j]!.push(...origins[i]!);
      });
      return { shape: out, origins: merged };
    } finally {
      before.dispose();
      after.dispose();
    }
  }

  // ------------------------------------------------------------------ bodies (C7)

  /** How many solids a shape holds: a result with more than one has come apart. */
  solidCount(id: ShapeId): number {
    const arena = new Arena();
    const solids = ShapeIndex.of(this.oc, this.get(id), 'TopAbs_SOLID', arena);
    try {
      return solids.size;
    } finally {
      solids.dispose();
      arena.dispose();
    }
  }

  /**
   * The solids of a result as separate shapes, each with the origins of its own faces and the numbers those faces have in the
   * whole result (faces; an imported face keeps its origin's number). Largest first, ties by position, so the order is
   * the same on every rebuild. The result itself stays the caller's.
   */
  splitSolids(result: OpResult): (OpResult & { faces: number[] })[] {
    const oc = this.oc;
    const arena = new Arena();
    const whole = this.get(result.shape);
    const faces = ShapeIndex.of(oc, whole, T.FACE, arena);
    const solids = ShapeIndex.of(oc, whole, 'TopAbs_SOLID', arena);
    try {
      const pieces = solids.keys.map((solid) => {
        const own = ShapeIndex.of(oc, solid, T.FACE, arena);
        const indices = own.keys.map((f) => faces.indexOf(f));
        const origins = indices.map((i) => result.faceOrigins[i] ?? []);
        own.dispose();
        const props = arena.own(new oc.GProp_GProps());
        oc.BRepGProp.VolumeProperties(solid, props, false, false, false);
        return { solid, origins, indices, volume: props.Mass(), center: this.xyz(arena.own(props.CentreOfMass())) };
      });
      pieces.sort((a, b) => b.volume - a.volume || a.center[0] - b.center[0] || a.center[1] - b.center[1] || a.center[2] - b.center[2]);
      return pieces.map((p) => ({ shape: this.put(p.solid.Oriented(p.solid.Orientation())), faceOrigins: p.origins, faces: p.indices }));
    } finally {
      faces.dispose();
      solids.dispose();
      arena.dispose();
    }
  }

  /**
   * Splits a solid body by a planar frame (C7.4, ADR 0158).
   * Returns an array of OpResult for the resulting separate solids.
   */
  splitBody(targetId: ShapeId, plane: Frame): OpResult[] {
    if (this.solidCount(targetId) === 0) throw new KernelError(t('surface.notSolid'));
    const oc = this.oc;
    const arena = new Arena();
    const target = this.get(targetId);

    const b = this.bounds(targetId);
    const corners: Vec3[] = [
      [b.min[0], b.min[1], b.min[2]],
      [b.min[0], b.min[1], b.max[2]],
      [b.min[0], b.max[1], b.min[2]],
      [b.min[0], b.max[1], b.max[2]],
      [b.max[0], b.min[1], b.min[2]],
      [b.max[0], b.min[1], b.max[2]],
      [b.max[0], b.max[1], b.min[2]],
      [b.max[0], b.max[1], b.max[2]],
    ];
    const signedDists = corners.map((p) => dot(sub(p, plane.origin), plane.normal));
    const allPos = signedDists.every((d) => d > 1e-6);
    const allNeg = signedDists.every((d) => d < -1e-6);
    if (allPos || allNeg) {
      throw new KernelError(t('feature.splitNoIntersection'));
    }

    const index = (s: TopoDS_Shape) => ({
      faces: ShapeIndex.of(oc, s, T.FACE, arena),
      edges: ShapeIndex.of(oc, s, T.EDGE, arena),
      verts: ShapeIndex.of(oc, s, T.VERTEX, arena),
    });

    try {
      const pln = arena.own(new oc.gp_Pln(arena.own(new oc.gp_Ax3(this.pnt(arena, plane.origin), this.dir(arena, plane.normal), this.dir(arena, plane.xDir)))));
      const unbounded = arena.own(arena.own(new oc.BRepBuilderAPI_MakeFace(pln)).Face());
      const posPt = add(plane.origin, plane.normal, 1);
      const negPt = add(plane.origin, plane.normal, -1);
      const hsPos = arena.own(arena.own(new oc.BRepPrimAPI_MakeHalfSpace(unbounded, this.pnt(arena, posPt))).Solid());
      const hsNeg = arena.own(arena.own(new oc.BRepPrimAPI_MakeHalfSpace(unbounded, this.pnt(arena, negPt))).Solid());

      const cut1 = this.boolOp('cut', target, hsPos, t('feature.split'), arena);
      const cut2 = this.boolOp('cut', target, hsNeg, t('feature.split'), arena);

      const raw1 = cut1.Shape();
      const raw2 = cut2.Shape();

      const ia = index(target);
      const ihsPos = index(hsPos);
      const ihsNeg = index(hsNeg);

      try {
        const origins1 = this.history(cut1, { faces: [...ia.faces.keys, ...ihsPos.faces.keys], edges: [...ia.edges.keys, ...ihsPos.edges.keys], verts: [...ia.verts.keys, ...ihsPos.verts.keys] }, raw1, arena);
        const origins2 = this.history(cut2, { faces: [...ia.faces.keys, ...ihsNeg.faces.keys], edges: [...ia.edges.keys, ...ihsNeg.edges.keys], verts: [...ia.verts.keys, ...ihsNeg.verts.keys] }, raw2, arena);

        const unified1 = this.unify(raw1, origins1, arena);
        const unified2 = this.unify(raw2, origins2, arena);

        const id1 = this.put(unified1.shape);
        const id2 = this.put(unified2.shape);

        const res1: OpResult = { shape: id1, faceOrigins: unified1.origins };
        const res2: OpResult = { shape: id2, faceOrigins: unified2.origins };

        const vol1 = this.massProps(id1).volume;
        const vol2 = this.massProps(id2).volume;
        if (vol1 <= 1e-9 || vol2 <= 1e-9) {
          this.release(id1);
          this.release(id2);
          throw new KernelError(t('feature.splitNoIntersection'));
        }

        const solids1 = this.splitSolids(res1);
        const solids2 = this.splitSolids(res2);
        this.release(id1);
        this.release(id2);

        const all = [...solids1, ...solids2];
        if (all.length < 2) {
          for (const s of all) this.release(s.shape);
          throw new KernelError(t('feature.splitNoIntersection'));
        }
        return all.map((s) => ({ shape: s.shape, faceOrigins: s.faceOrigins }));
      } finally {
        for (const i of [ia, ihsPos, ihsNeg]) for (const x of Object.values(i)) x.dispose();
        raw1.delete();
        raw2.delete();
      }
    } finally {
      arena.dispose();
    }
  }

  /** One shape holding all of the given shapes: for showing, measuring and writing several bodies together. */
  join(ids: ShapeId[]): ShapeId {
    const arena = new Arena();
    try {
      const joined = this.put(this.compound(ids.map((id) => this.get(id)), arena));
      this.madeFrom.set(joined, { all: [...ids] });
      return joined;
    } finally {
      arena.dispose();
    }
  }

  /** Deletes a shape and lets go of what it holds. */
  private drop(shape: TopoDS_Shape | undefined): void {
    if (!shape) return;
    letGo(shape);
    shape.delete();
  }

  /** What `modified` hands to OCCT and uses again: a record that is emptied after each use, a list of messages that stays empty, and an empty shape. */
  private modifying: { context: InstanceType<OC['ShapeProcess_ShapeContext']>; messages: InstanceType<OC['ShapeExtend_MsgRegistrator']>; nothing: InstanceType<OC['TopoDS_Compound']> } | null = null;

  /**
   * The shape with `modification` applied: what BRepBuilderAPI_Copy and BRepBuilderAPI_Transform do, with the same modifications and the same answer. Those
   * two keep the shape they made for good, whatever is deleted (up to 0.4 MiB each time, ADR 1008 §18); here OCCT makes what does the work and frees it itself.
   */
  private modified(shape: TopoDS_Shape, modification: InstanceType<OC['BRepTools_Modification']>, arena: Arena): TopoDS_Shape {
    const oc = this.oc;
    if (!this.modifying) {
      const nothing = new oc.TopoDS_Compound();
      arena.own(new oc.BRep_Builder()).MakeCompound(nothing);
      this.modifying = { context: new oc.ShapeProcess_ShapeContext(nothing, '', ''), messages: new oc.ShapeExtend_MsgRegistrator(), nothing };
    }
    const { context, messages, nothing } = this.modifying;
    const map = arena.own(new oc.NCollection_DataMap_TopoDS_Shape_TopoDS_Shape_TopTools_ShapeMapHasher());
    try {
      return oc.ShapeProcess_OperLibrary.ApplyModifier(shape, context, modification, map, messages, false);
    } finally {
      map.Clear(true);
      context.Init(nothing);
    }
  }

  /** A copy of the shape, with its geometry (or sharing it) and without its mesh. */
  private copied(shape: TopoDS_Shape, arena: Arena, geometry = true): TopoDS_Shape {
    return this.modified(shape, arena.own(new this.oc.BRepTools_CopyModification(geometry, false)), arena);
  }

  /** A copy of the shape with its geometry, moved. A turn or a slide keeps its faces, edges and vertices in the order they had. */
  private movedCopy(shape: TopoDS_Shape, trsf: InstanceType<OC['gp_Trsf']>, arena: Arena): TopoDS_Shape {
    return this.modified(shape, arena.own(new this.oc.BRepTools_TrsfModification(trsf)), arena);
  }

  /** A copy that shares nothing with the original: two bodies made from one imported file must not share faces. */
  clone(id: ShapeId): ShapeId {
    const arena = new Arena();
    try {
      return this.put(this.copied(this.get(id), arena));
    } finally {
      arena.dispose();
    }
  }

  /**
   * The shape `id` moved by the turn and shift `m` (row-major 3 × 4, as `transformed`), sharing its geometry: only its location changes, nothing is
   * copied (ADR 0301 S3: a motion study moves each part every frame; copies with `transformed` were most of the heap it grew). A mirror is refused:
   * a location holds a proper turn only. The caller releases it.
   */
  located(id: ShapeId, m: readonly number[]): ShapeId {
    if (m.length !== 12 || !m.every(Number.isFinite)) throw new KernelError(t('kernel.badMotion'));
    const rows = [m.slice(0, 3), m.slice(4, 7), m.slice(8, 11)] as [number[], number[], number[]];
    const square = rows.every((a, i) => rows.every((b, j) => Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! - (i === j ? 1 : 0)) < 1e-9));
    const [r0, r1, r2] = rows;
    const det = r0[0]! * (r1[1]! * r2[2]! - r1[2]! * r2[1]!) - r0[1]! * (r1[0]! * r2[2]! - r1[2]! * r2[0]!) + r0[2]! * (r1[0]! * r2[1]! - r1[1]! * r2[0]!);
    if (!square || det < 0) throw new KernelError(t('kernel.motionNotRigid'));
    const oc = this.oc;
    const arena = new Arena();
    try {
      const trsf = arena.own(new oc.gp_Trsf());
      try {
        (trsf as unknown as { SetValues(...a: number[]): void }).SetValues(...m);
      } catch (e) {
        throw new KernelError(t('kernel.badMotionWhy', { why: this.errorText(e) }));
      }
      return this.put(this.get(id).Moved(arena.own(new oc.TopLoc_Location(trsf)), false));
    } finally {
      arena.dispose();
    }
  }

  /**
   * A copy of the shape moved by a transformation of space (patterns, C6.1–C6.3): the 3 × 4 matrix `m` in rows (a11 a12 a13 a14, a21 …, a31 …),
   * its first three columns square and of length one. A turn or a slide keeps the faces, edges and vertices in the order they had; a mirror (a matrix whose
   * determinant is −1) turns the solid inside out and OCCT makes it right again, so a mirrored solid has the volume of the one it came from.
   */
  transformed(id: ShapeId, m: readonly number[]): ShapeId {
    if (m.length !== 12 || !m.every(Number.isFinite)) throw new KernelError(t('kernel.badMotion'));
    // the 3 × 3 part must be a turn or a turn with a mirror (its rows square and of length one): OCCT takes a shear without a word
    const rows = [m.slice(0, 3), m.slice(4, 7), m.slice(8, 11)];
    const square = rows.every((a, i) => rows.every((b, j) => Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]! - (i === j ? 1 : 0)) < 1e-9));
    if (!square) throw new KernelError(t('kernel.motionNotRigid'));
    const oc = this.oc;
    const arena = new Arena();
    try {
      const trsf = arena.own(new oc.gp_Trsf());
      try {
        // SetValues takes the twelve coefficients; its arity is its own, so there is nothing to choose between
        (trsf as unknown as { SetValues(...a: number[]): void }).SetValues(...m);
      } catch (e) {
        throw new KernelError(t('kernel.badMotionWhy', { why: this.errorText(e) }));
      }
      const moved = this.put(this.movedCopy(this.get(id), trsf, arena));
      this.madeFrom.set(moved, { of: id, m: [...m] });
      return moved;
    } finally {
      arena.dispose();
    }
  }

  /**
   * Constant-radius fillet on the given edges of `target` (C5.1). With `laws` (C5.2, ADR 0167) an edge takes a variable radius instead: its entry is the
   * radius at the positions along it (`t`: the fraction of the edge from the smaller-coordinate end, see `radiusLaw`), between two of them linear. An edge
   * of `laws` is rounded by its law, the others by `radius`; a law needs its two ends (t = 0 and t = 1), the radius outside them is not defined.
   */
  /**
   * `approximation`: how closely a fillet that is no torus or cylinder (a B-spline) follows the rolling ball, in mm; OCCT's own (left when not given)
   * is 1e-4, and the rounds it makes on a drafted wall were 2.45e-5 to 1.32e-3 mm off the ball (C2). A recognized round must be as close as the file's.
   */
  /**
   * `exact` (default false; a fillet feature asks for it with `exact`, which recognition sets): a constant-radius round OCCT makes as a B-spline (on a drafted wall, a cone, a tilted face) is replaced by the exact rolling
   * ball (C2, ADR draft in freeform-generalization.md §6b). OCCT's is 2e-5 to 2e-3 mm off the ball there, past the 1e-6 a recognized round has to meet.
   * A round the replacement cannot take (a corner where rounds meet, supports that change along the chain, a closed chain of several faces) keeps
   * OCCT's surface; so does one whose replaced body fails BRepCheck or whose volume moves by more than OCCT's own deviation allows.
   */
  fillet(target: ShapeId, edgeIndices: number[], radius: number, laws?: Map<number, { t: number; r: number }[]>, approximation?: number, exact = false): OpResult {
    if (edgeIndices.length === 0) throw new KernelError(t('kernel.filletNeedsEdge'));
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(target);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
    const verts = ShapeIndex.of(oc, shape, T.VERTEX, arena);
    let cut: FilletCut | null = null;
    // the smallest radius the fillets take, which the tolerance of the result is measured against
    const smallest = Math.min(...edgeIndices.map((i) => { const law = laws?.get(i); return law && law.length > 0 ? Math.min(...law.map((p) => p.r)) : radius; }));
    try {
      const picked = edgeIndices.map((i) => {
        const e = edges.keys[i];
        if (!e) throw new KernelError(t('kernel.edgeOutOfRange', { index: i }));
        return { edge: e, law: laws?.get(i) };
      });
      // ADR 0265: first on the body cut at the joints below C2 of these edges and the faces on their two sides; where nothing is cut, or the cut body
      // gets no fillet, the body as it is (the way it always was)
      cut = laws && laws.size > 0 ? null : this.cutAtJoints(shape, picked.map((p) => p.edge), faces, edges, verts, arena);
      this.lastFilletCut = cut ? 'cut' : 'none';
      this.lastFilletMerge = 'none';
      let fromCut: { shape: TopoDS_Shape; faceOrigins: FaceOrigin[][]; tolerance: number; log: { outcome: string }[] } | null = null;
      if (cut) {
        // one fillet shape on the cut body: over the whole suite none came through on the second or third after the first failed, and those two took
        // 888 s of the 1243 s spent on cut bodies that got no round (most of them a window's rim, invalid every time; 2026-11-25)
        const made = this.filletTries(cut.shape, cut.pieces.map((edge) => ({ edge })), radius, approximation, smallest, arena, 1);
        if (made.out) {
          const raw = this.history(made.mk, { faces: cut.faces.keys, edges: cut.edges.keys, verts: cut.verts.keys }, made.out, arena);
          const rounded = exact ? this.exactRounds(cut.shape, made.out, made.mk, radius, arena) : made.out;
          const pieced = this.mergePieces(rounded, composeOrigins(raw, cut), cut, faces, arena);
          const whole = this.mergeEdgePieces(pieced.shape, pieced.faceOrigins, pieced.edgeFrom, faces, edges, verts, arena);
          // each step's body, once the next has replaced it, is let go (kept, they held what the next replaced: 816 MiB over 300 cut fillets)
          for (const s of new Set([made.out, rounded, pieced.shape])) if (s !== whole.shape) s.delete();
          fromCut = { shape: whole.shape, faceOrigins: whole.faceOrigins, tolerance: this.maxTolerance(whole.shape), log: [...this.exactRoundLog] };
          if (fromCut.tolerance <= CUT_FILLET_TOLERANCE) return { shape: this.put(fromCut.shape), faceOrigins: fromCut.faceOrigins };
          this.lastFilletCut = 'compared';
        } else this.lastFilletCut = 'fallback';
      }
      const made = this.filletTries(shape, picked, radius, approximation, smallest, arena);
      if (!made.out) {
        if (fromCut) { this.lastFilletCut = 'cut'; this.exactRoundLog = fromCut.log as typeof this.exactRoundLog; return { shape: this.put(fromCut.shape), faceOrigins: fromCut.faceOrigins }; }
        throw made.err;
      }
      const faceOrigins = this.history(made.mk, { faces: faces.keys, edges: edges.keys, verts: verts.keys }, made.out, arena);
      // the exact rounds keep every face where it was (same order, same count), so the history read off OCCT's body holds for theirs
      const final = exact && !(laws && laws.size > 0) ? this.exactRounds(shape, made.out, made.mk, radius, arena) : made.out;
      // the cut body's round is kept only where it is the tighter of the two
      if (fromCut && fromCut.tolerance < this.maxTolerance(final)) {
        this.lastFilletCut = 'cut';
        this.exactRoundLog = fromCut.log as typeof this.exactRoundLog;
        for (const s of new Set([made.out, final])) s.delete();
        return { shape: this.put(fromCut.shape), faceOrigins: fromCut.faceOrigins };
      }
      if (fromCut) { this.lastFilletCut = 'uncut tighter'; fromCut.shape.delete(); }
      if (final !== made.out) made.out.delete();
      return { shape: this.put(final), faceOrigins };
    } finally {
      cut?.faces.dispose();
      cut?.edges.dispose();
      cut?.verts.dispose();
      faces.dispose();
      edges.dispose();
      verts.dispose();
      arena.dispose();
    }
  }

  /**
   * How the last `fillet` went with ADR 0265's cut (for tests and diagnosis): nothing to cut; kept the cut body's round; the cut body got no round and the
   * uncut one was made ('fallback'); the cut body's round was looser than CUT_FILLET_TOLERANCE and the uncut one, also made, was tighter ('uncut tighter').
   */
  lastFilletCut: 'none' | 'cut' | 'compared' | 'fallback' | 'uncut tighter' = 'none';

  /** Whether the last fillet made on a cut body put the pieces of its faces back together (`mergePieces`), and if not, why. */
  lastFilletMerge = 'none';

  /**
   * OCCT's fillet of `picked` on `shape`, its three fillet shapes in turn, with the checks every fillet result has to pass (BRepCheck, the tolerance gate
   * of ADR 0214). `out` is null when none came through, and `err` then says why the last one failed.
   */
  private filletTries(shape: TopoDS_Shape, picked: { edge: TopoDS_Shape; law?: { t: number; r: number }[] }[], radius: number, approximation: number | undefined, smallest: number, arena: Arena, shapes = 3): { out: TopoDS_Shape | null; mk: any; err: any } {
    const oc = this.oc;
    let lastErr: any = null;
    for (const filletShape of [oc.ChFi3d_FilletShape.ChFi3d_Rational, oc.ChFi3d_FilletShape.ChFi3d_QuasiAngular, oc.ChFi3d_FilletShape.ChFi3d_Polynomial].slice(0, shapes)) {
      try {
        const mk = arena.own(new oc.BRepFilletAPI_MakeFillet(shape, filletShape));
        if (approximation !== undefined) {
          if (!(approximation > 0 && Number.isFinite(approximation))) throw new KernelError(t('kernel.opFailed', { label: t('feature.fillet') }));
          // angular, spine, 2D, 3D approximation, 2D approximation and sag tolerances: the 3D ones at what is asked, the others in the same proportion
          // to it as OCCT's defaults are to its 1e-4
          mk.SetParams(1e-2, approximation, approximation / 10, approximation, approximation / 10, approximation / 10);
        }
        for (const { edge, law } of picked) {
          if (law && law.length > 0) mk.Add(this.radiusLaw(law, edge, arena), arena.own(oc.TopoDS.Edge(edge)));
          else mk.Add(radius, arena.own(oc.TopoDS.Edge(edge)));
        }
        const built = this.build(mk, t('feature.fillet'), arena);
        // A fillet OCCT reports as done may still be a body that fails BRepCheck — common on the wavy edges of knurls and threads, where three fillet
        // shapes are tried and the last one comes back "done" but corrupt. Refuse it here: handing a body that fails BRepCheck to whatever runs next is
        // what produces the downstream WASM crashes (AGENTS.md §3.5); a clear refusal is the honest outcome.
        if (!this.valid(built)) throw new KernelError(t('feature.filletInvalid'));
        // BRepCheck says nothing of how far apart the things an edge joins are allowed to be: a fillet that ends where it meets an edge of another feature at
        // exactly the same place can come back with an edge of tolerance 18 mm on a 20 mm part, "valid", and meshing then leaves holes in the fillet (ADR 0214)
        const tolerance = this.maxTolerance(built);
        if (tolerance > FILLET_TOLERANCE_RATIO * smallest) {
          // The other fillet shapes are not tried: of 189 fillets of the test suite refused here on the first shape, the other two were refused here
          // too every time (none came through), and each can take as long as the first — 75 s apiece on rolling-ball fuzz seed 46's rebuilt edge
          // (2026-11-24). A shape that fails to build or fails BRepCheck is still followed by the next: that rescued 8 of the suite's fillets.
          return { out: null, mk: null, err: new KernelError(t('feature.filletTolerance', { tolerance: tolerance.toPrecision(3), radius: String(+smallest.toPrecision(6)) })) };
        }
        return { out: built, mk, err: null };
      } catch (err) {
        rethrowTrap(err);
        lastErr = err;
      }
    }
    return { out: null, mk: null, err: lastErr };
  }

  /**
   * ADR 0265 §3.5: the pieces the cut made of a face, put back together after the fillet. A piece of a B-spline surface cut at its knots keeps the
   * surface's parameters, so each piece is put back on the uncut face's own surface (its edges' pcurves moved over with it), and the pieces become one
   * face on that surface, bounded by their outer edges. The face is then the face it was before the fillet — its name, and what recognition reads of
   * it (a drafted spline wall in pieces was recognized as freeform faces; drafted-spline rounds fuzz seeds 33, 35, 39, 2026-11-25). ShapeUpgrade_
   * UnifySameDomain cannot do it: the pieces are different surfaces, and put on one, it rebuilt the boundary off the face (a wall 0.036 mm² short).
   * The edges the cut made along the face's boundary stay in pieces. Where the result fails BRepCheck, the pieces are kept as they were.
   */
  private mergePieces(shape: TopoDS_Shape, faceOrigins: FaceOrigin[][], cut: FilletCut, uncut: ShapeIndex, arena: Arena): { shape: TopoDS_Shape; faceOrigins: FaceOrigin[][]; edgeFrom: (e: TopoDS_Shape) => number } {
    const oc = this.oc as any;
    const FWD = oc.TopAbs_Orientation.TopAbs_FORWARD;
    // the uncut edge an edge of the result is a piece of: the cut's own edges, which the fillet left as they were
    const direct = (e: TopoDS_Shape) => { const j = cut.edges.indexOf(e); return j >= 0 ? (cut.edgeFrom[j] ?? -1) : -1; };
    const kept = () => ({ shape, faceOrigins, edgeFrom: direct });
    const outF = ShapeIndex.of(this.oc, shape, T.FACE, arena);
    try {
      // the output faces that are pieces of one uncut face the cut split, by that face
      const split = new Set(cut.faceFrom.filter((i, k) => cut.faceFrom.indexOf(i) !== k));
      const groups = new Map<number, number[]>();
      faceOrigins.forEach((list, j) => {
        if (list.length !== 1) return;
        const o = list[0]!;
        if (!('kind' in o) || o.kind !== 'face' || o.rel !== 'modified' || !split.has(o.index)) return;
        groups.set(o.index, [...(groups.get(o.index) ?? []), j]);
      });
      const todo = [...groups].filter(([, js]) => js.length > 1);
      if (todo.length === 0) { this.lastFilletMerge = 'none'; return kept(); }
      const copy = arena.own(new oc.BRepBuilderAPI_Copy(shape, true, false));
      const work: TopoDS_Shape = arena.own(copy.Shape());
      const workF = ShapeIndex.of(this.oc, work, T.FACE, arena);
      const B = arena.own(new oc.BRep_Builder());
      const loc = arena.own(new oc.TopLoc_Location());
      const rs = arena.own(new oc.BRepTools_ReShape());
      const list = (s: TopoDS_Shape, kind: string): any[] => { const out: any[] = []; for (const ex = arena.own(new oc.TopExp_Explorer(s, oc.TopAbs_ShapeEnum[kind], oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) out.push(arena.own(ex.Current())); return out; };
      const mergedAs = new Map<number, number>();
      try {
        for (const [i, js] of todo) {
          // the copy keeps the faces in the same order
          const pieces = js.map((j) => arena.own(oc.TopoDS.Face(workF.keys[j])));
          const surface = arena.own(oc.BRep_Tool.Surface(arena.own(oc.TopoDS.Face(uncut.keys[i]))));
          for (const F of pieces) {
            const pcs = list(F, 'TopAbs_EDGE').map((e) => {
              const E = arena.own(oc.TopoDS.Edge(e));
              const seam = oc.BRep_Tool.IsClosed(E, F);
              const c1 = arena.own(arena.own(new oc.BRepAdaptor_Curve2d(E, F)).Curve());
              const c2 = seam ? arena.own(arena.own(new oc.BRepAdaptor_Curve2d(arena.own(oc.TopoDS.Edge(E.Reversed())), F)).Curve()) : null;
              return { E, c1, c2, tol: oc.BRep_Tool.Tolerance(E) };
            });
            B.UpdateFace(F, surface, loc, oc.BRep_Tool.Tolerance(F));
            for (const p of pcs) { if (p.c2) B.UpdateEdge(p.E, p.c1, p.c2, F, p.tol); else B.UpdateEdge(p.E, p.c1, F, p.tol); }
          }
          // the outer edges (those of one piece only) as they are, in wires joined end to start: BRepBuilderAPI_MakeWire copies an edge it joins
          // where it sees fit, and a copy is no longer the edge the next face shares (the body failed BRepCheck: drafted-spline rounds seed 33)
          const all = pieces.flatMap((F) => list(F.Oriented(FWD), 'TopAbs_EDGE'));
          const left = all.filter((e) => all.filter((x) => x.IsSame(e)).length === 1);
          const end = (e: any, last: boolean) => arena.own(last ? oc.TopExp.LastVertex(oc.TopoDS.Edge(e), true) : oc.TopExp.FirstVertex(oc.TopoDS.Edge(e), true));
          const face = arena.own(new oc.TopoDS_Face());
          B.MakeFace(face, surface, loc, oc.BRep_Tool.Tolerance(pieces[0]));
          while (left.length) {
            const wire = arena.own(new oc.TopoDS_Wire());
            B.MakeWire(wire);
            const first = left.shift();
            B.Add(wire, first);
            const start = end(first, false);
            let tail = end(first, true);
            while (!tail.IsSame(start)) {
              const at = left.findIndex((e) => end(e, false).IsSame(tail));
              if (at < 0) throw new Error('pieces: their outer edges do not close');
              const [e] = left.splice(at, 1);
              B.Add(wire, e);
              tail = end(e, true);
            }
            wire.Closed(true);
            B.Add(face, wire);
          }
          rs.Replace(pieces[0], arena.own(face.Oriented(pieces[0].Orientation())));
          for (const F of pieces.slice(1)) rs.Remove(F);
          mergedAs.set(i, js[0]!);
        }
      } catch (e) {
        rethrowTrap(e);
        this.lastFilletMerge = `kept: ${String((e as any)?.message ?? e)}`;
        return kept();
      }
      const merged: TopoDS_Shape = rs.Apply(work, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
      if (!this.valid(merged)) { merged.delete(); this.lastFilletMerge = 'kept: BRepCheck'; return kept(); }
      // each face of the merged body: a face of the copy it still is, or the face its pieces became
      const mf = ShapeIndex.of(this.oc, merged, T.FACE, arena);
      const origins = mf.keys.map((f) => {
        const j = workF.indexOf(f);
        if (j >= 0) return faceOrigins[j]!;
        const i = [...mergedAs].find(([, j0]) => { const v = rs.Value(workF.keys[j0]); const same = v.IsSame(f); v.delete(); return same; })?.[0];
        return i === undefined ? [] : [{ rel: 'modified', kind: 'face', index: i } as FaceOrigin];
      });
      mf.dispose();
      workF.dispose();
      if (origins.some((l) => l.length === 0)) { merged.delete(); this.lastFilletMerge = 'kept: history'; return kept(); }
      this.lastFilletMerge = 'merged';
      // the copy's image of each of the cut's edges the fillet left
      const re = ShapeIndex.of(this.oc, shape, T.EDGE, arena);
      const images = re.keys.map((k) => { const m = this.list(copy.Modified(k)); for (const x of m) arena.own(x); return { img: m[0] ?? null, from: direct(k) }; });
      re.dispose();
      return { shape: merged, faceOrigins: origins, edgeFrom: (e) => images.find((x) => x.img !== null && x.img.IsSame(e))?.from ?? -1 };
    } finally {
      outF.dispose();
    }
  }

  /**
   * ADR 0265: the pieces the cut made of an edge, put back together after the fillet where the fillet left them: at a vertex the cut made, where two
   * edges between the same two faces meet that are pieces of one edge of the uncut body, the two become one edge on that edge's own curve, with its
   * pcurves on the faces (the cut keeps the parameters of a curve it splits, as of a surface). The cut left the edge along a spline wall in as many
   * pieces as the spline has knots, and recognition's rebuild did not find a round's edge across them (drafted-spline rounds seeds 35 and 39,
   * 2026-11-25); their names were `#k` too. Where a chain's faces are not on the uncut edge's own surfaces, or a plane, the chain is left as it is;
   * where the result fails BRepCheck, all of them are.
   */
  private mergeEdgePieces(shape: TopoDS_Shape, faceOrigins: FaceOrigin[][], edgeFrom: (e: TopoDS_Shape) => number, uncutFaces: ShapeIndex, uncutEdges: ShapeIndex, uncutVerts: ShapeIndex, arena: Arena): { shape: TopoDS_Shape; faceOrigins: FaceOrigin[][] } {
    const oc = this.oc as any;
    const FWD = oc.TopAbs_Orientation.TopAbs_FORWARD, REV = oc.TopAbs_Orientation.TopAbs_REVERSED;
    const S = oc.GeomAbs_SurfaceType;
    const sf = ShapeIndex.of(this.oc, shape, T.FACE, arena);
    const se = ShapeIndex.of(this.oc, shape, T.EDGE, arena);
    const sv = ShapeIndex.of(this.oc, shape, T.VERTEX, arena);
    const list = (s: TopoDS_Shape, kind: string): any[] => { const out: any[] = []; for (const ex = arena.own(new oc.TopExp_Explorer(s, oc.TopAbs_ShapeEnum[kind], oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) out.push(arena.own(ex.Current())); return out; };
    try {
      const facesOfEdge = se.keys.map((e) => sf.keys.flatMap((f, i) => (list(f, 'TopAbs_EDGE').some((x) => x.IsSame(e)) ? [i] : [])));
      const edgesOfVert = sv.keys.map((v) => se.keys.flatMap((e, i) => (list(e, 'TopAbs_VERTEX').some((x) => x.IsSame(v)) ? [i] : [])));
      // the uncut edge each edge is a piece of (an edge the fillet changed is no longer the cut's)
      const from = se.keys.map((e) => edgeFrom(e));
      const parent = se.keys.map((_, i) => i);
      const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
      sv.keys.forEach((v, k) => {
        if (uncutVerts.indexOf(v) >= 0) return;
        const es = edgesOfVert[k]!;
        if (es.length !== 2) return;
        const [a, b] = es as [number, number];
        if (from[a]! < 0 || from[a] !== from[b]) return;
        const fa = facesOfEdge[a]!, fb = facesOfEdge[b]!;
        if (fa.length !== 2 || fb.length !== 2 || !fa.every((f) => fb.includes(f))) return;
        parent[find(a)] = find(b);
      });
      const chains = new Map<number, number[]>();
      se.keys.forEach((_, i) => { const r = find(i); chains.set(r, [...(chains.get(r) ?? []), i]); });
      const todo = [...chains.values()].filter((c) => c.length > 1);
      if (todo.length === 0) return { shape, faceOrigins };
      const B = arena.own(new oc.BRep_Builder());
      const rs = arena.own(new oc.BRepTools_ReShape());
      let merged = 0;
      for (const chain of todo) {
        const orig = arena.own(oc.TopoDS.Edge(uncutEdges.keys[from[chain[0]!]!]));
        const fs = facesOfEdge[chain[0]!]!.map((i) => arena.own(oc.TopoDS.Face(sf.keys[i])));
        // each face: on the uncut edge's own surface (its pcurve there holds), or a plane (one is made)
        const origFaces = uncutFaces.keys.filter((f) => list(f, 'TopAbs_EDGE').some((x) => x.IsSame(orig))).map((f) => arena.own(oc.TopoDS.Face(f)));
        const crv = oc.BRep_Tool.Curve(orig, 0, 0);
        const curve = arena.own(crv.returnValue ?? crv);
        const at = (t2: number): number[] => { const p = arena.own(curve.Value(t2)); return [p.X(), p.Y(), p.Z()]; };
        const dist = (a: number[], b: number[]) => Math.hypot(a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!);
        const r0 = oc.BRep_Tool.Range(orig, 0, 0);
        const [t0, t1] = [r0.First ?? r0[0], r0.Last ?? r0[1]] as [number, number];
        const pcFor = fs.map((F) => {
          // the uncut edge's pcurve on a face it bounded, where it lies on this face's surface too (the same surface, or one parametrized as it)
          const ad = arena.own(new oc.BRepAdaptor_Surface(F, false));
          for (const g of origFaces) {
            const pc = arena.own(arena.own(new oc.BRepAdaptor_Curve2d(orig, g)).Curve());
            const fits = [0, 0.25, 0.5, 0.75, 1].every((q) => { const t2 = t0 + (t1 - t0) * q; const uv = arena.own(pc.Value(t2)); const p = arena.own(ad.Value(uv.X(), uv.Y())); return dist([p.X(), p.Y(), p.Z()], at(t2)) <= 10 * Math.max(1e-7, oc.BRep_Tool.Tolerance(orig)); });
            if (fits) return { F, pc };
          }
          return ad.GetType() === S.GeomAbs_Plane ? { F, pc: null } : null;
        });
        if (pcFor.some((x) => !x)) continue;
        // the chain's ends (vertices of one piece only) and its range on the uncut edge's curve
        const pieceEdges = chain.map((i) => arena.own(oc.TopoDS.Edge(se.keys[i])));
        const ends = sv.keys.filter((v, k) => edgesOfVert[k]!.filter((e) => chain.includes(e)).length === 1);
        if (ends.length !== 2) continue;
        const ranges = pieceEdges.map((E) => { const r = oc.BRep_Tool.Range(E, 0, 0); return [r.First ?? r[0], r.Last ?? r[1]] as [number, number]; });
        const lo = Math.min(...ranges.map((r) => r[0])), hi = Math.max(...ranges.map((r) => r[1]));
        const pt = (v: any): number[] => { const p = arena.own(oc.BRep_Tool.Pnt(oc.TopoDS.Vertex(v))); return [p.X(), p.Y(), p.Z()]; };
        const [v0, v1] = dist(pt(ends[0]), at(lo)) <= dist(pt(ends[1]), at(lo)) ? [ends[0]!, ends[1]!] : [ends[1]!, ends[0]!];
        const tol = Math.max(...pieceEdges.map((E) => oc.BRep_Tool.Tolerance(E)));
        const E = arena.own(new oc.TopoDS_Edge());
        B.MakeEdge(E, curve, tol);
        B.Add(E, arena.own(v0.Oriented(FWD)));
        B.Add(E, arena.own(v1.Oriented(REV)));
        B.Range(E, lo, hi);
        for (const p of pcFor) {
          if (p!.pc) B.UpdateEdge(E, p!.pc, p!.F, tol);
          else oc.BRepLib.BuildPCurveForEdgeOnPlane(E, p!.F);
        }
        oc.BRepLib.SameParameter(E, tol);
        // a piece is the uncut curve run the same way (FORWARD), and so is the new edge
        rs.Replace(arena.own(pieceEdges[0]!.Oriented(FWD)), E);
        for (const P of pieceEdges.slice(1)) rs.Remove(P);
        merged++;
      }
      if (merged === 0) return { shape, faceOrigins };
      const out: TopoDS_Shape = rs.Apply(shape, oc.TopAbs_ShapeEnum.TopAbs_SHAPE);
      if (!this.valid(out)) { out.delete(); this.lastFilletMerge += ', edges kept: BRepCheck'; return { shape, faceOrigins }; }
      // the faces are those of the shape, rebuilt where an edge of theirs was replaced
      const of = ShapeIndex.of(this.oc, out, T.FACE, arena);
      const origins = of.keys.map((f) => { const i = sf.keys.findIndex((g) => { const v = rs.Value(g); const same = v.IsSame(f); v.delete(); return same; }); return i >= 0 ? faceOrigins[i]! : []; });
      of.dispose();
      if (origins.some((l) => l.length === 0)) { out.delete(); this.lastFilletMerge += ', edges kept: history'; return { shape, faceOrigins }; }
      this.lastFilletMerge += `, ${merged} edges`;
      return { shape: out, faceOrigins: origins };
    } catch (e) {
      rethrowTrap(e);
      this.lastFilletMerge += `, edges kept: ${String((e as any)?.message ?? e)}`;
      return { shape, faceOrigins };
    } finally {
      sf.dispose();
      se.dispose();
      sv.dispose();
    }
  }

  /**
   * ADR 0265: `shape` cut at the joints below C2 of the faces on both sides of `filletEdges` (and of those edges), with ShapeUpgrade_ShapeDivideContinuity
   * (boundary, pcurve and surface criteria all C2), so OCCT's fillet does not run over a joint where the curvature jumps. A sketch spline is C1 at its
   * knots (ADR 0244), and OCCT's rolling ball across such a joint gave up with ChFiDS_Error after up to 75 s per fillet shape, where the same edge cut there
   * filleted in under 4 s (spikes/0265-fillet-c1-joints).
   *
   * Null where there is nothing to cut — every face beside the edges analytic and every edge a line or circle (the cut is not even tried), or the cut
   * leaves the faces and edges as they were — and where the cut body cannot be followed back to the uncut one face by face (its history is then not
   * to be trusted for naming). Faces the cut does not reach keep their own shape, so their names do not change.
   */
  private cutAtJoints(shape: TopoDS_Shape, filletEdges: TopoDS_Shape[], faces: ShapeIndex, edges: ShapeIndex, verts: ShapeIndex, arena: Arena): FilletCut | null {
    const oc = this.oc as any;
    const S = oc.GeomAbs_SurfaceType, C = oc.GeomAbs_CurveType;
    const ANALYTIC = [S.GeomAbs_Plane, S.GeomAbs_Cylinder, S.GeomAbs_Cone, S.GeomAbs_Sphere, S.GeomAbs_Torus];
    const beside = faces.keys.filter((f) => {
      for (const ex = arena.own(new oc.TopExp_Explorer(f, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) {
        const e = arena.own(ex.Current());
        if (filletEdges.some((x) => x.IsSame(e))) return true;
      }
      return false;
    });
    const freeform = beside.some((f) => { const ty = arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(f)), false)).GetType(); return !ANALYTIC.some((a) => a === ty); }) ||
      filletEdges.some((e) => { const ty = arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(e)))).GetType(); return ty !== C.GeomAbs_Line && ty !== C.GeomAbs_Circle; });
    if (!freeform) return null;
    const C2 = oc.GeomAbs_Shape.GeomAbs_C2;
    const div = arena.own(new oc.ShapeUpgrade_ShapeDivideContinuity());
    div.SetBoundaryCriterion(C2);
    div.SetPCurveCriterion(C2);
    div.SetSurfaceCriterion(C2);
    const ctx = arena.own(new oc.ShapeBuild_ReShape());
    div.SetContext(ctx);
    // face by face on one context: an edge cut for one face is cut in its other face too when the context is applied to the whole body
    for (const f of beside) {
      div.Init(f);
      div.Perform(false);
    }
    const cutShape: TopoDS_Shape = arena.own(ctx.Apply(shape, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    const cf = ShapeIndex.of(this.oc, cutShape, T.FACE, arena);
    const ce = ShapeIndex.of(this.oc, cutShape, T.EDGE, arena);
    const cv = ShapeIndex.of(this.oc, cutShape, T.VERTEX, arena);
    const drop = () => { cf.dispose(); ce.dispose(); cv.dispose(); return null; };
    if (cf.size === faces.size && ce.size === edges.size) return drop();
    // The analytic faces the cut changed BRepCheck'd (not the body, nor its B-spline pieces: BRepCheck of a new body or piece kept it alive, 93 MiB
    // over 300 cut fillets; none when the same body was checked 300 times, 2026-11-25). A cup's cylinder cut along a window's drafted spline came out
    // invalid every time (window-rounds fuzz 20: 40 of 48 such faces, in every one of its 24 fillets), and the fillet on it failed — after up to 24 s.
    if (cf.keys.some((f) => faces.indexOf(f) < 0 && ANALYTIC.some((a) => a === arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(f)), false)).GetType()) && !this.valid(f))) return drop();
    const history = arena.own(ctx.History());
    // where each shape of the uncut body went: the pieces the cut made of it, or itself where it was left alone
    const images = (s: TopoDS_Shape): TopoDS_Shape[] => { if (history.IsRemoved(s)) return []; const m = this.list(history.Modified(s)); for (const x of m) arena.own(x); return m.length > 0 ? m : [s]; };
    const from = (index: ShapeIndex, cutIndex: ShapeIndex): number[] => {
      const back = cutIndex.keys.map(() => -1);
      index.keys.forEach((s, i) => { for (const img of images(s)) { const j = cutIndex.indexOf(img); if (j >= 0) back[j] = i; } });
      return back;
    };
    const faceFrom = from(faces, cf), edgeFrom = from(edges, ce), vertFrom = from(verts, cv);
    // every face of the cut body has to be a piece of one of the uncut body's, or the names read off its history would be guesses
    if (faceFrom.some((i) => i < 0)) return drop();
    const pieces: TopoDS_Shape[] = [];
    for (const e of filletEdges) {
      const own = images(e).filter((img) => ce.indexOf(img) >= 0);
      if (own.length === 0) return drop();
      for (const p of own) if (!pieces.some((q) => q.IsSame(p))) pieces.push(p);
    }
    return { shape: cutShape, faces: cf, edges: ce, verts: cv, pieces, faceFrom, edgeFrom, vertFrom };
  }

  /** What became of each contour of the last fillet asked for exact rounds (for tests and diagnosis: exact, or why OCCT's round was kept). */
  exactRoundLog: { contour: number; outcome: string; detail?: string }[] = [];

  /** OCCT's B-spline rounds of `out` (made by `mk` from `original`) replaced by exact rolling balls, contour by contour; see `fillet`. */
  private exactRounds(original: TopoDS_Shape, out: TopoDS_Shape, mk: any, r: number, arena: Arena): TopoDS_Shape {
    const oc = this.oc as any;
    const FACE = oc.TopAbs_ShapeEnum.TopAbs_FACE, EDGE = oc.TopAbs_ShapeEnum.TopAbs_EDGE;
    const facesOf = (s: TopoDS_Shape): any[] => { const fs: any[] = []; for (const ex = arena.own(new oc.TopExp_Explorer(s, FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) fs.push(arena.own(oc.TopoDS.Face(arena.own(ex.Current())))); return fs; };
    const T2 = oc.GeomAbs_SurfaceType; const ANALYTIC = [T2.GeomAbs_Plane, T2.GeomAbs_Cylinder, T2.GeomAbs_Cone, T2.GeomAbs_Sphere, T2.GeomAbs_Torus];
    const analytic = (f: any) => { const t2 = arena.own(new oc.BRepAdaptor_Surface(f, false)).GetType(); return ANALYTIC.some((x) => x === t2); };
    let current = out;
    // the bodies made on the way, tried or built on: all but the one handed back go with the arena
    const bodies: TopoDS_Shape[] = [];
    const mine = <S extends TopoDS_Shape>(s: S): S => { bodies.push(s); return s; };
    const outFaces = facesOf(out);
    const log: { contour: number; outcome: string; detail?: string }[] = (this.exactRoundLog = []);
    for (let c = 1; c <= mk.NbContours(); c++) {
      const note = (outcome: string, detail?: string) => log.push({ contour: c, outcome, ...(detail ? { detail } : {}) });
      setRoundDeadline(performance.now() + EXACT_ROUND_MS);
      try {
        const chain: any[] = []; for (let j = 1; j <= mk.NbEdges(c); j++) chain.push(arena.own(mk.Edge(c, j)));
        // the round faces of this contour, as indices of the body's faces
        const roundIdx = [...new Set(chain.flatMap((e) => this.list(mk.Generated(e)).map((g) => arena.own(g)).map((g) => outFaces.findIndex((f) => f.IsSame(g))).filter((i) => i >= 0)))];
        if (roundIdx.length === 0 || roundIdx.every((i) => analytic(outFaces[i]))) { note('analytic'); continue; }
        const adj = (e: any) => facesOf(original).filter((f) => { for (const ex = arena.own(new oc.TopExp_Explorer(f, EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) if (arena.own(ex.Current()).IsSame(e)) return true; return false; });
        const same = (a: any[], b: any[]) => a.length === 2 && b.length === 2 && a.every((f) => b.some((g) => g.IsSame(f)));
        // the chain in stretches that roll on the same two faces: a wall can turn smoothly from one face to the next under the round (C2.11)
        const whole = chain.length > 1 ? inArena(arena, () => chainCurve(oc, chain)) : null;
        const ordered: any[] = whole ? whole.order.map((o: any) => o.e) : chain;
        const stretches: { edges: any[]; lo: number; hi: number; pair: any[] }[] = [];
        ordered.forEach((e, k) => { const pr = adj(e); const lo = whole ? whole.cum[k] : 0, hi = whole ? whole.cum[k + 1] : 0; const last = stretches[stretches.length - 1]; if (last && same(last.pair, pr)) { last.edges.push(e); last.hi = hi; } else stretches.push({ edges: [e], lo, hi, pair: pr }); });
        if (whole?.closedChain && stretches.length > 1 && same(stretches[0]!.pair, stretches[stretches.length - 1]!.pair)) { const f0 = stretches.shift()!; const l = stretches[stretches.length - 1]!; l.edges.push(...f0.edges); l.hi = f0.hi + whole.cum[whole.cum.length - 1]; }
        if (stretches.some((st) => st.pair.length !== 2)) { note('supports'); continue; }
        if (stretches.length > 1) note('stretches', String(stretches.length));
        const now = facesOf(current);
        type Plan = { roundIdx: number[]; supIdx: number[]; sharp: any; sgn: number; devOcct: number; area: number };
        const plans: Plan[] = []; let refused = false;
        // which round faces roll on which stretch: OCCT's history names several edges for one face, so it is read off the faces each touches
        const edgesOf = (f: any) => { const es: any[] = []; for (const ex = arena.own(new oc.TopExp_Explorer(f, EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) es.push(arena.own(ex.Current())); return es; };
        const touching = new Map(roundIdx.map((q) => { const es = edgesOf(outFaces[q]); return [q, outFaces.map((_, k) => k).filter((k) => k !== q && edgesOf(outFaces[k]).some((x) => es.some((y) => y.IsSame(x))))]; }));
        for (const st of stretches) {
          const supIdx = st.pair.map((f) => { if (mk.IsDeleted(f)) return -1; const m = this.list(mk.Modified(f)).map((g) => arena.own(g)); const img = m.length === 1 ? m[0] : m.length === 0 ? f : null; return img ? outFaces.findIndex((g) => g.IsSame(img)) : -1; });
          const rIdx = stretches.length === 1 ? roundIdx : roundIdx.filter((q) => supIdx.every((k) => touching.get(q)!.includes(k)));
          if (supIdx.some((q) => q < 0) || rIdx.length === 0) { note('support not kept'); refused = true; break; }
          // a stretch's own edges, run on past its ends along their own curves (not onto the next stretch's edges: the curvature changes there, and the sections
          // would bunch where it does)
          const sharp = stretches.length > 1 ? inArena(arena, () => chainCurve(oc, st.edges)) : whole ?? arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(chain[0]))));
          const supF = supIdx.map((q) => now[q]); const rounds = rIdx.map((q) => now[q]);
          const sup = supF.map((f) => {
            const support = supportOf(oc, f);
            arena.own({ delete: support.release });
            return support;
          });
          // which side of the supports the ball is on, read off OCCT's round (within 1e-3 of the ball)
          let sgn = 1;
          { const ad = arena.own(new oc.BRepAdaptor_Surface(rounds[0], true)); const d = ad.EvalD1((ad.FirstUParameter() + ad.LastUParameter()) / 2, (ad.FirstVParameter() + ad.LastVParameter()) / 2);
            for (const o of [d.Point, d.D1U, d.D1V]) arena.own(o);
            const p = [d.Point.X(), d.Point.Y(), d.Point.Z()]; const du = [d.D1U.X(), d.D1U.Y(), d.D1U.Z()], dv = [d.D1V.X(), d.D1V.Y(), d.D1V.Z()];
            const n = [du[1]! * dv[2]! - du[2]! * dv[1]!, du[2]! * dv[0]! - du[0]! * dv[2]!, du[0]! * dv[1]! - du[1]! * dv[0]!]; const ln = Math.hypot(n[0]!, n[1]!, n[2]!);
            let best = Infinity, center: number[] = p;
            for (const sg of [1, -1]) { const q = p.map((x, k) => x + (sg * r * n[k]!) / ln); const m = Math.max(...sup.map((S) => Math.abs(S.dist(q as any) - r))); if (m < best) { best = m; center = q; } }
            if (!(best < 1e-2 * r)) { for (const S of sup) S.release(); note('no ball', `best ${best.toExponential(2)} rounds ${rIdx} sup ${supIdx} at ${p.map((x) => x.toFixed(3))}`); refused = true; break; }
            const uv = sup[0]!.proj(center as any); const ev = sup[0]!.ev(uv[0], uv[1]); sgn = (center[0]! - ev.p[0]) * ev.n[0] + (center[1]! - ev.p[1]) * ev.n[1] + (center[2]! - ev.p[2]) * ev.n[2] > 0 ? 1 : -1; }
          const devOcct = rIdx.every((q) => analytic(outFaces[q])) ? 0 : Math.max(...rounds.map((f) => deviation(oc, f, sup, r, 12)));
          const area = rounds.reduce((a2, f) => { const g = arena.own(new oc.GProp_GProps()); oc.BRepGProp.SurfaceProperties(f, g, false, false); return a2 + g.Mass(); }, 0);
          for (const S of sup) S.release();
          plans.push({ roundIdx: rIdx, supIdx, sharp, sgn, devOcct, area });
        }
        if (refused) continue;
        const allRounds = plans.flatMap((pl) => pl.roundIdx);
        if (new Set(allRounds).size !== allRounds.length) { note('a round face on two stretches'); continue; }
        if (allRounds.length !== roundIdx.length) { note('a round face on no stretch'); continue; }
        // OCCT's round is already the ball (to within what a recognized round must meet) where it is an analytic surface or within 1e-9
        const todo = plans.filter((pl) => pl.devOcct > 1e-9);
        if (todo.length === 0) { note('occt exact'); continue; }
        const v0 = this.volumeOf(current, arena);
        const allowed = todo.reduce((a2, pl) => a2 + 4 * pl.devOcct * pl.area, 0) + 1e-9 * Math.abs(v0);
        for (const seamSwap of [true, false]) {
          // exactify edits the vertices and edges it shares with the rest of the body in place: each try works on its own copy, so a refused one leaves
          // `current` (and OCCT's body) as they were. The stretches of one chain go in turn on the same copy, and stand or fall together.
          let work = mine(arena.own(new oc.BRepBuilderAPI_Copy(current, true, false)).Shape());
          let res: any = null; const infos: any[] = [];
          try {
            for (const pl of todo) {
              const wf = facesOf(work); if (wf.length !== now.length) throw new Error('face count');
              const wRounds = pl.roundIdx.map((q) => wf[q]), wSup = pl.supIdx.map((q) => wf[q]);
              const others = allRounds.filter((q) => !pl.roundIdx.includes(q)).map((q) => wf[q]);
              res = inArena(arena, () => exactify(oc, work, wRounds.length > 1 ? wRounds : wRounds[0], wSup, pl.sharp, r, pl.sgn, seamSwap, original, others));
              work = mine(res.shape); infos.push(res.info);
            }
          } catch (e) { rethrowTrap(e); note('threw', this.errorText(e)); break; }
          res.info = Object.fromEntries(['clamped', 'vertexTol', 'endGap', 'pcurveRemade', 'pjointGap', 'endCorners'].map((k) => [k, infos.flatMap((x) => x[k] ?? [])]));
          res.info.sections = infos.map((x) => x.sections).join('+');
          if (!arena.own(new oc.BRepCheck_Analyzer(res.shape, true, false, false)).IsValid()) { note('invalid', `seamSwap=${seamSwap}`); continue; }
          if (facesOf(res.shape).length !== now.length) { note('face count'); break; }
          // the body may move only by what OCCT's rounds were off the ball (and the integration's own error)
          const v1 = this.volumeOf(res.shape, arena);
          if (Math.abs(v1 - v0) > allowed) { note('volume', `${v1 - v0} > ${allowed}`); break; }
          current = res.shape; const mx = (a?: number[]) => (a && a.length ? Math.max(...a).toExponential(1) : '-'); note('exact', `dev ${Math.max(...todo.map((pl) => pl.devOcct)).toExponential(2)} sections ${res.info.sections} clamped ${mx(res.info.clamped)} vtol ${mx(res.info.vertexTol)} endGap ${mx(res.info.endGap)} pcRemade ${mx(res.info.pcurveRemade)} pjoint ${mx(res.info.pjointGap)}`);
          break;
        }
      } catch (e) {
        rethrowTrap(e); note('threw', this.errorText(e));
      } finally {
        setRoundDeadline(Infinity);
      }
    }
    for (const s of bodies) if (s !== current) arena.own(s);
    return current;
  }

  private volumeOf(s: TopoDS_Shape, arena: Arena): number {
    const oc = this.oc as any; const g = arena.own(new oc.GProp_GProps()); oc.BRepGProp.VolumeProperties(s, g, 1e-9, false, false); return g.Mass();
  }

  /** The parameters on an edge that the positions t = 0 and t = 1 of a radius law stand for (ADR 0167); `first` and `last` are the edge's own range. */
  private lawEnds(edge: TopoDS_Shape, first: number, last: number, arena: Arena): [number, number] {
    const oc = this.oc;
    const e = arena.own(oc.TopoDS.Edge(edge));
    // the two ends of the edge, each with the parameter its own vertex has on the edge
    const ends: { p: Vec3; u: number }[] = [];
    for (const ex = arena.own(new oc.TopExp_Explorer(edge, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) {
      const v = arena.own(oc.TopoDS.Vertex(arena.own(ex.Current())));
      ends.push({ p: this.xyz(arena.own(oc.BRep_Tool.Pnt(v))), u: oc.BRep_Tool.Parameter(v, e) });
    }
    // the fraction the caller wrote runs from the smaller-coordinate end; a closed edge has none, so it runs with its own parameter
    if (ends.length >= 2) {
      const sorted = [...ends].sort((a, b) => a.p[0] - b.p[0] || a.p[1] - b.p[1] || a.p[2] - b.p[2]);
      const apart = Math.hypot(sorted[1]!.p[0] - sorted[0]!.p[0], sorted[1]!.p[1] - sorted[0]!.p[1], sorted[1]!.p[2] - sorted[0]!.p[2]);
      if (apart > 1e-9) return [sorted[0]!.u, sorted[1]!.u];
    }
    return [first, last];
  }

  /**
   * The radius evolution OCCT interpolates along one edge (C5.2, ADR 0167): a law that is straight between two control points, so the radius at the
   * points the caller gave is exactly the one it asked for, and nowhere else is it anything but a straight line away from them.
   *
   * Three decisions are not the caller's to make and cannot be left to OCCT:
   * - OCCT fills its laws smoothly, and a smooth fill through two far-apart points is not the straight line between them: a law of two points comes
   *   out as a gentle S (the radius at the middle of the edge is right, at the quarters a few percent off), a law of three overshoots at the kinks.
   *   Sampling every stretch finely enough makes that fill coincide with the straight line to within a few hundredths of a millimetre; the samples
   *   sit at the caller's own points as well, so those stay exact.
   * - which end of the edge the fraction 0 is measured from. An edge's parameter direction depends on how the wire it sits in happens to be oriented,
   *   and that is allowed to turn around between two builds of the same history; the fraction is anchored to the end with the smaller coordinates
   *   (x first, then y, then z) instead — a rule the two ends of an edge never disagree about. An edge whose ends meet (a closed one) has no such end,
   *   and keeps the parameter direction of its own curve.
   * - the array's positions are the fraction of the edge (0 at one end, 1 at the other), not the parameter of the edge's curve.
   */
  private radiusLaw(points: { t: number; r: number }[], edge: TopoDS_Shape, arena: Arena): NCollection_Array1_gp_Pnt2d {
    const oc = this.oc;
    const e = arena.own(oc.TopoDS.Edge(edge));
    if (oc.BRep_Tool.Degenerated(e)) throw new KernelError(t('kernel.edgeDegenerated'));
    const curve = arena.own(new oc.BRepAdaptor_Curve(e));
    const first = curve.FirstParameter();
    const span = curve.LastParameter() - first;
    if (!(span > 0)) throw new KernelError(t('kernel.edgeZeroLength'));
    const [u0, u1] = this.lawEnds(edge, first, first + span, arena);
    const stops = [...points].sort((a, b) => a.t - b.t);
    const frac = (t: number) => (u0 + t * (u1 - u0) - first) / span; // the fraction of the edge, from the end the caller counts from
    // the samples of the polyline through the stops, each stretch cut into LAW_STRETCH_SAMPLES pieces
    const samples: { x: number; r: number }[] = [];
    for (let s = 0; s < stops.length - 1; s++) {
      const a = stops[s]!;
      const b = stops[s + 1]!;
      for (let i = 0; i < LAW_STRETCH_SAMPLES; i++) {
        const f = i / LAW_STRETCH_SAMPLES;
        samples.push({ x: frac(a.t + (b.t - a.t) * f), r: a.r + (b.r - a.r) * f });
      }
    }
    samples.push({ x: frac(stops[stops.length - 1]!.t), r: stops[stops.length - 1]!.r });
    samples.sort((a, b) => a.x - b.x); // the fraction may run either way along the edge's parameter; OCCT takes it increasing
    const array = arena.own(new oc.NCollection_Array1_gp_Pnt2d(1, samples.length));
    samples.forEach((s, i) => array.SetValue(i + 1, arena.own(new oc.gp_Pnt2d(s.x, s.r))));
    return array;
  }

  /**
   * A full round fillet (完整圓角, F-3): the flat `center` face between two parallel flat sides is replaced by half a cylinder, tangent to both sides and to the
   * plane the face was in, so its radius is half the distance between the sides. Two fillets of that radius cannot do it (OCCT fails when they take the whole
   * face, ADR 0097); the strip over the half cylinder is cut away instead, which is exact. The center face has to be a rectangle (the volume that went is checked
   * against the half cylinder's, and a face that is not one, or sides that are lower than the radius, make it fail with that said). The new face takes the
   * origin of the center face it replaces.
   */
  fullRound(target: ShapeId, centerFace: number, side1: number[], side2: number[]): OpResult {
    const topo = this.topology(target);
    const plane = (i: number) => {
      const f = topo.faces[i];
      if (!f) throw new KernelError(t('edit.faceOutOfRange', { index: i }));
      if (f.surface !== 'plane' || !f.normal) throw new KernelError(t('kernel.fullRoundSides'));
      return { n: f.normal, c: f.center, area: f.area };
    };
    const [dotp, sub3] = [(a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]]];
    const center = plane(centerFace);
    const groups = [side1, side2].map((g) => g.map(plane));
    const firsts = groups.map((g) => g[0]!);
    // the faces of a side lie in one plane
    for (const g of groups) for (const f of g) if (dotp(f.n, g[0]!.n) < 1 - 1e-9 || Math.abs(dotp(sub3(f.c, g[0]!.c), g[0]!.n)) > 1e-6) throw new KernelError(t('kernel.fullRoundSides'));
    const [a, b] = firsts as [typeof center, typeof center];
    if (dotp(a.n, b.n) > -1 + 1e-9 || Math.abs(dotp(a.n, center.n)) > 1e-9) throw new KernelError(t('kernel.fullRoundSides'));
    // the center face meets a face of each side
    const meets = (g: number[]) => topo.edges.some((e) => e.faces.includes(centerFace) && e.faces.some((f) => g.includes(f)));
    if (!meets(side1) || !meets(side2)) throw new KernelError(t('kernel.fullRoundNotAdjacent'));
    const w = Math.abs(dotp(sub3(b.c, a.c), a.n));
    const r = w / 2;
    const nC = center.n;
    const s: Vec3 = [-a.n[0], -a.n[1], -a.n[2]];
    const along = (v: Vec3): Vec3 => [s[1] * v[2] - s[2] * v[1], s[2] * v[0] - s[0] * v[2], s[0] * v[1] - s[1] * v[0]];
    const u = along(nC); // s × nC: the way the edges of the face run
    const box = this.bounds(target);
    const corners: Vec3[] = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => [k & 1 ? box.max[0] : box.min[0], k & 2 ? box.max[1] : box.min[1], k & 4 ? box.max[2] : box.min[2]]);
    const [lo, hi] = [Math.min(...corners.map((c) => dotp(c, u))), Math.max(...corners.map((c) => dotp(c, u)))];
    const margin = 1;
    // the origin of the profile: on the first side, r below the plane of the center face; and `margin` before the body along u
    const up = dotp(center.c, nC) - r - dotp(a.c, nC);
    const onSide: Vec3 = [a.c[0] + nC[0] * up, a.c[1] + nC[1] * up, a.c[2] + nC[2] * up];
    const shift = lo - margin - dotp(onSide, u);
    const origin: Vec3 = [onSide[0] + u[0] * shift, onSide[1] + u[1] * shift, onSide[2] + u[2] * shift];
    const H = r + margin;
    const profile: Region = {
      outer: [
        { kind: 'line', a: [0, 0], b: [0, H], source: 'l0' },
        { kind: 'line', a: [0, H], b: [w, H], source: 'l1' },
        { kind: 'line', a: [w, H], b: [w, 0], source: 'l2' },
        { kind: 'arc', c: [w / 2, 0], r, from: [w, 0], to: [0, 0], ccw: true, source: 'a0' },
      ],
      holes: [],
    };
    const length = hi - lo + 2 * margin;
    const tool = this.extrude({ origin, xDir: s, yDir: nC, normal: u }, [profile], [u[0] * length, u[1] * length, u[2] * length]);
    let result: OpResult;
    try {
      result = this.boolean('cut', target, tool.shape);
    } finally {
      this.release(tool.shape);
    }
    // the volume that went has to be the strip over the half cylinder, along the face: a face that is not a rectangle between the sides, or sides lower than r, are not
    const before = this.massProps(target).volume;
    const after = this.massProps(result.shape).volume;
    const expected = (w * r - (Math.PI * r * r) / 2) * (center.area / w);
    if (!(Math.abs(before - after - expected) <= 1e-6 * Math.max(1, expected))) {
      this.release(result.shape);
      throw new KernelError(t('kernel.fullRoundShape'));
    }
    // the origins that point at the tool's faces (after the target's) are the center face's: the new face is that face, rounded
    const n = topo.faces.length;
    const faceOrigins = result.faceOrigins.map((list) => {
      const own = list.filter((o) => 'kind' in o && o.kind === 'face' && 'index' in o && o.index < n && o.rel !== 'generated');
      return own.length > 0 ? own : [{ rel: 'modified', kind: 'face', index: centerFace } as FaceOrigin];
    });
    return { shape: result.shape, faceOrigins };
  }

  /**
   * Which of these edges the faces on both sides continue smoothly across (tangent continuity, fillet by face): a fillet's own seam, the edge between a
   * face and the round that meets it. The two faces' normals are compared at three places along the edge (the middle and near each end); an edge with
   * not exactly two faces (a seam, an edge of an open shell) is not smooth in this sense, the caller treats those by themselves.
   */
  /**
   * The corner the two faces of an edge make at its middle (ADR 0312): the point, and for each face the unit vector into it, square to the edge and tangent
   * to its surface there. Null for a seam, a free edge, or one whose faces continue smoothly into each other.
   */
  edgeCorner(target: ShapeId, edgeIndex: number): EdgeCorner | null {
    return this.edgeCorners(target, edgeIndex, [0.5])[0]!;
  }

  /** The same at several positions along an edge, counted as a radius law counts them (`lawEnds`): the control points of a variable fillet (ADR 0323). */
  edgeCorners(target: ShapeId, edgeIndex: number, positions: readonly number[]): (EdgeCorner | null)[] {
    const oc = this.oc;
    const info = this.topology(target).edges[edgeIndex];
    if (!info) throw new KernelError(t('kernel.edgeOutOfRange', { index: edgeIndex }));
    const sides = [...new Set(info.faces)];
    if (sides.length !== 2 || info.curve === 'degenerated' || this.smoothEdges(target, [edgeIndex])[0]) return positions.map(() => null);
    const arena = new Arena();
    const shape = this.get(target);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
    try {
      const curve = arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(edges.keys[edgeIndex]!))));
      const [u0, u1] = this.lawEnds(edges.keys[edgeIndex]!, curve.FirstParameter(), curve.LastParameter(), arena);
      return positions.map((position) => {
        const d = curve.EvalD1(u0 + position * (u1 - u0));
        const at = this.xyz(arena.own(d.Point)), along = this.xyz(arena.own(d.D1));
        const into = sides.map((side): Vec3 | null => {
          // the surface's own normal and the edge as the forward face has it: the face is then on the left of the edge
          const f = arena.own(oc.TopoDS.Face(arena.own(faces.keys[side]!.Oriented(oc.TopAbs_Orientation.TopAbs_FORWARD))));
          let sign = 0;
          for (const ex = arena.own(new oc.TopExp_Explorer(f, T.EDGE as never, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) {
            const e = arena.own(ex.Current());
            if (edges.indexOf(e) === edgeIndex) sign = e.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? -1 : 1;
          }
          const uv = oc.GeomLib_Tool.Parameters(arena.own(oc.BRep_Tool.Surface(f)), this.pnt(arena, at), 1e-3);
          if (!uv.returnValue || sign === 0) return null;
          const d1 = arena.own(new oc.BRepAdaptor_Surface(f, true)).EvalD1(uv.U, uv.V);
          arena.own(d1.Point);
          const c = cross3(cross3(this.xyz(arena.own(d1.D1U)), this.xyz(arena.own(d1.D1V))), along);
          const len = Math.hypot(...c);
          return len < 1e-12 ? null : [(sign * c[0]) / len, (sign * c[1]) / len, (sign * c[2]) / len];
        });
        return into[0] && into[1] ? { at, faces: [sides[0]!, sides[1]!], into: [into[0], into[1]] } : null;
      });
    } finally {
      faces.dispose();
      edges.dispose();
      arena.dispose();
    }
  }

  /**
   * Whether a face is a straight wall along `d`, whatever kind of surface carries it (an extrusion surface, or the B-spline a STEP file made of one): its normal is square to `d` everywhere it
   * was asked. Asked at 9 × 9 places within the face's own parameter range (ADR 0243).
   */
  faceRuledAlong(target: ShapeId, faceIndex: number, d: Vec3): boolean {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const face = ShapeIndex.of(oc, this.get(target), T.FACE, arena).keys[faceIndex];
      if (!face) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
      const ad = arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(face)), true));
      const [u0, u1, v0, v1] = [ad.FirstUParameter(), ad.LastUParameter(), ad.FirstVParameter(), ad.LastVParameter()];
      for (let i = 0; i < 9; i++) {
        for (let j = 0; j < 9; j++) {
          const d1 = ad.EvalD1(u0 + ((u1 - u0) * (i + 0.5)) / 9, v0 + ((v1 - v0) * (j + 0.5)) / 9);
          arena.own(d1.Point);
          const c = cross3(this.xyz(arena.own(d1.D1U)), this.xyz(arena.own(d1.D1V)));
          const len = Math.hypot(...c);
          if (len > 1e-12 && Math.abs(c[0] * d[0] + c[1] * d[1] + c[2] * d[2]) / len > 1e-6) return false;
        }
      }
      return true;
    } finally {
      arena.dispose();
    }
  }

  smoothEdges(target: ShapeId, edgeIndices: number[]): boolean[] {
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(target);
    const topo = this.topology(target);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
    try {
      const normalAt = (face: TopoDS_Shape, p: Vec3): Vec3 | null => {
        const f = arena.own(oc.TopoDS.Face(face));
        const uv = oc.GeomLib_Tool.Parameters(arena.own(oc.BRep_Tool.Surface(f)), this.pnt(arena, p), 1e-3);
        if (!uv.returnValue) return null;
        const ad = arena.own(new oc.BRepAdaptor_Surface(f, true));
        const d1 = ad.EvalD1(uv.U, uv.V);
        const c = cross3(this.xyz(arena.own(d1.D1U)), this.xyz(arena.own(d1.D1V)));
        arena.own(d1.Point);
        const len = Math.hypot(...c);
        return len < 1e-12 ? null : [c[0] / len, c[1] / len, c[2] / len];
      };
      return edgeIndices.map((i) => {
        const info = topo.edges[i];
        const key = edges.keys[i];
        if (!info || !key) throw new KernelError(t('kernel.edgeOutOfRange', { index: i }));
        const sides = [...new Set(info.faces)];
        if (sides.length !== 2) return false;
        const ad = arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(key))));
        const [a, b] = [ad.FirstParameter(), ad.LastParameter()];
        return [0.5, 0.15, 0.85].every((k) => {
          const p = this.xyz(arena.own(ad.EvalD0(a + (b - a) * k)));
          const n1 = normalAt(faces.keys[sides[0]!]!, p);
          const n2 = normalAt(faces.keys[sides[1]!]!, p);
          return !!n1 && !!n2 && Math.abs(n1[0] * n2[0] + n1[1] * n2[1] + n1[2] * n2[2]) > 1 - 1e-6;
        });
      });
    } finally {
      faces.dispose();
      edges.dispose();
      arena.dispose();
    }
  }

  /** Native inner boundary wires, excluding the face's actual outer wire. */
  innerFaceLoops(target: ShapeId, faceIndex: number): number[][] {
    const oc = this.oc, arena = new Arena();
    const faces = ShapeIndex.of(oc, this.get(target), T.FACE, arena);
    const edges = ShapeIndex.of(oc, this.get(target), T.EDGE, arena);
    try {
      const key = faces.keys[faceIndex];
      if (!key) throw new KernelError(t('entrance.pick'));
      const face = arena.own(oc.TopoDS.Face(key));
      const outer = arena.own(oc.BRepTools.OuterWire(face));
      const loops: number[][] = [];
      const wires = arena.own(new oc.TopExp_Explorer(face, 'TopAbs_WIRE', 'TopAbs_SHAPE'));
      for (; wires.More(); wires.Next()) {
        const wire = arena.own(wires.Current());
        if (wire.IsSame(outer)) continue;
        const own = ShapeIndex.of(oc, wire, T.EDGE, arena);
        try { loops.push(own.keys.map(e => edges.indexOf(e))); } finally { own.dispose(); }
      }
      return loops;
    } finally { faces.dispose(); edges.dispose(); arena.dispose(); }
  }

  /** Exact native distance to a planar rim; used to seed, never infer a thread standard. */
  distanceToEdges(target: ShapeId, indices: number[], point: Vec3): number {
    const oc = this.oc, arena = new Arena();
    const edges = ShapeIndex.of(oc, this.get(target), T.EDGE, arena);
    try {
      if (!indices.length || !point.every(Number.isFinite)) throw new KernelError(t('entrance.pick'));
      const compound = arena.own(new oc.TopoDS_Compound());
      const builder = arena.own(new oc.BRep_Builder()); builder.MakeCompound(compound);
      for (const i of indices) {
        const edge = edges.keys[i]; if (!edge) throw new KernelError(t('entrance.pick'));
        builder.Add(compound, edge);
      }
      const vertex = arena.own(arena.own(new oc.BRepBuilderAPI_MakeVertex(this.pnt(arena, point))).Vertex());
      const distance = this.apart(vertex, compound);
      if (!distance.IsDone() || !(distance.Value() > 0) || !Number.isFinite(distance.Value())) throw new KernelError(t('entrance.pick'));
      return distance.Value();
    } finally { edges.dispose(); arena.dispose(); }
  }

  chamfer(target: ShapeId, specs: { edge: number; face: number }[], mode: 'distanceDistance' | 'angleDistance', d1: number, d2: number): OpResult {
    if (specs.length === 0) throw new KernelError(t('kernel.chamferNeedsEdge'));
    if (!(Number.isFinite(d1) && d1 > 0)) throw new KernelError(t('kernel.opFailed', { label: t('feature.chamfer') }));
    if (mode === 'distanceDistance') {
      if (!(Number.isFinite(d2) && d2 > 0)) throw new KernelError(t('kernel.opFailed', { label: t('feature.chamfer') }));
    } else {
      if (!(Number.isFinite(d2) && d2 > 0 && d2 < Math.PI / 2)) throw new KernelError(t('kernel.opFailed', { label: t('feature.chamfer') }));
    }
    const smallest = mode === 'distanceDistance' ? Math.min(d1, d2) : Math.min(d1, d1 * Math.tan(d2));
    if (!(Number.isFinite(smallest) && smallest > 0)) throw new KernelError(t('kernel.opFailed', { label: t('feature.chamfer') }));
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(target);
    const inTol = this.maxTolerance(shape);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
    const verts = ShapeIndex.of(oc, shape, T.VERTEX, arena);
    try {
      const mk = arena.own(new oc.BRepFilletAPI_MakeChamfer(shape));
      for (const s of specs) {
        const e = edges.keys[s.edge];
        const f = faces.keys[s.face];
        if (!e || !f) throw new KernelError(t('kernel.edgeFaceOutOfRange', { edge: s.edge, face: s.face }));
        const edge = arena.own(oc.TopoDS.Edge(e));
        const face = arena.own(oc.TopoDS.Face(f));
        if (mode === 'distanceDistance') mk.Add(d1, d2, edge, face);
        else mk.AddDA(d1, d2, edge, face);
      }
      const out = this.build(mk, t('feature.chamfer'), arena);
      // Tolerance gate first (ADR 0214): coincident-edge chamfers can blow edge tolerance up to 18+ mm, leaving holes on the mesh.
      // Compare against input tolerance too so a clean small chamfer on a body carrying an earlier valid fillet tolerance is not falsely blamed.
      const tolerance = this.maxTolerance(out);
      if (tolerance > CHAMFER_TOLERANCE_RATIO * smallest && tolerance > inTol * 1.01) {
        out.delete();
        throw new KernelError(t('feature.chamferTolerance', { tolerance: tolerance.toPrecision(3), distance: String(+smallest.toPrecision(6)) }));
      }
      // BRepCheck validity gate (ADR 0214 §7): catches broken chamfers whose tolerance stayed small (e.g. near-coincident walls or wavy thread edges).
      if (!this.valid(out)) {
        out.delete();
        throw new KernelError(t('feature.chamferInvalid'));
      }
      return { shape: this.put(out), faceOrigins: this.history(mk, { faces: faces.keys, edges: edges.keys, verts: verts.keys }, out, arena) };
    } finally {
      faces.dispose();
      edges.dispose();
      verts.dispose();
      arena.dispose();
    }
  }

  /**
   * Deletes faces and heals the gap (C10.2): the neighbours are extended until they meet, so a hole or a
   * fillet disappears and the body stays one valid solid (OCCT's defeaturing). Every face asked for must
   * really be gone afterwards; a face OCCT could not remove is an error, never a silent partial result.
   * Neighbours keep their origin ("modified"); no face is new.
   */
  deleteFaces(target: ShapeId, faceIndices: number[]): OpResult {
    if (faceIndices.length === 0) throw new KernelError(t('edit.noFacesToDelete'));
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(target);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    try {
      const df = arena.own(new oc.BRepAlgoAPI_Defeaturing());
      df.SetShape(shape);
      df.SetToFillHistory(true);
      for (const i of new Set(faceIndices)) {
        const f = faces.keys[i];
        if (!f) throw new KernelError(t('edit.faceOutOfRange', { index: i }));
        df.AddFaceToRemove(f);
      }
      try {
        df.Build(arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('edit.deleteFailed', { reason: this.errorText(e) }));
      }
      if (df.HasErrors() || !df.IsDone()) throw new KernelError(t('edit.deleteFailed', { reason: t('edit.cannotFillGap') }));
      const stuck = [...new Set(faceIndices)].filter((i) => !df.IsDeleted(faces.keys[i]!));
      if (stuck.length > 0) throw new KernelError(t('edit.deleteFailed', { reason: t('edit.facesNotRemoved', { n: stuck.length }) }));
      const out = df.Shape();
      if (!this.valid(out)) {
        out.delete();
        throw new KernelError(t('edit.deleteInvalid'));
      }
      const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
      const verts = ShapeIndex.of(oc, shape, T.VERTEX, arena);
      try {
        return { shape: this.put(out), faceOrigins: this.history(df, { faces: faces.keys, edges: [], verts: [] }, out, arena) };
      } finally {
        edges.dispose();
        verts.dispose();
      }
    } finally {
      faces.dispose();
      arena.dispose();
    }
  }

  /**
   * Leans the picked faces of a body (draft feature, C5.5) by angle about the neutral plane, pulled along pull; a positive angle narrows
   * them along pull. The faces keep their identity (modified), so their names do not change. A face that cannot lean is an error.
   */
  draft(target: ShapeId, faceIndices: number[], pull: Vec3, neutral: { origin: Vec3; normal: Vec3 }, angle: number): OpResult {
    if (faceIndices.length === 0) throw new KernelError(t('feature.draftNoFaces'));
    const arena = new Arena();
    const shape = this.get(target);
    const faces = ShapeIndex.of(this.oc, shape, T.FACE, arena);
    try {
      const origins = faces.keys.map((_, index): FaceOrigin[] => [{ rel: 'modified', kind: 'face', index }]);
      const r = this.draftFaces(shape, origins, [...new Set(faceIndices)], pull, neutral, angle, arena);
      return { shape: this.put(r.shape), faceOrigins: r.origins };
    } finally {
      faces.dispose();
      arena.dispose();
    }
  }

  /**
   * Hollows a body out (shell, C5.4): the faces asked for are taken away to open it, and the wall left is `thickness` thick, inside the old
   * surface or (`outward`) outside it. The faces that stay keep their origin; the inside of the wall is generated from the face it lies against;
   * a face that was opened is the rim of the wall. A shell OCCT cannot build (a wall thicker than the body allows) is an error.
   */
  shell(target: ShapeId, faceIndices: number[], thickness: number, outward: boolean): OpResult {
    if (faceIndices.length === 0) throw new KernelError(t('feature.shellNoFaces'));
    if (!(thickness > 0)) throw new KernelError(t('feature.shellThickness'));
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(target);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    try {
      const closing = arena.own(new oc.NCollection_List_TopoDS_Shape());
      for (const i of new Set(faceIndices)) {
        const f = faces.keys[i];
        if (!f) throw new KernelError(t('edit.faceOutOfRange', { index: i }));
        closing.Append(f);
      }
      const mk = arena.own(new oc.BRepOffsetAPI_MakeThickSolid());
      try {
        mk.MakeThickSolidByJoin(shape, closing, outward ? thickness : -thickness, 1e-4, oc.BRepOffset_Mode.BRepOffset_Skin, false, false, oc.GeomAbs_JoinType.GeomAbs_Intersection, false, arena.own(new oc.Message_ProgressRange()));
        mk.Build(arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('feature.shellFailed', { reason: this.errorText(e) }));
      }
      if (!mk.IsDone()) throw new KernelError(t('feature.shellFailed', { reason: t('feature.shellTooThick') }));
      const out = mk.Shape();
      if (!this.valid(out)) {
        out.delete();
        throw new KernelError(t('feature.shellFailed', { reason: t('feature.shellTooThick') }));
      }
      const outFaces = ShapeIndex.of(oc, out, T.FACE, arena);
      try {
        const origins: FaceOrigin[][] = outFaces.keys.map(() => []);
        faces.keys.forEach((f, index) => {
          const modified = this.list(mk.Modified(f));
          if (modified.length > 0) {
            for (const m of modified) {
              const j = outFaces.indexOf(m);
              if (j >= 0) origins[j]!.push({ rel: 'modified', kind: 'face', index });
              m.delete();
            }
          } else if (!mk.IsDeleted(f)) {
            const j = outFaces.indexOf(f);
            if (j >= 0) origins[j]!.push({ rel: 'same', kind: 'face', index });
          }
          for (const g of this.list(mk.Generated(f))) {
            const j = outFaces.indexOf(g);
            if (j >= 0) origins[j]!.push({ rel: 'generated', kind: 'face', index });
            g.delete();
          }
        });
        // OCCT can answer "done" and hand back the body untouched (an opened face with a fillet along its edge does): nothing generated is a failure
        if (!origins.some((o) => o.some((x) => x.rel === 'generated'))) {
          out.delete();
          throw new KernelError(t('feature.shellFailed', { reason: t('feature.shellNothingMade') }));
        }
        return { shape: this.put(out), faceOrigins: origins };
      } finally {
        outFaces.dispose();
      }
    } finally {
      faces.dispose();
      arena.dispose();
    }
  }

  /**
   * Moves a planar face `distance` along its outward normal (C10.1, negative = into the material); its
   * neighbours stretch or shrink to follow. OCCT has no face-offset operation in this build, so the
   * change is made as a slab: a plate on the face's plane, `distance` thick, cut down by the surface of
   * every face next to it (each extended past its own boundary, on the side of the face) and then fused
   * to or cut from the body. A slanted wall therefore stays slanted. A neighbour that continues the
   * face smoothly (a fillet round its edge) has no such "side", so it is refused rather than guessed.
   * Origins index the body's faces: the moved face keeps its own, the slab's side faces take their neighbour's.
   */
  moveFace(target: ShapeId, faceIndex: number, distance: number): OpResult {
    if (!Number.isFinite(distance) || Math.abs(distance) < 1e-9) throw new KernelError(t('edit.distanceZero'));
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(target);
    const topo = this.topology(target);
    const info = topo.faces[faceIndex];
    if (!info) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
    if (info.surface !== 'plane' || !info.normal) throw new KernelError(t('edit.planeOnly'));
    const n = info.normal;
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
    const nTarget = faces.size;
    const slabFaces: ShapeIndex[] = [];
    try {
      const face = arena.own(oc.TopoDS.Face(faces.keys[faceIndex]!));
      const { min, max } = this.bounds(target);
      const reach = Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * 4 + Math.abs(distance) + 10;

      // The neighbours: every other face sharing an edge with this one, with those edges.
      const sharing = new Map<number, number[]>();
      topo.edges.forEach((e, ei) => {
        if (e.curve === 'degenerated' || !e.faces.includes(faceIndex)) return;
        for (const g of e.faces) if (g !== faceIndex) sharing.set(g, [...(sharing.get(g) ?? []), ei]);
      });

      /** Points along an edge (the middle, then near each end): where the neighbour's direction is looked at. */
      const along = (edge: TopoDS_Shape): Vec3[] => {
        const ad = arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(edge))));
        const a = ad.FirstParameter();
        const b = ad.LastParameter();
        return [0.5, 0.15, 0.85].map((k) => this.xyz(arena.own(ad.EvalD0(a + (b - a) * k))));
      };

      /** The face's normal at a point of its surface under `p` (sign aside). */
      const normalAt = (g: TopoDS_Shape, p: Vec3): Vec3 => {
        const gFace = arena.own(oc.TopoDS.Face(g));
        const uv = oc.GeomLib_Tool.Parameters(arena.own(oc.BRep_Tool.Surface(gFace)), this.pnt(arena, p), 1e-3);
        if (!uv.returnValue) throw new KernelError(t('edit.noSurfacePoint'));
        const ad = arena.own(new oc.BRepAdaptor_Surface(gFace, true));
        const d1 = ad.EvalD1(uv.U, uv.V);
        const c = cross3(this.xyz(arena.own(d1.D1U)), this.xyz(arena.own(d1.D1V)));
        arena.own(d1.Point);
        const len = Math.hypot(...c) || 1;
        return [c[0] / len, c[1] / len, c[2] / len];
      };

      // A point of the face next to an edge, to tell on which side of the neighbour's surface the face lies.
      const insidePoint = (edge: TopoDS_Shape, ei: number): Vec3 => {
        const ad = arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(edge))));
        const d1 = ad.EvalD1((ad.FirstParameter() + ad.LastParameter()) / 2);
        const tangent = this.xyz(arena.own(d1.D1));
        const m = this.xyz(arena.own(d1.Point));
        const w = cross3(n, tangent);
        const wl = Math.hypot(...w) || 1;
        const eps = Math.max(1e-5, Math.min(1e-3 * topo.edges[ei]!.length, 1e-2));
        for (const s of [1, -1]) {
          const p = add(m, w, (s * eps) / wl);
          const pnt = this.pnt(arena, p);
          const c = new oc.BRepClass_FaceClassifier(face, pnt, 1e-7, true, 0.1);
          try {
            if (c.State() === oc.TopAbs_State.TopAbs_IN) return p;
          } finally {
            c.delete();
          }
        }
        throw new KernelError(t('edit.noPointNearEdge'));
      };

      // How the neighbours stand to the face. Tangent to it: refused (no side to take). Square to it all along: the
      // face can simply be swept, whatever its shape. Anything else: the slab trimmed by the neighbours' surfaces.
      let square = true;
      for (const [g, via] of sharing) {
        for (const ei of via) {
          for (const p of along(edges.keys[ei]!)) {
            const ng = normalAt(faces.keys[g]!, p);
            const across = Math.abs(n[0] * ng[0] + n[1] * ng[1] + n[2] * ng[2]);
            if (across > 1 - 1e-6) throw new KernelError(t('edit.tangentNeighbour'));
            if (across > 1e-6) square = false;
          }
        }
      }

      const moved: FaceOrigin = { rel: 'modified', kind: 'face', index: faceIndex };
      const vector = arena.own(new oc.gp_Vec(n[0] * distance, n[1] * distance, n[2] * distance));
      interface Slab {
        shape: TopoDS_Shape;
        index: ShapeIndex;
        origins: FaceOrigin[][];
      }

      /** The face itself swept along its normal: its sides lie on the neighbours' planes already (all square to it). */
      const sweep = (): Slab => {
        const mkPrism = arena.own(new oc.BRepPrimAPI_MakePrism(face, vector, false, true));
        const shape = arena.own(this.build(mkPrism, t('edit.moveFace'), arena));
        const index = ShapeIndex.of(oc, shape, T.FACE, arena);
        slabFaces.push(index);
        const origins: FaceOrigin[][] = index.keys.map(() => []);
        for (const end of [mkPrism.FirstShape(), mkPrism.LastShape()]) {
          const i = index.indexOf(end);
          if (i >= 0) origins[i] = [moved];
          end.delete();
        }
        // a side of the sweep is named after the face across the edge it was swept from
        for (const ex = arena.own(new oc.TopExp_Explorer(face, T.EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) {
          const edge = ex.Current();
          const ei = edges.indexOf(edge);
          const across = ei < 0 ? undefined : topo.edges[ei]!.faces.find((g) => g !== faceIndex);
          for (const s of this.list(mkPrism.Generated(edge))) {
            const i = index.indexOf(s);
            if (i >= 0 && across !== undefined) origins[i] = [{ rel: 'modified', kind: 'face', index: across }];
            s.delete();
          }
          edge.delete();
        }
        return { shape, index, origins };
      };

      /** A plate on the face's plane, `distance` along the normal, trimmed by each neighbour's surface. */
      const trim = (): Slab => {
        const plane = arena.own(new oc.gp_Pln(this.pnt(arena, info.center), this.dir(arena, n)));
        const plate = arena.own(arena.own(new oc.BRepBuilderAPI_MakeFace(plane, -reach, reach, -reach, reach)).Face());
        const mkPrism = arena.own(new oc.BRepPrimAPI_MakePrism(plate, vector, false, true));
        let shape = arena.own(this.build(mkPrism, t('edit.moveFace'), arena));
        let index = ShapeIndex.of(oc, shape, T.FACE, arena);
        slabFaces.push(index);
        let origins: FaceOrigin[][] = index.keys.map(() => []);
        const start = mkPrism.FirstShape();
        /** The face of the plate that lies on the face's own plane. */
        let base = index.indexOf(start);
        start.delete();
        for (const end of [mkPrism.FirstShape(), mkPrism.LastShape()]) {
          const i = index.indexOf(end);
          if (i >= 0) origins[i] = [moved];
          end.delete();
        }

        for (const [g, via] of sharing) {
          const gShape = faces.keys[g]!;
          const p = insidePoint(edges.keys[via[0]!]!, via[0]!);
          const surface = arena.own(oc.BRep_Tool.Surface(arena.own(oc.TopoDS.Face(gShape))));
          const unbounded = arena.own(arena.own(new oc.BRepBuilderAPI_MakeFace(surface, 1e-7)).Face());
          const half = arena.own(arena.own(new oc.BRepPrimAPI_MakeHalfSpace(unbounded, this.pnt(arena, p))).Solid());
          const halfIndex = ShapeIndex.of(oc, half, T.FACE, arena);
          slabFaces.push(halfIndex);
          const mk = this.boolOp('common', shape, half, t('edit.moveFace'), arena);
          const next = arena.own(mk.Shape());
          const sources = this.faceSources(mk, [...index.keys, ...halfIndex.keys], next, arena);
          const nSlab = index.size;
          const side: FaceOrigin = { rel: 'modified', kind: 'face', index: g };
          const before = origins;
          origins = sources.map((s) => s.flatMap((i): FaceOrigin[] => (i < nSlab ? before[i]! : [side])));
          shape = next;
          index = ShapeIndex.of(oc, shape, T.FACE, arena);
          slabFaces.push(index);
          if (index.size === 0) throw new KernelError(t('edit.noOverlap'));
          base = sources.findIndex((s) => s.includes(base));
        }
        // Each neighbour's surface cuts the whole plate, so a face that is not convex (an L, a ring) would lose its
        // far arms to the surface of an edge on the other arm. The slab's face on the plane must still be the face itself.
        const p = arena.own(new oc.GProp_GProps());
        oc.BRepGProp.SurfaceProperties(index.keys[base]!, p, false, false);
        if (Math.abs(p.Mass() - info.area) > 1e-6 * info.area) throw new KernelError(t('edit.notConvex'));
        return { shape, index, origins };
      };

      // Faces with curved neighbours (the wall of a hole) are trimmed when they can be: that keeps the wall one face with
      // its own name, where a sweep would leave a second face on the same cylinder. Square to every neighbour, a face
      // of any shape can be swept instead, and when every neighbour is a plane there is nothing to keep whole.
      const planarAround = [...sharing.keys()].every((g) => topo.faces[g]!.surface === 'plane');
      let made: Slab;
      let baseShape = shape;
      let baseFaces = faces;
      let baseOrigins: FaceOrigin[][] | undefined;
      const adjacent = [...sharing.keys()];
      const coneIndex = adjacent.length === 1 ? adjacent[0] : undefined;
      const cone = coneIndex === undefined ? undefined : topo.faces[coneIndex]!.geometry;
      const coneSlab = Boolean(cone?.type === 'cone' && cone.convex && Math.abs(dot3(cone.axis, n)) > 1 - 1e-10);
      if (coneSlab && cone?.type === 'cone') {
        // A cone half-space is not a bounded solid and OCCT can return an empty
        // Common for it. Build the exact analytic annular slab by revolution.
        const z0 = dot3(sub3(info.center, cone.apex), cone.axis);
        const z1 = z0 + distance * dot3(n, cone.axis);
        if (z0 * z1 <= 0 || Math.abs(z1) < 1e-7) throw new KernelError(t('edit.moveInvalid'));
        const r0 = Math.abs(z0 * Math.tan(cone.halfAngle));
        if (Math.abs(info.area - Math.PI * r0 * r0) > 1e-6 * info.area) throw new KernelError(t('edit.notConvex'));
        const adCone = arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(faces.keys[coneIndex!]!)), true));
        const xDir = arena.own(arena.own(arena.own(adCone.Cone()).Position()).XDirection());
        const x: Vec3 = [xDir.X(), xDir.Y(), xDir.Z()];
        const axis = arena.own(new oc.gp_Ax1(this.pnt(arena, cone.apex), this.dir(arena, cone.axis)));
        const makeFrustum = (za: number, zb: number) => {
          const ra = Math.abs(za * Math.tan(cone.halfAngle));
          const rb = Math.abs(zb * Math.tan(cone.halfAngle));
          const poly = arena.own(new oc.BRepBuilderAPI_MakePolygon());
          for (const [z, r] of (zb > za ? [[za, 0], [za, ra], [zb, rb], [zb, 0]] : [[zb, 0], [zb, rb], [za, ra], [za, 0]])) poly.Add(this.pnt(arena, add(add(cone.apex, cone.axis, z!), x, r!)));
          poly.Close();
          const section = arena.own(arena.own(new oc.BRepBuilderAPI_MakeFace(arena.own(poly.Wire()), true)).Face());
          const revol = arena.own(new oc.BRepPrimAPI_MakeRevol(section, axis, 2 * Math.PI, false));
          return arena.own(this.build(revol, t('edit.moveFace'), arena));
        };
        const coneVerts = new Set(topo.edges.filter((e) => e.faces.includes(coneIndex!)).flatMap((e) => e.vertices));
        const zs = [...coneVerts].map((vi) => dot3(sub3(topo.vertices[vi]!.point, cone.apex), cone.axis));
        const zFar = zs.reduce((best, z) => (Math.abs(z - z0) > Math.abs(best - z0) ? z : best), z0);
        const rFar = Math.abs(zFar * Math.tan(cone.halfAngle));
        const fullConeArea = Math.PI * (rFar + r0) * Math.hypot(zFar - z0, rFar - r0);
        const zLo = Math.min(zFar, z0) + 1e-5;
        const zHi = Math.max(zFar, z0) - 1e-5;
        const noInteriorFace = topo.faces.every((f, fi) => {
          if (fi === coneIndex || fi === faceIndex) return true;
          const zf = dot3(sub3(f.center, cone.apex), cone.axis);
          return zf <= zLo || zf >= zHi;
        });
        const replaceFullCone =
          distance > 0 &&
          Math.abs(zFar - z0) > 1e-5 &&
          (z0 - zFar) * (z1 - z0) > 0 &&
          zs.every((z) => Math.abs(z - z0) < 1e-5 || Math.abs(z - zFar) < 1e-5) &&
          Math.abs(topo.faces[coneIndex!]!.area - fullConeArea) <= 1e-5 * fullConeArea &&
          noInteriorFace;
        if (replaceFullCone) {
          const farNeighbors = new Set(topo.edges.filter((e) => e.faces.includes(coneIndex!)).flatMap((e) => e.faces));
          const farCapIndex = [...farNeighbors].find(
            (fi) => fi !== coneIndex && fi !== faceIndex && topo.faces[fi]!.surface === 'plane' && Math.abs(dot3(sub3(topo.faces[fi]!.center, cone.apex), cone.axis) - zFar) < 1e-5,
          );
          const slab = makeFrustum(zFar, z1);
          const index = ShapeIndex.of(oc, slab, T.FACE, arena);
          slabFaces.push(index);
          const origins: FaceOrigin[][] = index.keys.map((g) => {
            const fi = this.faceInfo(g, arena);
            if (fi.surface !== 'plane') return [{ rel: 'modified', kind: 'face', index: coneIndex! }];
            const zg = dot3(sub3(fi.center, cone.apex), cone.axis);
            if (Math.abs(zg - z1) <= Math.abs(zg - zFar)) return [moved];
            return farCapIndex !== undefined ? [{ rel: 'modified', kind: 'face', index: farCapIndex }] : [moved];
          });
          if (topo.faces.length === 3 && farCapIndex !== undefined) {
            if (!this.valid(slab)) throw new KernelError(t('edit.moveInvalid'));
            const result = this.put(slab.Oriented(slab.Orientation()));
            if (!(this.massProps(result).volume > 1e-12)) {
              this.release(result);
              throw new KernelError(t('edit.moveInvalid'));
            }
            return { shape: result, faceOrigins: origins };
          }
          const oldCone = makeFrustum(zFar, z0);
          const oldIndex = ShapeIndex.of(oc, oldCone, T.FACE, arena);
          slabFaces.push(oldIndex);
          const cutMk = this.boolOp('cut', shape, oldCone, t('edit.moveFace'), arena);
          const cutRaw = arena.own(cutMk.Shape());
          const cutIndex = ShapeIndex.of(oc, cutRaw, T.FACE, arena);
          slabFaces.push(cutIndex);
          const cutHist = this.history(cutMk, { faces: [...faces.keys, ...oldIndex.keys], edges: [], verts: [] }, cutRaw, arena);
          baseShape = cutRaw;
          baseFaces = cutIndex;
          baseOrigins = cutHist.map((list) => list.filter((o) => o.rel !== 'cap' && o.rel !== 'imported' && o.kind === 'face' && o.index < nTarget));
          made = { shape: slab, index, origins };
        } else {
          const slab = makeFrustum(z0, z1);
          const index = ShapeIndex.of(oc, slab, T.FACE, arena);
          slabFaces.push(index);
          made = { shape: slab, index, origins: index.keys.map((g) => (this.faceInfo(g, arena).surface === 'plane' ? [moved] : [{ rel: 'modified', kind: 'face', index: coneIndex! }])) };
        }
      }
      else if (square && planarAround) made = sweep();
      else if (!square) made = trim();
      else {
        try {
          made = trim();
        } catch (e) {
          if (!(e instanceof KernelError)) throw e;
          made = sweep();
        }
      }
      const slab = made.shape;
      const slabIndex = made.index;
      const slabOrigins = made.origins;
      const nBase = baseFaces.keys.length;

      const mk = this.boolOp(distance > 0 ? 'fuse' : 'cut', baseShape, slab, t('edit.moveFace'), arena);
      const raw = mk.Shape();
      try {
        const origins = this.history(mk, { faces: [...baseFaces.keys, ...slabIndex.keys], edges: [], verts: [] }, raw, arena);
        // only the faces round the moved one may be regrouped (see unify)
        const touched = new Set([faceIndex, ...sharing.keys()]);
        const apart = topo.edges.flatMap((e, ei) => (e.faces.length > 0 && e.faces.every((g) => !touched.has(g)) ? [edges.keys[ei]!] : []));
        // Unification can corrupt cone seams, including the shared input.
        // Keep Boolean faces with their original provenance for cone slabs.
        const unified = coneSlab ? { shape: mk.Shape(), origins } : this.unify(raw, origins, arena, apart);
        if (!this.valid(unified.shape)) {
          unified.shape.delete();
          if (square && distance < 0) throw new KernelError(t('edit.moveTooFar'));
          throw new KernelError(t('edit.moveInvalid'));
        }
        // A face of the slab is named after the face of the body it stands for.
        const same = (a: FaceOrigin, b: FaceOrigin) => JSON.stringify(a) === JSON.stringify(b);
        const faceOrigins = unified.origins.map((list) => {
          const out: FaceOrigin[] = [];
          for (const o of list) {
            const expanded =
              o.rel !== 'cap' && o.rel !== 'imported' && o.kind === 'face'
                ? o.index >= nBase
                  ? slabOrigins[o.index - nBase]!
                  : baseOrigins
                    ? baseOrigins[o.index]!
                    : [o]
                : [o];
            for (const x of expanded) if (!out.some((y) => same(x, y))) out.push(x);
          }
          return out;
        });
        const result = this.put(unified.shape);
        const after = this.massProps(result).volume;
        // Pushed into the material by more than the body is thick there, the sweep comes out of the far side:
        // what is taken away is then less than the face's area times the distance. Never hand that over as done.
        // Asked before the empty result below: pushed through the whole body, the cut leaves nothing, and this is why.
        if (square && distance < 0) {
          // volumes of a body of thousands of faces are good to about 1e-6 of the whole, so only a clear shortfall counts
          const before = this.massProps(target).volume;
          const taken = before - after;
          if (taken < info.area * -distance * (1 - 1e-3) - 1e-6 * before) {
            this.release(result);
            throw new KernelError(t('edit.moveTooFar'));
          }
        }
        if (!(after > 1e-12)) {
          this.release(result);
          throw new KernelError(t('edit.moveInvalid'));
        }
        return { shape: result, faceOrigins };
      } finally {
        raw.delete();
      }
    } finally {
      for (const s of slabFaces) s.dispose();
      faces.dispose();
      edges.dispose();
      arena.dispose();
    }
  }

  /** For each output face: the indices of the input faces it is (or was modified from). */
  private faceSources(mk: BRepBuilderAPI_MakeShape, inputs: TopoDS_Shape[], out: TopoDS_Shape, arena: Arena): number[][] {
    const outFaces = ShapeIndex.of(this.oc, out, T.FACE, arena);
    try {
      const sources: number[][] = outFaces.keys.map(() => []);
      inputs.forEach((f, index) => {
        if (mk.IsDeleted(f)) return;
        const modified = this.list(mk.Modified(f));
        const targets = modified.length > 0 ? modified.map((m) => outFaces.indexOf(m)) : [outFaces.indexOf(f)];
        for (const m of modified) m.delete();
        for (const j of targets) if (j >= 0) sources[j]!.push(index);
      });
      return sources;
    } finally {
      outFaces.dispose();
    }
  }

  /**
   * Generic provenance from a BRepBuilderAPI_MakeShape: same / modified faces and faces generated
   * from edges or vertices. Inputs are lists, so operations with two inputs pass them concatenated.
   */
  private history(
    mk: BRepBuilderAPI_MakeShape,
    inputs: { faces: TopoDS_Shape[]; edges: TopoDS_Shape[]; verts: TopoDS_Shape[] },
    out: TopoDS_Shape,
    arena: Arena,
  ): FaceOrigin[][] {
    const outFaces = ShapeIndex.of(this.oc, out, T.FACE, arena);
    try {
      const origins: FaceOrigin[][] = outFaces.keys.map(() => []);
      const mark = (shapes: TopoDS_Shape[], origin: FaceOrigin) => {
        for (const s of shapes) {
          const i = outFaces.indexOf(s);
          if (i >= 0) origins[i]!.push(origin);
          s.delete();
        }
      };
      inputs.faces.forEach((f, index) => {
        if (mk.IsDeleted(f)) return;
        const modified = this.list(mk.Modified(f));
        if (modified.length > 0) {
          mark(modified, { rel: 'modified', kind: 'face', index });
        } else {
          const i = outFaces.indexOf(f);
          if (i >= 0) origins[i]!.push({ rel: 'same', kind: 'face', index });
        }
      });
      inputs.edges.forEach((e, index) => mark(this.list(mk.Generated(e)), { rel: 'generated', kind: 'edge', index }));
      inputs.verts.forEach((v, index) => mark(this.list(mk.Generated(v)), { rel: 'generated', kind: 'vertex', index }));
      return origins;
    } finally {
      outFaces.dispose();
    }
  }

  // ------------------------------------------------------------------ queries

  topology(id: ShapeId): Topology {
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(id);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
    const verts = ShapeIndex.of(oc, shape, T.VERTEX, arena);
    try {
      const children = (s: TopoDS_Shape, type: string, index: ShapeIndex): number[] => {
        const found = new Set<number>();
        const ex = arena.own(new oc.TopExp_Explorer(s, type as never, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
        for (; ex.More(); ex.Next()) {
          const c = ex.Current();
          const i = index.indexOf(c);
          if (i >= 0) found.add(i);
          c.delete();
        }
        return [...found];
      };
      const edgeFaces: number[][] = edges.keys.map(() => []);
      const vertexFaces: number[][] = verts.keys.map(() => []);
      const faceInfos: FaceInfo[] = faces.keys.map((f, fi) => {
        for (const ei of children(f, T.EDGE, edges)) edgeFaces[ei]!.push(fi);
        for (const vi of children(f, T.VERTEX, verts)) vertexFaces[vi]!.push(fi);
        return this.faceInfo(f, arena);
      });
      const edgeInfos: EdgeInfo[] = edges.keys.map((e, ei) => ({
        ...this.edgeInfo(e, arena),
        faces: edgeFaces[ei]!,
        vertices: children(e, T.VERTEX, verts),
      }));
      const vertexInfos: VertexInfo[] = verts.keys.map((v, vi) => ({
        point: this.xyz(arena.own(oc.BRep_Tool.Pnt(arena.own(oc.TopoDS.Vertex(v))))),
        faces: vertexFaces[vi]!,
      }));
      return { faces: faceInfos, edges: edgeInfos, vertices: vertexInfos };
    } finally {
      faces.dispose();
      edges.dispose();
      verts.dispose();
      arena.dispose();
    }
  }

  private faceInfo(f: TopoDS_Shape, arena: Arena): FaceInfo {
    const oc = this.oc;
    const face = arena.own(oc.TopoDS.Face(f));
    const ad = arena.own(new oc.BRepAdaptor_Surface(face, true));
    const type = ad.GetType();
    const props = arena.own(new oc.GProp_GProps());
    oc.BRepGProp.SurfaceProperties(face, props, false, false);
    const reversed = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
    const surface = String(type).replace('GeomAbs_', '').toLowerCase();
    const center = this.xyz(arena.own(props.CentreOfMass()));
    const xyz = (v: { X(): number; Y(): number; Z(): number; delete(): void }) => this.xyz(arena.own(v));
    // The face's outward normal at the middle of its parameter range: the surface's own normal
    // (∂u × ∂v), turned round on a reversed face. The frames that Plane(), Cylinder() … report do not
    // follow the parametrization for surfaces of revolution (a revolved line's plane may point either
    // way), so they give the axis and size, never the side.
    const d1 = ad.EvalD1((ad.FirstUParameter() + ad.LastUParameter()) / 2, (ad.FirstVParameter() + ad.LastVParameter()) / 2);
    const at = xyz(d1.Point);
    const n = cross3(xyz(d1.D1U), xyz(d1.D1V));
    const out: Vec3 = reversed ? [-n[0], -n[1], -n[2]] : n;
    const geometry = this.analyticGeometry(ad, surface, center, at, out, arena);
    const normal = geometry?.type === 'plane' ? geometry.normal : null;
    return { surface, area: props.Mass(), center, normal, ...(geometry ? { geometry } : {}) };
  }

  /**
   * What a plane, cylinder, cone, sphere or torus is, from an adaptor that carries one (`surface` is its kind): the axis and sizes are the surface's own,
   * the side (`convex`, a plane's normal) from the face's outward normal `out` at its point `at`. Undefined for any other kind.
   */
  private analyticGeometry(
    ad: { Plane(): any; Cylinder(): any; Cone(): any; Sphere(): any; Torus(): any },
    surface: string,
    center: Vec3,
    at: Vec3,
    out: Vec3,
    arena: Arena,
  ): SurfaceGeometry | undefined {
    const xyz = (v: { X(): number; Y(): number; Z(): number; delete(): void }) => this.xyz(arena.own(v));
    /** Whether the outward normal points away from `from` (seen across `axis`, when given). */
    const away = (from: Vec3, axis?: Vec3) => {
      const v: Vec3 = [at[0] - from[0], at[1] - from[1], at[2] - from[2]];
      const r = axis ? sub3(v, scale3(axis, dot3(v, axis))) : v;
      return dot3(out, r) > 0;
    };
    if (surface === 'plane') {
      const ax = arena.own(arena.own(ad.Plane()).Axis());
      const d = xyz(ax.Direction());
      // the face's centre put on the plane: the same point for a face that has the plane, and on it for a face only near it (C4, `analyticFace`)
      const off = dot3(sub3(center, xyz(ax.Location())), d);
      return { type: 'plane', origin: sub3(center, scale3(d, off)), normal: dot3(d, out) < 0 ? [-d[0], -d[1], -d[2]] : d };
    }
    if (surface === 'cylinder') {
      const s = arena.own(ad.Cylinder());
      const axis = arena.own(s.Axis());
      const origin = xyz(axis.Location());
      const dir = xyz(axis.Direction());
      return { type: 'cylinder', origin, axis: dir, radius: s.Radius(), convex: away(origin, dir) };
    }
    if (surface === 'cone') {
      const s = arena.own(ad.Cone());
      const apex = xyz(s.Apex());
      const dir = xyz(arena.own(s.Axis()).Direction());
      return { type: 'cone', apex, axis: dir, halfAngle: s.SemiAngle(), convex: away(apex, dir) };
    }
    if (surface === 'sphere') {
      const s = arena.own(ad.Sphere());
      const c = xyz(s.Location());
      return { type: 'sphere', center: c, radius: s.Radius(), convex: away(c) };
    }
    if (surface === 'torus') {
      const s = arena.own(ad.Torus());
      const c = xyz(s.Location());
      const dir = xyz(arena.own(s.Axis()).Direction());
      // The tube's center line, where it passes the evaluated point.
      const v: Vec3 = [at[0] - c[0], at[1] - c[1], at[2] - c[2]];
      const radial = sub3(v, scale3(dir, dot3(v, dir)));
      const ring = scale3(radial, s.MajorRadius() / (Math.hypot(...radial) || 1));
      return { type: 'torus', center: c, axis: dir, major: s.MajorRadius(), minor: s.MinorRadius(), convex: away([c[0] + ring[0], c[1] + ring[1], c[2] + ring[2]]) };
    }
    return undefined;
  }

  /**
   * C4: a face whose surface is stored as something else (a B-spline, a surface of revolution or of extrusion) read as the plane, cylinder, cone,
   * sphere or torus it is, when it is one to within `tol` mm. OCCT proposes the surface (`GeomConvert_SurfToAnaSurf`); how far the face is from it is
   * measured here, at 13 × 13 places over the face's own parameter range against the proposed surface's equation, and that figure decides, not OCCT's
   * estimate. Null for a face that already has such a surface, and for one that is none of them to within `tol`. The shape is not changed.
   * ADR 0258: a ruled B-spline strip between coaxial circle arcs is read as its cone or cylinder from its rails (`coaxialArcStrip`) before OCCT is
   * asked: OCCT misses such strips when their rulings fan, and on a narrow strip proposes surfaces that fit the face but not its edges.
   */
  analyticFace(target: ShapeId, faceIndex: number, tol: number): { geometry: SurfaceGeometry; deviation: number } | null {
    if (!Number.isFinite(tol) || tol <= 0) throw new KernelError(t('kernel.analyticTolerance'));
    const oc = this.oc;
    const arena = new Arena();
    try {
      const key = ShapeIndex.of(oc, this.get(target), T.FACE, arena).keys[faceIndex];
      if (!key) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
      const face = arena.own(oc.TopoDS.Face(key));
      const ad = arena.own(new oc.BRepAdaptor_Surface(face, true));
      const own = String(ad.GetType()).replace('GeomAbs_', '').toLowerCase();
      if (['plane', 'cylinder', 'cone', 'sphere', 'torus'].includes(own)) return null;
      const [u0, u1, v0, v1] = [ad.FirstUParameter(), ad.LastUParameter(), ad.FirstVParameter(), ad.LastVParameter()];
      if (![u0, u1, v0, v1].every(Number.isFinite)) return null;
      const reversed = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
      const P = arena.own(new oc.gp_Pnt());
      const U = arena.own(new oc.gp_Vec());
      const V = arena.own(new oc.gp_Vec());
      ad.D1((u0 + u1) / 2, (v0 + v1) / 2, P, U, V);
      const at: Vec3 = [P.X(), P.Y(), P.Z()];
      const n = cross3([U.X(), U.Y(), U.Z()], [V.X(), V.Y(), V.Z()]);
      const out: Vec3 = reversed ? [-n[0], -n[1], -n[2]] : n;
      // how far the face's own surface is from a proposed one, by the proposed one's equation, at 13 × 13 places over the face
      const deviationOf = (g: SurfaceGeometry): number => {
        let deviation = 0;
        const N = 13;
        for (let i = 0; i < N; i++) {
          for (let j = 0; j < N; j++) {
            ad.D0(u0 + ((u1 - u0) * i) / (N - 1), v0 + ((v1 - v0) * j) / (N - 1), P);
            deviation = Math.max(deviation, surfaceOff(g, [P.X(), P.Y(), P.Z()]));
          }
        }
        return deviation;
      };
      // ADR 0258: a ruled strip between coaxial arcs is read from its rails first. OCCT misses such strips when their rulings fan (null), or proposes
      // a surface that fits the face but not its edges: a cylinder on a tilted axis for a cone strip (E13 f71 at 1e-3), a cylinder 0.053 mm off in
      // radius and axis for a 2.7° strip of radius 70.7 (fuzz). The rails are the face's own boundary, so their axis and radii are the ones to keep.
      const strip = this.coaxialArcStrip(face, tol, at, out, deviationOf, arena);
      if (strip) return strip;
      const conv = arena.own(new oc.GeomConvert_SurfToAnaSurf(arena.own(oc.BRep_Tool.Surface(face))));
      const found = conv.ConvertToAnalytical(tol);
      if (!found || found.isNull()) return null;
      arena.own(found);
      const ga = arena.own(new oc.GeomAdaptor_Surface(found));
      const kind = String(ga.GetType()).replace('GeomAbs_', '').toLowerCase();
      const props = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.SurfaceProperties(face, props, false, false);
      const geometry = this.analyticGeometry(ga, kind, this.xyz(arena.own(props.CentreOfMass())), at, out, arena);
      if (!geometry) return null;
      const deviation = deviationOf(geometry);
      return deviation <= tol ? { geometry, deviation } : null;
    } finally {
      arena.dispose();
    }
  }

  /**
   * ADR 0258: `face` read as the strip of a cylinder or cone it is, when its surface is a B-spline ruled one way (degree 1, two rows of poles) between
   * two circle arcs on one axis (`coaxialRails`, every gate `tol`). The rails are taken at the surface's own bounds and sampled at 25 points each. The
   * cylinder of the mean radius is read when it is within `tol` of the face — a cone whose radii differ by less than about 2·tol is that cylinder at
   * this tolerance; otherwise the cone through both rails, when it is. The deviation is measured over the face (`deviationOf`), as for OCCT's proposal.
   */
  private coaxialArcStrip(
    face: TopoDS_Shape,
    tol: number,
    at: Vec3,
    out: Vec3,
    deviationOf: (g: SurfaceGeometry) => number,
    arena: Arena,
  ): { geometry: SurfaceGeometry; deviation: number } | null {
    const oc = this.oc;
    const full = arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(face)), false));
    if (String(full.GetType()).replace('GeomAbs_', '') !== 'BSplineSurface') return null;
    const s = arena.own(full.BSpline());
    const ruledU = s.UDegree() === 1 && s.NbUPoles() === 2;
    const ruledV = s.VDegree() === 1 && s.NbVPoles() === 2;
    // ruled both ways: a bilinear patch, no arcs; neither: not ruled
    if (ruledU === ruledV) return null;
    const [u0, u1, v0, v1] = [full.FirstUParameter(), full.LastUParameter(), full.FirstVParameter(), full.LastVParameter()];
    if (![u0, u1, v0, v1].every(Number.isFinite)) return null;
    const P = arena.own(new oc.gp_Pnt());
    const SAMPLES = 25;
    const rail = (end: number): Vec3[] =>
      Array.from({ length: SAMPLES }, (_, i) => {
        const along = i / (SAMPLES - 1);
        if (ruledU) full.D0(end, v0 + (v1 - v0) * along, P);
        else full.D0(u0 + (u1 - u0) * along, end, P);
        return [P.X(), P.Y(), P.Z()] as Vec3;
      });
    const rails = ruledU ? coaxialRails(rail(u0), rail(u1), tol) : coaxialRails(rail(v0), rail(v1), tol);
    if (!rails.ok) return null;
    const { cylinder, cone } = stripSurfaces(rails, at, out);
    const dCylinder = deviationOf(cylinder);
    if (dCylinder <= tol) return { geometry: cylinder, deviation: dCylinder };
    if (!cone) return null;
    const dCone = deviationOf(cone);
    return dCone <= tol ? { geometry: cone, deviation: dCone } : null;
  }

  private edgeInfo(e: TopoDS_Shape, arena: Arena): Omit<EdgeInfo, 'faces' | 'vertices'> {
    const oc = this.oc;
    const edge = arena.own(oc.TopoDS.Edge(e));
    if (oc.BRep_Tool.Degenerated(edge)) return { curve: 'degenerated', length: 0, mid: [0, 0, 0], dir: null };
    const ad = arena.own(new oc.BRepAdaptor_Curve(edge));
    const type = String(ad.GetType()).replace('GeomAbs_', '').toLowerCase();
    const t0 = ad.FirstParameter();
    const t1 = ad.LastParameter();
    const props = arena.own(new oc.GProp_GProps());
    oc.BRepGProp.LinearProperties(edge, props, false, false);
    const p0 = this.xyz(arena.own(ad.EvalD0(t0)));
    const p1 = this.xyz(arena.own(ad.EvalD0(t1)));
    let dir: Vec3 | null = null;
    let geometry: CurveGeometry | undefined;
    if (type === 'line') {
      const d: Vec3 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
      const n = Math.hypot(...d) || 1;
      dir = [d[0] / n, d[1] / n, d[2] / n];
      geometry = { type: 'line', origin: p0, dir };
    } else if (type === 'circle') {
      const c = arena.own(ad.Circle());
      const axis = arena.own(c.Axis());
      geometry = { type: 'circle', center: this.xyz(arena.own(axis.Location())), normal: this.xyz(arena.own(axis.Direction())), radius: c.Radius() };
    } else if (type === 'bsplinecurve' || type === 'beziercurve' || type === 'othercurve' || type === 'ellipse') {
      const SAMPLES = 7;
      const samples: Vec3[] = [];
      for (let s = 0; s < SAMPLES; s++) {
        const t = t0 + (t1 - t0) * (s / (SAMPLES - 1));
        samples.push(this.xyz(arena.own(ad.EvalD0(t))));
      }
      geometry = { type: 'bspline', samples };
    }
    return { curve: type, length: props.Mass(), mid: this.xyz(arena.own(ad.EvalD0((t0 + t1) / 2))), dir, ...(geometry ? { geometry } : {}) };
  }

  /**
   * Where edge `edgeIndex` of `target` crosses a plane (「貫穿」 for any curve, ADR 0173): the curve is evaluated, never cut.
   * No boolean is performed; temporary native objects remain arena-owned, without claiming zero Heap growth (AGENTS §3.5).
   * The parameter range is split into steps of about half a millimetre (64 to 4096 of them), every step whose ends lie
   * on opposite sides is refined by Newton's method kept inside it (bisection when a step would leave it) to 1e-12 mm, and an end lying on the plane
   * (within 1e-9 mm) is a crossing marked `end`. A curve that only touches the plane between two samples, or crosses it twice within one step, is not
   * found: that is the resolution, written in the ADR.
   */
  edgePlaneCrossings(target: ShapeId, edgeIndex: number, plane: { origin: Vec3; normal: Vec3 }): EdgeCrossing[] {
    const arena = new Arena();
    try {
      const { ad, t0, t1, length } = this.edgeCurve(target, edgeIndex, arena);
      const nl = Math.hypot(...plane.normal) || 1;
      const n: Vec3 = [plane.normal[0] / nl, plane.normal[1] / nl, plane.normal[2] / nl];
      const at = (u: number) => this.xyz(arena.own(ad.EvalD0(u)));
      const f = (u: number) => dot3(sub3(at(u), plane.origin), n);
      const steps = Math.min(4096, Math.max(64, Math.ceil(length / 0.5)));
      const us = Array.from({ length: steps + 1 }, (_, i) => t0 + ((t1 - t0) * i) / steps);
      const fs = us.map(f);
      const out: EdgeCrossing[] = [];
      const ON = 1e-9;
      if (Math.abs(fs[0]!) <= ON) out.push({ point: at(t0), parameter: t0, end: true });
      for (let i = 0; i < steps; i++) {
        let [a, b] = [us[i]!, us[i + 1]!];
        let [fa, fb] = [fs[i]!, fs[i + 1]!];
        if (Math.abs(fa) <= ON || Math.abs(fb) <= ON || fa * fb > 0) continue;
        let u = (a + b) / 2;
        for (let k = 0; k < 80; k++) {
          const d1 = ad.EvalD1(u);
          const p = this.xyz(arena.own(d1.Point));
          const fu = dot3(sub3(p, plane.origin), n);
          if (Math.abs(fu) < 1e-12) break;
          if (fa * fu < 0) [b, fb] = [u, fu];
          else [a, fa] = [u, fu];
          const slope = dot3(this.xyz(arena.own(d1.D1)), n);
          const next = slope !== 0 ? u - fu / slope : NaN;
          u = next > a && next < b ? next : (a + b) / 2;
          if (b - a < 1e-15 * Math.max(1, Math.abs(t1 - t0))) break;
        }
        out.push({ point: at(u), parameter: u, end: false });
      }
      if (Math.abs(fs[steps]!) <= ON && Math.hypot(...sub3(at(t1), at(t0))) > 1e-9) out.push({ point: at(t1), parameter: t1, end: true });
      return out;
    } finally {
      arena.dispose();
    }
  }

  /**
   * The place of edge `edgeIndex` of `target` nearest `p` (ADR 0174), with the unit tangent there, the way the curve's parameter grows: sampled like
   * `edgePlaneCrossings`, then Newton's method on (C(u) − p)·C′(u) = 0 from the nearest sample, kept inside the edge.
   */
  edgeNearest(target: ShapeId, edgeIndex: number, p: Vec3): EdgeNearest {
    const arena = new Arena();
    try {
      const { ad, t0, t1, length } = this.edgeCurve(target, edgeIndex, arena);
      const steps = Math.min(4096, Math.max(64, Math.ceil(length / 0.5)));
      let u = t0;
      let best = Infinity;
      for (let i = 0; i <= steps; i++) {
        const v = t0 + ((t1 - t0) * i) / steps;
        const d = Math.hypot(...sub3(this.xyz(arena.own(ad.EvalD0(v))), p));
        if (d < best) [best, u] = [d, v];
      }
      for (let k = 0; k < 50; k++) {
        const d2 = ad.EvalD2(u);
        const c = this.xyz(arena.own(d2.Point));
        const c1 = this.xyz(arena.own(d2.D1));
        const c2 = this.xyz(arena.own(d2.D2));
        const r = sub3(c, p);
        const g = dot3(r, c1);
        const h = dot3(c1, c1) + dot3(r, c2);
        if (!(Math.abs(h) > 0)) break;
        const next = Math.min(t1, Math.max(t0, u - g / h));
        if (Math.abs(next - u) < 1e-15 * Math.max(1, Math.abs(t1 - t0))) {
          u = next;
          break;
        }
        u = next;
      }
      const d1 = ad.EvalD1(u);
      const point = this.xyz(arena.own(d1.Point));
      const tg = this.xyz(arena.own(d1.D1));
      const l = Math.hypot(...tg);
      if (!(l > 0)) throw new KernelError(t('kernel.edgeDegenerated'));
      return { point, tangent: [tg[0] / l, tg[1] / l, tg[2] / l], parameter: u, distance: Math.hypot(...sub3(point, p)) };
    } finally {
      arena.dispose();
    }
  }

  /** The curve of edge `edgeIndex` of `target`, its parameter range and its length; a degenerated or zero-length edge is refused. */
  private edgeCurve(target: ShapeId, edgeIndex: number, arena: Arena) {
    const oc = this.oc;
    const edges = ShapeIndex.of(oc, this.get(target), T.EDGE, arena);
    const edgeShape = edges.keys[edgeIndex];
    if (!edgeShape) throw new KernelError(t('kernel.edgeOutOfRange', { index: edgeIndex }));
    const edge = arena.own(oc.TopoDS.Edge(edgeShape));
    if (oc.BRep_Tool.Degenerated(edge)) throw new KernelError(t('kernel.edgeDegenerated'));
    const ad = arena.own(new oc.BRepAdaptor_Curve(edge));
    const props = arena.own(new oc.GProp_GProps());
    oc.BRepGProp.LinearProperties(edge, props, false, false);
    const length = props.Mass();
    if (!(length > 1e-9)) throw new KernelError(t('kernel.edgeZeroLength'));
    return { ad, t0: ad.FirstParameter(), t1: ad.LastParameter(), length };
  }

  /**
   * Samples a 3D edge along its arc length (C6.4, ADR 0166).
   * Supports equal spacing (dividing curve equally) or specified step distance.
   */
  sampleEdgeCurve(
    target: ShapeId,
    edgeIndex: number,
    options: { count: number; equal: boolean; spacing?: number; reverse?: boolean },
  ): EdgeSamplingResult {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const shape = this.get(target);
      const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
      const edgeShape = edges.keys[edgeIndex];
      if (!edgeShape) throw new KernelError(t('kernel.edgeOutOfRange', { index: edgeIndex }));
      const edge = arena.own(oc.TopoDS.Edge(edgeShape));
      if (oc.BRep_Tool.Degenerated(edge)) throw new KernelError(t('kernel.edgeDegenerated'));

      const ad = arena.own(new oc.BRepAdaptor_Curve(edge));
      const t0 = ad.FirstParameter();
      const t1 = ad.LastParameter();

      const props = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.LinearProperties(edge, props, false, false);
      const totalLength = props.Mass();
      if (!(totalLength > 1e-9)) throw new KernelError(t('kernel.edgeZeroLength'));

      const p0 = this.xyz(arena.own(ad.EvalD0(t0)));
      const p1 = this.xyz(arena.own(ad.EvalD0(t1)));
      const closed = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]) < 1e-6;

      const N = Math.round(options.count);
      if (!(N >= 2)) throw new KernelError(t('kernel.sampleCountTooSmall'));

      const evalAtParam = (u: number): EdgeSample => {
        const d1 = ad.EvalD1(u);
        const pt = this.xyz(arena.own(d1.Point));
        const tg = this.xyz(arena.own(d1.D1));
        const len = Math.hypot(...tg) || 1;
        const tangent: Vec3 = [tg[0] / len, tg[1] / len, tg[2] / len];
        return { point: pt, tangent, parameter: u };
      };

      const samples: EdgeSample[] = [];

      if (options.equal) {
        const div = closed ? N : N - 1;
        const ua = arena.own(new oc.GCPnts_UniformAbscissa(ad, div + 1, -1));
        const nb = ua.NbPoints();
        const countToTake = closed ? Math.min(N, nb - 1) : Math.min(N, nb);
        for (let i = 1; i <= countToTake; i++) {
          samples.push(evalAtParam(ua.Parameter(i)));
        }
        // Fallback in case GCPnts gave fewer points
        while (samples.length < N) {
          const frac = samples.length / (div || 1);
          const u = t0 + (t1 - t0) * frac;
          samples.push(evalAtParam(u));
        }
      } else {
        const step = options.spacing ?? 10;
        if (!(step > 1e-9)) throw new KernelError(t('kernel.spacingPositive'));
        samples.push(evalAtParam(t0));
        for (let i = 1; i < N; i++) {
          const s = i * step;
          if (s >= totalLength - 1e-9) {
            // Extrapolate beyond curve end along final tangent
            const last = samples[samples.length - 1]!;
            const delta = step;
            const pt: Vec3 = [
              last.point[0] + last.tangent[0] * delta,
              last.point[1] + last.tangent[1] * delta,
              last.point[2] + last.tangent[2] * delta,
            ];
            samples.push({ point: pt, tangent: last.tangent, parameter: t1 });
          } else {
            const ap = arena.own(new oc.GCPnts_AbscissaPoint(ad, s, t0));
            if (ap.IsDone()) {
              samples.push(evalAtParam(ap.Parameter()));
            } else {
              const u = t0 + (s / totalLength) * (t1 - t0);
              samples.push(evalAtParam(u));
            }
          }
        }
      }

      if (options.reverse) {
        samples.reverse();
        for (const s of samples) {
          s.tangent = [-s.tangent[0], -s.tangent[1], -s.tangent[2]];
        }
      }

      return { samples, length: totalLength, closed };
    } finally {
      arena.dispose();
    }
  }

  /**
   * Samples a 2D sketch path wire in 3D space along its arc length (C6.4, ADR 0166).
   */
  samplePathCurve(
    pathFrame: Frame,
    path: Segment[],
    options: { count: number; equal: boolean; spacing?: number; reverse?: boolean },
  ): EdgeSamplingResult {
    const oc = this.oc;
    const arena = new Arena();
    try {
      if (path.length === 0) throw new KernelError(t('feature.sweepNoPath'));
      const pathSources = new Map<TopoDS_Shape, string>();
      const spine = this.wire(arena, pathFrame, path, false, pathSources);
      const props = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.LinearProperties(spine, props, false, false);
      const totalLength = props.Mass();
      if (!(totalLength > 1e-9)) throw new KernelError(t('kernel.edgeZeroLength'));

      const cc = arena.own(new oc.BRepAdaptor_CompCurve(spine, false));
      const t0 = cc.FirstParameter();
      const t1 = cc.LastParameter();
      const p0 = this.xyz(arena.own(cc.EvalD0(t0)));
      const p1 = this.xyz(arena.own(cc.EvalD0(t1)));
      const closed = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]) < 1e-6;

      const N = Math.round(options.count);
      if (!(N >= 2)) throw new KernelError(t('kernel.sampleCountTooSmall'));

      const evalAtParam = (u: number): EdgeSample => {
        const d1 = cc.EvalD1(u);
        const pt = this.xyz(arena.own(d1.Point));
        const tg = this.xyz(arena.own(d1.D1));
        const len = Math.hypot(...tg) || 1;
        const tangent: Vec3 = [tg[0] / len, tg[1] / len, tg[2] / len];
        return { point: pt, tangent, parameter: u };
      };

      const samples: EdgeSample[] = [];

      if (options.equal) {
        const div = closed ? N : N - 1;
        const ua = arena.own(new oc.GCPnts_UniformAbscissa(cc, div + 1, -1));
        const nb = ua.NbPoints();
        const countToTake = closed ? Math.min(N, nb - 1) : Math.min(N, nb);
        for (let i = 1; i <= countToTake; i++) {
          samples.push(evalAtParam(ua.Parameter(i)));
        }
        while (samples.length < N) {
          const frac = samples.length / (div || 1);
          const u = t0 + (t1 - t0) * frac;
          samples.push(evalAtParam(u));
        }
      } else {
        const step = options.spacing ?? 10;
        if (!(step > 1e-9)) throw new KernelError(t('kernel.spacingPositive'));
        samples.push(evalAtParam(t0));
        for (let i = 1; i < N; i++) {
          const s = i * step;
          if (s >= totalLength - 1e-9) {
            const last = samples[samples.length - 1]!;
            const delta = step;
            const pt: Vec3 = [
              last.point[0] + last.tangent[0] * delta,
              last.point[1] + last.tangent[1] * delta,
              last.point[2] + last.tangent[2] * delta,
            ];
            samples.push({ point: pt, tangent: last.tangent, parameter: t1 });
          } else {
            const ap = arena.own(new oc.GCPnts_AbscissaPoint(cc, s, t0));
            if (ap.IsDone()) {
              samples.push(evalAtParam(ap.Parameter()));
            } else {
              const u = t0 + (s / totalLength) * (t1 - t0);
              samples.push(evalAtParam(u));
            }
          }
        }
      }

      if (options.reverse) {
        samples.reverse();
        for (const s of samples) {
          s.tangent = [-s.tangent[0], -s.tangent[1], -s.tangent[2]];
        }
      }

      return { samples, length: totalLength, closed };
    } finally {
      arena.dispose();
    }
  }

  /**
   * Constructs a 3D helix or planar Archimedean spiral wire (C8.3, ADR 0168).
   */
  helixCurve(spec: HelixCurveSpec): HelixCurveResult {
    const oc = this.oc;
    const {
      center,
      normal,
      radius,
      pitch,
      revolutions,
      height,
      startAngle = 0,
      clockwise = true,
      reverse = false,
      taperAngle = 0,
      taperOutward = false,
      isSpiral = false,
    } = spec;

    // Red-team parameter assertions (no silent degradation)
    if (!(Number.isFinite(radius) && radius > 1e-6)) throw new KernelError(t('helix.invalidRadius'));
    if (!(Number.isFinite(pitch) && pitch > 1e-6)) throw new KernelError(t('helix.invalidPitch'));
    if (!(Number.isFinite(revolutions) && revolutions > 1e-6)) throw new KernelError(t('helix.invalidRevolutions'));
    if (!isSpiral && !(Number.isFinite(height) && height > 1e-6)) throw new KernelError(t('helix.invalidHeight'));
    if (revolutions > HELIX_MAX_TURNS) throw new KernelError(t('helix.tooManyTurns', { turns: String(revolutions), max: String(HELIX_MAX_TURNS) }));
    // the taper is a half-angle of a cone, 0 up to (not including) 90°; which way it goes is `taperOutward`, so a negative angle is refused, not made positive
    if (!(Number.isFinite(taperAngle) && taperAngle >= 0 && taperAngle < Math.PI / 2 - 1e-6)) throw new KernelError(t('helix.invalidTaper'));
    // a helix narrowing inward reaches the axis (the apex of the cone) and comes out the other side: refused, as the radius there is not positive
    const rise = pitch * revolutions;
    const endRadius = isSpiral ? radius + rise : radius + (taperOutward ? 1 : -1) * rise * Math.tan(taperAngle);
    if (!(endRadius > 1e-6)) throw new KernelError(t('helix.crossesAxis', { height: rise.toFixed(3), radius: endRadius.toFixed(3) }));

    const normLen = Math.hypot(normal[0], normal[1], normal[2]);
    if (!(normLen > 1e-6)) throw new KernelError(t('helix.noCircle'));
    const Z: Vec3 = reverse
      ? [-normal[0] / normLen, -normal[1] / normLen, -normal[2] / normLen]
      : [normal[0] / normLen, normal[1] / normLen, normal[2] / normLen];

    const perp = (v: Vec3): Vec3 => {
      const ax = Math.abs(v[0]), ay = Math.abs(v[1]), az = Math.abs(v[2]);
      const other: Vec3 = ax <= ay && ax <= az ? [1, 0, 0] : ay <= az ? [0, 1, 0] : [0, 0, 1];
      const cx = v[1] * other[2] - v[2] * other[1];
      const cy = v[2] * other[0] - v[0] * other[2];
      const cz = v[0] * other[1] - v[1] * other[0];
      const cl = Math.hypot(cx, cy, cz) || 1;
      return [cx / cl, cy / cl, cz / cl];
    };

    let X: Vec3;
    if (spec.refDir) {
      const rLen = Math.hypot(spec.refDir[0], spec.refDir[1], spec.refDir[2]);
      if (rLen > 1e-6) {
        const rNorm: Vec3 = [spec.refDir[0] / rLen, spec.refDir[1] / rLen, spec.refDir[2] / rLen];
        const dot = rNorm[0] * Z[0] + rNorm[1] * Z[1] + rNorm[2] * Z[2];
        const proj: Vec3 = [rNorm[0] - Z[0] * dot, rNorm[1] - Z[1] * dot, rNorm[2] - Z[2] * dot];
        const projLen = Math.hypot(proj[0], proj[1], proj[2]);
        X = projLen > 1e-6 ? [proj[0] / projLen, proj[1] / projLen, proj[2] / projLen] : perp(Z);
      } else {
        X = perp(Z);
      }
    } else {
      X = perp(Z);
    }
    const Y: Vec3 = [
      Z[1] * X[2] - Z[2] * X[1],
      Z[2] * X[0] - Z[0] * X[2],
      Z[0] * X[1] - Z[1] * X[0],
    ];

    const arena = new Arena();
    try {
      const mw = arena.own(new oc.BRepBuilderAPI_MakeWire());
      const hand = clockwise ? 1 : -1;

      if (isSpiral) {
        const ptsPerRev = 64;
        const totalSamples = Math.max(8, Math.ceil(revolutions * ptsPerRev));
        const arr = arena.own(new oc.NCollection_Array1_gp_Pnt(1, totalSamples + 1));
        const deltaTheta = (2 * Math.PI * revolutions) / totalSamples;
        for (let i = 0; i <= totalSamples; i++) {
          const theta = i * deltaTheta;
          const r = radius + (pitch / (2 * Math.PI)) * theta;
          const angle = startAngle + hand * theta;
          const px = center[0] + r * (Math.cos(angle) * X[0] + Math.sin(angle) * Y[0]);
          const py = center[1] + r * (Math.cos(angle) * X[1] + Math.sin(angle) * Y[1]);
          const pz = center[2] + r * (Math.cos(angle) * X[2] + Math.sin(angle) * Y[2]);
          arr.SetValue(i + 1, this.pnt(arena, [px, py, pz]));
        }
        const approx = arena.own(new oc.GeomAPI_PointsToBSpline(arr));
        if (!approx.IsDone()) throw new KernelError(t('feature.helixFailed', { why: 'spiralBSpline' }));
        const edge = arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(approx.Curve())).Edge());
        mw.Add(edge);
      } else {
        const taper = taperAngle;
        const effectiveTaper = taperOutward ? taper : -taper;
        const ax3 = arena.own(new oc.gp_Ax3(this.pnt(arena, center), this.dir(arena, Z), this.dir(arena, X)));
        const surface = arena.own(
          taper === 0
            ? new oc.Geom_CylindricalSurface(ax3, radius)
            : new oc.Geom_ConicalSurface(ax3, effectiveTaper, radius),
        );
        const dv = pitch / Math.cos(effectiveTaper);
        const line = arena.own(
          new oc.Geom2d_Line(
            arena.own(new oc.gp_Pnt2d(startAngle, 0)),
            arena.own(new oc.gp_Dir2d(hand * 2 * Math.PI, dv)),
          ),
        );
        const perTurn = Math.hypot(2 * Math.PI, dv);

        const wholeTurns = Math.floor(revolutions);
        const remainder = revolutions - wholeTurns;

        for (let i = 0; i < wholeTurns; i++) {
          const edge = arena.own(
            arena.own(new oc.BRepBuilderAPI_MakeEdge(line, surface, i * perTurn, (i + 1) * perTurn)).Edge(),
          );
          if (!oc.BRepLib.BuildCurves3d(edge, 1e-7, oc.GeomAbs_Shape.GeomAbs_C1, 14, 30)) {
            throw new KernelError(t('feature.helixFailed', { why: 'BuildCurves3d' }));
          }
          mw.Add(edge);
          if (!mw.IsDone()) throw new KernelError(t('feature.helixFailed', { why: 'MakeWire' }));
        }

        if (remainder > 1e-6) {
          const edge = arena.own(
            arena.own(new oc.BRepBuilderAPI_MakeEdge(line, surface, wholeTurns * perTurn, revolutions * perTurn)).Edge(),
          );
          if (!oc.BRepLib.BuildCurves3d(edge, 1e-7, oc.GeomAbs_Shape.GeomAbs_C1, 14, 30)) {
            throw new KernelError(t('feature.helixFailed', { why: 'BuildCurves3d' }));
          }
          mw.Add(edge);
          if (!mw.IsDone()) throw new KernelError(t('feature.helixFailed', { why: 'MakeWire' }));
        }
      }

      if (!mw.IsDone()) throw new KernelError(t('feature.helixFailed', { why: 'MakeWireFinal' }));
      const wire = arena.own(mw.Wire());

      const props = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.LinearProperties(wire, props, false, false);
      const totalLength = props.Mass();

      // the ends from the curve's own equation, not from the order an explorer happens to visit the vertices in
      const at = (r: number, angle: number, z: number): Vec3 => [0, 1, 2].map((k) => center[k]! + r * (Math.cos(angle) * X[k]! + Math.sin(angle) * Y[k]!) + z * Z[k]!) as Vec3;
      const startPoint = at(radius, startAngle, 0);
      const endPoint = at(endRadius, startAngle + hand * 2 * Math.PI * revolutions, isSpiral ? 0 : rise);

      const shape = this.put(wire.Oriented(wire.Orientation()));
      return { shape, totalLength, startPoint, endPoint };
    } finally {
      arena.dispose();
    }
  }

  /**
   * Which integral a shape's faces call for (ADR 0241). The fixed Gauss rule is exact on planes and quadrics only.
   * - `knotted`: B-spline and the like. OCCT's adaptive rule (`eps`) follows their knots and its volume is good: 2e-8 on a loft of a sketch's closed splines, where the fixed rule is 30% off. Its centre
   *   and inertia there are 1e-4 mm and 4e-5 off (ADR 0244); on the fitted curve those lofts used to have they were 0.13 mm and 7%, and a B-spline face from elsewhere may be either.
   * - `swept`: an extruded or revolved curve, whatever other faces there are. The surface has no knots of its own but the spline in it has 33 to 45 spans: the adaptive rule is up to
   *   31% off, the fixed rule 2% on an extrusion and 10% on a revolution. Only span-wise Gauss-Kronrod is right.
   */
  private integralFor(shape: TopoDS_Shape, arena: Arena): 'analytic' | 'knotted' | 'swept' {
    const oc = this.oc;
    let kind: 'analytic' | 'knotted' = 'analytic';
    const ex = arena.own(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    for (; ex.More(); ex.Next()) {
      const face = arena.own(oc.TopoDS.Face(arena.own(ex.Current())));
      const ad = arena.own(new oc.BRepAdaptor_Surface(face, true));
      const type = String(ad.GetType()).replace('GeomAbs_', '').toLowerCase();
      if (type === 'surfaceofextrusion' || type === 'surfaceofrevolution') return 'swept';
      if (type === 'bsplinesurface' || type === 'beziersurface' || type === 'offsetsurface' || type === 'othersurface') kind = 'knotted';
    }
    return kind;
  }

  private massPropsOf(v: GProp_GProps, area: number, volume: number, arena: Arena): MassProps {
    const m = arena.own(v.MatrixOfInertia());
    const inertia: number[] = [];
    for (let r = 1; r <= 3; r++) for (let c = 1; c <= 3; c++) inertia.push(m.Value(r, c));
    return { volume, area, center: this.xyz(arena.own(v.CentreOfMass())), inertia };
  }

  /**
   * The volume by span-wise Gauss-Kronrod, on `swept` shapes: about 1e-9 at about the time of the adaptive rule on real parts; at 1e-6 a subtraction of two bodies is too coarse (sheet metal's
   * refold). 1e-8, because at 1e-7 a sketch's spline (C1 at its points, ADR 0244) was 1.5e-6 off its formula, against 6.7e-9 at 1e-8 for 20 % more time.
   */
  private sweptVolume(shape: TopoDS_Shape, arena: Arena): number {
    const p = arena.own(new this.oc.GProp_GProps());
    this.oc.BRepGProp.VolumePropertiesGK(shape, p, 1e-8, false, true, false, false, false);
    return p.Mass();
  }

  /**
   * What every rebuild and most code asks for (ADR 0241). The volume is right for every kind of face. The centre and inertia are only right on planes and quadrics: on spline faces they are
   * up to 0.36 mm and 7% off, so whoever shows them as a result calls `massPropsExact`. The area is the fixed rule's everywhere. `adaptive: false` is the fixed rule for all of it, `eps` the
   * adaptive rule for all of it.
   */
  /**
   * ∫ over `a`'s boundary of the distance to `b`'s (ADR 0248): to first order the volume between two near-equal solids seen from `a`, measured on the
   * exact surfaces without a boolean. Both are meshed first, with deflection `tolerance` (default: as `mesh`), which only chooses the faces near each point.
   */
  surfaceDeviation(a: ShapeId, b: ShapeId, tolerance?: number, allow?: { a?: readonly number[]; b?: readonly number[] }): Deviation {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const [sa, sb] = [this.get(a), this.get(b)];
      if (tolerance === undefined) {
        const box = arena.own(new oc.Bnd_Box());
        oc.BRepBndLib.Add(sa, box, false);
        const p = this.xyz(arena.own(box.CornerMin()));
        const q = this.xyz(arena.own(box.CornerMax()));
        tolerance = Math.min(1, Math.max(0.002, Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]) * 5e-4));
      }
      this.mesh(a, { tolerance });
      this.mesh(b, { tolerance });
      const faces = (s: TopoDS_Shape) => ShapeIndex.of(oc, s, T.FACE, arena).keys.map((f) => arena.own(oc.TopoDS.Face(f)));
      return surfaceDeviation(oc, faces(sa), faces(sb), tolerance, 100, allow);
    } finally {
      arena.dispose();
    }
  }

  /**
   * How far apart the shape's faces are where they meet (ADR 0249). Per edge (in `topology` order), the gap: at 9 points, the largest distance among the
   * edge's 3D curve and the edge on each of its faces (its pcurve carried onto that face's surface); 0 when within `FILE_TOLERANCE_FLOOR`. Per face, the
   * largest gap of its edges: the file does not say which of two faces that miss each other is off, so a solid whose faces really meet may move either
   * by that much. Measured, not `BRep_Tool.Tolerance`, which only ever grows. `volume` Σ τ_f · area_f, `area` Σ 2 τ_e · length_e.
   */
  fileTolerance(target: ShapeId): { faces: number[]; edges: number[]; volume: number; area: number; max: number; count: number } {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const s = this.get(target);
      const faces = ShapeIndex.of(oc, s, T.FACE, arena).keys.map((f) => arena.own(oc.TopoDS.Face(f)));
      const edges = ShapeIndex.of(oc, s, T.EDGE, arena);
      const topo = this.topology(target);
      const gaps = edges.keys.map((es, k) => {
        const e = arena.own(oc.TopoDS.Edge(es));
        if (oc.BRep_Tool.Degenerated(e)) return 0;
        const c3 = arena.own(new oc.BRepAdaptor_Curve(e));
        const on = topo.edges[k]!.faces.map((fi) => arena.own(new oc.BRepAdaptor_Curve(e, faces[fi]!)));
        const [a, b] = [c3.FirstParameter(), c3.LastParameter()];
        let g = 0;
        for (let i = 0; i <= 8; i++) {
          const u = a + ((b - a) * i) / 8;
          const pts = [c3, ...on].map((c) => arena.own(c.Value(u)));
          for (let x = 0; x < pts.length; x++) for (let y = x + 1; y < pts.length; y++) g = Math.max(g, pts[x]!.Distance(pts[y]!));
        }
        return g > FILE_TOLERANCE_FLOOR ? g : 0;
      });
      const out = topo.faces.map(() => 0);
      topo.edges.forEach((e, k) => { for (const fi of e.faces) out[fi] = Math.max(out[fi]!, gaps[k]!); });
      let volume = 0, area = 0;
      out.forEach((t, i) => (volume += t * topo.faces[i]!.area));
      gaps.forEach((t, i) => (area += 2 * t * topo.edges[i]!.length));
      return { faces: out, edges: gaps, volume, area, max: Math.max(0, ...out), count: out.filter((t) => t > 0).length };
    } finally {
      arena.dispose();
    }
  }

  /**
   * The shape's area to a relative precision `eps` (`BRepGProp.SurfaceProperties` with a bound), for comparing two shapes to 1e-6: the fixed rule
   * `massProps` uses is off by more than that on a plane with hundreds of B-spline holes (1.8e-6 on a 2,004-face plate, C1), the bounded one by 4e-8.
   * Surfaces of extrusion and revolution are first written as the B-spline surfaces they are (the same geometry): the bounded rule is wrong on them in
   * this build (4.4e-4 on the walls of an extruded B-spline outline, against 3e-9 for the same walls as B-spline surfaces).
   */
  surfaceArea(id: ShapeId, eps = 1e-9): number {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const s = arena.own(new oc.GProp_GProps());
      const as = arena.own(oc.ShapeCustom.ConvertToBSpline(this.get(id), true, true, false, false));
      oc.BRepGProp.SurfaceProperties(as, s, eps, false);
      return s.Mass();
    } finally {
      arena.dispose();
    }
  }

  massProps(id: ShapeId, options: { eps?: number; adaptive?: boolean } = {}): MassProps {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const shape = this.get(id);
      const kind = options.eps === undefined && (options.adaptive ?? true) ? this.integralFor(shape, arena) : 'analytic';
      const eps = options.eps ?? (kind === 'knotted' ? 1e-6 : undefined);
      const v = arena.own(new oc.GProp_GProps());
      if (eps !== undefined) oc.BRepGProp.VolumeProperties(shape, v, eps, false, false);
      else oc.BRepGProp.VolumeProperties(shape, v, false, false, false);
      const s = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.SurfaceProperties(shape, s, false, false);
      const swept = kind === 'swept' ? this.sweptVolume(shape, arena) : NaN;
      // a rebuild must not fail on a figure: what does not converge keeps the fixed rule's volume, which is what the part had before; massPropsExact says so instead
      return this.massPropsOf(v, s.Mass(), Number.isFinite(swept) ? swept : v.Mass(), arena);
    } finally {
      arena.dispose();
    }
  }

  /**
   * The volume alone by span-wise Gauss-Kronrod to 1e-9, for comparing two solids to 1e-6 whatever surfaces they have (ADR 1009). Measured on pairs of
   * the same solid from every kind of part recognition reads, at most 3e-7 apart; `massProps` is up to 8.4e-6 apart on crossing holes and its `eps`
   * rule at 1e-10 up to 3.6e-4 on spline walls. What does not converge has `massProps`' volume.
   */
  volume(id: ShapeId): number {
    const arena = new Arena();
    try {
      const p = arena.own(new this.oc.GProp_GProps());
      this.oc.BRepGProp.VolumePropertiesGK(this.get(id), p, 1e-9, false, true, false, false, false);
      const v = p.Mass();
      return Number.isFinite(v) ? v : this.massProps(id).volume;
    } finally {
      arena.dispose();
    }
  }

  /**
   * The figures of `massProps` with the centre and inertia integrated (ADR 0241): 1e-3 mm and 1.5e-4 of the truth at worst on a sketch's closed-spline extrusions (ADR 0244), at any distance from the origin, seconds on a real
   * part with spline faces. Planes and quadrics have their right figures already, and get them unchanged. The area is still the fixed rule's.
   */
  massPropsExact(id: ShapeId): MassProps {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const shape = this.get(id);
      const fast = this.massProps(id);
      if (this.integralFor(shape, arena) === 'analytic') return fast;
      const v = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.VolumePropertiesGK(shape, v, 1e-5, false, true, true, true, false);
      const out = this.massPropsOf(v, fast.area, fast.volume, arena);
      if (![v.Mass(), ...out.center, ...out.inertia].every(Number.isFinite)) throw new KernelError(t('kernel.massDiverged'));
      return out;
    } finally {
      arena.dispose();
    }
  }

  /** A face, edge or vertex of a shape as a shape of its own (by its number in the order of topology), to measure (E1.1). The caller releases it. */
  subShape(id: ShapeId, kind: 'face' | 'edge' | 'vertex', index: number): ShapeId {
    const arena = new Arena();
    const list = ShapeIndex.of(this.oc, this.get(id), kind === 'face' ? T.FACE : kind === 'edge' ? T.EDGE : T.VERTEX, arena);
    try {
      const sub = list.keys[index];
      if (!sub) throw new KernelError(t('measure.noElement'));
      return this.put(sub.Oriented(sub.Orientation()));
    } finally {
      list.dispose();
      arena.dispose();
    }
  }

  private sampler: InstanceType<OC['GCPnts_TangentialDeflection']> | null = null;
  private walker: InstanceType<OC['TopExp_Explorer']> | null = null;
  private reader: InstanceType<OC['BRepAdaptor_Curve']> | null = null;

  /**
   * Points along a curve, no farther apart than the angle and the chord allow. One object works them all out, because each one deleted leaves its points in the heap (ADR 1008 §19).
   * All eight arguments: `Initialize` with three never returns on some curves, and with six the binding takes the angle and the chord for the first and last parameter. The last
   * three are the ones OCCT takes when they are not given.
   */
  private along(curve: InstanceType<OC['BRepAdaptor_Curve']>, angular: number, chord: number): Vec3[] {
    const s = (this.sampler ??= new this.oc.GCPnts_TangentialDeflection());
    s.Initialize(curve, curve.FirstParameter(), curve.LastParameter(), angular, chord, 2, 1e-9, 1e-7);
    return Array.from({ length: s.NbPoints() }, (_, i): Vec3 => {
      const p = s.Value(i + 1);
      const out: Vec3 = [p.X(), p.Y(), p.Z()];
      p.delete();
      return out;
    });
  }

  /** The edges of flat lines (z left out), each as x, y, x, y …. One explorer and one curve read them all: each one deleted would keep what it read. */
  private edgeLines(lines: TopoDS_Shape, angular: number, chord: number): number[][] {
    const oc = this.oc;
    const out: number[][] = [];
    if (lines.IsNull()) return out;
    const E = oc.TopAbs_ShapeEnum;
    if (this.walker) this.walker.Init(lines, E.TopAbs_EDGE, E.TopAbs_SHAPE);
    else this.walker = new oc.TopExp_Explorer(lines, E.TopAbs_EDGE, E.TopAbs_SHAPE);
    const arena = new Arena();
    try {
      for (const ex = this.walker; ex.More(); ex.Next()) {
        const edge = arena.own(oc.TopoDS.Edge(arena.own(ex.Current())));
        if (oc.BRep_Tool.Degenerated(edge)) continue;
        if (this.reader) this.reader.Initialize(edge);
        else this.reader = new oc.BRepAdaptor_Curve(edge);
        const flat = this.along(this.reader, angular, chord).flatMap((p) => [p[0], p[1]]);
        if (flat.length >= 4) out.push(flat);
      }
      return out;
    } finally {
      arena.dispose();
    }
  }

  private extrema: InstanceType<OC['BRepExtrema_DistShapeShape']> | null = null;

  /**
   * The nearest points of two shapes. One object works out every distance, because each one deleted leaves some 9 KiB in the heap and has nothing to clear it with (ADR 1008 §19): read
   * the answer before the next call, and do not delete it. It holds the last two shapes until then.
   */
  private apart(a: TopoDS_Shape, b: TopoDS_Shape): InstanceType<OC['BRepExtrema_DistShapeShape']> {
    const d = (this.extrema ??= new this.oc.BRepExtrema_DistShapeShape());
    const range = new this.oc.Message_ProgressRange();
    try {
      d.LoadS1(a);
      d.LoadS2(b);
      d.Perform(range);
      return d;
    } catch (e) {
      // what a failed calculation leaves in it is not used again
      this.extrema = null;
      throw e;
    } finally {
      range.delete();
    }
  }

  /** The shortest distance between two shapes, exactly, whatever they are (a point and a face, a hole and a pin) (E1.1). */
  distance(a: ShapeId, b: ShapeId): Distance {
    const arena = new Arena();
    try {
      const d = this.apart(this.get(a), this.get(b));
      if (!d.IsDone() || d.NbSolution() < 1) throw new KernelError(t('measure.noDistance'));
      return { distance: d.Value(), pointA: this.xyz(arena.own(d.PointOnShape1(1))), pointB: this.xyz(arena.own(d.PointOnShape2(1))) };
    } finally {
      arena.dispose();
    }
  }

  /**
   * What two shapes have in common (E2.1): its volume, its centre of mass (from the same integration; null with no shape), and the shape itself (null when it is
   * empty or too small to be one: under minVolume). The caller releases the shape.
   */
  common(a: ShapeId, b: ShapeId, minVolume = 1e-6): { volume: number; center: Vec3 | null; shape: ShapeId | null } {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const mk = this.boolOp('common', this.get(a), this.get(b), t('body.common'), arena);
      const props = arena.own(new oc.GProp_GProps());
      const shape = mk.Shape();
      oc.BRepGProp.VolumeProperties(shape, props, false, false, false);
      const volume = props.Mass();
      if (!(volume > minVolume)) {
        shape.delete();
        return { volume: Math.max(0, volume), center: null, shape: null };
      }
      return { volume, center: this.xyz(arena.own(props.CentreOfMass())), shape: this.put(shape) };
    } finally {
      arena.dispose();
    }
  }

  /**
   * The pieces of the boundary of the cross-section of solid `id` with the rectangle `rect` of `frame` (sketch coordinates), each as it lies in the frame: a line,
   * an arc (with a point inside it, so that its way round is known), a full circle, a spline as its Bézier spans (exact, rational included), or `other` with the
   * curve type for anything else. The pieces are not ordered or chained: `@3db/regen` does that. The common of the solid and the rectangle is a boolean (AGENTS
   * §3.5: no zero-growth claim); every temporary is arena-owned. A point or pole off the plane (more than 1e-7 mm from it) is an error.
   */
  /**
   * As `sectionEdges`, but a wall that is a B-spline curve carried straight along the frame's normal gives that curve exactly (`NurbsSectionEdge`), read
   * from the wall's own surface, where `sectionEdges` gives the intersection's approximation of it (feature recognition, C1).
   */
  sectionCurves(id: ShapeId, frame: Frame, rect: { u0: number; u1: number; v0: number; v1: number }): (SectionEdge | NurbsSectionEdge)[] {
    const arena = new Arena();
    try {
      const corners: P2[] = [[rect.u0, rect.v0], [rect.u1, rect.v0], [rect.u1, rect.v1], [rect.u0, rect.v1]];
      const outer: Segment[] = corners.map((a, i) => ({ kind: 'line', a, b: corners[(i + 1) % 4]!, source: `r${i}` }));
      const face = this.profile(arena, frame, [{ outer, holes: [] }], new Map());
      const mk = this.boolOp('common', this.get(id), face, t('body.common'), arena);
      return this.readSectionEdges(arena.own(mk.Shape()), frame, arena, this.get(id));
    } finally {
      arena.dispose();
    }
  }

  sectionEdges(id: ShapeId, frame: Frame, rect: { u0: number; u1: number; v0: number; v1: number }): SectionEdge[] {
    const arena = new Arena();
    try {
      const corners: P2[] = [[rect.u0, rect.v0], [rect.u1, rect.v0], [rect.u1, rect.v1], [rect.u0, rect.v1]];
      const outer: Segment[] = corners.map((a, i) => ({ kind: 'line', a, b: corners[(i + 1) % 4]!, source: `r${i}` }));
      const face = this.profile(arena, frame, [{ outer, holes: [] }], new Map());
      const mk = this.boolOp('common', this.get(id), face, t('body.common'), arena);
      return this.readSectionEdges(arena.own(mk.Shape()), frame, arena) as SectionEdge[];
    } finally {
      arena.dispose();
    }
  }

  /**
   * When `face` is a B-spline or Bézier curve carried straight along `n` (a surface of extrusion along `n`, or a B-spline surface whose poles, seen along
   * `n`, are the same in every row with the same weights): that curve, moved along `n` onto the plane through `origin`. A plane square to `n` cuts such a
   * wall in exactly that curve, which the intersection itself only gives approximately (as many short straight pieces). Else null.
   */
  private extrudedCurveOf(face: TopoDS_Shape, origin: Vec3, n: Vec3, arena: Arena): Geom_BSplineCurve | null {
    const oc = this.oc;
    const onPlane = (p: Vec3): Vec3 => {
      const h = dot3(sub3(p, origin), n);
      return [p[0] - h * n[0], p[1] - h * n[1], p[2] - h * n[2]];
    };
    const ad = arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(face)), true));
    const kind = String(ad.GetType()).replace('GeomAbs_', '');
    if (kind === 'SurfaceOfExtrusion') {
      // a curve swept straight along a direction: when that is `n` and the curve a B-spline or a Bézier, it is the section's curve
      const d = this.xyz(arena.own(ad.Direction()));
      if (Math.abs(Math.abs(dot3(d, n)) - 1) > 1e-12) return null;
      const basis = arena.own(ad.BasisCurve());
      const bt = String(basis.GetType()).replace('GeomAbs_', '');
      if (bt !== 'BSplineCurve' && bt !== 'BezierCurve') return null;
      const curve = arena.own(bt === 'BSplineCurve' ? oc.GeomConvert.CurveToBSplineCurve(arena.own(basis.BSpline())) : oc.GeomConvert.CurveToBSplineCurve(arena.own(basis.Bezier())));
      for (let i = 1; i <= curve.NbPoles(); i++) curve.SetPole(i, this.pnt(arena, onPlane(this.xyz(arena.own(curve.Pole(i))))), curve.Weight(i));
      return curve;
    }
    if (kind !== 'BSplineSurface') return null;
    const s = arena.own(ad.BSpline());
    const [nu, nv] = [s.NbUPoles(), s.NbVPoles()];
    const pole = (i: number, j: number) => this.xyz(arena.own(s.Pole(i, j)));
    const size = Math.max(1, ...[pole(1, 1), pole(nu, nv)].map((p) => Math.hypot(...p)));
    // straight along `n` in V: every pole of a column, seen along n, where the column's first one is, with its weight (S(u, v) is then the curve of the
    // first row moved along n by some amount, whatever the degree or the spacing along n); likewise in U
    const straightIn = (alongV: boolean): boolean => {
      const [ni, nj] = alongV ? [nu, nv] : [nv, nu];
      const P = (i: number, j: number) => (alongV ? pole(i, j) : pole(j, i));
      const W = (i: number, j: number) => (alongV ? s.Weight(i, j) : s.Weight(j, i));
      if (nj < 2) return false;
      for (let i = 1; i <= ni; i++) {
        const first = onPlane(P(i, 1));
        for (let j = 2; j <= nj; j++) {
          if (Math.hypot(...sub3(onPlane(P(i, j)), first)) > 1e-12 * size) return false;
          if (Math.abs(W(i, j) - W(i, 1)) > 1e-12 * Math.abs(W(i, 1))) return false;
        }
      }
      return true;
    };
    const alongV = straightIn(true);
    if (!alongV && !straightIn(false)) return null;
    const iso = alongV ? s.VIso(ad.FirstVParameter()) : s.UIso(ad.FirstUParameter());
    const curve = arena.own(oc.GeomConvert.CurveToBSplineCurve(arena.own(iso)));
    for (let i = 1; i <= curve.NbPoles(); i++) curve.SetPole(i, this.pnt(arena, onPlane(this.xyz(arena.own(curve.Pole(i))))), curve.Weight(i));
    return curve;
  }

  /** The walls of `source` that are such curves carried straight along `n` (`extrudedCurveOf`), each curve on the plane through `origin`. */
  private extrudedCurves(source: TopoDS_Shape, origin: Vec3, n: Vec3, arena: Arena): Geom_BSplineCurve[] {
    const oc = this.oc;
    const out: Geom_BSplineCurve[] = [];
    for (const ex = arena.own(new oc.TopExp_Explorer(source, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) {
      const c = this.extrudedCurveOf(arena.own(ex.Current()), origin, n, arena);
      if (c) out.push(c);
    }
    return out;
  }

  /**
   * When `face` is a drafted wall along `n` (ADR 0255): a B-spline surface ruled one way (degree 1, two rows of poles), both rails flat on planes square to
   * `n` at different heights, and every point of the surface where the exact draft of its first rail puts it — at height h above that rail, `k·h` to one
   * side of it in the plane, square to it — to within `tol`. Measured at 9 × 9 points over the surface's parameter range. Then: the first rail, its height,
   * `k` (tan of the draft angle), the side (+1: toward curve′ × n), and the largest deviation measured. A wall with no lean (k ≤ 1e-9) is not one: it is
   * straight (`extrudedCurveOf`). Else null.
   */
  private draftedWallOf(face: TopoDS_Shape, n: Vec3, tol: number, arena: Arena): { rail: Geom_BSplineCurve; level: number; other: Geom_BSplineCurve; otherLevel: number; k: number; side: number; deviation: number } | null {
    const oc = this.oc;
    const ad = arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(face)), true));
    if (String(ad.GetType()).replace('GeomAbs_', '') !== 'BSplineSurface') return null;
    const s = arena.own(ad.BSpline());
    const ruledU = s.UDegree() === 1 && s.NbUPoles() === 2;
    const ruledV = s.VDegree() === 1 && s.NbVPoles() === 2;
    if (ruledU === ruledV) return null;
    const [u0, u1, v0, v1] = [ad.FirstUParameter(), ad.LastUParameter(), ad.FirstVParameter(), ad.LastVParameter()];
    if (![u0, u1, v0, v1].every(Number.isFinite)) return null;
    // the rails at the surface's own bounds, not the face's: on a wall trimmed by what it meets (a plate, a round along its foot) the isos at the face's
    // bounds are blends of the two rails some way up the wall (measured: 1.14 mm up, 4.2e-4 off any cubic); the surface's first rail is the drawn curve
    const full = arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(face)), false));
    const rails = (ruledU ? [s.UIso(full.FirstUParameter()), s.UIso(full.LastUParameter())] : [s.VIso(full.FirstVParameter()), s.VIso(full.LastVParameter())]).map((c) => arena.own(oc.GeomConvert.CurveToBSplineCurve(arena.own(c))));
    const [ra, rb] = rails as [Geom_BSplineCurve, Geom_BSplineCurve];
    // each rail on one plane square to n
    const levelOf = (c: Geom_BSplineCurve): number | null => {
      const hs: number[] = [];
      for (let i = 1; i <= c.NbPoles(); i++) hs.push(dot3(this.xyz(arena.own(c.Pole(i))), n));
      const size = Math.max(1, ...hs.map(Math.abs));
      return Math.max(...hs) - Math.min(...hs) <= 1e-9 * size ? hs[0]! : null;
    };
    const ha = levelOf(ra);
    const hb = levelOf(rb);
    if (ha === null || hb === null || Math.abs(hb - ha) <= 1e-9) return null;
    const t0 = ra.FirstParameter();
    const t1 = ra.LastParameter();
    const pr = arena.own(new oc.GeomAPI_ProjectPointOnCurve());
    pr.Init(ra, t0, t1);
    const g = arena.own(new oc.gp_Pnt());
    const P = arena.own(new oc.gp_Pnt());
    const T = arena.own(new oc.gp_Vec());
    // the signed distance of a point, carried down to the rail's plane, from the rail: + toward curve′ × n; null when its foot is not inside the rail
    const offsetOf = (p: Vec3): { off: number; h: number } | null => {
      const h = dot3(p, n) - ha;
      const q: Vec3 = [p[0] - h * n[0], p[1] - h * n[1], p[2] - h * n[2]];
      g.SetX(q[0]);
      g.SetY(q[1]);
      g.SetZ(q[2]);
      pr.Perform(g);
      if (pr.NbPoints() === 0) return null;
      const t = pr.LowerDistanceParameter();
      if (t <= t0 + 1e-9 * (t1 - t0) || t >= t1 - 1e-9 * (t1 - t0)) return null;
      ra.D1(t, P, T);
      const left = cross3([T.X(), T.Y(), T.Z()], n);
      const l = Math.hypot(...left);
      if (l <= 1e-12) return null;
      return { off: dot3(sub3(q, [P.X(), P.Y(), P.Z()]), left) / l, h };
    };
    const Q = arena.own(new oc.gp_Pnt());
    const samples: { off: number; h: number }[] = [];
    for (let i = 0; i < 9; i++) {
      for (let j = 0; j < 9; j++) {
        ad.D0(u0 + ((u1 - u0) * (i + 0.5)) / 9, v0 + ((v1 - v0) * (j + 0.5)) / 9, Q);
        const o = offsetOf([Q.X(), Q.Y(), Q.Z()]);
        if (o) samples.push(o);
      }
    }
    if (samples.length < 40) return null;
    // the lean: least squares of off = kk·h through the origin (kk signed)
    const kk = samples.reduce((a, x) => a + x.off * x.h, 0) / samples.reduce((a, x) => a + x.h * x.h, 0);
    // a lean whose whole offset over the wall's height is within the tolerance cannot be told from none: that wall is straight, read as one (measured:
    // a loft nudged 1e-8 off straight was read as drafted by 1e-9 rad and so taken off the straight walls' approximation, ADR 0243)
    if (!(Math.abs(kk) * Math.abs(hb - ha) > tol)) return null;
    const deviation = Math.max(...samples.map((x) => Math.abs(x.off - kk * x.h)));
    if (!(deviation <= tol)) return null;
    return { rail: ra, level: ha, other: rb, otherLevel: hb, k: Math.abs(kk), side: Math.sign(kk), deviation };
  }

  /**
   * The curve a drafted wall (`draftedWallOf`) makes on the plane through `origin` square to `n`, exactly: its first rail moved onto that plane and
   * offset in it by k·h (`Geom_OffsetCurve`, the C0 check off: a rail read off a ruled B-spline carries knots of full multiplicity where it is smooth).
   * Not approximated here: only the stretch a section needs is (`draftedSectionCurve`), as the whole rail runs on past the wall's corners where it
   * was extended, its curvature jumping there for real. Null when the face is no drafted wall.
   */
  private draftedCurveAt(face: TopoDS_Shape, origin: Vec3, n: Vec3, tol: number, arena: Arena): Geom_OffsetCurve | null {
    const oc = this.oc;
    const wall = this.draftedWallOf(face, n, tol, arena);
    if (!wall) return null;
    // from the nearer rail (each is the other's offset: the formula is the same from either), so on a rail's own plane it is that rail, moved by nothing
    const at = dot3(origin, n);
    const [from, level] = Math.abs(at - wall.otherLevel) < Math.abs(at - wall.level) ? [wall.other, wall.otherLevel] : [wall.rail, wall.level];
    const h = at - level;
    const rail = arena.own(oc.GeomConvert.CurveToBSplineCurve(from));
    rail.Translate(arena.own(new oc.gp_Vec(n[0] * h, n[1] * h, n[2] * h)));
    // Geom_OffsetCurve moves by d along curve′ × V; with V = n that is the + side here
    return arena.own(new oc.Geom_OffsetCurve(rail, wall.side * wall.k * h, arena.own(new oc.gp_Dir(n[0], n[1], n[2])), true));
  }

  /** The exact curves of every drafted wall of `source` on the plane through `origin` square to `n` (`draftedCurveAt`). */
  private draftedCurves(source: TopoDS_Shape, origin: Vec3, n: Vec3, arena: Arena): Geom_OffsetCurve[] {
    const oc = this.oc;
    const out: Geom_OffsetCurve[] = [];
    for (const ex = arena.own(new oc.TopExp_Explorer(source, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) {
      const c = this.draftedCurveAt(arena.own(ex.Current()), origin, n, DRAFTED_WALL_READ, arena);
      if (c) out.push(c);
    }
    return out;
  }

  /**
   * ADR 0255: the stretch of one of `curves` (drafted walls' exact curves on a plane) from `a` to `b` (both on it within `endTol`) through `mid` (within
   * `midTol`, its foot between theirs), as a section's NURBS piece. Only that stretch is approximated, so the wall's extensions past its corners, where
   * the curvature jumps, are not in it: C2, degree at most 8, to 1e-7, the knots it does not need taken out to 1e-7, used when within `DRAFTED_WALL_READ`
   * measured at 200 points (a curve read so makes a wall OCCT's fillet runs along: one with knots of full multiplicity, or needlessly fine, does not);
   * else C0 to 1e-9 when within 1e-7 measured. The approximations' own reported errors are not used: measured, they are off both ways (3.8e-6
   * reported, 5.3e-10 measured; 1.1e-6 reported, 7.3e-3 measured). Else null.
   */
  private draftedSectionCurve(curves: Geom_OffsetCurve[], a: Vec3, b: Vec3, mid: Vec3, local: (p: Vec3) => [number, number], arena: Arena, endTol: number, midTol: number): NurbsSectionEdge | null {
    const oc = this.oc;
    const P = arena.own(new oc.gp_Pnt());
    for (const c of curves) {
      const foot = (p: Vec3, tol: number): number | null => {
        const pr = arena.own(new oc.GeomAPI_ProjectPointOnCurve(this.pnt(arena, p), c));
        return pr.NbPoints() > 0 && pr.LowerDistance() <= tol ? pr.LowerDistanceParameter() : null;
      };
      const ua = foot(a, endTol);
      const ub = foot(b, endTol);
      if (ua === null || ub === null || Math.abs(ua - ub) <= 1e-12) continue;
      const um = foot(mid, midTol);
      let [lo, hi] = [Math.min(ua, ub), Math.max(ua, ub)];
      if (um === null || um < lo || um > hi) continue;
      // A corner is where the rail turns from the profile's curve into its extension past the corner (a line: the curvature jumps there). The foot of
      // the corner lands within ~1e-9 of that knot, a sliver past it bringing the jump into the stretch, and the approximation then crowds its knots at
      // the end (measured: spans down to ~1e-9, poles bunched there, and a kink of radius 4e-4 mm once the sketch solver moved them by ~1e-10). Each end
      // within 1e-7 of the range of a knot of the rail (the offset's parameter is the rail's) is put on it.
      const basis = arena.own(oc.GeomConvert.CurveToBSplineCurve(arena.own(c.BasisCurve())));
      const snap = (u: number): number => {
        let best = u;
        let gap = 1e-7 * (hi - lo);
        for (let i = 1; i <= basis.NbKnots(); i++) {
          const d = Math.abs(basis.Knot(i) - u);
          if (d <= gap) {
            best = basis.Knot(i);
            gap = d;
          }
        }
        return best;
      };
      [lo, hi] = [snap(lo), snap(hi)];
      const stretch = arena.own(new oc.Geom_TrimmedCurve(c, lo, hi, true, true));
      const within = (bs: Geom_BSplineCurve, tol: number): boolean => {
        const pr = arena.own(new oc.GeomAPI_ProjectPointOnCurve());
        pr.Init(bs, bs.FirstParameter(), bs.LastParameter());
        for (let i = 0; i <= 200; i++) {
          stretch.D0(lo + ((hi - lo) * i) / 200, P);
          pr.Perform(P);
          if (!(pr.NbPoints() > 0 && pr.LowerDistance() <= tol)) return false;
        }
        return true;
      };
      let piece: Geom_BSplineCurve | null = null;
      // On a rail's own plane (where the profile's sketch goes, at the bottom of the layer) the curve is that rail. A wall this program drafted carries the
      // drawn curve there (a Catmull-Rom cubic, C1), raised to degree 13 or 14 with the far rail's knots merged in: brought back to a C1 cubic to 1e-9, it
      // is the drawn curve again, which a wall drafted from it takes as the original did (the rail as it is, or a C2 or a finely interpolated curve, made a
      // wall the rebuild's own approximation or OCCT's fillet failed on)
      if (Math.abs(c.Offset()) <= 1e-12) {
        // each span of the rail between its knots, from its ends' points and derivatives (a cubic Hermite span), a C1 cubic with double knots; then every
        // knot the curve does not need taken out to 1e-9, which leaves the drawn curve's own. Exact when the rail is a cubic in each span (as a raised
        // cubic is); else it is not within 1e-9 and is not used
        const us = [lo];
        for (let i = 1; i <= basis.NbKnots(); i++) if (basis.Knot(i) > lo + 1e-9 * (hi - lo) && basis.Knot(i) < hi - 1e-9 * (hi - lo)) us.push(basis.Knot(i));
        us.push(hi);
        const D = arena.own(new oc.gp_Vec());
        const at = (u: number): { p: Vec3; d: Vec3 } => {
          basis.D1(u, P, D);
          return { p: [P.X(), P.Y(), P.Z()], d: [D.X(), D.Y(), D.Z()] };
        };
        const ends = us.map(at);
        const nSpans = us.length - 1;
        const poles = arena.own(new oc.NCollection_Array1_gp_Pnt(1, 2 * nSpans + 2));
        poles.SetValue(1, this.pnt(arena, ends[0]!.p));
        for (let i = 0; i < nSpans; i++) {
          const dl = (us[i + 1]! - us[i]!) / 3;
          poles.SetValue(2 * i + 2, this.pnt(arena, add(ends[i]!.p, ends[i]!.d, dl)));
          poles.SetValue(2 * i + 3, this.pnt(arena, add(ends[i + 1]!.p, ends[i + 1]!.d, -dl)));
        }
        poles.SetValue(2 * nSpans + 2, this.pnt(arena, ends[nSpans]!.p));
        const knots = arena.own(new oc.NCollection_Array1_double(1, us.length));
        const mults = arena.own(new oc.NCollection_Array1_int(1, us.length));
        us.forEach((u, i) => {
          knots.SetValue(i + 1, u);
          mults.SetValue(i + 1, i === 0 || i === us.length - 1 ? 4 : 2);
        });
        try {
          const t = arena.own(new oc.Geom_BSplineCurve(poles, knots, mults, 3, false));
          for (let i = t.NbKnots() - 1; i >= 2; i--) t.RemoveKnot(i, 0, 1e-9);
          if (within(t, 1e-9)) piece = t;
        } catch (err) {
          rethrowTrap(err);
        }
      }
      if (!piece) try {
        // C2 by interpolation: a cubic through evenly spaced points of the stretch, its end tangents taken just inside it, with as many points as make it
        // hold (25 doubled up to 400). An approximation (GeomConvert_ApproxCurve) crowded its knots at the ends instead (spans down to ~1e-9, poles bunched
        // there, a kink of radius 4e-4 mm once a sketch solver moved them by ~1e-10).
        const V = arena.own(new oc.gp_Vec());
        const tangent = (u: number) => {
          stretch.D1(u, P, V);
          return arena.own(new oc.gp_Vec(V.X(), V.Y(), V.Z()));
        };
        for (let m = 25; m <= 400 && !piece; m *= 2) {
          const pts = arena.own(new oc.NCollection_Array1_gp_Pnt(1, m));
          for (let i = 0; i < m; i++) {
            stretch.D0(lo + ((hi - lo) * i) / (m - 1), P);
            pts.SetValue(i + 1, P);
          }
          const ip = arena.own(new oc.GeomAPI_Interpolate(arena.own(new oc.NCollection_HArray1_gp_Pnt(pts)), false, 1e-12));
          const eps = 1e-6 * (hi - lo);
          ip.Load(tangent(lo + eps), tangent(hi - eps), true);
          ip.Perform();
          if (!ip.IsDone()) continue;
          const t = arena.own(ip.Curve());
          if (within(t, DRAFTED_WALL_READ)) piece = t;
        }
        if (!piece) {
          // C0, measured within 1e-7. Asked for 1e-9 at degree 14 in 200 segments it chased a curvature jump inside the stretch (where the profile curve
          // turns into its extension past a corner) and came out 6.9e-2 off; at 1e-8 in 400, 3.25e-3 off on another stretch, where degree 8 came within
          // 8e-9 (measured): so a few in turn
          for (const [tol, deg] of [[1e-8, 8], [1e-7, 14], [1e-8, 14]] as const) {
            if (piece) break;
            const c0 = arena.own(new oc.GeomConvert_ApproxCurve(stretch, tol, oc.GeomAbs_Shape.GeomAbs_C0, 400, deg));
            if (!c0.IsDone()) continue;
            const t = arena.own(c0.Curve());
            if (within(t, 1e-7)) piece = t;
          }
        }
      } catch (err) {
        rethrowTrap(err);
      }
      if (!piece) continue;
      const rev = ua > ub;
      const np = piece.NbPoles();
      const idx = (i: number) => (rev ? np + 1 - i : i);
      const poles: [number, number][] = [];
      const weights: number[] = [];
      for (let i = 1; i <= np; i++) {
        poles.push(local(this.xyz(arena.own(piece.Pole(idx(i))))));
        weights.push(piece.Weight(idx(i)));
      }
      const nk = piece.NbKnots();
      const k0 = piece.Knot(1);
      const k1 = piece.Knot(nk);
      const knots: number[] = [];
      const mults: number[] = [];
      for (let i = 1; i <= nk; i++) {
        const j = rev ? nk + 1 - i : i;
        knots.push(rev ? k0 + k1 - piece.Knot(j) : piece.Knot(j));
        mults.push(piece.Multiplicity(j));
      }
      return { kind: 'nurbs', degree: piece.Degree(), poles, ...(piece.IsRational() ? { weights } : {}), knots, mults, a: poles[0]!, b: poles[np - 1]! };
    }
    return null;
  }


  /**
   * ADR 0255: the exact curve a wall of `id` makes on the plane of `frame` (a B-spline wall carried straight, or a drafted one, read across its whole
   * surface: `extrudedCurves`), from `a` to `b` (both on it within 1e-7) passing within `midTol` of `mid`, in the frame's coordinates, as a
   * section's NURBS piece. A drafted layer's bottom is made this way: its spline walls' curves there, between the corners the body has there. Else null.
   */
  wallCurveBetween(id: ShapeId, frame: Frame, a: P2, b: P2, mid: P2, midTol: number): NurbsSectionEdge | null {
    if (!(Number.isFinite(midTol) && midTol > 0)) return null;
    const arena = new Arena();
    try {
      const l = Math.hypot(...frame.normal);
      const n: Vec3 = [frame.normal[0] / l, frame.normal[1] / l, frame.normal[2] / l];
      const world = (p: P2): Vec3 => [0, 1, 2].map((i) => frame.origin[i]! + p[0] * frame.xDir[i]! + p[1] * frame.yDir[i]!) as Vec3;
      const local = (p: Vec3): P2 => {
        const d = sub3(p, frame.origin);
        return [dot3(d, frame.xDir), dot3(d, frame.yDir)];
      };
      const straight = this.extrudedCurves(this.get(id), frame.origin, n, arena);
      const exact = straight.length ? this.exactSectionCurve(straight, world(a), world(b), world(mid), local, arena, new Map(), 1e-7, midTol) : null;
      if (exact) return exact;
      const drafted = this.draftedCurves(this.get(id), frame.origin, n, arena);
      return drafted.length ? this.draftedSectionCurve(drafted, world(a), world(b), world(mid), local, arena, 1e-7, midTol) : null;
    } finally {
      arena.dispose();
    }
  }

  /**
   * The curve a wall along `d` is drawn from (ADR 0259): for a wall drafted along `d` (ADR 0255, `draftedWallOf`, to within `tol` mm), the surface's own
   * first rail and the height (along unit `d`) of the plane it lies in; for a straight wall (`extrudedCurveOf`), its curve moved onto the plane at
   * height `at`. The poles are in space. These are the curves the file holds, with their own poles: a section of the wall at another height is an
   * approximation with many more (measured, ADR 0259: 105 to 402 poles of degree 3 or 8 against the drawn curve's 5 to 7). A drafted wall's rail runs on
   * past where the wall was drawn to (ADR 0251 carries a spline on beyond its ends): given `between`, the planes that close the wall's ends, the curve is
   * cut to the stretch between the first and the last place it crosses them. Null when the face is neither, or does not cross them twice.
   */
  wallRail(target: ShapeId, faceIndex: number, d: Vec3, tol: number, at: number, between: { point: Vec3; normal: Vec3 }[] = []): { level: number; degree: number; poles: Vec3[]; weights?: number[]; knots: number[]; mults: number[] } | null {
    if (!(Number.isFinite(tol) && tol > 0) || !Number.isFinite(at)) return null;
    const oc = this.oc;
    const arena = new Arena();
    try {
      const face = ShapeIndex.of(oc, this.get(target), T.FACE, arena).keys[faceIndex];
      if (!face) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
      const l = Math.hypot(...d);
      const n: Vec3 = [d[0] / l, d[1] / l, d[2] / l];
      let curve: Geom_BSplineCurve | null = null;
      let level = at;
      const wall = this.draftedWallOf(face, n, tol, arena);
      if (wall) {
        curve = wall.rail;
        level = wall.level;
      } else {
        curve = this.extrudedCurveOf(face, [n[0] * at, n[1] * at, n[2] * at], n, arena);
      }
      if (!curve) return null;
      if (between.length) {
        // where the curve crosses the planes: sign changes of the distance on a fine sampling, each found by bisection
        const t0 = curve.FirstParameter();
        const t1 = curve.LastParameter();
        const P = arena.own(new oc.gp_Pnt());
        const off = (u: number, pl: { point: Vec3; normal: Vec3 }) => {
          curve!.D0(u, P);
          return dot3(sub3([P.X(), P.Y(), P.Z()], pl.point), pl.normal);
        };
        const hits: number[] = [];
        const N = 2000;
        for (const pl of between) {
          let ua = t0;
          let fa = off(ua, pl);
          for (let i = 1; i <= N; i++) {
            const ub = t0 + ((t1 - t0) * i) / N;
            const fb = off(ub, pl);
            // on the plane to within the kernel's own precision (a straight wall's curve ends exactly where the planes close it)
            if (Math.abs(fa) <= 1e-7) hits.push(ua);
            else if (fa * fb < 0) {
              let [x0, x1, f0] = [ua, ub, fa];
              for (let k = 0; k < 80; k++) {
                const xm = (x0 + x1) / 2;
                const fm = off(xm, pl);
                if (f0 * fm <= 0) x1 = xm;
                else [x0, f0] = [xm, fm];
              }
              hits.push((x0 + x1) / 2);
            }
            [ua, fa] = [ub, fb];
          }
          if (Math.abs(fa) <= 1e-7) hits.push(ua);
        }
        if (hits.length < 2) return null;
        const [a, b] = [Math.min(...hits), Math.max(...hits)];
        if (!(b - a > 1e-9 * (t1 - t0))) return null;
        curve.Segment(a, b);
      }
      // the knots the curve does not need, taken out to 1e-9 mm: the rail is the drawn curve joined to its extensions and approximated again (ADR 0251),
      // hundreds of poles where it was drawn with a handful; offsetting all of them again when the cut is rebuilt fails to approximate (measured, ADR 0259)
      for (let i = curve.NbKnots() - 1; i >= 2; i--) curve.RemoveKnot(i, 0, 1e-9);
      const poles: Vec3[] = [];
      const weights: number[] = [];
      for (let i = 1; i <= curve.NbPoles(); i++) {
        poles.push(this.xyz(arena.own(curve.Pole(i))));
        weights.push(curve.Weight(i));
      }
      const knots: number[] = [];
      const mults: number[] = [];
      for (let i = 1; i <= curve.NbKnots(); i++) {
        knots.push(curve.Knot(i));
        mults.push(curve.Multiplicity(i));
      }
      return { level, degree: curve.Degree(), poles, ...(curve.IsRational() ? { weights } : {}), knots, mults };
    } finally {
      arena.dispose();
    }
  }

  /**
   * Whether the face is flat (ADR 0259): its surface on one plane to within `tol` mm (`GeomLib_IsPlanarSurface`). A face of any kind: a loft between two
   * straight edges on one plane, or a file's B-spline that is flat, has no plane of its own in `topology`. The plane, or null.
   */
  flatFace(target: ShapeId, faceIndex: number, tol: number): { point: Vec3; normal: Vec3 } | null {
    if (!(Number.isFinite(tol) && tol > 0)) return null;
    const oc = this.oc;
    const arena = new Arena();
    try {
      const face = ShapeIndex.of(oc, this.get(target), T.FACE, arena).keys[faceIndex];
      if (!face) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
      const surface = arena.own(oc.BRep_Tool.Surface(arena.own(oc.TopoDS.Face(face))));
      const is = arena.own(new oc.GeomLib_IsPlanarSurface(surface, tol));
      if (!is.IsPlanar()) return null;
      const pln = arena.own(is.Plan());
      const point = this.xyz(arena.own(pln.Location()));
      const dir = arena.own(arena.own(pln.Axis()).Direction());
      return { point, normal: [dir.X(), dir.Y(), dir.Z()] };
    } finally {
      arena.dispose();
    }
  }

  /**
   * The two rails of a ruled wall (ADR 0259): a B-spline surface ruled one way (degree 1, two rows of poles), each rail flat on a plane of its own, the
   * planes in any direction (part-3's A walls: 27.98 degrees apart, design doc 6o-A). Each rail as fitted to its plane (least squares over 64 points)
   * and moved onto it (its poles moved: the move is affine, so the curve moves with them), with how far it was off. The rails keep their parameters,
   * which pair the points the rulings join, so neither is cut or has knots taken out (DEV_LOG 2026-11-16: taking a knot out of one rail skews the
   * rulings). Then the largest distance, at 9 x 9 points inside the face, from the wall to the ruled surface between the moved rails at the same
   * parameters. Null when the face is not ruled that way.
   */
  ruledRails(target: ShapeId, faceIndex: number): { rails: { point: Vec3; normal: Vec3; off: number; degree: number; poles: Vec3[]; weights?: number[]; knots: number[]; mults: number[] }[]; deviation: number } | null {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const face = ShapeIndex.of(oc, this.get(target), T.FACE, arena).keys[faceIndex];
      if (!face) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
      const ad = arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(face)), true));
      if (String(ad.GetType()).replace('GeomAbs_', '') !== 'BSplineSurface') return null;
      const s = arena.own(ad.BSpline());
      const ruledU = s.UDegree() === 1 && s.NbUPoles() === 2;
      const ruledV = s.VDegree() === 1 && s.NbVPoles() === 2;
      if (ruledU === ruledV) return null;
      const full = arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(face)), false));
      const [r0, r1] = ruledU ? [full.FirstUParameter(), full.LastUParameter()] : [full.FirstVParameter(), full.LastVParameter()];
      if (![r0, r1].every(Number.isFinite) || !(r1 > r0)) return null;
      const rails = [r0, r1].map((x) => arena.own(oc.GeomConvert.CurveToBSplineCurve(arena.own(ruledU ? s.UIso(x) : s.VIso(x)), oc.Convert_ParameterisationType.Convert_TgtThetaOver2))) as Geom_BSplineCurve[];
      const P = arena.own(new oc.gp_Pnt());
      const planes: { point: Vec3; normal: Vec3; worst: number }[] = [];
      for (const c of rails) {
        const [t0, t1] = [c.FirstParameter(), c.LastParameter()];
        const pts: Vec3[] = [];
        for (let i = 0; i <= 63; i++) {
          c.D0(t0 + ((t1 - t0) * i) / 63, P);
          pts.push([P.X(), P.Y(), P.Z()]);
        }
        const f = fitPlane(pts);
        if (!f) return null;
        planes.push(f);
      }
      const onto = (p: Vec3, pl: { point: Vec3; normal: Vec3 }): Vec3 => sub3(p, scale3(pl.normal, dot3(sub3(p, pl.point), pl.normal)));
      const out = rails.map((c, k) => {
        const pl = planes[k]!;
        const poles: Vec3[] = [];
        const weights: number[] = [];
        for (let i = 1; i <= c.NbPoles(); i++) {
          poles.push(onto(this.xyz(arena.own(c.Pole(i))), pl));
          weights.push(c.Weight(i));
        }
        const knots: number[] = [];
        const mults: number[] = [];
        for (let i = 1; i <= c.NbKnots(); i++) {
          knots.push(c.Knot(i));
          mults.push(c.Multiplicity(i));
        }
        return { point: pl.point, normal: pl.normal, off: pl.worst, degree: c.Degree(), poles, ...(c.IsRational() ? { weights } : {}), knots, mults };
      });
      // the wall against the ruled surface between the moved rails, point for point
      const [u0, u1, v0, v1] = [ad.FirstUParameter(), ad.LastUParameter(), ad.FirstVParameter(), ad.LastVParameter()];
      if (![u0, u1, v0, v1].every(Number.isFinite)) return null;
      let deviation = 0;
      const Q = arena.own(new oc.gp_Pnt());
      for (let i = 0; i < 9; i++) {
        for (let j = 0; j < 9; j++) {
          const [u, v] = [u0 + ((u1 - u0) * (i + 0.5)) / 9, v0 + ((v1 - v0) * (j + 0.5)) / 9];
          ad.D0(u, v, Q);
          const [along, across] = ruledU ? [v, u] : [u, v];
          const f = (across - r0) / (r1 - r0);
          rails[0]!.D0(along, P);
          const a = onto([P.X(), P.Y(), P.Z()], planes[0]!);
          rails[1]!.D0(along, P);
          const b = onto([P.X(), P.Y(), P.Z()], planes[1]!);
          const m: Vec3 = [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f, a[2] + (b[2] - a[2]) * f];
          deviation = Math.max(deviation, Math.hypot(...sub3([Q.X(), Q.Y(), Q.Z()], m)));
        }
      }
      return { rails: out, deviation };
    } finally {
      arena.dispose();
    }
  }

  /**
   * Whether face `faceIndex` is a wall drafted along `d` (ADR 0255, `draftedWallOf`) to within `tol` mm: its lean in radians, signed as a plane's in
   * recognition (+ when its outward normal has a component along `d`), and the largest deviation from the exact draft measured. Else null.
   */
  faceDraftedAlong(target: ShapeId, faceIndex: number, d: Vec3, tol: number): { lean: number; deviation: number } | null {
    if (!(Number.isFinite(tol) && tol > 0)) throw new KernelError(t('kernel.draftedTolerance'));
    const oc = this.oc;
    const arena = new Arena();
    try {
      const face = ShapeIndex.of(oc, this.get(target), T.FACE, arena).keys[faceIndex];
      if (!face) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
      const l = Math.hypot(...d);
      const n: Vec3 = [d[0] / l, d[1] / l, d[2] / l];
      const wall = this.draftedWallOf(face, n, tol, arena);
      if (!wall) return null;
      // the outward normal at the middle of the face, for the sign
      const f = arena.own(oc.TopoDS.Face(face));
      const ad = arena.own(new oc.BRepAdaptor_Surface(f, true));
      const P = arena.own(new oc.gp_Pnt());
      const U = arena.own(new oc.gp_Vec());
      const V = arena.own(new oc.gp_Vec());
      ad.D1((ad.FirstUParameter() + ad.LastUParameter()) / 2, (ad.FirstVParameter() + ad.LastVParameter()) / 2, P, U, V);
      const c = cross3([U.X(), U.Y(), U.Z()], [V.X(), V.Y(), V.Z()]);
      const out = f.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED ? -1 : 1;
      const axial = (out * dot3(c, n)) / Math.hypot(...c);
      return { lean: Math.sign(axial) * Math.atan(wall.k), deviation: wall.deviation };
    } finally {
      arena.dispose();
    }
  }

  /**
   * C2: whether face `faceIndex`'s lines of one parameter are arcs of one circle size, the first thing `rollingBall` asks (and the cheap one: no support
   * is projected onto): their radius, and the parameter they run along. Else null.
   */
  arcSections(target: ShapeId, faceIndex: number): { radius: number; across: 'u' | 'v' } | null {
    const arena = new Arena();
    try {
      const x = ShapeIndex.of(this.oc, this.get(target), T.FACE, arena).keys[faceIndex];
      if (!x) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
      return arcSections(this.oc, arena.own(this.oc.TopoDS.Face(x)));
    } finally {
      arena.dispose();
    }
  }

  /**
   * C2: whether face `faceIndex` is a rolling-ball round of one radius between faces `supports` (sections arcs of one radius, the ball's centre that far
   * from both supports' surfaces to within `tol` mm): its radius, whether it is on an outside edge (`convex`), and how far off it is. Else null.
   */
  rollingBall(target: ShapeId, faceIndex: number, supports: [number, number], tol: number): { radius: number; convex: boolean; deviation: number } | null {
    const arena = new Arena();
    try {
      const faces = ShapeIndex.of(this.oc, this.get(target), T.FACE, arena).keys;
      const [f, a, b] = [faceIndex, ...supports].map((i) => {
        const x = faces[i];
        if (!x) throw new KernelError(t('edit.faceOutOfRange', { index: i }));
        return arena.own(this.oc.TopoDS.Face(x));
      });
      // one support per face of this shape, kept until it is released: recognition asks each tangent pair of faces, and a projector set up anew on a
      // B-spline keeps heap each time — on a wall cut at its joints (ADR 0265), whose pieces and their rounds are each other's supports, freeRounds grew
      // the heap 665 MiB in 22 s (rolling-ball fuzz seed 42, 2026-11-25)
      const kept = this.supports.get(target) ?? new Map<number, Support>();
      this.supports.set(target, kept);
      const byFace = new Map([[supports[0], a], [supports[1], b]]);
      const supportFor = (face: any) => {
        const i = [...byFace].find(([, g]) => g === face)![0];
        let s = kept.get(i);
        if (!s) { s = supportOf(this.oc, face); kept.set(i, s); }
        return s;
      };
      return rollingBall(this.oc, f, a, b, tol, supportFor);
    } finally {
      arena.dispose();
    }
  }

  /**
   * C2.8: the sharp edge a round (face `roundFace`) between faces `supports` took off, without taking it off: their surfaces intersected, the branch along
   * the round, `n` points on it from where the round starts to where it ends (all of it when the round goes round). Null when they do not meet near it.
   */
  sharpEdge(target: ShapeId, roundFace: number, supports: [number, number], n = 33): { points: Vec3[]; closed: boolean } | null {
    const arena = new Arena();
    try {
      const faces = ShapeIndex.of(this.oc, this.get(target), T.FACE, arena).keys;
      const [f, a, b] = [roundFace, ...supports].map((i) => {
        const x = faces[i];
        if (!x) throw new KernelError(t('edit.faceOutOfRange', { index: i }));
        return arena.own(this.oc.TopoDS.Face(x));
      });
      return sharpCurve(this.oc, f, a, b, n);
    } finally {
      arena.dispose();
    }
  }

  /**
   * C2.10: each point's distance to edge `edgeIndex` — to the surfaces of the faces that meet there, not to the edge's (possibly approximated) curve —
   * where its foot is inside the edge, or null where it is past the edge's ends.
   */
  distancesToEdge(target: ShapeId, edgeIndex: number, points: readonly Vec3[]): (number | null)[] {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const shape = this.get(target);
      const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
      const e = edges.keys[edgeIndex];
      if (!e) throw new KernelError(t('kernel.edgeOutOfRange', { index: edgeIndex }));
      const faces = ShapeIndex.of(oc, shape, T.FACE, arena).keys.filter((f) => {
        for (const ex = arena.own(new oc.TopExp_Explorer(f, T.EDGE as never, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) {
          const c = ex.Current();
          const hit = edges.indexOf(c) === edgeIndex;
          c.delete();
          if (hit) return true;
        }
        return false;
      }).map((f) => arena.own(oc.TopoDS.Face(f)));
      return distancesToEdge(oc, arena.own(oc.TopoDS.Edge(e)), points, faces);
    } finally {
      arena.dispose();
    }
  }

  /** Whether a face is a B-spline or Bézier curve carried exactly straight along `d` (its section square to `d` is then read exactly, C1). */
  faceExtrudedAlong(target: ShapeId, faceIndex: number, d: Vec3): boolean {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const face = ShapeIndex.of(oc, this.get(target), T.FACE, arena).keys[faceIndex];
      if (!face) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
      const l = Math.hypot(...d);
      return this.extrudedCurveOf(face, [0, 0, 0], [d[0] / l, d[1] / l, d[2] / l], arena) !== null;
    } finally {
      arena.dispose();
    }
  }

  /**
   * The piece of one of `curves` from `a` to `b` (both on it within `endTol`, 1e-7 unless the caller knows its ends less precisely, and the curve between
   * them within `midTol` of `mid`: which stretch of a closed curve it is), as a section's exact curve; else null.
   */
  private exactSectionCurve(curves: Geom_BSplineCurve[], a: Vec3, b: Vec3, mid: Vec3, local: (p: Vec3) => [number, number], arena: Arena, boxes: Map<Geom_BSplineCurve, { lo: Vec3; hi: Vec3 }> = new Map(), endTol = 1e-7, midTol = 1e-3): NurbsSectionEdge | null {
    const oc = this.oc;
    // a B-spline lies in the box of its poles: only a curve whose box holds both ends can be the one
    const inBox = (c: Geom_BSplineCurve, p: Vec3) => {
      let box = boxes.get(c);
      if (!box) {
        const lo: Vec3 = [Infinity, Infinity, Infinity];
        const hi: Vec3 = [-Infinity, -Infinity, -Infinity];
        for (let i = 1; i <= c.NbPoles(); i++) {
          const q = this.xyz(arena.own(c.Pole(i)));
          for (let k = 0; k < 3; k++) {
            lo[k] = Math.min(lo[k]!, q[k]!);
            hi[k] = Math.max(hi[k]!, q[k]!);
          }
        }
        boxes.set(c, (box = { lo, hi }));
      }
      return p.every((x, k) => x >= box!.lo[k]! - 1e-6 && x <= box!.hi[k]! + 1e-6);
    };
    for (const c of curves) {
      if (!inBox(c, a) || !inBox(c, b)) continue;
      const param = (p: Vec3): number | null => {
        const pr = arena.own(new oc.GeomAPI_ProjectPointOnCurve(this.pnt(arena, p), c));
        return pr.NbPoints() > 0 && pr.LowerDistance() <= endTol ? pr.LowerDistanceParameter() : null;
      };
      const ua = param(a);
      const ub = param(b);
      if (ua === null || ub === null || Math.abs(ua - ub) <= 1e-12) continue;
      const piece = arena.own(oc.GeomConvert.CurveToBSplineCurve(c));
      piece.Segment(Math.min(ua, ub), Math.max(ua, ub));
      // the section's own (approximate) curve passes near the middle of this piece: it is the same stretch of the wall, not the rest of a closed one
      const pm = arena.own(new oc.GeomAPI_ProjectPointOnCurve(this.pnt(arena, mid), piece));
      if (!(pm.NbPoints() > 0 && pm.LowerDistance() <= midTol)) continue;
      const rev = ua > ub;
      const n = piece.NbPoles();
      const idx = (i: number) => (rev ? n + 1 - i : i);
      const poles: [number, number][] = [];
      const weights: number[] = [];
      for (let i = 1; i <= n; i++) {
        poles.push(local(this.xyz(arena.own(piece.Pole(idx(i))))));
        weights.push(piece.Weight(idx(i)));
      }
      const nk = piece.NbKnots();
      const k0 = piece.Knot(1);
      const k1 = piece.Knot(nk);
      const knots: number[] = [];
      const mults: number[] = [];
      for (let i = 1; i <= nk; i++) {
        const j = rev ? nk + 1 - i : i;
        knots.push(rev ? k0 + k1 - piece.Knot(j) : piece.Knot(j));
        mults.push(piece.Multiplicity(j));
      }
      const degree = piece.Degree();
      if (mults[0] !== degree + 1 || mults[mults.length - 1] !== degree + 1) continue;
      return { kind: 'nurbs', degree, poles, ...(piece.IsRational() ? { weights } : {}), knots, mults, a: poles[0]!, b: poles[n - 1]! };
    }
    return null;
  }

  private readSectionEdges(shape: TopoDS_Shape, frame: Frame, arena: Arena, source?: TopoDS_Shape): (SectionEdge | NurbsSectionEdge)[] {
    const oc = this.oc;
    let extruded: Geom_BSplineCurve[] | undefined;
    let drafted: Geom_OffsetCurve[] | undefined;
    const boxes = new Map<Geom_BSplineCurve, { lo: Vec3; hi: Vec3 }>();
    const local = (p: Vec3): P2 => {
      const d: Vec3 = [p[0] - frame.origin[0], p[1] - frame.origin[1], p[2] - frame.origin[2]];
      const off = dot3(d, frame.normal);
      if (Math.abs(off) > 1e-7) throw new KernelError(t('recognize.offPlane', { distance: off.toExponential(2) }));
      return [dot3(d, frame.xDir), dot3(d, frame.yDir)];
    };
    const out: (SectionEdge | NurbsSectionEdge)[] = [];
    const ex = arena.own(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    for (; ex.More(); ex.Next()) {
      const edge = arena.own(oc.TopoDS.Edge(arena.own(ex.Current())));
      if (oc.BRep_Tool.Degenerated(edge)) continue;
      const ad = arena.own(new oc.BRepAdaptor_Curve(edge));
      const type = String(ad.GetType()).replace('GeomAbs_', '').toLowerCase();
      const t0 = ad.FirstParameter();
      const t1 = ad.LastParameter();
      const at = (u: number) => local(this.xyz(arena.own(ad.EvalD0(u))));
      if (type === 'line') {
        out.push({ kind: 'line', a: at(t0), b: at(t1) });
      } else if (type === 'circle') {
        const c = arena.own(ad.Circle());
        const ax = arena.own(c.Axis());
        const normal = this.xyz(arena.own(ax.Direction()));
        if (Math.abs(Math.abs(dot3(normal, frame.normal)) - 1) > 1e-9) {
          out.push({ kind: 'other', curve: 'circle' });
          continue;
        }
        const center = local(this.xyz(arena.own(ax.Location())));
        const r = c.Radius();
        const a = at(t0);
        const b = at(t1);
        if (Math.abs(t1 - t0 - 2 * Math.PI) < 1e-9 || (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9 && t1 - t0 > Math.PI)) out.push({ kind: 'circle', c: center, r });
        else out.push({ kind: 'arc', c: center, r, a, b, mid: at((t0 + t1) / 2) });
      } else if ((type === 'bsplinecurve' || type === 'beziercurve') && source && (() => {
        const [pa, pb, pm] = [t0, t1, (t0 + t1) / 2].map((u) => this.xyz(arena.own(ad.EvalD0(u))));
        extruded ??= this.extrudedCurves(source, frame.origin, frame.normal, arena);
        let exact = extruded.length > 0 ? this.exactSectionCurve(extruded, pa!, pb!, pm!, local, arena, boxes) : null;
        if (!exact) {
          // a drafted wall (ADR 0255)
          drafted ??= this.draftedCurves(source, frame.origin, frame.normal, arena);
          if (drafted.length > 0) exact = this.draftedSectionCurve(drafted, pa!, pb!, pm!, local, arena, 1e-7, 1e-3);
        }
        if (exact) out.push(exact);
        return !!exact;
      })()) {
        // read exactly from the wall it cuts
      } else if (type === 'bsplinecurve' || type === 'beziercurve') {
        // The adaptor hands back the whole curve, with the edge's location applied but not its trim: the conversion takes the edge's own range. A Bézier becomes
        // a one-span B-spline with the same parameter first, because an edge on one (a profile's own edge, seen in a section on its cap) can be trimmed too.
        const spline = type === 'bsplinecurve' ? arena.own(ad.BSpline()) : arena.own(oc.GeomConvert.CurveToBSplineCurve(arena.own(ad.Bezier())));
        const convert = arena.own(new oc.GeomConvert_BSplineCurveToBezierCurve(spline, t0, t1, 1e-12));
        const spans: HomogeneousPole[][] = [];
        for (let i = 1; i <= convert.NbArcs(); i++) {
          const arc = arena.own(convert.Arc(i));
          const poles: HomogeneousPole[] = [];
          for (let j = 1; j <= arc.NbPoles(); j++) {
            const [x, y] = local(this.xyz(arena.own(arc.Pole(j))));
            const w = arc.Weight(j);
            poles.push([x * w, y * w, 0, w]);
          }
          spans.push(poles);
        }
        out.push({ kind: 'bezier', curve: type, spans });
      } else {
        out.push({ kind: 'other', curve: type });
      }
    }
    return out;
  }

  /** Offset a closed section and return sweep regions in the caller's plane coordinates. */
  sectionClearance(id: ShapeId, frame: Frame, gap: number, side: 'out' | 'in' = 'out'): { regions: Region[]; approximationBound: number } {
    const lowerSlack = 1e-6;
    const upperSlack = 1e-5;
    if (!Number.isFinite(gap) || gap <= upperSlack || gap > 1e6) throw new KernelError(t('sectionClearance.gapRange'));
    if (side !== 'out' && side !== 'in') throw new KernelError(t('sectionClearance.invalid'));
    const { origin, xDir, yDir, normal } = frame;
    const axes = [xDir, yDir, normal];
    if (![origin, ...axes].flat().every(Number.isFinite) ||
        axes.some((axis) => Math.abs(Math.hypot(...axis) - 1) > 1e-9) ||
        Math.abs(dot3(xDir, yDir)) > 1e-9 || Math.abs(dot3(cross3(xDir, yDir), normal) - 1) > 1e-9) {
      throw new KernelError(t('sectionClearance.frame'));
    }
    const { min, max } = this.bounds(id);
    const extent = scale3(sub3(max, min), 0.5);
    const center = sub3(max, extent);
    const range = (axis: Vec3) => {
      const mid = dot3(sub3(center, origin), axis);
      const radius = extent.reduce((sum, value, i) => sum + value * Math.abs(axis[i]!), 1);
      return [mid - radius, mid + radius] as const;
    };
    const [u0, u1] = range(xDir);
    const [v0, v1] = range(yDir);
    const [n0, n1] = range(normal);
    if (n0 > 0 || n1 < 0) throw new KernelError(t('sectionClearance.empty'));
    if (![u0, u1, v0, v1, n0, n1].every(Number.isFinite) || !(u0 < u1 && v0 < v1)) {
      throw new KernelError(t('sectionClearance.frame'));
    }
    const { edges: sourceEdges, approximationBound } = approximateSection(this.sectionEdges(id, frame, { u0, u1, v0, v1 }));

    // OCCT operates in local XY. Full circles must have a +Z axis for outward offset.
    const xy: Frame = { origin: [0, 0, 0], xDir: [1, 0, 0], yDir: [0, 1, 0], normal: [0, 0, 1] };
    const oc = this.oc;
    const arena = new Arena();
    try {
      const plane = arena.own(new oc.gp_Pln(this.pnt(arena, xy.origin), this.dir(arena, xy.normal)));
      const face = (wire: TopoDS_Wire, holes: TopoDS_Wire[] = []) => {
        const maker = arena.own(new oc.BRepBuilderAPI_MakeFace(plane, wire, true));
        for (const hole of holes) maker.Add(hole);
        if (!maker.IsDone()) throw new KernelError(t('kernel.noFace'));
        const fix = arena.own(new oc.ShapeFix_Face(arena.own(maker.Face())));
        fix.FixOrientation();
        const shape = arena.own(fix.Face());
        if (!arena.own(new oc.BRepCheck_Analyzer(shape, true, false, false)).IsValid()) {
          throw new KernelError(t('sectionClearance.invalidLoop'));
        }
        return shape;
      };
      const inside = (shape: ReturnType<typeof face>, p: P2) =>
        arena.own(new oc.BRepClass_FaceClassifier(shape, this.pnt(arena, [...p, 0]), 1e-7)).State() === oc.TopAbs_State.TopAbs_IN;
      const distance = (a: TopoDS_Shape, b: TopoDS_Shape) => {
        const extrema = this.apart(a, b);
        if (!extrema.IsDone()) throw new KernelError(t('sectionClearance.distance'));
        return extrema.Value();
      };
      const classify = (edges: SectionEdge[]) => {
        const loops = chainBoundary(edges, 1e-7).map((loop, i) => {
          const segments = clearanceSegments(loop, i);
          const wire = this.wire(arena, xy, segments, false, new Map());
          const first = segments[0]!;
          const sample: P2 = first.kind === 'circle' ? [first.c[0] + first.r, first.c[1]] :
            first.kind === 'arc' ? first.from : first.a;
          return { loop, index: i, segments, wire, sample, face: face(wire) };
        });
        if (!loops.length) throw new KernelError(t('sectionClearance.empty'));
        for (let i = 0; i < loops.length; i++) {
          for (const other of loops.slice(i + 1)) {
            if (distance(loops[i]!.wire, other.wire) < 1e-7) throw new KernelError(t('sectionClearance.touch'));
          }
        }
        const containers = loops.map((loop) => loops.filter((other) => loop !== other && inside(other.face, loop.sample)));
        const regions = loops.flatMap((outer, i) => {
          const parents = containers[i]!;
          if (parents.length % 2) return [];
          const holes = loops.filter((_, j) => containers[j]!.length === parents.length + 1 && containers[j]!.includes(outer));
          return [{ outer, holes, face: face(outer.wire, holes.map((h) => h.wire)) }];
        });
        return { loops, regions };
      };
      const source = classify(sourceEdges);
      const signedGap = side === 'out' ? gap : -gap;
      const guard = (a: TopoDS_Shape, b: TopoDS_Shape) => {
        if (distance(a, b) < gap - lowerSlack) throw new KernelError(t('sectionClearance.minimum'));
      };
      const faces = source.regions.flatMap((region) => {
        const loops = [region.outer, ...region.holes];
        const circles = loops.map((loop) => loop.segments.length === 1 && loop.segments[0]?.kind === 'circle' ? loop.segments[0] : null);
        // Inward native offset of a face with concentric full circles can trap the entire WASM kernel.
        if (circles.length === 2 && circles[0] && circles[1] &&
            Math.hypot(circles[0].c[0] - circles[1].c[0], circles[0].c[1] - circles[1].c[1]) <= 1e-9) {
          const outer = { ...circles[0], r: circles[0].r + signedGap };
          const hole = { ...circles[1], r: circles[1].r - signedGap };
          if (outer.r <= 0 || hole.r >= outer.r) throw new KernelError(t('sectionClearance.vanished'));
          const outerWire = this.wire(arena, xy, [outer], false, new Map());
          const holes = hole.r > 0 ? [this.wire(arena, xy, [hole], false, new Map())] : [];
          return [face(outerWire, holes)];
        }
        if (side === 'in' && circles.some((c, i) => c && circles.slice(i + 1).some((d) =>
          d && Math.hypot(c.c[0] - d.c[0], c.c[1] - d.c[1]) <= 1e-9 * Math.max(1, c.r, d.r)))) {
          throw new KernelError(t('sectionClearance.concentric'));
        }
        const offset = arena.own(new oc.BRepOffsetAPI_MakeOffset(region.face, oc.GeomAbs_JoinType.GeomAbs_Arc, false));
        offset.Perform(signedGap);
        if (!offset.IsDone()) throw new KernelError(t('sectionClearance.offsetFailed'));
        const shape = arena.own(offset.Shape());
        guard(this.compound(loops.map((l) => l.wire), arena), shape);
        return classify(this.readSectionEdges(shape, xy, arena) as SectionEdge[]).regions.map((r) => r.face);
      });
      let resultShape: TopoDS_Shape = this.compound(faces, arena);
      if (side === 'out' && faces.length > 1) {
        resultShape = faces.slice(1).reduce<TopoDS_Shape>((a, b) => arena.own(this.boolOp('fuse', a, b, t('body.common'), arena).Shape()), faces[0]!);
        const unify = arena.own(new oc.ShapeUpgrade_UnifySameDomain(resultShape, true, true, false));
        unify.Build();
        resultShape = arena.own(unify.Shape());
      }
      const resultEdges = this.readSectionEdges(resultShape, xy, arena) as SectionEdge[];
      const result = classify(resultEdges);
      const resultWires = this.compound(result.loops.map((loop) => loop.wire), arena);
      guard(this.compound(source.loops.map((l) => l.wire), arena), resultWires);
      const sourceIn = source.loops.map((l) => result.regions.some((r) => inside(r.face, l.sample)));
      const resultIn = result.loops.map((l) => source.regions.some((r) => inside(r.face, l.sample)));
      if (side === 'out' ? !sourceIn.every(Boolean) || resultIn.some(Boolean) : sourceIn.some(Boolean) || !resultIn.every(Boolean)) {
        throw new KernelError(t('sectionClearance.wrongSide'));
      }
      const certificate = certifyOffset(clearanceEdges(sourceEdges), clearanceEdges(this.readSectionEdges(resultWires, xy, arena) as SectionEdge[]), gap, upperSlack);
      if (certificate.failures.length) throw new KernelError(t('sectionClearance.maximum'));
      const regions = result.regions.map(({ outer, holes }) => ({
        outer: outer.segments,
        holes: holes.map((hole) => clearanceSegments(hole.loop, hole.index, true)),
      }));
      return { regions, approximationBound };
    } finally {
      arena.dispose();
    }
  }

  /**
   * The pieces of a shape that are apart (its solids; the shape itself when it has none), each with its volume, centre of mass, box, and an anchor: a point
   * on the piece itself (ADR 0180). The centre of a ring or of a bent piece is in the empty middle, so the anchor is the centre when the piece holds it, else
   * the point of the piece's boundary nearest the centre.
   */
  regions(id: ShapeId): { volume: number; center: Vec3; min: Vec3; max: Vec3; anchor: Vec3 }[] {
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(id);
    const solids = ShapeIndex.of(oc, shape, 'TopAbs_SOLID', arena);
    try {
      return (solids.size > 0 ? solids.keys : [shape]).map((piece) => {
        const props = arena.own(new oc.GProp_GProps());
        oc.BRepGProp.VolumeProperties(piece, props, false, false, false);
        const center = this.xyz(arena.own(props.CentreOfMass()));
        const box = arena.own(new oc.Bnd_Box());
        oc.BRepBndLib.Add(piece, box, false);
        const point = arena.own(new oc.gp_Pnt(center[0], center[1], center[2]));
        const classifier = arena.own(new oc.BRepClass3d_SolidClassifier(piece));
        classifier.Perform(point, 1e-7);
        let anchor = center;
        if (classifier.State() !== oc.TopAbs_State.TopAbs_IN) {
          const vertex = arena.own(arena.own(new oc.BRepBuilderAPI_MakeVertex(point)).Vertex());
          const d = this.apart(vertex, piece);
          if (!d.IsDone() || d.NbSolution() < 1) throw new KernelError(t('measure.noDistance'));
          anchor = this.xyz(arena.own(d.PointOnShape2(1)));
        }
        return { volume: props.Mass(), center, min: this.xyz(arena.own(box.CornerMin())), max: this.xyz(arena.own(box.CornerMax())), anchor };
      });
    } finally {
      solids.dispose();
      arena.dispose();
    }
  }

  /** Integrate the sealed void directly, using the selected planar end faces to locate the caps. */
  cavityVolume(id: ShapeId, openings: readonly number[]): number {
    const arena = new Arena();
    try {
      const source = this.get(id);
      if (!this.valid(source)) throw new KernelError(t('cavity.invalid'));
      const shell = cavityShell(this.oc, source, openings, arena);
      const cavity = this.put(shell.Oriented(shell.Orientation()));
      try {
        const { volume } = this.massPropsExact(cavity);
        if (!Number.isFinite(volume) || volume <= 0) throw new KernelError(t('cavity.invalid'));
        return volume;
      } finally {
        this.release(cavity);
      }
    } finally {
      arena.dispose();
    }
  }

  /**
   * The void systems of a body with no feature history to replay (ADR 0267): an imported part has no subtract features, so its cavities are discovered from geometry
   * alone — openings, regions sealed behind them, exact volumes. Each system comes with an anchor on the void and a display mesh. A void enclosed in material with no
   * opening anywhere has no mouth to seed from and is not discovered.
   */
  cavitySystems(id: ShapeId): { volume: number; anchor: Vec3; mesh: MeshData }[] {
    const arena = new Arena();
    try {
      const source = this.get(id);
      if (!this.valid(source)) throw new KernelError(t('cavity.invalid'));
      const seals = discoverCavitySeals(this.oc, source, arena, (solid) => {
        const seal = this.put(solid);
        try {
          const { volume, center } = this.massPropsExact(seal);
          return { volume, center };
        } finally {
          this.release(seal);
        }
      });
      return seals
        .sort((a, b) => b.volume - a.volume)
        .map((seal) => {
          const sealId = this.put(seal.solid);
          try {
            return { volume: seal.volume, anchor: this.regions(sealId)[0]?.anchor ?? seal.center, mesh: this.mesh(sealId, { relative: 0.001, angular: 0.25 }) };
          } finally {
            this.release(sealId);
          }
        });
    } finally {
      arena.dispose();
    }
  }

  /** Look up elements retained from an earlier stage of the same rebuild, by native topology identity. */
  subShapeIndices(id: ShapeId, kind: 'face' | 'edge', elements: readonly ShapeId[]): number[] {
    const arena = new Arena();
    const index = ShapeIndex.of(this.oc, this.get(id), kind === 'face' ? T.FACE : T.EDGE, arena);
    try {
      return elements.map((element) => index.indexOf(this.get(element)));
    } finally {
      index.dispose();
      arena.dispose();
    }
  }

  /** Checks a shape (E3.1): whether it is valid, which faces are not, whether its skin is closed, how many solids and how much volume it has. */
  check(id: ShapeId): GeometryReport {
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(id);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    const solids = ShapeIndex.of(oc, shape, 'TopAbs_SOLID', arena);
    try {
      const valid = this.valid(shape);
      const badFaces = valid ? [] : faces.keys.flatMap((f, i) => (arena.own(new oc.BRepCheck_Analyzer(f, true, false, false)).IsValid() ? [] : [i]));
      const free = arena.own(new oc.ShapeAnalysis_FreeBounds(shape, false, true, false));
      let freeEdges = 0;
      for (const wires of [free.GetClosedWires(), free.GetOpenWires()]) {
        const edges = ShapeIndex.of(oc, arena.own(wires), T.EDGE, arena);
        freeEdges += edges.size;
        edges.dispose();
      }
      const props = arena.own(new oc.GProp_GProps());
      oc.BRepGProp.VolumeProperties(shape, props, false, false, false);
      return { valid, solids: solids.size, faces: faces.size, badFaces, freeEdges, volume: props.Mass() };
    } finally {
      faces.dispose();
      solids.dispose();
      arena.dispose();
    }
  }

  /** Axis-aligned bounding box (sizes through-all and up-to-face extrusions). */
  bounds(id: ShapeId): { min: Vec3; max: Vec3 } {
    const arena = new Arena();
    try {
      const box = arena.own(new this.oc.Bnd_Box());
      this.oc.BRepBndLib.Add(this.get(id), box, false);
      return { min: this.xyz(arena.own(box.CornerMin())), max: this.xyz(arena.own(box.CornerMax())) };
    } finally {
      arena.dispose();
    }
  }

  /**
   * The body's extent: the box its surfaces reach, without the shape's tolerances. `bounds` is a cover for fast checks (on a B-spline face it takes the
   * poles, and adds the tolerance): on part-3 (R1-10226) 5.6 mm past the body along z. Slower than `bounds` (it samples the faces); for what is reported
   * as a size, not for a quick reject.
   */
  extent(id: ShapeId): { min: Vec3; max: Vec3 } {
    const arena = new Arena();
    try {
      const box = arena.own(new this.oc.Bnd_Box());
      this.oc.BRepBndLib.AddOptimal(this.get(id), box, false, false);
      return { min: this.xyz(arena.own(box.CornerMin())), max: this.xyz(arena.own(box.CornerMax())) };
    } finally {
      arena.dispose();
    }
  }

  isValid(id: ShapeId): boolean {
    return this.valid(this.get(id));
  }

  /**
   * Whether each point is inside a solid, outside it, or on its surface (within `tolerance`). One classifier serves all the points: building it is
   * what costs (on a thread's faces, megabytes of WASM memory each time, which the heap does not get back), so ask for many points at once.
   */
  classify(id: ShapeId, points: readonly Vec3[], tolerance = 1e-7): ('in' | 'out' | 'on')[] {
    const oc = this.oc;
    const arena = new Arena();
    try {
      const c = arena.own(new oc.BRepClass3d_SolidClassifier(this.get(id)));
      return points.map((p) => {
        const q = new oc.gp_Pnt(p[0], p[1], p[2]);
        try {
          c.Perform(q, tolerance);
        } finally {
          q.delete();
        }
        const s = c.State();
        return s === oc.TopAbs_State.TopAbs_IN ? 'in' : s === oc.TopAbs_State.TopAbs_ON ? 'on' : 'out';
      });
    } finally {
      arena.dispose();
    }
  }

  /** The largest tolerance of any edge or vertex of the shape (mm): how far apart OCCT lets things it calls one place be. A sound result has 1e-7 to 1e-4. */
  private maxTolerance(shape: TopoDS_Shape): number {
    const oc = this.oc;
    const arena = new Arena();
    try {
      let max = 0;
      for (const ex = arena.own(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) max = Math.max(max, oc.BRep_Tool.Tolerance(arena.own(oc.TopoDS.Edge(arena.own(ex.Current())))));
      for (const ex = arena.own(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_VERTEX, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) max = Math.max(max, oc.BRep_Tool.Tolerance(arena.own(oc.TopoDS.Vertex(arena.own(ex.Current())))));
      return max;
    } finally {
      arena.dispose();
    }
  }

  private valid(shape: TopoDS_Shape): boolean {
    const arena = new Arena();
    try {
      return arena.own(new this.oc.BRepCheck_Analyzer(shape, true, false, false)).IsValid();
    } finally {
      arena.dispose();
    }
  }

  // ------------------------------------------------------------------ tessellation (A4.1)

  /** Whether any of these faces already has a mesh. How fine it is cannot be asked of it: `Poly_Triangulation.Deflection` is what was measured (0.172 on a face meshed to 0.01), not what was asked for. */
  private anyFaceMeshed(faces: readonly TopoDS_Shape[], arena: Arena): boolean {
    const oc = this.oc;
    return faces.some((f) => {
      const tri = oc.BRep_Tool.Triangulation(arena.own(oc.TopoDS.Face(f)), arena.own(new oc.TopLoc_Location()), 0);
      if (!tri) return false;
      arena.own(tri);
      return true;
    });
  }

  /** How far the mesh of a shape may be from it when nothing else is asked (mm): a share of its size. */
  private meshTolerance(shape: TopoDS_Shape, arena: Arena, relative = 5e-4): number {
    const box = arena.own(new this.oc.Bnd_Box());
    this.oc.BRepBndLib.Add(shape, box, false);
    const a = this.xyz(arena.own(box.CornerMin()));
    const b = this.xyz(arena.own(box.CornerMax()));
    return Math.min(1, Math.max(0.002, Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * relative));
  }

  /**
   * A shape keeps the finest mesh it has had: BRepMesh refines one, never coarsens it. Refining is the trouble: asked for a finer mesh than it has, BRepMesh works from the coarse one, and on
   * a wavy spline face that took 54 s and 3312 MiB against 2.3 s and 265 MiB from nothing (ADR 0242). So a finer mesh starts over, and so does a first one on faces that came with a mesh of
   * unknown fineness from the shape they were made from (the faces a boolean left alone).
   */
  mesh(id: ShapeId, options: MeshOptions = {}): MeshData {
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(id);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
    try {
      const tolerance = options.tolerance ?? this.meshTolerance(shape, arena, options.relative);
      const angular = options.angular ?? 0.25;
      const finest = this.meshedTo.get(id);
      if (finest === undefined ? this.anyFaceMeshed(faces.keys, arena) : tolerance < finest) oc.BRepTools.Clean(shape, true);
      if (finest === undefined || tolerance < finest) this.meshedTo.set(id, tolerance);
      arena.own(new oc.BRepMesh_IncrementalMesh(shape, tolerance, false, angular, false));

      // Faces: per-face vertices (crisp edges between faces), winding flipped on reversed faces.
      const positions: number[] = [];
      const indices: number[] = [];
      const faceRanges: number[] = [];
      const edgeFaces: number[][] = edges.keys.map(() => []);
      faces.keys.forEach((f, fi) => {
        const seen = new Set<number>();
        for (const ex = arena.own(new oc.TopExp_Explorer(f, T.EDGE as never, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) {
          const c = ex.Current();
          const ei = edges.indexOf(c);
          c.delete();
          if (ei >= 0 && !seen.has(ei)) {
            seen.add(ei);
            edgeFaces[ei]!.push(fi);
          }
        }
        const face = arena.own(oc.TopoDS.Face(f));
        const loc = arena.own(new oc.TopLoc_Location());
        const tri = oc.BRep_Tool.Triangulation(face, loc, 0);
        if (!tri) return;
        arena.own(tri); // an owning handle copy: deleting it leaves the face's triangulation intact
        const trsf = arena.own(loc.Transformation());
        const base = positions.length / 3;
        for (let n = 1; n <= tri.NbNodes(); n++) {
          const p = arena.own(arena.own(tri.Node(n)).Transformed(trsf));
          positions.push(p.X(), p.Y(), p.Z());
        }
        const reversed = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
        const start = indices.length;
        for (let k = 1; k <= tri.NbTriangles(); k++) {
          const t = arena.own(tri.Triangle(k));
          const { theN1, theN2, theN3 } = t.Get();
          indices.push(base + theN1 - 1, base + (reversed ? theN3 : theN2) - 1, base + (reversed ? theN2 : theN3) - 1);
        }
        faceRanges.push(start, indices.length - start, fi);
      });

      const geomCache = new Map<number, SurfaceGeometry | undefined>();
      const faceGeom = (fi: number): SurfaceGeometry | undefined => {
        if (!geomCache.has(fi)) geomCache.set(fi, this.faceInfo(faces.keys[fi]!, arena).geometry);
        return geomCache.get(fi);
      };
      // Edges: tangential-deflection polylines, independent of the face tessellation.
      // Closed periodic surface UV seam edges and internal coaxial circular split edges between two faces on the same cone are omitted.
      const edgePoints: number[] = [];
      const edgeRanges: number[] = [];
      edges.keys.forEach((e, ei) => {
        const edge = arena.own(oc.TopoDS.Edge(e));
        if (oc.BRep_Tool.Degenerated(edge)) return;
        const adj = edgeFaces[ei]!;
        if (adj.length === 1 && oc.BRep_Tool.IsClosed(edge, arena.own(oc.TopoDS.Face(faces.keys[adj[0]!]!)))) return;
        const curve = arena.own(new oc.BRepAdaptor_Curve(edge));
        if (adj.length === 2 && curve.GetType() === oc.GeomAbs_CurveType.GeomAbs_Circle) {
          const g0 = faceGeom(adj[0]!);
          const g1 = faceGeom(adj[1]!);
          if (g0?.type === 'cone' && g1?.type === 'cone' && sameSurface(g0, g1)) {
            const cDir = this.xyz(arena.own(arena.own(arena.own(curve.Circle()).Axis()).Direction()));
            if (1 - Math.abs(dot3(cDir, g0.axis)) <= 1e-6) return;
          }
        }
        const start = edgePoints.length / 3;
        for (const p of this.along(curve, angular, tolerance)) edgePoints.push(p[0], p[1], p[2]);
        edgeRanges.push(start, edgePoints.length / 3 - start, ei);
      });

      return {
        positions: Float32Array.from(positions),
        normals: smoothNormals(positions, indices, faceRanges),
        indices: Uint32Array.from(indices),
        faceRanges: Int32Array.from(faceRanges),
        edgePoints: Float32Array.from(edgePoints),
        edgeRanges: Int32Array.from(edgeRanges),
      };
    } finally {
      faces.dispose();
      edges.dispose();
      arena.dispose();
    }
  }

  /**
   * The shape as lines seen from a direction (A4.4, Phase 5): exact hidden-line removal (`HLRBRep_Algo`). Visible are the sharp edges, the smooth ones that show
   * (the seam of a tangent fillet) and the outlines of curved faces; hidden are the same behind the material. Each edge is cut into a polyline as finely as the
   * tolerance (mm, default 1e-3 of the size, at most 0.05) and the angular step (radians, default 0.1) ask.
   */
  projectView(id: ShapeId, view: ViewDirection, options: { tolerance?: number; angular?: number; mesh?: boolean; outline?: boolean } = {}): ProjectedView {
    const oc = this.oc;
    const arena = new Arena();
    const unit = (v: Vec3): Vec3 => {
      const n = Math.hypot(v[0], v[1], v[2]);
      if (!(n > 0) || !Number.isFinite(n)) throw new KernelError(t('kernel.badViewDirection'));
      return [v[0] / n, v[1] / n, v[2] / n];
    };
    try {
      const d = unit(view.dir);
      // the sheet's x runs to the right of a viewer who looks along `dir` with `up` above: dir × up
      const rx = unit([d[1] * view.up[2] - d[2] * view.up[1], d[2] * view.up[0] - d[0] * view.up[2], d[0] * view.up[1] - d[1] * view.up[0]]);
      const shape = this.get(id);
      const box = arena.own(new oc.Bnd_Box());
      oc.BRepBndLib.Add(shape, box, false);
      const a = this.xyz(arena.own(box.CornerMin()));
      const b = this.xyz(arena.own(box.CornerMax()));
      const size = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const tolerance = options.tolerance ?? Math.min(0.05, Math.max(1e-3, size * 1e-3));
      const angular = options.angular ?? 0.1;
      const axes = arena.own(new oc.gp_Ax2(arena.own(new oc.gp_Pnt(0, 0, 0)), arena.own(new oc.gp_Dir(-d[0], -d[1], -d[2])), arena.own(new oc.gp_Dir(rx[0], rx[1], rx[2]))));
      const projector = arena.own(new oc.HLRAlgo_Projector(axes));
      const polylines = (compound: TopoDS_Shape | null | undefined): number[][] => (compound ? this.edgeLines(arena.own(compound), angular, tolerance) : []);
      const exact = (): ViewPieces => {
        const algo = arena.own(new oc.HLRBRep_Algo());
        algo.Add(shape, 0);
        algo.Projector(projector);
        algo.Update();
        algo.Hide();
        const lines = arena.own(new oc.HLRBRep_HLRToShape(algo));
        return {
          visible: [...polylines(lines.VCompound()), ...polylines(lines.OutLineVCompound())],
          hidden: [...polylines(lines.HCompound()), ...polylines(lines.OutLineHCompound())],
          tangent: polylines(lines.Rg1LineVCompound()),
          tangentHidden: polylines(lines.Rg1LineHCompound()),
        };
      };
      // along a screw thread the exact way takes minutes and errs (ADR 1008 §14–§17). The outline is for recognition, which measures it: always exact
      const pieces = (options.outline ? null : this.threadPieces(id, d, rx, projector, tolerance, angular, arena)) ?? exact();
      const visible = pieces.visible;
      // a hidden edge that lies wholly on a visible one (the back of the box under its front) is not drawn twice: the visible line is the one to see
      const onVisible = lyingOn(visible, Math.max(2 * tolerance, 1e-4));
      const hidden = pieces.hidden.filter((h) => !onVisible(h));
      // the tangent edges (B2.3): the smooth lines where two faces meet (a fillet meeting a face), apart from the lines above so that a view can leave
      // them out (showTangentEdges). The seen ones and the hidden ones apart (ADR 0146 §7): the hidden ones lie behind the material and are drawn only
      // where hidden lines are (dashed), never as lines on the faces in front of them; one that lies wholly on a seen line is not drawn twice
      const tangent = pieces.tangent;
      const onSeen = lyingOn([...visible, ...tangent], Math.max(2 * tolerance, 1e-4));
      const tangentHidden = pieces.tangentHidden.filter((h) => !onSeen(h));
      let min: [number, number] | null = null;
      let max: [number, number] | null = null;
      for (const line of visible) {
        for (let i = 0; i < line.length; i += 2) {
          min = [Math.min(min?.[0] ?? Infinity, line[i]!), Math.min(min?.[1] ?? Infinity, line[i + 1]!)];
          max = [Math.max(max?.[0] ?? -Infinity, line[i]!), Math.max(max?.[1] ?? -Infinity, line[i + 1]!)];
        }
      }
      const seen: ProjectedView = { visible, hidden, box: min && max ? { min, max } : null, ...(tangent.length > 0 ? { tangent } : {}), ...(tangentHidden.length > 0 ? { tangentHidden } : {}) };
      if (options.outline) {
        const py: Vec3 = [-d[1] * rx[2] + d[2] * rx[1], -d[2] * rx[0] + d[0] * rx[2], -d[0] * rx[1] + d[1] * rx[0]];
        const intersection = arena.own(new oc.BRepIntCurveSurface_Inter());
        const isMaterial = (p: [number, number]): boolean => {
          const origin = arena.own(new oc.gp_Pnt(p[0] * rx[0] + p[1] * py[0], p[0] * rx[1] + p[1] * py[1], p[0] * rx[2] + p[1] * py[2]));
          intersection.Init(shape, arena.own(new oc.gp_Lin(origin, arena.own(new oc.gp_Dir(d[0], d[1], d[2])))), Math.max(1e-7, tolerance * 0.1));
          return intersection.More();
        };
        const outline = outerContoursFromLines(visible, Math.max(1e-6, tolerance * 0.01), isMaterial);
        if (outline.length > 0) seen.outline = outline;
      }
      if (options.mesh) {
        // the faces, for shading (ADR 0146): the view's x and y as the lines have them (the projector's X is rx, its Y (−d) × rx), and z toward the viewer
        const zx: Vec3 = [-d[0], -d[1], -d[2]];
        const yx: Vec3 = [zx[1] * rx[2] - zx[2] * rx[1], zx[2] * rx[0] - zx[0] * rx[2], zx[0] * rx[1] - zx[1] * rx[0]];
        const m = this.mesh(id);
        const turn = (src: Float32Array): Float32Array => {
          const out = new Float32Array(src.length);
          for (let i = 0; i < src.length; i += 3) {
            const x = src[i]!;
            const y = src[i + 1]!;
            const z = src[i + 2]!;
            out[i] = x * rx[0] + y * rx[1] + z * rx[2];
            out[i + 1] = x * yx[0] + y * yx[1] + z * yx[2];
            out[i + 2] = x * zx[0] + y * zx[1] + z * zx[2];
          }
          return out;
        };
        seen.mesh = { positions: turn(m.positions), normals: turn(m.normals), indices: m.indices };
      }
      return seen;
    } catch (e) {
      if (e instanceof KernelError) throw e;
      throw new KernelError(t('kernel.projectFailed', { why: this.errorText(e) }));
    } finally {
      arena.dispose();
    }
  }

  /**
   * The lines of a view along a screw thread, from hidden-line removal on the mesh (`HLRBRep_PolyAlgo`), or null when the view is not one, or a face has no mesh: the exact way
   * then. The mesh's edges have their points on the shape's; what the removal cuts into short pieces is joined again and drawn with the edges' own points.
   */
  private threadPieces(id: ShapeId, d: Vec3, rx: Vec3, projector: InstanceType<OC['HLRAlgo_Projector']>, tolerance: number, angular: number, arena: Arena): ViewPieces | null {
    const oc = this.oc;
    const shape = this.get(id);
    const ry: Vec3 = [rx[1] * d[2] - rx[2] * d[1], rx[2] * d[0] - rx[0] * d[2], rx[0] * d[1] - rx[1] * d[0]];
    const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
    try {
      const kind = oc.GeomAbs_CurveType;
      const curves = edges.keys.flatMap((e) => {
        const edge = arena.own(oc.TopoDS.Edge(e));
        return oc.BRep_Tool.Degenerated(edge) ? [] : [arena.own(new oc.BRepAdaptor_Curve(edge))];
      });
      /** The curve's points as the view has them: x, y and the depth. */
      const seen = (curve: (typeof curves)[number], angle: number, chord: number): number[] => {
        const out: number[] = [];
        for (const p of this.along(curve, angle, chord)) out.push(dot3(p, rx), dot3(p, ry), dot3(p, d));
        return out;
      };
      const splines = curves.filter((c) => c.GetType() === kind.GeomAbs_BSplineCurve || c.GetType() === kind.GeomAbs_BezierCurve);
      if (!alongThread(splines.map((c) => ({ points: seen(c, 0.1, 1e-3) })))) return null;

      const meshed = this.meshedForView(id, tolerance, arena);
      if (!meshed) return null;
      const lines = arena.own(new oc.HLRBRep_PolyHLRToShape());
      const algo = new oc.HLRBRep_PolyAlgo();
      try {
        algo.Load(meshed);
        algo.Projector(projector);
        algo.Update();
        lines.Update(algo);
      } finally {
        algo.delete();
      }

      const flat = (points: readonly number[]) => points.filter((_, i) => i % 3 !== 2);
      const known = curves.flatMap((c): SheetEdge[] => {
        const points = flat(seen(c, angular, tolerance));
        if (points.length < 4 || points.every((v, i) => Math.abs(v - points[i % 2]!) < 1e-4)) return [];
        if (c.GetType() !== kind.GeomAbs_Circle) return [{ points }];
        const circle = arena.own(c.Circle());
        const axis = this.xyz(arena.own(arena.own(circle.Axis()).Direction()));
        const o = this.xyz(arena.own(circle.Location()));
        return [Math.abs(dot3(axis, d)) > 1 - 1e-12 ? { points, circle: { x: dot3(o, rx), y: dot3(o, ry), r: circle.Radius() } } : { points }];
      });
      const vertices = ShapeIndex.of(oc, shape, T.VERTEX, arena);
      const corners = vertices.keys.map((v): [number, number] => {
        const p = this.xyz(arena.own(oc.BRep_Tool.Pnt(arena.own(oc.TopoDS.Vertex(v)))));
        return [dot3(p, rx), dot3(p, ry)];
      });
      vertices.dispose();
      const onto = ontoEdges(known, 1.5 * tolerance);
      const at = arena.own(new oc.gp_Pnt());
      let curve: (typeof curves)[number] | null = null;
      const whole = (...compounds: (TopoDS_Shape | null | undefined)[]): number[][] => {
        const pieces: number[][] = [];
        for (const compound of compounds) {
          if (!compound) continue;
          if (compound.IsNull()) {
            compound.delete();
            continue;
          }
          // tens of thousands of straight pieces, each let go at once. `delete` alone leaves what a shape holds in the heap with this build of OCCT (its count of holders does not
          // go down): `Nullify` lets go of it. One curve reads every edge, because a curve keeps its edge the same way.
          const it = new oc.TopoDS_Iterator(compound, false, false);
          for (; it.More(); it.Next()) {
            const current = it.Value();
            const edge = oc.TopoDS.Edge(current);
            if (curve) curve.Initialize(edge);
            else curve = arena.own(new oc.BRepAdaptor_Curve(edge));
            curve.D0(curve.FirstParameter(), at);
            const x = at.X();
            const y = at.Y();
            curve.D0(curve.LastParameter(), at);
            pieces.push([x, y, at.X(), at.Y()]);
            edge.Nullify();
            edge.delete();
            current.Nullify();
            current.delete();
          }
          it.delete();
          compound.Nullify();
          compound.delete();
        }
        return onto(joinPieces(pieces, corners));
      };
      const view = {
        visible: whole(lines.VCompound(), lines.OutLineVCompound()),
        hidden: whole(lines.HCompound(), lines.OutLineHCompound()),
        tangent: whole(lines.Rg1LineVCompound()),
        tangentHidden: whole(lines.Rg1LineHCompound()),
      };
      // deleted, it would keep the whole calculation: an empty one takes its place
      lines.Update(arena.own(new oc.HLRBRep_PolyAlgo()));
      return view;
    } finally {
      edges.dispose();
    }
  }

  /**
   * The shape with the mesh a view along a thread is drawn from, or null when OCCT can make none for a face of it. The mesh is made once for the part the shape is a copy of
   * and used wherever that part is put: meshing a thread takes seconds, and what OCCT keeps of it is tens of MiB.
   */
  private meshedForView(id: ShapeId, tolerance: number, arena: Arena): TopoDS_Shape | null {
    const oc = this.oc;
    const from = this.madeFrom.get(id);
    if (from && 'all' in from && from.all.every((part) => this.shapes.has(part))) {
      const parts = from.all.map((part) => this.meshedForView(part, tolerance, arena));
      return parts.some((p) => !p) ? null : arena.own(this.compound(parts as TopoDS_Shape[], arena));
    }
    if (from && 'of' in from && this.shapes.has(from.of)) {
      const source = this.meshedForView(from.of, tolerance, arena);
      if (!source) return null;
      const trsf = arena.own(new oc.gp_Trsf());
      (trsf as unknown as { SetValues(...a: number[]): void }).SetValues(...from.m);
      return arena.own(arena.own(new oc.BRepBuilderAPI_Transform(source, trsf, false, true)).Shape());
    }
    const shape = this.get(id);
    const fine = Math.min(tolerance, this.meshTolerance(shape, arena));
    let kept = this.viewMeshes.get(id);
    if (!kept || fine < kept.tolerance) {
      this.drop(kept?.shape);
      const copy = this.copied(shape, arena, false);
      kept = { shape: copy, tolerance: fine };
      this.viewMeshes.set(id, kept);
      arena.own(new oc.BRepMesh_IncrementalMesh(copy, fine, false, 0.1, false));
    }
    const faces = ShapeIndex.of(oc, kept.shape, T.FACE, arena);
    try {
      const all = faces.keys.every((f) => {
        const tri = oc.BRep_Tool.Triangulation(arena.own(oc.TopoDS.Face(f)), arena.own(new oc.TopLoc_Location()), 0);
        if (tri) arena.own(tri);
        return !!tri;
      });
      return all ? kept.shape : null;
    } finally {
      faces.dispose();
    }
  }

  /** Wraps a normal prismatic material patch onto an analytic cylinder using exact UV curves. */
  bendSheetMaterial(id: ShapeId, map: import('./types').SheetBendMap): OpResult {
    const oc = this.oc, arena = new Arena();
    const dot = (a: Vec3, b: Vec3) => a.reduce((s,x,i)=>s+x*b[i]!,0);
    const cross = (a: Vec3,b: Vec3): Vec3 => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
    const vectors=[map.flatAcross,map.flatAlong,map.flatNormal,map.axis,map.radial];
    if (![...map.flatOrigin,...map.center,map.radiusAtZero,map.neutralRadius,map.angle,...vectors.flat()].every(Number.isFinite) || vectors.some(v=>Math.abs(Math.hypot(...v)-1)>1e-8) || Math.abs(dot(map.axis,map.radial))>1e-8 || Math.abs(dot(map.flatAcross,map.flatAlong))>1e-8 || Math.abs(dot(map.flatAcross,map.flatNormal))>1e-8 || Math.abs(dot(map.flatAlong,map.flatNormal))>1e-8 || !(map.radiusAtZero>0) || !(map.neutralRadius>0) || !(map.angle>0&&map.angle<=Math.PI+1e-8) || ![1,-1].includes(map.radialSlope)) throw new KernelError(t('sheetCurve.badMap'));
    const topology=this.topology(id);
    const depth=(p: Vec3)=>dot(p.map((x,i)=>x-map.flatOrigin[i]!) as Vec3,map.flatNormal);
    const ds=topology.vertices.map(v=>depth(v.point));
    if (!ds.length) throw new KernelError(t('sheetCurve.normalCut'));
    const low=Math.min(...ds),high=Math.max(...ds);
    const r0=map.radiusAtZero+map.radialSlope*low,r1=map.radiusAtZero+map.radialSlope*high;
    if (!(high-low>1e-8)||!(Math.min(r0,r1)>1e-7)) throw new KernelError(t('sheetCurve.badMap'));
    const caps=topology.faces.flatMap((f,i)=>f.normal&&dot(f.normal,map.flatNormal)>1-1e-8&&Math.abs(depth(f.center)-high)<1e-6?[i]:[]);
    const area=caps.reduce((s,i)=>s+topology.faces[i]!.area,0),volume=this.massProps(id).volume;
    if (!caps.length||Math.abs(area*(high-low)-volume)>1e-6*Math.max(1,volume)) throw new KernelError(t('sheetCurve.normalCut'));
    for (const f of topology.faces) {
      if (f.geometry?.type==='plane' && f.normal && Math.abs(dot(f.normal,map.flatNormal))>1e-8 && Math.abs(dot(f.normal,map.flatNormal))<1-1e-8) throw new KernelError(t('sheetCurve.normalCut'));
      if (f.geometry?.type==='cylinder' && Math.abs(dot(f.geometry.axis,map.flatNormal))<1-1e-8) throw new KernelError(t('sheetCurve.normalCut'));
    }
    const faces=ShapeIndex.of(oc,this.get(id),T.FACE,arena);
    const solids: import('libcascade/single/init').TopoDS_Shape[]=[];
    try {
      const plane=arena.own(new oc.gp_Pln(arena.own(new oc.gp_Ax3(this.pnt(arena,map.flatOrigin),this.dir(arena,map.flatNormal),this.dir(arena,map.flatAcross)))));
      const planeY=cross(map.flatNormal,map.flatAcross);
      const transform=arena.own(new oc.gp_GTrsf2d());
      transform.SetValue(1,1,1/map.neutralRadius); transform.SetValue(2,2,dot(planeY,map.flatAlong));
      const axes=arena.own(new oc.gp_Ax3(this.pnt(arena,map.center),this.dir(arena,map.axis),this.dir(arena,map.radial)));
      for (const index of caps) {
        const face=arena.own(oc.TopoDS.Face(faces.keys[index]!));
        const outer=arena.own(oc.BRepTools.OuterWire(face));
        const wires=ShapeIndex.of(oc,face,'TopAbs_WIRE',arena);
        const surfaces=[r0,r1].map(r=>arena.own(new oc.Geom_CylindricalSurface(axes,r)));
        const converted: { outer:boolean; wires: import('libcascade/single/init').TopoDS_Wire[] }[]=[];
        const sides: import('libcascade/single/init').TopoDS_Face[]=[];
        try {
          for (const wire of wires.keys) {
            const builders=surfaces.map(()=>arena.own(new oc.BRepBuilderAPI_MakeWire()));
            const explorer=arena.own(new oc.BRepTools_WireExplorer(arena.own(oc.TopoDS.Wire(wire)),face));
            let signedArea=0;
            for(;explorer.More();explorer.Next()) {
              const edge=arena.own(explorer.Current());
              const source=oc.BRep_Tool.Curve(edge,0,0);const curve=arena.own(source.returnValue);
              const two=arena.own(oc.GeomAPI.To2d(curve,plane));
              const trimmed=arena.own(new oc.Geom2d_TrimmedCurve(two,source.First,source.Last));
              const uv=arena.own(oc.GeomLib.GTransform(trimmed,transform));
              // Bound the actual trimmed UV curve, including interior extrema of circles/splines.
              // Vertex-only checks miss a closed circle's far side and can wrap outside the bend.
              const uvBounds=arena.own(new oc.Bnd_Box2d());
              oc.BndLib_Add2dCurve.AddOptimal(uv,uv.FirstParameter(),uv.LastParameter(),1e-9,uvBounds);
              if(uvBounds.GetXMin() < -1e-6 || uvBounds.GetXMax() > map.angle+1e-6)throw new KernelError(t('sheetCurve.badMap'));
              const reverse=edge.Orientation()===oc.TopAbs_Orientation.TopAbs_REVERSED;
              let previous: [number,number] | null=null;
              for(let j=0;j<=16;j++){
                const u=uv.FirstParameter()+(uv.LastParameter()-uv.FirstParameter())*(reverse?1-j/16:j/16);
                const p=arena.own(uv.Value(u));const next:[number,number]=[p.X(),p.Y()];
                if(previous)signedArea+=previous[0]*next[1]-next[0]*previous[1];previous=next;
              }
              const edges=surfaces.map(surface=>{
                const mk=arena.own(new oc.BRepBuilderAPI_MakeEdge(uv,surface,uv.FirstParameter(),uv.LastParameter()));
                if(!mk.IsDone())throw new KernelError(t('sheetCurve.buildFailed'));
                let e=arena.own(mk.Edge());
                if(reverse)e=arena.own(oc.TopoDS.Edge(arena.own(e.Reversed())));
                if(!oc.BRepLib.BuildCurves3d(e,1e-7,oc.GeomAbs_Shape.GeomAbs_C1,14,64))throw new KernelError(t('sheetCurve.buildFailed'));
                return e;
              });
              builders.forEach((b,i)=>b.Add(edges[i]!));
              sides.push(arena.own(oc.BRepFill.Face(edges[0]!,edges[1]!)));
            }
            const isOuter=wire.IsSame(outer);
            const reverseWire=isOuter?signedArea<0:signedArea>0;
            converted.push({outer:isOuter,wires:builders.map(b=>{
              let w=arena.own(b.Wire());if(reverseWire)w=arena.own(oc.TopoDS.Wire(arena.own(w.Reversed())));return w;
            })});
          }
          const outerPair=converted.find(c=>c.outer);if(!outerPair)throw new KernelError(t('sheetCurve.buildFailed'));
          const sewing=arena.own(new oc.BRepBuilderAPI_Sewing(1e-6,true,true,true,false));
          for(let i=0;i<2;i++){
            const mk=arena.own(new oc.BRepBuilderAPI_MakeFace(surfaces[i]!,outerPair.wires[i]!,true));
            for(const hole of converted.filter(c=>!c.outer))mk.Add(hole.wires[i]!);
            if(!mk.IsDone())throw new KernelError(t('sheetCurve.buildFailed'));
            sewing.Add(arena.own(mk.Face()));
          }
          for(const side of sides)sewing.Add(side);
          sewing.Perform(arena.own(new oc.Message_ProgressRange()));
          const sewn=arena.own(sewing.SewedShape());
          const shells=ShapeIndex.of(oc,sewn,'TopAbs_SHELL',arena);
          try{
            if(shells.size!==1||sewing.NbFreeEdges()!==0)throw new KernelError(t('sheetCurve.buildFailed'));
            const fixer=arena.own(new oc.ShapeFix_Solid());
            const solid=arena.own(fixer.SolidFromShell(arena.own(oc.TopoDS.Shell(shells.keys[0]!))));
            if(!this.valid(solid))throw new KernelError(t('sheetCurve.buildFailed'));
            solids.push(solid);
          } finally {shells.dispose();}
        } finally {wires.dispose();}
      }
      const compound=arena.own(new oc.TopoDS_Compound());const builder=arena.own(new oc.BRep_Builder());builder.MakeCompound(compound);for(const solid of solids)builder.Add(compound,solid);
      const shape=this.put(compound.Oriented(compound.Orientation()));
      const expected=volume*(r0+r1)/(2*map.neutralRadius),actual=this.massProps(shape).volume;
      if(!this.isValid(shape)||Math.abs(actual-expected)>1e-5*Math.max(1,expected)){this.release(shape);throw new KernelError(t('sheetCurve.buildFailed'));}
      return {shape,faceOrigins:this.topology(shape).faces.map((_,index)=>[{rel:'imported' as const,index}])};
    } catch(e){if(e instanceof KernelError)throw e;throw new KernelError(t('sheetCurve.buildFailed')+': '+this.errorText(e));}
    finally {faces.dispose();arena.dispose();}
  }

  private sectionCap(origins: FaceOrigin[] | undefined, sourceFaceCount: number): boolean {
    const faces = (origins ?? []).filter(o => o.rel !== 'cap' && o.rel !== 'imported' && o.kind === 'face');
    // Coincident tool/body faces can have both origins even before same-domain unification.
    // Any body origin means this region was already a surface, not newly exposed material.
    return faces.some(o => 'index' in o && o.index >= sourceFaceCount) && !faces.some(o => 'index' in o && o.index < sourceFaceCount);
  }

  /**
   * A section view of the shape (C16.3): the material on the viewer's side of the plane (`normal` points to the viewer) is taken away, and what is left is seen
   * from there as lines, with the outlines of the faces the cut made (to be hatched). The viewer looks along `-normal`; `up` is the sheet's up, square to it.
   */
  sectionView(id: ShapeId, plane: { origin: Vec3; normal: Vec3 }, up: Vec3, options: { tolerance?: number; angular?: number; mesh?: boolean; outline?: boolean } = {}): ProjectedView {
    const oc = this.oc;
    const sourceFaceCount = this.topology(id).faces.length;
    const n0 = plane.normal;
    const nl = Math.hypot(n0[0], n0[1], n0[2]);
    if (!(nl > 0)) throw new KernelError(t('kernel.badViewDirection'));
    const n: Vec3 = [n0[0] / nl, n0[1] / nl, n0[2] / nl];
    const made: ShapeId[] = [];
    const arena = new Arena();
    try {
      const box = arena.own(new oc.Bnd_Box());
      oc.BRepBndLib.Add(this.get(id), box, false);
      const a = this.xyz(arena.own(box.CornerMin()));
      const b = this.xyz(arena.own(box.CornerMax()));
      const size = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      // the tool: a block on the viewer's side of the plane, far bigger than the shape, put where the plane is
      const R = 2 * size + 10;
      const tool = this.halfSpace({ origin: plane.origin, normal: n }, R, made, arena);
      const cut = this.boolean('cut', id, tool, { mergeFaces: false });
      made.push(cut.shape);
      // the whole shape is on the viewer's side, so the cut takes all of it (a line put off the part, D-I5): nothing to see and nothing cut, said by the
      // empty `cut` rather than by the hidden-line removal failing on an empty shape
      if (this.topology(cut.shape).faces.length === 0) return { visible: [], hidden: [], box: null, cut: [] };
      const view: ViewDirection = { dir: [-n[0], -n[1], -n[2]], up };
      const seen = this.projectView(cut.shape, view, options);
      // the faces the cut made lie on the plane and face the viewer; their edges, in the view's coordinates
      const ul = Math.hypot(up[0], up[1], up[2]);
      const U: Vec3 = [up[0] / ul, up[1] / ul, up[2] / ul];
      const rx: Vec3 = [view.dir[1] * U[2] - view.dir[2] * U[1], view.dir[2] * U[0] - view.dir[0] * U[2], view.dir[0] * U[1] - view.dir[1] * U[0]];
      const rl = Math.hypot(rx[0], rx[1], rx[2]);
      const R3: Vec3 = [rx[0] / rl, rx[1] / rl, rx[2] / rl];
      const topo = this.topology(cut.shape);
      const onPlane = new Set(
        topo.faces.flatMap((f, i) => {
          if (!this.sectionCap(cut.faceOrigins[i], sourceFaceCount)) return [];
          if (f.surface !== 'plane' || !f.normal) return [];
          const parallel = Math.abs(f.normal[0] * n[0] + f.normal[1] * n[1] + f.normal[2] * n[2]) > 1 - 1e-9;
          const off = Math.abs((f.center[0] - plane.origin[0]) * n[0] + (f.center[1] - plane.origin[1]) * n[1] + (f.center[2] - plane.origin[2]) * n[2]);
          return parallel && off < 1e-6 * Math.max(1, size) ? [i] : [];
        }),
      );
      const tolerance = options.tolerance ?? Math.min(0.05, Math.max(1e-3, size * 1e-3));
      const angular = options.angular ?? 0.1;
      const outlines: number[][] = [];
      topo.edges.forEach((e, ei) => {
        if (e.faces.filter(f => onPlane.has(f)).length !== 1) return;
        const edge = this.subShape(cut.shape, 'edge', ei);
        made.push(edge);
        const curve = arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(this.get(edge)))));
        const flat: number[] = [];
        for (const p of this.along(curve, angular, tolerance)) flat.push(p[0] * R3[0] + p[1] * R3[1] + p[2] * R3[2], p[0] * U[0] + p[1] * U[1] + p[2] * U[2]);
        if (flat.length >= 4) outlines.push(flat);
      });
      return { ...seen, cut: outlines };
    } catch (e) {
      if (e instanceof KernelError) throw e;
      throw new KernelError(t('kernel.projectFailed', { why: this.errorText(e) }));
    } finally {
      for (const m of made) this.release(m);
      arena.dispose();
    }
  }

  /** A block of side 2R × 2R × R on the side of `plane` its normal (of length one) points to, its face on the plane: what takes away all on that side. */
  private halfSpace(plane: { origin: Vec3; normal: Vec3 }, R: number, made: ShapeId[], arena: Arena): ShapeId {
    const oc = this.oc;
    const n = plane.normal;
    const helper: Vec3 = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
    const d = helper[0] * n[0] + helper[1] * n[1] + helper[2] * n[2];
    const xr = [helper[0] - n[0] * d, helper[1] - n[1] * d, helper[2] - n[2] * d];
    const xl = Math.hypot(xr[0]!, xr[1]!, xr[2]!);
    const X: Vec3 = [xr[0]! / xl, xr[1]! / xl, xr[2]! / xl];
    const Y: Vec3 = [n[1] * X[2] - n[2] * X[1], n[2] * X[0] - n[0] * X[2], n[0] * X[1] - n[1] * X[0]];
    const block = this.put(arena.own(new oc.BRepPrimAPI_MakeBox(arena.own(new oc.gp_Pnt(-R, -R, 0)), 2 * R, 2 * R, R)).Shape());
    made.push(block);
    const tool = this.transformed(block, [X[0], Y[0], n[0], plane.origin[0], X[1], Y[1], n[1], plane.origin[1], X[2], Y[2], n[2], plane.origin[2]]);
    made.push(tool);
    return tool;
  }

  /**
   * A stepped or aligned section (D-I5, ADR 0143): what is on the viewer's side of the polyline `path` (the side `normal` points to from its first segment)
   * is taken away; an aligned section's material behind its second segment is then turned about the bend into the first segment's plane. Seen looking
   * against `normal` with `up` up, as `sectionView`; the outlines of the cut faces (those on the cutting planes) are given for hatching, and the lines where
   * the path changes way (a jog, the bend) are not drawn, as ISO 128-44 has it. An empty `cut` when the path misses the shape.
   */
  sectionViewPath(id: ShapeId, cut: { normal: Vec3; path: Vec3[]; aligned?: boolean }, up: Vec3, options: { tolerance?: number; angular?: number; mesh?: boolean; outline?: boolean } = {}): ProjectedView {
    const oc = this.oc;
    const sourceFaceCount = this.topology(id).faces.length;
    const n0 = cut.normal;
    const nl = Math.hypot(n0[0], n0[1], n0[2]);
    if (!(nl > 0)) throw new KernelError(t('kernel.badViewDirection'));
    if (cut.path.length < 2 || !cut.path.every((p) => p.length === 3 && p.every(Number.isFinite))) throw new KernelError(t('kernel.badSectionPath'));
    const n: Vec3 = [n0[0] / nl, n0[1] / nl, n0[2] / nl];
    const made: ShapeId[] = [];
    const arena = new Arena();
    try {
      const box = arena.own(new oc.Bnd_Box());
      oc.BRepBndLib.Add(this.get(id), box, false);
      const a = this.xyz(arena.own(box.CornerMin()));
      const b = this.xyz(arena.own(box.CornerMax()));
      const size = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      const centre: Vec3 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
      const p0 = cut.path[0]!;
      const span = cut.path.reduce((m, p) => Math.max(m, Math.hypot(p[0] - p0[0], p[1] - p0[1], p[2] - p0[2])), 0);
      const away = Math.hypot(centre[0] - p0[0], centre[1] - p0[1], centre[2] - p0[2]);
      // far enough past the path, and through the whole shape along the depth, that nothing on the viewer's side is left
      const reach = 2 * (away + size + span) + 10;
      const plan = planSectionPath(cut.path, n, !!cut.aligned, reach);
      const deep = Math.abs((centre[0] - p0[0]) * plan.depth[0] + (centre[1] - p0[1]) * plan.depth[1] + (centre[2] - p0[2]) * plan.depth[2]) + size + 10;
      const at = (u: number, v: number, w: number): Vec3 => [
        plan.origin[0] + u * plan.x[0] + v * plan.y[0] + w * plan.depth[0],
        plan.origin[1] + u * plan.x[1] + v * plan.y[1] + w * plan.depth[1],
        plan.origin[2] + u * plan.x[2] + v * plan.y[2] + w * plan.depth[2],
      ];
      const poly = arena.own(new oc.BRepBuilderAPI_MakePolygon());
      for (const [u, v] of plan.region) poly.Add(this.pnt(arena, at(u, v, -deep)));
      poly.Close();
      const mkFace = arena.own(new oc.BRepBuilderAPI_MakeFace(arena.own(poly.Wire()), true));
      if (!mkFace.IsDone()) throw new KernelError(t('kernel.opFailed', { label: t('kernel.sectionRegion') }));
      const prism = arena.own(new oc.BRepPrimAPI_MakePrism(arena.own(mkFace.Face()), arena.own(new oc.gp_Vec(plan.depth[0] * 2 * deep, plan.depth[1] * 2 * deep, plan.depth[2] * 2 * deep)), false, true));
      const tool = this.put(this.build(prism, t('kernel.sectionRegion'), arena));
      made.push(tool);
      const kept = this.boolean('cut', id, tool, { mergeFaces: false });
      made.push(kept.shape);
      if (this.topology(kept.shape).faces.length === 0) return { visible: [], hidden: [], box: null, cut: [] };
      const along = (p: Vec3, q: Vec3) => p[0] * q[0] + p[1] * q[1] + p[2] * q[2];
      const tol = 1e-6 * Math.max(1, size);
      const sourcePlanes = cut.aligned ? cut.path.slice(0, -1).map((origin, i) => {
        const d = cut.path[i + 1]!.map((v, k) => v - origin[k]!) as Vec3;
        const normal: Vec3 = [d[1] * plan.depth[2] - d[2] * plan.depth[1], d[2] * plan.depth[0] - d[0] * plan.depth[2], d[0] * plan.depth[1] - d[1] * plan.depth[0]];
        const length = Math.hypot(...normal);
        return { origin, normal: normal.map(v => v / length) as Vec3 };
      }) : plan.cuts;
      const capFaces = new Set(this.topology(kept.shape).faces.flatMap((f, i) => {
        if (!this.sectionCap(kept.faceOrigins[i], sourceFaceCount) || f.surface !== 'plane' || !f.normal) return [];
        return sourcePlanes.some(c => Math.abs(along(f.normal!, c.normal)) > 1 - 1e-9 && Math.abs(along(f.center.map((v, k) => v - c.origin[k]!) as Vec3, c.normal)) < tol) ? [i] : [];
      }));
      let shown = kept.shape;
      let caps: { shape: ShapeId; faces: Set<number> }[] = [{ shape: kept.shape, faces: capFaces }];
      if (plan.turn) {
        // Keep cap provenance through the split and rigid turn. A coplanar uncut surface
        // must not become a cap merely because it lies in the final viewing plane.
        const side = this.halfSpace(plan.turn.split, reach, made, arena);
        const behind = this.boolean('common', kept.shape, side, { mergeFaces: false });
        made.push(behind.shape);
        const rest = this.boolean('cut', kept.shape, side, { mergeFaces: false });
        made.push(rest.shape);
        const inherited = (r: OpResult) => new Set(r.faceOrigins.flatMap((origins, i) => origins.some(o => o.rel !== 'cap' && o.rel !== 'imported' && o.kind === 'face' && capFaces.has(o.index)) ? [i] : []));
        const turned = this.transformed(behind.shape, plan.turn.rows);
        made.push(turned);
        shown = this.join([rest.shape, turned]);
        made.push(shown);
        caps = [{ shape: rest.shape, faces: inherited(rest) }, { shape: turned, faces: inherited(behind) }];
      }
      const view: ViewDirection = { dir: [-n[0], -n[1], -n[2]], up };
      const seen = this.projectView(shown, view, options);
      const ul = Math.hypot(up[0], up[1], up[2]);
      const U: Vec3 = [up[0] / ul, up[1] / ul, up[2] / ul];
      const rx: Vec3 = [view.dir[1] * U[2] - view.dir[2] * U[1], view.dir[2] * U[0] - view.dir[0] * U[2], view.dir[0] * U[1] - view.dir[1] * U[0]];
      const rl = Math.hypot(rx[0], rx[1], rx[2]);
      const R3: Vec3 = [rx[0] / rl, rx[1] / rl, rx[2] / rl];
      const tolerance = options.tolerance ?? Math.min(0.05, Math.max(1e-3, size * 1e-3));
      const angular = options.angular ?? 0.1;
      const outlines: number[][] = [];
      for (const cap of caps) {
        const topo = this.topology(cap.shape);
        const onCut = new Set([...cap.faces].filter(i => {
          const f = topo.faces[i];
          return f?.normal && Math.abs(along(f.normal, n)) > 1 - 1e-9;
        }));
        topo.edges.forEach((e, ei) => {
          if (e.faces.filter(f => onCut.has(f)).length !== 1) return;
          const edge = this.subShape(cap.shape, 'edge', ei);
          made.push(edge);
          const curve = arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(this.get(edge)))));
          const flat: number[] = [];
          for (const p of this.along(curve, angular, tolerance)) flat.push(p[0] * R3[0] + p[1] * R3[1] + p[2] * R3[2], p[0] * U[0] + p[1] * U[1] + p[2] * U[2]);
          if (flat.length >= 4) outlines.push(flat);
        });
      }
      // a jog or the bend is seen edge on: the line where the cut faces either side of it meet (both its ends corners of the cut) is not drawn
      const corners = outlines.flatMap((l) => [[l[0]!, l[1]!], [l[l.length - 2]!, l[l.length - 1]!]] as [number, number][]);
      const isCorner = (x: number, y: number) => corners.some((c) => Math.abs(c[0] - x) < tol && Math.abs(c[1] - y) < tol);
      const onBend = (l: number[]) =>
        l.length >= 4 &&
        isCorner(l[0]!, l[1]!) &&
        isCorner(l[l.length - 2]!, l[l.length - 1]!) &&
        plan.bends.some((bd) => {
          const kx = along(bd.normal, R3);
          const ky = along(bd.normal, U);
          const k0 = along(bd.normal, bd.origin);
          for (let i = 0; i + 1 < l.length; i += 2) if (Math.abs(l[i]! * kx + l[i + 1]! * ky - k0) > tol) return false;
          return true;
        });
      return { ...seen, visible: seen.visible.filter((l) => !onBend(l)), hidden: seen.hidden.filter((l) => !onBend(l)), cut: outlines };
    } catch (e) {
      if (e instanceof KernelError) throw e;
      throw new KernelError(t('kernel.projectFailed', { why: this.errorText(e) }));
    } finally {
      for (const m of made) this.release(m);
      arena.dispose();
    }
  }

  /**
   * A local (partial) section (B1): only what lies inside the closed `outline` (given in the parent's view plane,
   * as 3D points on that plane) is cut, `depth` mm inwards from the side of the part the viewer sees; everything
   * outside the outline is shown as-is. Seen looking against `normal` with `up` up. The outlines of the faces the
   * cut made (on the depth plane) are given for hatching. The whole part uncut, with an empty `cut`, when the
   * outline misses the part; `badLocalSectionDepth` when the depth would reach past the material.
   */
  sectionViewLocal(id: ShapeId, outline: Vec3[], depth: number, plane: { origin: Vec3; normal: Vec3 }, up: Vec3, options: { tolerance?: number; angular?: number; mesh?: boolean; outline?: boolean } = {}): ProjectedView {
    const oc = this.oc;
    const sourceFaceCount = this.topology(id).faces.length;
    const n0 = plane.normal;
    const nl = Math.hypot(n0[0], n0[1], n0[2]);
    if (!(nl > 0)) throw new KernelError(t('kernel.badViewDirection'));
    if (!(depth > 0) || !Number.isFinite(depth)) throw new KernelError(t('kernel.badLocalSectionDepth'));
    if (!outline || outline.length < 3 || !outline.every((p) => p.length === 3 && p.every(Number.isFinite))) throw new KernelError(t('kernel.badLocalSectionOutline'));
    const n: Vec3 = [n0[0] / nl, n0[1] / nl, n0[2] / nl];
    const made: ShapeId[] = [];
    const arena = new Arena();
    try {
      const box = arena.own(new oc.Bnd_Box());
      oc.BRepBndLib.Add(this.get(id), box, false);
      const a = this.xyz(arena.own(box.CornerMin()));
      const b = this.xyz(arena.own(box.CornerMax()));
      const size = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
      // where the part lies along the normal (its box corners projected on it): the cut starts at the side
      // the viewer sees and goes `depth` inwards — SolidWorks measures a local section's depth from the visible surface
      const along = (p: Vec3) => p[0] * n[0] + p[1] * n[1] + p[2] * n[2];
      const extent = (lo3: Vec3, hi3: Vec3): [number, number] => {
        let lo = 0, hi = 0;
        for (let i = 0; i < 3; i++) {
          const x0 = lo3[i]! * n[i]!; const x1 = hi3[i]! * n[i]!;
          lo += Math.min(x0, x1); hi += Math.max(x0, x1);
        }
        return [lo, hi];
      };
      const [partLo, partHi] = extent(a, b);
      /** The outline slid along the normal so that its plane sits at `target`. */
      const shiftOutline = (target: number): Vec3[] => {
        const d = target - along(plane.origin);
        return outline.map((p): Vec3 => [p[0] + n[0] * d, p[1] + n[1] * d, p[2] + n[2] * d]);
      };
      /** The outline's plane at `target`, extruded along -normal for `len` — the solid every cut tool is made of. */
      const prismOf = (target: number, len: number): ShapeId => {
        const pts = shiftOutline(target);
        // a closed outline repeats its first point; MakePolygon would make the closing segment degenerate
        const first = pts[0]!;
        const last = pts[pts.length - 1]!;
        const dup = Math.abs(last[0] - first[0]) < 1e-9 && Math.abs(last[1] - first[1]) < 1e-9 && Math.abs(last[2] - first[2]) < 1e-9;
        const poly = arena.own(new oc.BRepBuilderAPI_MakePolygon());
        for (const p of dup ? pts.slice(0, -1) : pts) poly.Add(this.pnt(arena, p));
        poly.Close();
        const mkFace = arena.own(new oc.BRepBuilderAPI_MakeFace(arena.own(poly.Wire()), true));
        if (!mkFace.IsDone()) throw new KernelError(t('kernel.opFailed', { label: t('kernel.sectionRegion') }));
        const vec = arena.own(new oc.gp_Vec(-n[0] * len, -n[1] * len, -n[2] * len));
        const prism = arena.own(new oc.BRepPrimAPI_MakePrism(arena.own(mkFace.Face()), vec, false, true));
        const shape = this.put(this.build(prism, t('kernel.sectionRegion'), arena));
        made.push(shape);
        return shape;
      };
      // the column of the part's material inside the outline: from in front of the part all the way through it
      const start = Math.max(along(plane.origin), partHi) + 1;
      const column = this.boolean('common', id, prismOf(start, start - partLo + depth + 10));
      made.push(column.shape);
      // the outline misses the part: nothing is cut, the whole part is seen (the drawing says 「沒有切到零件」)
      if (this.topology(column.shape).faces.length === 0) return { ...this.projectView(id, { dir: [-n[0], -n[1], -n[2]], up }, options), cut: [] };
      const cbBox = arena.own(new oc.Bnd_Box());
      oc.BRepBndLib.Add(this.get(column.shape), cbBox, false);
      const [colLo, colHi] = extent(this.xyz(arena.own(cbBox.CornerMin())), this.xyz(arena.own(cbBox.CornerMax())));
      // depth past the material: refused outright, never silently shortened (B1)
      if (colHi - colLo < depth) throw new KernelError(t('kernel.badLocalSectionDepth'));
      // the cut tool: the outline at the surface the viewer sees, `depth` inwards
      const tool = prismOf(colHi, depth);

      // cut the tool out of the part: only inside the outline and within depth is removed
      const kept = this.boolean('cut', id, tool, { mergeFaces: false });
      made.push(kept.shape);
      if (this.topology(kept.shape).faces.length === 0) return { visible: [], hidden: [], box: null, cut: [] };

      const view: ViewDirection = { dir: [-n[0], -n[1], -n[2]], up };
      const seen = this.projectView(kept.shape, view, options);

      // cut faces: planar, square to the view, `depth` below the surface the cut starts at
      const dOff = colHi - depth - along(plane.origin);
      const depthPlane: Vec3 = [plane.origin[0] + n[0] * dOff, plane.origin[1] + n[1] * dOff, plane.origin[2] + n[2] * dOff];
      const tol = 1e-6 * Math.max(1, size);
      const topo = this.topology(kept.shape);
      const onCut = new Set(
        topo.faces.flatMap((f, i) => {
          if (!this.sectionCap(kept.faceOrigins[i], sourceFaceCount)) return [];
          if (f.surface !== 'plane' || !f.normal) return [];
          const parallel = Math.abs(f.normal[0] * n[0] + f.normal[1] * n[1] + f.normal[2] * n[2]) > 1 - 1e-9;
          const off = Math.abs((f.center[0] - depthPlane[0]) * n[0] + (f.center[1] - depthPlane[1]) * n[1] + (f.center[2] - depthPlane[2]) * n[2]);
          return parallel && off < tol ? [i] : [];
        }),
      );

      const tolerance = options.tolerance ?? Math.min(0.05, Math.max(1e-3, size * 1e-3));
      const angular = options.angular ?? 0.1;
      const ul = Math.hypot(up[0], up[1], up[2]);
      const U: Vec3 = [up[0] / ul, up[1] / ul, up[2] / ul];
      const rx: Vec3 = [view.dir[1] * U[2] - view.dir[2] * U[1], view.dir[2] * U[0] - view.dir[0] * U[2], view.dir[0] * U[1] - view.dir[1] * U[0]];
      const rl = Math.hypot(rx[0], rx[1], rx[2]);
      const R3: Vec3 = [rx[0] / rl, rx[1] / rl, rx[2] / rl];
      const outlines: number[][] = [];
      topo.edges.forEach((e, ei) => {
        if (e.faces.filter(f => onCut.has(f)).length !== 1) return;
        const edge = this.subShape(kept.shape, 'edge', ei);
        made.push(edge);
        const curve = arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(this.get(edge)))));
        const flat: number[] = [];
        for (const p of this.along(curve, angular, tolerance)) flat.push(p[0] * R3[0] + p[1] * R3[1] + p[2] * R3[2], p[0] * U[0] + p[1] * U[1] + p[2] * U[2]);
        if (flat.length >= 4) outlines.push(flat);
      });
      return { ...seen, cut: outlines };
    } catch (e) {
      if (e instanceof KernelError) throw e;
      throw new KernelError(t('kernel.projectFailed', { why: this.errorText(e) }));
    } finally {
      for (const m of made) this.release(m);
      arena.dispose();
    }
  }

  // ------------------------------------------------------------------ surfaces (C8.1, C9.2–C9.4, Phase 4b)

  /**
   * How far a shape is from another (4b, ADR 0067): the distance from points of `sample`'s mesh (about `maxSamples` of them, spread over it) to `reference`. With
   * `expected`, `deviation` is the largest |distance − expected|: what a surface made by offsetting is checked by, since OCCT can give a valid shape that is not
   * the offset asked for. `worst` is the point of `sample` that is farthest from `expected`.
   */
  gapReport(sample: ShapeId, reference: ShapeId, expected = 0, maxSamples = 300): GapReport {
    const oc = this.oc;
    const mesh = this.mesh(sample, { tolerance: 0.1, angular: 0.3 });
    const n = mesh.positions.length / 3;
    if (n === 0) throw new KernelError(t('surface.nothingToMeasure'));
    const step = Math.max(1, Math.floor(n / maxSamples));
    const arena = new Arena();
    // a gap is to the surface: to a solid, its boundary (the distance from a point inside a solid to the solid is 0)
    let ref = this.get(reference);
    if (this.solidCount(reference) > 0) {
      const boundary = ShapeIndex.of(oc, ref, T.FACE, arena);
      ref = this.compound(boundary.keys, arena);
    }
    let min = Infinity;
    let max = 0;
    let sum = 0;
    let count = 0;
    let deviation = 0;
    let worst: Vec3 = [mesh.positions[0]!, mesh.positions[1]!, mesh.positions[2]!];
    try {
      for (let i = 0; i < n; i += step) {
        const p: Vec3 = [mesh.positions[3 * i]!, mesh.positions[3 * i + 1]!, mesh.positions[3 * i + 2]!];
        const vertex = arena.own(arena.own(new oc.BRepBuilderAPI_MakeVertex(this.pnt(arena, p))).Vertex());
        const d = this.apart(vertex, ref);
        if (!d.IsDone() || d.NbSolution() < 1) continue;
        const dist = d.Value();
        min = Math.min(min, dist);
        max = Math.max(max, dist);
        sum += dist;
        count++;
        if (Math.abs(dist - expected) > deviation) {
          deviation = Math.abs(dist - expected);
          worst = p;
        }
      }
    } finally {
      arena.dispose();
    }
    if (count === 0) throw new KernelError(t('surface.nothingToMeasure'));
    return { samples: count, min, max, mean: sum / count, deviation, worst };
  }

  /**
   * The faces `faceIndices` of a shape offset by `distance` along their normals (positive: outward), as a surface (a face, or a shell when they are connected) (C9.2, ADR 0067).
   * When `distance === 0`, the selected faces are sewn and deep-copied in place as a surface body without invoking OCCT's offset builder.
   * For non-zero offsets, the faces are sewn first, so a region offsets as one piece. The result is measured against the faces it came from, and refused when it is not `distance`
   * from them to `tolerance` (0.05 mm): OCCT answers that it is done and gives a valid shape when the offset is more than the surface can bear. Every output face
   * has the face it was made from as its origin.
   */
  offsetFaces(target: ShapeId, faceIndices: number[], distance: number, options: { tolerance?: number; join?: 'arc' | 'intersection' } = {}): OpResult & { gap: GapReport } {
    if (faceIndices.length === 0) throw new KernelError(t('surface.noFaces'));
    if (!Number.isFinite(distance)) throw new KernelError(t('surface.badDistance'));
    const oc = this.oc;
    const arena = new Arena();
    const faces = ShapeIndex.of(oc, this.get(target), T.FACE, arena);
    const made: ShapeId[] = [];
    try {
      const picked = [...new Set(faceIndices)].map((i) => {
        const f = faces.keys[i];
        if (!f) throw new KernelError(t('edit.faceOutOfRange', { index: i }));
        return i;
      });
      const sewing = arena.own(new oc.BRepBuilderAPI_Sewing(1e-6, true, true, true, false));
      for (const i of picked) sewing.Add(faces.keys[i]!);
      sewing.Perform(arena.own(new oc.Message_ProgressRange()));
      const region = arena.own(sewing.SewedShape());
      if (distance === 0) {
        if (!this.valid(region)) throw new KernelError(t('surface.offsetFailed', { why: t('surface.invalid') }));
        const copier = arena.own(new oc.BRepBuilderAPI_Copy(region, true, false));
        const out = arena.own(copier.Shape());
        if (!this.valid(out)) throw new KernelError(t('surface.offsetFailed', { why: t('surface.invalid') }));
        const id = this.put(out.Oriented(out.Orientation()));
        made.push(id);
        const regionId = this.put(region.Oriented(region.Orientation()));
        let gap: GapReport;
        try {
          gap = this.gapReport(id, regionId, 0);
        } finally {
          this.release(regionId);
        }
        const tolerance = options.tolerance ?? SURFACE_TOLERANCE;
        if (gap.deviation > tolerance) throw new KernelError(t('surface.gapTooBig', { distance: 0, worst: round3(gap.deviation), tolerance }));
        const outFaces = ShapeIndex.of(oc, out, T.FACE, arena);
        try {
          const origins: FaceOrigin[][] = outFaces.keys.map(() => []);
          for (const index of picked) {
            const orig = faces.keys[index]!;
            const piece = sewing.IsModified(orig) ? arena.own(sewing.Modified(orig)) : orig;
            const copied = arena.own(copier.ModifiedShape(piece));
            const j = outFaces.indexOf(copied);
            if (j >= 0 && !origins[j]!.some((o) => 'index' in o && o.index === index)) origins[j]!.push({ rel: 'generated', kind: 'face', index });
          }
          made.length = 0;
          return { shape: id, faceOrigins: origins, gap };
        } finally {
          outFaces.dispose();
        }
      }
      const mk = arena.own(new oc.BRepOffsetAPI_MakeOffsetShape());
      try {
        mk.PerformByJoin(region, distance, 1e-4, oc.BRepOffset_Mode.BRepOffset_Skin, false, false, options.join === 'intersection' ? oc.GeomAbs_JoinType.GeomAbs_Intersection : oc.GeomAbs_JoinType.GeomAbs_Arc, false, arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('surface.offsetFailed', { why: this.errorText(e) }));
      }
      if (!mk.IsDone()) throw new KernelError(t('surface.offsetFailed', { why: t('surface.notDone') }));
      // the result is copied with its geometry: OCCT's offset surfaces refer to what the builder holds, which is let go with it
      const built = arena.own(mk.Shape());
      if (!this.valid(built)) throw new KernelError(t('surface.offsetFailed', { why: t('surface.invalid') }));
      const copier = arena.own(new oc.BRepBuilderAPI_Copy(built, true, false));
      const out = arena.own(copier.Shape());
      const id = this.put(out.Oriented(out.Orientation()));
      made.push(id);
      const regionId = this.put(region.Oriented(region.Orientation()));
      let gap: GapReport;
      try {
        gap = this.gapReport(id, regionId, Math.abs(distance));
      } finally {
        this.release(regionId);
      }
      const tolerance = options.tolerance ?? SURFACE_TOLERANCE;
      const wrong = gapError(gap, Math.abs(distance), options.join === 'intersection');
      if (wrong > tolerance) throw new KernelError(t('surface.gapTooBig', { distance: Math.abs(distance), worst: round3(wrong), tolerance }));
      // the face each output face was made from
      const outFaces = ShapeIndex.of(oc, out, T.FACE, arena);
      const sewn = ShapeIndex.of(oc, region, T.FACE, arena);
      try {
        const origins: FaceOrigin[][] = outFaces.keys.map(() => []);
        for (const index of picked) {
          const orig = faces.keys[index]!;
          // sewing may have rebuilt the face: the offset knows the sewn one
          const piece = sewing.IsModified(orig) ? arena.own(sewing.Modified(orig)) : orig;
          for (const g of [...this.list(mk.Generated(piece)), ...this.list(mk.Modified(piece))]) {
            const j = outFaces.indexOf(arena.own(copier.ModifiedShape(g)));
            if (j >= 0 && !origins[j]!.some((o) => 'index' in o && o.index === index)) origins[j]!.push({ rel: 'generated', kind: 'face', index });
            g.delete();
          }
        }
        // the faces a rounded join adds round an edge of the region come from that edge
        const edges = ShapeIndex.of(oc, this.get(target), T.EDGE, arena);
        try {
          const onPicked = new Set<number>();
          for (const index of picked) {
            const sub = ShapeIndex.of(oc, faces.keys[index]!, T.EDGE, arena);
            sub.keys.forEach((e) => onPicked.add(edges.indexOf(e)));
            sub.dispose();
          }
          for (const k of onPicked) {
            const orig = edges.keys[k]!;
            const edge = sewing.IsModifiedSubShape(orig) ? arena.own(sewing.ModifiedSubShape(orig)) : orig;
            for (const g of this.list(mk.Generated(edge))) {
              const j = outFaces.indexOf(arena.own(copier.ModifiedShape(g)));
              if (j >= 0 && origins[j]!.length === 0) origins[j]!.push({ rel: 'generated', kind: 'edge', index: k });
              g.delete();
            }
          }
        } finally {
          edges.dispose();
        }
        made.length = 0;
        return { shape: id, faceOrigins: origins, gap };
      } finally {
        outFaces.dispose();
        sewn.dispose();
      }
    } finally {
      for (const m of made) this.release(m);
      faces.dispose();
      arena.dispose();
    }
  }

  /**
   * The whole solid offset by `distance` (4b, ADR 0067): the gap all round. OCCT gives a closed shell, which a boolean will not take as a tool; it is made into
   * the solid it bounds. Measured like `offsetFaces`. A negative distance shrinks the solid.
   */
  offsetSolid(target: ShapeId, distance: number, options: { tolerance?: number; join?: 'arc' | 'intersection' } = {}): { shape: ShapeId; gap: GapReport } {
    if (!(Math.abs(distance) > 0) || !Number.isFinite(distance)) throw new KernelError(t('surface.zeroDistance'));
    if (this.solidCount(target) === 0) throw new KernelError(t('surface.notSolid'));
    const oc = this.oc;
    const arena = new Arena();
    try {
      const mk = arena.own(new oc.BRepOffsetAPI_MakeOffsetShape());
      try {
        mk.PerformByJoin(this.get(target), distance, 1e-4, oc.BRepOffset_Mode.BRepOffset_Skin, false, false, options.join === 'intersection' ? oc.GeomAbs_JoinType.GeomAbs_Intersection : oc.GeomAbs_JoinType.GeomAbs_Arc, false, arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('surface.offsetFailed', { why: this.errorText(e) }));
      }
      if (!mk.IsDone()) throw new KernelError(t('surface.offsetFailed', { why: t('surface.notDone') }));
      // copied with its geometry (see offsetFaces)
      let out = arena.own(this.copied(arena.own(mk.Shape()), arena));
      if (String(out.ShapeType()) === 'TopAbs_SHELL') out = arena.own(arena.own(new oc.BRepBuilderAPI_MakeSolid(oc.TopoDS.Shell(out))).Solid());
      if (!this.valid(out)) throw new KernelError(t('surface.offsetFailed', { why: t('surface.invalid') }));
      const id = this.put(out.Oriented(out.Orientation()));
      const gap = this.gapReport(id, target, Math.abs(distance));
      const tolerance = options.tolerance ?? SURFACE_TOLERANCE;
      const wrong = gapError(gap, Math.abs(distance), options.join === 'intersection');
      if (wrong > tolerance || (distance > 0 && this.massProps(id).volume <= this.massProps(target).volume)) {
        this.release(id);
        throw new KernelError(t('surface.gapTooBig', { distance: Math.abs(distance), worst: round3(wrong), tolerance }));
      }
      return { shape: id, gap };
    } finally {
      arena.dispose();
    }
  }

  /**
   * Surfaces sewn into one (C9.3 縫織): shapes whose edges meet to `tolerance` become one shell; closed, and when `makeSolid` is asked, the solid it bounds. Reports the
   * edges left free (the open boundary) and those shared by more than two faces. Sewing does not make faces, so every face of the result is a face of the shapes put in
   * (counted one shape after the other) that is the same or was mended to meet its neighbours: `faceOrigins`.
   */
  knit(shapes: ShapeId[], tolerance = 1e-4, makeSolid = true): { shape: ShapeId; freeEdges: number; multipleEdges: number; solid: boolean; faceOrigins: FaceOrigin[][] } {
    if (shapes.length === 0) throw new KernelError(t('surface.nothingToKnit'));
    const oc = this.oc;
    const arena = new Arena();
    const inputs = shapes.map((s) => ShapeIndex.of(oc, this.get(s), T.FACE, arena));
    try {
      const sewing = arena.own(new oc.BRepBuilderAPI_Sewing(tolerance, true, true, true, false));
      for (const s of shapes) sewing.Add(this.get(s));
      try {
        sewing.Perform(arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('surface.knitFailed', { why: this.errorText(e) }));
      }
      const sewn = arena.own(sewing.SewedShape());
      const freeEdges = sewing.NbFreeEdges();
      const multipleEdges = sewing.NbMultipleEdges();
      const originsOf = (id: ShapeId): FaceOrigin[][] => {
        const out = ShapeIndex.of(oc, this.get(id), T.FACE, arena);
        try {
          const origins: FaceOrigin[][] = out.keys.map(() => []);
          let n = 0;
          for (const input of inputs) {
            for (const f of input.keys) {
              const piece = sewing.IsModified(f) ? arena.own(sewing.Modified(f)) : f;
              const k = out.indexOf(piece);
              if (k >= 0) origins[k]!.push({ rel: 'same', kind: 'face', index: n });
              n++;
            }
          }
          return origins;
        } finally {
          out.dispose();
        }
      };
      if (makeSolid && freeEdges === 0 && multipleEdges === 0) {
        const shells = ShapeIndex.of(oc, sewn, 'TopAbs_SHELL', arena);
        try {
          if (shells.size === 1) {
            const fix = arena.own(new oc.ShapeFix_Solid());
            const solid = arena.own(fix.SolidFromShell(arena.own(oc.TopoDS.Shell(shells.keys[0]!))));
            const id = this.put(solid.Oriented(solid.Orientation()));
            if (this.isValid(id) && this.massProps(id).volume > 0) return { shape: id, freeEdges, multipleEdges, solid: true, faceOrigins: originsOf(id) };
            this.release(id);
          }
        } finally {
          shells.dispose();
        }
      }
      const id = this.put(sewn.Oriented(sewn.Orientation()));
      return { shape: id, freeEdges, multipleEdges, solid: false, faceOrigins: originsOf(id) };
    } finally {
      for (const input of inputs) input.dispose();
      arena.dispose();
    }
  }

  /**
   * A surface patch over a boundary (C9.2 填補): the edges `edgeIndices` of `target`, each with the face beside it that the patch is to meet tangent (`support`, the
   * face's number, or null for an edge alone) when `continuity` is 'tangent'. Reports how far the patch is from the boundary (`g0`) and from the tangent (`g1`).
   * An edge alone gives a patch that is only as good as its boundary (ADR 0067: 1 mm against 0.02 mm with the supporting face on a sphere).
   */
  fillSurface(target: ShapeId, edgeIndices: number[], support: (number | null)[] = [], continuity: 'contact' | 'tangent' = 'tangent'): { shape: ShapeId; g0: number; g1: number } {
    if (edgeIndices.length === 0) throw new KernelError(t('surface.noEdges'));
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(target);
    const edges = ShapeIndex.of(oc, shape, T.EDGE, arena);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    try {
      const filling = arena.own(new oc.BRepFill_Filling(3, 15, 2, false, 1e-5, 1e-4, 0.01, 0.1, 8, 9));
      edgeIndices.forEach((ei, k) => {
        const e = edges.keys[ei];
        if (!e) throw new KernelError(t('kernel.edgeOutOfRange', { index: ei }));
        const si = support[k] ?? null;
        const f = si === null ? undefined : faces.keys[si];
        if (continuity === 'tangent' && f) filling.Add(arena.own(oc.TopoDS.Edge(e)), arena.own(oc.TopoDS.Face(f)), oc.GeomAbs_Shape.GeomAbs_G1, true);
        else filling.Add(arena.own(oc.TopoDS.Edge(e)), oc.GeomAbs_Shape.GeomAbs_C0, true);
      });
      try {
        filling.Build();
      } catch (e) {
        throw new KernelError(t('surface.fillFailed', { why: this.errorText(e) }));
      }
      if (!filling.IsDone()) throw new KernelError(t('surface.fillFailed', { why: t('surface.notDone') }));
      const patch = arena.own(filling.Face());
      if (!this.valid(patch)) throw new KernelError(t('surface.fillFailed', { why: t('surface.invalid') }));
      return { shape: this.put(patch.Oriented(patch.Orientation())), g0: filling.G0Error(), g1: continuity === 'tangent' ? filling.G1Error() : 0 };
    } finally {
      edges.dispose();
      faces.dispose();
      arena.dispose();
    }
  }

  /** A flat patch over a closed loop of edges of `target` that lie in one plane (C9.2 平坦曲面). */
  flatSurface(target: ShapeId, edgeIndices: number[]): ShapeId {
    if (edgeIndices.length === 0) throw new KernelError(t('surface.noEdges'));
    const oc = this.oc;
    const arena = new Arena();
    const edges = ShapeIndex.of(oc, this.get(target), T.EDGE, arena);
    try {
      const wire = arena.own(new oc.BRepBuilderAPI_MakeWire());
      for (const ei of edgeIndices) {
        const e = edges.keys[ei];
        if (!e) throw new KernelError(t('kernel.edgeOutOfRange', { index: ei }));
        wire.Add(arena.own(oc.TopoDS.Edge(e)));
      }
      if (!wire.IsDone()) throw new KernelError(t('surface.loopNotConnected'));
      const mk = arena.own(new oc.BRepBuilderAPI_MakeFace(arena.own(wire.Wire()), true));
      if (!mk.IsDone()) throw new KernelError(t('surface.loopNotFlat'));
      const face = arena.own(mk.Face());
      return this.put(face.Oriented(face.Orientation()));
    } finally {
      edges.dispose();
      arena.dispose();
    }
  }

  /** Flat face(s) directly from the closed regions of a sketch (C9.2 平坦曲面, ADR 0304), preserving holes. */
  flatSurfaceFromSketch(frame: Frame, regions: Region[]): OpResult {
    if (regions.length === 0) throw new KernelError(t('kernel.noFace'));
    const oc = this.oc;
    const arena = new Arena();
    const sources = new Map<TopoDS_Shape, string>();
    try {
      const plane = arena.own(
        new oc.gp_Pln(arena.own(new oc.gp_Ax3(this.pnt(arena, frame.origin), this.dir(arena, frame.normal), this.dir(arena, frame.xDir)))),
      );
      const key = (r: Region) => r.outer.map((seg) => seg.source).sort()[0]!;
      const madeFaces = regions.map((r) => {
        const mf = arena.own(new oc.BRepBuilderAPI_MakeFace(plane, this.wire(arena, frame, r.outer, false, sources), true));
        for (const h of r.holes) mf.Add(this.wire(arena, frame, h, true, sources));
        if (!mf.IsDone()) throw new KernelError(t('kernel.noFace'));
        return { face: arena.own(mf.Face()), key: key(r) };
      });
      let shape: TopoDS_Shape;
      if (madeFaces.length === 1) {
        shape = madeFaces[0]!.face;
      } else {
        const compound = arena.own(new oc.TopoDS_Compound());
        const builder = arena.own(new oc.TopoDS_Builder());
        builder.MakeCompound(compound);
        for (const m of madeFaces) builder.Add(compound, m.face);
        shape = compound;
      }
      if (!this.valid(shape)) throw new KernelError(t('surface.loopNotFlat'));
      const out = ShapeIndex.of(oc, shape, T.FACE, arena);
      try {
        if (out.size !== regions.length) throw new KernelError(t('kernel.noFace'));
        const faceOrigins: FaceOrigin[][] = out.keys.map(() => []);
        for (const m of madeFaces) {
          const j = out.indexOf(m.face);
          if (j >= 0) faceOrigins[j] = [{ rel: 'generated', kind: 'profileEdge', source: m.key }];
        }
        return { shape: this.put(shape.Oriented(shape.Orientation())), faceOrigins };
      } finally {
        out.dispose();
      }
    } finally {
      arena.dispose();
    }
  }

  /** The volume of the mesh of a solid (the signed volumes of the tetrahedra the triangles make with the origin): what a viewer would see, which a solid that is not closed does not give. */
  private meshVolume(id: ShapeId): number {
    const m = this.mesh(id);
    const P = m.positions;
    let v = 0;
    for (let i = 0; i < m.indices.length; i += 3) {
      const a = m.indices[i]! * 3;
      const b = m.indices[i + 1]! * 3;
      const c = m.indices[i + 2]! * 3;
      v += (P[a]! * (P[b + 1]! * P[c + 2]! - P[b + 2]! * P[c + 1]!) - P[a + 1]! * (P[b]! * P[c + 2]! - P[b + 2]! * P[c]!) + P[a + 2]! * (P[b]! * P[c + 1]! - P[b + 1]! * P[c]!)) / 6;
    }
    return v;
  }

  /**
   * A surface made into a solid `thickness` thick (C9.4 厚面): positive toward the side its normals point to, negative the other way. OCCT can give the solid inside out
   * (a negative volume); it is turned the right way. Checked: valid, one solid, and its farthest point from the surface is the thickness.
   */
  thicken(surface: ShapeId, thickness: number, options: { tolerance?: number } = {}): { shape: ShapeId; gap: GapReport; faceOrigins: FaceOrigin[][] } {
    if (!(Math.abs(thickness) > 0) || !Number.isFinite(thickness)) throw new KernelError(t('surface.zeroThickness'));
    if (this.solidCount(surface) > 0) throw new KernelError(t('surface.notSurface'));
    const oc = this.oc;
    const arena = new Arena();
    const inFaces = ShapeIndex.of(oc, this.get(surface), T.FACE, arena);
    const inEdges = ShapeIndex.of(oc, this.get(surface), T.EDGE, arena);
    try {
      const mk = arena.own(new oc.BRepOffsetAPI_MakeThickSolid());
      try {
        mk.MakeThickSolidBySimple(this.get(surface), thickness);
        mk.Build(arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('surface.thickenFailed', { why: this.errorText(e) }));
      }
      if (!mk.IsDone()) throw new KernelError(t('surface.thickenFailed', { why: t('surface.notDone') }));
      // copied with its geometry, as an offset is: what the builder made may refer to what it holds
      const copier = arena.own(new oc.BRepBuilderAPI_Copy(arena.own(mk.Shape()), true, false));
      let id = this.put(copier.Shape());
      if (this.massProps(id).volume < 0) {
        const turned = this.get(id).Reversed();
        this.release(id);
        id = this.put(turned);
      }
      const check = this.check(id);
      if (!check.valid || check.solids !== 1 || this.massProps(id).volume <= 0) {
        this.release(id);
        throw new KernelError(t('surface.thickenFailed', { why: t('surface.invalid') }));
      }
      // OCCT's simple thickening does not intersect the offsets at an edge where two faces meet at an angle: the result passes the checks above and its volume is a number, but the
      // faces at that edge do not close the solid (measured: an L of two planes gives a volume that the mesh of the same solid does not agree with). The solid is measured twice,
      // by its faces and by its mesh, and what disagrees is refused.
      const byFaces = this.massProps(id).volume;
      const byMesh = this.meshVolume(id);
      if (Math.abs(byMesh - byFaces) > 0.005 * Math.abs(byFaces) + 1e-6) {
        this.release(id);
        throw new KernelError(t('surface.thickenSharp', { faces: round3(byFaces), mesh: round3(byMesh) }));
      }
      const gap = this.gapReport(id, surface, Math.abs(thickness));
      const tolerance = options.tolerance ?? SURFACE_TOLERANCE;
      if (Math.abs(gap.max - Math.abs(thickness)) > tolerance) {
        this.release(id);
        throw new KernelError(t('surface.thickenWrong', { thickness: Math.abs(thickness), got: round3(gap.max), tolerance }));
      }
      // where each face of the solid came from: the face of the surface that is still there, the face made from it, and the faces made from its edges
      const out = ShapeIndex.of(oc, this.get(id), T.FACE, arena);
      try {
        const origins: FaceOrigin[][] = out.keys.map(() => []);
        const into = (s: TopoDS_Shape): number => out.indexOf(arena.own(copier.ModifiedShape(s)));
        inFaces.keys.forEach((f, i) => {
          const same = into(f);
          if (same >= 0) origins[same]!.push({ rel: 'same', kind: 'face', index: i });
          for (const g of [...this.list(mk.Generated(f)), ...this.list(mk.Modified(f))]) {
            const j = into(g);
            if (j >= 0 && j !== same && origins[j]!.length === 0) origins[j]!.push({ rel: 'generated', kind: 'face', index: i });
            g.delete();
          }
        });
        inEdges.keys.forEach((e, i) => {
          for (const g of this.list(mk.Generated(e))) {
            const j = into(g);
            if (j >= 0 && origins[j]!.length === 0) origins[j]!.push({ rel: 'generated', kind: 'edge', index: i });
            g.delete();
          }
        });
        // the walls round the edges are not in the builder's history: such a face is the one an edge of the surface lies on
        const mids = this.topology(surface).edges.map((e) => e.mid);
        out.keys.forEach((face, j) => {
          if (origins[j]!.length > 0) return;
          const i = mids.findIndex((mid) => {
            const vertex = arena.own(arena.own(new oc.BRepBuilderAPI_MakeVertex(this.pnt(arena, mid))).Vertex());
            const d = this.apart(vertex, face);
            return d.IsDone() && d.NbSolution() > 0 && d.Value() < 1e-5;
          });
          if (i >= 0) origins[j]!.push({ rel: 'generated', kind: 'edge', index: i });
        });
        return { shape: id, gap, faceOrigins: origins };
      } finally {
        out.dispose();
      }
    } finally {
      inFaces.dispose();
      inEdges.dispose();
      arena.dispose();
    }
  }

  /**
   * A solid cut along a surface (C9.4 以曲面除料): the surface (a face or a shell) is swept along `dir` into a tool, and the solid keeps what is on the side of
   * the surface the direction points away from (`keep: 'behind'`) or toward (`'ahead'`). The surface has to reach across the solid.
   */
  cutWithSurface(target: ShapeId, surface: ShapeId, dir: Vec3, keep: 'behind' | 'ahead' = 'behind'): OpResult {
    const tool = this.surfaceTool(target, surface, dir);
    try {
      return this.boolean(keep === 'behind' ? 'cut' : 'common', target, tool.shape);
    } catch (e) {
      if (e instanceof KernelError) throw e;
      throw new KernelError(t('surface.cutFailed', { why: this.errorText(e) }));
    } finally {
      this.release(tool.shape);
    }
  }

  /**
   * The surface (a face or a shell) swept along `dir` far enough to clear `target` wherever the surface is: the solid that a cut with the surface takes away. The faces of
   * it that are the surface as it was are `generated` from the face of the surface, those made from an edge of the surface from that edge. It is the caller's to release.
   */
  surfaceTool(target: ShapeId, surface: ShapeId, dir: Vec3): OpResult {
    const len = Math.hypot(dir[0], dir[1], dir[2]);
    if (!(len > 0)) throw new KernelError(t('kernel.badViewDirection'));
    if (this.solidCount(surface) > 0) throw new KernelError(t('surface.notSurface'));
    const oc = this.oc;
    const arena = new Arena();
    const inFaces = ShapeIndex.of(oc, this.get(surface), T.FACE, arena);
    const inEdges = ShapeIndex.of(oc, this.get(surface), T.EDGE, arena);
    let tool: ShapeId | null = null;
    try {
      const box = arena.own(new oc.Bnd_Box());
      oc.BRepBndLib.Add(this.get(target), box, false);
      const a = this.xyz(arena.own(box.CornerMin()));
      const b = this.xyz(arena.own(box.CornerMax()));
      // long enough to carry the surface clear across the solid, wherever the surface is
      const sb = this.bounds(surface);
      const far = Math.max(...sb.max.map(Math.abs), ...sb.min.map(Math.abs));
      const reach = 2 * Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) + 2 * far + 10;
      const sweep = arena.own(new oc.BRepPrimAPI_MakePrism(this.get(surface), arena.own(new oc.gp_Vec((dir[0] / len) * reach, (dir[1] / len) * reach, (dir[2] / len) * reach)), false, true));
      if (!sweep.IsDone()) throw new KernelError(t('surface.cutFailed', { why: t('surface.notDone') }));
      tool = this.put(sweep.Shape());
      if (this.solidCount(tool) === 0) throw new KernelError(t('surface.cutFailed', { why: t('surface.notClosedSweep') }));
      const out = ShapeIndex.of(oc, this.get(tool), T.FACE, arena);
      try {
        const origins: FaceOrigin[][] = out.keys.map(() => []);
        inFaces.keys.forEach((f, i) => {
          const j = out.indexOf(arena.own(sweep.FirstShape(f)));
          if (j >= 0) origins[j]!.push({ rel: 'generated', kind: 'face', index: i });
        });
        inEdges.keys.forEach((e, i) => {
          for (const g of this.list(sweep.Generated(e))) {
            const j = out.indexOf(g);
            if (j >= 0 && origins[j]!.length === 0) origins[j]!.push({ rel: 'generated', kind: 'edge', index: i });
            g.delete();
          }
        });
        const made = tool;
        tool = null;
        return { shape: made, faceOrigins: origins };
      } finally {
        out.dispose();
      }
    } catch (e) {
      if (e instanceof KernelError) throw e;
      throw new KernelError(t('surface.cutFailed', { why: this.errorText(e) }));
    } finally {
      if (tool !== null) this.release(tool);
      inFaces.dispose();
      inEdges.dispose();
      arena.dispose();
    }
  }

  /**
   * Only the faces `faceIndices` of a shape (C9.3 修剪, after a split): the others go, and what is left is a compound of those faces, which still share the edges they
   * shared. Every face of the result is the face it was (`faceOrigins`).
   */
  keepFaces(target: ShapeId, faceIndices: number[]): OpResult {
    const oc = this.oc;
    const arena = new Arena();
    const faces = ShapeIndex.of(oc, this.get(target), T.FACE, arena);
    try {
      const picked = [...new Set(faceIndices)].sort((x, y) => x - y);
      if (picked.length === 0) throw new KernelError(t('surface.noFaces'));
      const kept = picked.map((i) => {
        const f = faces.keys[i];
        if (!f) throw new KernelError(t('edit.faceOutOfRange', { index: i }));
        return f;
      });
      const id = this.put(this.compound(kept, arena));
      const out = ShapeIndex.of(oc, this.get(id), T.FACE, arena);
      try {
        const origins: FaceOrigin[][] = out.keys.map(() => []);
        picked.forEach((index, k) => {
          const j = out.indexOf(kept[k]!);
          if (j >= 0) origins[j]!.push({ rel: 'same', kind: 'face', index });
        });
        return { shape: id, faceOrigins: origins };
      } finally {
        out.dispose();
      }
    } finally {
      faces.dispose();
      arena.dispose();
    }
  }

  /**
   * 「互相修剪曲面」 (P-3, ADR 0109): two surface bodies cut at the curves where they cross, each into the pieces it is made of. One general fuse of the two (`BRepAlgoAPI_BuilderAlgo`,
   * with its history), then the faces of the result that lie on the same surface are merged again (a hole across the seam of a cylinder is one patch, not two). Each result is a
   * compound of the pieces of its own surface, and every piece says which face of its input it came from (`faceOrigins`, `modified`, or `same` when the face was not touched). Pieces of
   * the two surfaces that lie on each other (the same plane twice) are refused: a piece cannot be in two bodies. What is left to the caller: that nothing was cut (the surfaces do not
   * meet, or only touch), which shows as the same number of faces as went in.
   */
  trimSurfaces(a: ShapeId, b: ShapeId): { a: OpResult; b: OpResult } {
    if (this.solidCount(a) > 0 || this.solidCount(b) > 0) throw new KernelError(t('surface.notSurface'));
    const oc = this.oc;
    const arena = new Arena();
    const inputs = [ShapeIndex.of(oc, this.get(a), T.FACE, arena), ShapeIndex.of(oc, this.get(b), T.FACE, arena)];
    try {
      const args = arena.own(new oc.NCollection_List_TopoDS_Shape());
      args.Append(this.get(a));
      args.Append(this.get(b));
      const mk = arena.own(new oc.BRepAlgoAPI_BuilderAlgo());
      try {
        mk.SetArguments(args);
        mk.SetToFillHistory(true);
        mk.Build(arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('surface.trimFailed', { why: this.errorText(e) }));
      }
      if (mk.HasErrors() || !mk.IsDone()) throw new KernelError(t('surface.trimFailed', { why: t('surface.notDone') }));
      mk.SimplifyResult(true, true, 1e-9);
      const raw = arena.own(mk.Shape());
      if (!this.valid(raw)) throw new KernelError(t('surface.trimFailed', { why: t('surface.invalid') }));
      const out = ShapeIndex.of(oc, raw, T.FACE, arena);
      try {
        // the pieces each input face became: where they are in the whole result, and whether the face was touched at all
        const pieces = inputs.map((src) =>
          src.keys.map((face) => {
            const modified = this.list(mk.Modified(face));
            try {
              if (modified.length > 0) return { at: modified.map((m) => out.indexOf(m)).filter((j) => j >= 0), same: false };
              return { at: mk.IsDeleted(face) ? [] : [out.indexOf(face)].filter((j) => j >= 0), same: true };
            } finally {
              for (const m of modified) m.delete();
            }
          }),
        );
        const mine = pieces.map((p) => new Set(p.flatMap((x) => x.at)));
        if ([...mine[0]!].some((j) => mine[1]!.has(j))) throw new KernelError(t('surface.trimCoincident'));
        const made: ShapeId[] = [];
        try {
          const result = pieces.map((p, which): OpResult => {
            const at = [...mine[which]!].sort((x, y) => x - y);
            if (at.length === 0) throw new KernelError(t('surface.trimFailed', { why: t('surface.invalid') }));
            const id = this.put(this.compound(at.map((j) => out.keys[j]!), arena));
            made.push(id);
            const faces = ShapeIndex.of(oc, this.get(id), T.FACE, arena);
            try {
              const origins: FaceOrigin[][] = faces.keys.map(() => []);
              p.forEach((x, i) => {
                for (const j of x.at) {
                  const k = faces.indexOf(out.keys[j]!);
                  if (k >= 0) origins[k]!.push({ rel: x.same ? 'same' : 'modified', kind: 'face', index: i });
                }
              });
              return { shape: id, faceOrigins: origins };
            } finally {
              faces.dispose();
            }
          });
          return { a: result[0]!, b: result[1]! };
        } catch (e) {
          for (const id of made) this.release(id);
          throw e;
        }
      } finally {
        out.dispose();
      }
    } finally {
      for (const i of inputs) i.dispose();
      arena.dispose();
    }
  }

  /**
   * A one-face surface made longer past the edges `edgeIndices` by `length` (C9.3 延伸): the face is grown along its own parameters (`BRepLib::ExtendFace`, tried in
   * ADR 0071 on a plane, a cylinder, a cone and a freeform side). Which side of the face each edge is one of is found by trying them: extending a side takes the edge
   * from the boundary of the face, so the side that does is the edge's. A periodic side (the way round a cylinder) has no end to extend and is refused. The result
   * is checked: valid, larger, and the face it was lies within it.
   */
  extendFace(target: ShapeId, edgeIndices: number[], length: number, options: { tolerance?: number } = {}): OpResult {
    if (edgeIndices.length === 0) throw new KernelError(t('surface.noEdges'));
    if (!(length > 0) || !Number.isFinite(length)) throw new KernelError(t('surface.zeroDistance'));
    if (this.solidCount(target) > 0) throw new KernelError(t('surface.notSurface'));
    const oc = this.oc;
    const arena = new Arena();
    const faces = ShapeIndex.of(oc, this.get(target), T.FACE, arena);
    const topology = this.topology(target);
    try {
      if (faces.size !== 1) throw new KernelError(t('surface.extendOneFace'));
      const face = arena.own(oc.TopoDS.Face(faces.keys[0]!));
      type Sides = [boolean, boolean, boolean, boolean];
      const extendOn = (sides: Sides): TopoDS_Shape => {
        const out = arena.own(new oc.TopoDS_Face());
        oc.BRepLib.ExtendFace(face, length, sides[0], sides[1], sides[2], sides[3], out);
        return out;
      };
      const chosen: Sides = [false, false, false, false];
      for (const ei of edgeIndices) {
        const e = topology.edges[ei];
        if (!e) throw new KernelError(t('kernel.edgeOutOfRange', { index: ei }));
        const mid = arena.own(arena.own(new oc.BRepBuilderAPI_MakeVertex(this.pnt(arena, e.mid))).Vertex());
        let best = -1;
        let far = length / 4;
        for (let k = 0; k < 4; k++) {
          const sides: Sides = [k === 0, k === 1, k === 2, k === 3];
          let grown: TopoDS_Shape;
          try {
            grown = extendOn(sides);
          } catch (e) {
            rethrowTrap(e);
            continue;
          }
          const boundary = ShapeIndex.of(oc, grown, T.EDGE, arena);
          try {
            const d = this.apart(mid, this.compound(boundary.keys, arena));
            if (d.IsDone() && d.NbSolution() > 0 && d.Value() > far) {
              far = d.Value();
              best = k;
            }
          } finally {
            boundary.dispose();
          }
        }
        if (best < 0) throw new KernelError(t('surface.extendNoSide'));
        chosen[best] = true;
      }
      let grown: TopoDS_Shape;
      try {
        grown = extendOn(chosen);
      } catch (e) {
        throw new KernelError(t('surface.extendFailed', { why: this.errorText(e) }));
      }
      const id = this.put(grown.Oriented(grown.Orientation()));
      const fail = (why: string): never => {
        this.release(id);
        throw new KernelError(t('surface.extendFailed', { why }));
      };
      if (!this.isValid(id)) fail(t('surface.invalid'));
      const before = topology.faces[0]!.area;
      const after = this.topology(id).faces.reduce((a, f) => a + f.area, 0);
      if (!(after > before * (1 + 1e-6))) fail(t('surface.extendNoGrowth'));
      // what was there is still there: the old face's points are on the new one
      const kept = this.gapReport(target, id);
      if (kept.max > (options.tolerance ?? SURFACE_TOLERANCE)) fail(t('surface.extendMoved', { moved: round3(kept.max) }));
      return { shape: id, faceOrigins: [[{ rel: 'modified', kind: 'face', index: 0 }]] };
    } finally {
      faces.dispose();
      arena.dispose();
    }
  }

  /**
   * The faces of a shape converted to B-splines (so that another CAD reads them: an offset surface is an OCCT type); the shape is the same to 1e-4 mm.
   */
  toBSpline(id: ShapeId): ShapeId {
    const oc = this.oc;
    const arena = new Arena();
    try {
      try {
        const conv = arena.own(new oc.BRepBuilderAPI_NurbsConvert(this.get(id), true));
        const out = arena.own(conv.Shape());
        return this.put(out.Oriented(out.Orientation()));
      } catch (e) {
        // the converter stops on some faces that are B-splines already (the rounded join of an offset round a freeform edge: ADR 0067's limits)
        throw new KernelError(t('surface.bsplineFailed', { why: this.refusalWords(e) }));
      }
    } finally {
      arena.dispose();
    }
  }

  /** A ruled face between actual rails; reject intersecting rails and crossing generators before construction. */
  ruledSurface(a: {shape:ShapeId;edge:number}, b: {shape:ShapeId;edge:number}, reverseSecond=false): ShapeId {
    const arena=new Arena(),oc=this.oc,indexA=ShapeIndex.of(oc,this.get(a.shape),T.EDGE,arena),indexB=ShapeIndex.of(oc,this.get(b.shape),T.EDGE,arena);
    try {
      const first=indexA.keys[a.edge],second=indexB.keys[b.edge];if(!first||!second)throw new KernelError(t('surfaceTools.pickEdges'));
      return this.put(this.ruledFace(first,reverseSecond?arena.own(second.Reversed()):second,arena));
    } finally {indexA.dispose();indexB.dispose();arena.dispose();}
  }

  private ruledFace(first:TopoDS_Shape,second:TopoDS_Shape,arena:Arena):TopoDS_Shape {
    const oc=this.oc,a=arena.own(oc.TopoDS.Edge(first)),b=arena.own(oc.TopoDS.Edge(second));
    const distance=(a:TopoDS_Shape,b:TopoDS_Shape)=>{
      const d=this.apart(a,b);
      if(!d.IsDone())throw new KernelError(t('surfaceTools.invalid'));return d.Value();
    };
    if(distance(a,b)<1e-7)throw new KernelError(t('surfaceTools.crossing'));
    const points=(edge:typeof a)=>{
      const c=arena.own(new oc.BRepAdaptor_Curve(edge)),lo=c.FirstParameter(),hi=c.LastParameter(),reverse=edge.Orientation()===oc.TopAbs_Orientation.TopAbs_REVERSED;
      return [0,.25,.5,.75,1].map(f=>this.xyz(arena.own(c.Value(lo+(hi-lo)*(reverse?1-f:f)))));
    };
    const pa=points(a),pb=points(b),generators: {shape:TopoDS_Shape;a:Vec3;b:Vec3}[]=[];
    for(let i=0;i<pa.length;i++) {
      const p=pa[i]!,q=pb[i]!;
      if(Math.hypot(...sub3(p,q))<1e-7)throw new KernelError(t('surfaceTools.crossing'));
      if(generators.some(g=>Math.hypot(...sub3(g.a,p))<1e-7&&Math.hypot(...sub3(g.b,q))<1e-7))continue;
      const edge=arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(this.pnt(arena,p),this.pnt(arena,q))).Edge());
      if(generators.some(g=>distance(g.shape,edge)<1e-7))throw new KernelError(t('surfaceTools.crossing'));
      generators.push({shape:edge,a:p,b:q});
    }
    const face=arena.own(oc.BRepFill.Face(a,b)),props=arena.own(new oc.GProp_GProps());oc.BRepGProp.SurfaceProperties(face,props,false,false);
    if(!this.valid(face)||!(props.Mass()>1e-9))throw new KernelError(t('surfaceTools.invalid'));
    return face.Oriented(face.Orientation());
  }

  /** A planar line or circular edge radiated perpendicular to its tangent in the reference plane. */
  radiatedSurface(target:ShapeId,index:number,normal:Vec3,distance:number):ShapeId {
    if(!normal.every(Number.isFinite)||Math.hypot(...normal)<1e-12||!Number.isFinite(distance)||Math.abs(distance)<1e-9 || Math.abs(distance)>1e6)throw new KernelError(t('surfaceTools.range'));
    const oc=this.oc,arena=new Arena(),edges=ShapeIndex.of(oc,this.get(target),T.EDGE,arena);
    try {
      const source=edges.keys[index];if(!source)throw new KernelError(t('surfaceTools.pickEdges'));
      const edge=arena.own(oc.TopoDS.Edge(source)),curve=arena.own(new oc.BRepAdaptor_Curve(edge)),kind=String(curve.GetType()).replace('GeomAbs_','').toLowerCase(),n=scale3(normal,1/Math.hypot(...normal));
      let offset:TopoDS_Shape;
      if(kind==='line') {
        const a=this.xyz(arena.own(curve.Value(curve.FirstParameter()))),b=this.xyz(arena.own(curve.Value(curve.LastParameter()))),tangent=sub3(b,a);
        if(Math.abs(dot3(tangent,n))>1e-9*Math.hypot(...tangent))throw new KernelError(t('surfaceTools.planarEdge'));
        const v=scale3(cross3(tangent,n),distance/Math.hypot(...tangent)),transform=arena.own(new oc.gp_Trsf());transform.SetTranslation(arena.own(new oc.gp_Vec(...v)));
        offset=arena.own(this.movedCopy(edge,transform,arena));
      } else if(kind==='circle') {
        const circle=arena.own(curve.Circle()),axis=arena.own(circle.Axis()),direction=this.xyz(arena.own(axis.Direction())),along=dot3(direction,n);
        if(Math.abs(along)<1-1e-9)throw new KernelError(t('surfaceTools.planarEdge'));
        const radius=circle.Radius()+distance*(along>0?1:-1);
        if(!(radius>1e-7))throw new KernelError(t('surfaceTools.crossing'));
        const enlarged=arena.own(new oc.gp_Circ(arena.own(circle.Position()),radius));
        offset=arena.own(arena.own(new oc.BRepBuilderAPI_MakeEdge(enlarged,curve.FirstParameter(),curve.LastParameter())).Edge());
        if(edge.Orientation()===oc.TopAbs_Orientation.TopAbs_REVERSED)offset=arena.own(offset.Reversed());
      } else throw new KernelError(t('surfaceTools.planarEdge'));
      return this.put(this.ruledFace(edge,offset,arena));
    } finally {edges.dispose();arena.dispose();}
  }

  /** Actual apparent contours of a trimmed face on a sketch plane. Analytic lines/circles remain analytic; other curves are sampled. */
  silhouetteCurves(id: ShapeId, face: number, frame: Frame): Segment[] {
    const oc=this.oc, arena=new Arena(),faces=ShapeIndex.of(oc,this.get(id),T.FACE,arena);
    try {
      const target=faces.keys[face];if(!target)throw new KernelError(t('reference.lost'));
      const algo=arena.own(new oc.HLRBRep_Algo());algo.Add(target,0);
      const axes=arena.own(new oc.gp_Ax2(this.pnt(arena,frame.origin),this.dir(arena,frame.normal),this.dir(arena,frame.xDir)));
      algo.Projector(arena.own(new oc.HLRAlgo_Projector(axes)));algo.Update();algo.Hide();
      const lines=arena.own(new oc.HLRBRep_HLRToShape(algo));
      const outlines=[arena.own(lines.OutLineVCompound()),arena.own(lines.OutLineHCompound())].filter(s=>!s.IsNull());
      if(!outlines.length)outlines.push(...[arena.own(lines.VCompound()),arena.own(lines.HCompound())].filter(s=>!s.IsNull()));
      if(!outlines.length)throw new KernelError(t('silhouette.empty'));
      const shape=arena.own(this.compound(outlines,arena));
      const edges=ShapeIndex.of(oc,shape,T.EDGE,arena);
      const out:Segment[]=[];
      try {for(const edge of edges.keys) {
        const curve=arena.own(new oc.BRepAdaptor_Curve(arena.own(oc.TopoDS.Edge(edge))));
        const type=String(curve.GetType()).replace('GeomAbs_','').toLowerCase(),first=curve.FirstParameter(),last=curve.LastParameter();
        const point=(u:number):P2=>{const p=arena.own(curve.Value(u));return [p.X(),p.Y()];};
        const source=String(out.length);
        if(type==='line') {const a=point(first),b=point(last);if(Math.hypot(a[0]-b[0],a[1]-b[1])>1e-7)out.push({kind:'line',a,b,source});}
        else if(type==='circle') {
          const circle=arena.own(curve.Circle()),p=arena.own(circle.Location()),c:P2=[p.X(),p.Y()],r=circle.Radius();
          if(last-first>=2*Math.PI-1e-7)out.push({kind:'circle',c,r,source});
          else {const dir=arena.own(arena.own(circle.Axis()).Direction());const a=point(first),b=point(last);out.push({kind:'arc',c,r,from:dir.Z()>0?a:b,to:dir.Z()>0?b:a,ccw:true,source});}
        } else {
          const points=Array.from({length:65},(_,i)=>point(first+(last-first)*i/64));
          const closed=Math.hypot(points[0]![0]-points[64]![0],points[0]![1]-points[64]![1])<1e-7;
          if(closed)points.pop();out.push({kind:'spline',points,closed,source});
        }
      }} finally {edges.dispose();}
      // A periodic surface may put a silhouette exactly on its seam. HLR lists that as a sewn/boundary edge,
      // rather than an internal outline. Include it only when its actual surface normals are perpendicular
      // to the viewing direction along the edge; interior seams must not become apparent contours.
      const original=ShapeIndex.of(oc,target,T.EDGE,arena),surface=arena.own(new oc.BRepAdaptor_Surface(arena.own(oc.TopoDS.Face(target)),true));
      try {for(const key of original.keys) {
        const edge=arena.own(oc.TopoDS.Edge(key)),face=arena.own(oc.TopoDS.Face(target));
        if(!oc.BRep_Tool.IsClosed(edge,face))continue;
        const pc=arena.own(new oc.BRepAdaptor_Curve2d(edge,face)),first=pc.FirstParameter(),last=pc.LastParameter();
        let tangent=true;
        for(const fraction of [.1,.3,.5,.7,.9]) {
          const uv=arena.own(pc.Value(first+(last-first)*fraction));
          const d=surface.EvalD1(uv.X(),uv.Y());arena.own(d.Point);
          const du=this.xyz(arena.own(d.D1U)),dv=this.xyz(arena.own(d.D1V));
          const n=cross3(du,dv),length=Math.hypot(...n)*Math.hypot(...frame.normal);
          if(!(length>1e-12)||Math.abs(dot3(n,frame.normal))>1e-9*length){tangent=false;break;}
        }
        if(!tangent)continue;
        const curve=arena.own(new oc.BRepAdaptor_Curve(edge));
        const local=(u:number):P2=>{const p=this.xyz(arena.own(curve.Value(u))),delta=sub3(p,frame.origin);return [dot3(delta,frame.xDir),dot3(delta,frame.yDir)];};
        const a=local(curve.FirstParameter()),b=local(curve.LastParameter());
        if(String(curve.GetType())==='GeomAbs_Line' && Math.hypot(a[0]-b[0],a[1]-b[1])>1e-7) {
          const same=(p:P2,q:P2)=>Math.hypot(p[0]-q[0],p[1]-q[1])<1e-7;
          if(!out.some(s=>s.kind==='line'&&((same(s.a,a)&&same(s.b,b))||(same(s.a,b)&&same(s.b,a)))))out.push({kind:'line',a,b,source:String(out.length)});
        }
      }} finally {original.dispose();}
      if(!out.length)throw new KernelError(t('silhouette.empty'));
      const center=(s:Segment):P2=>s.kind==='line'?[(s.a[0]+s.b[0])/2,(s.a[1]+s.b[1])/2]:s.kind==='spline'?s.points[Math.floor(s.points.length/2)]!:s.c;
      out.sort((a,b)=>{const p=center(a),q=center(b);return p[0]-q[0]||p[1]-q[1]||a.kind.localeCompare(b.kind);});
      return out;
    } finally {faces.dispose();arena.dispose();}
  }

  /** C8.2: retains every branch of open or closed sketch paths projected along a line onto selected, trimmed faces. */
  projectedCurve(frame: Frame, paths: Segment[][], targets: { shape: ShapeId; face: number }[], dir: Vec3): ShapeId {
    if (!dir.every(Number.isFinite) || Math.hypot(...dir) < 1e-12 || !paths.length || !targets.length) throw new KernelError(t('projection.empty'));
    const oc = this.oc, arena = new Arena();
    const indexes: ShapeIndex[] = [];
    try {
      const wires: TopoDS_Shape[] = [];
      const direction = this.dir(arena, dir);
      for (const target of targets) {
        const index = ShapeIndex.of(oc, this.get(target.shape), T.FACE, arena); indexes.push(index);
        const face = index.keys[target.face];
        if (!face) throw new KernelError(t('edit.faceOutOfRange', { index: target.face }));
        for (const path of paths) {
          const wire = this.wire(arena, frame, path, false, new Map());
          const projection = arena.own(new oc.BRepProj_Projection(wire, face, direction));
          if (!projection.IsDone()) continue;
          for (projection.Init(); projection.More(); projection.Next()) wires.push(arena.own(projection.Current()));
        }
      }
      if (!wires.length) throw new KernelError(t('projection.empty'));
      return this.put(this.compound(wires, arena));
    } finally { for (const index of indexes) index.dispose(); arena.dispose(); }
  }

  /** C8.2: intersection of two bounded sketch extrusion surfaces. The bound follows the actual wire boxes and the angle of the normals. */
  intersectSketchCurves(a: Frame, pathsA: Segment[][], b: Frame, pathsB: Segment[][]): ShapeId {
    const cross = [a.normal[1]*b.normal[2]-a.normal[2]*b.normal[1], a.normal[2]*b.normal[0]-a.normal[0]*b.normal[2], a.normal[0]*b.normal[1]-a.normal[1]*b.normal[0]];
    const sine = Math.hypot(...cross) / (Math.hypot(...a.normal)*Math.hypot(...b.normal));
    if (!Number.isFinite(sine) || sine < 1e-5) throw new KernelError(t('projection.parallel'));
    if (!pathsA.length || !pathsB.length) throw new KernelError(t('projection.empty'));
    const oc = this.oc, arena = new Arena();
    let edges: ShapeIndex | undefined;
    try {
      const wa = pathsA.map(p => this.wire(arena, a, p, false, new Map()));
      const wb = pathsB.map(p => this.wire(arena, b, p, false, new Map()));
      const box = arena.own(new oc.Bnd_Box());
      for (const wire of [...wa, ...wb]) oc.BRepBndLib.Add(wire, box, false);
      const lo = this.xyz(arena.own(box.CornerMin())), hi = this.xyz(arena.own(box.CornerMax()));
      const span = (Math.hypot(...hi.map((v,i)=>v-lo[i]!)) + 1) / sine;
      if (!Number.isFinite(span) || span > 1e9) throw new KernelError(t('projection.parallel'));
      const surface = (wire: TopoDS_Wire, frame: Frame) => {
        const n = frame.normal.map(v=>v/Math.hypot(...frame.normal)) as Vec3;
        const transform = arena.own(new oc.gp_Trsf());
        transform.SetTranslation(arena.own(new oc.gp_Vec(-span*n[0],-span*n[1],-span*n[2])));
        const start = arena.own(this.movedCopy(wire, transform, arena));
        const prism = arena.own(new oc.BRepPrimAPI_MakePrism(start, arena.own(new oc.gp_Vec(2*span*n[0],2*span*n[1],2*span*n[2])), false, true));
        return arena.own(prism.Shape());
      };
      const sa = wa.map(w=>surface(w,a)), sb = wb.map(w=>surface(w,b));
      const sections: TopoDS_Shape[] = [];
      for (const first of sa) for (const second of sb) {
        const section = arena.own(new oc.BRepAlgoAPI_Section(first, second, false));
        section.Approximation(true);
        sections.push(arena.own(this.build(section, t('feature.projectedCurve'), arena)));
      }
      const result = arena.own(this.compound(sections, arena));
      edges = ShapeIndex.of(oc, result, T.EDGE, arena);
      if (!edges.size) throw new KernelError(t('projection.empty'));
      return this.put(result.Oriented(result.Orientation()));
    } finally { edges?.dispose(); arena.dispose(); }
  }

  /**
   * Splits a face along curves projected onto it (C8.1 分割線): each closed loop of `loops` drawn in `frame` is projected along `dir` onto face `faceIndex` of the
   * target, and the face is cut along them. A line of sight crosses the shape more than once, and the projection has a wire on each crossing: only the nearest to the
   * drawn loop (the first one met) is used, unless `throughAll`. Where a region crosses the seam of a periodic face the cut leaves it in two pieces, which are
   * merged again with the edges of the loop kept. `regions` are the faces of the result that the loops bound (the numbers of the pieces inside them), and `regionLoops` the loop each is of.
   */
  splitByProjection(target: ShapeId, faceIndex: number, frame: Frame, loops: Segment[][], dir: Vec3, throughAll = false): OpResult & { regions: number[]; regionLoops: number[] } {
    const len = Math.hypot(dir[0], dir[1], dir[2]);
    if (!(len > 0)) throw new KernelError(t('kernel.badViewDirection'));
    if (loops.length === 0) throw new KernelError(t('surface.nothingProjected'));
    const oc = this.oc;
    const arena = new Arena();
    const shape = this.get(target);
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    try {
      const face = faces.keys[faceIndex];
      if (!face) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
      const centre = (s: TopoDS_Shape): Vec3 => {
        const box = arena.own(new oc.Bnd_Box());
        oc.BRepBndLib.Add(s, box, false);
        const lo = this.xyz(arena.own(box.CornerMin()));
        const hi = this.xyz(arena.own(box.CornerMax()));
        return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2];
      };
      // each loop projected: the drawn loop's centre, and each projected wire's: the nearest along the line of sight is the first one met
      const used: { wire: TopoDS_Shape; loop: number }[] = [];
      loops.forEach((segments, li) => {
        const wire = this.wire(arena, frame, segments, false, new Map<TopoDS_Shape, string>());
        const proj = arena.own(new oc.BRepProj_Projection(wire, face, arena.own(this.dir(arena, [dir[0] / len, dir[1] / len, dir[2] / len]))));
        if (!proj.IsDone()) throw new KernelError(t('surface.nothingProjected'));
        const from = centre(wire);
        const found: { wire: TopoDS_Shape; along: number }[] = [];
        for (proj.Init(); proj.More(); proj.Next()) {
          const w = proj.Current();
          const c = centre(w);
          found.push({ wire: w, along: ((c[0] - from[0]) * dir[0] + (c[1] - from[1]) * dir[1] + (c[2] - from[2]) * dir[2]) / len });
        }
        // the projection runs both ways along the line; the sight is the way `dir` points
        const ahead = found.filter((f) => f.along > -1e-6);
        if (ahead.length === 0) throw new KernelError(t('surface.nothingProjected'));
        for (const u of throughAll ? ahead : [ahead.sort((x, y) => x.along - y.along)[0]!]) used.push({ wire: u.wire, loop: li });
      });
      const split = arena.own(new oc.BRepFeat_SplitShape(shape));
      for (const u of used) split.Add(arena.own(oc.TopoDS.Wire(u.wire)), arena.own(oc.TopoDS.Face(face)));
      try {
        split.Build(arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('surface.splitFailed', { why: this.errorText(e) }));
      }
      const cut = arena.own(split.Shape());
      // the loops' edges as the cut has them, kept while the pieces of one region are merged
      const loopEdges: { edge: TopoDS_Shape; loop: number }[] = [];
      for (const u of used) {
        const ex = arena.own(new oc.TopExp_Explorer(u.wire, oc.TopAbs_ShapeEnum.TopAbs_EDGE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
        for (; ex.More(); ex.Next()) {
          const e = ex.Current();
          const modified = this.list(split.Modified(e));
          for (const m of modified.length > 0 ? modified : [e]) loopEdges.push({ edge: m, loop: u.loop });
        }
      }
      const unifier = arena.own(new oc.ShapeUpgrade_UnifySameDomain(cut, true, true, false));
      for (const e of loopEdges) unifier.KeepShape(e.edge);
      unifier.Build();
      const out = unifier.Shape();
      if (!this.valid(out)) {
        out.delete();
        throw new KernelError(t('surface.splitFailed', { why: t('surface.invalid') }));
      }
      const history = arena.own(unifier.History());
      const before = ShapeIndex.of(oc, shape, T.FACE, arena);
      const after = ShapeIndex.of(oc, out, T.FACE, arena);
      const edgesOut = ShapeIndex.of(oc, out, T.EDGE, arena);
      try {
        const origins: FaceOrigin[][] = after.keys.map(() => []);
        const regions: number[] = [];
        const regionLoops: number[] = [];
        // every face of the result comes from a face of the target (the split one gives several)
        before.keys.forEach((f, i) => {
          const pieces = i === faceIndex ? this.list(split.Modified(f)) : [f];
          const mapped: TopoDS_Shape[] = [];
          for (const p of pieces) {
            const merged = this.list(history.Modified(p));
            mapped.push(...(merged.length > 0 ? merged : [p]));
          }
          for (const m of mapped) {
            const j = after.indexOf(m);
            if (j >= 0 && !origins[j]!.some((o) => 'index' in o && o.index === i)) origins[j]!.push({ rel: i === faceIndex ? 'modified' : 'same', kind: 'face', index: i });
          }
        });
        // a piece of the split face is a region when every edge round it is an edge of a loop; the loop it is of is the first that bounds it
        const keep = new Map<number, number>();
        for (const e of loopEdges) {
          const k = edgesOut.indexOf(e.edge);
          if (k >= 0 && !keep.has(k)) keep.set(k, e.loop);
        }
        const around = (f: TopoDS_Shape): number[] => {
          const sub = ShapeIndex.of(oc, f, T.EDGE, arena);
          try {
            return sub.keys.map((e) => edgesOut.indexOf(e));
          } finally {
            sub.dispose();
          }
        };
        after.keys.forEach((f, j) => {
          if (!origins[j]!.some((o) => 'index' in o && o.index === faceIndex)) return;
          const es = around(f);
          if (es.length > 0 && es.every((k) => keep.has(k))) {
            regions.push(j);
            regionLoops.push(Math.min(...es.map((k) => keep.get(k)!)));
          }
        });
        return { shape: this.put(out), faceOrigins: origins, regions, regionLoops };
      } finally {
        before.dispose();
        after.dispose();
        edgesOut.dispose();
      }
    } finally {
      faces.dispose();
      arena.dispose();
    }
  }

  // ------------------------------------------------------------------ plastic part features (C4.11, Phase 6)

  /**
   * The solid of a lip or a groove (C4.11, ADR 0079): on the planar face `faceIndex` of `target`, a ring that follows the outer outline of the face. The outline is offset inward
   * (`BRepOffsetAPI_MakeOffset`) by `offset` and by `offset + width`, and the ring between the two is grown `height` along the outward normal of the face (`out`: a lip) or along
   * the inward one (`in`: what a groove takes away). The ring has to lie on the face (the face itself, with its holes: a ring over the cavity of a shell is refused), and it
   * has to be there: an offset that is larger than the face is wide fails. `sides` says what each face of the tool is, for its name: an end, or a side made from an
   * edge of the face's outline (the body's edge number) on the outer or the inner side of the ring. The tool is the caller's to release.
   */
  ringTool(target: ShapeId, faceIndex: number, offset: number, width: number, height: number, direction: 'out' | 'in'): { shape: ShapeId; sides: RingSide[]; area: number } {
    if (![offset, width, height].every(Number.isFinite) || !(offset >= 0) || !(width > 0) || !(height > 0)) throw new KernelError(t('lip.badSizes'));
    const oc = this.oc;
    const arena = new Arena();
    const topology = this.topology(target);
    const info = topology.faces[faceIndex];
    if (!info) throw new KernelError(t('edit.faceOutOfRange', { index: faceIndex }));
    if (info.surface !== 'plane' || !info.normal) throw new KernelError(t('lip.planeOnly'));
    const faces = ShapeIndex.of(oc, this.get(target), T.FACE, arena);
    const bodyEdges = ShapeIndex.of(oc, this.get(target), T.EDGE, arena);
    const made: ShapeId[] = [];
    try {
      const face = arena.own(oc.TopoDS.Face(faces.keys[faceIndex]!));
      const outer = arena.own(oc.BRepTools.OuterWire(face));
      const diagonal = (s: TopoDS_Shape) => {
        const box = arena.own(new oc.Bnd_Box());
        oc.BRepBndLib.Add(s, box, false);
        const lo = this.xyz(arena.own(box.CornerMin()));
        const hi = this.xyz(arena.own(box.CornerMax()));
        return Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]);
      };
      // the outline offset inward by d (the wire does not say which side is in: the one that is smaller is)
      const inward = (d: number): TopoDS_Shape => {
        if (d < 1e-12) return outer;
        const size = diagonal(outer);
        for (const sign of [-1, 1]) {
          const mk = arena.own(new oc.BRepOffsetAPI_MakeOffset(outer, oc.GeomAbs_JoinType.GeomAbs_Intersection, false));
          try {
            mk.Perform(sign * d);
            if (!mk.IsDone()) continue;
          } catch (e) {
            rethrowTrap(e);
            continue;
          }
          const wires = ShapeIndex.of(oc, arena.own(mk.Shape()), 'TopAbs_WIRE', arena);
          if (wires.size !== 1) continue;
          const wire = arena.own(oc.TopoDS.Wire(wires.keys[0]!));
          if (diagonal(wire) < size - 1e-9) return wire;
        }
        throw new KernelError(t('lip.offsetFailed', { distance: d }));
      };
      const w1 = inward(offset);
      const w2 = inward(offset + width);
      const mkRing = arena.own(new oc.BRepBuilderAPI_MakeFace(w1 as never, true));
      mkRing.Add(arena.own(oc.TopoDS.Wire(w2.Reversed())));
      if (!mkRing.IsDone()) throw new KernelError(t('lip.offsetFailed', { distance: offset + width }));
      const ring = arena.own(mkRing.Face());
      const ringId = this.put(ring.Oriented(ring.Orientation()));
      made.push(ringId);
      const area = this.topology(ringId).faces.reduce((a, f) => a + f.area, 0);
      if (!(area > 1e-9)) throw new KernelError(t('lip.offsetFailed', { distance: offset + width }));
      const n = info.normal;
      const sign = direction === 'out' ? 1 : -1;
      const step: Vec3 = [n[0] * sign * height, n[1] * sign * height, n[2] * sign * height];
      const prism = (f: TopoDS_Shape) => {
        const mk = arena.own(new oc.BRepPrimAPI_MakePrism(f, arena.own(new oc.gp_Vec(step[0], step[1], step[2])), false, true));
        return mk.Shape();
      };
      const tool = this.put(prism(ring));
      made.push(tool);
      if (this.solidCount(tool) !== 1) throw new KernelError(t('lip.offsetFailed', { distance: offset + width }));
      // the ring must lie on the face (with its holes): what the ring and the face have in common, grown the same height, is all of the ring
      const common = this.boolean('common', tool, this.put(prism(face)));
      const shared = this.massProps(common.shape).volume;
      this.release(common.shape);
      if (!(shared >= area * height * (1 - 1e-6))) throw new KernelError(t('lip.notOnFace'));

      // what each face of the tool is
      const dirv: Vec3 = [n[0] * sign, n[1] * sign, n[2] * sign];
      const along = (p: Vec3) => p[0] * dirv[0] + p[1] * dirv[1] + p[2] * dirv[2];
      const base = along(info.center);
      const outline = ShapeIndex.of(oc, outer, T.EDGE, arena);
      const candidates = outline.keys.map((e) => ({ edge: e, index: bodyEdges.indexOf(e) }));
      const sides: RingSide[] = this.topology(tool).faces.map((f): RingSide => {
        if (f.surface === 'plane' && f.normal && Math.abs(f.normal[0] * dirv[0] + f.normal[1] * dirv[1] + f.normal[2] * dirv[2]) > 0.999) return { kind: 'cap', which: Math.abs(along(f.center) - base) < 1e-6 ? 'start' : 'end' };
        // a side: the edge of the outline it came from is the nearest one, seen from the plane of the face
        const lift = along(f.center) - base;
        const flat: Vec3 = [f.center[0] - dirv[0] * lift, f.center[1] - dirv[1] * lift, f.center[2] - dirv[2] * lift];
        const vertex = arena.own(arena.own(new oc.BRepBuilderAPI_MakeVertex(this.pnt(arena, flat))).Vertex());
        let best = { index: -1, distance: Infinity };
        for (const c of candidates) {
          const d = this.apart(vertex, c.edge);
          if (d.IsDone() && d.NbSolution() > 0 && d.Value() < best.distance) best = { index: c.index, distance: d.Value() };
        }
        return { kind: 'side', edge: best.index, inner: best.distance > offset + width / 2 };
      });
      made.pop();
      return { shape: tool, sides, area };
    } finally {
      for (const id of made) this.release(id);
      faces.dispose();
      bodyEdges.dispose();
      arena.dispose();
    }
  }

  // ------------------------------------------------------------------ analysis (E3.2, Phase 6)

  /**
   * Draft analysis (E3.2): the angle of every face's surface to the direction a mold opens along. For each face the surface's own normal is worked out at the nodes of its
   * mesh (the surface evaluated at the node's (u, v): exact; the mesh's own normals, averaged from its triangles, are 0.1° out on a 5° cone, ADR 0074), turned outward, and
   * the angle is asin(normal · pull). A face is `positive` when every sample is at least `required` (radians), `negative` when every one is at most −required,
   * `straddle` when it has both, `required` when it is nearer to the direction than that (a wall that has to be given draft). The mesh is made on a copy of the shape, as
   * fine as `angular` says (a shape keeps the finest tolerance it has had, whatever the angle: ADR 0074), so the answer does not depend on how the shape is shown.
   */
  draftAnalysis(id: ShapeId, pull: Vec3, required: number, options: { angular?: number } = {}): DraftReport {
    const len = Math.hypot(pull[0], pull[1], pull[2]);
    if (!(len > 0) || !Number.isFinite(len)) throw new KernelError(t('kernel.badViewDirection'));
    if (!(required >= 0) || !Number.isFinite(required)) throw new KernelError(t('analysis.badAngle'));
    const dir: Vec3 = [pull[0] / len, pull[1] / len, pull[2] / len];
    const oc = this.oc;
    const topology = this.topology(id);
    const copy = this.clone(id);
    const arena = new Arena();
    try {
      this.mesh(copy, { relative: 2e-3, angular: options.angular ?? 0.1 });
      const faces = ShapeIndex.of(oc, this.get(copy), T.FACE, arena);
      try {
        if (faces.size !== topology.faces.length) throw new KernelError(t('regen.internal', { why: 'the copy of the shape has other faces than the shape' }));
        const report: DraftFace[] = faces.keys.map((f, i) => {
          const face = arena.own(oc.TopoDS.Face(f));
          const loc = arena.own(new oc.TopLoc_Location());
          const tri = oc.BRep_Tool.Triangulation(face, loc, 0);
          let min = Infinity;
          let max = -Infinity;
          let samples = 0;
          if (tri && tri.HasUVNodes()) {
            arena.own(tri);
            const trsf = arena.own(loc.Transformation());
            const surface = arena.own(new oc.BRepAdaptor_Surface(face, true));
            const reversed = face.Orientation() === oc.TopAbs_Orientation.TopAbs_REVERSED;
            for (let n = 1; n <= tri.NbNodes(); n++) {
              const uv = arena.own(tri.UVNode(n));
              const props = arena.own(new oc.BRepLProp_SLProps(surface, uv.X(), uv.Y(), 1, 1e-9));
              if (!props.IsNormalDefined()) continue; // the pole of a sphere, the apex of a cone
              const nd = arena.own(props.Normal());
              const v = arena.own(new oc.gp_Vec(nd.X(), nd.Y(), nd.Z()));
              v.Transform(trsf);
              const s = reversed ? -1 : 1;
              const a = Math.asin(Math.max(-1, Math.min(1, s * (v.X() * dir[0] + v.Y() * dir[1] + v.Z() * dir[2]))));
              min = Math.min(min, a);
              max = Math.max(max, a);
              samples++;
            }
          }
          const area = topology.faces[i]!.area;
          if (samples === 0) {
            // nothing to sample (a face too small to mesh, or all poles): a flat face has the one normal
            const n = topology.faces[i]!.normal;
            if (!n) return { face: i, kind: 'unknown', min: NaN, max: NaN, samples: 0, area };
            const a = Math.asin(Math.max(-1, Math.min(1, n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2])));
            return { face: i, kind: draftClass(a, a, required), min: a, max: a, samples: 0, area };
          }
          return { face: i, kind: draftClass(min, max, required), min, max, samples, area };
        });
        const totals = { positive: { faces: 0, area: 0 }, negative: { faces: 0, area: 0 }, required: { faces: 0, area: 0 }, straddle: { faces: 0, area: 0 }, unknown: { faces: 0, area: 0 } };
        for (const f of report) {
          totals[f.kind].faces++;
          totals[f.kind].area += f.area;
        }
        return { required, faces: report, totals };
      } finally {
        faces.dispose();
      }
    } finally {
      arena.dispose();
      this.release(copy);
    }
  }

  /**
   * Undercut analysis (E3.3): what of each face can be seen along the pull direction, from either end (a face that can be seen from neither cannot be formed by a mold that
   * just opens, and needs a slide). Every triangle of the mesh (made on a copy, as fine as `angular` and `tolerance` say) is a point: a ray starts a hair off its centre along
   * its outward normal and runs along `+pull` and `-pull` against all the other triangles (a bounding-volume tree: `anyHit`). The share of a face's area clear each way,
   * and clear neither way, makes its class. With more than `maxSamples` triangles every few are used, the same share of each face. A wall along the pull is clear
   * both ways (it is a draft problem, not an undercut).
   */
  undercutAnalysis(id: ShapeId, pull: Vec3, options: { angular?: number; tolerance?: number; maxSamples?: number; offset?: number } = {}): UndercutReport {
    const len = Math.hypot(pull[0], pull[1], pull[2]);
    if (!(len > 0) || !Number.isFinite(len)) throw new KernelError(t('kernel.badViewDirection'));
    const began = performance.now();
    const up: Vec3 = [pull[0] / len, pull[1] / len, pull[2] / len];
    const down: Vec3 = [-up[0], -up[1], -up[2]];
    const topology = this.topology(id);
    const copy = this.clone(id);
    try {
      // the mesh deviates from the surface by up to its tolerance, so a ray that starts a hair off a facet can meet the facets beside it where the surface curves along the
      // ray (the equator of a sphere seen from above): the rays start about the tolerance off the surface instead
      const size = this.bounds(id);
      const tolerance = options.tolerance ?? Math.min(1, Math.max(0.002, Math.hypot(size.max[0] - size.min[0], size.max[1] - size.min[1], size.max[2] - size.min[2]) * 2e-3));
      const mesh = this.mesh(copy, { tolerance, angular: options.angular ?? 0.2 });
      const bvh = buildBvh(mesh.positions, mesh.indices);
      const off = Math.max(1e-4, options.offset ?? 0.75 * tolerance);
      const faces = topology.faces.map(() => ({ up: 0, down: 0, blocked: 0, area: 0, samples: 0 }));
      const samples = forEachSample(mesh, { maxSamples: options.maxSamples ?? 60000 }, (face, triangle, point, nrm, w) => {
        const acc = faces[face];
        if (!acc) return;
        const o: Vec3 = [point[0] + nrm[0] * off, point[1] + nrm[1] * off, point[2] + nrm[2] * off];
        const clearUp = !anyHit(bvh, o, up, triangle);
        const clearDown = !anyHit(bvh, o, down, triangle);
        acc.area += w;
        acc.samples++;
        if (clearUp) acc.up += w;
        if (clearDown) acc.down += w;
        if (!clearUp && !clearDown) acc.blocked += w;
      });
      const report: UndercutFace[] = faces.map((f, i) => {
        const area = topology.faces[i]!.area;
        if (f.samples === 0 || !(f.area > 0)) return { face: i, kind: 'unknown', up: NaN, down: NaN, blocked: NaN, samples: 0, area };
        const [u, d, bl] = [f.up / f.area, f.down / f.area, f.blocked / f.area];
        return { face: i, kind: undercutClass(u, d, bl), up: u, down: d, blocked: bl, samples: f.samples, area };
      });
      const totals = {} as UndercutReport['totals'];
      for (const k of ['up', 'down', 'both', 'split', 'partial', 'undercut', 'unknown'] as const) totals[k] = { faces: 0, area: 0 };
      let undercutArea = 0;
      for (const f of report) {
        totals[f.kind].faces++;
        totals[f.kind].area += f.area;
        if (f.kind !== 'unknown') undercutArea += f.blocked * f.area;
      }
      return { faces: report, totals, undercutArea, triangles: Math.floor(mesh.indices.length / 3), samples, ms: performance.now() - began };
    } finally {
      this.release(copy);
    }
  }

  /**
   * Thickness analysis (E3.5): how thick the wall is at every point of the surface, as the distance along the inward normal to the next surface. Every triangle of the
   * mesh (made on a copy, as fine as `angular` and `tolerance` say) is a point: a ray starts at its centre, a hair into the material, and runs along minus its outward
   * normal to the nearest triangle of the mesh (a bounding-volume tree: `nearestHit`). Per face: the least, mean and greatest thickness and the shares thinner than `min`
   * and thicker than `max`; a face with no surface on the other side (a sheet) is `open`. ADR 0074: the edge face of an open shell is measured down the whole wall and so
   * comes out thick, which it is. With more than `maxSamples` triangles every few are used.
   */
  thicknessAnalysis(id: ShapeId, options: { min?: number; max?: number; angular?: number; tolerance?: number; maxSamples?: number } = {}): ThicknessReport {
    const { min, max } = options;
    if ((min !== undefined && !(min > 0)) || (max !== undefined && !(max > 0)) || (min !== undefined && max !== undefined && min > max)) throw new KernelError(t('analysis.badLimits'));
    const began = performance.now();
    const topology = this.topology(id);
    const copy = this.clone(id);
    try {
      const size = this.bounds(id);
      const tolerance = options.tolerance ?? Math.min(1, Math.max(0.002, Math.hypot(size.max[0] - size.min[0], size.max[1] - size.min[1], size.max[2] - size.min[2]) * 2e-3));
      const mesh = this.mesh(copy, { tolerance, angular: options.angular ?? 0.1 });
      const bvh = buildBvh(mesh.positions, mesh.indices);
      const into = 1e-4;
      const acc = topology.faces.map(() => ({ area: 0, thin: 0, thick: 0, open: 0, hit: 0, rows: [] as [number, number][], samples: 0 }));
      let thinnest: ThicknessSpot | null = null;
      let thickest: ThicknessSpot | null = null;
      const samples = forEachSample(mesh, { maxSamples: options.maxSamples ?? 60000 }, (face, triangle, point, nrm, w) => {
        const f = acc[face];
        if (!f) return;
        // the mesh's winding is outward: the ray goes the other way, into the material
        const dir: Vec3 = [-nrm[0], -nrm[1], -nrm[2]];
        const o: Vec3 = [point[0] + dir[0] * into, point[1] + dir[1] * into, point[2] + dir[2] * into];
        const found = nearestHitAt(bvh, o, dir, triangle);
        f.area += w;
        f.samples++;
        // the surface on the other side is one that faces this one (within 60 degrees of straight on); a ray that leaves through the face next to this one, near an edge, has
        // measured nothing of the wall
        let opposite = false;
        if (Number.isFinite(found.distance)) {
          const h = triangleNormal(bvh, found.triangle);
          opposite = h[0] * dir[0] + h[1] * dir[1] + h[2] * dir[2] > 0.5;
        }
        if (!opposite) {
          f.open += w;
          return;
        }
        const thickness = found.distance + into;
        f.hit += w;
        f.rows.push([thickness, w]);
        if (min !== undefined && thickness < min) f.thin += w;
        if (max !== undefined && thickness > max) f.thick += w;
        if (!thinnest || thickness < thinnest.thickness) thinnest = { thickness, point, face };
        if (!thickest || thickness > thickest.thickness) thickest = { thickness, point, face };
      });
      const faces: ThicknessFace[] = acc.map((f, i) => {
        const area = topology.faces[i]!.area;
        if (f.samples === 0 || !(f.area > 0)) return { face: i, kind: 'unknown', min: NaN, median: NaN, max: NaN, thinShare: NaN, thickShare: NaN, openShare: NaN, samples: 0, area };
        const [thin, thick, open] = [f.thin / f.area, f.thick / f.area, f.open / f.area];
        const kind: ThicknessClass = open >= 0.95 ? 'open' : thin > 0.05 ? 'thin' : thick > 0.5 ? 'thick' : 'ok';
        let least = NaN;
        let greatest = NaN;
        let median = NaN;
        if (f.rows.length > 0) {
          f.rows.sort((x, y) => x[0] - y[0]);
          least = f.rows[0]![0];
          greatest = f.rows[f.rows.length - 1]![0];
          let run = 0;
          for (const [value, w] of f.rows) {
            run += w;
            if (run >= f.hit / 2) {
              median = value;
              break;
            }
          }
        }
        return { face: i, kind, min: least, median, max: greatest, thinShare: thin, thickShare: thick, openShare: open, samples: f.samples, area };
      });
      const totals = {} as ThicknessReport['totals'];
      for (const k of ['thin', 'ok', 'thick', 'open', 'unknown'] as const) totals[k] = { faces: 0, area: 0 };
      for (const f of faces) {
        totals[f.kind].faces++;
        totals[f.kind].area += f.area;
      }
      return { least: min ?? null, greatest: max ?? null, faces, totals, thinnest, thickest, triangles: Math.floor(mesh.indices.length / 3), samples, ms: performance.now() - began };
    } finally {
      this.release(copy);
    }
  }

  // ------------------------------------------------------------------ exchange (F1, F2)

  /**
   * STEP AP214 through XCAF so the product carries the part name (F1.1). `Perform` is used instead of
   * `Transfer` + `Write`: the binding cannot pass a null "multi-file" prefix, and an empty string would
   * split geometry into external files.
   */
  exportStep(id: ShapeId, productName = 'Part', unit: 'MM' | 'INCH' = 'MM', options: StepExportOptions = {}): string {
    const oc = this.oc;
    const arena = new Arena();
    const path = `/export-${++this.fileSeq}.step`;
    const doc = new oc.TDocStd_Document(arena.own(new oc.TCollection_ExtendedString('XmlXCAF', false)));
    try {
      // The writer makes the library's STEP settings exist (before the first one is made, setting them does nothing), so it comes first.
      const w = arena.own(new oc.STEPCAFControl_Writer());
      oc.Interface_Static.SetCVal('write.step.unit', unit);
      // the schema is a setting of the library as a whole: it is put back below, so that the next export is not AP242 by accident
      oc.Interface_Static.SetCVal('write.step.schema', options.schema === 'AP242' ? 'AP242DIS' : 'AP214IS');
      // Attribute and tool wrappers are owned by the document; only the document itself is deleted.
      const shapeTool = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
      const written = this.seamless(id, arena, options.warnings);
      const label = shapeTool.AddShape(written.shape, false, true);
      oc.TDataStd_Name.Set(label, arena.own(new oc.TCollection_ExtendedString(productName, true)));
      this.colorFaces(doc, label, id, options.faceColors ?? [], arena, written.piecesOf);
      if (options.seamColors) {
        const { given, written: out } = options.seamColors;
        const before = ShapeIndex.of(oc, this.get(id), T.FACE, arena);
        const after = ShapeIndex.of(oc, written.shape, T.FACE, arena);
        out.length = 0;
        out.push(...after.keys.map(() => null));
        before.keys.forEach((face, i) => {
          const color = given[i];
          if (!color) return;
          for (const piece of written.piecesOf(face)) {
            const at = after.indexOf(piece);
            if (at >= 0) out[at] = color;
          }
        });
      }
      w.SetNameMode(true);
      w.SetColorMode(true);
      let ok: boolean;
      try {
        ok = w.Perform(doc, path, arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('kernel.stepFailedWhy', { why: this.errorText(e) }));
      }
      if (!ok) throw new KernelError(t('kernel.stepFailed'));
      return escapeStepText(oc.FS.readFile(path, { encoding: 'utf8' }) as string);
    } finally {
      oc.Interface_Static.SetCVal('write.step.schema', 'AP214IS');
      doc.delete();
      try {
        oc.FS.unlink(path);
      } catch (e) {
        rethrowTrap(e);
        // not written
      }
      arena.dispose();
    }
  }

  /**
   * A shape as bytes (OCCT's binary B-rep, `BinTools`), to hand to another worker: unlike `exportBrep` it is the shape as it is (no seams cut), so
   * `shapeFromBytes` gives back the same faces and edges (ADR 0301 S3: a motion study's job worker gets the parts this way).
   */
  shapeBytes(id: ShapeId): Uint8Array {
    const oc = this.oc;
    const arena = new Arena();
    const path = `/shape-${++this.fileSeq}.bin`;
    try {
      const ok = oc.BinTools.Write(this.get(id), path, arena.own(new oc.Message_ProgressRange()));
      if (!ok) throw new KernelError('BinTools.Write failed');
      return new Uint8Array(oc.FS.readFile(path) as Uint8Array);
    } finally {
      try {
        oc.FS.unlink(path);
      } catch (e) {
        rethrowTrap(e);
        // not written
      }
      arena.dispose();
    }
  }

  /** A shape from `shapeBytes`; the caller releases it. */
  shapeFromBytes(bytes: Uint8Array): ShapeId {
    const oc = this.oc;
    const arena = new Arena();
    const path = `/shape-${++this.fileSeq}.bin`;
    try {
      oc.FS.writeFile(path, bytes);
      const shape = new oc.TopoDS_Shape();
      let read = false;
      try {
        read = oc.BinTools.Read(shape, path, arena.own(new oc.Message_ProgressRange())) && !shape.IsNull();
      } finally {
        if (!read) shape.delete();
      }
      if (!read) throw new KernelError('BinTools.Read failed');
      return this.put(shape);
    } finally {
      try {
        oc.FS.unlink(path);
      } catch (e) {
        rethrowTrap(e);
        // not written
      }
      arena.dispose();
    }
  }

  /**
   * Native OCCT ASCII `.brep` serialization of a shape, used by the independent-kernel (`usd-brep` / SMLib)
   * verification probe so the exact B-Rep sent to `exportStep` can be inspected outside OCCT.
   */
  exportBrep(id: ShapeId): Uint8Array {
    const oc = this.oc;
    const arena = new Arena();
    const path = `/export-${++this.fileSeq}.brep`;
    try {
      const written = this.seamless(id, arena);
      const ok = oc.BRepTools.Write(written.shape, path, arena.own(new oc.Message_ProgressRange()));
      if (!ok) throw new KernelError('BRepTools.Write failed');
      return new Uint8Array(oc.FS.readFile(path) as Uint8Array);
    } finally {
      try {
        oc.FS.unlink(path);
      } catch (e) {
        rethrowTrap(e);
        // not written
      }
      arena.dispose();
    }
  }

  /**
   * IGES 5.3 of a part (F1.4) through XCAF, so that the file carries the part name and the colors of faces, written as trimmed surfaces or as a
   * B-rep solid (`IgesExportOptions.mode`). The shape is cut as for STEP (`seamless`). The unit and the mode are settings of the library as a whole
   * that a writer takes when it is made (set after, they go to the next file), so they are set first and put back after. IGES text is ASCII: a name
   * with other characters is written with `_` for each of them, and `warnings` says so.
   */
  exportIges(id: ShapeId, productName = 'Part', unit: 'MM' | 'INCH' = 'MM', options: IgesExportOptions = {}): string {
    const oc = this.oc;
    const mode = options.mode ?? 'faces';
    if (unit !== 'MM' && unit !== 'INCH') throw new KernelError(t('kernel.igesBadUnit', { unit: String(unit) }));
    if (mode !== 'faces' && mode !== 'brep') throw new KernelError(t('kernel.igesBadMode', { mode: String(mode) }));
    const arena = new Arena();
    const path = `/export-${++this.fileSeq}.igs`;
    const doc = new oc.TDocStd_Document(arena.own(new oc.TCollection_ExtendedString('XmlXCAF', false)));
    try {
      oc.IGESControl_Controller.Init(); // makes the settings exist
      oc.Interface_Static.SetCVal('write.iges.unit', unit);
      oc.Interface_Static.SetCVal('write.iges.brep.mode', mode === 'brep' ? 'BRep' : 'Faces');
      const w = arena.own(new oc.IGESCAFControl_Writer());
      const shapeTool = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
      const written = this.seamless(id, arena, options.warnings);
      const label = shapeTool.AddShape(written.shape, false, true);
      const name = productName.replace(/[^\x20-\x7e]/g, '_');
      if (name !== productName) options.warnings?.push(t('kernel.igesNameAscii', { name: productName, written: name }));
      oc.TDataStd_Name.Set(label, arena.own(new oc.TCollection_ExtendedString(name, false)));
      this.colorFaces(doc, label, id, options.faceColors ?? [], arena, written.piecesOf);
      w.SetNameMode(true);
      w.SetColorMode(true);
      let ok: boolean;
      try {
        ok = w.Perform(doc, path, arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('kernel.igesFailedWhy', { why: this.errorText(e) }));
      }
      if (!ok) throw new KernelError(t('kernel.igesFailed'));
      return oc.FS.readFile(path, { encoding: 'utf8' }) as string;
    } finally {
      oc.Interface_Static.SetCVal('write.iges.unit', 'MM');
      oc.Interface_Static.SetCVal('write.iges.brep.mode', 'Faces');
      doc.delete();
      try {
        oc.FS.unlink(path);
      } catch (e) {
        rethrowTrap(e);
        // not written
      }
      arena.dispose();
    }
  }

  /**
   * The shape as it is written to STEP: every closed torus or sphere face cut in two, as SolidWorks writes them. eDrawings 2026 draws a whole
   * torus closed by a seam edge (what OCCT makes of a fillet of a round edge) as the wrong part of the tube: a concave fillet comes out as three
   * quarters of a ring, a convex one flares outwards (checked by the user in eDrawings, 2026-10-27: the same file with its closed faces cut in two is
   * drawn right). A torus or a sphere is closed both ways, so two circles bound two pieces of it and the reader has to pick one; a cylinder or a cone
   * between two circles is one piece only, and is left whole, so that a file read back has the faces it had. The geometry is the same; only faces are
   * cut. `piecesOf` gives the written faces a face of the given shape became. If the cut fails or makes an invalid shape, the shape is written as it
   * is and `warnings` says so.
   */
  private seamless(id: ShapeId, arena: Arena, warnings?: string[]): { shape: TopoDS_Shape; piecesOf: (face: TopoDS_Shape) => TopoDS_Shape[] } {
    const oc = this.oc;
    const shape = this.get(id);
    const keep = { shape, piecesOf: (face: TopoDS_Shape) => [face] };
    const closedBothWays = new Set(['GeomAbs_Torus', 'GeomAbs_Sphere']);
    let cut: TopoDS_Shape;
    const context = arena.own(new oc.ShapeBuild_ReShape());
    try {
      // what ShapeUpgrade_ShapeDivideClosed does, for these faces only: each face cut in one context, which also cuts the edges the neighbours share
      let any = false;
      for (const ex = arena.own(new oc.TopExp_Explorer(shape, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) {
        const face = arena.own(oc.TopoDS.Face(arena.own(ex.Current())));
        if (!closedBothWays.has(String(arena.own(new oc.BRepAdaptor_Surface(face, true)).GetType()))) continue;
        const divide = arena.own(new oc.ShapeUpgrade_ClosedFaceDivide(face));
        divide.SetNbSplitPoints(1);
        divide.SetContext(context);
        if (!divide.Perform()) continue; // not closed: a fillet that is not a whole turn
        context.Replace(face, arena.own(divide.Result()));
        any = true;
      }
      if (!any) return keep;
      cut = arena.own(context.Apply(shape, oc.TopAbs_ShapeEnum.TopAbs_SHAPE));
    } catch (e) {
      warnings?.push(t('kernel.stepSeamKept', { why: this.errorText(e) }));
      return keep;
    }
    if (!this.valid(cut)) {
      warnings?.push(t('kernel.stepSeamKept', { why: t('surface.invalid') }));
      return keep;
    }
    return {
      shape: cut,
      piecesOf: (face) => {
        const pieces: TopoDS_Shape[] = [];
        const value = arena.own(context.Value(face));
        for (const ex = arena.own(new oc.TopExp_Explorer(value, oc.TopAbs_ShapeEnum.TopAbs_FACE, oc.TopAbs_ShapeEnum.TopAbs_SHAPE)); ex.More(); ex.Next()) pieces.push(arena.own(ex.Current()));
        return pieces;
      },
    };
  }

  /**
   * Gives faces their colors in a document about to be written (F1.3): `colors[i]` is "#rrggbb" for face i of the shape in the order of `topology`, or null.
   * `piecesOf` gives the faces face i is written as (`seamless`: a closed face is written in two).
   */
  private colorFaces(doc: InstanceType<OC['TDocStd_Document']>, root: Parameters<OC['TDataStd_Name']['Set']>[0], id: ShapeId, colors: readonly (string | null)[], arena: Arena, piecesOf: (face: TopoDS_Shape) => TopoDS_Shape[]): void {
    if (!colors.some(Boolean)) return;
    const oc = this.oc;
    const shapeTool = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
    const colorTool = oc.XCAFDoc_DocumentTool.ColorTool(doc.Main());
    const faces = ShapeIndex.of(oc, this.get(id), T.FACE, arena);
    colors.forEach((hex, i) => {
      const face = faces.keys[i];
      if (!hex || !face) return;
      const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
      if (!m) throw new KernelError(t('kernel.badColor', { color: hex }));
      // the numbers of a hex colour are sRGB, as STEP files write them (the other type would take them for linear light and brighten them)
      const rgb = m.slice(1).map((h) => parseInt(h, 16) / 255) as [number, number, number];
      const color = arena.own(new oc.Quantity_Color(rgb[0], rgb[1], rgb[2], oc.Quantity_TypeOfColor.Quantity_TOC_sRGB));
      for (const piece of piecesOf(face)) colorTool.SetColor(shapeTool.AddSubShape(root, piece), color, oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf);
    });
  }

  /**
   * STEP AP214 of an assembly (F1.2): one product per part (`parts`, the shape and its name), one
   * component per instance placing a part by its pose (`instances`: an index of `parts`, the
   * instance's name, position and unit quaternion x y z w); millimetres unless `unit` says.
   * A pose maps part coordinates to assembly coordinates, the same way `Component.placement` does.
   *
   * Sub-assemblies (C15.4): `subs` are assemblies of their own, each written once as a product and used by as many
   * components as refer to it (an instance with `sub` instead of `part`). A sub-assembly may use the ones before it in the list.
   */
  exportAssemblyStep(
    name: string,
    parts: readonly { shape: ShapeId; name: string; faceColors?: readonly (string | null)[] }[],
    instances: readonly StepComponent[],
    unit: 'MM' | 'INCH' = 'MM',
    subs: readonly { name: string; instances: readonly StepComponent[] }[] = [],
    /** What the writer could not do as it should and wrote anyway (StepExportOptions.warnings). */
    warnings?: string[],
  ): string {
    if (instances.length === 0) throw new KernelError(t('kernel.noComponents'));
    const oc = this.oc;
    const arena = new Arena();
    const path = `/export-${++this.fileSeq}.step`;
    const doc = new oc.TDocStd_Document(arena.own(new oc.TCollection_ExtendedString('XmlXCAF', false)));
    const label = (l: { delete(): void }, text: string) => oc.TDataStd_Name.Set(l as never, arena.own(new oc.TCollection_ExtendedString(text, true)));
    try {
      oc.Interface_Static.SetCVal('write.step.unit', unit);
      const tool = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
      const root = tool.NewShape();
      label(root, name);
      const prototypes = parts.map((p) => {
        const written = this.seamless(p.shape, arena, warnings);
        const l = tool.AddShape(written.shape, false, true);
        label(l, p.name);
        this.colorFaces(doc, l, p.shape, p.faceColors ?? [], arena, written.piecesOf); // the colors of the part's faces (F1.3), the same in every use of the product
        return l;
      });
      // `parent`: the label the component goes into; `before`: how many sub-assemblies it may use (all of them for the top level)
      const place = (parent: typeof root, inst: StepComponent, subLabels: (typeof root)[], before: number) => {
        const proto = inst.sub !== undefined ? (inst.sub >= 0 && inst.sub < before ? subLabels[inst.sub] : undefined) : prototypes[inst.part ?? -1];
        if (!proto) throw new KernelError(t('kernel.noPartForComponent', { name: inst.name }));
        // OCCT turns a quaternion that is not a unit one into a skewed matrix without a word.
        if (![...inst.position, ...inst.rotation].every(Number.isFinite) || Math.abs(Math.hypot(...inst.rotation) - 1) > 1e-9) {
          throw new KernelError(t('kernel.badPose', { name: inst.name }));
        }
        // SetRotation and SetTranslationPart each have one gp_Trsf overload; SetTransformation(q, v) shares its arity with another.
        const trsf = arena.own(new oc.gp_Trsf());
        const [qx, qy, qz, qw] = inst.rotation;
        trsf.SetRotation(arena.own(new oc.gp_Quaternion(qx, qy, qz, qw)));
        trsf.SetTranslationPart(arena.own(new oc.gp_Vec(inst.position[0], inst.position[1], inst.position[2])));
        const component = tool.AddComponent(parent, proto, arena.own(new oc.TopLoc_Location(trsf)));
        label(component, inst.name);
      };
      const subLabels: (typeof root)[] = [];
      subs.forEach((sub, i) => {
        const l = tool.NewShape();
        label(l, sub.name);
        subLabels.push(l);
        for (const inst of sub.instances) place(l, inst, subLabels, i);
      });
      for (const inst of instances) place(root, inst, subLabels, subLabels.length);
      tool.UpdateAssemblies();
      const w = arena.own(new oc.STEPCAFControl_Writer());
      w.SetNameMode(true);
      w.SetColorMode(true);
      let ok: boolean;
      try {
        ok = w.Perform(doc, path, arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('kernel.stepFailedWhy', { why: this.errorText(e) }));
      }
      if (!ok) throw new KernelError(t('kernel.stepFailed'));
      return escapeStepText(oc.FS.readFile(path, { encoding: 'utf8' }) as string);
    } finally {
      doc.delete();
      try {
        oc.FS.unlink(path);
      } catch (e) {
        rethrowTrap(e);
        // not written
      }
      arena.dispose();
    }
  }

  /**
   * The structure of an assembly STEP (F2.8) through XCAF: every product once (a part with its shape and the colors of its faces, an
   * assembly with its components), each component with its name and its rigid motion in the assembly it is in. A file whose top is a
   * part has one product. A motion that is not rigid (a mirror, a scale) is refused: it cannot be a component's pose.
   * The shapes of the parts are the caller's to release.
   */
  readAssemblyStep(data: Uint8Array | string): StepAssemblyContents {
    const oc = this.oc;
    const arena = new Arena();
    const path = `/read-assembly-${++this.fileSeq}.step`;
    const doc = new oc.TDocStd_Document(arena.own(new oc.TCollection_ExtendedString('MDTV-XCAF', false)));
    const made: ShapeId[] = [];
    let nameEncoding: string | null = null;
    try {
      // names written as raw bytes of a code page are made escapes first (else 夾具A and 夾具B both come back as the same three wrong characters)
      const ascii = stepBytesAsAscii(typeof data === 'string' ? new TextEncoder().encode(data) : data, LEGACY_ENCODING[getLocale()]);
      nameEncoding = ascii.encoding && ascii.encoding !== 'utf-8' ? ascii.encoding : null;
      oc.FS.writeFile(path, ascii.bytes);
      const reader = arena.own(new oc.STEPCAFControl_Reader());
      reader.SetNameMode(true);
      reader.SetColorMode(true);
      let status: string;
      try {
        status = String(reader.ReadFile(path));
        if (status !== 'IFSelect_RetDone') throw new KernelError(t('stepasm.unreadable'));
        if (!reader.Transfer(doc, arena.own(new oc.Message_ProgressRange()))) throw new KernelError(t('stepasm.unreadable'));
      } catch (e) {
        if (e instanceof KernelError) throw e;
        throw new KernelError(t('kernel.stepFailedWhy', { why: this.errorText(e) }));
      }
      const tool = oc.XCAFDoc_DocumentTool.ShapeTool(doc.Main());
      const colorTool = oc.XCAFDoc_DocumentTool.ColorTool(doc.Main());
      const nameOf = (label: InstanceType<typeof oc.TDF_Label>): string | null => {
        const found = label.FindAttribute(oc.TDataStd_Name.GetID());
        if (!found.returnValue) return null;
        const attribute = found.anAttribute as unknown as { Get(): never };
        return new oc.TCollection_AsciiString(attribute.Get(), '\0').ToCString() || null;
      };
      /** "#rrggbb" of a color XCAF gives in linear light: the file's numbers are sRGB. */
      const hexOf = (c: InstanceType<typeof oc.Quantity_Color>): string => {
        const srgb = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055);
        return '#' + [c.Red(), c.Green(), c.Blue()].map((v) => Math.round(Math.min(1, Math.max(0, srgb(v))) * 255).toString(16).padStart(2, '0')).join('');
      };
      const colorOf = (shape: TopoDS_Shape): string | null => {
        for (const type of [oc.XCAFDoc_ColorType.XCAFDoc_ColorSurf, oc.XCAFDoc_ColorType.XCAFDoc_ColorGen]) {
          const c = arena.own(new oc.Quantity_Color());
          if (colorTool.GetColor(shape, type, c)) return hexOf(c);
        }
        return null;
      };

      const labels: InstanceType<typeof oc.TDF_Label>[] = [];
      const prototypes: StepAssemblyPrototype[] = [];
      const protoOf = (label: InstanceType<typeof oc.TDF_Label>): number => {
        const known = labels.findIndex((l) => l.IsEqual(label));
        if (known >= 0) return known;
        const index = labels.length;
        labels.push(label);
        const proto: StepAssemblyPrototype = { name: nameOf(label) };
        prototypes.push(proto); // before its components: a loop in a broken file ends at a product already known
        if (oc.XCAFDoc_ShapeTool.IsAssembly(label)) {
          const components = new oc.NCollection_Sequence_TDF_Label();
          oc.XCAFDoc_ShapeTool.GetComponents(label, components, false);
          proto.children = [];
          for (let i = 1; i <= components.Length(); i++) {
            const component = components.Value(i);
            const referred = new oc.TDF_Label();
            oc.XCAFDoc_ShapeTool.GetReferredShape(component, referred);
            const trsf = oc.XCAFDoc_ShapeTool.GetLocation(component).Transformation();
            const nodeName = nameOf(component) ?? nameOf(referred) ?? '';
            if (trsf.IsNegative() || Math.abs(trsf.ScaleFactor() - 1) > 1e-9) throw new KernelError(t('stepasm.notRigid', { name: nodeName }));
            const rotation: number[] = [];
            for (let r = 1; r <= 3; r++) for (let c = 1; c <= 3; c++) rotation.push(trsf.Value(r, c));
            const tr = trsf.TranslationPart();
            proto.children.push({ name: nameOf(component), prototype: protoOf(referred), rotation, translation: [tr.X(), tr.Y(), tr.Z()] });
          }
        } else {
          const shape = oc.XCAFDoc_ShapeTool.GetShape(label);
          const id = this.put(shape);
          made.push(id);
          proto.shape = id;
          const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
          const colors: (string | null)[] = faces.keys.map(() => null);
          const subs = arena.own(new oc.NCollection_Sequence_TDF_Label());
          oc.XCAFDoc_ShapeTool.GetSubShapes(label, subs);
          for (let i = 1; i <= subs.Length(); i++) {
            const sub = arena.own(oc.XCAFDoc_ShapeTool.GetShape(arena.own(subs.Value(i))));
            const hex = colorOf(sub);
            if (!hex) continue;
            // a colored face, or a shell or solid whose faces all take the color
            const inside = ShapeIndex.of(oc, sub, T.FACE, arena);
            for (const f of inside.keys) {
              const at = faces.indexOf(f);
              if (at >= 0) colors[at] = hex;
            }
            inside.dispose();
          }
          faces.dispose();
          if (colors.some(Boolean)) proto.faceColors = colors;
          const whole = colorOf(shape);
          if (whole) proto.color = whole;
        }
        return index;
      };

      const roots = new oc.NCollection_Sequence_TDF_Label();
      tool.GetFreeShapes(roots);
      if (roots.Length() === 0) throw new KernelError(t('stepasm.noShapes'));
      let root: number;
      if (roots.Length() === 1) root = protoOf(roots.Value(1));
      else {
        // several free shapes: they are the components of an assembly the file does not name
        const children = Array.from({ length: roots.Length() }, (_, i) => ({ name: nameOf(roots.Value(i + 1)), prototype: protoOf(roots.Value(i + 1)), rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] as Vec3 }));
        prototypes.push({ name: null, children });
        root = prototypes.length - 1;
      }
      made.length = 0; // handed over
      return { prototypes, root, ...(nameEncoding ? { nameEncoding } : {}) };
    } catch (e) {
      for (const id of made) this.release(id);
      throw e;
    } finally {
      doc.delete();
      try {
        oc.FS.unlink(path);
      } catch (e) {
        rethrowTrap(e);
        // not written
      }
      arena.dispose();
    }
  }

  /**
   * STEP import (F2.1, F2.2): the file's solids, in millimetres whatever unit the file uses. A shape that
   * fails the validity check is healed by ShapeFix; a valid one is left exactly as read, since ShapeFix
   * always touches something. A file with surfaces and no solid has them sewn together (within
   * `options.sewTolerance`) and closed into solids, or is refused with how many edges stayed open.
   * Faces keep their order in the shape, which is what imported faces are named by; faces that belong to
   * no solid, next to solids, are left out. `diagnostics` says what was found and done, in numbers.
   */
  importStep(data: Uint8Array | string, options: ImportOptions = {}): ImportResult {
    const oc = this.oc;
    const arena = new Arena();
    const path = `/import-${++this.fileSeq}.step`;
    try {
      oc.FS.writeFile(path, data);
      const r = arena.own(new oc.STEPControl_Reader());
      let status;
      try {
        status = r.ReadFile(path);
      } catch (e) {
        throw new KernelError(t('import.cannotRead', { reason: this.errorText(e) }));
      }
      if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) throw new KernelError(t('import.notStep'));
      r.TransferRoots(arena.own(new oc.Message_ProgressRange()));
      if (r.NbShapes() === 0) throw new KernelError(t('import.noShapes'));
      return this.repairImport(arena.own(r.OneShape()), options);
    } finally {
      try {
        oc.FS.unlink(path);
      } catch (e) {
        rethrowTrap(e);
        // not written
      }
      arena.dispose();
    }
  }

  /**
   * IGES import (F2.2): as `importStep`, in millimetres whatever unit the file uses. A file of trimmed surfaces (what most programs write) has no
   * solid, so its faces are sewn into one by `repairImport`; a file written as a B-rep solid reads as that solid.
   */
  importIges(data: Uint8Array | string, options: ImportOptions = {}): ImportResult {
    const oc = this.oc;
    const arena = new Arena();
    const path = `/import-${++this.fileSeq}.igs`;
    try {
      oc.FS.writeFile(path, data);
      const r = arena.own(new oc.IGESControl_Reader());
      let status;
      try {
        status = r.ReadFile(path);
      } catch (e) {
        throw new KernelError(t('import.igesCannotRead', { reason: this.refusalWords(e) }));
      }
      if (status !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) throw new KernelError(t('import.notIges'));
      try {
        r.TransferRoots(arena.own(new oc.Message_ProgressRange()));
      } catch (e) {
        throw new KernelError(t('import.igesCannotRead', { reason: this.refusalWords(e) }));
      }
      if (r.NbShapes() === 0) throw new KernelError(t('import.igesNoShapes'));
      return this.repairImport(arena.own(r.OneShape()), options);
    } finally {
      try {
        oc.FS.unlink(path);
      } catch (e) {
        rethrowTrap(e);
        // not written
      }
      arena.dispose();
    }
  }

  /**
   * What `importStep` does with a shape once it is read: check it, heal it if it fails, sew surfaces into solids if
   * it has none, count what it found (F2.2). Public so that defects a STEP reader would already have mended can be
   * made in memory and tested; the shape passed in stays the caller's.
   */
  repairImport(read: TopoDS_Shape, options: ImportOptions = {}): ImportResult {
    const oc = this.oc;
    const arena = new Arena();
    const warnings: string[] = [];
    try {
      const count = (s: TopoDS_Shape, type: string) => {
        const index = ShapeIndex.of(oc, s, type, arena);
        const n = index.size;
        index.dispose();
        return n;
      };
      const diagnostics: ImportDiagnostics = {
        solids: count(read, 'TopAbs_SOLID'),
        faces: count(read, T.FACE),
        looseFaces: 0,
        validBefore: this.valid(read),
        healed: false,
        sewn: false,
        sewTolerance: null,
        freeEdges: null,
        validAfter: true,
      };
      let current = read;
      if (!diagnostics.validBefore) {
        const fix = arena.own(new oc.ShapeFix_Shape(read));
        fix.Perform(arena.own(new oc.Message_ProgressRange()));
        current = arena.own(fix.Shape());
        diagnostics.healed = true;
        warnings.push(t('import.healed'));
      }

      let result: TopoDS_Shape;
      if (count(current, 'TopAbs_SOLID') === 0) {
        result = this.sewIntoSolids(current, options.sewTolerance ?? DEFAULT_SEW_TOLERANCE, diagnostics, warnings, arena);
      } else {
        const solids = ShapeIndex.of(oc, current, 'TopAbs_SOLID', arena);
        try {
          if (solids.size === 1) result = solids.keys[0]!.Oriented(solids.keys[0]!.Orientation());
          else result = this.compound(solids.keys, arena);
        } finally {
          solids.dispose();
        }
        diagnostics.looseFaces = count(current, T.FACE) - count(result, T.FACE);
        if (diagnostics.looseFaces > 0) warnings.push(t('import.looseFaces', { n: diagnostics.looseFaces }));
      }
      const id = this.put(result);
      diagnostics.validAfter = this.isValid(id);
      if (!diagnostics.validAfter) warnings.push(t('import.stillInvalid'));
      const faces = count(result, T.FACE);
      return { shape: id, faceOrigins: Array.from({ length: faces }, (_, index) => [{ rel: 'imported', index }]), warnings, diagnostics };
    } finally {
      arena.dispose();
    }
  }

  /** One shape holding all of `shapes` (a compound is only made when there are several). */
  private compound(shapes: TopoDS_Shape[], arena: Arena): TopoDS_Shape {
    const compound = arena.own(new this.oc.TopoDS_Compound());
    const builder = arena.own(new this.oc.BRep_Builder());
    builder.MakeCompound(compound);
    for (const s of shapes) builder.Add(compound, s);
    return compound.Oriented(compound.Orientation());
  }

  /**
   * Sews every face of a shape that has no solid into shells and closes each into a solid (F2.2). If
   * some edge stays with one face the surfaces do not enclose anything: that is reported, with the
   * count, instead of guessing a solid out of an open shell.
   */
  private sewIntoSolids(shape: TopoDS_Shape, tolerance: number, diagnostics: ImportDiagnostics, warnings: string[], arena: Arena): TopoDS_Shape {
    const oc = this.oc;
    const faces = ShapeIndex.of(oc, shape, T.FACE, arena);
    try {
      if (faces.size === 0) throw new KernelError(t('import.noSolid'));
      const sewing = arena.own(new oc.BRepBuilderAPI_Sewing(tolerance, true, true, true, false));
      for (const f of faces.keys) sewing.Add(f);
      sewing.Perform(arena.own(new oc.Message_ProgressRange()));
      diagnostics.sewn = true;
      diagnostics.sewTolerance = tolerance;
      diagnostics.freeEdges = sewing.NbFreeEdges();
      if (diagnostics.freeEdges > 0) throw new KernelError(t('import.openSurfaces', { n: diagnostics.freeEdges, tolerance }));
      const sewn = arena.own(sewing.SewedShape());
      const shells = ShapeIndex.of(oc, sewn, 'TopAbs_SHELL', arena);
      try {
        const fix = arena.own(new oc.ShapeFix_Solid());
        const solids = shells.keys.map((s) => arena.own(fix.SolidFromShell(arena.own(oc.TopoDS.Shell(s)))));
        if (solids.length === 0) throw new KernelError(t('import.noSolid'));
        warnings.push(t('import.sewn', { faces: faces.size, solids: solids.length, tolerance }));
        return solids.length === 1 ? solids[0]!.Oriented(solids[0]!.Orientation()) : this.compound(solids, arena);
      } finally {
        shells.dispose();
      }
    } finally {
      faces.dispose();
    }
  }
}
/** Sewing tolerance when a file has surfaces and no solid, in mm: more than the gaps files leave between faces, less than any feature. */
const DEFAULT_SEW_TOLERANCE = 0.01;

type SectionSegment = Extract<Segment, { kind: 'line' | 'arc' | 'circle' }>;

function clearanceSegments(loop: Seg[], index: number, hole = false): SectionSegment[] {
  // the loops here come from `sectionEdges`, which has no exact B-spline pieces (only `sectionCurves` does)
  if (loop.some((s) => s.kind === 'nurbs')) throw new Error('a section clearance loop cannot hold an exact B-spline piece');
  const segs = (signedLoopArea(loop) >= 0) !== hole ? loop : [...loop].reverse().map((s) => {
    if (s.kind === 'circle' || s.kind === 'nurbs') return s;
    return s.kind === 'line' ? { ...s, a: s.b, b: s.a } : { ...s, a: s.b, b: s.a, ccw: !s.ccw };
  });
  return (segs as Exclude<Seg, { kind: 'nurbs' }>[]).map((s, i) => {
    const source = `section:${index}:${i}`;
    return s.kind === 'arc' ? { kind: 'arc', c: s.c, r: s.r, from: s.a, to: s.b, ccw: s.ccw, source } : { ...s, source };
  });
}

function clearanceEdges(edges: SectionEdge[]): Seg2[] {
  return edges.map((e) => {
    if (e.kind === 'line') return e;
    if (e.kind === 'arc') return { kind: 'arc', c: e.c, r: e.r, a: e.a, m: e.mid, b: e.b };
    if (e.kind === 'circle') {
      const start: P2 = [e.c[0] + e.r, e.c[1]];
      return { kind: 'arc', c: e.c, r: e.r, a: start, m: [e.c[0] - e.r, e.c[1]], b: start };
    }
    throw new KernelError(t('sectionClearance.curve', { curve: e.curve }));
  });
}

const dot3 = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub3 = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const scale3 = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];
const cross3 = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

/**
 * The plane nearest the points in least squares (ADR 0259): through their mean, square to the direction they spread least along (the covariance's
 * smallest eigenvector, by Jacobi rotations), with the largest distance of a point from it. Null when they lie along a line or at a point.
 */
function fitPlane(pts: Vec3[]): { point: Vec3; normal: Vec3; worst: number } | null {
  if (pts.length < 3) return null;
  const sum = pts.reduce<Vec3>((a, p) => [a[0] + p[0], a[1] + p[1], a[2] + p[2]], [0, 0, 0]);
  const c = scale3(sum, 1 / pts.length);
  const m = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (const p of pts) {
    const d = sub3(p, c);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) m[i]![j] = m[i]![j]! + d[i]! * d[j]!;
  }
  const v = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let sweep = 0; sweep < 50; sweep++) {
    if (Math.abs(m[0]![1]!) + Math.abs(m[0]![2]!) + Math.abs(m[1]![2]!) <= 1e-300) break;
    for (const [p, q] of [
      [0, 1],
      [0, 2],
      [1, 2],
    ] as const) {
      if (m[p]![q] === 0) continue;
      const th = (m[q]![q]! - m[p]![p]!) / (2 * m[p]![q]!);
      const tt = (th >= 0 ? 1 : -1) / (Math.abs(th) + Math.sqrt(th * th + 1));
      const cs = 1 / Math.sqrt(tt * tt + 1);
      const sn = tt * cs;
      for (let k = 0; k < 3; k++) {
        const [a, b] = [m[k]![p]!, m[k]![q]!];
        m[k]![p] = cs * a - sn * b;
        m[k]![q] = sn * a + cs * b;
      }
      for (let k = 0; k < 3; k++) {
        const [a, b] = [m[p]![k]!, m[q]![k]!];
        m[p]![k] = cs * a - sn * b;
        m[q]![k] = sn * a + cs * b;
      }
      for (let k = 0; k < 3; k++) {
        const [a, b] = [v[k]![p]!, v[k]![q]!];
        v[k]![p] = cs * a - sn * b;
        v[k]![q] = sn * a + cs * b;
      }
    }
  }
  const eig = [0, 1, 2].sort((a, b) => m[a]![a]! - m[b]![b]!);
  // a line or a point: the two smallest spreads alike near nothing, no plane is the nearest
  if (!(m[eig[1]!]![eig[1]!]! > 1e-12 * Math.max(1, m[eig[2]!]![eig[2]!]!))) return null;
  const k = eig[0]!;
  const n0: Vec3 = [v[0]![k]!, v[1]![k]!, v[2]![k]!];
  const normal = scale3(n0, 1 / Math.hypot(...n0));
  return { point: c, normal, worst: Math.max(...pts.map((p) => Math.abs(dot3(sub3(p, c), normal)))) };
}

/** How far `p` is from the surface `g`, by its equation (`Kernel.analyticFace`, C4). */
function surfaceOff(g: SurfaceGeometry, p: Vec3): number {
  if (g.type === 'plane') return Math.abs(dot3(sub3(p, g.origin), g.normal));
  if (g.type === 'sphere') return Math.abs(Math.hypot(...sub3(p, g.center)) - g.radius);
  const from = g.type === 'cylinder' ? g.origin : g.type === 'cone' ? g.apex : g.center;
  const w = sub3(p, from);
  const z = dot3(w, g.axis);
  const rho = Math.hypot(...sub3(w, scale3(g.axis, z)));
  if (g.type === 'cylinder') return Math.abs(rho - g.radius);
  if (g.type === 'cone') return Math.abs(rho * Math.cos(g.halfAngle) - Math.abs(z) * Math.sin(Math.abs(g.halfAngle)));
  return Math.abs(Math.hypot(rho - g.major, z) - g.minor);
}
