import { t } from '@3db/i18n';
import type { ElementNames } from '@3db/naming';
import type { Topology } from '@3db/kernel';
import { evalAngle, evalLength, evalNumber, isChamferCone, lookupThread, resolveDoc, type PartDoc } from '@3db/model';
import type { RebuildResult } from './engine';
import { coneEnds, holeInfo } from './drawingDimensions';

/**
 * What a drawing must say in words because no view feature carries it (ADR 0282): a modelled thread (helical faces), a tapped hole whose wall does not read as a
 * plain hole (it ends on a curved face), a chamfer or fillet that came out as a free-form surface, and a long taper (neither a chamfer nor a cylinder). The
 * dimension graph counts only planes, cylinders, tori and chamfer cones, so without this list such a part is called complete with these missing.
 *
 * The text is written into the drawing as it is; it does not follow the model. `dimensionCoverage` asks for the text as it is now, so a drawing whose words are
 * out of date is reported as missing them.
 */
export interface FeatureCallout {
  feature: string;
  kind: 'thread' | 'tappedHole' | 'chamfer' | 'fillet' | 'taper';
  text: string;
  /** Faces (persistent names) whose diameter or radius dimension can carry the text; none: it is written as a note. */
  hosts: string[];
}

type V3 = [number, number, number];
const dot = (a: readonly number[], b: readonly number[]) => a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!;
const sub = (a: readonly number[], b: readonly number[]): V3 => [a[0]! - b[0]!, a[1]! - b[1]!, a[2]! - b[2]!];
const num = (x: number): string => String(Number(x.toFixed(3)));
const ANALYTIC = new Set(['plane', 'cylinder', 'cone', 'torus', 'sphere']);

interface Axis {
  origin: V3;
  dir: V3;
}

const unit = (d: V3): V3 | null => {
  const l = Math.hypot(...d);
  return l > 1e-9 ? [d[0] / l, d[1] / l, d[2] / l] : null;
};

/** The distance of a point from an axis of unit direction. */
const off = (p: readonly number[], a: Axis): number => {
  const v = sub(p, a.origin);
  const along = dot(v, a.dir);
  return Math.hypot(v[0] - along * a.dir[0], v[1] - along * a.dir[1], v[2] - along * a.dir[2]);
};

/** The axis and, for a drawn profile, the least and greatest radius of the tooth about it. Null when the thread's axis is not one of the kinds read here. */
function threadShape(f: Extract<PartDoc['features'][number], { type: 'thread' }>, sketches: RebuildResult['sketches'], topology: Topology, names: ElementNames): { axis: Axis; radii: [number, number] | null } | null {
  const s = f.sketch ? sketches.get(f.sketch) : undefined;
  const at = (p: readonly [number, number]): V3 => [0, 1, 2].map((i) => s!.frame.origin[i]! + p[0] * s!.frame.xDir[i]! + p[1] * s!.frame.yDir[i]!) as V3;
  let axis: Axis | null = null;
  const named = typeof f.axis === 'string' ? f.axis : f.axis.name;
  if (typeof f.axis !== 'string' && f.axis.kind === 'face') {
    // the cylinder the thread was put on, or what the thread left of it
    const g = topology.faces.find((_, i) => names.faces[i] === named || names.faces[i]!.startsWith(`${named}#`))?.geometry;
    const dir = g?.type === 'cylinder' ? unit(g.axis as V3) : null;
    if (g?.type === 'cylinder' && dir) axis = { origin: g.origin as V3, dir };
  } else {
    const datum = /^axis:([xyz])$/.exec(named);
    if (datum) axis = { origin: [0, 0, 0], dir: [datum[1] === 'x' ? 1 : 0, datum[1] === 'y' ? 1 : 0, datum[1] === 'z' ? 1 : 0] };
    else {
      const line = s?.solved.geometry.get(named);
      if (line?.type === 'line') {
        const a = at(line.a);
        const dir = unit(sub(at(line.b), a));
        if (dir) axis = { origin: a, dir };
      }
    }
  }
  if (!axis) return null;
  if (f.profileMode === 'standard' || !s) return { axis, radii: null };
  const points: V3[] = [];
  for (const region of s.profiles.regions)
    for (const seg of region.outer) {
      if (seg.kind === 'line') points.push(at(seg.a), at(seg.b));
      else if (seg.kind === 'arc') points.push(at(seg.from), at(seg.to));
      else return { axis, radii: null };
    }
  if (points.length === 0) return { axis, radii: null };
  const r = points.map((p) => off(p, axis!));
  return { axis, radii: [Math.min(...r), Math.max(...r)] };
}

/** The whole cylinders of the part on `axis` with one of the radii: the surface a thread sits on. */
function coaxialCylinders(topology: Topology, names: ElementNames, axis: Axis, radii: readonly number[] | null): { name: string; radius: number; convex: boolean }[] {
  return topology.faces.flatMap((face, i) => {
    const g = face.geometry;
    if (g?.type !== 'cylinder') return [];
    const dir = unit(g.axis as V3);
    if (!dir || Math.abs(dot(dir, axis.dir)) < 1 - 1e-6 || off(g.origin, axis) > 1e-4) return [];
    return !radii || radii.some((r) => Math.abs(g.radius - r) < 1e-3) ? [{ name: names.faces[i]!, radius: g.radius, convex: g.convex }] : [];
  });
}

