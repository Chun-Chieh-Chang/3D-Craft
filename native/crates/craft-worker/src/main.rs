//! The isolated headless compute process (roadmap §2.3). It reads length-prefixed `CraftFrame`s
//! from stdin, executes one coarse-grained RPC each, and writes length-prefixed response frames to
//! the pipe it was given as standard output, which nothing else can print to (`channel.rs`).
//!
//! It owns the real OS memory baseline (`PrivateUsage`, `AGENTS.md` §3.1) and can be killed at any
//! time by `craft-host`: an OCCT crash or an infinite loop therefore cannot take the UI down.
//! Framing is `[u32 LE byte length][frame bytes]` repeated; a zero length is a clean shutdown.
//!
//! Every final response piggybacks the worker's true `PrivateUsage` in `RpcResponse.private_bytes`
//! so the supervisor never spends an extra `memoryProbe` round trip per call. Progress frames
//! (`FLAG_PROGRESS`, never `FLAG_RESPONSE`) may precede the final response on the same pipe; each
//! carries the request `id` it belongs to.

mod channel;
mod shared;
mod step_text;

use std::io::{self, BufReader, BufWriter, Read, Write};

use craft_kernel::mem::{process_memory, ProcessMemory};
use craft_kernel::{BoolOp, Frame, Hand, KernelContext, StepProduct, ThreadSpec};
use craft_protocol::frame::{
    self, as_blob_ref, decode, decode_shared, encode, encode_into, Blob, FrameError, OwnedBlob,
    FLAG_ERROR, FLAG_PROGRESS, FLAG_RESPONSE,
};
use craft_protocol::rpc::{
    method, parse_locale, RpcError, RpcMessage, RpcProgress, RpcRequest, RpcResponse,
};
use rmpv::Value;
use shared::SharedPair;

/// A handler failure: either a structured RPC error (sent back as an error response) or a broken
/// output pipe (the parent is gone; the process exits with an I/O error).
#[derive(Debug)]
enum Failure {
    Rpc(RpcError),
    Io(io::Error),
}

impl From<RpcError> for Failure {
    fn from(err: RpcError) -> Self {
        Self::Rpc(err)
    }
}

impl From<io::Error> for Failure {
    fn from(err: io::Error) -> Self {
        Self::Io(err)
    }
}

/// State kept for the lifetime of the worker. `init()` records the ground-truth baseline.
struct Worker {
    base: Option<ProcessMemory>,
    locale: String,
    /// Imported data by SHA-256, mirrored from the page (`setBlobs` / `addBlob` / `removeBlobs`).
    blobs: std::collections::HashMap<String, Vec<u8>>,
    /// Part keys the page asked to keep (`retainParts`); the rest are releasable.
    retained_parts: Vec<String>,
    /// Real committed pages retained across calls, used by the high-water supervisor test.
    retained: Vec<craft_kernel::mem::CommittedBlock>,
}

impl Worker {
    fn new() -> Self {
        Self {
            base: None,
            locale: "en".into(),
            blobs: std::collections::HashMap::new(),
            retained_parts: Vec::new(),
            retained: Vec::new(),
        }
    }

    fn memory_value(&self) -> Result<Value, RpcError> {
        let now = process_memory().map_err(|e| RpcError::crash(e.to_string()))?;
        let base_bytes = self
            .base
            .map(|b| b.private_bytes)
            .unwrap_or(now.private_bytes);
        Ok(Value::Map(vec![
            (
                Value::String("privateBytes".into()),
                Value::Integer(now.private_bytes.into()),
            ),
            (
                Value::String("baseBytes".into()),
                Value::Integer(base_bytes.into()),
            ),
            (
                Value::String("workingSetBytes".into()),
                Value::Integer(now.working_set_bytes.into()),
            ),
        ]))
    }

