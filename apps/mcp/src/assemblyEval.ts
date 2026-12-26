/**
 * Pure assembly evaluation logic shared between the isolated `assemblyWorker` thread (ADR 0308)
 * and the main-thread fallback when `assemblyWorker.mjs` is not built or disabled.
 *
 * Security boundary: all filesystem access (`session.inside`, `realpath`), symlink validation,
 * cycle/depth checks, `checkSize`, and `subsetProblem` happen on the main thread BEFORE this
 * function is invoked. This module only consumes pre-validated in-memory bytes and docs.
 */
import {
  interferenceGroups,
  interferencePart,
  leavesOf,
  mirrorKey,
  patternLeavesOf,
  placementRows,
  type AssemblyDoc,
  type Id,
  type Leaf,
  type MateType,
  type PatternAxis,
  type PatternLine,
  type Pose,
  type SourceTree,
  type Vec3,
} from '@3db/model';
import { readPartFile } from '@3db/io';
import {
  faceColors,
  findInterference,
  isSubAssembly,
  mateGeometry,
  mateGeometryIn,
  motionComponentsOf,
  MotionError,
  patternLineOf,
  Regenerator,
  solveAssembly,
  sourceFromTree,
  sweepAssemblyCollisions,
  type ClearancePoint,
  type MatePart,
  type MateSource,
  type ViewPart,
} from '@3db/regen';
import type { Kernel, ShapeId } from '@3db/kernel';
import type { PlaneGcsSolver } from '@3db/sketch';
import { buildSourceProvider, type SerializedDerivedSource } from './derivedSources';
import { renderPlacedView, type RenderOptions } from './render';
import { AgentError } from './session';

export interface PreloadedPart {
  bytes: Uint8Array;
  derivedSources?: SerializedDerivedSource[];
  docKey?: string;
}

export interface PreloadedAssembly {
  doc: AssemblyDoc;
  subAssemblies: [string, AssemblyDoc][];
  parts: [string, PreloadedPart][];
}

export interface AssemblyEvalOptions {
  preview?: RenderOptions;
  interference?: boolean;
  motion?: Id;
}

export interface AssemblyEvalResult {
  report: Record<string, unknown> & { valid: boolean };
  image?: { png: Uint8Array };
}

type Source = MatePart & { shape: ShapeId; colors: (string | null)[]; properties: Record<string, string> };

const MIRROR_ROWS = placementRows({ position: [0, 0, 0], rotation: [0, 0, 0, 1] }, true);
const unmirror = (key: string) => key.slice(0, -mirrorKey('').length);
const MAX_ASSEMBLY_PLACED = 256;

const MATE_ELEMENTS: Partial<Record<MateType, readonly Exclude<ReturnType<typeof mateGeometry>, string>['kind'][]>> = {
  coincident: ['plane'],
  concentric: ['cylinder'],
  distance: ['plane'],
  parallel: ['plane', 'cylinder', 'cone'],
  perpendicular: ['plane', 'cylinder', 'cone'],
};

function leafPartOf(source: MateSource | null, path?: readonly Id[]): MatePart | null {
  let cur = source;
  for (const step of path ?? []) {
    if (!cur || !isSubAssembly(cur)) return null;
    cur = cur.parts.get(step) ?? null;
  }
  return cur && !isSubAssembly(cur) ? cur : null;
}

function buildTreesFromPreloaded(
  doc: AssemblyDoc,
  subMap: ReadonlyMap<string, AssemblyDoc>,
  partPaths: ReadonlySet<string>,
): Record<Id, SourceTree> {
  const treeByFile = new Map<Id, SourceTree>();
  for (const file of doc.files) {
    if (file.path.toLowerCase().endsWith('.3dba')) {
      const subDoc = subMap.get(file.path);
      if (!subDoc) throw new AgentError(`missing preloaded sub-assembly ${file.path}`);
      const children = buildTreesFromPreloaded(subDoc, subMap, partPaths);
      treeByFile.set(file.id, { kind: 'assembly', doc: subDoc, children, path: file.path });
    } else {
      if (!partPaths.has(file.path)) throw new AgentError(`missing preloaded part ${file.path}`);
      treeByFile.set(file.id, { kind: 'part', key: file.path, path: file.path });
    }
  }
  const trees: Record<Id, SourceTree> = {};
  for (const component of doc.components) {
    const tree = treeByFile.get(component.file);
    if (!tree) throw new AgentError(`component ${component.id} uses the file ${component.file}, which the assembly does not list`);
    trees[component.id] = tree;
  }
  return trees;
}

