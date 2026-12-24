//! Native backend bridge (M1): Tauri v2 raw binary IPC to the `craft-host` supervisor.
//!
//! The page sends a `CraftFrame` (magic `3DCF`, MessagePack `RpcRequest` metadata, raw blobs) as
//! the raw request body and receives a `CraftFrame` (`RpcResponse` metadata + raw blobs) as the
//! raw response — bypassing WebView2's JSON string parsing entirely (roadmap §1.1 / M1).
//!
//! The supervisor owns the persistent `craft-worker` (with warm-standby hot-swap), ephemeral job
//! workers and the Job Object orphan defense. It is mounted once as Tauri managed state.
//!
//! Progress frames (`FLAG_PROGRESS`) that precede a response on the same pipe are forwarded to the
//! page as `craft://progress` events carrying the page request `id` (M1b item 4).

use std::sync::Arc;

use craft_host::{EngineProgram, Supervisor, DEFAULT_HEAP_GROWTH_LIMIT};
use craft_protocol::frame::{self, decode, encode_owned, OwnedBlob, FLAG_ERROR, FLAG_RESPONSE};
use craft_protocol::rpc::{method, RpcError, RpcProgress, RpcRequest, RpcResponse};
use tauri::Emitter;

/// Event name the page listens on for `FLAG_PROGRESS` frames.
pub const PROGRESS_EVENT: &str = "craft://progress";

/// Payload of a `craft://progress` event: the page request id, progress value and optional label.
#[derive(Clone, serde::Serialize)]
pub(crate) struct ProgressEvent {
    pub(crate) id: u64,
    pub(crate) value: f64,
    pub(crate) label: Option<String>,
}

/// The shared supervisor mounted as Tauri state.
pub struct CraftState {
    pub supervisor: Arc<Supervisor>,
    /// Whether the engine process (ADR 1008) answers the page, and not `craft-worker`.
    pub engine: bool,
}

/// Set to `1` before the app starts, it turns the engine process on (ADR 1008 §7). Off without it.
const ENGINE_SWITCH: &str = "CRAFT_ENGINE";

/// Tells the page that its calls reach the engine process, before any script of the page runs.
pub const ENGINE_SCRIPT: &str = "window.__CRAFT_ENGINE__ = true;";

/// The engine process, if `switch` asks for it. Files that are missing leave it off, as WASM can do all it does.
fn engine_for(switch: Option<&std::ffi::OsStr>, app: &std::path::Path) -> Option<EngineProgram> {
    if switch != Some(std::ffi::OsStr::new("1")) {
        return None;
    }
    EngineProgram::in_app(app)
        .map_err(|e| eprintln!("craft-host: the engine process stays off: {e}"))
        .ok()
}

impl CraftState {
    /// Build the state with the default worker locator and growth limit. Returns an error string
    /// (never panics) so a startup failure is reported instead of crashing the window.
    pub fn init() -> Result<Self, String> {
        let worker = Supervisor::default_worker_path();
        if !worker.is_file() {
            // Fail-safe (decision Q1/Q3): native routing is off by default and the page uses WASM.
            // Report the missing binary loudly here so a packaging regression is visible at once.
            eprintln!(
                "craft-host: native worker not found at {}; the page will keep using the built-in WASM engine",
                worker.display()
            );
        }
        let app = worker.parent().unwrap_or(std::path::Path::new(".")).to_path_buf();
        let program = engine_for(std::env::var_os(ENGINE_SWITCH).as_deref(), &app);
        let engine = program.is_some();
        let supervisor = match program {
            Some(program) => Supervisor::with_engine(worker, program, DEFAULT_HEAP_GROWTH_LIMIT),
            None => Supervisor::new(worker, DEFAULT_HEAP_GROWTH_LIMIT),
        }
        .map_err(|e| format!("craft-host init failed: {e}"))?;
        Ok(Self { supervisor: Arc::new(supervisor), engine })
    }
}

/// Encode one routed reply (`RpcResponse` + blobs) as a `CraftFrame` with `FLAG_RESPONSE`, plus
/// `FLAG_ERROR` when the response is an error.
fn encode_reply(response: &RpcResponse, blobs: &[OwnedBlob], is_error: bool) -> Result<Vec<u8>, String> {
    let meta = frame::to_value(response).map_err(|e| format!("encode response metadata: {e}"))?;
    let flags = FLAG_RESPONSE | if is_error { FLAG_ERROR } else { 0 };
    encode_owned(&meta, blobs, flags).map_err(|e| format!("encode reply frame: {e}"))
}

