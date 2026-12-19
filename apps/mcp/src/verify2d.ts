/**
 * 2D-to-3D projection back-verification (`part_verify_against_2d`):
 * Projects the open 3D solid onto the requested orthographic views via the real OCCT kernel and verifies each 2D engineering drawing callout
 * (overall width/height, diameters, radii, angles, pairwise feature distances, and optional feature counts) against the actual projected geometry.
 */
import { normalizedViewAxes, rightOf, sheetUp, viewVectors, type ViewAxes, type ViewFeature } from '@3db/model';
import { holeFeatures, projectDrawingView, sketchTextPrefixes, viewEdges, viewFeatures } from '@3db/regen';
import { visibleElements, type VisibleElements } from '@3db/drawing';
import { AgentError, type CadSession } from './session';
import { assessSketchHygiene, type SketchHygieneReport } from './sketchHygiene';

const ORTHO_VIEWS = ['front', 'back', 'top', 'bottom', 'left', 'right'] as const;
const CHECK_KINDS = ['width', 'height', 'diameter', 'radius', 'angle', 'includedAngle', 'distance'] as const;
/** The kinds whose candidates have a place in the view, so that `near` can choose among them. */
const PLACED_KINDS: readonly Verify2dKind[] = ['diameter', 'radius', 'angle', 'includedAngle'];
const IDENTITY = { position: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] };

export type OrthoViewName = (typeof ORTHO_VIEWS)[number];
export type Verify2dKind = (typeof CHECK_KINDS)[number];

export interface Verify2dCheck {
  label: string;
  view: OrthoViewName;
  kind: Verify2dKind;
  nominal: number;
  tolerance?: number;
  count?: number;
  axis?: 'x' | 'y';
  /** Only candidates whose place (view coordinates, mm) is within `within` mm of this point: the place of the callout on the drawing's view. */
  near?: [number, number];
  within?: number;
}

export interface Verify2dCheckResult {
  label: string;
  view: OrthoViewName;
  kind: Verify2dKind;
  nominal: number;
  tolerance: number;
  measured: number | null;
  error: number | null;
  expectedCount?: number;
  matchedCount?: number;
  /** What the measured value is of: the faces it was read from, and where it is in the view (x to the right, y up, mm), so that a value from the wrong feature can be seen. */
  measuredOn?: { features: string[]; at?: [number, number] };
  pass: boolean;
  reason?: string;
}

/**
 * The edges of a mesh that one triangle alone uses, its vertices welded by position (to 1e-4 mm): the holes of a surface that should be closed. A face
 * that is triangulated but torn (ADR 0214: a fillet face with an edge 18 mm off it, 24 such edges) is not seen by counting the faces that have triangles;
 * this is the oracle tests/phase3/fillet-tolerance.test.ts uses, nothing of the kernel's own judgement.
 */
export function openMeshEdges(mesh: { positions: ArrayLike<number>; indices: ArrayLike<number> }): number {
  const ids = new Map<string, number>();
  const vid = (k: number) => {
    const key = `${Math.round(mesh.positions[3 * k]! * 1e4)},${Math.round(mesh.positions[3 * k + 1]! * 1e4)},${Math.round(mesh.positions[3 * k + 2]! * 1e4)}`;
    let id = ids.get(key);
    if (id === undefined) ids.set(key, (id = ids.size));
    return id;
  };
  const use = new Map<string, number>();
  for (let tr = 0; tr < mesh.indices.length / 3; tr++) {
    const v = [vid(mesh.indices[3 * tr]!), vid(mesh.indices[3 * tr + 1]!), vid(mesh.indices[3 * tr + 2]!)];
    for (let k = 0; k < 3; k++) {
      const a = v[k]!, b = v[(k + 1) % 3]!;
      // a triangle squeezed to an edge (a pole, a cone's apex) has no side between two welded corners
      if (a === b) continue;
      const key = a < b ? `${a}-${b}` : `${b}-${a}`;
      use.set(key, (use.get(key) ?? 0) + 1);
    }
  }
  let open = 0;
  for (const n of use.values()) if (n === 1) open++;
  return open;
}

export interface Verify2dReport {
  pass: boolean;
  passed: number;
  failed: number;
  total: number;
  maxAbsError: number;
  meshIntegrity: {
    totalFaces: number;
    triangulatedFaces: number;
    unmeshedFaces: number[];
    /** Edges of the mesh one triangle alone uses (welded to 1e-4 mm): holes in a surface that should be closed. */
    openEdges: number;
    pass: boolean;
  };
  sketchHygiene: SketchHygieneReport;
  results: Verify2dCheckResult[];
  views: Record<string, { width: number; height: number }>;
}