function computeTotals(kernel: Kernel, leaves: readonly Leaf[], shapeOf: (key: string) => ShapeId | null) {
  const own = new Map<string, { shape: ShapeId; volume: number }>();
  const made: ShapeId[] = [];
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  let volume = 0;
  try {
    for (const leaf of leaves) {
      let part = own.get(leaf.key);
      if (!part) {
        const source = shapeOf(leaf.mirrored ? unmirror(leaf.key) : leaf.key)!;
        const shape = leaf.mirrored ? kernel.transformed(source, MIRROR_ROWS) : source;
        if (leaf.mirrored) made.push(shape);
        own.set(leaf.key, (part = { shape, volume: kernel.massProps(shape).volume }));
      }
      volume += part.volume;
      const placed = kernel.located(part.shape, placementRows(leaf.pose, false));
      try {
        const box = kernel.extent(placed);
        for (let k = 0; k < 3; k++) {
          min[k] = Math.min(min[k]!, box.min[k]!);
          max[k] = Math.max(max[k]!, box.max[k]!);
        }
      } finally {
        kernel.release(placed);
      }
    }
    return { parts: leaves.length, copies: leaves.filter((l) => l.instanceOf).length, volume, box: { min, max } };
  } finally {
    for (const id of made) kernel.release(id);
  }
}

