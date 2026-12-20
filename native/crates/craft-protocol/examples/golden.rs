//! Emits canonical CraftFrame vectors as hex so the TypeScript codec can be checked byte-for-byte
//! against the Rust implementation. Run: cargo run -p craft-protocol --example golden

use craft_protocol::frame::{blob_ref, encode, Blob, DType, FLAG_RESPONSE};
use rmpv::Value;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn main() {
    // Vector 1: metadata with nested Map and a single F32 blob.
    let f32s: [f32; 2] = [1.5, -2.25];
    let bytes: &[u8] = unsafe {
        std::slice::from_raw_parts(f32s.as_ptr() as *const u8, std::mem::size_of_val(&f32s))
    };
    let metadata = Value::Map(vec![
        (Value::String("method".into()), Value::String("echoBlobs".into())),
        (
            Value::String("params".into()),
            Value::Map(vec![
                (Value::String("positions".into()), blob_ref(0)),
                (Value::String("n".into()), Value::Integer(7.into())),
            ]),
        ),
    ]);
    println!("VECTOR1={}", hex(&encode(&metadata, &[Blob { dtype: DType::F32, data: bytes }], FLAG_RESPONSE).unwrap()));

    // Vector 2: empty blobs, nested Map preserved, boolean + string.
    let metadata2 = Value::Map(vec![
        (Value::String("ok".into()), Value::Boolean(true)),
        (Value::String("map".into()), Value::Map(vec![
            (Value::String("a".into()), Value::Integer(1.into())),
            (Value::String("b".into()), Value::String("z".into())),
        ])),
    ]);
    println!("VECTOR2={}", hex(&encode(&metadata2, &[], 0).unwrap()));
}
