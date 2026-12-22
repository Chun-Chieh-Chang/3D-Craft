//! The worker's view of the page's shared buffers (ADR 1000). The page writes a request frame, the
//! worker reads it and writes the reply in place, and the pipe carries only lengths.

use std::io;

/// One mapped section. Owns both the view and the handle the host duplicated into this process.
struct Section {
    view: *mut u8,
    handle: isize,
}

impl Section {
    /// Takes ownership of `handle`, also when mapping fails.
    fn map(handle: isize, capacity: usize) -> io::Result<Self> {
        #[cfg(windows)]
        {
            const FILE_MAP_READ_WRITE: u32 = 0x0002 | 0x0004;
            // SAFETY: plain Win32 calls; the kernel refuses an invalid handle or an oversized view.
            let view = unsafe { win32::MapViewOfFile(handle, FILE_MAP_READ_WRITE, 0, 0, capacity) };
            if view.is_null() {
                let error = io::Error::last_os_error();
                // SAFETY: the handle was duplicated for this process and nothing else owns it.
                unsafe { win32::CloseHandle(handle) };
                return Err(error);
            }
            Ok(Self {
                view: view.cast(),
                handle,
            })
        }
        #[cfg(not(windows))]
        {
            let _ = (handle, capacity);
            Err(io::Error::from(io::ErrorKind::Unsupported))
        }
    }
}

impl Drop for Section {
    fn drop(&mut self) {
        #[cfg(windows)]
        // SAFETY: `view` and `handle` came from `map` and are released once, here.
        unsafe {
            win32::UnmapViewOfFile(self.view.cast());
            win32::CloseHandle(self.handle);
        }
        #[cfg(not(windows))]
        let _ = (self.view, self.handle);
    }
}

/// The request and reply buffers of one page load, identified by `epoch`.
pub struct SharedPair {
    pub epoch: u64,
    capacity: usize,
    request: Section,
    reply: Section,
}

impl SharedPair {
    pub fn map(request: u64, reply: u64, capacity: usize, epoch: u64) -> io::Result<Self> {
        let request = Section::map(request as isize, capacity);
        let reply = Section::map(reply as isize, capacity);
        Ok(Self {
            epoch,
            capacity,
            request: request?,
            reply: reply?,
        })
    }

    /// The request frame, or `None` when `len` exceeds the buffer.
    pub fn request(&self, len: usize) -> Option<&[u8]> {
        // SAFETY: the view is `capacity` bytes and lives as long as `self`. The page does not write
        // it until this call has answered (it owns one exchange at a time); if it did, the frame
        // structure is still safe because `decode_shared` validates a private copy.
        (len <= self.capacity)
            .then(|| unsafe { std::slice::from_raw_parts(self.request.view, len) })
    }

    pub fn reply_mut(&mut self) -> &mut [u8] {
        // SAFETY: as above; the page reads the reply only after the length has been sent.
        unsafe { std::slice::from_raw_parts_mut(self.reply.view, self.capacity) }
    }
}

#[cfg(windows)]
mod win32 {
    use std::ffi::c_void;

    #[link(name = "kernel32")]
    extern "system" {
        pub fn MapViewOfFile(
            section: isize,
            access: u32,
            offset_high: u32,
            offset_low: u32,
            bytes: usize,
        ) -> *mut c_void;
        pub fn UnmapViewOfFile(view: *const c_void) -> i32;
        pub fn CloseHandle(handle: isize) -> i32;
    }
}
