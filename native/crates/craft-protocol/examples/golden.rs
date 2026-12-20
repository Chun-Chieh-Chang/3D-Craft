//! Emits canonical CraftFrame vectors as hex so the TypeScript codec can be checked byte-for-byte
//! against the Rust implementation. Run: cargo run -p craft-protocol --example golden
//!
//! Vectors follow the type-restore rules of roadmap §1.2 (2026-12-20): a JS `Map` is the tagged
//! `{"$map": [[k, v], ...]}` form and an explicit `undefined` is `{"$undefined": true}`.

use craft_protocol::frame::{blob_ref, encode, js_map, js_undefined, Blob, DType, FLAG_RESPONSE};
use rmpv::Value;

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn s(text: &str) -> Value {
    Value::String(text.into())
}

fn main() {
    // Vector 1: request metadata — plain object with a nested plain object holding a blob reference.
    let f32s: [f32; 2] = [1.5, -2.25];
    let bytes: &[u8] = unsafe {
        std::slice::from_raw_parts(f32s.as_ptr() as *const u8, std::mem::size_of_val(&f32s))
    };
    let metadata = Value::Map(vec![
        (s("method"), s("echoBlobs")),
        (
            s("params"),
            Value::Map(vec![
                (s("positions"), blob_ref(0)),
                (s("n"), Value::Integer(7.into())),
            ]),
        ),
    ]);
    println!(
        "VECTOR1={}",
        hex(&encode(
            &metadata,
            &[Blob {
                dtype: DType::F32,
                data: bytes
            }],
            FLAG_RESPONSE
        )
        .unwrap())
    );

    // Vector 2: a real JS Map (tagged) next to a plain object, no blobs.
    let metadata2 = Value::Map(vec![
        (s("ok"), Value::Boolean(true)),
        (
            s("map"),
            js_map(vec![(s("a"), Value::Integer(1.into())), (s("b"), s("z"))]),
        ),
    ]);
    println!("VECTOR2={}", hex(&encode(&metadata2, &[], 0).unwrap()));

    // Vector 3: the value domain — undefined, null, NaN, Infinity, integers vs floats, empty containers.
    let metadata3 = Value::Map(vec![
        (s("u"), js_undefined()),
        (s("n"), Value::Nil),
        (s("nan"), Value::F64(f64::NAN)),
        (s("inf"), Value::F64(f64::INFINITY)),
        (s("f"), Value::F64(1.5)),
        (s("i"), Value::Integer(3.into())),
        (s("neg"), Value::Integer((-5).into())),
        (s("emptyMap"), js_map(vec![])),
        (s("emptyObj"), Value::Map(vec![])),
        (
            s("arr"),
            Value::Array(vec![
                Value::Integer(1.into()),
                js_undefined(),
                Value::Integer(3.into()),
            ]),
        ),
    ]);
    println!("VECTOR3={}", hex(&encode(&metadata3, &[], 0).unwrap()));
}
