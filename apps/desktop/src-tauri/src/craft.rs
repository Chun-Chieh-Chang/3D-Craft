//! Native backend bridge (M1): Tauri v2 raw binary IPC to the `craft-host` supervisor.
//!
//! The page sends a `CraftFrame` (magic `3DCF`, MessagePack `RpcRequest` metadata, raw blobs) as
//! the raw request body and receives a `CraftFrame` (`RpcResponse` metadata + raw blobs) as the
//! raw response — bypassing WebView2's JSON string parsing entirely (roadmap §1.1 / M1).
//!
//! The supervisor owns the persistent `craft-worker` (with warm-standby hot-swap), ephemeral job
//! workers and the Job Object orphan defense. It is mounted once as Tauri managed state.

use std::sync::Arc;

use craft_host::{Supervisor, DEFAULT_HEAP_GROWTH_LIMIT};
use craft_protocol::frame::{self, decode, encode_owned, OwnedBlob, FLAG_ERROR, FLAG_RESPONSE};
use craft_protocol::rpc::{RpcError, RpcRequest, RpcResponse};

/// The shared supervisor mounted as Tauri state.
pub struct CraftState {
    pub supervisor: Arc<Supervisor>,
}

impl CraftState {
    /// Build the state with the default worker locator and growth limit. Returns an error string
    /// (never panics) so a startup failure is reported instead of crashing the window.
    pub fn init() -> Result<Self, String> {
        let supervisor = Supervisor::new(Supervisor::default_worker_path(), DEFAULT_HEAP_GROWTH_LIMIT)
            .map_err(|e| format!("craft-host init failed: {e}"))?;
        Ok(Self { supervisor: Arc::new(supervisor) })
    }
}

/// Encode one routed reply (`RpcResponse` + blobs) as a `CraftFrame` with `FLAG_RESPONSE`, plus
/// `FLAG_ERROR` when the response is an error.
fn encode_reply(response: &RpcResponse, blobs: &[OwnedBlob], is_error: bool) -> Result<Vec<u8>, String> {
    let meta = frame::to_value(response).map_err(|e| format!("encode response metadata: {e}"))?;
    let flags = FLAG_RESPONSE | if is_error { FLAG_ERROR } else { 0 };
    encode_owned(&meta, blobs, flags).map_err(|e| format!("encode reply frame: {e}"))
}

/// Decode a request `CraftFrame` into its `RpcRequest` plus raw blobs.
///
/// An error here is a protocol violation on the page side; we surface it as an `RpcResponse`
/// error frame (id 0) so the caller always gets a well-formed reply rather than a thrown string.
fn decode_request(bytes: &[u8]) -> Result<(RpcRequest, Vec<OwnedBlob>), Vec<u8>> {
    let err_frame = |message: String| -> Vec<u8> {
        let response = RpcResponse::err(0, RpcError::invalid_input(message));
        encode_reply(&response, &[], true).unwrap_or_else(|_| Vec::new())
    };
    let decoded = match decode(bytes) {
        Ok(d) => d,
        Err(e) => return Err(err_frame(format!("invalid request frame: {e}"))),
    };
    let request: RpcRequest = match frame::from_value(&decoded.metadata) {
        Ok(r) => r,
        Err(e) => return Err(err_frame(format!("invalid request metadata: {e}"))),
    };
    let blobs: Vec<OwnedBlob> = decoded.blobs.iter().map(OwnedBlob::from_blob).collect();
    Ok((request, blobs))
}

/// Route one decoded request to the persistent worker and turn the routed reply into a frame.
fn route(invoke: impl FnOnce(&str, Vec<rmpv::Value>, &[OwnedBlob]) -> std::io::Result<craft_host::RoutedReply>, request: RpcRequest, blobs: &[OwnedBlob]) -> Vec<u8> {
    let id = request.id;
    match invoke(&request.method, request.args, blobs) {
        Ok(reply) => {
            let response = reply.response;
            // Preserve the request id end-to-end even if a routed error carried another id.
            let response = RpcResponse { id, result: response.result, error: response.error };
            encode_reply(&response, &reply.blobs, reply.is_error || response.error.is_some())
                .unwrap_or_else(|e| {
                    let mut fallback = encode_reply(&RpcResponse::err(id, RpcError::crash(e)), &[], true).unwrap_or_default();
                    fallback.shrink_to_fit();
                    fallback
                })
        }
        Err(e) => {
            let response = RpcResponse::err(id, RpcError::crash(format!("host routing failed: {e}")));
            encode_reply(&response, &[], true).unwrap_or_default()
        }
    }
}

/// Send a `CraftFrame` to the persistent kernel worker; returns the reply `CraftFrame` bytes.
#[tauri::command]
pub async fn craft_invoke(state: tauri::State<'_, CraftState>, request: tauri::ipc::Request<'_>) -> Result<tauri::ipc::Response, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("TypeMismatchError: craft_invoke expects a binary CraftFrame body".into());
    };
    let bytes = bytes.clone();
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || {
        match decode_request(&bytes) {
            Ok((request, blobs)) => route(|m, a, b| supervisor.invoke_with_blobs(m, a, b), request, &blobs),
            Err(frame) => frame,
        }
    })
    .await
    .map(tauri::ipc::Response::new)
    .map_err(|e| format!("craft_invoke task failed: {e}"))
}

/// Spawn an ephemeral job worker; returns its numeric job handle for `craft_job_call`/cancel.
#[tauri::command]
pub async fn craft_job_spawn(state: tauri::State<'_, CraftState>) -> Result<u64, String> {
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.spawn_job().map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("craft_job_spawn task failed: {e}"))?
}

/// Hard-kill (cancel) an ephemeral job worker: 0 residual threads and memory.
#[tauri::command]
pub async fn craft_job_cancel(state: tauri::State<'_, CraftState>, job: u64) -> Result<(), String> {
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.cancel_job(job).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("craft_job_cancel task failed: {e}"))?
}

/// Route a `CraftFrame` request to an ephemeral job worker (M2+ `JobApi`); returns the reply frame.
#[tauri::command]
pub async fn craft_job_call(state: tauri::State<'_, CraftState>, job: u64, request: tauri::ipc::Request<'_>) -> Result<tauri::ipc::Response, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("TypeMismatchError: craft_job_call expects a binary CraftFrame body".into());
    };
    let bytes = bytes.clone();
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || match decode_request(&bytes) {
        Ok((request, blobs)) => route(|m, a, _b| supervisor.job_call(job, m, a), request, &blobs),
        Err(frame) => frame,
    })
    .await
    .map(tauri::ipc::Response::new)
    .map_err(|e| format!("craft_job_call task failed: {e}"))
}
