import { flushSync } from 'react-dom';
import { t } from '@3db/i18n';
import { safeFileName, writeMp4, type Mp4Sample, type Mp4Track } from '@3db/io';
import { download } from '../files';
import { store } from '../state/store';
import { FILM_COLOUR, toFilmYuv } from './filmColour';
import { filmFrames } from './frames';

export interface FilmOptions { width: number; height: number; fps: number; seconds: number }

/** H.264 High at the lowest level that holds the size and rate (ITU-T H.264 table A-1): 3.1, 3.2, 4 and 4.2. */
export const filmCodec = (height: number, fps: number): string => `avc1.6400${height <= 720 ? (fps <= 30 ? '1f' : '20') : fps <= 30 ? '28' : '2a'}`;

const PRIMARIES: Record<string, number> = { bt709: 1, bt470bg: 5, smpte170m: 6 };
const TRANSFER: Record<string, number> = { bt709: 1, smpte170m: 6, 'iec61966-2-1': 13 };
const MATRIX: Record<string, number> = { rgb: 0, bt709: 1, bt470bg: 5, smpte170m: 6 };
function colourOf(c: VideoColorSpaceInit | undefined): Mp4Track['colour'] {
  const [primaries, transfer, matrix] = [PRIMARIES[c?.primaries ?? ''], TRANSFER[c?.transfer ?? ''], MATRIX[c?.matrix ?? '']];
  return primaries === undefined || transfer === undefined || matrix === undefined ? undefined : { primaries, transfer, matrix, fullRange: !!c?.fullRange };
}

/** Lets the page go on (a press on 「取消」, a repaint). Not a timer: those are slowed to one a second in a tab that is not in front. */
const breathe = () => new Promise<void>((resolve) => { const c = new MessageChannel(); c.port1.onmessage = () => { c.port1.close(); resolve(); }; c.port2.postMessage(0); });

let jobs = 0;
/**
 * 「輸出影片」 (ADR 0313): the solved frames of the open motion study as an MP4. Each picture is drawn for itself at the size asked for, from the view the
 * graphics area had at the start, and given to the encoder; nothing is recorded while it plays, so a heavy assembly takes longer but loses no picture.
 */
export async function exportMotionFilm({ width, height, fps, seconds }: FilmOptions): Promise<void> {
  const assembly = store.assembly, viewer = store.viewer, start = store.getState().asm?.motion, run = start?.run;
  if (!assembly || !viewer || !start || start.video || run?.status !== 'done' || !run.result || run.result.frames.length < 2) return;
  const fail = (why: string) => store.notify(t('export.failed', { what: t('motion.filmWhat'), why }), 'error');
  const result = run.result, shown = run.frame, job = ++jobs;
  const frames = filmFrames(result.frames.map((f) => f.value), seconds, fps, start.pingPong);
  const file = `${safeFileName(`${store.documentName()}-${start.name}`)}.mp4`;
  const config: VideoEncoderConfig = { codec: filmCodec(height, fps), width, height, framerate: fps, bitrate: Math.round(width * height * fps * 0.12), avc: { format: 'avc' } };
  const now = () => (store.assembly === assembly ? (store.getState().asm?.motion ?? null) : null);
  /** Still this film, of the frames it began with: not cancelled, the study not closed, changed or run again. */
  const live = () => { const m = store.viewer === viewer ? now() : null; return m?.video?.job === job && m.run?.status === 'done' && m.run.result === result; };
  assembly.pauseMotion();
  assembly.setMotionFilm({ job, done: 0, total: frames.length });
  let encoder: VideoEncoder | null = null;
  try {
    if (typeof VideoEncoder === 'undefined' || !(await VideoEncoder.isConfigSupported(config).catch(() => null))?.supported) throw new Error(t('motion.filmUnsupported', { size: `${width}×${height}`, fps }));
    const samples: Mp4Sample[] = [];
    let avcC: Uint8Array | null = null, colour: Mp4Track['colour'], broken: Error | null = null, newest = -1;
    encoder = new VideoEncoder({
      output: (chunk, meta) => {
        const d = meta?.decoderConfig;
        if (d?.description && !avcC) {
          const b = d.description;
          avcC = (ArrayBuffer.isView(b) ? new Uint8Array(b.buffer, b.byteOffset, b.byteLength) : new Uint8Array(b)).slice();
          colour = colourOf(d.colorSpace);
        }
        // the file says no order of its own: pictures that come out of order would be shown so
        if (chunk.timestamp <= newest) broken = new Error(t('motion.filmOrder'));
        newest = chunk.timestamp;
        const data = new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        samples.push({ data, key: chunk.type === 'key' });
      },
      error: (e) => { broken = e; },
    });
    encoder.configure(config);
    const shoot = viewer.film(width, height);
    const flat = new OffscreenCanvas(width, height).getContext('2d', { alpha: false, willReadFrequently: true });
    if (!flat) throw new Error(t('motion.filmUnsupported', { size: `${width}×${height}`, fps }));
    for (let i = 0; i < frames.length; i++) {
      while (encoder.encodeQueueSize > 4 && !broken && live()) await breathe();
      await breathe();
      if (broken) throw broken;
      if (!live()) return void store.notify(t('motion.filmStopped'));
      // the pose goes to the view through the page (what is hidden, coloured or in contact is decided there); this has it all done when it returns
      flushSync(() => assembly.setMotionFilm({ job, done: i, total: frames.length }, frames[i]!));
      shoot((canvas) => flat.drawImage(canvas, 0, 0));
      const yuv = toFilmYuv(flat.getImageData(0, 0, width, height).data, width, height);
      const picture = new VideoFrame(yuv, { format: 'I420', codedWidth: width, codedHeight: height, colorSpace: FILM_COLOUR, timestamp: Math.round((i * 1e6) / fps), duration: Math.round(1e6 / fps) });
      try { encoder.encode(picture, { keyFrame: i % fps === 0 }); } finally { picture.close(); }
    }
    await encoder.flush();
    if (broken) throw broken;
    if (!live()) return void store.notify(t('motion.filmStopped'));
    if (!avcC || samples.length !== frames.length) throw new Error(t('motion.filmMissing', { n: samples.length, total: frames.length }));
    download(file, writeMp4({ width, height, fps, avcC, samples, ...(colour ? { colour } : {}) }), 'video/mp4');
    store.notify(t('export.done', { file }));
  } catch (e) {
    fail(e instanceof Error ? e.message : String(e));
  } finally {
    if (encoder && encoder.state !== 'closed') encoder.close();
    // the timeline goes back to where it was, unless what is there now is something else
    if (now()?.video?.job === job) assembly.setMotionFilm(null, live() ? shown : undefined);
    else if (now()?.run?.result === result && !now()?.video) assembly.setMotionFrame(shown);
  }
}
