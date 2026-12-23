//! Damaged files read by OCCT in real sandboxed file jobs (ADR 1002). OCCT may fail on them in any way; the
//! host and the resident worker must not notice. OCCT is a prebuilt DLL, so there is no coverage to
//! guide a fuzzer: the files are mutated at random, from a fixed seed.
//!
//! `CRAFT_FUZZ_COUNT` sets the files per format (200 by default), `CRAFT_FUZZ_SEED` the seed. Files
//! that end a worker are saved in `target/file-fuzz/`.
#![cfg(windows)]

use std::collections::BTreeMap;
use std::fs;
use std::sync::mpsc;
use std::time::Duration;

use craft_host::{JobKind, Supervisor};
use craft_protocol::frame::{blob_ref, DType, OwnedBlob};
use craft_protocol::rpc::method;

/// A file that takes longer is stopped and counted as such.
const READ_TIME: Duration = Duration::from_secs(20);

struct Random(u64);

impl Random {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 11) as usize % n.max(1)
    }
}

fn mutate(original: &[u8], random: &mut Random) -> Vec<u8> {
    let mut data = original.to_vec();
    for _ in 0..1 + random.below(6) {
        if data.is_empty() {
            break;
        }
        let at = random.below(data.len());
        let len = 1 + random.below(64.min(data.len() - at));
        match random.below(8) {
            0 => data[at] ^= 1 << random.below(8),
            1 => data[at] = random.below(256) as u8,
            2 => {
                let value = [0u32, 1, 0x7FFF_FFFF, 0x8000_0000, 0xFFFF_FFFF][random.below(5)];
                for (byte, new) in data[at..].iter_mut().zip(value.to_le_bytes()) {
                    *byte = new;
                }
            }
            3 => drop(data.drain(at..at + len)),
            4 => {
                let copy = data[at..at + len].to_vec();
                let to = random.below(data.len());
                data.splice(to..to, copy);
            }
            5 => data.truncate(at),
            // Another number where a number was: keeps text formats readable further in.
            _ => {
                let digits: Vec<_> = (0..data.len())
                    .filter(|&i| data[i].is_ascii_digit())
                    .collect();
                if !digits.is_empty() {
                    data[digits[random.below(digits.len())]] = b'0' + random.below(10) as u8;
                }
            }
        }
    }
    data
}

fn fuzz(name: &str, reader: &str, original: &[u8]) {
    let setting = |key: &str, default: u64| {
        std::env::var(key).map_or(default, |v| v.parse().expect("a number"))
    };
    let count = setting("CRAFT_FUZZ_COUNT", 200);
    let mut random = Random(setting("CRAFT_FUZZ_SEED", 0x3D_C4AF7) | 1);

    let exe = std::env::current_exe().unwrap();
    let target = exe
        .ancestors()
        .find(|dir| dir.join("craft-worker.exe").is_file())
        .expect("craft-worker is not built");
    let sup = Supervisor::new(target.join("craft-worker.exe"), 512 << 20).expect("supervisor");
    sup.set_file_job_memory_limit(1 << 30);
    sup.start().expect("start");
    let resident = sup.active_pid().expect("pid");

    let mut job = None;
    let mut uses = 0;
    let mut intact = None;
    let mut read = |data: &[u8], fresh: bool| -> String {
        // A new worker now and then, so that what one file leaves behind does not add up.
        if fresh || uses >= 50 {
            if let Some(old) = job.take() {
                let _ = sup.cancel_job(old);
            }
        }
        let id = *job.get_or_insert_with(|| {
            uses = 0;
            sup.spawn_job(JobKind::ReadsFiles).expect("job")
        });
        uses += 1;
        let blob = OwnedBlob {
            dtype: DType::U8,
            data: data.to_vec(),
        };
        // File jobs have no CPU limit: whoever waits for one cancels it, as the product must.
        let reply = std::thread::scope(|scope| {
            let (done, waiting) = mpsc::channel::<()>();
            let sup = &sup;
            scope.spawn(move || {
                if waiting.recv_timeout(READ_TIME) == Err(mpsc::RecvTimeoutError::Timeout) {
                    let _ = sup.cancel_job(id);
                }
            });
            let reply =
                sup.job_call_with_progress(id, reader, vec![blob_ref(0)], &[blob], &mut |_| {});
            drop(done);
            reply.expect("the host always gets an answer")
        });
        match reply.response.error {
            None => {
                // The first file is the undamaged one.
                if *intact.get_or_insert_with(|| reply.response.result.clone())
                    == reply.response.result
                {
                    "read".into()
                } else {
                    "read, with another result".into()
                }
            }
            Some(e) if e.name == "JobStopped" => {
                job = None;
                format!(
                    "STOPPED {} {}",
                    e.code.unwrap_or_default(),
                    e.params.map_or_else(String::new, |p| p.to_string())
                )
            }
            Some(_) => "refused".into(),
        }
    };

    assert_eq!(read(original, true), "read", "the undamaged file");
    let mut seen: BTreeMap<String, u64> = BTreeMap::new();
    for i in 0..count {
        let data = mutate(original, &mut random);
        let mut outcome = read(&data, false);
        if outcome.starts_with("STOPPED") {
            let again = read(&data, true);
            let folder = target.join("../file-fuzz");
            fs::create_dir_all(&folder).unwrap();
            fs::write(folder.join(format!("{name}-{i}.bin")), &data).unwrap();
            outcome += if again == outcome {
                " (alone too)"
            } else {
                " (not alone)"
            };
        }
        *seen.entry(outcome).or_default() += 1;
    }
    println!("{name}: {count} files: {seen:#?}");

    assert_eq!(
        read(original, true),
        "read",
        "the undamaged file afterwards"
    );
    assert_eq!(
        sup.active_pid().expect("pid"),
        resident,
        "the resident worker is untouched"
    );
    assert!(!sup.invoke(method::BOOLEAN_PROBE, vec![]).unwrap().is_error);
    assert!(
        seen.contains_key("read, with another result") && seen.contains_key("refused"),
        "the damage reaches the reader"
    );
    sup.shutdown();
    assert_eq!(sup.live_workers(), 0);
}

#[test]
fn damaged_iges_files() {
    fuzz(
        "iges",
        method::IGES_READ_PROBE,
        include_bytes!("fixtures/damaged-box.igs"),
    );
}

#[test]
fn damaged_bintools_shapes() {
    fuzz(
        "bintools",
        method::SHAPE_READ_PROBE,
        include_bytes!("fixtures/shape.bin"),
    );
}