    /// Execute one request. `progress` writes a `FLAG_PROGRESS` frame to the parent immediately.
    fn handle(
        &mut self,
        req: RpcRequest,
        incoming: &[Blob<'_>],
        progress: &mut dyn FnMut(RpcProgress) -> io::Result<()>,
    ) -> Result<(Value, Vec<OwnedBlob>), Failure> {
        let id = req.id;
        if method::reads_files(&req.method) && !channel::is_sandboxed() {
            return Err(RpcError::new(
                "SandboxError",
                format!("{} runs only in a sandboxed file job", req.method),
            )
            .with_code("sandboxRequired")
            .into());
        }
        match req.method.as_str() {
            method::INIT => {
                let started = std::time::Instant::now();
                // The native kernel loads its OCCT registry here; report real initialization.
                let kernel = KernelContext::new();
                let ms = started.elapsed().as_secs_f64() * 1000.0;
                drop(kernel);
                // The baseline is measured *after* the kernel is initialized, so the resident
                // cost of loading the kernel is not mistaken for growth.
                let base = process_memory().map_err(|e| RpcError::crash(e.to_string()))?;
                // AGENTS.md §3.1: a baseline that cannot be read is never silently defaulted to 0.
                if base.private_bytes == 0 || base.working_set_bytes == 0 {
                    return Err(RpcError::crash("OS memory probe returned zero baseline").into());
                }
                self.base = Some(base);
                Ok((
                    Value::Map(vec![
                        (Value::String("occtMs".into()), Value::from(ms)),
                        (Value::String("gcsMs".into()), Value::from(0.0f64)),
                    ]),
                    vec![],
                ))
            }
            method::SET_LOCALE => {
                let locale = req
                    .args
                    .first()
                    .ok_or_else(|| RpcError::invalid_input("setLocale needs a locale"))?;
                self.locale = parse_locale(locale)?;
                Ok((Value::Boolean(true), vec![]))
            }
            method::SET_BLOBS => {
                let mut map = std::collections::HashMap::new();
                for (i, arg) in req.args.iter().enumerate() {
                    if i % 2 != 0 {
                        continue;
                    }
                    let key = arg
                        .as_str()
                        .ok_or_else(|| RpcError::invalid_input("setBlobs: odd non-string key"))?;
                    let idx = arg_index(req.args.get(i + 1), incoming, i)?;
                    map.insert(key.to_owned(), incoming[idx].data.to_vec());
                }
                self.blobs = map;
                Ok((Value::Boolean(true), vec![]))
            }
            method::ADD_BLOB => {
                let key = req
                    .args
                    .first()
                    .and_then(Value::as_str)
                    .ok_or_else(|| RpcError::invalid_input("addBlob needs a sha256 string"))?;
                let idx = arg_index(req.args.get(1), incoming, 1)?;
                self.blobs
                    .insert(key.to_owned(), incoming[idx].data.to_vec());
                Ok((Value::Boolean(true), vec![]))
            }
            method::REMOVE_BLOBS => {
                for key in string_args(&req.args, "removeBlobs")? {
                    self.blobs.remove(&key);
                }
                Ok((Value::Boolean(true), vec![]))
            }
            method::RETAIN_PARTS => {
                self.retained_parts = string_args(&req.args, "retainParts")?;
                Ok((Value::Boolean(true), vec![]))
            }
            method::ECHO_BLOBS => {
                // Echo every incoming blob back unchanged: the transport benchmark's payload.
                Ok((
                    Value::Boolean(true),
                    incoming.iter().map(OwnedBlob::from_blob).collect(),
                ))
            }
            method::MEMORY_PROBE => Ok((self.memory_value()?, vec![])),
            method::ALLOCATE_PROBE => {
                let bytes =
                    req.args.first().and_then(Value::as_u64).ok_or_else(|| {
                        RpcError::invalid_input("allocateProbe needs a byte count")
                    })?;
                let bytes = usize::try_from(bytes)
                    .map_err(|_| RpcError::invalid_input("allocateProbe byte count too large"))?;
                if bytes == 0 || bytes > 2 * 1024 * 1024 * 1024 {
                    return Err(
                        RpcError::invalid_input("allocateProbe byte count out of range").into(),
                    );
                }
                // Real committed pages through the kernel's ground-truth probe block, kept alive
                // long enough to be observed. The OS reclaims them when the block is dropped.
                let block = craft_kernel::mem::CommittedBlock::allocate_and_touch(bytes)
                    .map_err(|e| RpcError::crash(e.to_string()))?;
                let observed = process_memory().map_err(|e| RpcError::crash(e.to_string()))?;
                let base = self
                    .base
                    .map(|b| b.private_bytes)
                    .unwrap_or(observed.private_bytes);
                let value = Value::Map(vec![
                    (
                        Value::String("privateBytes".into()),
                        Value::Integer(observed.private_bytes.into()),
                    ),
                    (
                        Value::String("baseBytes".into()),
                        Value::Integer(base.into()),
                    ),
                    (
                        Value::String("allocatedBytes".into()),
                        Value::from(block.len() as u64),
                    ),
                ]);
                Ok((value, vec![]))
            }
            method::RETAIN_PROBE => {
                let bytes = req
                    .args
                    .first()
                    .and_then(Value::as_u64)
                    .ok_or_else(|| RpcError::invalid_input("retainProbe needs a byte count"))?;
                let bytes = usize::try_from(bytes)
                    .map_err(|_| RpcError::invalid_input("retainProbe byte count too large"))?;
                if bytes == 0 || bytes > 2 * 1024 * 1024 * 1024 {
                    return Err(
                        RpcError::invalid_input("retainProbe byte count out of range").into(),
                    );
                }
                // Real committed pages retained until releaseProbe or process exit. This is the
                // ground-truth growth the supervisor's high-water hot-swap reacts to.
                let block = craft_kernel::mem::CommittedBlock::allocate_and_touch(bytes)
                    .map_err(|e| RpcError::crash(e.to_string()))?;
                self.retained.push(block);
                Ok((self.memory_value()?, vec![]))
            }
            method::RELEASE_PROBE => {
                self.retained.clear(); // Drop returns the pages to the OS.
                Ok((self.memory_value()?, vec![]))
            }
            method::BOOLEAN_PROBE => Ok((boolean_probe()?, vec![])),
            method::CRASH_PROBE => {
                // Crash injection for the resilience tests: a truly fatal exit, never a mock error.
                std::process::abort();
            }
            method::SPIN_PROBE => {
                let ms = req
                    .args
                    .first()
                    .and_then(Value::as_u64)
                    .ok_or_else(|| RpcError::invalid_input("spinProbe needs milliseconds"))?;
                if ms > 60_000 {
                    return Err(RpcError::invalid_input("spinProbe is capped at 60 s").into());
                }
                // Uninterruptible by protocol: only an OS kill stops this worker mid-spin.
                let deadline = std::time::Instant::now() + std::time::Duration::from_millis(ms);
                while std::time::Instant::now() < deadline {
                    std::hint::spin_loop();
                }
                Ok((Value::Boolean(true), vec![]))
            }
            method::PROGRESS_PROBE => {
                let steps = req
                    .args
                    .first()
                    .and_then(Value::as_u64)
                    .unwrap_or(4)
                    .clamp(1, 1000);
                for step in 1..=steps {
                    let value = step as f64 / steps as f64;
                    let label = format!("step {step}/{steps}");
                    progress(RpcProgress {
                        id,
                        value,
                        label: Some(label),
                    })?;
                }
                Ok((
                    Value::Map(vec![
                        (Value::String("steps".into()), Value::from(steps)),
                        (Value::String("done".into()), Value::Boolean(true)),
                    ]),
                    vec![],
                ))
            }
            method::STDOUT_PROBE => {
                let count = uint_arg(&req.args, 0)? as usize;
                if count > 4 * 1024 * 1024 {
                    return Err(RpcError::invalid_input("stdoutProbe is capped at 4 MiB").into());
                }
                write_to_stdout_in_every_way(count);
                Ok((Value::Boolean(true), vec![]))
            }
            method::MESSAGE_PROBE => {
                let count = uint_arg(&req.args, 0)?;
                if count > 100_000 {
                    return Err(RpcError::invalid_input("messageProbe is capped at 100000").into());
                }
                KernelContext::send_test_messages(count as usize);
                Ok((Value::Boolean(true), vec![]))
            }
            method::SHAPE_READ_PROBE => {
                let blob = arg_index(req.args.first(), incoming, 0)?;
                let kernel = KernelContext::new();
                let failed =
                    |e: craft_kernel::KernelError| RpcError::new("KernelError", e.to_string());
                let shape = kernel
                    .shape_from_bytes(incoming[blob].data)
                    .map_err(failed)?;
                // Written back, so that any difference in what was read shows.
                let read = kernel.shape_to_bytes(&shape).map_err(failed)?;
                Ok((Value::Binary(read), vec![]))
            }
            method::PROBE_IGES => {
                let blob = arg_index(req.args.first(), incoming, 0)?;
                let measure = req.args.get(1).and_then(Value::as_bool).unwrap_or(false);
                Ok((probe_iges(incoming[blob].data, measure)?, vec![]))
            }
            method::READ_STEP_ASSEMBLY => {
                let blob = arg_index(req.args.first(), incoming, 0)?;
                let legacy = req.args.get(1).and_then(Value::as_str).ok_or_else(|| {
                    RpcError::invalid_input(
                        "readStepAssembly needs the code page of the user's language",
                    )
                })?;
                let unnamed = req.args.get(2).and_then(Value::as_str).ok_or_else(|| {
                    RpcError::invalid_input(
                        "readStepAssembly needs the name of a product without one",
                    )
                })?;
                Ok(read_step_assembly(incoming[blob].data, legacy, unnamed)?)
            }
            method::IGES_READ_PROBE => {
                let blob = arg_index(req.args.first(), incoming, 0)?;
                Ok((iges_read_probe(incoming[blob].data)?, vec![]))
            }
            method::SESSION_PROBE => {
                let mut keys: Vec<&String> = self.blobs.keys().collect();
                keys.sort();
                let blobs = Value::Array(
                    keys.into_iter()
                        .map(|k| Value::String(k.clone().into()))
                        .collect(),
                );
                let parts = Value::Array(
                    self.retained_parts
                        .iter()
                        .map(|k| Value::String(k.clone().into()))
                        .collect(),
                );
                let blob_bytes: u64 = self.blobs.values().map(|v| v.len() as u64).sum();
                Ok((
                    Value::Map(vec![
                        (
                            Value::String("locale".into()),
                            Value::String(self.locale.clone().into()),
                        ),
                        (Value::String("blobs".into()), blobs),
                        (Value::String("retainedParts".into()), parts),
                        (Value::String("blobBytes".into()), Value::from(blob_bytes)),
                    ]),
                    vec![],
                ))
            }
            other => Err(RpcError::invalid_input(format!("unknown method: {other}")).into()),
        }
    }
}

/// One real 4-start helical thread boolean through the kernel (M0 benchmark 1 workload). Returns
/// the measured result so the supervisor test can assert the swapped worker did real geometry.
fn boolean_probe() -> Result<Value, RpcError> {
    let started = std::time::Instant::now();
    let kernel = KernelContext::new();
    let rb = 8.0_f64;
    let z0 = 0.0_f64;
    let z1 = 50.0_f64;
    let from = 1.0_f64;
    let to = 49.0_f64;
    let pitch = 2.0_f64;
    let starts = 4_i32;
    let wb = 1.35_f64;
    let h = 0.75_f64;
    let flank = 30.0_f64.to_radians();
    let embed = 0.15_f64;

    let blank_poly = [[0.0, z0], [rb, z0], [rb, z1], [0.0, z1]];
    let tooth_poly = tooth_at(rb, from, wb, h, flank, flank, embed);
    let spec = ThreadSpec {
        axis_origin: [0.0, 0.0, 0.0],
        axis_dir: [0.0, 0.0, 1.0],
        pitch,
        starts,
        hand: Hand::Right,
        from,
        to,
        taper: 0.0,
        phase: 0.0,
        fade_turns_in: 0.0,
        fade_turns_out: 0.0,
    };

    let crash = |e: craft_kernel::KernelError| RpcError::crash(e.to_string());
    let blank = kernel
        .revolve_polygon(
            Frame::XZ,
            &blank_poly,
            [0.0, 0.0, 0.0],
            [0.0, 0.0, 1.0],
            2.0 * std::f64::consts::PI,
        )
        .map_err(crash)?;
    let tool = kernel
        .thread_tool(Frame::XZ, &tooth_poly, spec)
        .map_err(crash)?;
    let fused = kernel
        .boolean(BoolOp::Fuse, &blank, &tool, true)
        .map_err(crash)?;
    let valid = kernel.is_valid(&fused);
    let topo = kernel.topology(&fused).map_err(crash)?;
    let mp = kernel.mass_props(&fused, Some(1e-9)).map_err(crash)?;
    drop((blank, tool, fused));
    let live_after_drop = kernel.live_shapes();
    let ms = started.elapsed().as_secs_f64() * 1000.0;
    drop(kernel);

    Ok(Value::Map(vec![
        (Value::String("valid".into()), Value::Boolean(valid)),
        (Value::String("solids".into()), Value::from(topo.solids)),
        (Value::String("faces".into()), Value::from(topo.faces)),
        (Value::String("volume".into()), Value::from(mp.volume)),
        (Value::String("area".into()), Value::from(mp.area)),
        (Value::String("ms".into()), Value::from(ms)),
        (
            Value::String("liveShapesAfterDrop".into()),
            Value::from(live_after_drop as u64),
        ),
    ]))
}

/// Exact trapezoid tooth generator matching `toothAt` in `tests/phase3/thread.test.ts`.
fn tooth_at(rb: f64, zc: f64, wb: f64, h: f64, a1: f64, a2: f64, e: f64) -> [[f64; 2]; 4] {
    let t1 = a1.tan();
    let t2 = a2.tan();
    [
        [rb - e, zc - wb * 0.5 - e * t1],
        [rb - e, zc + wb * 0.5 + e * t2],
        [rb + h, zc + wb * 0.5 - h * t2],
        [rb + h, zc - wb * 0.5 + h * t1],
    ]
}

/// Flatten string arguments: either variadic strings or a single array of strings.
fn string_args(args: &[Value], what: &str) -> Result<Vec<String>, RpcError> {
    let mut out = Vec::new();
    for arg in args {
        match arg {
            Value::Array(items) => {
                for item in items {
                    let s = item
                        .as_str()
                        .ok_or_else(|| RpcError::invalid_input(format!("{what} needs strings")))?;
                    out.push(s.to_owned());
                }
            }
            other => {
                let s = other
                    .as_str()
                    .ok_or_else(|| RpcError::invalid_input(format!("{what} needs strings")))?;
                out.push(s.to_owned());
            }
        }
    }
    Ok(out)
}

/// Resolve a `$blob` marker argument to an incoming blob index.
fn arg_index<'a>(
    arg: Option<&Value>,
    incoming: &[Blob<'a>],
    pos: usize,
) -> Result<usize, RpcError> {
    let value = arg.ok_or_else(|| RpcError::invalid_input(format!("argument {pos} missing")))?;
    let idx = as_blob_ref(value).ok_or_else(|| {
        RpcError::invalid_input(format!("argument {pos} must be a blob reference"))
    })?;
    if idx >= incoming.len() {
        return Err(RpcError::invalid_input(format!(
            "argument {pos}: blob index {idx} out of range"
        )));
    }
    Ok(idx)
}

/// `std::cout` and `printf` (C++), `println!`, and the raw standard output handle.
fn write_to_stdout_in_every_way(count: usize) {
    KernelContext::write_to_stdout(count);
    let line = "x".repeat(63);
    for _ in 0..count.div_ceil(64) {
        println!("{line}");
    }
    #[cfg(windows)]
    {
        #[link(name = "kernel32")]
        unsafe extern "system" {
            fn GetStdHandle(which: u32) -> isize;
            fn WriteFile(h: isize, p: *const u8, n: u32, done: *mut u32, o: *mut u8) -> i32;
        }
        let bytes = vec![b'x'; count];
        let mut done = 0u32;
        // SAFETY: plain Win32 calls on a buffer that outlives them; a failed write is what is tested.
        unsafe {
            let out = GetStdHandle(-11i32 as u32); // STD_OUTPUT_HANDLE
            WriteFile(
                out,
                bytes.as_ptr(),
                count as u32,
                &mut done,
                std::ptr::null_mut(),
            );
        }
    }
}

/// OCCT's IGES reader takes only a file name, so the bytes go through a temporary file.
fn with_iges_file<T>(
    bytes: &[u8],
    read: impl FnOnce(&str) -> Result<T, craft_kernel::KernelError>,
) -> Result<T, RpcError> {
    with_job_file("input.igs", bytes, read)
}

/// The bytes as a file in the job's own folder while `read` reads it.
fn with_job_file<T>(
    name: &str,
    bytes: &[u8],
    read: impl FnOnce(&str) -> Result<T, craft_kernel::KernelError>,
) -> Result<T, RpcError> {
    // No other folder will do: the usual temporary one is shared by all file jobs (ADR 1002).
    let folder = std::env::var_os(craft_protocol::rpc::JOB_FOLDER)
        .ok_or_else(|| RpcError::new("SandboxError", "this worker has no folder of its own"))?;
    let path = std::path::Path::new(&folder).join(name);
    std::fs::write(&path, bytes).map_err(|e| RpcError::crash(e.to_string()))?;
    let read = read(&path.to_string_lossy());
    let _ = std::fs::remove_file(&path);
    read.map_err(|e| RpcError::new("KernelError", e.to_string()))
}

/// Gaps between faces that are sewn, in mm: `DEFAULT_SEW_TOLERANCE` in packages/kernel/src/kernel.ts.
const SEW_TOLERANCE: f64 = 0.01;

fn probe_iges(bytes: &[u8], measure: bool) -> Result<Value, RpcError> {
    let kernel = KernelContext::new();
    let read = with_iges_file(bytes, |path| kernel.import_iges_file(path, SEW_TOLERANCE))?;
    let mut found = vec![
        (Value::from("solids"), Value::from(read.solids)),
        (Value::from("faces"), Value::from(read.faces)),
        (Value::from("facesAfter"), Value::from(read.faces_after)),
        (Value::from("looseFaces"), Value::from(read.loose_faces)),
        (Value::from("validBefore"), Value::from(read.valid_before)),
        (Value::from("healed"), Value::from(read.healed)),
        (Value::from("sewn"), Value::from(read.sewn)),
        (Value::from("validAfter"), Value::from(read.valid_after)),
    ];
    if measure {
        let props = kernel
            .mass_props(&read.shape, None)
            .map_err(|e| RpcError::new("KernelError", e.to_string()))?;
        found.push((Value::from("volume"), Value::from(props.volume)));
    }
    Ok(Value::Map(found))
}

fn key(name: &str) -> Value {
    Value::from(name)
}

fn name_value(name: &Option<String>) -> Value {
    name.as_deref().map_or(Value::Nil, Value::from)
}

/// `readStepAssembly` (F2.8): the structure of an assembly STEP file, each part's shape written out as a STEP file of its own
/// (a blob), as `stepAssemblyPlan` in packages/io/src/stepAssembly.ts makes it. `legacy` is the code page names written as raw
/// bytes are read in when they are not UTF-8; `unnamed` names a part without a name, `{n}` standing for its number.
fn read_step_assembly(bytes: &[u8], legacy: &str, unnamed: &str) -> Handled {
    let (ascii, encoding) =
        step_text::bytes_as_ascii(bytes, legacy).map_err(RpcError::invalid_input)?;
    let kernel = KernelContext::new();
    let contents = with_job_file("input.step", &ascii, |path| kernel.read_step_assembly(path))?;
    drop(ascii);
    let failed = |e: craft_kernel::KernelError| RpcError::new("KernelError", e.to_string());
    let mut blobs = Vec::new();
    let mut prototypes = Vec::with_capacity(contents.prototypes.len());
    for (i, product) in contents.prototypes.into_iter().enumerate() {
        let mut entry = vec![(key("name"), name_value(&product.name))];
        match product.product {
            StepProduct::Assembly { children } => {
                let children = children
                    .iter()
                    .map(|c| {
                        Value::Map(vec![
                            (key("name"), name_value(&c.name)),
                            (key("prototype"), Value::from(c.prototype)),
                            (
                                key("rotation"),
                                Value::Array(c.rotation.iter().map(|&v| Value::from(v)).collect()),
                            ),
                            (
                                key("translation"),
                                Value::Array(
                                    c.translation.iter().map(|&v| Value::from(v)).collect(),
                                ),
                            ),
                        ])
                    })
                    .collect();
                entry.push((key("children"), Value::Array(children)));
            }
            StepProduct::Part {
                shape,
                face_colors,
                color,
            } => {
                let name = product
                    .name
                    .clone()
                    .unwrap_or_else(|| unnamed.replace("{n}", &(i + 1).to_string()));
                let written = kernel
                    .write_step_part(&shape, &name, face_colors.as_deref())
                    .map_err(failed)?;
                drop(shape);
                let step = step_text::escape(&String::from_utf8_lossy(&written.bytes)).into_bytes();
                let mut part = vec![
                    (key("step"), frame::blob_ref(blobs.len())),
                    (key("faceCount"), Value::from(written.faces)),
                ];
                blobs.push(OwnedBlob {
                    dtype: frame::DType::U8,
                    data: step,
                });
                if let Some(colors) = written.face_colors {
                    part.push((
                        key("faceColors"),
                        Value::Array(colors.iter().map(name_value).collect()),
                    ));
                }
                if let Some(color) = color {
                    part.push((key("color"), Value::from(color)));
                }
                entry.push((key("part"), Value::Map(part)));
            }
        }
        prototypes.push(Value::Map(entry));
    }
    let mut plan = vec![
        (key("prototypes"), Value::Array(prototypes)),
        (key("root"), Value::from(contents.root)),
    ];
    if let Some(encoding) = encoding.filter(|e| e != "utf-8") {
        plan.push((key("nameEncoding"), Value::from(encoding)));
    }
    Ok((Value::Map(plan), blobs))
}

fn iges_read_probe(bytes: &[u8]) -> Result<Value, RpcError> {
    let (entities, shapes, faces) = with_iges_file(bytes, KernelContext::read_iges_file)?;
    Ok(Value::Map(vec![
        (Value::from("entities"), Value::from(entities)),
        (Value::from("shapes"), Value::from(shapes)),
        (Value::from("faces"), Value::from(faces)),
    ]))
}

fn write_frame<W: Write>(out: &mut W, bytes: &[u8]) -> io::Result<()> {
    out.write_all(&(bytes.len() as u32).to_le_bytes())?;
    out.write_all(bytes)?;
    out.flush()
}

fn encode_progress(progress: &RpcProgress) -> io::Result<Vec<u8>> {
    let meta = frame::to_value(progress)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))?;
    frame::encode_owned(&meta, &[], FLAG_PROGRESS)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e.to_string()))
}