export function featureCallouts(doc: PartDoc, topology: Topology, names: ElementNames, sketches: RebuildResult['sketches']): FeatureCallout[] {
  const resolved = resolveDoc(doc).doc;
  const out: FeatureCallout[] = [];
  const facesOf = (id: string) => names.faces.flatMap((n, i) => (n.startsWith(`${id}:`) ? [i] : []));

  for (const f of resolved.features) {
    if (f.suppressed) continue;
    const own = facesOf(f.id);
    if (own.length === 0) continue; // it made nothing that is still on the part

    if (f.type === 'thread') {
      const shape = threadShape(f, sketches, topology, names);
      const entry = f.profileMode === 'standard' && f.standardDesignation ? lookupThread(f.standardDesignation) : undefined;
      const pitch = f.pitch ? evalLength(f.pitch) : entry?.pitch;
      if (pitch === undefined) continue;
      const starts = f.starts ? evalNumber(f.starts) : 1;
      const radii = shape?.radii ?? null;
      const on = !shape
        ? []
        : radii
          ? coaxialCylinders(topology, names, shape.axis, radii)
          : entry
            ? coaxialCylinders(topology, names, shape.axis, null).filter((c) => Math.abs(2 * c.radius - entry.nominalDia) <= 2 * entry.pitch)
            : [];
      const major = radii ? 2 * radii[1] : undefined;
      const outside = entry ? (f.standardTarget ?? 'external') === 'external' : on[0]?.convex;
      const side = outside === undefined ? t('drawing.calloutThread') : t(outside ? 'drawing.calloutThreadExternal' : 'drawing.calloutThreadInternal');
      // on a surface the words go after that surface's own diameter, which is not written twice
      const size = f.standardDesignation && entry ? f.standardDesignation : on.length === 0 && major !== undefined ? `Ø${num(major)}` : '';
      const lead = starts > 1 ? t('drawing.calloutThreadStarts', { starts: num(starts), lead: num(pitch * starts), pitch: num(pitch) }) : t('drawing.calloutThreadPitch', { pitch: num(pitch) });
      const hand = t(f.hand === 'left' ? 'drawing.calloutThreadLeft' : 'drawing.calloutThreadRight');
      const text = `${side} ${size} ${lead} ${hand} ${t('drawing.calloutThreadLength', { length: num(evalLength(f.length)) })}`.replace(/ {2,}/g, ' ');
      out.push({ feature: f.id, kind: 'thread', text, hosts: on.map((c) => c.name) });
    } else if (f.type === 'hole' && f.kind === 'tapped') {
      const walls = own.filter((i) => names.faces[i]!.endsWith('.wall'));
      // a wall that reads as a hole gets the thread in its own callout
      const unread = walls.filter((i) => !holeInfo(topology, i));
      if (unread.length === 0) continue;
      const depth = f.end.type === 'blind' ? t('drawing.holeDeep', { depth: num(evalLength(f.end.depth)) }) : '';
      const size = f.size ? `${f.size}${f.toleranceClass ? ` - ${f.toleranceClass}` : ''}` : t('drawing.calloutTapUnspecified');
      out.push({ feature: f.id, kind: 'tappedHole', text: `${size} ${depth}`.trim(), hosts: unread.map((i) => names.faces[i]!) });
    } else if (f.type === 'chamfer' || f.type === 'fillet') {
      const free = own.filter((i) => !ANALYTIC.has(topology.faces[i]!.geometry?.type ?? ''));
      if (free.length === 0) continue;
      let size: string | null = null;
      if (f.type === 'fillet') size = f.radius ? `R${num(evalLength(f.radius))}` : null;
      else if (f.mode === 'angleDistance' && f.distance && f.second) {
        const angle = (evalAngle(f.second) * 180) / Math.PI;
        size = Math.abs(angle - 45) < 1e-6 ? `C${num(evalLength(f.distance))}` : `${num(evalLength(f.distance))}×${num(angle)}°`;
      } else if (f.distance) size = f.second ? `${num(evalLength(f.distance))}×${num(evalLength(f.second))}` : `C${num(evalLength(f.distance))}`;
      if (!size) size = t('drawing.calloutSizeUnknown');
      // 「<feature>:chamfer:{faceA|faceB}#1」: the faces the edge was between, a hole's wall first (its diameter is where the edge is read)
      const between = [...new Set(free.flatMap((i) => names.faces[i]!.match(/[A-Za-z0-9]+:side:[^|{}#]+/g) ?? []))];
      between.sort((a, b) => Number(b.endsWith('.wall')) - Number(a.endsWith('.wall')));
      out.push({ feature: f.id, kind: f.type, text: t('drawing.calloutEdge', { size }), hosts: between });
    }
  }

  // long tapers: a cone no chamfer callout takes (its two end diameters and its length)
  const seen = new Set<string>();
  topology.faces.forEach((face, i) => {
    if (face.geometry?.type !== 'cone') return;
    const name = names.faces[i]!;
    const maker = resolved.features.find((f) => name.startsWith(`${f.id}:`));
    if (maker && (maker.type === 'chamfer' || maker.type === 'hole' || maker.type === 'thread')) return;
    const ends = coneEnds(topology, i);
    if (ends.length !== 2) return;
    const axial = Math.abs(ends[1]!.t - ends[0]!.t);
    const radial = Math.abs(ends[1]!.radius - ends[0]!.radius);
    if (!(axial > 1e-6 && radial > 1e-6) || isChamferCone(axial, radial)) return;
    const [small, big] = [ends[0]!.radius, ends[1]!.radius].sort((a, b) => a - b) as [number, number];
    const text = t('drawing.calloutTaper', { small: num(2 * small), big: num(2 * big), length: num(axial) });
    if (seen.has(text)) return;
    seen.add(text);
    out.push({ feature: maker?.id ?? name, kind: 'taper', text, hosts: [name] });
  });
  return out;
}
