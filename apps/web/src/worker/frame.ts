/**
 * The TypeScript half of the `CraftFrame` wire protocol shared with the Rust `craft-protocol` crate
 * (roadmap §1.2 / §2.2). The layout and every validation rule mirror
 * `native/crates/craft-protocol/src/frame.rs`; the golden vectors in `apps/web/test/frame.test.ts`
 * are emitted by that crate so the two codecs are proven byte-for-byte compatible.
 *
 * Wire layout, little-endian throughout:
 *   0  4  magic "3DCF"
 *   4  2  version u16 (= 1)
 *   6  2  flags u16
 *   8  4  meta_len u32
 *   12 4  blob_count u32
 *   16 N*24 blob table: [offset u64, byte_len u64, dtype u8, pad 7B]
 *   .. M  MessagePack metadata (rmpv::Value; plain objects stay plain maps, a real JS `Map` is
 *         the tagged `{"$map": [[k, v], ...]}`, an explicit `undefined` is `{"$undefined": true}`,
 *         `{"$blob": index}` markers point at raw data)
 *   .. P  zero padding to an 8-byte boundary
 *   .. ... raw blobs, each starting on an 8-byte boundary
 *
 * Type-restore rules (roadmap §1.2, 2026-12-20): MessagePack has one map type, so the distinction
 * between a plain object and a `Map` (which Comlink's structured clone keeps) is carried by the
 * `$map` tag, and `undefined` (which msgpackr would otherwise encode as a reserved extension type)
 * by the `$undefined` tag. `prepare` adds the tags on encode; `restore` removes them on decode.
 */

import { Encoder, Unpackr } from 'msgpackr';

/** Plain objects decode as plain objects; `$map` tags are restored to `Map` by `restore`. */
const encoder = new Encoder({ useRecords: false, variableMapSize: true, structuredClone: false });
const decoder = new Unpackr({ mapsAsObjects: true, useRecords: false });

export const MAGIC = 0x4643_4433; // "3DCF" read as u32 LE
export const VERSION = 1;
export const FLAG_RESPONSE = 1 << 0;
export const FLAG_ERROR = 1 << 1;
export const FLAG_PROGRESS = 1 << 2;
const KNOWN_FLAGS = FLAG_RESPONSE | FLAG_ERROR | FLAG_PROGRESS;

const HEADER_LEN = 16;
const BLOB_ENTRY_LEN = 24;
export const MAX_FRAME_BYTES = 512 * 1024 * 1024;
export const MAX_BLOBS = 16 * 1024;
export const MAX_META_BYTES = 64 * 1024 * 1024;
/** Reserved metadata key marking a raw-blob reference. */
export const BLOB_KEY = '$blob';
/** Reserved metadata key wrapping a real JS `Map`: `{"$map": [[k, v], ...]}` (matches Rust `MAP_KEY`). */
export const MAP_KEY = '$map';
/** Reserved metadata key marking an explicit JS `undefined`: `{"$undefined": true}` (matches Rust `UNDEFINED_KEY`). */
export const UNDEFINED_KEY = '$undefined';

/**
 * Convert a JS value into its wire form: `Map` → `{"$map": [[k, v], ...]}`, `undefined` →
 * `{"$undefined": true}`, arrays and plain objects recursively, `Date` left to msgpackr's
 * timestamp extension. Reserved `$`-prefixed keys are therefore not available to payload data.
 */
function prepare(value: unknown): unknown {
  if (value === undefined) return { [UNDEFINED_KEY]: true };
  if (value === null) return null;
  if (value instanceof Map) {
    const pairs: unknown[][] = [];
    for (const [k, v] of value) pairs.push([prepare(k), prepare(v)]);
    return { [MAP_KEY]: pairs };
  }
  if (Array.isArray(value)) return value.map(prepare);
  if (value instanceof Date) return value;
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = prepare(v);
    return out;
  }
  return value;
}

/** Inverse of `prepare`: `{"$map": [...]}` → `Map`, `{"$undefined": true}` → `undefined`. */
function restore(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(restore);
  if (value instanceof Date) return value;
  if (value !== null && typeof value === 'object') {
    if (value instanceof Map) return new Map([...value.entries()].map(([k, v]) => [restore(k), restore(v)]));
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj);
    if (keys.length === 1) {
      const only = keys[0]!;
      if (only === UNDEFINED_KEY && obj[only] === true) return undefined;
      if (only === MAP_KEY && Array.isArray(obj[only])) {
        const pairs = obj[only] as unknown[];
        if (pairs.every((p) => Array.isArray(p) && p.length === 2)) {
          return new Map(pairs.map((p) => { const [k, v] = p as [unknown, unknown]; return [restore(k), restore(v)] as [unknown, unknown]; }));
        }
      }
    }
    const out: Record<string, unknown> = {};
    for (const k of keys) out[k] = restore(obj[k]);
    return out;
  }
  return value;
}

