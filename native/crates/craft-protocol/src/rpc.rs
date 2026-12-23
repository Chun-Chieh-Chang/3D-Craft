//! The request/response envelope carried inside a `CraftFrame`'s MessagePack metadata.
//!
//! One UI operation crosses IPC once (roadmap §1.1): a `RpcRequest` names a single coarse-grained
//! method and its arguments; a `RpcResponse` carries either the result or a structured error whose
//! `name` maps onto the front end's `KernelCrash` / `JobStopped` handling (`apps/web/src/worker/crash.ts`).
//!
//! Review 2026-12-20 (decision Q5): `RpcError` carries a structured `code` and `params` so a
//! `JobStopped` reason (`cancelled` / `time` / `crashed`) is never smuggled inside `message`.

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

/// A structured error. `name` is the JavaScript error name the page must see; `code` is a stable
/// machine-readable reason and `params` carries structured detail (never localised text).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RpcError {
    pub name: String,
    pub message: String,
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub params: Option<rmpv::Value>,
}

impl RpcError {
    pub fn new(name: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            name: name.into(),
            message: message.into(),
            code: None,
            params: None,
        }
    }
    /// The crash name understood by `isWorkerCrash` on the page.
    pub fn crash(message: impl Into<String>) -> Self {
        Self::new("KernelCrash", message)
    }
    /// A canceled, timed-out or crashed ephemeral job: `JobStopped` with `reason` in `code`.
    pub fn job_stopped(reason: &str) -> Self {
        Self::new("JobStopped", reason).with_code(reason)
    }
    /// An invalid argument refused at the boundary — never silently coerced (`AGENTS.md` §2.1).
    pub fn invalid_input(message: impl Into<String>) -> Self {
        Self::new("TypeError", message)
    }
    pub fn with_code(mut self, code: impl Into<String>) -> Self {
        self.code = Some(code.into());
        self
    }
    pub fn with_params(mut self, params: rmpv::Value) -> Self {
        self.params = Some(params);
        self
    }
}

/// A response. Exactly one of `result` / `error` is significant; `FLAG_ERROR` on the frame tells
/// the decoder which to read. `private_bytes` is the worker's own `PrivateUsage` at the time the
/// response was produced (ground truth, `AGENTS.md` §3.1), piggybacked so the supervisor never
/// needs a second round trip to decide a hot-swap.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RpcResponse {
    pub id: u64,
    pub result: Option<rmpv::Value>,
    pub error: Option<RpcError>,
    #[serde(default)]
    pub private_bytes: Option<u64>,
    /// What OCCT reported while it worked on this request; for diagnosis, not localised.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub messages: Vec<RpcMessage>,
    /// Messages beyond the worker's limit, not in `messages`.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub messages_dropped: u64,
}

fn is_zero(n: &u64) -> bool {
    *n == 0
}

/// One OCCT message. `gravity` is `info`, `warning`, `alarm` or `fail`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RpcMessage {
    pub gravity: String,
    pub text: String,
}

impl RpcResponse {
    pub fn ok(id: u64, result: rmpv::Value) -> Self {
        Self {
            id,
            result: Some(result),
            error: None,
            private_bytes: None,
            messages: vec![],
            messages_dropped: 0,
        }
    }
    pub fn err(id: u64, error: RpcError) -> Self {
        Self {
            id,
            result: None,
            error: Some(error),
            private_bytes: None,
            messages: vec![],
            messages_dropped: 0,
        }
    }
    pub fn with_private_bytes(mut self, bytes: u64) -> Self {
        self.private_bytes = Some(bytes);
        self
    }
    /// Whether this response is well-formed: exactly one of result/error.
    pub fn is_well_formed(&self) -> bool {
        self.result.is_some() != self.error.is_some()
    }
}

/// A progress notification carried by a frame with `FLAG_PROGRESS` on the same channel as the
/// request it belongs to (`id`), before the final response. Never a final answer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RpcProgress {
    pub id: u64,
    pub value: f64,
    #[serde(default)]
    pub label: Option<String>,
}

/// Environment variable with the only folder a file-reading job may use (ADR 1002).
pub const JOB_FOLDER: &str = "CRAFT_JOB_FOLDER";

/// The first methods routed to the native worker in M1 (dual-write sync mode, roadmap §3).
pub mod method {
    /// Methods that hand a file to an OCCT reader. A worker outside the sandbox refuses them (ADR 1002).
    pub fn reads_files(name: &str) -> bool {
        matches!(
            name,
            PROBE_IGES | READ_STEP_ASSEMBLY | IGES_READ_PROBE | SHAPE_READ_PROBE
        )
    }

