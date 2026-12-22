//! Shared-buffer calls (ADR 1000) against the real `craft-worker.exe`. The sections are anonymous
//! file mappings, the same kernel object WebView2's shared buffers are made of.
#![cfg(windows)]

use std::ffi::c_void;
use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::thread;
use std::time::{Duration, Instant};

use craft_host::{SharedBuffers, SharedReply, SharedSection, Supervisor};
use craft_protocol::frame::{
    blob_ref, decode, encode_into, encode_owned, from_value, to_value, DType, OwnedBlob, FLAG_ERROR,
};
use craft_protocol::rpc::{method, RpcRequest, RpcResponse};
use rmpv::Value;

const MIB: usize = 1024 * 1024;

#[link(name = "kernel32")]
extern "system" {
    fn CreateFileMappingW(
        file: isize,
        security: *const c_void,
        protect: u32,
        size_high: u32,
        size_low: u32,
        name: *const u16,
    ) -> isize;
    fn MapViewOfFile(section: isize, access: u32, high: u32, low: u32, bytes: usize)
        -> *mut c_void;
    fn UnmapViewOfFile(view: *const c_void) -> i32;
    fn CloseHandle(handle: isize) -> i32;
}

fn worker_path() -> PathBuf {
    let exe = std::env::current_exe().expect("current exe");
    exe.ancestors()
        .skip(1)
        .map(|dir| dir.join("craft-worker.exe"))
        .find(|p| p.is_file())
        .expect("craft-worker.exe not built; run cargo build -p craft-worker")
}

fn section(capacity: usize) -> SharedSection {
    const PAGE_READWRITE: u32 = 4;
    const FILE_MAP_READ_WRITE: u32 = 6;
    unsafe {
        let handle = CreateFileMappingW(
            -1,
            std::ptr::null(),
            PAGE_READWRITE,
            0,
            capacity as u32,
            std::ptr::null(),
        );
        assert_ne!(handle, 0, "{}", std::io::Error::last_os_error());
        let view = MapViewOfFile(handle, FILE_MAP_READ_WRITE, 0, 0, capacity);
        assert!(!view.is_null(), "{}", std::io::Error::last_os_error());
        SharedSection {
            handle,
            view: view.cast(),
        }
    }
}

/// Plays the page: writes request frames into the buffers and reads replies out of them.
struct Page {
    sup: Arc<Supervisor>,
    epoch: u64,
    capacity: usize,
    request: SharedSection,
    reply: SharedSection,
    released: Arc<AtomicUsize>,
}

struct Reply {
    response: RpcResponse,
    blobs: Vec<Vec<u8>>,
    is_error: bool,
    inline: bool,
}

impl Page {
    fn open(
        sup: &Arc<Supervisor>,
        epoch: u64,
        capacity: usize,
        released: &Arc<AtomicUsize>,
    ) -> Self {
        let (request, reply) = (section(capacity), section(capacity));
        let raw = [request, reply].map(|s| (s.handle, s.view as usize));
        let count = Arc::clone(released);
        let release = Box::new(move || {
            for (handle, view) in raw {
                unsafe {
                    assert_ne!(UnmapViewOfFile(view as *const c_void), 0);
                    assert_ne!(CloseHandle(handle), 0);
                }
            }
            count.fetch_add(1, Ordering::SeqCst);
        });
        let buffers = unsafe { SharedBuffers::new(epoch, capacity, request, reply, release) };
        sup.set_shared_buffers(buffers).expect("set buffers");
        Self {
            sup: Arc::clone(sup),
            epoch,
            capacity,
            request,
            reply,
            released: Arc::clone(released),
        }
    }

    fn write(&self, id: u64, name: &str, args: Vec<Value>, blobs: &[Vec<u8>]) -> usize {
        let request = RpcRequest {
            id,
            method: name.into(),
            args,
        };
        let blobs: Vec<_> = blobs
            .iter()
            .map(|data| craft_protocol::frame::Blob {
                dtype: DType::U8,
                data,
            })
            .collect();
        let out = unsafe { std::slice::from_raw_parts_mut(self.request.view, self.capacity) };
        encode_into(&to_value(&request).unwrap(), &blobs, 0, out).expect("request fits")
    }

    fn send(&self, len: usize) -> std::io::Result<Reply> {
        let outcome = self.sup.invoke_shared(self.epoch, len, &mut |_, _| {})?;
        let (bytes, inline) = match outcome.reply {
            SharedReply::InBuffer(n) => (
                unsafe { std::slice::from_raw_parts(self.reply.view, n) }.to_vec(),
                false,
            ),
            SharedReply::Inline(bytes) => (bytes, true),
        };
        let decoded = decode(&bytes).expect("reply frame");
        Ok(Reply {
            response: from_value(&decoded.metadata).expect("response"),
            blobs: decoded.blobs.iter().map(|b| b.data.to_vec()).collect(),
            is_error: decoded.flags & FLAG_ERROR != 0,
            inline,
        })
    }

