//! What a sandboxed process runs (ADR 1002). Apart from `sandbox.rs` because the supervisor names it on
//! every system, and only Windows has the sandbox.

use std::ffi::OsString;
use std::path::Path;

/// An executable, its arguments and the files it may open.
#[cfg_attr(not(windows), allow(dead_code))]
pub(crate) struct Program<'a> {
    pub exe: &'a Path,
    pub args: &'a [OsString],
    /// A folder of which it may read every file (not the folders in it), besides the executable and the
    /// DLLs next to that.
    pub folder: Option<&'a Path>,
    /// A folder of which it may read the DLLs.
    pub libraries: Option<&'a Path>,
}

impl<'a> Program<'a> {
    /// An executable that needs nothing but the DLLs beside it.
    pub fn plain(exe: &'a Path) -> Self {
        Self {
            exe,
            args: &[],
            folder: None,
            libraries: None,
        }
    }
}
