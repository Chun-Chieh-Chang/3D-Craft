//! The request/response envelope carried inside a `CraftFrame`'s MessagePack metadata.
//!
//! One UI operation crosses IPC once (roadmap §1.1): a `RpcRequest` names a single coarse-grained
//! method and its arguments; a `RpcResponse` carries either the result or a structured error whose
//! `name` maps onto the front end's `KernelCrash` / `JobStopped` handling (`apps/web/src/worker/crash.ts`).

use serde::{Deserialize, Serialize};

/// A request from `EngineTransport` to a worker. `id` correlates concurrent calls on one channel.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RpcRequest {
    pub id: u64,
    pub method: String,
    /// Positional arguments. Typed-array arguments are `{"$blob": index}` markers resolved against
    /// the frame's raw section by [`crate::frame::as_blob_ref`].
    pub args: Vec<rmpv::Value>,
}

/// A structured error. `name` is the JavaScript error name the page must see.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RpcError {
    pub name: String,
    pub message: String,
}

impl RpcError {
    pub fn new(name: impl Into<String>, message: impl Into<String>) -> Self {
        Self { name: name.into(), message: message.into() }
    }
    /// The crash name understood by `isWorkerCrash` on the page.
    pub fn crash(message: impl Into<String>) -> Self {
        Self::new("KernelCrash", message)
    }
    /// A canceled or timed-out ephemeral job (`JobStopped('cancelled' | 'time')`).
    pub fn job_stopped(reason: &str) -> Self {
        Self::new("JobStopped", reason)
    }
    /// An invalid argument refused at the boundary — never silently coerced (`AGENTS.md` §2.1).
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new("TypeError", message)
    }
}

/// A response. Exactly one of `result` / `error` is significant; `FLAG_ERROR` on the frame tells
/// the decoder which to read.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RpcResponse {
    pub id: u64,
    pub result: Option<rmpv::Value>,
    pub error: Option<RpcError>,
}

impl RpcResponse {
    pub fn ok(id: u64, result: rmpv::Value) -> Self {
        Self { id, result: Some(result), error: None }
    }
    pub fn err(id: u64, error: RpcError) -> Self {
        Self { id, result: None, error: Some(error) }
    }
    /// Whether this response is well-formed: exactly one of result/error.
    pub fn is_well_formed(&self) -> bool {
        self.result.is_some() != self.error.is_some()
    }
}

/// The first methods routed to the native worker in M1 (dual-write sync mode, roadmap §3).
pub mod method {
    pub const INIT: &str = "init";
    pub const SET_LOCALE: &str = "setLocale";
    pub const SET_BLOBS: &str = "setBlobs";
    pub const ADD_BLOB: &str = "addBlob";
    /// A large binary round-trip used by the `< 8 ms` transport benchmark; echoes its blob back.
    pub const ECHO_BLOBS: &str = "echoBlobs";
    /// Allocates real OS memory through the kernel so the high-water supervisor can be tested.
    pub const ALLOCATE_PROBE: &str = "allocateProbe";
    /// Reports the worker's true OS memory baseline and current usage.
    pub const MEMORY_PROBE: &str = "memoryProbe";
    /// Retains real committed OS pages across calls (high-water supervisor test).
    pub const RETAIN_PROBE: &str = "retainProbe";
    /// Releases all retained probe pages.
    pub const RELEASE_PROBE: &str = "releaseProbe";
}

/// Locales the worker accepts. A different value is refused, not defaulted.
pub fn parse_locale(value: &rmpv::Value) -> Result<String, RpcError> {
    value
        .as_str()
        .filter(|s| *s == "zh-TW" || *s == "en")
        .map(str::to_owned)
        .ok_or_else(|| RpcError::invalid_input("locale must be 'zh-TW' or 'en'"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::frame::{decode, encode, from_value, to_value, FLAG_ERROR, FLAG_RESPONSE};

    #[test]
    fn rpc_request_roundtrips_through_a_frame() {
        let req = RpcRequest {
            id: 42,
            method: method::SET_LOCALE.into(),
            args: vec![rmpv::Value::String("zh-TW".into())],
        };
        let meta = to_value(&req).expect("to_value");
        let bytes = encode(&meta, &[], 0).expect("encode");
        let decoded = decode(&bytes).expect("decode");
        let back: RpcRequest = from_value(&decoded.metadata).expect("from_value");
        assert_eq!(back, req);
    }

    #[test]
    fn response_well_formedness_and_crash_names() {
        let ok = RpcResponse::ok(1, rmpv::Value::Boolean(true));
        assert!(ok.is_well_formed());
        let bad = RpcResponse { id: 1, result: None, error: None };
        assert!(!bad.is_well_formed());
        assert_eq!(RpcError::crash("trap").name, "KernelCrash");
        assert_eq!(RpcError::job_stopped("time").name, "JobStopped");
        let frame = encode(&to_value(&ok).unwrap(), &[], FLAG_RESPONSE).unwrap();
        assert_eq!(decode(&frame).unwrap().flags & FLAG_ERROR, 0);
    }
}
