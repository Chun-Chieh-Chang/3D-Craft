import type { ViewFeature } from '@3db/model';

type P = [number, number];

/** A place on an element a leader can point at (view coordinates, full size), and which way out from there its text goes. */
export interface NoteSpot {
  on: P;
  out: P;
}

/** How long (mm on the sheet) a leader is tried, the shortest first. */
export const NOTE_REACHES = [14, 22, 32, 44, 58] as const;

/** Where a leader can go on an element of a view whose lines are in `box`, the best first (ADR 0256, ADR 0290). Empty for an element with no such place. */
export function noteSpots(feature: ViewFeature, box: { min: readonly number[]; max: readonly number[] } | null | undefined): NoteSpot[] {
  const mid: P = box ? [(box.min[0]! + box.max[0]!) / 2, (box.min[1]! + box.max[1]!) / 2] : [0, 0];
  const halfW = box ? (box.max[0]! - box.min[0]!) / 2 : 0;
  const halfH = box ? (box.max[1]! - box.min[1]!) / 2 : 0;
  const spots: NoteSpot[] = [];
  const ways = (base: P): P[] => [base, [base[0] + base[1] * 0.7, base[1] - base[0] * 0.7], [base[0] - base[1] * 0.7, base[1] + base[0] * 0.7]];
  if (feature.type === 'plane') {
    const sgn = Math.sign(feature.coord - (feature.axis === 'x' ? mid[0] : mid[1])) || 1;
    for (const t of [0.3, 0.5, 0.7, 0.15, 0.85]) {
      const on: [number, number] = feature.axis === 'x' ? [feature.coord, mid[1] - halfH + 2 * halfH * t] : [mid[0] - halfW + 2 * halfW * t, feature.coord];
      for (const out of ways(feature.axis === 'x' ? [sgn, 0.6] : [0.6, sgn])) spots.push({ on, out });
    }
  } else if (feature.type === 'circle') {
    for (const deg of [feature.outward, 45, 135, 225, 315]) {
      const th = (deg * Math.PI) / 180;
      spots.push({ on: [feature.centre[0] + feature.radius * Math.cos(th), feature.centre[1] + feature.radius * Math.sin(th)], out: [Math.cos(th), Math.sin(th)] });
    }
  } else if (feature.type === 'torus' || feature.type === 'slant') {
    const on: [number, number] = [feature.at[0], feature.at[1]];
    for (const out of ways([Math.sign(on[0] - mid[0]) || 1, Math.sign(on[1] - mid[1]) || 1])) spots.push({ on, out });
  } else if (feature.type === 'axis') {
    const dx = feature.to[0] - feature.from[0];
    const dy = feature.to[1] - feature.from[1];
    const len = Math.hypot(dx, dy) || 1;
    const u: P = [dx / len, dy / len];
    const n: P = [-u[1], u[0]];
    // a cone's radius is the mean of its ends': only half way along is it where the outline is
    const along3 = feature.cone ? [0.5] : [0.5, 0.25, 0.75];
    // the side seen as up first; straight up only for an axis lying flat, or the leader of a standing one would point past its end (ADR 0309)
    const up: P = n[1] > 1e-9 || (Math.abs(n[1]) <= 1e-9 && n[0] > 0) ? n : [-n[0], -n[1]];
    for (const t of along3) {
      const on: P = [feature.from[0] + dx * t + up[0] * feature.radius, feature.from[1] + dy * t + up[1] * feature.radius];
      for (const out of ways([up[0] + 0.6 * up[1], up[1] - 0.6 * up[0]])) spots.push({ on, out });
    }
    // then either side of the axis, the leader slanting either way along it (ADR 0290): a part lying flat has its rows of dimensions above or below it, and the
    // side the first spots are on can be the one taken
    for (const side of [1, -1])
      for (const along of [0.6, -0.6])
        for (const t of along3) {
          const on: [number, number] = [feature.from[0] + dx * t + n[0] * side * feature.radius, feature.from[1] + dy * t + n[1] * side * feature.radius];
          spots.push({ on, out: [n[0] * side + u[0] * along, n[1] * side + u[1] * along] });
        }
  }
  return spots;
}

/** Where the text of a note goes: `reach` mm on the sheet out from its spot, in view coordinates. */
export function noteAway({ on, out }: NoteSpot, reach: number, scale: number): P {
  const n = Math.hypot(out[0], out[1]) || 1;
  return [on[0] + (out[0] / n) * (reach / scale), on[1] + (out[1] / n) * (reach / scale)];
}
