//! Spawn a `craft-worker` inside a Windows AppContainer, for one-shot jobs that parse untrusted
//! files (roadmap §M2 "不可信檔案的隔離", ADR 1002).
//!
//! Why an AppContainer and not a Low-integrity token: Low integrity only stops writes. A Low
//! process can still read every file the user can, so it does not meet "cannot read the user's
//! file system". An AppContainer with no capabilities has no network, and no access to files
//! unless their DACL names the container (or ALL APPLICATION PACKAGES).
//!
//! The worker needs exactly two things from the file system: its own executable and the DLLs
//! beside it (OCCT, oneTBB, the C runtime when deployed app-local). [`grant_files`] adds
//! one non-inherited ACE for the container SID on those files and nothing else; everything the
//! job reads comes as bytes through the pipe from the host.
//!
//! The process is created suspended, so the caller can put it in its Job Objects before the first
//! instruction runs (this closes the PID race of the plain spawn path, roadmap §2.3 item 3).

#![cfg(windows)]

use std::ffi::{c_void, OsStr, OsString};
use std::fs::File;
use std::io;
use std::os::windows::ffi::OsStrExt;
use std::os::windows::io::FromRawHandle;
use std::os::windows::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::ExitStatus;
use std::sync::{Mutex, OnceLock};

use crate::job_folder::JobFolder;
use crate::program::Program;

/// Name of the AppContainer profile. One profile for every file-reading job: the profile carries
/// no state, and a fixed name keeps the ACEs added by [`grant_files`] valid across runs.
pub const CONTAINER_NAME: &str = "3DCraft.FileReader";

type Handle = isize;
type Psid = *mut c_void;

struct Sid(Psid);
// The SID is created once, never freed or written after creation, and only read by Win32 calls.
unsafe impl Send for Sid {}
unsafe impl Sync for Sid {}

/// The container's SID, creating the profile on first use.
fn container_sid() -> io::Result<Psid> {
    static SID: OnceLock<Result<Sid, (i32, String)>> = OnceLock::new();
    let got = SID.get_or_init(|| {
        let name = wide(OsStr::new(CONTAINER_NAME));
        let display = wide(OsStr::new("3D-Craft file reader"));
        let mut sid: Psid = std::ptr::null_mut();
        let hr = unsafe {
            CreateAppContainerProfile(
                name.as_ptr(),
                display.as_ptr(),
                display.as_ptr(),
                std::ptr::null_mut(),
                0,
                &mut sid,
            )
        };
        // HRESULT_FROM_WIN32(ERROR_ALREADY_EXISTS): the profile survives from an earlier run.
        const ALREADY_EXISTS: i32 = 0x8007_00B7_u32 as i32;
        let hr = if hr == ALREADY_EXISTS {
            unsafe { DeriveAppContainerSidFromAppContainerName(name.as_ptr(), &mut sid) }
        } else {
            hr
        };
        if hr < 0 || sid.is_null() {
            return Err((
                hr,
                format!("AppContainer profile {CONTAINER_NAME}: HRESULT {hr:#010x}"),
            ));
        }
        Ok(Sid(sid))
    });
    match got {
        Ok(sid) => Ok(sid.0),
        Err((_, message)) => Err(io::Error::other(message.clone())),
    }
}

impl Program<'_> {
    /// What it must be able to open.
    fn files(&self) -> io::Result<Vec<PathBuf>> {
        let mut files = worker_files(self.exe)?;
        let is_dll = |p: &Path| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("dll"));
        for (folder, all) in [(self.folder, true), (self.libraries, false)] {
            let Some(folder) = folder else { continue };
            for entry in std::fs::read_dir(folder)? {
                let path = entry?.path();
                if path.is_file() && (all || is_dll(&path)) && !files.contains(&path) {
                    files.push(path);
                }
            }
        }
        Ok(files)
    }

    /// The command line, each part quoted. Refuses what quoting does not carry as it is.
    fn command_line(&self) -> io::Result<OsString> {
        let mut line = OsString::new();
        for part in
            std::iter::once(self.exe.as_os_str()).chain(self.args.iter().map(|a| a.as_ref()))
        {
            let last = part.encode_wide().last();
            if part.encode_wide().any(|c| c == u16::from(b'"')) || last == Some(u16::from(b'\\')) {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    format!("cannot pass {} on a command line", part.display()),
                ));
            }
            line.push("\"");
            line.push(part);
            line.push("\" ");
        }
        Ok(line)
    }
}

