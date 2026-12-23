/**
 * `EngineTransport.readStepAssembly` (F2.8, M2): an assembly STEP file read in a native job of its own. The answer becomes the plan the WASM worker
 * gives; anything else is `null`, and WASM reads the file. The plan itself is checked against WASM in tests/native-parity/step-assembly.probe.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { setLocale } from '@3db/i18n';
import { EngineTransport, stepAssemblyPlanOf } from '../src/worker/transport';
import { FLAG_ERROR, FLAG_RESPONSE, blobOf, blobRef, decodeFrame, encodeFrame } from '../src/worker/frame';

const g = globalThis as unknown as { __TAURI_INTERNALS__?: unknown };
const FILE = new TextEncoder().encode('ISO-10303-21;');
const PART = new TextEncoder().encode('ISO-10303-21; a part');
const engine = () => new EngineTransport({ wasm: async () => undefined });

/** What the native worker answers for a file with one assembly of two components of one part. */
const RESULT = {
  prototypes: [
    { name: '夾具', children: [
      { name: '銷<1>', prototype: 1, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] },
      { name: null, prototype: 1, rotation: [0, -1, 0, 1, 0, 0, 0, 0, 1], translation: [10, 0, -2.5] },
    ] },
    { name: '銷', part: { step: blobRef(0), faceCount: 3, faceColors: ['#ff0000', null, null], color: '#00aa33' } },
  ],
  root: 0,
  nameEncoding: 'big5',
};

/** A shell whose job answers `readStepAssembly` with `result` (or `error`); returns the commands and the arguments it was sent. */
function shell(result: unknown, error: { name: string; message: string } | null = null, blobs = [PART]) {
  const sent: string[] = [];
  const args: unknown[][] = [];
  g.__TAURI_INTERNALS__ = {
    invoke: async (cmd: string, body?: unknown, options?: { headers: Record<string, string> }) => {
      sent.push(cmd === 'craft_job_call' ? `${cmd} ${options?.headers['craft-job']}` : body === undefined ? cmd : `${cmd} ${JSON.stringify(body)}`);
      if (cmd === 'craft_job_spawn') return 'job-1';
      if (cmd !== 'craft_job_call') return true;
      const frame = decodeFrame(body as Uint8Array);
      const meta = frame.metadata as Record<string, unknown>;
      const get = (k: string) => (meta instanceof Map ? meta.get(k) : meta[k]);
      expect(get('method')).toBe('readStepAssembly');
      expect(new Uint8Array(frame.blobs[0]!.bytes)).toEqual(FILE);
      args.push(get('args') as unknown[]);
      return encodeFrame({ id: get('id'), result: error ? null : result, error }, error ? [] : blobs.map((b) => blobOf(b)), FLAG_RESPONSE | (error ? FLAG_ERROR : 0)).slice().buffer;
    },
  };
  return { sent, args };
}

const ALL = ['craft_job_spawn {"kind":"readsFiles"}', 'craft_job_call job-1', 'craft_job_cancel {"job":"job-1"}'];

afterEach(() => {
  delete g.__TAURI_INTERNALS__;
  setLocale('zh-TW');
});

describe('readStepAssembly natively', () => {
  it('gives the plan of the WASM worker, the part file being the blob, and ends the job', async () => {
    const { sent } = shell(RESULT);
    const plan = await engine().readStepAssembly(FILE);
    expect(plan).toEqual({
      prototypes: [
        { name: '夾具', children: [
          { name: '銷<1>', prototype: 1, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] },
          { name: null, prototype: 1, rotation: [0, -1, 0, 1, 0, 0, 0, 0, 1], translation: [10, 0, -2.5] },
        ] },
        { name: '銷', part: { step: PART, faceCount: 3, faceColors: ['#ff0000', null, null], color: '#00aa33' } },
      ],
      root: 0,
      nameEncoding: 'big5',
    });
    expect(sent).toEqual(ALL);
  });

  it.each([['zh-TW', 'big5', '未命名{n}'], ['en', 'windows-1252', 'Unnamed {n}']] as const)('in %s, names in raw bytes are read as %s and a part without a name is %s', async (locale, legacy, unnamed) => {
    setLocale(locale);
    const { args } = shell(RESULT);
    await engine().readStepAssembly(FILE);
    expect(args[0]!.slice(1)).toEqual([legacy, unnamed]);
  });

  it('null when the file is refused, with native routing left on and the job ended', async () => {
    const { sent } = shell(null, { name: 'KernelError', message: 'not a STEP file' });
    const transport = engine();
    expect(await transport.readStepAssembly(FILE)).toBeNull();
    expect(sent).toEqual(ALL);
    expect(transport.nativeActive).toBe(true);
  });

  it('null without the desktop shell', async () => {
    expect(await engine().readStepAssembly(FILE)).toBeNull();
  });

  const broken: [string, unknown][] = [
    ['no products', { root: 0 }],
    ['a component pointing at no product', { ...RESULT, prototypes: [{ name: 'a', children: [{ name: null, prototype: 5, rotation: [1, 0, 0, 0, 1, 0, 0, 0, 1], translation: [0, 0, 0] }] }] }],
    ['a motion that is not nine numbers', { ...RESULT, prototypes: [{ name: 'a', children: [{ name: null, prototype: 0, rotation: [1, 0, 0], translation: [0, 0, 0] }] }] }],
    ['a part with no file', { ...RESULT, prototypes: [RESULT.prototypes[0], { name: 'p', part: { step: blobRef(3), faceCount: 1 } }] }],
    ['face colors that are not one a face', { ...RESULT, prototypes: [RESULT.prototypes[0], { name: 'p', part: { step: blobRef(0), faceCount: 2, faceColors: ['#ff0000'] } }] }],
    ['a color that is not #rrggbb', { ...RESULT, prototypes: [RESULT.prototypes[0], { name: 'p', part: { step: blobRef(0), faceCount: 1, color: 'red' } }] }],
    ['a product that is a part and an assembly', { ...RESULT, prototypes: [{ name: 'a', children: [], part: { step: blobRef(0), faceCount: 1 } }] }],
    ['a top that is no product', { ...RESULT, root: 2 }],
  ];
  it.each(broken)('null for an answer with %s: WASM reads the file', async (_, result) => {
    shell(result);
    expect(await engine().readStepAssembly(FILE)).toBeNull();
  });

  it('the checks are the converter’s own: each broken answer throws, the good one does not', () => {
    expect(() => stepAssemblyPlanOf({ result: RESULT, blobs: [PART] })).not.toThrow();
    for (const [what, result] of broken) expect(() => stepAssemblyPlanOf({ result, blobs: [PART] }), what).toThrow(/readStepAssembly answer/);
  });
});
