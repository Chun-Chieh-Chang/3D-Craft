//! OS-level lifetime binding so no `craft-worker` survives its host (roadmap §2.3 item 3).
//!
//! - Windows: every spawned worker is assigned to a Job Object with
//!   `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`. The job handle is held for the process lifetime; if the
//!   host is killed (even `TerminateProcess`) the kernel closes the handle and kills every child.
//! - Linux: `prctl(PR_SET_PDEATHSIG, SIGKILL)` before `exec` in the child.
//! - Other targets: no primitive available; supervisor still kills children on clean shutdown.

use std::io;
use std::process::Command;

/// Guard that keeps the Windows Job Object alive for the host process's lifetime.
pub struct JobGuard {
    #[cfg(windows)]
    handle: isize,
}

impl JobGuard {
    /// Create and enter the job. Call once at startup, before spawning any worker.
    pub fn install() -> io::Result<Self> {
        #[cfg(windows)]
        {
            unsafe {
                let handle = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
                if handle == 0 {
                    return Err(io::Error::last_os_error());
                }
                // JOBOBJECT_EXTENDED_LIMIT_INFORMATION (info class 9) with KILL_ON_JOB_CLOSE.
                // KILL_ON_JOB_CLOSE is only accepted in the extended limit flags, not the basic ones.
                #[repr(C)]
                #[derive(Default)]
                struct BasicLimits {
                    per_process_user_time: i64,
                    per_job_user_time: i64,
                    limit_flags: u32,
                    minimum_working_set: usize,
                    maximum_working_set: usize,
                    active_process_limit: u32,
                    affinity: usize,
                    priority_class: u32,
                    scheduling_class: u32,
                }
                #[repr(C)]
                #[derive(Default)]
                struct IoCounters {
                    read_ops: u64,
                    write_ops: u64,
                    other_ops: u64,
                    read_bytes: u64,
                    write_bytes: u64,
                    other_bytes: u64,
                }
                #[repr(C)]
                #[derive(Default)]
                struct ExtendedLimits {
                    basic: BasicLimits,
                    io: IoCounters,
                    process_memory_limit: usize,
                    job_memory_limit: usize,
                    peak_process_memory: usize,
                    peak_job_memory: usize,
                }
                const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;
                const JOBOBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
                let mut info: ExtendedLimits = ExtendedLimits::default();
                info.basic.limit_flags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let ok = SetInformationJobObject(
                    handle,
                    JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                    &mut info as *mut _ as *mut std::ffi::c_void,
                    std::mem::size_of::<ExtendedLimits>() as u32,
                );
                if ok == 0 {
                    let err = io::Error::last_os_error();
                    CloseHandle(handle);
                    return Err(err);
                }
                Ok(Self { handle })
            }
        }
        #[cfg(not(windows))]
        Ok(Self {})
    }

    /// Add a just-spawned child to the job. Must be called immediately after spawn (before the
    /// child spawns anything of its own). Uses PID → handle via `OpenProcess` because `Child::as_raw_handle`
    /// is not stable on this toolchain.
    pub fn assign(&self, pid: u32) -> io::Result<()> {
        #[cfg(windows)]
        unsafe {
            const PROCESS_SET_QUOTA: u32 = 0x0100;
            const PROCESS_TERMINATE: u32 = 0x0001;
            let process = OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid);
            if process == 0 {
                return Err(io::Error::last_os_error());
            }
            let ok = AssignProcessToJobObject(self.handle, process);
            let err = io::Error::last_os_error();
            CloseHandle(process);
            if ok == 0 {
                return Err(err);
            }
        }
        #[cfg(not(windows))]
        {
            let _ = pid;
        }
        Ok(())
    }
}

impl Drop for JobGuard {
    fn drop(&mut self) {
        #[cfg(windows)]
        unsafe {
            // Closing the last handle triggers KILL_ON_JOB_CLOSE for every assigned child.
            CloseHandle(self.handle);
        }
    }
}

/// Configure a `Command` so the child dies with its parent on non-Windows platforms.
pub fn configure_child(command: &mut Command) {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::process::CommandExt;
        const PR_SET_PDEATHSIG: i32 = 1;
        const SIGKILL: i32 = 9;
        unsafe {
            command.pre_exec(move || {
                if libc_prctl(PR_SET_PDEATHSIG, SIGKILL as libc_long, 0, 0, 0) != 0 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = command;
    }
}

#[cfg(target_os = "linux")]
type libc_long = std::ffi::c_long;

#[cfg(target_os = "linux")]
unsafe extern "C" {
    fn prctl(
        option: i32,
        arg2: std::ffi::c_long,
        arg3: std::ffi::c_long,
        arg4: std::ffi::c_long,
        arg5: std::ffi::c_long,
    ) -> i32;
}

#[cfg(target_os = "linux")]
unsafe fn libc_prctl(
    option: i32,
    arg2: std::ffi::c_long,
    arg3: std::ffi::c_long,
    arg4: std::ffi::c_long,
    arg5: std::ffi::c_long,
) -> i32 {
    prctl(option, arg2, arg3, arg4, arg5)
}

#[cfg(windows)]
unsafe extern "system" {
    fn CreateJobObjectW(attributes: *mut std::ffi::c_void, name: *const u16) -> isize;
    fn SetInformationJobObject(
        job: isize,
        class: u32,
        info: *mut std::ffi::c_void,
        length: u32,
    ) -> i32;
    fn AssignProcessToJobObject(job: isize, process: isize) -> i32;
    fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> isize;
    fn CloseHandle(handle: isize) -> i32;
}