/// The files the worker must be able to open: its executable and every DLL beside it.
fn worker_files(exe: &Path) -> io::Result<Vec<PathBuf>> {
    let dir = exe
        .parent()
        .ok_or_else(|| io::Error::other(format!("worker path has no folder: {}", exe.display())))?;
    let mut files = vec![exe.to_path_buf()];
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        let is_dll = path
            .extension()
            .is_some_and(|e| e.eq_ignore_ascii_case("dll"));
        if is_dll && path.is_file() {
            files.push(path);
        }
    }
    Ok(files)
}

/// Let the container read and execute the program's files. Done once per file per host process; the
/// ACE is not inherited, so nothing else in the folder becomes readable.
///
/// A file whose DACL the user may not change (an install under Program Files) is skipped: such
/// folders already let every AppContainer read them (ALL APPLICATION PACKAGES), and if one does
/// not, the spawn fails with the loader's own error instead of a misleading one here.
fn grant_files(program: &Program) -> io::Result<()> {
    static DONE: OnceLock<Mutex<Vec<PathBuf>>> = OnceLock::new();
    let done = DONE.get_or_init(|| Mutex::new(Vec::new()));
    let mut done = done
        .lock()
        .map_err(|_| io::Error::other("sandbox grant lock poisoned"))?;
    let sid = container_sid()?;
    for file in program.files()? {
        if done.contains(&file) {
            continue;
        }
        match grant_read_execute(&file, sid) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied => {
                eprintln!(
                    "craft-host: cannot grant the sandbox read access to {}: {e}",
                    file.display()
                );
            }
            Err(e) => return Err(e),
        }
        done.push(file);
    }
    Ok(())
}

fn grant_read_execute(path: &Path, sid: Psid) -> io::Result<()> {
    const SE_FILE_OBJECT: u32 = 1;
    const DACL_SECURITY_INFORMATION: u32 = 4;
    const GENERIC_READ: u32 = 0x8000_0000;
    const GENERIC_EXECUTE: u32 = 0x2000_0000;
    const GRANT_ACCESS: u32 = 1;
    const NO_INHERITANCE: u32 = 0;
    const TRUSTEE_IS_SID: u32 = 0;
    const TRUSTEE_IS_UNKNOWN: u32 = 0;
    let name = wide(path.as_os_str());
    unsafe {
        let mut old: *mut c_void = std::ptr::null_mut();
        let mut descriptor: *mut c_void = std::ptr::null_mut();
        let rc = GetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            &mut old,
            std::ptr::null_mut(),
            &mut descriptor,
        );
        if rc != 0 {
            return Err(win32(rc, format!("read the DACL of {}", path.display())));
        }
        let entry = ExplicitAccess {
            permissions: GENERIC_READ | GENERIC_EXECUTE,
            mode: GRANT_ACCESS,
            inheritance: NO_INHERITANCE,
            trustee: Trustee {
                multiple: std::ptr::null_mut(),
                multiple_operation: 0,
                form: TRUSTEE_IS_SID,
                kind: TRUSTEE_IS_UNKNOWN,
                name: sid,
            },
        };
        let mut new: *mut c_void = std::ptr::null_mut();
        let rc = SetEntriesInAclW(1, &entry, old, &mut new);
        if rc != 0 {
            LocalFree(descriptor);
            return Err(win32(rc, format!("build the DACL of {}", path.display())));
        }
        let rc = SetNamedSecurityInfoW(
            name.as_ptr(),
            SE_FILE_OBJECT,
            DACL_SECURITY_INFORMATION,
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            new,
            std::ptr::null_mut(),
        );
        LocalFree(new);
        LocalFree(descriptor);
        if rc != 0 {
            return Err(win32(rc, format!("write the DACL of {}", path.display())));
        }
    }
    Ok(())
}

