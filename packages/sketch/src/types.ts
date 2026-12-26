import type { CircleRadius, Id, PointPosition, SketchFeature, SplineNurbs } from '@3db/model';

export type P2 = [number, number];

/** Solved sketch geometry (derived data, never stored in the document). */
export type SolvedGeometry =
  | { type: 'point'; p: P2 }
  | { type: 'line'; a: P2; b: P2; p1: Id; p2: Id; construction: boolean }
  | { type: 'circle'; c: P2; r: number; center: Id; construction: boolean }
  /** Counter-clockwise from angle a0 to a1 (radians). */
  | { type: 'arc'; c: P2; r: number; a0: number; a1: number; center: Id; start: Id; end: Id; construction: boolean }
  | { type: 'ellipse'; c: P2; major: P2; majorRadius: number; minorRadius: number; angle: number; center: Id; majorId: Id; construction: boolean }
  | { type: 'spline'; points: P2[]; closed: boolean; bezier?:boolean; nurbs?: SplineNurbs; pointIds: Id[]; construction: boolean; /** The spline this is the offset of (ADR 0315): `points` are then poles worked out from it, no points of the sketch, and `pointIds` its start and end (only its start when closed: the last pole is then the first). */ offsetOf?: Id }
  | { type: 'text'; at: P2; atId: Id; text: string; size: number; angle: number; align: 'left' | 'center' | 'right'; bold: boolean; italic: boolean; font?: string; construction: boolean };

/** SolidWorks sketch status (C1.31): black = fully, blue = under, red = over. */
export type SketchStatus = 'fully' | 'under' | 'over' | 'failed';

/** Definition state of one entity (C1.31 colours each entity, not only the whole sketch). */
export type EntityStatus = 'fully' | 'under' | 'over';

/**
 * What still moves in an under-defined entity: each free point with how many degrees of freedom pinning it where it is takes away
 * (1 = it slides along one direction, 2 = it moves freely; null when that probe did not converge), and whether a circle's radius is free.
 * The counts of different entities share freedoms (a free rotation moves every corner), so they do not add up to the sketch's total.
 */
export interface EntityFreedom {
  points: { id: Id; dof: number | null }[];
  radius: boolean;
}

export interface SolvedSketch {
  geometry: Map<Id, SolvedGeometry>;
  status: SketchStatus;
  dof: number;
  /** Constraint ids reported as conflicting / redundant by the solver (for D7.2 diagnostics). */
  conflicting: Id[];
  redundant: Id[];
  /** Present when the solve was asked to analyze (see SolveOptions.analyze). */
  entityStatus?: Map<Id, EntityStatus>;
  /** With entityStatus: the free parts of each under-defined entity. */
  entityFreedom?: Map<Id, EntityFreedom>;
  message?: string;
  /**
   * The solve did not happen: the system is larger than the solver holds, or no solver module was there (one aborted and its replacement still loads).
   * The status is then `failed`. A caller that tries systems of its own making stops on it rather than try another: each abort uses up a module.
   */
  tooLarge?: true;
  /** The lines the sketch's relations could only be met by shrinking to a point (ADR 0211): the solve is then `failed`. */
  collapsed?: Id[];
}

export interface SolveOptions {
  /** Starting values that override the stored ones, e.g. the previous drag frame (A2.6 minimal change). */
  initial?: { points?: PointPosition[]; radii?: CircleRadius[] };
  /** Drag targets: the dragged points and radii follow them as closely as the constraints allow (A2.6). */
  drag?: { points?: PointPosition[]; radii?: CircleRadius[] };
  /** Also classify every entity as fully / under / over defined (C1.31). */
  analyze?: boolean;
}

export interface SketchSolver {
  solve(sketch: SketchFeature, options?: SolveOptions): SolvedSketch;
}

export type Segment2 =
  | { kind: 'line'; a: P2; b: P2; source: Id }
  | { kind: 'arc'; c: P2; r: number; from: P2; to: P2; ccw: boolean; source: Id }
  | { kind: 'circle'; c: P2; r: number; source: Id }
  | { kind: 'ellipse'; c: P2; rx: number; ry: number; angle: number; source: Id }
  | { kind: 'spline'; points: P2[]; closed: boolean; source: Id; bezierPoles?:P2[]; nurbs?: SplineNurbs & { poles: P2[] } };

export type Loop2 = Segment2[];

/** A face-to-be: counter-clockwise outer loop with clockwise holes. */
export interface Region2 {
  outer: Loop2;
  holes: Loop2[];
}

export interface ProfileResult {
  regions: Region2[];
  /** Human-readable problems that prevent a closed profile (C1.35). */
  problems: string[];
}
