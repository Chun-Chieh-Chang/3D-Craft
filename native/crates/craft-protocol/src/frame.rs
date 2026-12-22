//! The `CraftFrame` binary envelope shared by `EngineTransport`, the Tauri bridge, `craft-host` and
//! `craft-worker` (roadmap §1.2, §2.2).
//!
//! Wire layout, little-endian throughout:
//!
//! ```text
//! offset size field
//! 0      4    magic = "3DCF"
//! 4      2    version u16 (currently 1)
//! 6      2    flags u16 (bit 0 response, bit 1 error, bit 2 progress)
//! 8      4    meta_len u32
//! 12     4    blob_count u32
//! 16     N*24 blob table: [offset u64, byte_len u64, dtype u8, pad 7B (zero)]
//! ..     M    MessagePack metadata (rmpv::Value; Map keys preserved, $blob markers for raw data)
//! ..     P    zero padding to an 8-byte boundary
//! ..     ...  raw blobs, each starting on an 8-byte boundary
//! ```
//!
//! The metadata carries only structure and small values. A typed-array payload in the metadata is
//! represented by a one-entry map `{"$blob": index}` (see [`blob_ref`] / [`as_blob_ref`]); the bytes
//! live in the raw section so the front end can build a zero-copy `TypedArray` view over the frame.
//!
//! Every field is validated on decode. Bad magic, an unsupported version, unknown flag bits,
//! overflow, a misaligned or overlapping blob, a dtype/length mismatch and trailing bytes are all
//! rejected explicitly — never silently coerced (`AGENTS.md` §2.1 input corruption).

use std::convert::TryFrom;
use std::io::Cursor;

use rmpv::Value;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

/// Magic bytes at the head of every frame.
pub const MAGIC: [u8; 4] = *b"3DCF";
/// Only this wire version is understood. An unknown version is refused, not guessed.
pub const VERSION: u16 = 1;
/// Response frame (as opposed to a request).
pub const FLAG_RESPONSE: u16 = 1 << 0;
/// The response carries an error in its `result` field.
pub const FLAG_ERROR: u16 = 1 << 1;
/// A progress notification rather than a final answer.
pub const FLAG_PROGRESS: u16 = 1 << 2;
const KNOWN_FLAGS: u16 = FLAG_RESPONSE | FLAG_ERROR | FLAG_PROGRESS;

const HEADER_LEN: usize = 16;
const BLOB_ENTRY_LEN: usize = 24;
/// Upper bound: a frame this side is willing to allocate. Refuse larger instead of OOM.
pub const MAX_FRAME_BYTES: usize = 512 * 1024 * 1024;
/// Upper bound on blob count; keeps the table scan bounded and rejects nonsense counts.
pub const MAX_BLOBS: usize = 16 * 1024;
/// Upper bound on metadata size.
pub const MAX_META_BYTES: usize = 64 * 1024 * 1024;

/// Reserved metadata key marking a raw-blob reference.
pub const BLOB_KEY: &str = "$blob";

/// The element type of a raw blob. The discriminant is the on-wire `dtype` byte.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
pub enum DType {
    U8 = 0,
    I8 = 1,
    U16 = 2,
    I16 = 3,
    U32 = 4,
    I32 = 5,
    F32 = 6,
    F64 = 7,
}

impl DType {
    /// Byte width of one element; used to reject a `byte_len` that cannot be a whole array.
    pub fn element_size(self) -> usize {
        match self {
            DType::U8 | DType::I8 => 1,
            DType::U16 | DType::I16 => 2,
            DType::U32 | DType::I32 | DType::F32 => 4,
            DType::F64 => 8,
        }
    }
}