const r4 = (x: number) => Math.round(x * 1e4) / 1e4;

/** Strict input validation (zero silent coercion or rounding). */
export function parseVerify2dChecks(raw: unknown): Verify2dCheck[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new AgentError('checks must be a non-empty array of 2D drawing checks');
  return raw.map((item, idx) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new AgentError(`checks[${idx}] must be an object`);
    const o = item as Record<string, unknown>;
    if (typeof o.label !== 'string' || o.label.trim() === '') throw new AgentError(`checks[${idx}].label must be a non-empty string`);
    if (typeof o.view !== 'string' || !ORTHO_VIEWS.includes(o.view as OrthoViewName)) {
      throw new AgentError(`checks[${idx}].view must be one of ${ORTHO_VIEWS.join(', ')}, not ${JSON.stringify(o.view)}`);
    }
    if (typeof o.kind !== 'string' || !CHECK_KINDS.includes(o.kind as Verify2dKind)) {
      throw new AgentError(`checks[${idx}].kind must be one of ${CHECK_KINDS.join(', ')}, not ${JSON.stringify(o.kind)}`);
    }
    const kind = o.kind as Verify2dKind;
    if (typeof o.nominal !== 'number' || !Number.isFinite(o.nominal) || o.nominal <= 0) {
      throw new AgentError(`checks[${idx}].nominal must be a finite positive number, not ${JSON.stringify(o.nominal)}`);
    }
    if ((kind === 'angle' || kind === 'includedAngle') && o.nominal >= 180) {
      throw new AgentError(`checks[${idx}].nominal for angle must be in (0, 180), not ${o.nominal}`);
    }
    let tolerance: number | undefined;
    if (o.tolerance !== undefined) {
      if (typeof o.tolerance !== 'number' || !Number.isFinite(o.tolerance) || o.tolerance <= 0) {
        throw new AgentError(`checks[${idx}].tolerance must be a finite positive number, not ${JSON.stringify(o.tolerance)}`);
      }
      tolerance = o.tolerance;
    }
    let count: number | undefined;
    if (o.count !== undefined) {
      if (typeof o.count !== 'number' || !Number.isInteger(o.count) || o.count < 1) {
        throw new AgentError(`checks[${idx}].count must be a positive integer, not ${JSON.stringify(o.count)}`);
      }
      count = o.count;
    }
    let axis: 'x' | 'y' | undefined;
    if (kind === 'distance') {
      if (o.axis !== 'x' && o.axis !== 'y') {
        throw new AgentError(`checks[${idx}].axis must be 'x' or 'y' for kind='distance', not ${JSON.stringify(o.axis)}`);
      }
      axis = o.axis;
    } else if (o.axis !== undefined) {
      throw new AgentError(`checks[${idx}].axis is only valid for kind='distance'`);
    }
    let near: [number, number] | undefined;
    let within: number | undefined;
    if (o.near !== undefined || o.within !== undefined) {
      if (!PLACED_KINDS.includes(kind)) throw new AgentError(`checks[${idx}].near and within are for ${PLACED_KINDS.join(', ')}: a ${kind} has no place in the view`);
      if (!(Array.isArray(o.near) && o.near.length === 2 && o.near.every((x) => typeof x === 'number' && Number.isFinite(x)))) {
        throw new AgentError(`checks[${idx}].near must be two finite numbers (the view's x and y, mm), given with within`);
      }
      if (typeof o.within !== 'number' || !Number.isFinite(o.within) || o.within <= 0) {
        throw new AgentError(`checks[${idx}].within must be a finite positive number of mm, given with near, not ${JSON.stringify(o.within)}`);
      }
      near = [o.near[0], o.near[1]];
      within = o.within;
    }
    return {
      label: o.label.trim(),
      view: o.view as OrthoViewName,
      kind,
      nominal: o.nominal,
      ...(tolerance !== undefined ? { tolerance } : {}),
      ...(count !== undefined ? { count } : {}),
      ...(axis !== undefined ? { axis } : {}),
      ...(near !== undefined ? { near, within } : {}),
    };
  });
}

/** A value the view shows, with the faces it was read from and its place in the view (none for a distance, which is between two places). */
interface Candidate {
  value: number;
  features: string[];
  at?: [number, number];
}