type Handled = Result<(Value, Vec<OwnedBlob>), Failure>;

/// Turn a handler's outcome into response metadata, frame flags and blobs. A broken output pipe
/// stays an I/O error.
fn envelope(id: u64, handled: Handled) -> io::Result<(Value, u16, Vec<OwnedBlob>)> {
    let (response, status, blobs) = match handled {
        Ok((value, blobs)) => (RpcResponse::ok(id, value), 0, blobs),
        Err(Failure::Rpc(err)) => (RpcResponse::err(id, err), FLAG_ERROR, vec![]),
        Err(Failure::Io(e)) => return Err(e),
    };
    // Piggyback ground truth: the worker's true PrivateUsage at response time.
    let response = match process_memory() {
        Ok(mem) => response.with_private_bytes(mem.private_bytes),
        Err(_) => response,
    };
    let (messages, dropped) = KernelContext::take_messages();
    let response = RpcResponse {
        messages: messages
            .into_iter()
            .map(|m| RpcMessage {
                gravity: m.gravity.into(),
                text: m.text,
            })
            .collect(),
        messages_dropped: dropped,
        ..response
    };
    Ok(match frame::to_value(&response) {
        Ok(meta) => (meta, FLAG_RESPONSE | status, blobs),
        // Never fail silently: if the envelope cannot be encoded, send a minimal error.
        Err(e) => {
            let fallback = RpcResponse::err(id, RpcError::crash(e.to_string()));
            let meta = frame::to_value(&fallback).unwrap_or(Value::Nil);
            (meta, FLAG_RESPONSE | FLAG_ERROR, vec![])
        }
    })
}

