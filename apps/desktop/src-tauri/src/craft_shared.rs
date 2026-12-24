//! Shared memory between the page and the native worker (ADR 1000). WebView2 creates two buffers, the page and `craft-worker` both map them,
//! and a call carries only lengths: a 4.8 MB frame through WebView2's custom protocol takes over 100 ms, through these buffers a few.

use std::sync::atomic::{AtomicU64, Ordering};

use craft_host::{SharedBuffers, SharedReply, SharedSection};
use craft_protocol::rpc::{RpcError, RpcProgress};
use tauri::Emitter;
use webview2_com::Microsoft::Web::WebView2::Win32::*;
use windows_core::{Interface, HSTRING};

use crate::craft::{error_reply, CraftState, ProgressEvent, PROGRESS_EVENT};

/// Size of each of the two buffers. A larger request takes the ordinary path, a larger reply comes back over the pipe.
const CAPACITY: usize = 32 * 1024 * 1024;

static NEXT_EPOCH: AtomicU64 = AtomicU64::new(1);

/// A WebView2 shared buffer, closed when dropped. A COM object of the UI thread: create and drop it there.
struct PageBuffer(ICoreWebView2SharedBuffer);

impl PageBuffer {
    unsafe fn create(environment: &ICoreWebView2Environment12) -> windows_core::Result<(Self, SharedSection)> {
        let buffer = Self(environment.CreateSharedBuffer(CAPACITY as u64)?);
        let mut view: *mut u8 = std::ptr::null_mut();
        buffer.0.Buffer(&mut view as *mut *mut u8 as *mut _)?;
        let mut handle = Default::default();
        buffer.0.FileMappingHandle(&mut handle)?;
        Ok((buffer, SharedSection { handle: handle.0 as isize, view }))
    }
}

impl Drop for PageBuffer {
    fn drop(&mut self) {
        if let Err(e) = unsafe { self.0.Close() } {
            eprintln!("craft-host: closing a shared buffer failed: {e}");
        }
    }
}

/// Create the buffers of one page load and post them to the page (`additionalData`: `{craftShared: epoch, role}`).
unsafe fn create(platform: &tauri::webview::PlatformWebview, app: tauri::AppHandle, epoch: u64) -> windows_core::Result<SharedBuffers> {
    let environment: ICoreWebView2Environment12 = platform.environment().cast()?;
    let webview: ICoreWebView2_17 = platform.controller().CoreWebView2()?.cast()?;
    let (request, request_section) = PageBuffer::create(&environment)?;
    let (reply, reply_section) = PageBuffer::create(&environment)?;
    for (buffer, role) in [(&request, "request"), (&reply, "reply")] {
        let data = serde_json::json!({ "craftShared": epoch, "role": role }).to_string();
        webview.PostSharedBufferToScript(&buffer.0, COREWEBVIEW2_SHARED_BUFFER_ACCESS_READ_WRITE, &HSTRING::from(data))?;
    }
    // The last call that uses the buffers may end on any thread; the COM objects go back to the UI thread to be closed. When the event loop
    // is gone the process is exiting, and the system reclaims them.
    let owned = Box::into_raw(Box::new([request, reply])) as usize;
    let release = Box::new(move || {
        let _ = app.run_on_main_thread(move || drop(unsafe { Box::from_raw(owned as *mut [PageBuffer; 2]) }));
    });
    Ok(SharedBuffers::new(epoch, CAPACITY, request_section, reply_section, release))
}

#[derive(serde::Serialize)]
pub struct Opened {
    epoch: u64,
    capacity: usize,
}

/// Give the page a new pair of buffers. The previous pair (an earlier page load) is released once no call uses it.
#[tauri::command]
pub async fn craft_shared_open(window: tauri::WebviewWindow, state: tauri::State<'_, CraftState>) -> Result<Opened, String> {
    use tauri::Manager;
    if state.engine {
        return Err("the engine process takes its calls over a pipe".into()); // ADR 1008 §6
    }
    let supervisor = state.supervisor.clone();
    let epoch = NEXT_EPOCH.fetch_add(1, Ordering::SeqCst);
    let (send, receive) = std::sync::mpsc::channel();
    let app = window.app_handle().clone();
    window
        .with_webview(move |platform| {
            let _ = send.send(unsafe { create(&platform, app, epoch) }.map_err(|e| e.to_string()));
        })
        .map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let buffers = receive.recv().map_err(|_| "the window closed".to_owned())??;
        supervisor.set_shared_buffers(buffers).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| format!("craft_shared_open task failed: {e}"))??;
    Ok(Opened { epoch, capacity: CAPACITY })
}

/// Run the `len`-byte request frame in the request buffer. Answers the reply's length in the reply buffer (a JSON number), or the reply frame
/// itself when it is not there (raw bytes). A rejection means the request was not executed and may be sent another way.
#[tauri::command]
pub async fn craft_invoke_shared(
    app: tauri::AppHandle,
    state: tauri::State<'_, CraftState>,
    epoch: u64,
    len: usize,
) -> Result<tauri::ipc::Response, String> {
    let supervisor = state.supervisor.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        supervisor.invoke_shared(epoch, len, &mut |id, p: RpcProgress| {
            let _ = app.emit(PROGRESS_EVENT, ProgressEvent { id, value: p.value, label: p.label });
        })
    })
    .await;
    let outcome = match outcome {
        Ok(outcome) => outcome.map_err(|e| e.to_string())?,
        // it may have run, so this is an answer and not a rejection
        Err(e) => return Ok(tauri::ipc::Response::new(error_reply(0, RpcError::crash(format!("craft_invoke_shared task failed: {e}"))))),
    };
    if outcome.swap_exhausted {
        eprintln!("craft-host: hot-swap budget exhausted; the worker keeps growing for this session");
    }
    Ok(match outcome.reply {
        SharedReply::InBuffer(n) => tauri::ipc::Response::new(n.to_string()),
        SharedReply::Inline(frame) => tauri::ipc::Response::new(frame),
    })
}