const deg = (rad: number) => (rad * 180) / Math.PI;
const mid = (a: readonly number[], b: readonly number[]): [number, number] => [(a[0]! + b[0]!) / 2, (a[1]! + b[1]!) / 2];

function diameterCandidates(features: readonly ViewFeature[]): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const f of features) {
    if (f.type === 'circle' && f.full) {
      const k = f.surface ?? f.ref.name;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ value: 2 * f.radius, features: [f.ref.name], at: f.centre });
    }
  }
  for (const f of features) {
    if (f.type === 'axis' && !f.cone) {
      const k = f.surface ?? f.ref.name;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ value: 2 * f.radius, features: [f.ref.name], at: mid(f.from, f.to) });
    } else if (f.type === 'centre') {
      // End-on drafted circular bosses/skirts/ports (cones) report their base/max diameter via `type: 'centre'`
      const k = f.ref.name;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ value: 2 * f.radius, features: [f.ref.name], at: f.centre });
    }
  }
  return out;
}

function radiusCandidates(features: readonly ViewFeature[]): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const f of features) {
    if (f.type === 'torus' || (f.type === 'circle' && (!f.full || f.sphere))) {
      const k = f.surface ?? f.ref.name;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ value: f.radius, features: [f.ref.name], at: f.type === 'torus' ? f.at : f.centre });
    }
  }
  return out;
}

type Slant = Extract<ViewFeature, { type: 'slant' }>;
const slants = (features: readonly ViewFeature[]) => features.filter((f): f is Slant => f.type === 'slant');

/**
 * `angle`: one slanted line against the view's horizontal or vertical, folded to whichever of the angle and its complement is nearer the nominal (a 45° V
 * flank). Not the angle between two lines: that is `includedAngle`.
 */
function angleCandidates(features: readonly ViewFeature[], nominal: number): Candidate[] {
  const seen = new Set<string>();
  const out: Candidate[] = [];
  for (const f of slants(features)) {
    if (seen.has(f.ref.name)) continue;
    seen.add(f.ref.name);
    const acute = f.cone ? deg(Math.atan2(f.cone.radial, f.cone.axial)) : deg(Math.asin(Math.min(1, Math.min(Math.abs(f.dir[0]), Math.abs(f.dir[1])))));
    const comp = 90 - acute;
    out.push({ value: Math.abs(acute - nominal) <= Math.abs(comp - nominal) ? acute : comp, features: [f.ref.name], at: f.at });
  }
  return out;
}

/**
 * `includedAngle`: the angle a drawing writes between two flanks (a point, a countersink, a V). A cone seen from the side gives its whole apex angle, at its
 * apex (`coneCandidates`). Two flat faces seen edge-on give 180° less the angle between their outward normals — the angle through the material of a point, through
 * the air of a groove — at the point where their lines meet (the vertex of the V). Every pair of flat slants is a candidate: `near` picks the one meant.
 */
function includedAngleCandidates(features: readonly ViewFeature[], cones: readonly Candidate[]): Candidate[] {
  const out: Candidate[] = [...cones];
  const planes: Slant[] = [];
  for (const f of slants(features)) if (!f.cone && !planes.some((p) => p.ref.name === f.ref.name)) planes.push(f);
  for (let i = 0; i < planes.length; i++) {
    for (let j = i + 1; j < planes.length; j++) {
      const a = planes[i]!, b = planes[j]!;
      // the outward normal of a slant, from its direction (viewFeatures: dir = (−n_y, n_x))
      const na = [a.dir[1], -a.dir[0]], nb = [b.dir[1], -b.dir[0]];
      const between = deg(Math.acos(Math.max(-1, Math.min(1, na[0]! * nb[0]! + na[1]! * nb[1]!))));
      const cross = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0];
      let at: [number, number] = mid(a.at, b.at);
      if (Math.abs(cross) > 1e-9) {
        const t = ((b.at[0] - a.at[0]) * b.dir[1] - (b.at[1] - a.at[1]) * b.dir[0]) / cross;
        at = [a.at[0] + t * a.dir[0], a.at[1] + t * a.dir[1]];
      }
      out.push({ value: 180 - between, features: [a.ref.name, b.ref.name], at });
    }
  }
  return out;
}

type Topology = NonNullable<ReturnType<CadSession['drawingSource']>>['body']['topology'];

/**
 * The cones a view sees from the side (axis in the sheet), read from the model and not from the drawing's slants: a cone cut by later features (the
 * R1-9035 needle point, cut by its bevel and back face) has no whole circle left and is not a drawing slant, but its angle is the cone's own. The whole
 * apex angle, at the apex in the view — the vertex of the angle, as for two flat flanks. Faces of one cone (the same apex, axis and angle) are one candidate.
 */