/// The minimal error frame for a reply that could not be encoded.
fn encode_crash(id: u64, error: FrameError) -> Vec<u8> {
    let response = RpcResponse::err(id, RpcError::crash(error.to_string()));
    let meta = frame::to_value(&response).unwrap_or(Value::Nil);
    encode(&meta, &[], FLAG_RESPONSE | FLAG_ERROR).unwrap_or_default()
}

fn uint_arg(args: &[Value], index: usize) -> Result<u64, RpcError> {
    args.get(index).and_then(Value::as_u64).ok_or_else(|| {
        RpcError::invalid_input(format!("argument {index} must be an unsigned integer"))
    })
}

/// `mapShared`: map a page's buffers, releasing the previous ones.
fn map_shared(shared: &mut Option<SharedPair>, args: &[Value]) -> Handled {
    let capacity = usize::try_from(uint_arg(args, 2)?)
        .map_err(|_| RpcError::invalid_input("shared buffer capacity too large"))?;
    let (request, reply, epoch) = (uint_arg(args, 0)?, uint_arg(args, 1)?, uint_arg(args, 3)?);
    *shared = None;
    let pair = SharedPair::map(request, reply, capacity, epoch)
        .map_err(|e| RpcError::crash(format!("cannot map the shared buffers: {e}")))?;
    *shared = Some(pair);
    Ok((Value::Boolean(true), vec![]))
}