/// An error reply frame.
pub(crate) fn error_reply(id: u64, error: RpcError) -> Vec<u8> {
    encode_reply(&RpcResponse::err(id, error), &[], true).unwrap_or_default()
}

/// Decode a request `CraftFrame` into its `RpcRequest` plus raw blobs.
///
/// An error here is a protocol violation on the page side; we surface it as an `RpcResponse`
/// error frame (id 0) so the caller always gets a well-formed reply rather than a thrown string.
fn decode_request(bytes: &[u8]) -> Result<(RpcRequest, Vec<OwnedBlob>), Vec<u8>> {
    let err_frame = |message: String| error_reply(0, RpcError::invalid_input(message));
    let decoded = match decode(bytes) {
        Ok(d) => d,
        Err(e) => return Err(err_frame(format!("invalid request frame: {e}"))),
    };
    let request: RpcRequest = match frame::from_value(&decoded.metadata) {
        Ok(r) => r,
        Err(e) => return Err(err_frame(format!("invalid request metadata: {e}"))),
    };
    // These carry section handles the host duplicated; a page has no business sending any (ADR 1000).
    if [method::MAP_SHARED, method::CALL_SHARED].contains(&request.method.as_str()) {
        return Err(error_reply(request.id, RpcError::invalid_input(format!("unknown method: {}", request.method))));
    }
    let blobs: Vec<OwnedBlob> = decoded.blobs.iter().map(OwnedBlob::from_blob).collect();
    Ok((request, blobs))
}

/// Route one decoded request through `invoke` and turn the routed reply into a response frame.
/// Progress frames are forwarded with the page request `id` through `emit_progress`.
fn route(
    request: RpcRequest,
    blobs: &[OwnedBlob],
    emit_progress: &mut dyn FnMut(u64, RpcProgress),
    invoke: impl FnOnce(&str, Vec<rmpv::Value>, &[OwnedBlob], &mut dyn FnMut(RpcProgress)) -> std::io::Result<craft_host::RoutedReply>,
) -> Vec<u8> {
    let id = request.id;
    let mut forward = |p: RpcProgress| emit_progress(id, p);
    match invoke(&request.method, request.args, blobs, &mut forward) {
        Ok(reply) => {
            if reply.swap_exhausted {
                eprintln!("craft-host: hot-swap budget exhausted; the worker keeps growing for this session");
            }
            let response = reply.response;
            // Preserve the request id end-to-end even if a routed error carried another id.
            let response = RpcResponse { id, ..response };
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
pub async fn craft_invoke(
    app: tauri::AppHandle,
    state: tauri::State<'_, CraftState>,
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("TypeMismatchError: craft_invoke expects a binary CraftFrame body".into());
    };
    let bytes = bytes.clone();
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut emit_progress = move |page_id: u64, p: RpcProgress| {
            let _ = app.emit(PROGRESS_EVENT, ProgressEvent { id: page_id, value: p.value, label: p.label });
        };
        match decode_request(&bytes) {
            Ok((request, blobs)) => route(request, &blobs, &mut emit_progress, |m, a, b, p| {
                supervisor.invoke_with_progress(m, a, b, p)
            }),
            Err(frame) => frame,
        }
    })
    .await
    .map(tauri::ipc::Response::new)
    .map_err(|e| format!("craft_invoke task failed: {e}"))
}

/// Cancel the persistent worker's current process (rebuild stalled). Kills without waiting for the
/// supervisor lock, then replaces it so the next call succeeds.
#[tauri::command]
pub async fn craft_worker_cancel(state: tauri::State<'_, CraftState>) -> Result<(), String> {
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.cancel_active().map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("craft_worker_cancel task failed: {e}"))?
}

/// Start a file job in the background for the file the user is about to choose (ADR 1002). A failure
/// is not reported here: `craft_job_spawn` then starts one itself and says why it cannot.
#[tauri::command]
pub fn craft_job_prepare(state: tauri::State<'_, CraftState>) {
    state.supervisor.prepare_file_job();
}

