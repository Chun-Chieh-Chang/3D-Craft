//! The reply channel (ADR 1001). The host reads replies from the pipe it gave this process as
//! standard output, but OCCT, the C and C++ runtimes and `println!` print there too. So the worker
//! first takes that pipe for itself and leaves standard output pointing at nothing.
//!
//! On Windows "nothing" is a pipe of the worker's own that a thread drains and drops, not the NUL
//! device: inside the file-job AppContainer (ADR 1002) some Windows versions refuse to open NUL
//! (the Windows Server CI runner: "cannot open NUL"), and the worker would exit before init.

use std::fs::File;
use std::io;

/// Take the pipe the host reads. Call once, before anything can print. Afterwards all output to
/// standard output, by handle or by C file descriptor, is discarded.
pub fn take_stdout() -> io::Result<File> {
    #[cfg(windows)]
    {
        use std::os::windows::io::AsHandle;
        let pipe = io::stdout().as_handle().try_clone_to_owned()?;
        const O_WRONLY: i32 = 0x0001;
        const O_BINARY: i32 = 0x8000;
        const STD_OUTPUT_HANDLE: u32 = -11i32 as u32;
        // SAFETY: plain C runtime and Win32 calls; each result is checked. `_dup2` closes the
        // original handle, which `pipe` duplicates; `_close` closes our copy of the sink's write
        // end once descriptor 1 holds its own.
        unsafe {
            let (mut read, mut write) = (0isize, 0isize);
            if CreatePipe(&mut read, &mut write, std::ptr::null_mut(), 0) == 0 {
                return Err(io::Error::last_os_error());
            }
            let sink = _open_osfhandle(write, O_WRONLY | O_BINARY);
            if sink < 0 {
                CloseHandle(read);
                CloseHandle(write);
                return Err(io::Error::other("cannot open the output sink"));
            }
            {
                use std::os::windows::io::FromRawHandle;
                let mut drain = File::from_raw_handle(read as *mut std::ffi::c_void);
                std::thread::Builder::new()
                    .name("stdout-sink".into())
                    .spawn(move || {
                        let _ = io::copy(&mut drain, &mut io::sink());
                    })?;
            }
            let replaced = _dup2(sink, 1);
            _close(sink);
            if replaced != 0 {
                return Err(io::Error::other("cannot redirect file descriptor 1"));
            }
            if SetStdHandle(STD_OUTPUT_HANDLE, _get_osfhandle(1)) == 0 {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(File::from(pipe))
    }
    #[cfg(unix)]
    {
        use std::os::fd::{AsFd, AsRawFd};
        let pipe = io::stdout().as_fd().try_clone_to_owned()?;
        let null = File::options().write(true).open("/dev/null")?;
        // SAFETY: both descriptors are open; the result is checked.
        if unsafe { dup2(null.as_raw_fd(), 1) } < 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(File::from(pipe))
    }
}

/// Whether this process runs in an AppContainer (ADR 1002). A worker reads files only then. There is
/// no sandbox on other systems, so workers there refuse.
pub fn is_sandboxed() -> bool {
    #[cfg(windows)]
    {
        /// Stands for the token of the calling process; needs no opening or closing.
        const CURRENT_PROCESS_TOKEN: isize = -4;
        const TOKEN_IS_APP_CONTAINER: i32 = 29;
        let (mut inside, mut size) = (0u32, 0u32);
        // SAFETY: a plain Win32 call with live out-pointers of the size given.
        let ok = unsafe {
            GetTokenInformation(
                CURRENT_PROCESS_TOKEN,
                TOKEN_IS_APP_CONTAINER,
                &mut inside,
                size_of::<u32>() as u32,
                &mut size,
            )
        };
        ok != 0 && inside != 0
    }
    #[cfg(not(windows))]
    false
}

#[cfg(windows)]
#[link(name = "advapi32")]
unsafe extern "system" {
    fn GetTokenInformation(
        token: isize,
        class: i32,
        out: *mut u32,
        len: u32,
        needed: *mut u32,
    ) -> i32;
}

#[cfg(windows)]
unsafe extern "C" {
    fn _open_osfhandle(handle: isize, flags: i32) -> i32;
    fn _dup2(from: i32, to: i32) -> i32;
    fn _close(fd: i32) -> i32;
    fn _get_osfhandle(fd: i32) -> isize;
}

#[cfg(windows)]
unsafe extern "system" {
    fn SetStdHandle(which: u32, handle: isize) -> i32;
    fn CreatePipe(
        read: *mut isize,
        write: *mut isize,
        attributes: *mut std::ffi::c_void,
        size: u32,
    ) -> i32;
    fn CloseHandle(handle: isize) -> i32;
}

#[cfg(unix)]
unsafe extern "C" {
    fn dup2(from: i32, to: i32) -> i32;
}
