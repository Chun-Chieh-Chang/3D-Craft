/**
 * What can be picked on a reference mesh (ADR 0268), worked out away from the page: a mesh of a million triangles takes some seconds (its flat regions,
 * their outlines, their circles), which on the page would stop the view. It answers with the picks and the region of each triangle, sent, not copied.
 */
import { meshPicks, meshRegions } from '@3db/model';

self.onmessage = (e: MessageEvent<{ id: number; positions: Float32Array; indices: Uint32Array }>) => {
  const { id, positions, indices } = e.data;
  try {
    const picks = meshPicks(positions, indices);
    const regionOf = meshRegions(positions, indices).regionOf;
    const data = { ...picks, regionOf };
    (self as unknown as Worker).postMessage({ id, data }, [picks.corners.buffer, picks.centres.buffer, picks.middles.buffer, picks.outline.buffer, picks.outlineCircle.buffer, regionOf.buffer]);
  } catch (error) {
    (self as unknown as Worker).postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
