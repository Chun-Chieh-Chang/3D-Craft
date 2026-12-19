import type { ViewFeature } from '@3db/model';

/**
 * Bolt circles (ADR 0279): equal holes, equally spaced all the way round one circle, as a view sees them end-on. One pitch circle diameter (PCD), the number of
 * holes and their diameter then fix every one of them, so a drawing writes those three instead of each hole's coordinates (ISO 129-1 §8.4, equally spaced
 * features). The centre cross and centre line of the circle (`centreItems`), the PCD dimension and the coverage rule all read the same groups from here.
 */
export interface BoltCircle {
  /** The middle of the pitch circle, in the view's coordinates (full size). */
  centre: [number, number];
  /** Its radius: half the PCD. */
  radius: number;
  /** The radius of the holes. */
  hole: number;
  /** One entry per hole: its centre and the names of the view features drawn there (a hole is often two circles, one at each end). */
  members: { centre: [number, number]; names: string[] }[];
  /**
   * Whether one of the holes lies on a centre line through the middle (straight to the right, left, up or down of it): ISO 129-1 then takes the angle of
   * the pattern as given; otherwise an angle dimension would have to say where it starts.
   */
  onCentreLine: boolean;
}

/** How close two centres are to count as one place (mm, full size): the tolerance the centre marks already use. */
const SAME = 1e-2;

/**
 * The bolt circles of a view. Each group of equal holes is tried around the middle of every other whole circle of the view (a flange's bore, a boss) and around
 * its own mean, so that two equal patterns side by side (two flanges seen end-on) are found one by one rather than refused as one. A group of four needs a
 * concentric circle: four holes alone are just as well the corners of a square plate.
 */
export function boltCircles(features: readonly ViewFeature[]): BoltCircle[] {
  const holes = new Map<number, { centre: [number, number]; names: string[] }[]>();
  const others: [number, number][] = [];
  for (const f of features) {
    if ((f.type !== 'circle' || !f.full) && f.type !== 'centre') continue;
    if (f.type === 'circle' && !f.convex) {
      const key = Math.round(f.radius * 1e3);
      const list = holes.get(key) ?? [];
      const at = list.find((h) => Math.hypot(h.centre[0] - f.centre[0], h.centre[1] - f.centre[1]) <= SAME);
      if (at) {
        if (!at.names.includes(f.ref.name)) at.names.push(f.ref.name);
      } else list.push({ centre: [f.centre[0], f.centre[1]], names: [f.ref.name] });
      holes.set(key, list);
    }
    if (!others.some((c) => Math.hypot(c[0] - f.centre[0], c[1] - f.centre[1]) <= SAME)) others.push([f.centre[0], f.centre[1]]);
  }
  const out: BoltCircle[] = [];
  for (const [key, group] of holes) {
    if (group.length < 3) continue;
    const mean: [number, number] = [group.reduce((s, h) => s + h.centre[0], 0) / group.length, group.reduce((s, h) => s + h.centre[1], 0) / group.length];
    // a centre that is not itself one of the holes of this group
    const candidates = [...others.filter((c) => !group.some((h) => Math.hypot(h.centre[0] - c[0], h.centre[1] - c[1]) <= SAME)), mean];
    for (const c of candidates) {
      const concentric = others.some((o) => Math.hypot(o[0] - c[0], o[1] - c[1]) <= SAME);
      const rings: { radius: number; members: typeof group }[] = [];
      for (const h of group) {
        const d = Math.hypot(h.centre[0] - c[0], h.centre[1] - c[1]);
        const ring = rings.find((r) => Math.abs(r.radius - d) <= SAME * Math.max(1, r.radius));
        if (ring) ring.members.push(h);
        else rings.push({ radius: d, members: [h] });
      }
      for (const ring of rings) {
        const n = ring.members.length;
        if (n < 3 || ring.radius < 2 || (n === 4 && !concentric)) continue;
        const radius = ring.members.reduce((s, h) => s + Math.hypot(h.centre[0] - c[0], h.centre[1] - c[1]), 0) / n;
        const angles = ring.members.map((h) => {
          const a = Math.atan2(h.centre[1] - c[1], h.centre[0] - c[0]);
          return a < 0 ? a + 2 * Math.PI : a;
        }).sort((a, b) => a - b);
        const step = (2 * Math.PI) / n;
        const equal = angles.every((a, i) => Math.abs((i + 1 < n ? angles[i + 1]! : angles[0]! + 2 * Math.PI) - a - step) <= 0.01);
        if (!equal) continue;
        if (out.some((b) => Math.hypot(b.centre[0] - c[0], b.centre[1] - c[1]) <= SAME && Math.abs(b.radius - radius) <= SAME && Math.abs(b.hole - key / 1e3) <= 1e-3)) continue;
        const onCentreLine = ring.members.some((h) => Math.abs(h.centre[0] - c[0]) <= SAME * 1e-2 || Math.abs(h.centre[1] - c[1]) <= SAME * 1e-2);
        out.push({ centre: [c[0], c[1]], radius, hole: key / 1e3, members: ring.members.map((h) => ({ centre: h.centre, names: [...h.names] })), onCentreLine });
      }
    }
  }
  return out;
}

/** The bolt circle a hole (by the name of one of its view features) belongs to, or null. */
export function boltCircleOf(features: readonly ViewFeature[], name: string): BoltCircle | null {
  return boltCircles(features).find((b) => b.members.some((m) => m.names.includes(name))) ?? null;
}
