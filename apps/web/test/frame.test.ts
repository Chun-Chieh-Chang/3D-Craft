import { describe, expect, it } from 'vitest';
import {
  asBlobRef,
  blobOf,
  packBlobs,
  unpackBlobs,
  blobRef,
  decodeFrame,
  DType,
  encodeFrame,
  FLAG_RESPONSE,
  frameToHex,
  MAP_KEY,
  UNDEFINED_KEY,
} from '../src/worker/frame';

/**
 * These vectors are emitted by `cargo run -p craft-protocol --example golden` from the Rust codec.
 * Decoding them here proves the TypeScript reader matches the Rust writer byte-for-byte; encoding
 * the same structures and comparing hex proves the reverse direction.
 *
 * Type-restore rules (roadmap §1.2, 2026-12-20): a JS `Map` is the tagged `{"$map": [[k, v], ...]}`
 * form, an explicit `undefined` is `{"$undefined": true}`; plain objects stay plain maps.
 */
const VECTOR1 =
  '3344434601000100360000000100000060000000000000000800000000000000060000000000000082a66d6574686f64a96563686f426c6f6273a6706172616d7382a9706f736974696f6e7381a4246d61709192a524626c6f6200a16e0700000000c03f000010c0';
const VECTOR2 =
  '3344434601000000190000000000000082a26f6bc3a36d617081a4246d61709292a1610192a162a17a00000000000000';
const VECTOR3 =
  '33444346010000006e000000000000008aa17581aa24756e646566696e6564c3a16ec0a36e616ecb7ff8000000000000a3696e66cb7ff0000000000000a166cb3ff8000000000000a16903a36e6567fba8656d7074794d617081a4246d617090a8656d7074794f626a80a3617272930181aa24756e646566696e6564c3030000';

const fromHex = (hex: string): Uint8Array => new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));

