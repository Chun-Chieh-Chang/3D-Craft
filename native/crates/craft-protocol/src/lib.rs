//! Layer 0 of the 3D-Craft native backend: the wire protocol shared by every hop of the chain
//! `EngineTransport → Tauri IPC → craft-host → craft-worker` (roadmap §2.1).
//!
//! Pure Rust, no OCCT / OS dependencies: both the host and the worker can use it, and it can be
//! tested without the native toolchain.

pub mod frame;
pub mod rpc;

pub use frame::{
    as_blob_ref, blob_ref, decode, encode, encode_owned, js_map, js_undefined, restore_sentinels,
    Blob, DType, FrameError, OwnedBlob, FLAG_ERROR, FLAG_PROGRESS, FLAG_RESPONSE, MAGIC, MAP_KEY,
    UNDEFINED_KEY, VERSION,
};
pub use rpc::{method, parse_locale, RpcError, RpcProgress, RpcRequest, RpcResponse};
