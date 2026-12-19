import { useEffect, useRef } from 'react';
import { previewExtent, rasterizePreview, type PreviewMesh } from '@3db/drawing';
import type { ViewAxes } from '@3db/model';

/**
 * The most pixels a preview is made of, past which it is coarser: fewer while the pointer moves it, so that it keeps up (about 30 ms a frame, measured on the
 * SDS-plus bit; 600 thousand take about 90), more once it is let go and stands while the exact lines are worked out.
 */
const MOVING_PIXELS = 200_000;
const STILL_PIXELS = 800_000;

/**
 * An axonometric view as it is being turned (ADR 0280), on the sheet where the view is: drawn once a frame at most. `placed` is where the view is (sheet mm),
 * `unit` the stage's pixels to a millimetre of the sheet.
 */
export function RotatePreview({ mesh, axes, placed, sheetHeight, unit, zoom, shaded, moving }: { mesh: PreviewMesh; axes: ViewAxes; placed: { at: [number, number]; scale: number }; sheetHeight: number; unit: number; zoom: number; shaded: boolean; moving: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const el = canvas.current;
      if (!el) return;
      const [w, h] = previewExtent(mesh, axes);
      let px = placed.scale * unit * zoom * (window.devicePixelRatio || 1);
      const most = moving ? MOVING_PIXELS : STILL_PIXELS;
      if (w * h * px * px > most) px = Math.sqrt(most / (w * h));
      const raster = rasterizePreview(mesh, axes, px, shaded);
      if (!raster) return;
      el.width = raster.width;
      el.height = raster.height;
      el.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(raster.rgba), raster.width, raster.height), 0, 0);
      const k = placed.scale * unit;
      const width = (raster.box.max[0] - raster.box.min[0]) * k;
      const height = (raster.box.max[1] - raster.box.min[1]) * k;
      el.style.width = `${width}px`;
      el.style.height = `${height}px`;
      el.style.left = `${placed.at[0] * unit - width / 2}px`;
      el.style.top = `${(sheetHeight - placed.at[1]) * unit - height / 2}px`;
      el.dataset.drawn = JSON.stringify(axes.dir);
    });
    return () => cancelAnimationFrame(frame);
  });
  return <canvas ref={canvas} className="drawing-rotate-preview" data-rotate-preview />;
}
