/** Choosing the PDF font of a drawing: a font that cannot be loaded is refused and said, and a slow download does not undo a later choice. */
import { afterEach, expect, it, vi } from 'vitest';
import { createEmptyDrawing, page } from '@3db/model';
import type { TrueTypeFont } from '@3db/drawing';
import { t } from '@3db/i18n';
import { fontManager } from '../../apps/web/src/fonts/fontManager';
import { DrawingStore, type DrawingHost } from '../../apps/web/src/state/drawing';

afterEach(() => vi.restoreAllMocks());

const fontNamed = (name: string) => ({ name, embeddable: true }) as TrueTypeFont;

function open() {
  const notices: { text: string; kind: string | undefined }[] = [];
  const host: DrawingHost = {
    api: {} as DrawingHost['api'],
    changed: () => {},
    notify: (text, kind) => void notices.push({ text, kind }),
    projectFolder: async () => null,
  };
  const store = new DrawingStore(host, { doc: createEmptyDrawing(), handle: null, fileName: null, folder: '', untitled: '圖', project: null });
  const now = () => ({ shown: store.getState().pdfFont, saved: page(store.getState().doc).sheet.pdfFont, used: (store as unknown as { font: TrueTypeFont | null }).font?.name });
  return { store, notices, now };
}

it('refuses a font that cannot be loaded: an error, and the sheet and the PDF keep the font they had', async () => {
  vi.spyOn(fontManager, 'resolveFont').mockImplementation(async (id) => (id === 'fangsong' ? null : fontNamed(id)));
  const { store, notices, now } = open();
  await store.selectPdfFont('kai');
  expect(now()).toEqual({ shown: 'kai', saved: 'kai', used: 'kai' });
  expect(notices).toEqual([{ text: t('drawing.fontChosen', { name: t('drawingUi.fontPreset.kai') }), kind: undefined }]);

  notices.length = 0;
  await store.selectPdfFont('fangsong');
  expect(now()).toEqual({ shown: 'kai', saved: 'kai', used: 'kai' });
  expect(notices).toEqual([{ text: t('drawing.fontUnavailable', { name: t('drawingUi.fontPreset.fangsong') }), kind: 'error' }]);
});

it('keeps the later choice when the font chosen first arrives last', async () => {
  let kaiArrives!: (f: TrueTypeFont) => void;
  vi.spyOn(fontManager, 'resolveFont').mockImplementation((id) => (id === 'kai' ? new Promise((r) => (kaiArrives = r)) : Promise.resolve(fontNamed(id))));
  const { store, notices, now } = open();
  const slow = store.selectPdfFont('kai');
  await store.selectPdfFont('serif');
  kaiArrives(fontNamed('kai'));
  await slow;
  expect(now()).toEqual({ shown: 'serif', saved: 'serif', used: 'serif' });
  expect(notices).toHaveLength(1);
});