function coneCandidates(topology: Topology, names: readonly string[], axes: ViewAxes): Candidate[] {
  const a = normalizedViewAxes(axes);
  const right = rightOf(a), up = sheetUp(a);
  const dot = (p: readonly number[], q: readonly number[]) => p[0]! * q[0]! + p[1]! * q[1]! + p[2]! * q[2]!;
  const out: (Candidate & { key: string })[] = [];
  topology.faces.forEach((f, i) => {
    const g = f.geometry;
    if (g?.type !== 'cone' || Math.abs(dot(g.axis, a.dir)) > 1e-6) return;
    const value = 2 * deg(Math.abs(g.halfAngle));
    const at: [number, number] = [dot(g.apex, right), dot(g.apex, up)];
    const key = `${at.map((x) => x.toFixed(4)).join(',')}|${value.toFixed(6)}`;
    const hit = out.find((c) => c.key === key);
    if (hit) hit.features.push(names[i]!);
    else out.push({ key, value, features: [names[i]!], at });
  });
  return out.map(({ key: _, ...c }) => c);
}

/**
 * The coordinates along one view axis that the view's own visible edges and vertices reach (the ends of straight edges, the extreme points of curved ones, and
 * corner vertices): a drawing's linear size often spans such extremes — a width across two corners, a width across an arc's tangent extreme — rather than two
 * parallel planes, and without them such a pair was unreachable (the R1-9035 rehearsal's 1.323 and .742 both measured the nearest parallel planes instead).
 * `coords`: coordinate → the names of the edges and vertices that reach it. `where`: each name's place in the view (a vertex's own point, an edge's extreme end).
 */
function extremeCoords(seen: VisibleElements, axis: 'x' | 'y'): { coords: Map<number, Set<string>>; where: Map<string, [number, number]> } {
  const coords = new Map<number, Set<string>>();
  const where = new Map<string, [number, number]>();
  const push = (c: number, name: string, at: [number, number]) => {
    let k: number | undefined;
    for (const key of coords.keys()) if (Math.abs(key - c) <= 1e-4) { k = key; break; }
    if (k === undefined) { coords.set(c, new Set([name])); where.set(name, at); }
    else {
      coords.get(k)!.add(name);
      if (!where.has(name)) where.set(name, at);
    }
  };
  for (const v of seen.vertices) push(axis === 'x' ? v.at[0] : v.at[1], v.ref.name, v.at);
  for (const e of seen.edges) {
    push(axis === 'x' ? e.a[0] : e.a[1], e.ref.name, e.a);
    push(axis === 'x' ? e.b[0] : e.b[1], e.ref.name, e.b);
  }
  return { coords, where };
}

function distanceCandidates(features: readonly ViewFeature[], axis: 'x' | 'y', extremes?: { coords: Map<number, Set<string>>; where: Map<string, [number, number]> }): Candidate[] {
  const coords: { at: number; features: string[]; where?: [number, number] }[] = [];
  const pushCoord = (c: number, name: string, where?: [number, number]) => {
    const hit = coords.find((x) => Math.abs(x.at - c) <= 1e-4);
    if (!hit) coords.push({ at: c, features: [name], ...(where ? { where } : {}) });
    else if (!hit.features.includes(name)) hit.features.push(name);
  };
  for (const f of features) {
    if (f.type === 'plane' && f.axis === axis) pushCoord(f.coord, f.ref.name);
    else if (f.type === 'circle') pushCoord(axis === 'x' ? f.centre[0] : f.centre[1], f.ref.name);
    else if (f.type === 'axis') {
      const dx = Math.abs(f.to[0] - f.from[0]);
      const dy = Math.abs(f.to[1] - f.from[1]);
      if (axis === 'x' && dx < 1e-4 && dy > 1e-4) pushCoord((f.from[0] + f.to[0]) / 2, f.ref.name);
      else if (axis === 'y' && dy < 1e-4 && dx > 1e-4) pushCoord((f.from[1] + f.to[1]) / 2, f.ref.name);
    }
  }
  // The extreme ends of the view's own edges and vertices join the pool: a drawing's linear size often spans them (a width across two corners, a width
  // across an arc's tangent extremes) rather than two parallel planes, and such a pair was unreachable before (the R1-9035 rehearsal's 1.323 and .742 both
  // measured the nearest parallel planes instead, 17.78, regardless of the nominal). Each extreme carries its place in the view, so measuredOn can say where.
  if (extremes) {
    for (const [c, names] of extremes.coords) {
      const at = [...names].map((n) => extremes.where.get(n)).find((p): p is [number, number] => !!p);
      for (const name of names) pushCoord(c, name, at);
    }
  }
  const dists: Candidate[] = [];
  for (let i = 0; i < coords.length; i++) {
    for (let j = i + 1; j < coords.length; j++) {
      // the place of a pair that includes an extreme: the extreme's own place; a pair of parallel planes stays placeless, as before
      const at = coords[i]!.where ?? coords[j]!.where;
      dists.push({ value: Math.abs(coords[j]!.at - coords[i]!.at), features: [...coords[i]!.features, ...coords[j]!.features], ...(at ? { at } : {}) });
    }
  }
  return dists;
}