/** Element type discriminant — must equal `DType` in the Rust crate. */
export const DType = {
  U8: 0,
  I8: 1,
  U16: 2,
  I16: 3,
  U32: 4,
  I32: 5,
  F32: 6,
  F64: 7,
} as const;
export type DType = (typeof DType)[keyof typeof DType];

const ELEMENT_SIZE: Record<number, number> = {
  [DType.U8]: 1,
  [DType.I8]: 1,
  [DType.U16]: 2,
  [DType.I16]: 2,
  [DType.U32]: 4,
  [DType.I32]: 4,
  [DType.F32]: 4,
  [DType.F64]: 8,
};

/** A raw payload: a typed array plus its on-wire dtype. */
export interface BlobInput {
  dtype: DType;
  bytes: Uint8Array;
}

/** A decoded raw blob; `view` is a zero-copy view straight into the source frame. */
export interface BlobView {
  dtype: DType;
  bytes: Uint8Array;
  /** TypedArray view over the frame buffer — no copy. */
  view: Uint8Array | Int8Array | Uint16Array | Int16Array | Uint32Array | Int32Array | Float32Array | Float64Array;
}

export interface DecodedFrame {
  version: number;
  flags: number;
  /** MessagePack metadata: plain objects stay plain objects, `Map`s are restored, `undefined` round-trips. */
  metadata: unknown;
  blobs: BlobView[];
}

/** Build a metadata value that points at raw blob `index` (matches Rust `blob_ref`; encodes as `$map`). */
export function blobRef(index: number): Map<string, number> {
  if (!Number.isInteger(index) || index < 0) throw new RangeError(`blob index must be a non-negative integer: ${index}`);
  return new Map<string, number>([[BLOB_KEY, index]]);
}

/** Read a raw-blob reference from a decoded metadata value (a `Map` or a plain `{$blob}` object). Anything else is `null`. */
export function asBlobRef(value: unknown): number | null {
  let n: unknown;
  if (value instanceof Map) {
    if (value.size !== 1) return null;
    n = value.get(BLOB_KEY);
  } else if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    if (Object.keys(obj).length !== 1) return null;
    n = obj[BLOB_KEY];
  } else {
    return null;
  }
  return typeof n === 'number' && Number.isInteger(n) && n >= 0 ? n : null;
}

/** Infer the dtype from a TypedArray constructor. */
export function dtypeOf(value: ArrayBufferView): DType {
  if (value instanceof Float32Array) return DType.F32;
  if (value instanceof Float64Array) return DType.F64;
  if (value instanceof Uint32Array) return DType.U32;
  if (value instanceof Int32Array) return DType.I32;
  if (value instanceof Uint16Array) return DType.U16;
  if (value instanceof Int16Array) return DType.I16;
  if (value instanceof Int8Array) return DType.I8;
  if (value instanceof Uint8Array) return DType.U8;
  throw new TypeError(`unsupported blob view: ${Object.prototype.toString.call(value)}`);
}

/** Wrap a TypedArray as a blob without copying its bytes. */
export function blobOf(value: ArrayBufferView): BlobInput {
  const dtype = dtypeOf(value);
  const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  return { dtype, bytes };
}

/**
 * `value` with every typed array in it, however deep, moved to `blobs` and replaced by its `$blob` marker: what a whole argument or answer of
 * `KernelApi` needs. The same view met twice is one blob.
 */
export function packBlobs(value: unknown, blobs: BlobInput[], seen: Map<unknown, unknown> = new Map()): unknown {
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  if (ArrayBuffer.isView(value)) {
    let marker = seen.get(value);
    if (!marker) {
      marker = blobRef(blobs.length);
      blobs.push(blobOf(value));
      seen.set(value, marker);
    }
    return marker;
  }
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [packBlobs(k, blobs, seen), packBlobs(v, blobs, seen)]));
  if (Array.isArray(value)) return value.map((v) => packBlobs(v, blobs, seen));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, packBlobs(v, blobs, seen)]));
}

