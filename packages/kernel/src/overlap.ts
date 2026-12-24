/** Whether lines of a view lie on other lines of it (the hidden-line projection leaves out a hidden line that lies wholly on a visible one). */

/** The distance from a point to a polyline (x, y, x, y …). */
function distanceToPolyline(x: number, y: number, line: readonly number[]): number {
  let best = Infinity;
  for (let i = 0; i + 3 < line.length; i += 2) {
    const ax = line[i]!;
    const ay = line[i + 1]!;
    const dx = line[i + 2]! - ax;
    const dy = line[i + 3]! - ay;
    const len2 = dx * dx + dy * dy;
    const s = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2)) : 0;
    best = Math.min(best, Math.hypot(x - (ax + s * dx), y - (ay + s * dy)));
  }
  return best;
}

/**
 * The question whether a polyline lies wholly on `others` (within `eps`, more than 0): its points, and the middle of each of its pieces, are on one of them.
 * The box of each of the others is worked out once and looked at first: an assembly has thousands of lines, and nearly all are far from any one point.
 */
export function lyingOn(others: readonly (readonly number[])[], eps: number): (line: readonly number[]) => boolean {
  // twice `eps` round each line: a point within `eps` of it is in the box whatever the rounding, so the boxes never change an answer
  const margin = 2 * eps;
  const boxes = new Float64Array(others.length * 4);
  others.forEach((o, k) => {
    let x0 = Infinity;
    let y0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    for (let i = 0; i + 1 < o.length; i += 2) {
      const x = o[i]!;
      const y = o[i + 1]!;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
    boxes[k * 4] = x0 - margin;
    boxes[k * 4 + 1] = y0 - margin;
    boxes[k * 4 + 2] = x1 + margin;
    boxes[k * 4 + 3] = y1 + margin;
  });
  const covered = (x: number, y: number): boolean => {
    for (let k = 0, b = 0; k < others.length; k++, b += 4) {
      if (x >= boxes[b]! && y >= boxes[b + 1]! && x <= boxes[b + 2]! && y <= boxes[b + 3]! && distanceToPolyline(x, y, others[k]!) <= eps) return true;
    }
    return false;
  };
  return (line) => {
    for (let i = 0; i < line.length; i += 2) {
      if (!covered(line[i]!, line[i + 1]!)) return false;
      if (i + 3 < line.length && !covered((line[i]! + line[i + 2]!) / 2, (line[i + 1]! + line[i + 3]!) / 2)) return false;
    }
    return true;
  };
}