/// A process created by [`spawn_suspended`]. Owns its process handle.
pub struct RawProcess {
    process: Handle,
    pid: u32,
    reaped: Option<ExitStatus>,
    /// Removed as soon as the process has ended.
    folder: Option<JobFolder>,
}

// The handle is an owned kernel handle; every use goes through `&mut self` behind the caller's
// mutex.
unsafe impl Send for RawProcess {}

impl RawProcess {
    pub fn id(&self) -> u32 {
        self.pid
    }

    pub fn handle(&self) -> Handle {
        self.process
    }

    pub fn kill(&mut self) -> io::Result<()> {
        if self.reaped.is_some() {
            return Ok(());
        }
        if unsafe { TerminateProcess(self.process, 1) } == 0 {
            let err = io::Error::last_os_error();
            // Like `Child::kill`: a process that already exited is not an error.
            if self.try_wait()?.is_some() {
                return Ok(());
            }
            return Err(err);
        }
        Ok(())
    }

    pub fn try_wait(&mut self) -> io::Result<Option<ExitStatus>> {
        self.wait_ms(0)
    }

    pub fn wait(&mut self) -> io::Result<ExitStatus> {
        const INFINITE: u32 = 0xFFFF_FFFF;
        self.wait_ms(INFINITE)?
            .ok_or_else(|| io::Error::other("infinite wait returned without exit"))
    }

    fn wait_ms(&mut self, ms: u32) -> io::Result<Option<ExitStatus>> {
        if let Some(status) = self.reaped {
            return Ok(Some(status));
        }
        const WAIT_OBJECT_0: u32 = 0;
        const WAIT_TIMEOUT: u32 = 0x102;
        match unsafe { WaitForSingleObject(self.process, ms) } {
            WAIT_OBJECT_0 => {
                let mut code = 0u32;
                if unsafe { GetExitCodeProcess(self.process, &mut code) } == 0 {
                    return Err(io::Error::last_os_error());
                }
                let status = ExitStatus::from_raw(code);
                self.reaped = Some(status);
                self.folder = None;
                Ok(Some(status))
            }
            WAIT_TIMEOUT => Ok(None),
            _ => Err(io::Error::last_os_error()),
        }
    }
}

impl Drop for RawProcess {
    fn drop(&mut self) {
        // The folder can only be removed once the process no longer uses it.
        let _ = self.kill();
        let _ = self.wait_ms(5000);
        unsafe { CloseHandle(self.process) };
    }
}

/// A suspended sandboxed worker: put it in its jobs, then [`Suspended::resume`].
pub struct Suspended {
    pub process: RawProcess,
    thread: Handle,
    /// Host end of the worker's stdin.
    pub stdin: File,
    /// Host end of the worker's stdout (its private reply channel, ADR 1001).
    pub stdout: File,
}

impl Suspended {
    pub fn resume(self) -> (RawProcess, File, File) {
        // Take the fields out without running `Drop`, which would kill the process.
        let this = std::mem::ManuallyDrop::new(self);
        unsafe {
            ResumeThread(this.thread);
            CloseHandle(this.thread);
            (
                std::ptr::read(&this.process),
                std::ptr::read(&this.stdin),
                std::ptr::read(&this.stdout),
            )
        }
    }
}

impl Drop for Suspended {
    fn drop(&mut self) {
        // Only reached when `resume` was not called: the caller gave up, so the process dies.
        if self.thread != 0 {
            unsafe {
                TerminateProcess(self.process.handle(), 1);
                CloseHandle(self.thread);
            }
            self.thread = 0;
        }
    }
}