export async function evaluatePreloadedAssembly(
  kernel: Kernel,
  solver: PlaneGcsSolver,
  preloaded: PreloadedAssembly,
  options: AssemblyEvalOptions,
  totals: boolean,
  onProgress?: (value: number) => void,
): Promise<AssemblyEvalResult> {
  const owned: Regenerator[] = [];
  try {
    const sourcesByPath = new Map<string, Source>();
    for (const [path, entry] of preloaded.parts) {
      const file = await readPartFile(entry.bytes);
      const sources = entry.derivedSources?.length ? buildSourceProvider(entry.derivedSources) : undefined;
      const trail = entry.docKey ? [entry.docKey] : [];
      const regen = new Regenerator(kernel, solver, file.blobs, sources, trail);
      owned.push(regen);
      await solver.fresh();
      const result = regen.rebuild(file.doc);
      const body = result.body;
      const failed = result.features.filter((feature) => feature.status === 'error' || feature.status === 'incomplete');
      if (failed.length > 0) {
        const detail = failed.map((f) => f.message).filter(Boolean).join('; ');
        throw new AgentError(`could not rebuild assembly source ${path}${detail ? `: ${detail}` : ''}`);
      }
      if (!body || result.bodies.some((piece) => piece.reference || piece.surface || piece.curve)) {
        throw new AgentError(`assembly source ${path} must contain solid bodies only`);
      }
      sourcesByPath.set(path, {
        shape: body.shape,
        names: body.names,
        topology: body.topology,
        frames: result.frames,
        colors: faceColors(file.doc, result),
        properties: { ...file.doc.properties },
      });
    }

    const doc = preloaded.doc;
    const subMap = new Map(preloaded.subAssemblies);
    const trees = buildTreesFromPreloaded(doc, subMap, new Set(sourcesByPath.keys()));
    const mateSources = new Map<Id, MateSource | null>();
    const sourceOf = (id: Id): MateSource | null => {
      if (!mateSources.has(id)) {
        mateSources.set(id, sourceFromTree(trees[id], (key) => sourcesByPath.get(key) ?? null));
      }
      return mateSources.get(id) ?? null;
    };
    const partSourceOf = (id: Id): MatePart | null => {
      const s = sourceOf(id);
      return s && !isSubAssembly(s) ? s : null;
    };
    const shapeOf = (path: string) => sourcesByPath.get(path)?.shape ?? null;

    for (const mate of doc.mates) {
      const kinds = MATE_ELEMENTS[mate.type];
      if (!kinds) throw new AgentError(`mate ${mate.id}: ${mate.type} mates are not solved here`);
      for (const end of [mate.a, mate.b]) {
        const src = end.component === null ? null : sourceOf(end.component);
        const leaf = end.component === null ? null : leafPartOf(src, end.path);
        const own = end.ref.kind === 'face' ? leaf?.names.faces : end.ref.kind === 'edge' ? leaf?.names.edges : end.ref.kind === 'vertex' ? leaf?.names.vertices : null;
        if (end.ref.kind !== 'datum' && (!leaf || !own?.includes(end.ref.name))) {
          throw new AgentError(`mate ${mate.id}: missing ${end.ref.kind} ${end.ref.name}`);
        }
        const geometry = end.component === null ? mateGeometry(end.ref, null) : mateGeometryIn(end.ref, end.path, src);
        if (typeof geometry === 'string') throw new AgentError(`mate ${mate.id}: ${geometry}`);
        if ((end.ref.kind === 'face' || end.ref.kind === 'datum') && !kinds.includes(geometry.kind)) {
          throw new AgentError(`mate ${mate.id}: ${mate.type} requires two ${kinds.join(' or ')} references`);
        }
      }
    }

    const solved = solveAssembly(doc, sourceOf);
    const mates = Array.from(solved.mates, ([id, state]) => ({ id, ...state }));
    const components = doc.components.map((component) => ({
      id: component.id,
      file: component.file,
      pose: solved.poses.get(component.id),
      ...solved.components.get(component.id),
    }));
    const valid = mates.every((mate) => mate.status === 'ok');
    const poseOf = (id: Id): Pose | null => solved.poses.get(id) ?? null;
    const lineOf = (axis: PatternAxis): PatternLine | null => patternLineOf(axis, partSourceOf, poseOf);
    const base = leavesOf(doc, trees, poseOf, solved.inner);
    const made = patternLeavesOf(doc, base, lineOf);
    const leaves = [...base, ...made.leaves];
    if (leaves.length > MAX_ASSEMBLY_PLACED) {
      throw new AgentError(`assembly limits: at most ${MAX_ASSEMBLY_PLACED} placed parts (including sub-assemblies and pattern copies); this one has ${leaves.length}`);
    }
    const patterns = doc.patterns?.map((p) => {
      const copies = made.leaves.filter((l) => l.instanceOf === p.id);
      const problem = made.problems.get(p.id);
      return {
        id: p.id,
        name: p.name,
        kind: p.kind,
        seed: p.seed,
        count: copies.length,
        copies: copies.map((l) => ({ id: l.id, pose: l.pose, ...(l.mirrored ? { mirrored: true } : {}) })),
        ...(problem ? { problem } : {}),
      };
    });
    const broken = patterns?.filter((p) => p.problem).map((p) => p.id) ?? [];
    const motions = doc.motions?.length ? doc.motions.map(({ id, name, driver, from, to, suppressed }) => ({ id, name, driver, from, to, suppressed })) : undefined;
    const baseReport = { components, mates, ...(patterns?.length ? { patterns } : {}), ...(motions ? { motions } : {}), valid };
    if (!valid) return { report: baseReport };

    const groups = interferenceGroups(leaves).map((g) => ({ id: g.id, parts: g.leaves.map((l) => interferencePart(l, unmirror)) }));
    let interference;
    if (options.interference) {
      const result = findInterference(kernel, groups, shapeOf);
      try {
        interference = {
          ...result,
          ...(broken.length ? { unchecked: broken } : {}),
          status: result.unknown.length || result.failed.length || broken.length ? 'incomplete' : result.overlaps.length ? 'overlap' : 'clear',
          overlaps: result.overlaps.map(({ shape: _shape, ...overlap }) => overlap),
        };
      } finally {
        for (const overlap of result.overlaps) kernel.release(overlap.shape);
      }
    }

    let motion;
    if (options.motion !== undefined) {
      const { components: units, unchecked } = motionComponentsOf(leaves, (id) => solved.poses.get(id) ?? null, unmirror, false, { patterns: doc.patterns ?? [], lineOf });
      let swept;
      try {
        swept = sweepAssemblyCollisions(kernel, doc, sourceOf, options.motion, units, shapeOf, {
          ...(onProgress ? { progress: onProgress } : {}),
        });
      } catch (e) {
        if (e instanceof MotionError) throw new AgentError(e.message);
        throw e;
      }
      const study = doc.motions!.find((m) => m.id === options.motion)!;
      const degrees = study.driver.kind === 'turn' || (study.driver.kind === 'mate' && doc.mates.find((m) => m.id === (study.driver as { kind: 'mate'; mate: Id }).mate)?.type === 'angle');
      const toUnit = (v: number) => (degrees ? (v * 180) / Math.PI : v);
      const point = (p: ClearancePoint | null) => p && { ...p, value: toUnit(p.value) };
      const stop = swept.stop.reason === 'done' ? swept.stop : { ...swept.stop, value: toUnit(swept.stop.value) };
      motion = {
        id: study.id,
        name: study.name,
        unit: degrees ? 'deg' : 'mm',
        stop,
        frames: swept.frames.length,
        start: swept.frames.length ? toUnit(swept.frames[0]!.value) : null,
        end: swept.frames.length ? toUnit(swept.frames[swept.frames.length - 1]!.value) : null,
        solves: swept.solves,
        ms: swept.ms,
        clearance: swept.clearance
          ? {
              least: point(swept.clearance.least),
              contact: point(swept.clearance.contact),
              startContacts: swept.clearance.startContacts,
              measured: swept.clearance.measured,
            }
          : null,
        unknown: swept.unknown,
        ...(unchecked.length || broken.length ? { unchecked: [...unchecked, ...broken] } : {}),
      };
    }

    let image;
    if (options.preview) {
      if (groups.length === 0) throw new AgentError('the assembly has no components to preview');
      const parts: ViewPart[] = groups.flatMap((g) => g.parts.map((item) => ({ shape: shapeOf(item.part)!, pose: item.pose, mirrored: item.mirrored })));
      image = await renderPlacedView(kernel, parts, options.preview);
    }

    const whole = totals && leaves.length > 0 ? { totals: computeTotals(kernel, leaves, shapeOf) } : {};
    return {
      report: { ...baseReport, ...whole, ...(interference ? { interference } : {}), ...(motion ? { motion } : {}) },
      ...(image ? { image } : {}),
    };
  } finally {
    for (const regen of owned) regen.dispose();
  }
}