    pub const INIT: &str = "init";
    pub const SET_LOCALE: &str = "setLocale";
    pub const SET_BLOBS: &str = "setBlobs";
    pub const ADD_BLOB: &str = "addBlob";
    /// Drop blobs from the worker's session map (mirrored by the host; the release half of `setBlobs`).
    pub const REMOVE_BLOBS: &str = "removeBlobs";
    /// Keep only these rebuilt-part keys in the session (`retainParts`, mirrored by the host).
    pub const RETAIN_PARTS: &str = "retainParts";
    /// A large binary round-trip used by the transport benchmark; echoes its blob back.
    pub const ECHO_BLOBS: &str = "echoBlobs";
    /// Allocates real OS memory through the kernel so the high-water supervisor can be tested.
    pub const ALLOCATE_PROBE: &str = "allocateProbe";
    /// Reports the worker's true OS memory baseline and current usage.
    pub const MEMORY_PROBE: &str = "memoryProbe";
    /// Retains real committed OS pages across calls (high-water supervisor test).
    pub const RETAIN_PROBE: &str = "retainProbe";
    /// Releases all retained probe pages.
    pub const RELEASE_PROBE: &str = "releaseProbe";
    /// Runs one real 4-start helical thread boolean through the kernel (hot-swap test workload).
    pub const BOOLEAN_PROBE: &str = "booleanProbe";
    /// Ends the worker process fatally (crash-injection test; never a mock error).
    pub const CRASH_PROBE: &str = "crashProbe";
    /// Busy-waits for `ms` milliseconds, uninterruptible (cancel-while-running test).
    pub const SPIN_PROBE: &str = "spinProbe";
    /// Emits `steps` progress frames (0..=1) and then a final answer (progress multiplexing test).
    pub const PROGRESS_PROBE: &str = "progressProbe";
    /// Reports the worker's session mirror (`locale`, blob keys, retained parts): swap tests.
    pub const SESSION_PROBE: &str = "sessionProbe";
    /// Writes `count` bytes to standard output in four ways, then answers (reply channel test).
    pub const STDOUT_PROBE: &str = "stdoutProbe";
    /// Sends `count` messages through OCCT's messenger, info, warning, alarm and fail in turn (test).
    pub const MESSAGE_PROBE: &str = "messageProbe";
    /// Tries the IGES file in blob 0 before it is imported (F2.2): what it holds, or a refusal. With
    /// `true` as the second argument the volume too, to compare the engines.
    pub const PROBE_IGES: &str = "probeIges";
    /// The structure of the assembly STEP file in blob 0 (F2.8), each part written as a STEP file of its own: `stepAssemblyPlan`
    /// in packages/io/src/stepAssembly.ts. Arguments: the blob, the code page of the user's language (a WHATWG label) and the
    /// name of a part without one (`{n}` its number).
    pub const READ_STEP_ASSEMBLY: &str = "readStepAssembly";
    /// Reads the `BinTools` shape in blob 0 and writes it back (file fuzz test).
    pub const SHAPE_READ_PROBE: &str = "shapeReadProbe";
    /// Reads the IGES file in blob 0 with OCCT's reader and counts what it found (message test).
    pub const IGES_READ_PROBE: &str = "igesReadProbe";
    /// Host → worker only: map the page's shared buffers, `[request, reply, capacity, epoch]` with
    /// section handles already duplicated into the worker (ADR 1000).
    pub const MAP_SHARED: &str = "mapShared";
    /// Host → worker only: run the request frame in the shared buffer, `[length, epoch]`. Answers
    /// `[length, isError]`; length 0 means the reply did not fit and is carried as blob 0.
    pub const CALL_SHARED: &str = "callShared";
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
    use crate::frame::{
        decode, encode, from_value, to_value, FLAG_ERROR, FLAG_PROGRESS, FLAG_RESPONSE,
    };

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
    fn blob_ref_arguments_survive_the_request_roundtrip() {
        let req = RpcRequest {
            id: 7,
            method: method::ADD_BLOB.into(),
            args: vec![rmpv::Value::String("abc".into()), crate::frame::blob_ref(0)],
        };
        let meta = to_value(&req).expect("to_value");
        let bytes = encode(&meta, &[], 0).expect("encode");
        let decoded = decode(&bytes).expect("decode");
        let back: RpcRequest = from_value(&decoded.metadata).expect("from_value");
        assert_eq!(back.args.len(), 2, "args: {:?}", back.args);
        assert_eq!(back.args[0].as_str(), Some("abc"));
        assert_eq!(
            crate::frame::as_blob_ref(&back.args[1]),
            Some(0),
            "arg: {:?}",
            back.args[1]
        );
    }