/// Create `program` suspended inside the AppContainer and inside `jobs` (an outer job before the ones nested
/// in it), with only its three standard pipes inherited. It is in the jobs from the moment it exists:
/// a host killed before it could assign them would leave a suspended process that nothing ends.
pub fn spawn_suspended(
    program: &Program,
    folder: JobFolder,
    jobs: &[Handle],
) -> io::Result<Suspended> {
    let sid = container_sid()?;
    // CreateProcessW may write into the command line, so it gets its own buffer.
    let mut command_line = wide(&program.command_line()?);
    grant_files(program)?;

    let (child_in, host_in) = pipe(true)?; // child reads, host writes
    let (host_out, child_out) = match pipe(false) {
        Ok(p) => p,
        Err(e) => {
            unsafe {
                CloseHandle(child_in);
                CloseHandle(host_in);
            }
            return Err(e);
        }
    };
    // Always there: without it Node opens NUL in its place at start and gives up where the container may
    // not (ADR 1008). It is read and dropped, or, with CRAFT_WORKER_STDERR set, forwarded to the
    // host's, so a worker that exits before answering says why (CI sets it).
    let (host_err, child_err) = match pipe(false) {
        Ok(p) => p,
        Err(e) => {
            unsafe {
                CloseHandle(child_in);
                CloseHandle(host_in);
                CloseHandle(host_out);
                CloseHandle(child_out);
            }
            return Err(e);
        }
    };
    let close_all = || unsafe {
        CloseHandle(child_in);
        CloseHandle(host_in);
        CloseHandle(host_out);
        CloseHandle(child_out);
        CloseHandle(host_err);
        CloseHandle(child_err);
    };

    const PROC_THREAD_ATTRIBUTE_HANDLE_LIST: usize = 0x0002_0002;
    const PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES: usize = 0x0002_0009;
    const PROC_THREAD_ATTRIBUTE_JOB_LIST: usize = 0x0002_000D;
    const ATTRIBUTES: u32 = 3;
    let mut size = 0usize;
    unsafe { InitializeProcThreadAttributeList(std::ptr::null_mut(), ATTRIBUTES, 0, &mut size) };
    let mut list = vec![0u8; size];
    let list_ptr = list.as_mut_ptr() as *mut c_void;
    if unsafe { InitializeProcThreadAttributeList(list_ptr, ATTRIBUTES, 0, &mut size) } == 0 {
        let e = io::Error::last_os_error();
        close_all();
        return Err(e);
    }
    // No capability that Windows knows; this one only opens the job's own folder.
    const SE_GROUP_ENABLED: u32 = 4;
    let mut capability = SidAndAttributes {
        sid: folder.capability(),
        attributes: SE_GROUP_ENABLED,
    };
    let mut capabilities = SecurityCapabilities {
        app_container_sid: sid,
        capabilities: &mut capability,
        capability_count: 1,
        reserved: 0,
    };
    let inherit = [child_in, child_out, child_err];
    let ok = unsafe {
        UpdateProcThreadAttribute(
            list_ptr,
            0,
            PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
            &mut capabilities as *mut _ as *mut c_void,
            std::mem::size_of::<SecurityCapabilities>(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
        ) != 0
            && UpdateProcThreadAttribute(
                list_ptr,
                0,
                PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                inherit.as_ptr() as *mut c_void,
                std::mem::size_of_val(&inherit),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            ) != 0
            && UpdateProcThreadAttribute(
                list_ptr,
                0,
                PROC_THREAD_ATTRIBUTE_JOB_LIST,
                jobs.as_ptr() as *mut c_void,
                std::mem::size_of_val(jobs),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            ) != 0
    };
    if !ok {
        let e = io::Error::last_os_error();
        unsafe { DeleteProcThreadAttributeList(list_ptr) };
        close_all();
        return Err(e);
    }

    const STARTF_USESTDHANDLES: u32 = 0x100;
    const CREATE_SUSPENDED: u32 = 0x4;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    const CREATE_UNICODE_ENVIRONMENT: u32 = 0x0400;
    const EXTENDED_STARTUPINFO_PRESENT: u32 = 0x0008_0000;
    let mut startup: StartupInfoEx = unsafe { std::mem::zeroed() };
    startup.startup.cb = std::mem::size_of::<StartupInfoEx>() as u32;
    startup.startup.flags = STARTF_USESTDHANDLES;
    startup.startup.std_input = child_in;
    startup.startup.std_output = child_out;
    startup.startup.std_error = child_err;
    startup.attribute_list = list_ptr;

    let application = wide(program.exe.as_os_str());
    let mut environment = environment(folder.path());
    let mut info: ProcessInformation = unsafe { std::mem::zeroed() };
    let created = unsafe {
        CreateProcessW(
            application.as_ptr(),
            command_line.as_mut_ptr(),
            std::ptr::null_mut(),
            std::ptr::null_mut(),
            1,
            CREATE_SUSPENDED
                | CREATE_NO_WINDOW
                | CREATE_UNICODE_ENVIRONMENT
                | EXTENDED_STARTUPINFO_PRESENT,
            environment.as_mut_ptr().cast(),
            std::ptr::null(),
            &mut startup.startup,
            &mut info,
        )
    };
    let create_error = io::Error::last_os_error();
    unsafe {
        DeleteProcThreadAttributeList(list_ptr);
        // The child holds its own copies now; the host closes its handles to the child ends so
        // EOF propagates when the worker exits.
        CloseHandle(child_in);
        CloseHandle(child_out);
        CloseHandle(child_err);
    }
    // SAFETY: the host's own read end, owned from here on by the thread, which ends with the process.
    let mut from = unsafe { File::from_raw_handle(host_err as *mut c_void) };
    let forward = std::env::var_os("CRAFT_WORKER_STDERR").is_some();
    std::thread::spawn(move || {
        let _ = if forward {
            io::copy(&mut from, &mut io::stderr())
        } else {
            io::copy(&mut from, &mut io::sink())
        };
    });
    if created == 0 {
        unsafe {
            CloseHandle(host_in);
            CloseHandle(host_out);
        }
        return Err(io::Error::new(
            create_error.kind(),
            format!(
                "start {} in the AppContainer: {create_error}",
                program.exe.display()
            ),
        ));
    }
    Ok(Suspended {
        process: RawProcess {
            process: info.process,
            pid: info.process_id,
            reaped: None,
            folder: Some(folder),
        },
        thread: info.thread,
        stdin: unsafe { File::from_raw_handle(host_in as *mut c_void) },
        stdout: unsafe { File::from_raw_handle(host_out as *mut c_void) },
    })
}

/// The job's environment: only what Windows and the DLL search need, because the user's variables may
/// hold secrets, and the job's folder. That has a name of its own: Windows sets TEMP to the folder that
/// all processes of the container share, whatever is given here, and needs LOCALAPPDATA for it.
fn environment(folder: &Path) -> Vec<u16> {
    let mut block: Vec<u16> = Vec::new();
    let mut add = |name: &str, value: &OsStr| {
        block.extend(name.encode_utf16().chain([u16::from(b'=')]));
        block.extend(value.encode_wide().chain([0]));
    };
    for name in ["LOCALAPPDATA", "PATH", "SystemDrive", "SystemRoot"] {
        if let Some(value) = std::env::var_os(name) {
            add(name, &value);
        }
    }
    add(craft_protocol::rpc::JOB_FOLDER, folder.as_os_str());
    block.push(0);
    block
}

/// An anonymous pipe as `(read, write)`. `child_reads` says which end the child inherits; only
/// that end is made inheritable.
fn pipe(child_reads: bool) -> io::Result<(Handle, Handle)> {
    const HANDLE_FLAG_INHERIT: u32 = 1;
    let mut read: Handle = 0;
    let mut write: Handle = 0;
    if unsafe { CreatePipe(&mut read, &mut write, std::ptr::null_mut(), 0) } == 0 {
        return Err(io::Error::last_os_error());
    }
    let child_end = if child_reads { read } else { write };
    if unsafe { SetHandleInformation(child_end, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT) } == 0 {
        let e = io::Error::last_os_error();
        unsafe {
            CloseHandle(read);
            CloseHandle(write);
        }
        return Err(e);
    }
    Ok((read, write))
}

/// Whether process `pid` runs in an AppContainer (its token says so). For tests and diagnostics.
pub fn process_in_app_container(pid: u32) -> io::Result<bool> {
    const PROCESS_QUERY_LIMITED_INFORMATION: u32 = 0x1000;
    const TOKEN_QUERY: u32 = 0x0008;
    const TOKEN_IS_APP_CONTAINER: u32 = 29;
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut token: Handle = 0;
        let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
        let open_error = io::Error::last_os_error();
        CloseHandle(process);
        if opened == 0 {
            return Err(open_error);
        }
        let mut value = 0u32;
        let mut len = 0u32;
        let ok = GetTokenInformation(
            token,
            TOKEN_IS_APP_CONTAINER,
            &mut value as *mut u32 as *mut c_void,
            4,
            &mut len,
        );
        let error = io::Error::last_os_error();
        CloseHandle(token);
        if ok == 0 {
            return Err(error);
        }
        Ok(value != 0)
    }
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain(std::iter::once(0)).collect()
}

