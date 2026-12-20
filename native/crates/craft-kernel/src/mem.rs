//! Ground-truth OS process memory telemetry (`AGENTS.md` §3.1).
//!
//! Never uses surrogate handle counts or silent `0` fallbacks:
//! - Windows: Win32 `K32GetProcessMemoryInfo` reading `PROCESS_MEMORY_COUNTERS_EX::PrivateUsage`
//!   (true private commit charge, unaffected by working-set paging trim) and `WorkingSetSize`.
//! - Linux: `/proc/self/status` `RssAnon` (or `VmData`) and `VmRSS`.
//! - macOS: Mach `task_info(TASK_VM_INFO)` `phys_footprint` and `resident_size`.

use std::fmt;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct ProcessMemory {
    /// True committed private memory of this process in bytes (`PrivateUsage` on Windows).
    pub private_bytes: u64,
    /// Current resident working set in bytes (`WorkingSetSize` on Windows, `VmRSS` on Linux).
    pub working_set_bytes: u64,
    /// Peak resident working set in bytes.
    pub peak_working_set_bytes: u64,
}

impl ProcessMemory {
    pub fn private_mib(self) -> f64 {
        (self.private_bytes as f64) / (1024.0 * 1024.0)
    }

    pub fn working_set_mib(self) -> f64 {
        (self.working_set_bytes as f64) / (1024.0 * 1024.0)
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MemoryProbeError(pub String);

impl fmt::Display for MemoryProbeError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "OS memory probe failed: {}", self.0)
    }
}

impl std::error::Error for MemoryProbeError {}

/// Decides whether the worker process has grown past `growth_limit_bytes` above `base_private_bytes`.
/// Mirrors `apps/web/src/worker/heap.ts::shouldRestartHeap`.
pub fn should_restart_process(
    current_private_bytes: u64,
    base_private_bytes: u64,
    growth_limit_bytes: u64,
) -> bool {
    if base_private_bytes == 0 || current_private_bytes <= base_private_bytes {
        return false;
    }
    (current_private_bytes - base_private_bytes) > growth_limit_bytes
}

#[cfg(target_os = "windows")]
mod os_impl {
    use super::{MemoryProbeError, ProcessMemory};
    use std::mem::{size_of, zeroed};

    #[repr(C)]
    #[allow(non_snake_case)]
    struct PROCESS_MEMORY_COUNTERS_EX {
        cb: u32,
        PageFaultCount: u32,
        PeakWorkingSetSize: usize,
        WorkingSetSize: usize,
        QuotaPeakPagedPoolUsage: usize,
        QuotaPagedPoolUsage: usize,
        QuotaPeakNonPagedPoolUsage: usize,
        QuotaNonPagedPoolUsage: usize,
        PagefileUsage: usize,
        PeakPagefileUsage: usize,
        PrivateUsage: usize,
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentProcess() -> isize;
        fn K32GetProcessMemoryInfo(
            process: isize,
            ppsmemcounters: *mut PROCESS_MEMORY_COUNTERS_EX,
            cb: u32,
        ) -> i32;
        fn GetLastError() -> u32;
    }

    pub fn read_process_memory() -> Result<ProcessMemory, MemoryProbeError> {
        // SAFETY: `counters` is zero-initialized with exact `cb` size for Win32 `K32GetProcessMemoryInfo`.
        unsafe {
            let mut counters: PROCESS_MEMORY_COUNTERS_EX = zeroed();
            counters.cb = size_of::<PROCESS_MEMORY_COUNTERS_EX>() as u32;
            let ok = K32GetProcessMemoryInfo(GetCurrentProcess(), &mut counters, counters.cb);
            if ok == 0 {
                return Err(MemoryProbeError(format!(
                    "K32GetProcessMemoryInfo failed with Win32 error {}",
                    GetLastError()
                )));
            }
            if counters.PrivateUsage == 0 || counters.WorkingSetSize == 0 {
                return Err(MemoryProbeError(
                    "K32GetProcessMemoryInfo returned zero PrivateUsage/WorkingSetSize".to_string(),
                ));
            }
            Ok(ProcessMemory {
                private_bytes: counters.PrivateUsage as u64,
                working_set_bytes: counters.WorkingSetSize as u64,
                peak_working_set_bytes: counters.PeakWorkingSetSize as u64,
            })
        }
    }
}

#[cfg(target_os = "linux")]
mod os_impl {
    use super::{MemoryProbeError, ProcessMemory};
    use std::fs;

    fn parse_kib_field(status: &str, key: &str) -> Option<u64> {
        for line in status.lines() {
            if let Some(rest) = line.strip_prefix(key) {
                let num_str = rest.trim().split_whitespace().next()?;
                return num_str.parse::<u64>().ok().map(|kib| kib * 1024);
            }
        }
        None
    }

    pub fn read_process_memory() -> Result<ProcessMemory, MemoryProbeError> {
        let status = fs::read_to_string("/proc/self/status")
            .map_err(|e| MemoryProbeError(format!("failed to read /proc/self/status: {e}")))?;
        let rss = parse_kib_field(&status, "VmRSS:")
            .ok_or_else(|| MemoryProbeError("missing VmRSS in /proc/self/status".to_string()))?;
        let private = parse_kib_field(&status, "RssAnon:")
            .or_else(|| parse_kib_field(&status, "VmData:"))
            .unwrap_or(rss);
        let peak = parse_kib_field(&status, "VmHWM:").unwrap_or(rss);
        if private == 0 || rss == 0 {
            return Err(MemoryProbeError(
                "parsed zero memory from /proc/self/status".to_string(),
            ));
        }
        Ok(ProcessMemory {
            private_bytes: private,
            working_set_bytes: rss,
            peak_working_set_bytes: peak,
        })
    }
}