/** Inverse of `packBlobs`: each marker replaced by the typed array it stands for, a view of the frame. */
export function unpackBlobs(value: unknown, blobs: BlobView[]): unknown {
  if (value === null || typeof value !== 'object' || value instanceof Date) return value;
  const index = asBlobRef(value);
  if (index !== null) {
    const blob = blobs[index];
    if (!blob) throw new RangeError(`the frame has no blob ${index}`);
    return blob.view;
  }
  if (value instanceof Map) return new Map([...value].map(([k, v]) => [unpackBlobs(k, blobs), unpackBlobs(v, blobs)]));
  if (Array.isArray(value)) return value.map((v) => unpackBlobs(v, blobs));
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unpackBlobs(v, blobs)]));
}

const align8 = (n: number): number => (n + 7) & ~7;

/**
 * Encode a frame. `metadata` is prepared first: `Map` → `$map` tag, `undefined` → `$undefined` tag.
 * With `target` (shared memory, possibly holding an older frame) the frame is written there and the
 * result is a view of it; a frame that does not fit gets memory of its own.
 */
export function encodeFrame(metadata: unknown, blobs: BlobInput[], flags = 0, target?: Uint8Array): Uint8Array {
  if ((flags & ~KNOWN_FLAGS) !== 0) throw new RangeError(`unknown frame flags: ${flags}`);
  if (!Array.isArray(blobs) || blobs.length > MAX_BLOBS) throw new RangeError(`blob count out of range: ${blobs?.length}`);

  for (let i = 0; i < blobs.length; i++) {
    const blob = blobs[i]!;
    const size = ELEMENT_SIZE[blob.dtype];
    if (!size) throw new RangeError(`blob ${i}: unknown dtype ${blob.dtype}`);
    if (blob.bytes.byteLength % size !== 0) {
      throw new RangeError(`blob ${i}: byte length ${blob.bytes.byteLength} is not a multiple of ${size}`);
    }
  }

  const metaBytes = encoder.pack(prepare(metadata));
  if (metaBytes.byteLength === 0 || metaBytes.byteLength > MAX_META_BYTES) {
    throw new RangeError(`metadata length out of range: ${metaBytes.byteLength}`);
  }

  const tableEnd = HEADER_LEN + blobs.length * BLOB_ENTRY_LEN;
  const rawStart = align8(tableEnd + metaBytes.byteLength);
  const offsets: number[] = [];
  let cursor = rawStart;
  for (const blob of blobs) {
    offsets.push(cursor);
    cursor = align8(cursor + blob.bytes.byteLength);
  }
  if (cursor > MAX_FRAME_BYTES) throw new RangeError(`frame too large: ${cursor}`);

  const out = target && cursor <= target.byteLength ? target.subarray(0, cursor) : new Uint8Array(cursor);
  const view = new DataView(out.buffer, out.byteOffset, cursor);
  view.setUint32(0, MAGIC, true);
  view.setUint16(4, VERSION, true);
  view.setUint16(6, flags, true);
  view.setUint32(8, metaBytes.byteLength, true);
  view.setUint32(12, blobs.length, true);

  for (let i = 0; i < blobs.length; i++) {
    const blob = blobs[i]!;
    const at = HEADER_LEN + i * BLOB_ENTRY_LEN;
    view.setBigUint64(at, BigInt(offsets[i]!), true);
    view.setBigUint64(at + 8, BigInt(blob.bytes.byteLength), true);
    view.setUint8(at + 16, blob.dtype);
    out.fill(0, at + 17, at + BLOB_ENTRY_LEN);
  }
  out.set(metaBytes, tableEnd);
  let written = tableEnd + metaBytes.byteLength;
  for (let i = 0; i < blobs.length; i++) {
    out.fill(0, written, offsets[i]!);
    out.set(blobs[i]!.bytes, offsets[i]!);
    written = offsets[i]! + blobs[i]!.bytes.byteLength;
  }
  out.fill(0, written);
  return out;
}