impl TryFrom<u8> for DType {
    type Error = FrameError;
    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(DType::U8),
            1 => Ok(DType::I8),
            2 => Ok(DType::U16),
            3 => Ok(DType::I16),
            4 => Ok(DType::U32),
            5 => Ok(DType::I32),
            6 => Ok(DType::F32),
            7 => Ok(DType::F64),
            other => Err(FrameError::UnknownDType(other)),
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum FrameError {
    TooShort {
        need: usize,
        got: usize,
    },
    BadMagic([u8; 4]),
    UnsupportedVersion(u16),
    UnknownFlags(u16),
    MetaLenOutOfRange(u32),
    BlobCountOutOfRange(u32),
    Overflow,
    TruncatedMetadata,
    TrailingMetadataBytes,
    MetadataDecode(String),
    UnknownDType(u8),
    NonZeroBlobPad,
    MisalignedBlobOffset(u64),
    BlobBeforeRawSection {
        offset: u64,
        raw_start: u64,
    },
    OverlappingBlob {
        index: usize,
        offset: u64,
    },
    BlobLengthNotMultiple {
        index: usize,
        dtype: DType,
        byte_len: u64,
    },
    BlobOutOfRange {
        index: usize,
        offset: u64,
        byte_len: u64,
    },
    TrailingBytes {
        expected: usize,
        got: usize,
    },
    TooLarge(usize),
    /// The destination given to [`encode_into`] cannot hold the frame.
    BufferTooSmall {
        need: usize,
        got: usize,
    },
}

impl std::fmt::Display for FrameError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "CraftFrame error: {self:?}")
    }
}

impl std::error::Error for FrameError {}

/// A raw blob to be written into the frame. `data.len()` must be a multiple of `dtype.element_size()`.
#[derive(Clone, Copy, Debug)]
pub struct Blob<'a> {
    pub dtype: DType,
    pub data: &'a [u8],
}

/// A decoded frame. Blob payloads borrow from the input buffer: no copy is made on decode.
#[derive(Clone, Debug)]
pub struct DecodedFrame<'a> {
    pub version: u16,
    pub flags: u16,
    pub metadata: Value,
    pub blobs: Vec<Blob<'a>>,
}

/// An owned blob, used when the decoded frame buffer cannot outlive the call (host RPC boundary).
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct OwnedBlob {
    pub dtype: DType,
    pub data: Vec<u8>,
}

impl OwnedBlob {
    pub fn from_blob(blob: &Blob<'_>) -> Self {
        Self {
            dtype: blob.dtype,
            data: blob.data.to_vec(),
        }
    }
}

fn align8(value: usize) -> Result<usize, FrameError> {
    value
        .checked_add(7)
        .map(|v| v & !7)
        .ok_or(FrameError::Overflow)
}

fn put_u16(buf: &mut [u8], at: usize, value: u16) {
    buf[at..at + 2].copy_from_slice(&value.to_le_bytes());
}
fn put_u32(buf: &mut [u8], at: usize, value: u32) {
    buf[at..at + 4].copy_from_slice(&value.to_le_bytes());
}
fn put_u64(buf: &mut [u8], at: usize, value: u64) {
    buf[at..at + 8].copy_from_slice(&value.to_le_bytes());
}
fn get_u16(buf: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([buf[at], buf[at + 1]])
}
fn get_u32(buf: &[u8], at: usize) -> u32 {
    u32::from_le_bytes([buf[at], buf[at + 1], buf[at + 2], buf[at + 3]])
}
fn get_u64(buf: &[u8], at: usize) -> u64 {
    u64::from_le_bytes([
        buf[at],
        buf[at + 1],
        buf[at + 2],
        buf[at + 3],
        buf[at + 4],
        buf[at + 5],
        buf[at + 6],
        buf[at + 7],
    ])
}

/// Reserved metadata key wrapping a JavaScript `Map`: `{"$map": [[key, value], ...]}` (roadmap §1.2).
/// MessagePack has one map type for both JS plain objects and `Map`s, so a real `Map` is tagged and
/// plain objects stay plain maps. After [`restore_sentinels`] both sides see a real map.
pub const MAP_KEY: &str = "$map";
/// Reserved metadata key marking an explicit JavaScript `undefined`: `{"$undefined": true}`.
/// Restored to `Nil` on the Rust side; lets the page get `undefined` back instead of `null`.
pub const UNDEFINED_KEY: &str = "$undefined";

/// Build the tagged value for a JavaScript `Map` (Rust → page: restored to a `Map`).
pub fn js_map(entries: Vec<(Value, Value)>) -> Value {
    let pairs = entries
        .into_iter()
        .map(|(k, v)| Value::Array(vec![k, v]))
        .collect();
    Value::Map(vec![(Value::String(MAP_KEY.into()), Value::Array(pairs))])
}

