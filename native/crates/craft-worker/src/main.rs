//! The isolated headless compute process (roadmap §2.3). It reads length-prefixed `CraftFrame`s
//! from stdin, executes one coarse-grained RPC each, and writes length-prefixed response frames.
//!
//! It owns the real OS memory baseline (`PrivateUsage`, `AGENTS.md` §3.1) and can be killed at any
//! time by `craft-host`: an OCCT crash or an infinite loop therefore cannot take the UI down.
//! Framing is `[u32 LE byte length][frame bytes]` repeated; a zero length is a clean shutdown.

use std::io::{self, BufReader, Read, Write};

use craft_kernel::mem::{process_memory, ProcessMemory};
use craft_protocol::frame::{self, as_blob_ref, decode, encode, Blob, OwnedBlob, FLAG_ERROR, FLAG_RESPONSE};
use craft_protocol::rpc::{method, parse_locale, RpcError, RpcRequest, RpcResponse};
use rmpv::Value;

/// State kept for the lifetime of the worker. `init()` records the ground-truth baseline.
struct Worker {
    base: Option<ProcessMemory>,
    locale: String,
    /// Imported data by SHA-256, mirrored from the page (`setBlobs` / `addBlob`).
    blobs: std::collections::HashMap<String, Vec<u8>>,
    /// Real committed pages retained across calls, used by the high-water supervisor test.
    retained: Vec<craft_kernel::mem::CommittedBlock>,
}

impl Worker {
    fn new() -> Self {
        Self { base: None, locale: "en".into(), blobs: std::collections::HashMap::new(), retained: Vec::new() }
    }

    fn memory_value(&self) -> Result<Value, RpcError> {
        let now = process_memory().map_err(|e| RpcError::crash(e.to_string()))?;
        let base_bytes = self.base.map(|b| b.private_bytes).unwrap_or(now.private_bytes);
        Ok(Value::Map(vec![
            (Value::String("privateBytes".into()), Value::Integer(now.private_bytes.into())),
            (Value::String("baseBytes".into()), Value::Integer(base_bytes.into())),
            (Value::String("workingSetBytes".into()), Value::Integer(now.working_set_bytes.into())),
        ]))
    }

    fn handle(&mut self, req: RpcRequest, incoming: &[Blob<'_>]) -> Result<(Value, Vec<OwnedBlob>), RpcError> {
        match req.method.as_str() {
            method::INIT => {
                let base = process_memory().map_err(|e| RpcError::crash(e.to_string()))?;
                // AGENTS.md §3.1: a baseline that cannot be read is never silently defaulted to 0.
                if base.private_bytes == 0 || base.working_set_bytes == 0 {
                    return Err(RpcError::crash("OS memory probe returned zero baseline"));
                }
                self.base = Some(base);
                let started = std::time::Instant::now();
                // The native kernel loads its OCCT registry here; report real initialization.
                let _kernel = craft_kernel::KernelContext::new();
                let ms = started.elapsed().as_secs_f64() * 1000.0;
                Ok((
                    Value::Map(vec![
                        (Value::String("occtMs".into()), Value::from(ms)),
                        (Value::String("gcsMs".into()), Value::from(0.0f64)),
                    ]),
                    vec![],
                ))
            }
            method::SET_LOCALE => {
                let locale = req.args.first().ok_or_else(|| RpcError::invalid_input("setLocale needs a locale"))?;
                self.locale = parse_locale(locale)?;
                Ok((Value::Boolean(true), vec![]))
            }
            method::SET_BLOBS => {
                let mut map = std::collections::HashMap::new();
                for (i, arg) in req.args.iter().enumerate() {
                    if i % 2 != 0 {
                        continue;
                    }
                    let key = arg.as_str().ok_or_else(|| RpcError::invalid_input("setBlobs: odd non-string key"))?;
                    let idx = arg_index(req.args.get(i + 1), incoming, i)?;
                    map.insert(key.to_owned(), incoming[idx].data.to_vec());
                }
                self.blobs = map;
                Ok((Value::Boolean(true), vec![]))
            }
            method::ADD_BLOB => {
                let key = req.args.first().and_then(Value::as_str)
                    .ok_or_else(|| RpcError::invalid_input("addBlob needs a sha256 string"))?;
                let idx = arg_index(req.args.get(1), incoming, 1)?;
                self.blobs.insert(key.to_owned(), incoming[idx].data.to_vec());
                Ok((Value::Boolean(true), vec![]))
            }
            method::ECHO_BLOBS => {
                // Echo every incoming blob back unchanged: the transport benchmark's payload.
                Ok((Value::Boolean(true), incoming.iter().map(OwnedBlob::from_blob).collect()))
            }
            method::MEMORY_PROBE => Ok((self.memory_value()?, vec![])),
            method::ALLOCATE_PROBE => {
                let bytes = req.args.first().and_then(Value::as_u64)
                    .ok_or_else(|| RpcError::invalid_input("allocateProbe needs a byte count"))?;
                let bytes = usize::try_from(bytes).map_err(|_| RpcError::invalid_input("allocateProbe byte count too large"))?;
                if bytes == 0 || bytes > 2 * 1024 * 1024 * 1024 {
                    return Err(RpcError::invalid_input("allocateProbe byte count out of range"));
                }
                // Real committed pages through the kernel's ground-truth probe block, kept alive
                // long enough to be observed. The OS reclaims them when the block is dropped.
                let block = craft_kernel::mem::CommittedBlock::allocate_and_touch(bytes)
                    .map_err(|e| RpcError::crash(e.to_string()))?;
                let observed = process_memory().map_err(|e| RpcError::crash(e.to_string()))?;
                let base = self.base.map(|b| b.private_bytes).unwrap_or(observed.private_bytes);
                let value = Value::Map(vec![
                    (Value::String("privateBytes".into()), Value::Integer(observed.private_bytes.into())),
                    (Value::String("baseBytes".into()), Value::Integer(base.into())),
                    (Value::String("allocatedBytes".into()), Value::from(block.len() as u64)),
                ]);
                Ok((value, vec![]))
            }
            method::RETAIN_PROBE => {
                let bytes = req.args.first().and_then(Value::as_u64)
                    .ok_or_else(|| RpcError::invalid_input("retainProbe needs a byte count"))?;
                let bytes = usize::try_from(bytes).map_err(|_| RpcError::invalid_input("retainProbe byte count too large"))?;
                if bytes == 0 || bytes > 2 * 1024 * 1024 * 1024 {
                    return Err(RpcError::invalid_input("retainProbe byte count out of range"));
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
            other => Err(RpcError::invalid_input(format!("unknown method: {other}"))),
        }
    }
}

/// Resolve a `$blob` marker argument to an incoming blob index.
fn arg_index<'a>(arg: Option<&Value>, incoming: &[Blob<'a>], pos: usize) -> Result<usize, RpcError> {
    let value = arg.ok_or_else(|| RpcError::invalid_input(format!("argument {pos} missing")))?;
    let idx = as_blob_ref(value).ok_or_else(|| RpcError::invalid_input(format!("argument {pos} must be a blob reference")))?;
    if idx >= incoming.len() {
        return Err(RpcError::invalid_input(format!("argument {pos}: blob index {idx} out of range")));
    }
    Ok(idx)
}

fn write_frame<W: Write>(out: &mut W, bytes: &[u8]) -> io::Result<()> {
    out.write_all(&(bytes.len() as u32).to_le_bytes())?;
    out.write_all(bytes)?;
    out.flush()
}

fn run() -> io::Result<()> {
    let stdin = io::stdin();
    let mut reader = BufReader::new(stdin.lock());
    let stdout = io::stdout();
    let mut writer = stdout.lock();
    let mut worker = Worker::new();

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
            return Err(io::Error::new(io::ErrorKind::InvalidData, "request frame too large"));
        }
        let mut frame_bytes = vec![0u8; len];
        reader.read_exact(&mut frame_bytes)?;

