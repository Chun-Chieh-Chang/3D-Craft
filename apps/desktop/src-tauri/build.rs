// Every command the window may call is declared here (ADR 1007). With an app manifest, Tauri checks each
// custom command against the capabilities in `capabilities/`, so a window or web view added later gets only
// what its capability grants, not every command. Keep this list equal to `generate_handler!` in main.rs:
// `tests/phase5/desktop-capability.test.ts` compares the two and the capability.
const COMMANDS: &[&str] = &[
    "mcp_launcher_info",
    "dwg_convert",
    "craft_invoke",
    "craft_shared_open",
    "craft_invoke_shared",
    "craft_worker_cancel",
    "craft_job_prepare",
    "craft_job_spawn",
    "craft_job_cancel",
    "craft_job_call",
    "folder_list",
    "folder_kind",
    "folder_read",
    "folder_may_write",
    "folder_allow_write",
    "folder_create",
    "folder_write",
    "folder_remove",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("failed to run tauri-build");
}
