//! The page's shared buffers as the host sees them (ADR 1000): two sections the page and the worker
//! both map, so a large frame crosses neither WebView2's custom protocol nor the worker pipe.

use std::io;

/// One section, mapped in this process by whoever created it (WebView2, or a test).
#[derive(Clone, Copy, Debug)]
pub struct SharedSection {
    /// File-mapping handle, valid in this process.
    pub handle: isize,
    /// This process's read/write view of the section.
    pub view: *mut u8,
}

/// The request and reply buffers of one page load. Dropping it runs `on_release`, which must free
/// the sections; a call in flight keeps its buffers alive until it has answered.
pub struct SharedBuffers {
    epoch: u64,
    capacity: usize,
    request: SharedSection,
    reply: SharedSection,
    on_release: Option<Box<dyn FnOnce() + Send>>,
}

// SAFETY: handles are process-wide, and the views are only read, under the supervisor's exchange
// lock (`request`), or not dereferenced here at all (`reply`).
unsafe impl Send for SharedBuffers {}
unsafe impl Sync for SharedBuffers {}

impl SharedBuffers {
    /// # Safety
    /// Both sections must be at least `capacity` bytes, mapped read/write, and stay valid until
    /// `on_release` runs. `epoch` must be non-zero and never reused within a supervisor.
    pub unsafe fn new(
        epoch: u64,
        capacity: usize,
        request: SharedSection,
        reply: SharedSection,
        on_release: Box<dyn FnOnce() + Send>,
    ) -> Self {
        Self {
            epoch,
            capacity,
            request,
            reply,
            on_release: Some(on_release),
        }
    }

    pub fn epoch(&self) -> u64 {
        self.epoch
    }

    pub fn capacity(&self) -> usize {
        self.capacity
    }

    /// The request frame, or `None` when `len` exceeds the buffer.
    pub(crate) fn request(&self, len: usize) -> Option<&[u8]> {
        // SAFETY: guaranteed by `new`; the page leaves the frame alone until the call has answered.
        (len <= self.capacity)
            .then(|| unsafe { std::slice::from_raw_parts(self.request.view, len) })
    }

    /// Duplicate both section handles into process `pid`; they belong to that process afterwards.
    pub(crate) fn duplicate_into(&self, pid: u32) -> io::Result<(u64, u64)> {
        #[cfg(windows)]
        {
            let process = win32::Process::open(pid)?;
            let request = process.duplicate(self.request.handle)?;
            match process.duplicate(self.reply.handle) {
                Ok(reply) => Ok((request as u64, reply as u64)),
                Err(e) => {
                    process.close_remote(request);
                    Err(e)
                }
            }
        }
        #[cfg(not(windows))]
        {
            let _ = (pid, self.request.handle, self.reply.handle, self.reply.view);
            Err(io::Error::from(io::ErrorKind::Unsupported))
        }
    }
}

impl Drop for SharedBuffers {
    fn drop(&mut self) {
        if let Some(release) = self.on_release.take() {
            release();
        }
    }
}

/// Where the reply frame of a shared call is.
#[derive(Debug)]
pub enum SharedReply {
    /// In the reply buffer, this many bytes.
    InBuffer(usize),
    /// Here: it did not fit the buffer, or the worker died before writing one.
    Inline(Vec<u8>),
}

/// Outcome of [`crate::Supervisor::invoke_shared`].
#[derive(Debug)]
pub struct SharedOutcome {
    pub reply: SharedReply,
    /// Set when the swap budget was exhausted: recycling stopped and the host reported it.
    pub swap_exhausted: bool,
}

#[cfg(windows)]
mod win32 {
    use std::io;

    /// A process opened for handle duplication only.
    pub struct Process(isize);

    const PROCESS_DUP_HANDLE: u32 = 0x0040;
    const DUPLICATE_CLOSE_SOURCE: u32 = 0x0001;
    const DUPLICATE_SAME_ACCESS: u32 = 0x0002;

    impl Process {
        pub fn open(pid: u32) -> io::Result<Self> {
            // SAFETY: plain Win32 call; the result is checked.
            let handle = unsafe { OpenProcess(PROCESS_DUP_HANDLE, 0, pid) };
            if handle == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(Self(handle))
        }

        pub fn duplicate(&self, handle: isize) -> io::Result<isize> {
            let mut target = 0isize;
            // SAFETY: `target` outlives the call; the kernel validates both handles.
            let ok = unsafe {
                DuplicateHandle(
                    GetCurrentProcess(),
                    handle,
                    self.0,
                    &mut target,
                    0,
                    0,
                    DUPLICATE_SAME_ACCESS,
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(target)
        }

        /// Close a handle that `duplicate` created in the other process.
        pub fn close_remote(&self, handle: isize) {
            // SAFETY: with DUPLICATE_CLOSE_SOURCE and no target, this only closes `handle` there.
            unsafe {
                DuplicateHandle(
                    self.0,
                    handle,
                    0,
                    std::ptr::null_mut(),
                    0,
                    0,
                    DUPLICATE_CLOSE_SOURCE,
                );
            }
        }
    }

    impl Drop for Process {
        fn drop(&mut self) {
            // SAFETY: opened in `open`, closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
        fn GetCurrentProcess() -> isize;
        fn DuplicateHandle(
            source_process: isize,
            source: isize,
            target_process: isize,
            target: *mut isize,
            access: u32,
            inherit: i32,
            options: u32,
        ) -> i32;
        fn CloseHandle(handle: isize) -> i32;
    }
}
