//! The property the `craft_frame_decode` fuzz target checks (`native/fuzz`, ADR 1002), run on the
//! stable toolchain over valid frames and mutations of them. The fuzz target is the real search
//! (coverage-guided, on Linux in CI); this test keeps the property checked where libFuzzer cannot
//! build (Windows without the MSVC AddressSanitizer runtime) and on every `cargo test`.
//!
//! Property: decoding any bytes returns a frame or an error and never panics; a frame that
//! decodes re-encodes to bytes that decode and re-encode to the same bytes.

use craft_protocol::frame::{
    blob_ref, decode, decode_shared, encode, from_value, restore_sentinels, Blob, DType,
};
use craft_protocol::rpc::{RpcRequest, RpcResponse};
use rmpv::Value;

/// The fuzz target's body, kept identical to `native/fuzz/fuzz_targets/craft_frame_decode.rs`.
fn check(data: &[u8]) -> Result<bool, String> {
    let _ = decode_shared(data);
    let Ok(frame) = decode(data) else {
        return Ok(false);
    };
    let _ = from_value::<RpcRequest>(&frame.metadata);
    let _ = from_value::<RpcResponse>(&frame.metadata);
    let _ = restore_sentinels(frame.metadata.clone());
    let Ok(once) = encode(&frame.metadata, &frame.blobs, frame.flags) else {
        return Ok(true);
    };
    let again = decode(&once).map_err(|e| format!("re-encoded frame does not decode: {e:?}"))?;
    let twice = encode(&again.metadata, &again.blobs, again.flags)
        .map_err(|e| format!("does not encode again: {e:?}"))?;
    if once != twice {
        return Err("decode/encode is not stable".into());
    }
    Ok(true)
}

/// xorshift64*: deterministic, so a failure names its iteration and reproduces.
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 >> 12;
        self.0 ^= self.0 << 25;
        self.0 ^= self.0 >> 27;
        self.0.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    fn below(&mut self, n: usize) -> usize {
        (self.next() % n.max(1) as u64) as usize
    }
}

fn seeds() -> Vec<Vec<u8>> {
    let f32s: Vec<u8> = [1.5f32, f32::NAN, -0.0, f32::INFINITY]
        .iter()
        .flat_map(|v| v.to_le_bytes())
        .collect();
    let u16s: Vec<u8> = (0u16..9).flat_map(|v| v.to_le_bytes()).collect();
    let request = Value::Map(vec![
        (Value::from("id"), Value::from(7u64)),
        (Value::from("method"), Value::from("igesReadProbe")),
        (
            Value::from("args"),
            Value::Array(vec![
                blob_ref(0),
                blob_ref(1),
                Value::from(f64::NAN),
                Value::Nil,
            ]),
        ),
    ]);
    let response = Value::Map(vec![
        (Value::from("id"), Value::from(7u64)),
        (
            Value::from("result"),
            Value::Map(vec![(Value::from("faces"), Value::from(5))]),
        ),
    ]);
    let blobs = [
        Blob {
            dtype: DType::F32,
            data: &f32s,
        },
        Blob {
            dtype: DType::U16,
            data: &u16s,
        },
    ];
    let mut out = vec![
        encode(&request, &blobs, 0).expect("request seed"),
        encode(&request, &[], 0).expect("no-blob seed"),
        encode(&response, &blobs[..1], 0).expect("response seed"),
        encode(&Value::Nil, &[], 0).expect("nil seed"),
    ];
    out.retain(|f| decode(f).is_ok());
    assert_eq!(out.len(), 4, "every seed is a valid frame");
    out
}

fn mutate(rng: &mut Rng, frame: &[u8]) -> Vec<u8> {
    let mut f = frame.to_vec();
    for _ in 0..1 + rng.below(4) {
        match rng.below(7) {
            0 if !f.is_empty() => {
                let i = rng.below(f.len());
                f[i] ^= 1 << rng.below(8);
            }
            1 if !f.is_empty() => {
                let i = rng.below(f.len());
                f[i] = [0x00, 0xFF, 0x7F, 0x80, 0xC1, 0xDD][rng.below(6)];
            }
            2 => f.truncate(rng.below(f.len() + 1)),
            3 => {
                let i = rng.below(f.len() + 1);
                let extra: Vec<u8> = (0..1 + rng.below(16)).map(|_| rng.next() as u8).collect();
                f.splice(i..i, extra);
            }
            // A 32-bit field (header lengths and counts, blob offsets) set to an extreme.
            4 if f.len() >= 4 => {
                let i = rng.below(f.len() - 3) & !3;
                let v = [0u32, 1, u32::MAX, 0x7FFF_FFFF, 0x1000_0000][rng.below(5)];
                f[i..i + 4].copy_from_slice(&v.to_le_bytes());
            }
            5 if f.len() > 1 => {
                let i = rng.below(f.len());
                let n = rng.below(f.len() - i);
                f.drain(i..i + n);
            }
            _ => f.extend((0..rng.below(32)).map(|_| rng.next() as u8)),
        }
    }
    f
}

#[test]
fn mutated_and_random_frames_never_break_decoding() {
    let seeds = seeds();
    let mut rng = Rng(0x3DCF_2026_1222);
    let (mut decoded, mut total) = (0usize, 0usize);
    for i in 0..200_000 {
        let input = if i % 10 == 0 {
            (0..rng.below(256)).map(|_| rng.next() as u8).collect()
        } else {
            let seed = &seeds[rng.below(seeds.len())];
            mutate(&mut rng, seed)
        };
        let result = std::panic::catch_unwind(|| check(&input));
        match result {
            Ok(Ok(ok)) => decoded += ok as usize,
            Ok(Err(e)) => panic!("iteration {i}: {e}; input {input:02x?}"),
            Err(_) => panic!("iteration {i}: decoding panicked; input {input:02x?}"),
        }
        total += 1;
    }
    // A mutation test where nothing decodes only exercised the first check (AGENTS.md §3.1).
    assert!(decoded > 1_000, "only {decoded} of {total} inputs decoded");
    println!("{decoded} of {total} inputs decoded");
}