    fn call(&self, id: u64, name: &str, args: Vec<Value>, blobs: &[Vec<u8>]) -> Reply {
        let len = self.write(id, name, args, blobs);
        self.send(len).expect("shared call")
    }

    /// Echo `bytes` pseudo-random bytes and require them back unchanged.
    fn echo(&self, id: u64, bytes: usize) -> Reply {
        let payload = pattern(id, bytes);
        let reply = self.call(
            id,
            method::ECHO_BLOBS,
            vec![blob_ref(0)],
            std::slice::from_ref(&payload),
        );
        assert!(!reply.is_error, "{:?}", reply.response.error);
        assert_eq!(reply.response.id, id);
        assert!(
            reply.blobs == [payload],
            "echo {id} must return the same bytes"
        );
        reply
    }
}

fn pattern(seed: u64, bytes: usize) -> Vec<u8> {
    let mut x = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    (0..bytes)
        .map(|_| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x as u8
        })
        .collect()
}

fn setup(limit_mib: u64, capacity: usize) -> (Arc<Supervisor>, Page) {
    let sup = Arc::new(Supervisor::new(worker_path(), limit_mib * MIB as u64).expect("supervisor"));
    sup.start().expect("start");
    let page = Page::open(&sup, 1, capacity, &Arc::new(AtomicUsize::new(0)));
    (sup, page)
}

fn wait(what: &str, mut done: impl FnMut() -> bool) {
    let start = Instant::now();
    while !done() {
        assert!(
            start.elapsed() < Duration::from_secs(10),
            "timed out: {what}"
        );
        thread::sleep(Duration::from_millis(5));
    }
}

#[test]
fn large_frames_round_trip_in_the_buffer() {
    let (_sup, page) = setup(512, 8 * MIB);
    for id in 1..=20 {
        assert!(!page.echo(id, 4_800_000 + id as usize).inline);
    }
    // Shrinking frames: nothing of a longer predecessor may show through.
    for (i, size) in [65_536, 4_097, 13, 0].into_iter().enumerate() {
        page.echo(100 + i as u64, size);
    }
}

#[test]
fn exact_capacity_works_and_longer_requests_are_refused_without_running() {
    let capacity = MIB;
    let (sup, page) = setup(512, capacity);
    // The reply metadata is longer than the request's, so an exactly full request also exercises
    // the inline reply.
    let overhead = page.write(1, method::ECHO_BLOBS, vec![blob_ref(0)], &[vec![0; 8]]) - 8;
    let payload = capacity - overhead;
    assert_eq!(
        page.write(
            1,
            method::ECHO_BLOBS,
            vec![blob_ref(0)],
            &[vec![0; payload]]
        ),
        capacity
    );
    page.echo(2, payload);
    for len in [capacity + 1, usize::MAX] {
        let error = page.send(len).err().expect("over capacity");
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    }
    let error = sup.invoke_shared(99, 16, &mut |_, _| {}).unwrap_err();
    assert_eq!(
        error.kind(),
        std::io::ErrorKind::InvalidInput,
        "stale epoch"
    );
    page.echo(3, 1000);
}

#[test]
fn a_reply_that_does_not_fit_comes_back_inline_and_runs_once() {
    // sessionProbe lists every blob key, so its reply outgrows a request that is tiny.
    let (_sup, page) = setup(512, 64 * 1024);
    for i in 0..40u64 {
        let key = format!("{i:0>4000}");
        let reply = page.call(
            i,
            method::ADD_BLOB,
            vec![key.into(), blob_ref(0)],
            &[vec![1; 8]],
        );
        assert!(!reply.is_error && !reply.inline);
    }
    let reply = page.call(77, method::SESSION_PROBE, vec![], &[]);
    assert!(!reply.is_error, "{:?}", reply.response.error);
    assert!(reply.inline, "160 KB of keys cannot fit 64 KiB");
    assert_eq!(reply.response.id, 77);
}

#[test]
fn an_overflowing_reply_does_not_run_the_call_again() {
    // Buffers exactly as long as the request: retainProbe's reply is longer, and running the call
    // twice would retain 128 MiB instead of 64.
    let (sup, page) = setup(512, MIB);
    let args = || vec![Value::from(64 * MIB as u64)];
    let len = page.write(1, method::RETAIN_PROBE, args(), &[]);
    let usage = || {
        let reply = sup.invoke(method::MEMORY_PROBE, vec![]).expect("probe");
        reply.response.private_bytes.expect("private bytes")
    };
    let tight = Page::open(&sup, 2, len, &page.released);
    let before = usage();
    assert!(before > 0, "ground truth exists (AGENTS.md §3.1)");
    let reply = tight.call(1, method::RETAIN_PROBE, args(), &[]);
    assert!(!reply.is_error && reply.inline);
    let grown = usage() - before;
    let mib = MIB as u64;
    assert!((60 * mib..100 * mib).contains(&grown), "grew {grown}");
}