describe('CraftFrame cross-language golden vectors', () => {
  it('decodes the Rust-authored vector: plain objects stay objects, a Map is restored, F32 data intact', () => {
    const frame = decodeFrame(fromHex(VECTOR1));
    expect(frame.version).toBe(1);
    expect(frame.flags & FLAG_RESPONSE).toBe(FLAG_RESPONSE);
    const meta = frame.metadata as Record<string, unknown>;
    expect(meta).not.toBeInstanceOf(Map);
    expect(meta.constructor).toBe(Object);
    expect(meta.method).toBe('echoBlobs');
    const params = meta.params as Record<string, unknown>;
    expect(params).not.toBeInstanceOf(Map);
    expect(params.n).toBe(7);
    const positions = params.positions as Map<string, number>;
    expect(positions).toBeInstanceOf(Map);
    expect(asBlobRef(positions)).toBe(0);
    expect(frame.blobs).toHaveLength(1);
    expect(frame.blobs[0]!.dtype).toBe(DType.F32);
    expect(Array.from(frame.blobs[0]!.view as Float32Array)).toEqual([1.5, -2.25]);
  });

  it('re-encodes vector 1 to the identical bytes', () => {
    const metadata = {
      method: 'echoBlobs',
      params: { positions: blobRef(0), n: 7 },
    };
    const f32 = new Float32Array([1.5, -2.25]);
    const bytes = encodeFrame(metadata, [blobOf(f32)], FLAG_RESPONSE);
    expect(frameToHex(bytes)).toBe(VECTOR1);
  });

  it('decodes and re-encodes vector 2 (a real Map next to a plain object, empty blobs)', () => {
    const frame = decodeFrame(fromHex(VECTOR2));
    const meta = frame.metadata as Record<string, unknown>;
    expect(meta).not.toBeInstanceOf(Map);
    expect(meta.ok).toBe(true);
    const inner = meta.map as Map<string, unknown>;
    expect(inner).toBeInstanceOf(Map);
    expect([...inner.entries()]).toEqual([['a', 1], ['b', 'z']]);
    const metadata = { ok: true, map: new Map<string, unknown>([['a', 1], ['b', 'z']]) };
    expect(frameToHex(encodeFrame(metadata, []))).toBe(VECTOR2);
  });

  it('round-trips the value domain: undefined, null, NaN, Infinity, int vs float, empty containers', () => {
    const metadata = {
      u: undefined,
      n: null,
      nan: Number.NaN,
      inf: Number.POSITIVE_INFINITY,
      f: 1.5,
      i: 3,
      neg: -5,
      emptyMap: new Map<string, unknown>(),
      emptyObj: {},
      arr: [1, undefined, 3],
    };
    const frame = decodeFrame(fromHex(VECTOR3));
    const meta = frame.metadata as Record<string, unknown>;
    expect('u' in meta).toBe(true);
    expect(meta.u).toBeUndefined();
    expect(meta.n).toBeNull();
    expect(Number.isNaN(meta.nan)).toBe(true);
    expect(meta.inf).toBe(Number.POSITIVE_INFINITY);
    expect(meta.f).toBe(1.5);
    expect(meta.i).toBe(3);
    expect(meta.neg).toBe(-5);
    expect(meta.emptyMap).toBeInstanceOf(Map);
    expect((meta.emptyMap as Map<string, unknown>).size).toBe(0);
    expect(meta.emptyObj).not.toBeInstanceOf(Map);
    expect(Object.keys(meta.emptyObj as object)).toHaveLength(0);
    expect(meta.arr).toEqual([1, undefined, 3]);
    expect(frameToHex(encodeFrame(metadata, []))).toBe(VECTOR3);
  });

  it('keeps plain objects and Maps apart in a round trip, nested and in arrays', () => {
    const metadata = {
      plain: { a: 1, nested: { b: 2 } },
      real: new Map<string, unknown>([['x', { inside: 1 }]]),
      list: [{ p: 1 }, new Map([['k', 'v']])],
      missing: undefined,
    };
    const frame = decodeFrame(encodeFrame(metadata, []));
    const meta = frame.metadata as typeof metadata;
    expect(meta.plain).not.toBeInstanceOf(Map);
    expect(meta.plain.nested).toEqual({ b: 2 });
    expect(meta.real).toBeInstanceOf(Map);
    expect(meta.real.get('x')).toEqual({ inside: 1 });
    expect((meta.real.get('x') as object)).not.toBeInstanceOf(Map);
    expect(meta.list[0]).not.toBeInstanceOf(Map);
    expect(meta.list[1]).toBeInstanceOf(Map);
    expect((meta.list[1] as Map<string, string>).get('k')).toBe('v');
    expect('missing' in meta).toBe(true);
    expect(meta.missing).toBeUndefined();
    // The reserved tag keys are what carries the distinction on the wire.
    expect(MAP_KEY).toBe('$map');
    expect(UNDEFINED_KEY).toBe('$undefined');
  });

  it('asBlobRef reads both a Map and a plain {$blob} object, and refuses anything else', () => {
    expect(asBlobRef(new Map([['$blob', 2]]))).toBe(2);
    expect(asBlobRef({ $blob: 3 })).toBe(3);
    expect(asBlobRef({ $blob: -1 })).toBeNull();
    expect(asBlobRef({ $blob: 1, extra: true })).toBeNull();
    expect(asBlobRef([1])).toBeNull();
    expect(asBlobRef('$blob')).toBeNull();
    expect(asBlobRef(null)).toBeNull();
  });
});

