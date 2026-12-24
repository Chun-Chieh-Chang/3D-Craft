//! `craft-host`: the child-process supervisor between the Tauri bridge and `craft-worker`
//! (roadmap §1.1 / §2.3). Kept free of the OCCT dependency so the host never loads the geometry
//! kernel into the UI process.

mod job_folder;
mod job_object;
pub mod pipe_shm;
mod power;
mod program;
mod sandbox;
mod shared;
mod supervisor;

#[cfg(windows)]
pub use sandbox::process_in_app_container;
pub use shared::{SharedBuffers, SharedOutcome, SharedReply, SharedSection};
pub use supervisor::{
    EngineProgram, JobKind, RoutedReply, Supervisor, DEFAULT_HEAP_GROWTH_LIMIT,
    DEFAULT_SWAP_BUDGET, ENGINE_MEMORY_LIMIT, FILE_JOB_MEMORY_LIMIT,
};