fn win32(code: u32, what: String) -> io::Error {
    let os = io::Error::from_raw_os_error(code as i32);
    io::Error::new(os.kind(), format!("{what}: {os}"))
}

#[repr(C)]
struct SecurityCapabilities {
    app_container_sid: Psid,
    capabilities: *mut SidAndAttributes,
    capability_count: u32,
    reserved: u32,
}

#[repr(C)]
struct SidAndAttributes {
    sid: Psid,
    attributes: u32,
}

#[repr(C)]
struct Trustee {
    multiple: *mut c_void,
    multiple_operation: u32,
    form: u32,
    kind: u32,
    name: Psid,
}

#[repr(C)]
struct ExplicitAccess {
    permissions: u32,
    mode: u32,
    inheritance: u32,
    trustee: Trustee,
}

#[repr(C)]
struct StartupInfo {
    cb: u32,
    reserved: *mut u16,
    desktop: *mut u16,
    title: *mut u16,
    x: u32,
    y: u32,
    x_size: u32,
    y_size: u32,
    x_count_chars: u32,
    y_count_chars: u32,
    fill_attribute: u32,
    flags: u32,
    show_window: u16,
    reserved2_len: u16,
    reserved2: *mut u8,
    std_input: Handle,
    std_output: Handle,
    std_error: Handle,
}

