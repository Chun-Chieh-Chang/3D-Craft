//! Reads every `.step` file of a folder with `readStepAssembly`, each in a file job of its own, and prints one JSON line per
//! file; the parts' STEP files are written next to them as `<file>.part<k>.step`. tests/native-parity/step-assembly.probe.ts
//! compares them with what the WASM kernel makes of the same files.
//!
//! Usage: `step_asm_probe <craft-worker> <folder> <code page> <name of a product without one>`
use std::time::Instant;

use craft_host::{JobKind, Supervisor, DEFAULT_HEAP_GROWTH_LIMIT};
use craft_protocol::frame::{as_blob_ref, blob_ref, DType, OwnedBlob};
use craft_protocol::rpc::method;
use rmpv::Value;

/// The blob markers as their numbers, so that the answer prints as plain JSON.
fn plain(value: Value) -> Value {
    if let Some(n) = as_blob_ref(&value) {
        return Value::from(n as u64);
    }
    match value {
        Value::Map(entries) => {
            Value::Map(entries.into_iter().map(|(k, v)| (k, plain(v))).collect())
        }
        Value::Array(items) => Value::Array(items.into_iter().map(plain).collect()),
        other => other,
    }
}

/// JSON text of the value (rmpv's own printing writes `nil`).
fn json(value: &Value) -> String {
    match value {
        Value::Nil => "null".into(),
        Value::Boolean(b) => b.to_string(),
        Value::Integer(i) => i.to_string(),
        Value::F64(f) => format!("{f:?}"),
        Value::F32(f) => format!("{f:?}"),
        Value::String(s) => format!("{:?}", s.as_str().unwrap_or("")),
        Value::Array(items) => {
            format!("[{}]", items.iter().map(json).collect::<Vec<_>>().join(","))
        }
        Value::Map(entries) => format!(
            "{{{}}}",
            entries
                .iter()
                .map(|(k, v)| format!("{}:{}", json(k), json(v)))
                .collect::<Vec<_>>()
                .join(",")
        ),
        other => format!("{:?}", other.to_string()),
    }
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let folder = std::path::PathBuf::from(&args[2]);
    let sup = Supervisor::new(args[1].clone().into(), DEFAULT_HEAP_GROWTH_LIMIT).expect("host");
    let mut files: Vec<_> = std::fs::read_dir(&folder)
        .expect("folder")
        .map(|entry| entry.expect("entry").path())
        .filter(|path| {
            path.extension().is_some_and(|e| e == "step")
                && !path.to_string_lossy().contains(".part")
        })
        .collect();
    files.sort();
    for path in files {
        let file = OwnedBlob {
            dtype: DType::U8,
            data: std::fs::read(&path).expect("file"),
        };
        let name = path.file_stem().unwrap().to_string_lossy().into_owned();
        let job = sup.spawn_job(JobKind::ReadsFiles).expect("job");
        let started = Instant::now();
        let call_args = vec![
            blob_ref(0),
            args[3].as_str().into(),
            args[4].as_str().into(),
        ];
        let reply = sup
            .job_call_with_progress(
                job,
                method::READ_STEP_ASSEMBLY,
                call_args,
                &[file],
                &mut |_| {},
            )
            .expect("reply");
        let ms = started.elapsed().as_secs_f64() * 1e3;
        // With STEP_PROBE_PEAK set, the job's peak memory, read before it is ended (Windows).
        if std::env::var_os("STEP_PROBE_PEAK").is_some() {
            let pid = sup.job_pid(job).expect("job pid");
            let query = format!("$p = Get-Process -Id {pid}; '{{0}} {{1}}' -f $p.PeakWorkingSet64, $p.PeakPagedMemorySize64");
            let out = std::process::Command::new("powershell")
                .args(["-NoProfile", "-Command", &query])
                .output()
                .expect("powershell");
            eprintln!(
                "{name}: peak working set and peak private bytes {}",
                String::from_utf8_lossy(&out.stdout).trim()
            );
        }
        let _ = sup.cancel_job(job);
        let (key, value) = match (reply.response.result, reply.response.error) {
            (Some(plan), _) => {
                for (k, blob) in reply.blobs.iter().enumerate() {
                    std::fs::write(folder.join(format!("{name}.part{k}.step")), &blob.data)
                        .expect("part");
                }
                ("plan", json(&plain(plan)))
            }
            (_, Some(e)) if e.name == "KernelError" => ("refused", format!("{:?}", e.message)),
            (_, e) => (
                "stopped",
                format!("{:?}", e.map(|e| format!("{e:?}")).unwrap_or_default()),
            ),
        };
        println!("{{\"file\":{name:?},\"ms\":{ms:.2},\"{key}\":{value}}}");
    }
}