#[test]
fn corrupt_frames_and_lengths_are_refused_and_the_worker_survives() {
    let (sup, page) = setup(512, MIB);
    page.echo(1, 1000);
    let pid = sup.active_pid().unwrap();
    let len = page.write(2, method::ECHO_BLOBS, vec![blob_ref(0)], &[pattern(2, 256)]);
    let good = unsafe { std::slice::from_raw_parts(page.request.view, len) }.to_vec();
    let request = unsafe { std::slice::from_raw_parts_mut(page.request.view, MIB) };
    // Truncated or overlong lengths, then every header and blob-table byte broken in turn.
    for bad_len in [0, 1, 15, 16, 40, len - 1, len + 1, MIB] {
        assert!(
            page.send(bad_len).expect("answered").is_error,
            "length {bad_len}"
        );
    }
    for i in 0..40 {
        request[..len].copy_from_slice(&good);
        request[i] ^= 0xFF;
        let reply = page.send(len).expect("answered");
        // A dtype byte of 0xFF and every other header change is invalid; none may crash.
        assert!(reply.is_error, "byte {i}");
        assert_eq!(reply.response.error.unwrap().name, "TypeError", "byte {i}");
    }
    // The host-only methods are not reachable from a page frame.
    for name in [method::MAP_SHARED, method::CALL_SHARED] {
        assert!(
            page.call(3, name, vec![1.into(), 1.into(), 1.into(), 1.into()], &[])
                .is_error
        );
    }
    page.echo(4, 1000);
    assert_eq!(sup.active_pid().unwrap(), pid, "same worker throughout");
}

#[test]
fn shared_calls_survive_a_crash_and_a_cancel() {
    let (sup, page) = setup(512, MIB);
    page.echo(1, 500_000);

    let first = sup.active_pid().unwrap();
    let reply = page.call(2, method::CRASH_PROBE, vec![], &[]);
    assert!(reply.is_error && reply.inline);
    assert_eq!(reply.response.id, 2, "the page's own id");
    assert_eq!(reply.response.error.unwrap().name, "KernelCrash");
    page.echo(3, 500_000);
    let second = sup.active_pid().unwrap();
    assert_ne!(first, second);

    let canceller = {
        let sup = Arc::clone(&sup);
        thread::spawn(move || {
            thread::sleep(Duration::from_millis(200));
            sup.cancel_active().expect("cancel");
        })
    };
    let reply = page.call(4, method::SPIN_PROBE, vec![10_000.into()], &[]);
    canceller.join().unwrap();
    assert_eq!(
        reply.response.error.unwrap().code.as_deref(),
        Some("cancelled")
    );
    page.echo(5, 500_000);
    assert_ne!(second, sup.active_pid().unwrap());
}

#[test]
fn a_worker_killed_while_idle_is_replaced() {
    let (sup, page) = setup(512, MIB);
    let kill = || {
        let pid = sup.active_pid().unwrap().to_string();
        let out = std::process::Command::new("taskkill")
            .args(["/F", "/PID", &pid])
            .output()
            .expect("taskkill");
        assert!(out.status.success(), "{out:?}");
    };
    // Already mapped: the request may have run, so the caller is told and the next call works.
    page.echo(1, 1000);
    kill();
    let reply = page.call(2, method::MEMORY_PROBE, vec![], &[]);
    assert_eq!(reply.response.error.unwrap().name, "KernelCrash");
    page.echo(3, 1000);
    // Not mapped yet: nothing was sent, so the call itself succeeds on the replacement.
    let next = Page::open(&sup, 2, MIB, &page.released);
    kill();
    next.echo(4, 1000);
}

#[test]
fn a_hot_swapped_worker_maps_the_buffers_and_keeps_the_session() {
    let (sup, page) = setup(64, MIB);
    let stored = pattern(9, 300_000);
    let reply = page.call(
        1,
        method::ADD_BLOB,
        vec!["sha".into(), blob_ref(0)],
        &[stored],
    );
    assert!(!reply.is_error);
    for round in 0..3u64 {
        wait("standby", || sup.standby_pid().is_ok());
        let old = sup.active_pid().unwrap();
        let grow = vec![Value::from(80 * MIB as u64)];
        assert!(
            !page
                .call(10 + round, method::RETAIN_PROBE, grow, &[])
                .is_error
        );
        wait("hot-swap", || sup.active_pid().is_ok_and(|pid| pid != old));
        page.echo(20 + round, 500_000);
        let session = page.call(30 + round, method::SESSION_PROBE, vec![], &[]);
        let text = format!("{:?}", session.response.result);
        assert!(
            text.contains("sha") && text.contains("300000"),
            "mirrored blob: {text}"
        );
        // A session change starts a new swap budget, so every round really swaps.
        page.call(40 + round, method::SET_LOCALE, vec!["en".into()], &[]);
    }
}