/// Spawn an ephemeral job worker; returns its numeric job handle for `craft_job_call`/cancel.
/// `kind` is required: `"readsFiles"` for a job that parses bytes of an outside file (it runs in
/// the AppContainer with a memory cap, ADR 1002), `"compute"` for one on the app's own data. Any
/// other value is refused rather than defaulted, so a file job cannot start unsandboxed by mistake.
#[tauri::command]
pub async fn craft_job_spawn(state: tauri::State<'_, CraftState>, kind: String) -> Result<u64, String> {
    let kind = match kind.as_str() {
        "readsFiles" => craft_host::JobKind::ReadsFiles,
        "compute" => craft_host::JobKind::Compute,
        other => return Err(format!("InvalidInput: unknown job kind {other:?} (readsFiles | compute)")),
    };
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.spawn_job(kind).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("craft_job_spawn task failed: {e}"))?
}

/// Hard-kill (cancel) an ephemeral job worker: 0 residual threads and memory. Lands while the job
/// is still running (the job call holds no supervisor lock).
#[tauri::command]
pub async fn craft_job_cancel(state: tauri::State<'_, CraftState>, job: u64) -> Result<(), String> {
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || supervisor.cancel_job(job).map_err(|e| e.to_string()))
        .await
        .map_err(|e| format!("craft_job_cancel task failed: {e}"))?
}

/// Route a `CraftFrame` request to an ephemeral job worker (M2+ `JobApi`); returns the reply frame.
/// Request blobs are forwarded to the job worker and progress frames go to `craft://progress`.
/// The job comes in the `craft-job` header: a command with a binary body cannot have other arguments.
#[tauri::command]
pub async fn craft_job_call(
    app: tauri::AppHandle,
    state: tauri::State<'_, CraftState>,
    request: tauri::ipc::Request<'_>,
) -> Result<tauri::ipc::Response, String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("TypeMismatchError: craft_job_call expects a binary CraftFrame body".into());
    };
    let job = request
        .headers()
        .get("craft-job")
        .and_then(|v| v.to_str().ok()?.parse::<u64>().ok())
        .ok_or("TypeMismatchError: craft_job_call expects the job in the craft-job header")?;
    let bytes = bytes.clone();
    let supervisor = state.supervisor.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut emit_progress = move |page_id: u64, p: RpcProgress| {
            let _ = app.emit(PROGRESS_EVENT, ProgressEvent { id: page_id, value: p.value, label: p.label });
        };
        match decode_request(&bytes) {
            Ok((request, blobs)) => route(request, &blobs, &mut emit_progress, |m, a, b, p| {
                supervisor.job_call_with_progress(job, m, a, b, p)
            }),
            Err(frame) => frame,
        }
    })
    .await
    .map(tauri::ipc::Response::new)
    .map_err(|e| format!("craft_job_call task failed: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_engine_is_off_unless_asked_for_and_complete() {
        let app = std::env::temp_dir().join(format!("craft-engine-switch-{}", std::process::id()));
        let on = Some(std::ffi::OsStr::new("1"));
        assert!(engine_for(on, &app).is_none(), "no files");
        for file in ["mcp/node.exe", "engine/engine.mjs", "engine/occt_napi.node", "TKernel.dll"] {
            assert!(engine_for(on, &app).is_none(), "without {file}");
            let file = app.join(file);
            std::fs::create_dir_all(file.parent().unwrap()).unwrap();
            std::fs::write(file, "").unwrap();
        }
        assert!(engine_for(on, &app).is_some());
        for off in [None, Some(""), Some("0"), Some("true")] {
            assert!(engine_for(off.map(std::ffi::OsStr::new), &app).is_none(), "{off:?}");
        }
        std::fs::remove_dir_all(app).unwrap();
    }

    #[test]
    fn host_only_methods_are_refused_from_the_page() {
        let request = |name: &str| {
            let request = RpcRequest { id: 9, method: name.into(), args: vec![] };
            encode_owned(&frame::to_value(&request).unwrap(), &[], 0).unwrap()
        };
        assert!(decode_request(&request(method::ECHO_BLOBS)).is_ok());
        for name in [method::MAP_SHARED, method::CALL_SHARED] {
            let refusal = decode_request(&request(name)).unwrap_err();
            let reply = decode(&refusal).unwrap();
            let response: RpcResponse = frame::from_value(&reply.metadata).unwrap();
            assert_eq!((response.id, response.error.unwrap().name.as_str()), (9, "TypeError"));
        }
    }
}