/// `callShared`: run the frame in the request buffer and encode its reply into the reply buffer.
/// An error returned from here means the frame was not executed; a failure of the method itself is
/// a normal (error) reply frame.
fn call_shared(
    worker: &mut Worker,
    shared: &mut Option<SharedPair>,
    outer_id: u64,
    args: &[Value],
    progress: &mut dyn FnMut(RpcProgress) -> io::Result<()>,
) -> Handled {
    let len = usize::try_from(uint_arg(args, 0)?).unwrap_or(usize::MAX);
    let epoch = uint_arg(args, 1)?;
    let pair = shared
        .as_mut()
        .filter(|pair| pair.epoch == epoch)
        .ok_or_else(|| RpcError::invalid_input(format!("shared buffers {epoch} are not mapped")))?;
    let bytes = pair
        .request(len)
        .ok_or_else(|| RpcError::invalid_input("request is longer than the shared buffer"))?;

    let parsed = decode_shared(bytes).and_then(|decoded| {
        let request: RpcRequest = frame::from_value(&decoded.metadata)?;
        Ok((request, decoded.blobs))
    });
    let (page_id, handled) = match parsed {
        Err(e) => (0, Err(RpcError::invalid_input(e.to_string()).into())),
        Ok((mut request, blobs)) => {
            let page_id = request.id;
            // Progress frames travel on the pipe, where the host knows this call by its own id.
            request.id = outer_id;
            (page_id, worker.handle(request, &blobs, progress))
        }
    };

    let (meta, flags, out_blobs) = envelope(page_id, handled)?;
    let is_error = Value::Boolean(flags & FLAG_ERROR != 0);
    let views: Vec<Blob<'_>> = out_blobs
        .iter()
        .map(|b| Blob {
            dtype: b.dtype,
            data: &b.data,
        })
        .collect();
    let inline = match encode_into(&meta, &views, flags, pair.reply_mut()) {
        Ok(n) => return Ok((Value::Array(vec![Value::from(n as u64), is_error]), vec![])),
        // The work is done, so the reply goes back over the pipe instead of running it again.
        Err(FrameError::BufferTooSmall { .. }) => {
            encode(&meta, &views, flags).unwrap_or_else(|e| encode_crash(page_id, e))
        }
        Err(e) => encode_crash(page_id, e),
    };
    let reply = OwnedBlob {
        dtype: frame::DType::U8,
        data: inline,
    };
    Ok((Value::Array(vec![Value::from(0u64), is_error]), vec![reply]))
}