#[repr(C)]
struct StartupInfoEx {
    startup: StartupInfo,
    attribute_list: *mut c_void,
}

#[repr(C)]
struct ProcessInformation {
    process: Handle,
    thread: Handle,
    process_id: u32,
    thread_id: u32,
}

#[link(name = "userenv")]
unsafe extern "system" {
    fn CreateAppContainerProfile(
        name: *const u16,
        display_name: *const u16,
        description: *const u16,
        capabilities: *mut c_void,
        capability_count: u32,
        sid: *mut Psid,
    ) -> i32;
    fn DeriveAppContainerSidFromAppContainerName(name: *const u16, sid: *mut Psid) -> i32;
}

#[link(name = "advapi32")]
unsafe extern "system" {
    fn GetNamedSecurityInfoW(
        name: *const u16,
        object_type: u32,
        info: u32,
        owner: *mut Psid,
        group: *mut Psid,
        dacl: *mut *mut c_void,
        sacl: *mut *mut c_void,
        descriptor: *mut *mut c_void,
    ) -> u32;
    fn SetEntriesInAclW(
        count: u32,
        entries: *const ExplicitAccess,
        old: *mut c_void,
        new: *mut *mut c_void,
    ) -> u32;
    fn OpenProcessToken(process: Handle, access: u32, token: *mut Handle) -> i32;
    fn GetTokenInformation(
        token: Handle,
        class: u32,
        info: *mut c_void,
        length: u32,
        return_length: *mut u32,
    ) -> i32;
    fn SetNamedSecurityInfoW(
        name: *const u16,
        object_type: u32,
        info: u32,
        owner: Psid,
        group: Psid,
        dacl: *mut c_void,
        sacl: *mut c_void,
    ) -> u32;
}

#[link(name = "kernel32")]
unsafe extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> Handle;
    fn CreatePipe(read: *mut Handle, write: *mut Handle, attrs: *mut c_void, size: u32) -> i32;
    fn SetHandleInformation(handle: Handle, mask: u32, flags: u32) -> i32;
    fn InitializeProcThreadAttributeList(
        list: *mut c_void,
        count: u32,
        flags: u32,
        size: *mut usize,
    ) -> i32;
    fn UpdateProcThreadAttribute(
        list: *mut c_void,
        flags: u32,
        attribute: usize,
        value: *mut c_void,
        size: usize,
        previous: *mut c_void,
        return_size: *mut usize,
    ) -> i32;
    fn DeleteProcThreadAttributeList(list: *mut c_void);
    fn CreateProcessW(
        application: *const u16,
        command_line: *mut u16,
        process_attrs: *mut c_void,
        thread_attrs: *mut c_void,
        inherit: i32,
        flags: u32,
        environment: *mut c_void,
        directory: *const u16,
        startup: *mut StartupInfo,
        info: *mut ProcessInformation,
    ) -> i32;
    fn ResumeThread(thread: Handle) -> u32;
    fn TerminateProcess(process: Handle, code: u32) -> i32;
    fn WaitForSingleObject(handle: Handle, ms: u32) -> u32;
    fn GetExitCodeProcess(process: Handle, code: *mut u32) -> i32;
    fn CloseHandle(handle: Handle) -> i32;
    fn LocalFree(memory: *mut c_void) -> *mut c_void;
}

