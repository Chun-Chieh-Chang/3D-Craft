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
            let handle = create_job(JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE, 0, 0)?;
            Ok(Self { handle })
        }
        #[cfg(not(windows))]
        Ok(Self {})
    }

    /// Add a child created suspended (the sandbox path), by its process handle. No PID race: the
    /// child has not run yet.
    #[cfg(windows)]
    pub fn assign_handle(&self, process: isize) -> io::Result<()> {
        assign(self.handle, process)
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

/// A Job Object of its own for one sandboxed worker (ADR 1002). Assigned after the host job, so
/// Windows nests it inside: the host job still kills the worker if the host dies, and this one
/// adds a per-process memory cap that must not apply to the resident worker. Dropping it closes
/// the job, which kills the worker (`KILL_ON_JOB_CLOSE`).
pub struct LimitedJob {
    #[cfg(windows)]
    handle: isize,
    /// Completion port on which Windows reports what happens in the job.
    #[cfg(windows)]
    port: isize,
}

impl LimitedJob {
    /// A job for one process that may start no other, and is refused more than `process_memory`
    /// bytes.
    #[cfg(windows)]
    pub fn for_one_process(process_memory: usize) -> io::Result<Self> {
        const JOB_OBJECT_LIMIT_ACTIVE_PROCESS: u32 = 0x0000_0008;
        const JOB_OBJECT_LIMIT_PROCESS_MEMORY: u32 = 0x0000_0100;
        const JOBOBJECT_ASSOCIATE_COMPLETION_PORT_INFORMATION: u32 = 7;
        const INVALID_HANDLE_VALUE: isize = -1;
        let handle = create_job(
            JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                | JOB_OBJECT_LIMIT_ACTIVE_PROCESS
                | JOB_OBJECT_LIMIT_PROCESS_MEMORY,
            1,
            process_memory,
        )?;
        let mut job = Self { handle, port: 0 };
        // SAFETY: plain calls; `association` is the documented pair of key and port.
        unsafe {
            job.port = CreateIoCompletionPort(INVALID_HANDLE_VALUE, 0, 0, 1);
            if job.port == 0 {
                return Err(io::Error::last_os_error());
            }
            let mut association = [0isize, job.port];
            if SetInformationJobObject(
                handle,
                JOBOBJECT_ASSOCIATE_COMPLETION_PORT_INFORMATION,
                association.as_mut_ptr().cast(),
                std::mem::size_of_val(&association) as u32,
            ) == 0
            {
                return Err(io::Error::last_os_error());
            }
        }
        Ok(job)
    }

    /// Whether the process was refused memory since the last time this was asked.
    #[cfg(windows)]
    pub fn take_memory_refusal(&self) -> bool {
        const JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT: u32 = 9;
        let mut refused = false;
        loop {
            let (mut message, mut key, mut detail) = (0u32, 0usize, std::ptr::null_mut());
            // SAFETY: the port is open and the out-pointers are live locals.
            if unsafe {
                GetQueuedCompletionStatus(self.port, &mut message, &mut key, &mut detail, 0)
            } == 0
            {
                return refused;
            }
            refused |= message == JOB_OBJECT_MSG_PROCESS_MEMORY_LIMIT;
        }
    }

    #[cfg(windows)]
    pub fn assign_handle(&self, process: isize) -> io::Result<()> {
        assign(self.handle, process)
    }
}

impl Drop for LimitedJob {
    fn drop(&mut self) {
        #[cfg(windows)]
        unsafe {
            CloseHandle(self.handle);
            if self.port != 0 {
                CloseHandle(self.port);
            }
        }
    }
}

#[cfg(windows)]
const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE: u32 = 0x0000_2000;

#[cfg(windows)]
fn assign(job: isize, process: isize) -> io::Result<()> {
    if unsafe { AssignProcessToJobObject(job, process) } == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

/// Create a job with the given extended limit flags (KILL_ON_JOB_CLOSE is only accepted there,
/// not in the basic flags), number of processes and per-process memory limit; the last two count
/// only with their flags.
#[cfg(windows)]
fn create_job(limit_flags: u32, processes: u32, process_memory: usize) -> io::Result<isize> {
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
    const JOBOBJECT_EXTENDED_LIMIT_INFORMATION: u32 = 9;
    unsafe {
        let handle = CreateJobObjectW(std::ptr::null_mut(), std::ptr::null());
        if handle == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut info = ExtendedLimits::default();
        info.basic.limit_flags = limit_flags;
        info.basic.active_process_limit = processes;
        info.process_memory_limit = process_memory;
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
        Ok(handle)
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
    fn CreateIoCompletionPort(file: isize, existing: isize, key: usize, threads: u32) -> isize;
    fn GetQueuedCompletionStatus(
        port: isize,
        message: *mut u32,
        key: *mut usize,
        detail: *mut *mut std::ffi::c_void,
        milliseconds: u32,
    ) -> i32;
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
