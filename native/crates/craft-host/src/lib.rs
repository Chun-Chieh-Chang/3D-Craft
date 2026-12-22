//! `craft-host`: the child-process supervisor between the Tauri bridge and `craft-worker`
//! (roadmap §1.1 / §2.3). Kept free of the OCCT dependency so the host never loads the geometry
//! kernel into the UI process.

mod job_object;
pub mod pipe_shm;
mod power;
mod shared;
mod supervisor;

pub use shared::{SharedBuffers, SharedOutcome, SharedReply, SharedSection};
pub use supervisor::{RoutedReply, Supervisor, DEFAULT_HEAP_GROWTH_LIMIT, DEFAULT_SWAP_BUDGET};