    #[test]
    fn messages_travel_with_a_response_and_cost_nothing_when_there_are_none() {
        let mut response = RpcResponse::ok(1, rmpv::Value::Boolean(true));
        let plain = to_value(&response).unwrap();
        assert!(!plain.to_string().contains("messages"), "{plain}");
        assert_eq!(from_value::<RpcResponse>(&plain).unwrap(), response);
        response.messages.push(RpcMessage {
            gravity: "warning".into(),
            text: "loose face".into(),
        });
        response.messages_dropped = 3;
        let back: RpcResponse = from_value(&to_value(&response).unwrap()).unwrap();
        assert_eq!(back, response);
    }

    #[test]
    fn response_well_formedness_and_crash_names() {
        let ok = RpcResponse::ok(1, rmpv::Value::Boolean(true)).with_private_bytes(1234);
        assert!(ok.is_well_formed());
        assert_eq!(ok.private_bytes, Some(1234));
        let bad = RpcResponse {
            id: 1,
            result: None,
            error: None,
            private_bytes: None,
            messages: vec![],
            messages_dropped: 0,
        };
        assert!(!bad.is_well_formed());
        assert_eq!(RpcError::crash("trap").name, "KernelCrash");
        let stopped = RpcError::job_stopped("time");
        assert_eq!(stopped.name, "JobStopped");
        assert_eq!(stopped.code.as_deref(), Some("time"));
        let coded = RpcError::invalid_input("bad")
            .with_code("badArgument")
            .with_params(rmpv::Value::from(3u64));
        assert_eq!(coded.code.as_deref(), Some("badArgument"));
        assert_eq!(coded.params, Some(rmpv::Value::from(3u64)));
        let frame = encode(&to_value(&ok).unwrap(), &[], FLAG_RESPONSE).unwrap();
        assert_eq!(decode(&frame).unwrap().flags & FLAG_ERROR, 0);
    }

    #[test]
    fn responses_encode_as_named_maps_the_page_can_read() {
        // The TypeScript side reads `id` / `result` / `error` by key: the envelope must be a map, not a tuple.
        let ok = RpcResponse::ok(9, rmpv::Value::Boolean(true)).with_private_bytes(77);
        let value = to_value(&ok).expect("to_value");
        let entries = match &value {
            rmpv::Value::Map(entries) => entries,
            other => panic!("response must encode as a map, got {other:?}"),
        };
        let keys: Vec<&str> = entries.iter().filter_map(|(k, _)| k.as_str()).collect();
        assert_eq!(keys, vec!["id", "result", "error", "private_bytes"]);
        assert_eq!(
            entries
                .iter()
                .find(|(k, _)| k.as_str() == Some("id"))
                .unwrap()
                .1
                .as_u64(),
            Some(9)
        );
        assert_eq!(
            entries
                .iter()
                .find(|(k, _)| k.as_str() == Some("private_bytes"))
                .unwrap()
                .1
                .as_u64(),
            Some(77)
        );

        let err = RpcResponse::err(
            9,
            RpcError::job_stopped("cancelled").with_params(rmpv::Value::from(5u64)),
        );
        let value = to_value(&err).expect("to_value");
        let error_map = match value {
            rmpv::Value::Map(entries) => {
                entries
                    .into_iter()
                    .find(|(k, _)| k.as_str() == Some("error"))
                    .unwrap()
                    .1
            }
            other => panic!("map expected, got {other:?}"),
        };
        let error_entries = match error_map {
            rmpv::Value::Map(e) => e,
            other => panic!("error must be a map, got {other:?}"),
        };
        let get = |key: &str| {
            error_entries
                .iter()
                .find(|(k, _)| k.as_str() == Some(key))
                .unwrap()
                .1
                .clone()
        };
        assert_eq!(get("name").as_str(), Some("JobStopped"));
        assert_eq!(get("code").as_str(), Some("cancelled"));
        assert_eq!(get("params").as_u64(), Some(5));
    }

    #[test]
    fn progress_notifications_roundtrip() {
        let progress = RpcProgress {
            id: 4,
            value: 0.25,
            label: Some("frame 3".into()),
        };
        let meta = to_value(&progress).expect("to_value");
        let bytes = encode(&meta, &[], FLAG_PROGRESS).expect("encode");
        let decoded = decode(&bytes).expect("decode");
        assert_eq!(decoded.flags, FLAG_PROGRESS);
        let back: RpcProgress = from_value(&decoded.metadata).expect("from_value");
        assert_eq!(back, progress);
    }
}