/// Build the tagged value for an explicit JavaScript `undefined` (Rust → page).
pub fn js_undefined() -> Value {
    Value::Map(vec![(
        Value::String(UNDEFINED_KEY.into()),
        Value::Boolean(true),
    )])
}

/// Rewrite protocol sentinels after metadata arrives from the wire: `{"$undefined": true}` → `Nil`,
/// `{"$map": [[k, v], ...]}` → a real map. A malformed `$map` is left as an ordinary map.
pub fn restore_sentinels(value: Value) -> Value {
    match value {
        Value::Map(mut entries) if entries.len() == 1 => {
            let (key, val) = entries.pop().expect("length checked");
            let is_undefined = key.as_str() == Some(UNDEFINED_KEY);
            let is_map = key.as_str() == Some(MAP_KEY);
            if is_undefined && matches!(val, Value::Boolean(true)) {
                return Value::Nil;
            }
            if is_map {
                if let Value::Array(pairs) = val {
                    let well_formed = pairs
                        .iter()
                        .all(|p| matches!(p, Value::Array(kv) if kv.len() == 2));
                    if well_formed {
                        let mut out = Vec::with_capacity(pairs.len());
                        for p in pairs {
                            if let Value::Array(kv) = p {
                                let mut it = kv.into_iter();
                                let k = restore_sentinels(it.next().expect("pair length checked"));
                                let v = restore_sentinels(it.next().expect("pair length checked"));
                                out.push((k, v));
                            }
                        }
                        return Value::Map(out);
                    }
                    let restored = pairs.into_iter().map(restore_sentinels).collect();
                    return Value::Map(vec![(key, Value::Array(restored))]);
                }
            }
            Value::Map(vec![(key, restore_sentinels(val))])
        }
        Value::Map(entries) => Value::Map(
            entries
                .into_iter()
                .map(|(k, v)| (k, restore_sentinels(v)))
                .collect(),
        ),
        Value::Array(items) => Value::Array(items.into_iter().map(restore_sentinels).collect()),
        other => other,
    }
}

/// Build a metadata value that points at raw blob `index` (tagged as a JS `Map`, matching `blobRef` in TypeScript).
pub fn blob_ref(index: usize) -> Value {
    js_map(vec![(
        Value::String(BLOB_KEY.into()),
        Value::Integer(
            u64::try_from(index)
                .expect("blob index must fit u64")
                .into(),
        ),
    )])
}

/// Read a raw-blob reference from a metadata value (either the raw map or its tagged `$map` form).
/// Anything else is `None`.
pub fn as_blob_ref(value: &Value) -> Option<usize> {
    let entries = match value {
        Value::Map(entries) => entries,
        _ => return None,
    };
    if entries.len() != 1 {
        return None;
    }
    let (key, val) = &entries[0];
    if key.as_str() == Some(MAP_KEY) {
        if let Value::Array(pairs) = val {
            if pairs.len() == 1 {
                if let Value::Array(kv) = &pairs[0] {
                    if kv.len() == 2 && kv[0].as_str() == Some(BLOB_KEY) {
                        return kv[1].as_u64().and_then(|n| usize::try_from(n).ok());
                    }
                }
            }
        }
        return None;
    }
    if key.as_str() != Some(BLOB_KEY) {
        return None;
    }
    val.as_u64().and_then(|n| usize::try_from(n).ok())
}