fn run() -> io::Result<()> {
    let mut writer = BufWriter::new(channel::take_stdout()?);
    KernelContext::capture_messages();
    let stdin = io::stdin();
    let mut reader = BufReader::new(stdin.lock());
    let mut worker = Worker::new();
    let mut shared: Option<SharedPair> = None;

    loop {
        let mut len_buf = [0u8; 4];
        match reader.read_exact(&mut len_buf) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::UnexpectedEof => return Ok(()), // parent closed stdin: clean exit
            Err(e) => return Err(e),
        }
        let len = u32::from_le_bytes(len_buf) as usize;
        if len == 0 {
            return Ok(()); // Shutdown command
        }
        if len > 512 * 1024 * 1024 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "request frame too large",
            ));
        }
        let mut frame_bytes = vec![0u8; len];
        reader.read_exact(&mut frame_bytes)?;

        let (id, handled) = match decode(&frame_bytes) {
            Err(e) => (0, Err(Failure::Rpc(RpcError::invalid_input(e.to_string())))),
            Ok(decoded) => match frame::from_value::<RpcRequest>(&decoded.metadata) {
                Ok(request) => {
                    let id = request.id;
                    let mut emit = |p: RpcProgress| -> io::Result<()> {
                        let bytes = encode_progress(&p)?;
                        write_frame(&mut writer, &bytes)
                    };
                    let handled = match request.method.as_str() {
                        method::MAP_SHARED => map_shared(&mut shared, &request.args),
                        method::CALL_SHARED => {
                            call_shared(&mut worker, &mut shared, id, &request.args, &mut emit)
                        }
                        _ => worker.handle(request, &decoded.blobs, &mut emit),
                    };
                    (id, handled)
                }
                Err(e) => (0, Err(Failure::Rpc(RpcError::invalid_input(e.to_string())))),
            },
        };

        let (meta, flags, out_blobs) = envelope(id, handled)?;
        let bytes = match frame::encode_owned(&meta, &out_blobs, flags) {
            Ok(b) => b,
            Err(e) => encode_crash(id, e),
        };
        write_frame(&mut writer, &bytes)?;
    }
}

