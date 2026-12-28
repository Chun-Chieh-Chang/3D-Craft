/** The colours of a film as H.264 is mostly read (ADR 0313 §4): BT.709, 16..235. Named on the frame, so the encoder takes the bytes as they are. */
export const FILM_COLOUR: VideoColorSpaceInit = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };

const KR = 0.2126, KB = 0.0722, KG = 1 - KR - KB; // ITU-R BT.709
const Y_SCALE = 219 / 255, CB_SCALE = 224 / 255 / (2 * (1 - KB)), CR_SCALE = 224 / 255 / (2 * (1 - KR));

/**
 * A picture (RGBA, opaque) as I420 in `FILM_COLOUR`: the Y of each pixel, then a Cb and a Cr for each 2 x 2 pixels, of their mean colour.
 *
 * Not left to the browser: given a canvas, Chrome on Windows codes the full range (0..255) and does not give those colours back when it plays the film
 * (a red of 147, 53, 50 comes back as 139, 44, 50); a player that ignores the mark of the range shows the contrast wrong as well.
 */
export function toFilmYuv(rgba: ArrayLike<number>, width: number, height: number): Uint8Array<ArrayBuffer> {
  if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n % 2 === 0)) throw new RangeError('A film picture needs even sides');
  if (rgba.length !== width * height * 4) throw new RangeError('The picture does not have the size said');
  const out = new Uint8Array((width * height * 3) / 2);
  const cb = width * height, cr = cb + cb / 4;
  for (let i = 0, p = 0; i < cb; i++, p += 4) out[i] = 16.5 + Y_SCALE * (KR * rgba[p]! + KG * rgba[p + 1]! + KB * rgba[p + 2]!);
  const row = width * 4;
  for (let y = 0, c = 0; y < height; y += 2) {
    for (let x = 0, p = y * row; x < width; x += 2, p += 8, c++) {
      const q = p + row;
      const r = (rgba[p]! + rgba[p + 4]! + rgba[q]! + rgba[q + 4]!) / 4;
      const g = (rgba[p + 1]! + rgba[p + 5]! + rgba[q + 1]! + rgba[q + 5]!) / 4;
      const b = (rgba[p + 2]! + rgba[p + 6]! + rgba[q + 2]! + rgba[q + 6]!) / 4;
      const luma = KR * r + KG * g + KB * b;
      out[cb + c] = 128.5 + CB_SCALE * (b - luma);
      out[cr + c] = 128.5 + CR_SCALE * (r - luma);
    }
  }
  return out;
}
