// No console window behind the app in a release build.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod folder;
mod craft;
#[cfg(windows)]
mod craft_shared;
mod roots;
mod worker_csp;

use serde::Serialize;
use std::io::Write;
use std::process::{Command, Stdio};

#[tauri::command]
async fn dwg_convert(direction: String, data: String) -> Result<String, String> {
    if !["export", "import", "setup"].contains(&direction.as_str()) || data.len() > 90 * 1024 * 1024 {
        return Err("Invalid DWG conversion request".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let runtime = exe.parent().ok_or("Missing application directory")?.join("mcp");
        let mut node = runtime.join("node.exe");
        let mut script = runtime.join("dist/dwg.mjs");
        if cfg!(debug_assertions) && !script.is_file() {
            script = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../mcp/dist/dwg.mjs");
            node = std::env::var_os("THREEDB_NODE").map(std::path::PathBuf::from).unwrap_or_else(|| "node".into());
        }
        if !script.is_file() { return Err("DWG runtime missing. Rebuild the desktop app (or npm run mcp:build for development).".into()); }
        let mut command = Command::new(node);
        command.arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        #[cfg(windows)] {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = command.spawn().map_err(|e| e.to_string())?;
        let request = serde_json::json!({"direction": direction, "data": data}).to_string();
        let written = child.stdin.take().ok_or("Missing converter input")?.write_all(request.as_bytes());
        if let Err(e) = written {
            let _ = child.kill();
            let _ = child.wait();
            return Err(e.to_string());
        }
        let output = child.wait_with_output().map_err(|e| e.to_string())?;
        if !output.status.success() { return Err(String::from_utf8_lossy(&output.stderr).into_owned()); }
        String::from_utf8(output.stdout).map_err(|e| e.to_string())
    }).await.map_err(|e| e.to_string())?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct McpLauncherInfo {
    launcher_path: String,
    installed: bool,
    default_workspace: String,
}

/// The folder the MCP server should open when the client configuration does not name one.
fn workspace_folder(home: Option<&std::path::Path>) -> std::path::PathBuf {
    match home {
        Some(home) => home.join("Documents").join("3D-Craft"),
        None => std::env::temp_dir().join("3D-Craft"),
    }
}

fn default_workspace() -> String {
    let home = std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"));
    workspace_folder(home.as_deref().map(std::path::Path::new)).to_string_lossy().into_owned()
}

#[tauri::command]
fn mcp_launcher_info() -> McpLauncherInfo {
    let dir = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));
    match dir {
        Some(d) => {
            let launcher = d.join("3d-craft-mcp.exe");
            let runtime = d.join("mcp").join("node.exe");
            let server = d.join("mcp").join("dist").join("server.mjs");
            McpLauncherInfo {
                launcher_path: launcher.to_string_lossy().into_owned(),
                installed: launcher.is_file() && runtime.is_file() && server.is_file(),
                default_workspace: default_workspace(),
            }
        }
        None => McpLauncherInfo {
            launcher_path: String::new(),
            installed: false,
            default_workspace: default_workspace(),
        },
    }
}

fn main() {
    tauri::Builder::default()
        .setup(|app| {
            // The window of tauri.conf.json (`create: false` there), built here because only the builder takes the hook that gives the
            // workers their content security policy (ADR 1007 §5).
            let window = app.config().app.windows.first().ok_or("tauri.conf.json names no window")?.clone();
            // Mount the native backend supervisor (M1). Creating the state only installs the Job
            // Object and stores config; the worker process is spawned lazily on first invoke, so a
            // missing worker binary surfaces as an error frame there (the page falls back to WASM).
            use tauri::Manager;
            let state = craft::CraftState::init().map_err(|e| -> Box<dyn std::error::Error> { e.into() })?;
            let engine = state.engine;
            app.manage(state);
            let mut builder = tauri::WebviewWindowBuilder::from_config(app.handle(), &window)?.on_web_resource_request(worker_csp::add);
            if engine {
                builder = builder.initialization_script(craft::ENGINE_SCRIPT);
            }
            builder.build()?;
            #[cfg(windows)]
            folder::install(app)?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            mcp_launcher_info,
            dwg_convert,
            craft::craft_invoke,
            #[cfg(windows)]
            craft_shared::craft_shared_open,
            #[cfg(windows)]
            craft_shared::craft_invoke_shared,
            craft::craft_worker_cancel,
            craft::craft_job_prepare,
            craft::craft_job_spawn,
            craft::craft_job_cancel,
            craft::craft_job_call,
            roots::folder_list,
            roots::folder_kind,
            roots::folder_read,
            roots::folder_may_write,
            roots::folder_allow_write,
            roots::folder_create,
            roots::folder_write,
            roots::folder_remove
        ])
        .run(tauri::generate_context!())
        .expect("the 3D-Craft window could not be started");
}

#[cfg(test)]
mod tests {
    use super::workspace_folder;

    #[test]
    fn the_default_workspace_is_a_real_folder_under_the_home_directory() {
        let home = std::path::Path::new("C:\\Users\\me");
        assert_eq!(workspace_folder(Some(home)), std::path::PathBuf::from("C:\\Users\\me\\Documents\\3D-Craft"));
    }

    #[test]
    fn without_a_home_directory_the_workspace_is_under_the_temporary_directory() {
        let folder = workspace_folder(None);
        assert!(folder.ends_with("3D-Craft"));
        assert!(folder.starts_with(std::env::temp_dir()));
    }
}