fn main() {
    if let Err(e) = run() {
        eprintln!("craft-worker exited with error: {e}");
        std::process::exit(1);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn probe_request(id: u64) -> Vec<u8> {
        let req = RpcRequest {
            id,
            method: method::MEMORY_PROBE.into(),
            args: vec![],
        };
        let meta = frame::to_value(&req).unwrap();
        encode(&meta, &[], 0).unwrap()
    }

    fn rpc_err(failure: Failure) -> RpcError {
        match failure {
            Failure::Rpc(err) => err,
            Failure::Io(e) => panic!("unexpected io failure: {e}"),
        }
    }

    #[test]
    fn memory_probe_requires_real_ground_truth() {
        let mem = process_memory().expect("OS memory probe must succeed on the host too");
        assert!(mem.private_bytes > 0 && mem.working_set_bytes > 0);
        let mut worker = Worker::new();
        let request_bytes = probe_request(1);
        let decoded = decode(&request_bytes).unwrap();
        let req: RpcRequest = frame::from_value(&decoded.metadata).unwrap();
        let (value, _) = worker.handle(req, &[], &mut |_| Ok(())).unwrap();
        let map = match value {
            Value::Map(m) => m,
            _ => panic!("map"),
        };
        let private = map
            .iter()
            .find(|(k, _)| k.as_str() == Some("privateBytes"))
            .unwrap()
            .1
            .as_u64()
            .unwrap();
        assert!(
            private > 0,
            "ground-truth existence assertion (AGENTS.md §3.1)"
        );
    }

    #[test]
    fn unknown_method_and_bad_locale_are_refused() {
        let mut worker = Worker::new();
        let req = RpcRequest {
            id: 2,
            method: "nonesuch".into(),
            args: vec![],
        };
        assert_eq!(
            rpc_err(worker.handle(req, &[], &mut |_| Ok(())).unwrap_err()).name,
            "TypeError"
        );
        let req = RpcRequest {
            id: 3,
            method: method::SET_LOCALE.into(),
            args: vec![Value::String("fr".into())],
        };
        let err = rpc_err(worker.handle(req, &[], &mut |_| Ok(())).unwrap_err());
        assert_eq!(err.name, "TypeError");
    }

    #[test]
    fn progress_probe_emits_ordered_progress_before_the_answer() {
        let mut worker = Worker::new();
        let req = RpcRequest {
            id: 9,
            method: method::PROGRESS_PROBE.into(),
            args: vec![Value::from(4u64)],
        };
        let mut seen = Vec::new();
        let (value, _) = worker
            .handle(req, &[], &mut |p| {
                seen.push(p);
                Ok(())
            })
            .unwrap();
        assert_eq!(seen.len(), 4);
        assert!(seen.iter().all(|p| p.id == 9));
        let values: Vec<f64> = seen.iter().map(|p| p.value).collect();
        assert_eq!(values, vec![0.25, 0.5, 0.75, 1.0]);
        let map = match value {
            Value::Map(m) => m,
            _ => panic!("map"),
        };
        assert_eq!(
            map.iter()
                .find(|(k, _)| k.as_str() == Some("steps"))
                .unwrap()
                .1
                .as_u64(),
            Some(4)
        );
    }

    #[test]
    fn blob_and_retain_mirror_methods_update_session_state() {
        let mut worker = Worker::new();
        let blob = Blob {
            dtype: frame::DType::U8,
            data: b"one",
        };
        let req = RpcRequest {
            id: 4,
            method: method::SET_BLOBS.into(),
            args: vec![Value::String("k1".into()), frame::blob_ref(0)],
        };
        worker
            .handle(req, std::slice::from_ref(&blob), &mut |_| Ok(()))
            .unwrap();
        assert_eq!(worker.blobs.get("k1").map(Vec::as_slice), Some(&b"one"[..]));

        let req = RpcRequest {
            id: 5,
            method: method::REMOVE_BLOBS.into(),
            args: vec![Value::String("k1".into())],
        };
        worker.handle(req, &[], &mut |_| Ok(())).unwrap();
        assert!(worker.blobs.is_empty());

        let req = RpcRequest {
            id: 6,
            method: method::RETAIN_PARTS.into(),
            args: vec![Value::Array(vec![
                Value::String("p1".into()),
                Value::String("p2".into()),
            ])],
        };
        worker.handle(req, &[], &mut |_| Ok(())).unwrap();
        assert_eq!(
            worker.retained_parts,
            vec!["p1".to_string(), "p2".to_string()]
        );
    }

    #[test]
    fn boolean_probe_fuses_a_valid_thread_solid() {
        let value = boolean_probe().expect("thread boolean probe");
        let map = match value {
            Value::Map(m) => m,
            _ => panic!("map"),
        };
        let get = |key: &str| {
            map.iter()
                .find(|(k, _)| k.as_str() == Some(key))
                .unwrap()
                .1
                .clone()
        };
        assert_eq!(get("valid").as_bool(), Some(true));
        assert_eq!(get("solids").as_u64(), Some(1));
        assert!(get("volume").as_f64().unwrap() > 0.0);
        assert_eq!(get("liveShapesAfterDrop").as_u64(), Some(0));
    }
}