describe('CraftFrame zero-copy round-trip', () => {
  it('round-trips all six MeshData TypedArrays bitwise with a 100k-triangle payload', () => {
    const triangles = 100_000;
    const vertices = triangles * 3;
    const positions = new Float32Array(vertices * 3);
    for (let i = 0; i < positions.length; i++) positions[i] = i * 0.125 - 7.5;
    const normals = new Float32Array(vertices * 3);
    for (let i = 0; i < normals.length; i++) normals[i] = Math.sin(i) * 0.5;
    const indices = new Uint32Array(vertices);
    for (let i = 0; i < indices.length; i++) indices[i] = i;
    const faceRanges = new Int32Array([0, triangles, triangles, triangles * 2]);
    const edgePoints = new Float32Array([0, 0, 0, 1, 2, 3]);
    const edgeRanges = new Int32Array([0, 1, 1, 2]);

    const arrays = [positions, normals, indices, faceRanges, edgePoints, edgeRanges];
    const blobs = arrays.map(blobOf);
    const metadata = new Map<string, unknown>([
      ['positions', blobRef(0)],
      ['normals', blobRef(1)],
      ['indices', blobRef(2)],
      ['faceRanges', blobRef(3)],
      ['edgePoints', blobRef(4)],
      ['edgeRanges', blobRef(5)],
    ]);
    const encoded = encodeFrame(metadata, blobs, FLAG_RESPONSE);
    const decoded = decodeFrame(encoded);

    expect(decoded.metadata).toBeInstanceOf(Map);
    expect(decoded.blobs).toHaveLength(6);
    expect(decoded.blobs.map((b) => b.dtype)).toEqual([
      DType.F32, DType.F32, DType.U32, DType.I32, DType.F32, DType.I32,
    ]);
    // Bitwise-identical typed arrays (via the raw bytes).
    arrays.forEach((arr, i) => {
      expect(new Uint8Array(decoded.blobs[i]!.bytes)).toEqual(new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength));
    });
    // Zero-copy: the view points into the frame buffer at the blob's offset.
    const view = decoded.blobs[0]!.view as Float32Array;
    expect(view.buffer).toBe(encoded.buffer);
    expect(view.byteOffset).toBe(decoded.blobs[0]!.bytes.byteOffset);
    expect(view[0]).toBe(positions[0]);
    expect(view[view.length - 1]).toBe(positions[positions.length - 1]);

    // The codec's own cost (excludes the assertion loop above, which dominates wall time).
    const t0 = performance.now();
    for (let i = 0; i < 8; i++) decodeFrame(encodeFrame(metadata, blobs, FLAG_RESPONSE));
    const perTripMs = (performance.now() - t0) / 8;
    expect(perTripMs).toBeLessThan(8);
  });

  it('rejects corruption explicitly instead of coercing', () => {
    const good = encodeFrame({ n: 1 }, [blobOf(new Float32Array([1, 2]))]);
    const cases: Array<[string, (b: Uint8Array) => void]> = [
      ['bad magic', (b) => { b[0] = 0x58; }],
      ['bad version', (b) => { new DataView(b.buffer, b.byteOffset).setUint16(4, 9, true); }],
      ['unknown flags', (b) => { new DataView(b.buffer, b.byteOffset).setUint16(6, 0x80, true); }],
      ['misaligned blob', (b) => {
        const dv = new DataView(b.buffer, b.byteOffset);
        dv.setBigUint64(16, BigInt(Number(dv.getBigUint64(16, true)) + 1), true);
      }],
      ['dtype/length mismatch', (b) => {
        const dv = new DataView(b.buffer, b.byteOffset);
        dv.setBigUint64(24, 3n, true);
        dv.setUint8(32, DType.U32);
      }],
    ];
    for (const [name, mutate] of cases) {
      const b = new Uint8Array(good);
      mutate(b);
      expect(() => decodeFrame(b), name).toThrow();
    }
    const withTrailing = new Uint8Array(good.length + 1);
    withTrailing.set(good);
    expect(() => decodeFrame(withTrailing), 'trailing bytes').toThrow();
  });
});

describe('typed arrays inside a whole argument or answer', () => {
  const through = (value: unknown) => {
    const blobs: ReturnType<typeof blobOf>[] = [];
    const metadata = packBlobs(value, blobs);
    const frame = decodeFrame(encodeFrame(metadata, blobs));
    return { back: unpackBlobs(frame.metadata, frame.blobs), blobs: frame.blobs.length };
  };
  it('come back at any depth, in maps, lists and objects, with their type', () => {
    const mesh = { positions: new Float32Array([1.5, -2]), indices: new Uint32Array([0, 1, 2]) };
    const value = { list: [mesh, null, undefined, 'x', true], map: new Map<unknown, unknown>([['k', { f: new Float64Array([1e-9]) }], [3, new Uint8Array(0)]]), plain: { $: 1 } };
    expect(through(value)).toEqual({ back: value, blobs: 4 });
  });
  it('sends an array that is there twice once, and leaves the value alone', () => {
    const a = new Float32Array([1, 2]);
    const value = { a, b: [a] };
    expect(through(value)).toEqual({ back: value, blobs: 1 });
    expect(value.b[0]).toBe(a);
  });
  it('sends only the part of a buffer that a view shows', () => {
    expect(through(new Uint16Array(new Uint16Array([1, 2, 3, 4]).buffer, 2, 2)).back).toEqual(new Uint16Array([2, 3]));
  });
  it('refuses a marker without its blob, and a kind of array the frame does not have', () => {
    expect(() => unpackBlobs([{ $blob: 1 }], [])).toThrow('no blob 1');
    expect(() => packBlobs(new BigInt64Array(1), [])).toThrow('unsupported');
  });
});