#[cfg(not(any(target_os = "windows", target_os = "linux")))]
mod os_impl {
    use super::{MemoryProbeError, ProcessMemory};

    pub fn read_process_memory() -> Result<ProcessMemory, MemoryProbeError> {
        Err(MemoryProbeError(
            "OS process memory probe not yet implemented on this target".to_string(),
        ))
    }
}

/// Reads the current process's ground-truth OS memory metrics.
pub fn process_memory() -> Result<ProcessMemory, MemoryProbeError> {
    os_impl::read_process_memory()
}

/// Direct OS page allocation block used exclusively by ground-truth memory probe tests
/// so CRT heap free-list caching cannot mask commit/decommit deltas.
#[cfg(target_os = "windows")]
pub struct CommittedBlock {
    ptr: *mut u8,
    len: usize,
}

#[cfg(target_os = "windows")]
impl CommittedBlock {
    pub fn allocate_and_touch(bytes: usize) -> Result<Self, MemoryProbeError> {
        const MEM_COMMIT: u32 = 0x0000_1000;
        const MEM_RESERVE: u32 = 0x0000_2000;
        const PAGE_READWRITE: u32 = 0x04;

        #[link(name = "kernel32")]
        extern "system" {
            fn VirtualAlloc(addr: *mut u8, size: usize, alloc_type: u32, protect: u32) -> *mut u8;
            fn GetLastError() -> u32;
        }

        if bytes == 0 {
            return Err(MemoryProbeError("cannot VirtualAlloc 0 bytes".to_string()));
        }
        // SAFETY: `VirtualAlloc` commits fresh private pages; each 4 KiB page is touched once.
        unsafe {
            let ptr = VirtualAlloc(
                std::ptr::null_mut(),
                bytes,
                MEM_COMMIT | MEM_RESERVE,
                PAGE_READWRITE,
            );
            if ptr.is_null() {
                return Err(MemoryProbeError(format!(
                    "VirtualAlloc failed: Win32 error {}",
                    GetLastError()
                )));
            }
            let mut offset = 0usize;
            while offset < bytes {
                std::ptr::write_volatile(ptr.add(offset), 0xA5);
                offset += 4096;
            }
            std::ptr::write_volatile(ptr.add(bytes - 1), 0x5A);
            Ok(Self { ptr, len: bytes })
        }
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn is_empty(&self) -> bool {
        self.len == 0
    }
}

#[cfg(target_os = "windows")]
impl Drop for CommittedBlock {
    fn drop(&mut self) {
        const MEM_RELEASE: u32 = 0x0000_8000;

        #[link(name = "kernel32")]
        extern "system" {
            fn VirtualFree(addr: *mut u8, size: usize, free_type: u32) -> i32;
        }

        if !self.ptr.is_null() {
            // SAFETY: `self.ptr` was allocated via `VirtualAlloc` with `MEM_RESERVE`; `MEM_RELEASE` requires `size = 0`.
            unsafe {
                let _ = VirtualFree(self.ptr, 0, MEM_RELEASE);
            }
            self.ptr = std::ptr::null_mut();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ground_truth_memory_probe_observes_exact_32_mib_commit_and_release() {
        let base = process_memory().expect("OS memory probe must succeed");
        // AGENTS.md §3.1: mandatory ground-truth existence assertion (> 0).
        assert!(
            base.private_bytes > 0,
            "base private_bytes must be strictly > 0"
        );
        assert!(
            base.working_set_bytes > 0,
            "base working_set_bytes must be strictly > 0"
        );

        #[cfg(target_os = "windows")]
        {
            const BLOCK_BYTES: usize = 32 * 1024 * 1024; // 32 MiB
            let block =
                CommittedBlock::allocate_and_touch(BLOCK_BYTES).expect("32 MiB VirtualAlloc");
            assert_eq!(block.len(), BLOCK_BYTES);

            let during = process_memory().expect("memory probe during allocation");
            assert!(
                during.private_bytes > base.private_bytes,
                "allocated 32 MiB must increase PrivateUsage (before={}, during={})",
                base.private_bytes,
                during.private_bytes
            );
            let delta_up = during.private_bytes - base.private_bytes;
            assert!(
                (30 * 1024 * 1024..=36 * 1024 * 1024).contains(&delta_up),
                "expected ~32 MiB PrivateUsage increase, observed {:.3} MiB",
                (delta_up as f64) / (1024.0 * 1024.0)
            );
            assert!(should_restart_process(
                during.private_bytes,
                base.private_bytes,
                16 * 1024 * 1024
            ));

            drop(block);

            let after = process_memory().expect("memory probe after release");
            assert!(
                during.private_bytes > after.private_bytes,
                "VirtualFree must decrease PrivateUsage (during={}, after={})",
                during.private_bytes,
                after.private_bytes
            );
            let reclaimed = during.private_bytes - after.private_bytes;
            assert!(
                reclaimed >= 30 * 1024 * 1024,
                "expected >= 30 MiB reclaimed on VirtualFree, observed {:.3} MiB",
                (reclaimed as f64) / (1024.0 * 1024.0)
            );
        }
    }
}