/// Encode a frame. `flags` must contain only known bits; each blob must have an element-aligned length.
pub fn encode(metadata: &Value, blobs: &[Blob<'_>], flags: u16) -> Result<Vec<u8>, FrameError> {
    let layout = plan(metadata, blobs, flags)?;
    let mut buf = vec![0u8; layout.total];
    layout.write(blobs, flags, &mut buf);
    Ok(buf)
}

/// As [`encode`], writing straight into `out` (a shared-memory view) and returning the frame length.
/// Nothing is written when the frame does not fit. Every byte of the frame is written, so whatever
/// an earlier frame left in `out` cannot leak into the padding.
pub fn encode_into(
    metadata: &Value,
    blobs: &[Blob<'_>],
    flags: u16,
    out: &mut [u8],
) -> Result<usize, FrameError> {
    let layout = plan(metadata, blobs, flags)?;
    if layout.total > out.len() {
        return Err(FrameError::BufferTooSmall {
            need: layout.total,
            got: out.len(),
        });
    }
    layout.write(blobs, flags, &mut out[..layout.total]);
    Ok(layout.total)
}

/// Where each part of a frame goes, computed before any destination exists.
struct Layout {
    meta_bytes: Vec<u8>,
    meta_start: usize,
    offsets: Vec<usize>,
    total: usize,
}

fn plan(metadata: &Value, blobs: &[Blob<'_>], flags: u16) -> Result<Layout, FrameError> {
    if flags & !KNOWN_FLAGS != 0 {
        return Err(FrameError::UnknownFlags(flags));
    }
    if blobs.len() > MAX_BLOBS {
        return Err(FrameError::BlobCountOutOfRange(blobs.len() as u32));
    }

    for (i, blob) in blobs.iter().enumerate() {
        if blob.data.len() % blob.dtype.element_size() != 0 {
            return Err(FrameError::BlobLengthNotMultiple {
                index: i,
                dtype: blob.dtype,
                byte_len: blob.data.len() as u64,
            });
        }
    }

    let meta_bytes =
        rmp_serde::to_vec(metadata).map_err(|e| FrameError::MetadataDecode(e.to_string()))?;
    if meta_bytes.is_empty() || meta_bytes.len() > MAX_META_BYTES {
        return Err(FrameError::MetaLenOutOfRange(meta_bytes.len() as u32));
    }

    let meta_start = HEADER_LEN
        .checked_add(
            blobs
                .len()
                .checked_mul(BLOB_ENTRY_LEN)
                .ok_or(FrameError::Overflow)?,
        )
        .ok_or(FrameError::Overflow)?;
    let raw_start = align8(
        meta_start
            .checked_add(meta_bytes.len())
            .ok_or(FrameError::Overflow)?,
    )?;

    let mut offsets = Vec::with_capacity(blobs.len());
    let mut cursor = raw_start;
    for blob in blobs {
        offsets.push(cursor);
        cursor = align8(
            cursor
                .checked_add(blob.data.len())
                .ok_or(FrameError::Overflow)?,
        )?;
    }
    let total = cursor;
    if total > MAX_FRAME_BYTES {
        return Err(FrameError::TooLarge(total));
    }

    Ok(Layout {
        meta_bytes,
        meta_start,
        offsets,
        total,
    })
}

impl Layout {
    /// Write the whole frame. `buf` is exactly `total` bytes and may hold old data.
    fn write(&self, blobs: &[Blob<'_>], flags: u16, buf: &mut [u8]) {
        let meta_len = self.meta_bytes.len();
        buf[0..4].copy_from_slice(&MAGIC);
        put_u16(buf, 4, VERSION);
        put_u16(buf, 6, flags);
        put_u32(buf, 8, meta_len as u32);
        put_u32(buf, 12, blobs.len() as u32);

        for (i, blob) in blobs.iter().enumerate() {
            let at = HEADER_LEN + i * BLOB_ENTRY_LEN;
            put_u64(buf, at, self.offsets[i] as u64);
            put_u64(buf, at + 8, blob.data.len() as u64);
            buf[at + 16] = blob.dtype as u8;
            buf[at + 17..at + BLOB_ENTRY_LEN].fill(0);
        }

        let mut written = self.meta_start + meta_len;
        buf[self.meta_start..written].copy_from_slice(&self.meta_bytes);
        for (blob, &at) in blobs.iter().zip(&self.offsets) {
            buf[written..at].fill(0);
            written = at + blob.data.len();
            buf[at..written].copy_from_slice(blob.data);
        }
        buf[written..].fill(0);
    }
}

/// Encode a frame from owned blobs (used when the payload must outlive the request frame).
pub fn encode_owned(
    metadata: &Value,
    blobs: &[OwnedBlob],
    flags: u16,
) -> Result<Vec<u8>, FrameError> {
    let borrowed: Vec<Blob<'_>> = blobs
        .iter()
        .map(|b| Blob {
            dtype: b.dtype,
            data: &b.data,
        })
        .collect();
    encode(metadata, &borrowed, flags)
}

/// Decode and validate a frame. Every invariant is checked before any value is trusted.
pub fn decode(bytes: &[u8]) -> Result<DecodedFrame<'_>, FrameError> {
    decode_parts(bytes, bytes)
}

/// As [`decode`], for a frame in memory another process can write. The header, blob table and
/// metadata are copied once and only the copy is validated and read, so a range that passed the
/// checks cannot change afterwards. Blob contents are still read in place.
pub fn decode_shared(bytes: &[u8]) -> Result<DecodedFrame<'_>, FrameError> {
    if bytes.len() < HEADER_LEN {
        return decode_parts(bytes, bytes); // reports TooShort
    }
    let header = bytes[..HEADER_LEN].to_vec();
    let meta_len = get_u32(&header, 8) as usize;
    let blob_count = get_u32(&header, 12) as usize;
    let mut head = header;
    // Out-of-range counts are refused from the header alone, before anything past it is read.
    if meta_len <= MAX_META_BYTES && blob_count <= MAX_BLOBS {
        let end = (HEADER_LEN + blob_count * BLOB_ENTRY_LEN + meta_len).min(bytes.len());
        head.extend_from_slice(&bytes[HEADER_LEN..end]);
    }
    decode_parts(bytes, &head)
}

/// `head` holds the frame from its start through the metadata; `bytes` is the whole frame.
fn decode_parts<'a>(bytes: &'a [u8], head: &[u8]) -> Result<DecodedFrame<'a>, FrameError> {
    if bytes.len() < HEADER_LEN {
        return Err(FrameError::TooShort {
            need: HEADER_LEN,
            got: bytes.len(),
        });
    }
    if head[0..4] != MAGIC {
        let mut magic = [0u8; 4];
        magic.copy_from_slice(&head[0..4]);
        return Err(FrameError::BadMagic(magic));
    }
    let version = get_u16(head, 4);
    if version != VERSION {
        return Err(FrameError::UnsupportedVersion(version));
    }
    let flags = get_u16(head, 6);
    if flags & !KNOWN_FLAGS != 0 {
        return Err(FrameError::UnknownFlags(flags));
    }
    let meta_len_raw = get_u32(head, 8);
    let blob_count_raw = get_u32(head, 12);
    let meta_len =
        usize::try_from(meta_len_raw).map_err(|_| FrameError::MetaLenOutOfRange(meta_len_raw))?;
    let blob_count = usize::try_from(blob_count_raw)
        .map_err(|_| FrameError::BlobCountOutOfRange(blob_count_raw))?;
    if meta_len == 0 || meta_len > MAX_META_BYTES {
        return Err(FrameError::MetaLenOutOfRange(meta_len_raw));
    }
    if blob_count > MAX_BLOBS {
        return Err(FrameError::BlobCountOutOfRange(blob_count_raw));
    }
    if bytes.len() > MAX_FRAME_BYTES {
        return Err(FrameError::TooLarge(bytes.len()));
    }

    let table_end = HEADER_LEN
        .checked_add(
            blob_count
                .checked_mul(BLOB_ENTRY_LEN)
                .ok_or(FrameError::Overflow)?,
        )
        .ok_or(FrameError::Overflow)?;
    let meta_end = table_end
        .checked_add(meta_len)
        .ok_or(FrameError::Overflow)?;
    if meta_end > bytes.len() {
        return Err(FrameError::TruncatedMetadata);
    }
    let raw_start = align8(meta_end)?;
    if raw_start > bytes.len() {
        return Err(FrameError::TooShort {
            need: raw_start,
            got: bytes.len(),
        });
    }

    // Decode the metadata from an exact slice and require every byte to be consumed.
    let mut cursor = Cursor::new(&head[table_end..meta_end]);
    let mut de = rmp_serde::Deserializer::new(&mut cursor);
    let metadata =
        Value::deserialize(&mut de).map_err(|e| FrameError::MetadataDecode(e.to_string()))?;
    if cursor.position() as usize != meta_len {
        return Err(FrameError::TrailingMetadataBytes);
    }
    // Protocol sentinels (`$map`, `$undefined`) become real maps / Nil before anything reads the metadata.
    let metadata = restore_sentinels(metadata);

    let mut blobs = Vec::with_capacity(blob_count);
    let mut expected_offset = raw_start;
    for i in 0..blob_count {
        let at = HEADER_LEN + i * BLOB_ENTRY_LEN;
        let offset = get_u64(head, at);
        let byte_len = get_u64(head, at + 8);
        let dtype = DType::try_from(head[at + 16])?;
        if head[at + 17..at + BLOB_ENTRY_LEN].iter().any(|b| *b != 0) {
            return Err(FrameError::NonZeroBlobPad);
        }
        if !offset.is_multiple_of(8) {
            return Err(FrameError::MisalignedBlobOffset(offset));
        }
        let offset_usize = usize::try_from(offset).map_err(|_| FrameError::BlobOutOfRange {
            index: i,
            offset,
            byte_len,
        })?;
        if offset_usize < raw_start {
            return Err(FrameError::BlobBeforeRawSection {
                offset,
                raw_start: raw_start as u64,
            });
        }
        if offset_usize < expected_offset {
            return Err(FrameError::OverlappingBlob { index: i, offset });
        }
        if !byte_len.is_multiple_of(dtype.element_size() as u64) {
            return Err(FrameError::BlobLengthNotMultiple {
                index: i,
                dtype,
                byte_len,
            });
        }
        let end = offset_usize
            .checked_add(usize::try_from(byte_len).map_err(|_| FrameError::Overflow)?)
            .ok_or(FrameError::Overflow)?;
        if end > bytes.len() {
            return Err(FrameError::BlobOutOfRange {
                index: i,
                offset,
                byte_len,
            });
        }
        blobs.push(Blob {
            dtype,
            data: &bytes[offset_usize..end],
        });
        expected_offset = align8(end)?;
    }
    if expected_offset != bytes.len() {
        return Err(FrameError::TrailingBytes {
            expected: expected_offset,
            got: bytes.len(),
        });
    }

    Ok(DecodedFrame {
        version,
        flags,
        metadata,
        blobs,
    })
}