#[test]
fn replaced_buffers_are_released_and_the_old_epoch_is_refused() {
    let (sup, mut page) = setup(512, MIB);
    let released = Arc::clone(&page.released);
    for epoch in 2..=11 {
        page.echo(epoch, 100_000);
        let next = Page::open(&sup, epoch, MIB, &released);
        assert_eq!(released.load(Ordering::SeqCst), epoch as usize - 1);
        assert!(sup.invoke_shared(epoch - 1, 16, &mut |_, _| {}).is_err());
        page = next;
        page.echo(epoch, 100_000);
    }
}

#[test]
fn progress_carries_the_page_id() {
    let (sup, page) = setup(512, MIB);
    let len = page.write(4242, method::PROGRESS_PROBE, vec![5.into()], &[]);
    let mut seen = vec![];
    sup.invoke_shared(1, len, &mut |id, p| seen.push((id, p.value)))
        .expect("progress");
    assert!(seen.len() >= 5, "{seen:?}");
    assert!(seen.iter().all(|(id, _)| *id == 4242));
}

#[test]
fn pipe_and_shared_calls_can_run_at_the_same_time() {
    let (sup, page) = setup(512, MIB);
    let piper = {
        let sup = Arc::clone(&sup);
        thread::spawn(move || {
            for i in 0..50u64 {
                let blob = OwnedBlob {
                    dtype: DType::U8,
                    data: pattern(1000 + i, 50_000),
                };
                let reply = sup
                    .invoke_with_blobs(
                        method::ECHO_BLOBS,
                        vec![blob_ref(0)],
                        std::slice::from_ref(&blob),
                    )
                    .expect("pipe echo");
                assert!(reply.blobs[0].data == blob.data);
            }
        })
    };
    for i in 0..50 {
        page.echo(i, 200_000);
    }
    piper.join().expect("pipe thread");
}

#[test]
fn a_thousand_calls_do_not_grow_the_worker() {
    let (_sup, page) = setup(512, 8 * MIB);
    let usage = |id| {
        let reply = page.call(id, method::MEMORY_PROBE, vec![], &[]);
        reply.response.private_bytes.expect("private bytes")
    };
    page.echo(1, 4_800_000);
    let before = usage(2);
    assert!(before > 0, "ground truth exists (AGENTS.md §3.1)");
    for id in 10..1010 {
        // Contents are checked elsewhere; one fixed pattern keeps this fast.
        let len = page.write(
            id,
            method::ECHO_BLOBS,
            vec![blob_ref(0)],
            &[vec![7; 1_000_000]],
        );
        assert!(!page.send(len).expect("echo").is_error);
    }
    let after = usage(3);
    println!("worker PrivateUsage over 1000 shared calls: {before} -> {after}");
    assert!(
        after.saturating_sub(before) < 16 * MIB as u64,
        "{before} -> {after}"
    );
}

/// The pipe codec and the shared codec must produce the same request bytes.
#[test]
fn shared_and_pipe_requests_are_byte_identical() {
    let (_sup, page) = setup(512, MIB);
    let data = pattern(5, 12_345);
    let len = page.write(
        5,
        method::ECHO_BLOBS,
        vec![blob_ref(0)],
        std::slice::from_ref(&data),
    );
    let request = RpcRequest {
        id: 5,
        method: method::ECHO_BLOBS.into(),
        args: vec![blob_ref(0)],
    };
    let blob = OwnedBlob {
        dtype: DType::U8,
        data,
    };
    let expected = encode_owned(&to_value(&request).unwrap(), &[blob], 0).unwrap();
    let written = unsafe { std::slice::from_raw_parts(page.request.view, len) };
    assert!(written == expected);
}

#[test]
fn output_and_messages_do_not_disturb_shared_calls() {
    let (sup, page) = setup(512, MIB);
    let pid = sup.active_pid().expect("pid");
    let printed = page.call(1, method::STDOUT_PROBE, vec![Value::from(MIB as u64)], &[]);
    assert!(!printed.is_error, "{:?}", printed.response.error);
    let reply = page.call(2, method::MESSAGE_PROBE, vec![Value::from(3u64)], &[]);
    assert_eq!(reply.response.messages.len(), 3, "the page gets them");
    assert!(page.echo(3, 100_000).response.messages.is_empty());
    assert_eq!(sup.active_pid().expect("pid"), pid, "same worker");
}
