//! The private folder of one file-reading job (ADR 1002). OCCT's IGES reader only takes a file
//! name, so the job has to write the file somewhere first.
//!
//! All jobs share one AppContainer, so its own temporary folder is no border between them. Each job
//! therefore also gets a random capability that means nothing to Windows, and only that capability
//! (and the user) may use the job's folder.

#![cfg(windows)]

use std::ffi::c_void;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Where the folders of file-reading jobs are, unless a test names another place.
pub fn default_root() -> PathBuf {
    std::env::temp_dir().join("3d-craft-file-jobs")
}

/// `<root>\<host pid>-<host start>-<random>`, usable by this user and one job.
pub struct JobFolder {
    path: PathBuf,
    /// The capability SID, in memory of `LocalAlloc`.
    capability: *mut c_void,
}

// The SID is written once, in `create`, and only read afterwards.
unsafe impl Send for JobFolder {}

impl JobFolder {
    pub fn create(root: &Path) -> io::Result<Self> {
        fs::create_dir_all(root)?;
        let pid = std::process::id();
        let started = process_start(pid).ok_or_else(|| io::Error::other("no start time"))?;
        // Must differ from job to job; a job cannot choose its capabilities, so it need not be secret.
        let random: [u64; 4] = std::array::from_fn(|i| {
            let mut hasher = std::collections::hash_map::RandomState::new().build_hasher();
            hasher.write_usize(i);
            hasher.finish()
        });
        let path = root.join(format!("{pid}-{started}-{:016x}", random[0]));
        // The form Windows uses for named capabilities: 1024 and a 256-bit value.
        let mut capability = "S-1-15-3-1024".to_owned();
        for part in random {
            capability += &format!("-{}-{}", part as u32, part >> 32);
        }
        // The label lets the job write although an AppContainer has a low integrity level.
        let sddl = wide(format!(
            "D:P(A;OICI;FA;;;OW)(A;OICI;FA;;;{capability})S:(ML;OICI;NW;;;LW)"
        ));
        let capability = wide(capability);
        let name: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
        let mut folder = Self {
            path,
            capability: std::ptr::null_mut(),
        };
        const SDDL_REVISION_1: u32 = 1;
        // SAFETY: the strings end in 0; the descriptor is freed once, after its only use.
        unsafe {
            check(ConvertStringSidToSidW(
                capability.as_ptr(),
                &mut folder.capability,
            ))?;
            let mut descriptor = std::ptr::null_mut();
            check(ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                std::ptr::null_mut(),
            ))?;
            let attributes = SecurityAttributes {
                length: std::mem::size_of::<SecurityAttributes>() as u32,
                descriptor,
                inherit: 0,
            };
            let made = check(CreateDirectoryW(name.as_ptr(), &attributes));
            LocalFree(descriptor);
            made?;
        }
        Ok(folder)
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn capability(&self) -> *mut c_void {
        self.capability
    }
}

impl Drop for JobFolder {
    /// Does not follow links a job may have left in the folder.
    fn drop(&mut self) {
        for _ in 0..20 {
            if fs::remove_dir_all(&self.path).is_ok() || !self.path.exists() {
                break;
            }
            std::thread::sleep(Duration::from_millis(10)); // a virus scanner may hold a file
        }
        // SAFETY: from `ConvertStringSidToSidW` or null, which is allowed.
        unsafe { LocalFree(self.capability) };
    }
}

/// Remove the folders of hosts that were killed before they could do it.
pub fn remove_abandoned(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let mut parts = name.to_str().unwrap_or_default().split('-');
        let owner = parts.next().and_then(|p| p.parse::<u32>().ok());
        let started = parts.next().and_then(|p| p.parse::<u64>().ok());
        if let (Some(pid), Some(started)) = (owner, started) {
            if process_start(pid) != Some(started) {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }
}

/// When the running process `pid` started; tells a host from a later process with its number.
fn process_start(pid: u32) -> Option<u64> {
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const STILL_ACTIVE: u32 = 259;
    // SAFETY: plain calls with live out-pointers; the handle is closed once.
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process == 0 {
            return None;
        }
        // Created, exited, kernel and user time: 100 ns units, low half first.
        let mut times = [[0u32; 2]; 4];
        let [created, exited, kernel, user] = &mut times;
        let mut code = 0;
        let known = GetExitCodeProcess(process, &mut code) != 0
            && code == STILL_ACTIVE
            && GetProcessTimes(process, created, exited, kernel, user) != 0;
        CloseHandle(process);
        known.then(|| u64::from(times[0][1]) << 32 | u64::from(times[0][0]))
    }
}

fn wide(text: String) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

#[repr(C)]
struct SecurityAttributes {
    length: u32,
    descriptor: *mut c_void,
    inherit: i32,
}

#[link(name = "advapi32")]
unsafe extern "system" {
    fn ConvertStringSidToSidW(text: *const u16, sid: *mut *mut c_void) -> i32;
    fn ConvertStringSecurityDescriptorToSecurityDescriptorW(
        text: *const u16,
        revision: u32,
        descriptor: *mut *mut c_void,
        size: *mut u32,
    ) -> i32;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn CreateDirectoryW(name: *const u16, attributes: *const SecurityAttributes) -> i32;
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
    fn GetExitCodeProcess(process: isize, code: *mut u32) -> i32;
    fn GetProcessTimes(
        process: isize,
        created: *mut [u32; 2],
        exited: *mut [u32; 2],
        kernel: *mut [u32; 2],
        user: *mut [u32; 2],
    ) -> i32;
    fn CloseHandle(handle: isize) -> i32;
    fn LocalFree(memory: *mut c_void) -> *mut c_void;
}