/// Convert a serializable value into a metadata `Value`. Structs become **named maps** (`to_vec_named`),
/// not positional tuples, so the TypeScript side can read `id` / `result` / `error` by key.
pub fn to_value<T: Serialize>(value: &T) -> Result<Value, FrameError> {
    let bytes =
        rmp_serde::to_vec_named(value).map_err(|e| FrameError::MetadataDecode(e.to_string()))?;
    rmp_serde::from_slice(&bytes).map_err(|e| FrameError::MetadataDecode(e.to_string()))
}

/// Convert a metadata `Value` back into a typed value.
pub fn from_value<T: DeserializeOwned>(value: &Value) -> Result<T, FrameError> {
    let bytes = rmp_serde::to_vec(value).map_err(|e| FrameError::MetadataDecode(e.to_string()))?;
    rmp_serde::from_slice(&bytes).map_err(|e| FrameError::MetadataDecode(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_metadata() -> Value {
        Value::Map(vec![
            (Value::String("method".into()), Value::String("echo".into())),
            (
                Value::String("params".into()),
                Value::Map(vec![
                    (Value::String("nested".into()), Value::Boolean(true)),
                    (Value::String("count".into()), Value::Integer(7.into())),
                ]),
            ),
        ])
    }

    #[test]
    fn encode_into_matches_encode_over_dirty_memory_and_respects_the_exact_size() {
        let (a, b) = ([1u8, 2, 3], [9u8; 13]);
        let blobs = [&a[..], &b[..], &[]].map(|data| Blob {
            dtype: DType::U8,
            data,
        });
        let expected = encode(&sample_metadata(), &blobs, FLAG_RESPONSE).unwrap();

        let mut exact = vec![0xFFu8; expected.len()];
        let n = encode_into(&sample_metadata(), &blobs, FLAG_RESPONSE, &mut exact).unwrap();
        assert_eq!((n, &exact), (expected.len(), &expected));

        let mut larger = vec![0xFFu8; expected.len() + 40];
        let n = encode_into(&sample_metadata(), &blobs, FLAG_RESPONSE, &mut larger).unwrap();
        assert_eq!(larger[..n], expected[..]);
        assert!(
            larger[n..].iter().all(|x| *x == 0xFF),
            "bytes past the frame are untouched"
        );

        let mut short = vec![0xFFu8; expected.len() - 1];
        assert_eq!(
            encode_into(&sample_metadata(), &blobs, FLAG_RESPONSE, &mut short),
            Err(FrameError::BufferTooSmall {
                need: expected.len(),
                got: expected.len() - 1
            })
        );
        assert!(
            short.iter().all(|x| *x == 0xFF),
            "a refused frame writes nothing"
        );
    }

    #[test]
    fn decode_shared_agrees_with_decode_on_good_truncated_and_corrupt_frames() {
        let data = [7u8; 24];
        let blob = Blob {
            dtype: DType::F64,
            data: &data,
        };
        let good = encode(&sample_metadata(), &[blob], 0).unwrap();
        let same = |bytes: &[u8]| {
            let seen = |r: Result<DecodedFrame<'_>, FrameError>| {
                r.map(|d| {
                    let blobs: Vec<_> =
                        d.blobs.iter().map(|b| (b.dtype, b.data.to_vec())).collect();
                    (d.flags, d.metadata, blobs)
                })
            };
            assert_eq!(seen(decode_shared(bytes)), seen(decode(bytes)));
        };
        same(&good);
        for n in 0..good.len() {
            same(&good[..n]);
        }
        // Every single-byte corruption gets the same verdict from both.
        for i in 0..good.len() {
            for flip in [0x01u8, 0x80, 0xFF] {
                let mut bad = good.clone();
                bad[i] ^= flip;
                same(&bad);
            }
        }
    }

    #[test]
    fn roundtrip_preserves_map_keys_and_all_blob_dtypes() {
        let f32s: [f32; 3] = [1.5, -2.25, 3.75];
        let u32s: [u32; 2] = [0xDEAD_BEEF, 42];
        let i32s: [i32; 2] = [-7, 9];
        let raw: [u8; 5] = [1, 2, 3, 4, 5];
        let blobs = vec![
            Blob {
                dtype: DType::F32,
                data: bytemuck_bytes(&f32s),
            },
            Blob {
                dtype: DType::U32,
                data: bytemuck_bytes(&u32s),
            },
            Blob {
                dtype: DType::I32,
                data: bytemuck_bytes(&i32s),
            },
            Blob {
                dtype: DType::U8,
                data: &raw,
            },
        ];
        let mut meta = sample_metadata();
        if let Value::Map(entries) = &mut meta {
            entries.push((Value::String("positions".into()), blob_ref(0)));
            entries.push((Value::String("indices".into()), blob_ref(1)));
            entries.push((Value::String("faceRanges".into()), blob_ref(2)));
            entries.push((Value::String("payload".into()), blob_ref(3)));
        }
        let bytes = encode(&meta, &blobs, FLAG_RESPONSE).expect("encode");
        let decoded = decode(&bytes).expect("decode");
        // Sentinels are restored on decode: a blob reference comes back as the raw map `{"$blob": i}`.
        assert_eq!(decoded.metadata, restore_sentinels(meta.clone()));
        assert_eq!(decoded.blobs.len(), 4);
        assert_eq!(decoded.blobs[0].dtype, DType::F32);
        assert_eq!(decoded.blobs[0].data, bytemuck_bytes(&f32s));
        assert_eq!(decoded.blobs[1].data, bytemuck_bytes(&u32s));
        assert_eq!(decoded.blobs[3].data, &raw);
        // Offsets are 8-byte aligned by construction.
        for blob in &decoded.blobs {
            let offset = blob.data.as_ptr() as usize - bytes.as_ptr() as usize;
            assert_eq!(offset % 8, 0);
        }
    }

    fn bytemuck_bytes<T>(values: &[T]) -> &[u8] {
        // SAFETY: T is one of the primitive numeric types used in this test, all bit patterns valid.
        unsafe {
            std::slice::from_raw_parts(values.as_ptr() as *const u8, std::mem::size_of_val(values))
        }
    }

    #[test]
    fn rejects_bad_magic_version_and_unknown_flags() {
        let bytes = encode(&sample_metadata(), &[], 0).expect("encode");
        let mut bad = bytes.clone();
        bad[0] = b'X';
        assert!(matches!(decode(&bad), Err(FrameError::BadMagic(_))));
        let mut bad = bytes.clone();
        bad[4] = 9;
        assert!(matches!(
            decode(&bad),
            Err(FrameError::UnsupportedVersion(9))
        ));
        let mut bad = bytes;
        bad[6] = 0x80;
        assert!(matches!(decode(&bad), Err(FrameError::UnknownFlags(0x80))));
    }

    #[test]
    fn rejects_misaligned_blob_and_dtype_length_mismatch() {
        let data: [u8; 4] = [1, 2, 3, 4];
        let bytes = encode(
            &sample_metadata(),
            &[Blob {
                dtype: DType::U8,
                data: &data,
            }],
            0,
        )
        .expect("encode");
        let mut misaligned = bytes.clone();
        let offset = get_u64(&misaligned, HEADER_LEN);
        put_u64(&mut misaligned, HEADER_LEN, offset + 1);
        assert!(matches!(
            decode(&misaligned),
            Err(FrameError::MisalignedBlobOffset(_)) | Err(FrameError::BlobBeforeRawSection { .. })
        ));

        let mut wrong_len = bytes;
        put_u64(&mut wrong_len, HEADER_LEN + 8, 3); // 3 bytes cannot be a U32 array element count
        wrong_len[HEADER_LEN + 16] = DType::U32 as u8;
        assert!(matches!(
            decode(&wrong_len),
            Err(FrameError::BlobLengthNotMultiple { .. })
        ));
    }

    #[test]
    fn rejects_truncated_and_trailing_frames() {
        let bytes = encode(&sample_metadata(), &[], 0).expect("encode");
        assert!(matches!(
            decode(&bytes[..bytes.len() - 1]),
            Err(FrameError::TruncatedMetadata)
                | Err(FrameError::TooShort { .. })
                | Err(FrameError::BlobOutOfRange { .. })
        ));
        let mut trailing = bytes;
        trailing.push(0);
        assert!(matches!(
            decode(&trailing),
            Err(FrameError::TrailingBytes { .. })
        ));
    }

    #[test]
    fn sentinels_restore_maps_and_undefined() {
        // `$map` becomes a real map, `$undefined` becomes Nil, nested values are restored too.
        let tagged = Value::Map(vec![
            (
                Value::String("m".into()),
                js_map(vec![(Value::String("a".into()), Value::Integer(1.into()))]),
            ),
            (Value::String("u".into()), js_undefined()),
            (
                Value::String("arr".into()),
                Value::Array(vec![
                    Value::Integer(1.into()),
                    js_undefined(),
                    js_map(vec![]),
                ]),
            ),
            (
                Value::String("plain".into()),
                Value::Map(vec![(Value::String("b".into()), Value::Boolean(true))]),
            ),
        ]);
        let bytes = encode(&tagged, &[], 0).expect("encode");
        let decoded = decode(&bytes).expect("decode");
        let expected = Value::Map(vec![
            (
                Value::String("m".into()),
                Value::Map(vec![(Value::String("a".into()), Value::Integer(1.into()))]),
            ),
            (Value::String("u".into()), Value::Nil),
            (
                Value::String("arr".into()),
                Value::Array(vec![
                    Value::Integer(1.into()),
                    Value::Nil,
                    Value::Map(vec![]),
                ]),
            ),
            (
                Value::String("plain".into()),
                Value::Map(vec![(Value::String("b".into()), Value::Boolean(true))]),
            ),
        ]);
        assert_eq!(decoded.metadata, expected);
        // A malformed `$map` is left as an ordinary map, never lost.
        let malformed = Value::Map(vec![(
            Value::String(MAP_KEY.into()),
            Value::Integer(9.into()),
        )]);
        assert_eq!(restore_sentinels(malformed.clone()), malformed);
        // A plain map with an unrelated key is untouched.
        let plain = Value::Map(vec![(Value::String("x".into()), Value::Boolean(false))]);
        assert_eq!(restore_sentinels(plain.clone()), plain);
        // `$map` holding `$blob` restores to a blob reference that `as_blob_ref` reads.
        assert_eq!(as_blob_ref(&blob_ref(5)), Some(5));
    }

    #[test]
    fn typed_value_helpers_roundtrip() {
        #[derive(Serialize, Deserialize, PartialEq, Debug)]
        struct Example {
            name: String,
            count: u64,
            ok: bool,
        }
        let value = Example {
            name: "thread".into(),
            count: 12,
            ok: true,
        };
        let meta = to_value(&value).expect("to_value");
        let back: Example = from_value(&meta).expect("from_value");
        assert_eq!(back, value);
        assert_eq!(as_blob_ref(&blob_ref(3)), Some(3));
        assert_eq!(as_blob_ref(&Value::Integer(3.into())), None);
    }
}