        let (response, status, out_blobs) = match decode(&frame_bytes) {
            Err(e) => (RpcResponse::err(0, RpcError::invalid_input(e.to_string())), FLAG_ERROR, vec![]),
            Ok(decoded) => match frame::from_value::<RpcRequest>(&decoded.metadata) {
                Ok(request) => {
                    let id = request.id;
                    match worker.handle(request, &decoded.blobs) {
                        Ok((value, blobs)) => (RpcResponse::ok(id, value), 0, blobs),
                        Err(err) => (RpcResponse::err(id, err), FLAG_ERROR, vec![]),
                    }
                }
                Err(e) => (RpcResponse::err(0, RpcError::invalid_input(e.to_string())), FLAG_ERROR, vec![]),
            },
        };

        let meta = match frame::to_value(&response) {
            Ok(m) => m,
            Err(e) => {
                // Never fail silently: if the envelope cannot be encoded, send a minimal error.
                let fallback = RpcResponse::err(0, RpcError::crash(e.to_string()));
                let fallback_meta = frame::to_value(&fallback).unwrap_or(Value::Nil);
                let bytes = encode(&fallback_meta, &[], FLAG_RESPONSE | FLAG_ERROR).unwrap_or_default();
                write_frame(&mut writer, &bytes)?;
                continue;
            }
        };
        let flags = FLAG_RESPONSE | status;
        let bytes = match frame::encode_owned(&meta, &out_blobs, flags) {
            Ok(b) => b,
            Err(e) => {
                let fallback = RpcResponse::err(0, RpcError::crash(e.to_string()));
                let fallback_meta = frame::to_value(&fallback).unwrap_or(Value::Nil);
                encode(&fallback_meta, &[], FLAG_RESPONSE | FLAG_ERROR).unwrap_or_default()
            }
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
        let req = RpcRequest { id, method: method::MEMORY_PROBE.into(), args: vec![] };
        let meta = frame::to_value(&req).unwrap();
        encode(&meta, &[], 0).unwrap()
    }

    #[test]
    fn memory_probe_requires_real_ground_truth() {
        let mem = process_memory().expect("OS memory probe must succeed on the host too");
        assert!(mem.private_bytes > 0 && mem.working_set_bytes > 0);
        let mut worker = Worker::new();
        let request_bytes = probe_request(1);
        let decoded = decode(&request_bytes).unwrap();
        let req: RpcRequest = frame::from_value(&decoded.metadata).unwrap();
        let (value, _) = worker.handle(req, &[]).unwrap();
        let map = match value { Value::Map(m) => m, _ => panic!("map") };
        let private = map.iter().find(|(k, _)| k.as_str() == Some("privateBytes")).unwrap().1.as_u64().unwrap();
        assert!(private > 0, "ground-truth existence assertion (AGENTS.md §3.1)");
    }

    #[test]
    fn unknown_method_and_bad_locale_are_refused() {
        let mut worker = Worker::new();
        let req = RpcRequest { id: 2, method: "nonesuch".into(), args: vec![] };
        assert!(matches!(worker.handle(req, &[]), Err(_)));
        let req = RpcRequest { id: 3, method: method::SET_LOCALE.into(), args: vec![Value::String("fr".into())] };
        let err = worker.handle(req, &[]).unwrap_err();
        assert_eq!(err.name, "TypeError");
    }
}
