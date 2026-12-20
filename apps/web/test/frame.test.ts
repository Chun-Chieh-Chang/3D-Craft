import { describe, expect, it } from 'vitest';
import {
  asBlobRef,
  blobOf,
  blobRef,
  decodeFrame,
  DType,
  encodeFrame,
  FLAG_RESPONSE,
  frameToHex,
} from '../src/worker/frame';

/**
 * These vectors are emitted by `cargo run -p craft-protocol --example golden` from the Rust codec.
 * Decoding them here proves the TypeScript reader matches the Rust writer byte-for-byte; encoding
 * the same structures and comparing hex proves the reverse direction.
 */
const VECTOR1 =
  '33444346010001002f0000000100000058000000000000000800000000000000060000000000000082a66d6574686f64a96563686f426c6f6273a6706172616d7382a9706f736974696f6e7381a524626c6f6200a16e07000000c03f000010c0';
const VECTOR2 =
  '3344434601000000110000000000000082a26f6bc3a36d617082a16101a162a17a00000000000000';

const fromHex = (hex: string): Uint8Array => new Uint8Array(hex.match(/../g)!.map((b) => parseInt(b, 16)));

describe('CraftFrame cross-language golden vectors', () => {
  it('decodes the Rust-authored vector with nested Maps, blob markers and F32 data', () => {
    const frame = decodeFrame(fromHex(VECTOR1));
    expect(frame.version).toBe(1);
    expect(frame.flags & FLAG_RESPONSE).toBe(FLAG_RESPONSE);
    const meta = frame.metadata as Map<string, unknown>;
    expect(meta).toBeInstanceOf(Map);
    expect(meta.get('method')).toBe('echoBlobs');
    const params = meta.get('params') as Map<string, unknown>;
    expect(params).toBeInstanceOf(Map);
    expect(params.get('n')).toBe(7);
    const positions = params.get('positions') as Map<string, number>;
    expect(asBlobRef(positions)).toBe(0);
    expect(frame.blobs).toHaveLength(1);
    expect(frame.blobs[0]!.dtype).toBe(DType.F32);
    expect(Array.from(frame.blobs[0]!.view as Float32Array)).toEqual([1.5, -2.25]);
  });

  it('re-encodes vector 1 to the identical bytes', () => {
    const metadata = new Map<string, unknown>([
      ['method', 'echoBlobs'],
      ['params', new Map<string, unknown>([['positions', blobRef(0)], ['n', 7]])],
    ]);
    const f32 = new Float32Array([1.5, -2.25]);
    const bytes = encodeFrame(metadata, [blobOf(f32)], FLAG_RESPONSE);
    expect(frameToHex(bytes)).toBe(VECTOR1);
  });

  it('decodes and re-encodes vector 2 (empty blobs, map values preserved)', () => {
    const frame = decodeFrame(fromHex(VECTOR2));
    const meta = frame.metadata as Map<string, unknown>;
    expect(meta).toBeInstanceOf(Map);
    expect(meta.get('ok')).toBe(true);
    const inner = meta.get('map') as Map<string, unknown>;
    expect(inner).toBeInstanceOf(Map);
    expect([...inner.entries()]).toEqual([['a', 1], ['b', 'z']]);
    const metadata = new Map<string, unknown>([
      ['ok', true],
      ['map', new Map<string, unknown>([['a', 1], ['b', 'z']])],
    ]);
    expect(frameToHex(encodeFrame(metadata, []))).toBe(VECTOR2);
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
    const good = encodeFrame(new Map([['n', 1]]), [blobOf(new Float32Array([1, 2]))]);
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
