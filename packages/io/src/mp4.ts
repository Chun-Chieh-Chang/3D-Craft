/**
 * Writes an MP4 file with one H.264 track of a constant frame rate (ISO/IEC 14496-12 and -15), from frames that are already encoded (ADR 0313). The index comes
 * before the pictures, so a player can start without reading the whole file. Everything is in memory: a motion study's film is short.
 */
export interface Mp4Sample {
  /** One picture as the encoder gives it for AVC: units with their length in front, not start codes. */
  data: Uint8Array;
  /** It can be shown without the ones before it. */
  key: boolean;
}
export interface Mp4Track {
  width: number;
  height: number;
  /** Pictures per second, a whole number. */
  fps: number;
  /** The decoder's configuration (the content of the avcC box). */
  avcC: Uint8Array;
  /** How the colours are coded (ISO/IEC 23091-2 numbers); left out, a player assumes. */
  colour?: { primaries: number; transfer: number; matrix: number; fullRange: boolean };
  /** In the order they are shown, which is the order they are decoded in. */
  samples: readonly Mp4Sample[];
}

const bytes = (...parts: (number | Uint8Array)[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce<number>((n, p) => n + (typeof p === 'number' ? 1 : p.length), 0));
  let at = 0;
  for (const p of parts) if (typeof p === 'number') out[at++] = p; else { out.set(p, at); at += p.length; }
  return out;
};
const u16 = (...v: number[]) => bytes(...v.flatMap((x) => [(x >>> 8) & 255, x & 255]));
const u32 = (...v: number[]) => bytes(...v.flatMap((x) => [(x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255]));
const ascii = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const box = (type: string, ...content: Uint8Array[]) => { const c = bytes(...content); return bytes(u32(c.length + 8), ascii(type), c); };
/** A box with a version (0) and flags in front. */
const full = (type: string, flags: number, ...content: Uint8Array[]) => box(type, u32(flags), ...content);
const MATRIX = u32(0x10000, 0, 0, 0, 0x10000, 0, 0, 0, 0x40000000);
/** Ticks in one picture: the time scale is a whole number of them a second, so no rate is rounded. */
const TICKS = 512;

export function writeMp4(track: Mp4Track): Uint8Array<ArrayBuffer> {
  const { width, height, fps, avcC, samples } = track;
  for (const n of [width, height, fps]) if (!Number.isInteger(n) || n <= 0 || n > 0xffff) throw new RangeError(`Invalid video size or frame rate: ${width} x ${height}, ${fps}`);
  if (samples.length === 0 || !samples[0]!.key) throw new Error('A video begins with a key frame');
  if (avcC.length < 7 || avcC[0] !== 1) throw new Error('The H.264 decoder configuration is missing');
  const scale = fps * TICKS, duration = samples.length * TICKS;
  const length = samples.reduce((n, s) => n + s.data.length, 0);
  if (length > 0xf0000000 || duration > 0xffffffff) throw new RangeError('The video is too long for one MP4 file');

  const colour = track.colour ? [box('colr', ascii('nclx'), u16(track.colour.primaries, track.colour.transfer, track.colour.matrix), bytes(track.colour.fullRange ? 0x80 : 0))] : [];
  const avc1 = box('avc1', u32(0), u16(0, 1), u32(0, 0, 0, 0), u16(width, height), u32(0x480000, 0x480000, 0), u16(1), new Uint8Array(32), u16(24, 0xffff), box('avcC', avcC), ...colour);
  const keys = samples.flatMap((s, i) => (s.key ? [i + 1] : []));
  const ftyp = box('ftyp', ascii('isom'), u32(512), ascii('isomiso2avc1mp41'));
  const moov = (offset: number) => box('moov',
    full('mvhd', 0, u32(0, 0, scale, duration, 0x10000), u16(0x100, 0), u32(0, 0), MATRIX, u32(0, 0, 0, 0, 0, 0, 2)),
    box('trak',
      full('tkhd', 3, u32(0, 0, 1, 0, duration, 0, 0), u16(0, 0, 0, 0), MATRIX, u32(width * 0x10000, height * 0x10000)),
      box('mdia',
        full('mdhd', 0, u32(0, 0, scale, duration), u16(0x55c4, 0)),
        full('hdlr', 0, u32(0), ascii('vide'), u32(0, 0, 0), ascii('VideoHandler\0')),
        box('minf',
          full('vmhd', 1, u16(0, 0, 0, 0)),
          box('dinf', full('dref', 0, u32(1), full('url ', 1))),
          box('stbl',
            full('stsd', 0, u32(1), avc1),
            full('stts', 0, u32(1, samples.length, TICKS)),
            full('stss', 0, u32(keys.length, ...keys)),
            full('stsc', 0, u32(1, 1, samples.length, 1)),
            full('stsz', 0, u32(0, samples.length, ...samples.map((s) => s.data.length))),
            full('stco', 0, u32(1, offset)))))));
  const head = ftyp.length + moov(0).length + 8; // the index is as long whatever offset it holds
  return bytes(ftyp, moov(head), u32(length + 8), ascii('mdat'), ...samples.map((s) => s.data));
}