/** Verifies the open 3D part in `session` against a list of 2D engineering drawing checks. */
export function verifyPartAgainst2d(session: CadSession, checks: readonly Verify2dCheck[]): Verify2dReport {
  const src = session.drawingSource();
  if (!src) throw new AgentError('the part has no solid body to verify yet: build or open a part first');
  const holes = holeFeatures(src.doc);
  const textPrefixes = sketchTextPrefixes(src.doc);

  const viewCache = new Map<OrthoViewName, { width: number; height: number; features: ViewFeature[]; cones: Candidate[]; seen: VisibleElements }>();
  const viewsSummary: Record<string, { width: number; height: number }> = {};

  const getView = (dir: OrthoViewName) => {
    const hit = viewCache.get(dir);
    if (hit) return hit;
    const axes = viewVectors(dir);
    const lines = projectDrawingView(src.kernel, [{ shape: src.body.shape, pose: IDENTITY, mirrored: false }], axes);
    const width = lines.box ? lines.box.max[0] - lines.box.min[0] : 0;
    const height = lines.box ? lines.box.max[1] - lines.box.min[1] : 0;
    const features = viewFeatures(src.body.topology, src.body.names, axes, undefined, holes, src.built.cosmeticThreads, textPrefixes);
    const cones = coneCandidates(src.body.topology, src.body.names.faces, axes);
    // The view's own edges and vertices by name (D-I2), kept to those the view shows (hidden-line removal stays the judge): their extreme coordinates
    // are what a linear size on the drawing may span. The mesh is the one meshed below for the integrity gate, passed in so that viewEdges does not
    // re-mesh the shape with its own tolerance — a second meshing of the same shape replaces its triangulation, and a face the default mesh fails to
    // triangulate (the gate's whole point) could be triangulated by the coarser one, hiding the defect (caught by verify2d.test.ts before it shipped).
    const seen = visibleElements(lines, viewEdges(src.kernel, src.body.shape, src.body.topology, src.body.names, axes, () => true, mesh), features.filter((f) => f.type === 'circle'));
    const entry = { width, height, features, cones, seen };
    viewCache.set(dir, entry);
    viewsSummary[dir] = { width: r4(width), height: r4(height) };
    return entry;
  };

  const results: Verify2dCheckResult[] = [];
  let maxAbsError = 0;

  // The mesh the whole report shares: the integrity gate's, computed once before anything that could re-mesh the shape (viewEdges would, see getView).
  const mesh = src.kernel.mesh(src.body.shape);

  for (const c of checks) {
    const tol = c.tolerance ?? (c.kind === 'angle' || c.kind === 'includedAngle' ? 0.1 : 0.05);
    const v = getView(c.view);

    if (c.kind === 'width' || c.kind === 'height') {
      const measured = c.kind === 'width' ? v.width : v.height;
      const err = measured - c.nominal;
      const absErr = Math.abs(err);
      if (absErr > maxAbsError) maxAbsError = absErr;
      const pass = absErr <= tol;
      results.push({
        label: c.label, view: c.view, kind: c.kind, nominal: c.nominal, tolerance: tol,
        measured: r4(measured), error: r4(err), pass,
        ...(pass ? {} : { reason: `${c.kind} is ${r4(measured)} mm, off by ${r4(err)} mm (tolerance ±${tol})` }),
      });
      continue;
    }

    let candidates =
      c.kind === 'diameter' ? diameterCandidates(v.features)
        : c.kind === 'radius' ? radiusCandidates(v.features)
          : c.kind === 'angle' ? angleCandidates(v.features, c.nominal)
            : c.kind === 'includedAngle' ? includedAngleCandidates(v.features, v.cones)
              : distanceCandidates(v.features, c.axis!, extremeCoords(v.seen, c.axis!));
    if (c.near) {
      const [nx, ny] = c.near, r = c.within!;
      candidates = candidates.filter((k) => k.at !== undefined && Math.hypot(k.at[0] - nx, k.at[1] - ny) <= r);
    }
    let best: Candidate | null = null;
    for (const k of candidates) if (!best || Math.abs(k.value - c.nominal) < Math.abs(best.value - c.nominal)) best = k;
    const nearest = best ? best.value : null;
    const matched = candidates.filter((k) => Math.abs(k.value - c.nominal) <= tol).length;
    const err = nearest !== null ? nearest - c.nominal : null;
    if (err !== null && Math.abs(err) > maxAbsError) maxAbsError = Math.abs(err);
    const countOk = c.count !== undefined ? matched === c.count : matched >= 1;
    const pass = nearest !== null && Math.abs(nearest - c.nominal) <= tol && countOk;
    const angular = c.kind === 'angle' || c.kind === 'includedAngle';
    const unit = angular ? '°' : ' mm';
    const what = c.kind === 'angle' ? 'angle' : c.kind === 'includedAngle' ? 'included angle' : c.kind;
    const where = c.near ? ` within ${c.within} mm of (${c.near.join(', ')})` : '';
    results.push({
      label: c.label, view: c.view, kind: c.kind, nominal: c.nominal, tolerance: tol,
      measured: nearest !== null ? r4(nearest) : null,
      error: err !== null ? r4(err) : null,
      ...(c.count !== undefined ? { expectedCount: c.count } : {}),
      matchedCount: matched,
      ...(best ? { measuredOn: { features: best.features, ...(best.at ? { at: [r4(best.at[0]), r4(best.at[1])] as [number, number] } : {}) } } : {}),
      pass,
      ...(pass ? {} : {
        reason: nearest === null
          ? `no ${angular ? (c.kind === 'angle' ? 'slanted feature' : 'pair of flanks or cone') : `${c.kind} feature`} found in ${c.view} view${where}`
          : c.count !== undefined && matched !== c.count
            ? `expected ${c.count} matching ${what}(s) at ${c.nominal}${unit} ±${tol}, found ${matched}${where} (nearest ${r4(nearest)}${unit})`
            : `nearest ${what}${where} is ${r4(nearest)}${unit}, off by ${r4(err!)}${unit} (tolerance ±${tol}${angular ? '°' : ''})`,
      }),
    });
  }

  // Deterministic Layer-1 Mesh Triangulation Completeness Gate:
  // Any OCCT boolean degeneracy that leaves a topological face with 0 triangles in `kernel.mesh` fails verification immediately.
  const totalFaces = src.body.topology.faces.length;
  const meshedSet = new Set<number>();
  for (let t = 0; t < mesh.faceRanges.length; t += 3) {
    if (mesh.faceRanges[t + 1]! > 0) meshedSet.add(mesh.faceRanges[t + 2]!);
  }
  const unmeshedFaces: number[] = [];
  for (let fi = 0; fi < totalFaces; fi++) {
    if (!meshedSet.has(fi) && src.body.topology.faces[fi]!.area > 1e-6) {
      unmeshedFaces.push(fi);
    }
  }
  // A face can have its triangles and still be torn (ADR 0214: a fillet face whose edge lies 18 mm off it, 24 open edges): every edge of a closed
  // surface's mesh is shared by two triangles. Measured 2026-11-26 on 32 sound parts (a sphere's poles, a cone's apex, a torus, a seam, a thread,
  // 20 spline walls with exact rounds, the repository's part files): 0 each (spikes/mesh-open-edges).
  const openEdges = openMeshEdges(mesh);
  const meshIntegrity = {
    totalFaces,
    triangulatedFaces: meshedSet.size,
    unmeshedFaces,
    openEdges,
    pass: unmeshedFaces.length === 0 && openEdges === 0 && totalFaces > 0,
  };

  const sketchHygiene = assessSketchHygiene(src.doc, session.summary(src.doc));

  const passed = results.filter((r) => r.pass).length;
  return {
    pass: passed === results.length && meshIntegrity.pass && sketchHygiene.pass,
    passed,
    failed: results.length - passed,
    total: results.length,
    maxAbsError: r4(maxAbsError),
    meshIntegrity,
    sketchHygiene,
    results,
    views: viewsSummary,
  };
}