#[cfg(test)]
mod tests {
    //! The test executable runs itself in the AppContainer ([`child_probe`]) and reports what it
    //! could reach. The host side checks the same things are reachable without the sandbox, so a
    //! "denied" cannot come from a path that does not exist.
    use super::*;
    use std::io::{BufReader, Read, Write};
    use std::net::TcpListener;
    use std::time::Duration;

    /// Run inside the container by [`the_container_reaches_only_its_own_folder`];
    /// does nothing when run normally.
    #[test]
    fn child_probe() {
        if !process_in_app_container(std::process::id()).expect("own token") {
            return;
        }
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).expect("request line");
        let mut parts = line.trim_end().splitn(3, '|');
        let port: u16 = parts.next().unwrap().parse().unwrap();
        let secret = PathBuf::from(parts.next().unwrap());
        let other_job = PathBuf::from(parts.next().unwrap());
        let read = |path: &Path| match std::fs::read(path) {
            Ok(_) => "ok".to_owned(),
            Err(e) => format!("denied {:?}", e.kind()),
        };
        let own = std::env::var_os(craft_protocol::rpc::JOB_FOLDER).expect("a folder");
        let own = Path::new(&own).join("own.txt");
        let own = std::fs::write(&own, b"x").map_or_else(|e| e.to_string(), |()| read(&own));
        let program = match start_a_program() {
            Ok(()) => "ok".to_owned(),
            Err(e) => format!("denied {:?}", e.raw_os_error()),
        };
        let write_target = secret.with_extension("written");
        let write = match std::fs::write(&write_target, b"x") {
            Ok(()) => "ok".to_owned(),
            Err(e) => format!("denied {:?}", e.kind()),
        };
        let addr = std::net::SocketAddr::from(([127, 0, 0, 1], port));
        let net = match std::net::TcpStream::connect_timeout(&addr, Duration::from_secs(2)) {
            Ok(_) => "ok".to_owned(),
            Err(e) => format!("denied {:?}", e.kind()),
        };
        let me = process_in_app_container(std::process::id())
            .map(|b| b.to_string())
            .unwrap_or_else(|e| format!("error {e}"));
        println!("SANDBOX appcontainer={me}");
        println!("SANDBOX read={}", read(&secret));
        println!("SANDBOX write={write}");
        println!("SANDBOX net={net}");
        println!("SANDBOX own={own}");
        println!("SANDBOX other={}", read(&other_job));
        println!("SANDBOX program={program}");
        println!("SANDBOX user={:?}", std::env::var_os("USERPROFILE"));
    }

    fn start_a_program() -> io::Result<()> {
        use std::process::{Command, Stdio};
        Command::new(std::env::current_exe()?)
            .arg("--list")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .output()
            .map(|_| ())
    }

    #[test]
    fn the_container_reaches_only_its_own_folder() {
        let secret =
            std::env::temp_dir().join(format!("craft-sandbox-secret-{}.txt", std::process::id()));
        std::fs::write(&secret, b"the user's file").expect("write the secret");
        assert_eq!(
            std::fs::read(&secret).expect("host reads it"),
            b"the user's file"
        );
        let listener = TcpListener::bind("127.0.0.1:0").expect("listener");
        let port = listener.local_addr().unwrap().port();
        listener.set_nonblocking(true).unwrap();
        // The host itself can connect: a refused connection below is the sandbox, not the port.
        drop(std::net::TcpStream::connect(("127.0.0.1", port)).expect("host connects"));
        while listener.accept().is_ok() {}

        let exe = std::env::current_exe().expect("test exe");
        start_a_program().expect("the host can start one");
        let root = std::env::temp_dir().join(format!("craft-folders-{}", std::process::id()));
        let folder = JobFolder::create(&root).expect("folder");
        let own_path = folder.path().to_owned();
        let other_job = JobFolder::create(&root).expect("another job's folder");
        let other_file = other_job.path().join("part.igs");
        std::fs::write(&other_file, b"another job's file").expect("write as the user");
        let limits = crate::job_object::LimitedJob::for_one_process(1 << 30).expect("job");
        let args = [
            "--exact",
            "sandbox::tests::child_probe",
            "--nocapture",
            "--test-threads=1",
        ]
        .map(OsString::from);
        let program = Program {
            args: &args,
            ..Program::plain(&exe)
        };
        let suspended =
            spawn_suspended(&program, folder, &[limits.handle()]).expect("spawn in the container");
        let (mut process, mut stdin, stdout) = suspended.resume();
        assert!(own_path.exists());
        writeln!(
            stdin,
            "{port}|{}|{}",
            secret.display(),
            other_file.display()
        )
        .expect("send the request");
        drop(stdin);
        let mut report = String::new();
        BufReader::new(stdout)
            .read_to_string(&mut report)
            .expect("read the report");
        let status = process.wait().expect("wait");
        // libtest prints "test ... " on the same line as the first report line, so search within lines.
        let lines: Vec<&str> = report
            .lines()
            .filter_map(|l| l.find("SANDBOX ").map(|i| &l[i + "SANDBOX ".len()..]))
            .collect();
        let _ = std::fs::remove_file(&secret);
        let _ = std::fs::remove_file(secret.with_extension("written"));
        assert!(status.success(), "child failed: {status:?}\n{report}");
        assert_eq!(lines.len(), 8, "no report from the child:\n{report}");
        assert_eq!(lines[0], "appcontainer=true", "{report}");
        assert!(lines[1].starts_with("read=denied"), "{report}");
        assert!(lines[2].starts_with("write=denied"), "{report}");
        assert!(lines[3].starts_with("net=denied"), "{report}");
        assert_eq!(lines[4], "own=ok", "{report}");
        assert_eq!(lines[5], "other=denied PermissionDenied", "{report}");
        // ERROR_NOT_ENOUGH_QUOTA: the limit on processes, not something the test program lacks.
        assert_eq!(lines[6], "program=denied Some(1816)", "{report}");
        assert_eq!(lines[7], "user=None", "no variables of the user: {report}");
        println!("{}", lines.join("; "));
        assert!(!own_path.exists(), "removed once the process has ended");
        drop(other_job);
        std::fs::remove_dir(&root).expect("nothing is left");
    }

    /// The host may be killed at any moment: Windows then closes its job handles, and that alone must
    /// end a process it has only just created, which is suspended and would otherwise stay for ever.
    #[test]
    fn a_process_that_has_not_run_yet_dies_with_the_host_job() {
        let root = std::env::temp_dir().join(format!("craft-unborn-{}", std::process::id()));
        let exe = std::env::current_exe().expect("test exe");
        for host_dies in [true, false] {
            let host = crate::job_object::JobGuard::install().expect("host job");
            let limits = crate::job_object::LimitedJob::for_one_process(1 << 30).expect("job");
            let folder = JobFolder::create(&root).expect("folder");
            let jobs = [host.handle(), limits.handle()];
            let mut suspended =
                spawn_suspended(&Program::plain(&exe), folder, &jobs).expect("spawn");
            let alive = suspended.process.try_wait().expect("state");
            assert!(alive.is_none(), "it waits to be resumed: {alive:?}");
            if host_dies {
                drop(host);
            } else {
                drop(limits);
            }
            let ended = suspended.process.wait_ms(5000).expect("wait");
            assert!(ended.is_some(), "host_dies={host_dies}: still there");
        }
        std::fs::remove_dir(&root).expect("nothing is left");
    }

    #[test]
    fn the_host_itself_is_not_in_a_container() {
        assert!(!process_in_app_container(std::process::id()).expect("own token"));
    }
}