function typedView(buffer: ArrayBufferLike, offset: number, byteLength: number, dtype: DType): BlobView['view'] {
  switch (dtype) {
    case DType.F32: return new Float32Array(buffer, offset, byteLength / 4);
    case DType.F64: return new Float64Array(buffer, offset, byteLength / 8);
    case DType.U32: return new Uint32Array(buffer, offset, byteLength / 4);
    case DType.I32: return new Int32Array(buffer, offset, byteLength / 4);
    case DType.U16: return new Uint16Array(buffer, offset, byteLength / 2);
    case DType.I16: return new Int16Array(buffer, offset, byteLength / 2);
    case DType.I8: return new Int8Array(buffer, offset, byteLength);
    case DType.U8: return new Uint8Array(buffer, offset, byteLength);
    default: throw new RangeError(`unknown dtype ${dtype}`);
  }
}

/** Decode and validate a frame; every invariant is checked before any value is trusted. */
export function decodeFrame(input: ArrayBuffer | Uint8Array): DecodedFrame {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  const buffer = bytes.buffer;
  const base = bytes.byteOffset;
  const length = bytes.byteLength;
  if (length < HEADER_LEN) throw new RangeError(`frame too short: ${length}`);
  const view = new DataView(buffer, base, length);

  if (view.getUint32(0, true) !== MAGIC) {
    throw new RangeError(`bad frame magic: ${view.getUint32(0, true).toString(16)}`);
  }
  const version = view.getUint16(4, true);
  if (version !== VERSION) throw new RangeError(`unsupported frame version: ${version}`);
  const flags = view.getUint16(6, true);
  if ((flags & ~KNOWN_FLAGS) !== 0) throw new RangeError(`unknown frame flags: ${flags}`);
  const metaLen = view.getUint32(8, true);
  const blobCount = view.getUint32(12, true);
  if (metaLen === 0 || metaLen > MAX_META_BYTES) throw new RangeError(`metadata length out of range: ${metaLen}`);
  if (blobCount > MAX_BLOBS) throw new RangeError(`blob count out of range: ${blobCount}`);
  if (length > MAX_FRAME_BYTES) throw new RangeError(`frame too large: ${length}`);

  const tableEnd = HEADER_LEN + blobCount * BLOB_ENTRY_LEN;
  const metaEnd = tableEnd + metaLen;
  if (metaEnd > length) throw new RangeError(`truncated metadata: need ${metaEnd}, got ${length}`);
  const rawStart = align8(metaEnd);
  if (rawStart > length) throw new RangeError(`truncated raw section: need ${rawStart}, got ${length}`);

  let metadata: unknown;
  try {
    metadata = restore(decoder.unpack(bytes.subarray(tableEnd, metaEnd)));
  } catch (e) {
    throw new RangeError(`metadata decode failed: ${e instanceof Error ? e.message : String(e)}`);
  }

  const blobs: BlobView[] = [];
  let expectedOffset = rawStart;
  for (let i = 0; i < blobCount; i++) {
    const at = HEADER_LEN + i * BLOB_ENTRY_LEN;
    const offset = Number(view.getBigUint64(at, true));
    const byteLength = Number(view.getBigUint64(at + 8, true));
    const dtype = view.getUint8(at + 16) as DType;
    const size = ELEMENT_SIZE[dtype];
    if (!size) throw new RangeError(`blob ${i}: unknown dtype ${dtype}`);
    for (let p = at + 17; p < at + BLOB_ENTRY_LEN; p++) {
      if (view.getUint8(p) !== 0) throw new RangeError(`blob ${i}: non-zero pad byte`);
    }
    if (!Number.isSafeInteger(offset) || offset % 8 !== 0) throw new RangeError(`blob ${i}: misaligned offset ${offset}`);
    if (offset < rawStart) throw new RangeError(`blob ${i}: offset ${offset} precedes raw section ${rawStart}`);
    if (offset < expectedOffset) throw new RangeError(`blob ${i}: overlapping offset ${offset}`);
    if (!Number.isSafeInteger(byteLength) || byteLength % size !== 0) {
      throw new RangeError(`blob ${i}: byte length ${byteLength} not a multiple of ${size}`);
    }
    const end = offset + byteLength;
    if (!Number.isSafeInteger(end) || end > length) throw new RangeError(`blob ${i}: out of range`);
    blobs.push({
      dtype,
      bytes: bytes.subarray(offset, end),
      view: typedView(buffer, base + offset, byteLength, dtype),
    });
    expectedOffset = align8(end);
  }
  if (expectedOffset !== length) throw new RangeError(`trailing bytes: expected ${expectedOffset}, got ${length}`);
  return { version, flags, metadata, blobs };
}

/** Hex helper used by the golden-vector tests; not part of the transport path. */
export function frameToHex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}
