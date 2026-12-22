//! Keep the shell and its workers out of Windows' power-saving scheduling (EcoQoS, ADR 1000 §5).
//!
//! Windows may move a program that is not in use to EcoQoS on its own. With every process of the
//! program in it, a 4.8 MB exchange takes about 8.2 ms instead of 5.5; with the shell and the
//! worker out of it, it stays under the 8 ms target even when all of WebView2 is throttled, so
//! WebView2's own power management is left alone.

use std::io;

/// Tell Windows that process `pid` always runs at full speed.
pub(crate) fn keep_full_speed(pid: u32) -> io::Result<()> {
    #[cfg(windows)]
    {
        const PROCESS_SET_INFORMATION: u32 = 0x0200;
        const PROCESS_POWER_THROTTLING: i32 = 4;
        const EXECUTION_SPEED: u32 = 1;
        // PROCESS_POWER_THROTTLING_STATE: version, the policies we decide, the ones switched on
        let state: [u32; 3] = [1, EXECUTION_SPEED, 0];
        // SAFETY: plain Win32 calls; `state` outlives them and the handle is closed once.
        unsafe {
            let process = OpenProcess(PROCESS_SET_INFORMATION, 0, pid);
            if process == 0 {
                return Err(io::Error::last_os_error());
            }
            let ok = SetProcessInformation(
                process,
                PROCESS_POWER_THROTTLING,
                state.as_ptr().cast(),
                std::mem::size_of_val(&state) as u32,
            );
            let error = io::Error::last_os_error();
            CloseHandle(process);
            if ok == 0 {
                return Err(error);
            }
        }
    }
    #[cfg(not(windows))]
    let _ = pid;
    Ok(())
}

#[cfg(windows)]
unsafe extern "system" {
    fn OpenProcess(access: u32, inherit: i32, pid: u32) -> isize;
    fn SetProcessInformation(
        process: isize,
        class: i32,
        info: *const std::ffi::c_void,
        size: u32,
    ) -> i32;
    fn CloseHandle(handle: isize) -> i32;
}
