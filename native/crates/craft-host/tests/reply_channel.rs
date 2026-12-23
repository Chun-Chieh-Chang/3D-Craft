//! The worker's reply channel is separate from its standard output (ADR 1001): OCCT and the C and
//! C++ runtimes may print at any time, and a reply must survive it. Driven against the real worker.

use std::path::PathBuf;

use craft_host::{RoutedReply, Supervisor};
use craft_protocol::frame::{blob_ref, DType, OwnedBlob};
use craft_protocol::rpc::method;
use rmpv::Value;

const MIB: u64 = 1024 * 1024;

fn supervisor() -> Supervisor {
    let exe = std::env::current_exe().expect("test exe path");
    let name = if cfg!(windows) {
        "craft-worker.exe"
    } else {
        "craft-worker"
    };
    let worker: PathBuf = exe
        .ancestors()
        .skip(1)
        .map(|dir| dir.join(name))
        .find(|p| p.is_file())
        .expect("craft-worker is not built");
    let sup = Supervisor::new(worker, 512 * MIB).expect("supervisor");
    sup.start().expect("start");
    sup
}

fn bytes(data: Vec<u8>) -> OwnedBlob {
    OwnedBlob {
        dtype: DType::U8,
        data,
    }
}

fn echo(sup: &Supervisor, seed: u8) -> RoutedReply {
    let sent: Vec<u8> = (0..100_000u32).map(|i| (i as u8) ^ seed).collect();
    let reply = sup
        .invoke_with_blobs(
            method::ECHO_BLOBS,
            vec![blob_ref(0)],
            &[bytes(sent.clone())],
        )
        .expect("echo");
    assert!(!reply.is_error, "echo failed: {:?}", reply.response.error);
    assert_eq!(reply.blobs[0].data, sent, "the reply is intact");
    reply
}

#[test]
fn output_of_any_kind_does_not_reach_the_reply_channel() {
    let sup = supervisor();
    let pid = sup.active_pid().expect("pid");
    for round in 0..3u8 {
        let reply = sup
            .invoke(method::STDOUT_PROBE, vec![Value::from(MIB)])
            .expect("stdoutProbe");
        assert!(!reply.is_error, "round {round}: {:?}", reply.response.error);
        assert_eq!(reply.response.result, Some(Value::Boolean(true)));
        echo(&sup, round);
    }
    assert_eq!(sup.active_pid().expect("pid"), pid, "same worker");
    sup.shutdown();
}

/// OCCT prints a line for every IGES file it reads. A box written by the WASM kernel, with three
/// geometry entries cut short, so that the reader loses one of the six faces.
#[cfg(windows)] // files are read only in the sandbox (ADR 1002)
#[test]
fn reading_iges_100_times_keeps_the_channel_and_returns_the_messages() {
    let file = include_bytes!("fixtures/damaged-box.igs");
    let sup = supervisor();
    let pid = sup.active_pid().expect("pid");
    let job = sup.spawn_job(craft_host::JobKind::ReadsFiles).expect("job");
    let mut first = None;
    for round in 0..100 {
        let reply = sup
            .job_call_with_progress(
                job,
                method::IGES_READ_PROBE,
                vec![blob_ref(0)],
                &[bytes(file.to_vec())],
                &mut |_| {},
            )
            .expect("igesReadProbe");
        assert!(!reply.is_error, "round {round}: {:?}", reply.response.error);
        let result = reply.response.result.expect("result");
        assert_eq!(result["faces"].as_u64(), Some(5), "round {round}: {result}");
        let texts: Vec<_> = reply
            .response
            .messages
            .iter()
            .map(|m| m.text.clone())
            .collect();
        assert_eq!(texts, ["Total number of loaded entities 53."]);
        assert_eq!(*first.get_or_insert(result.clone()), result);
    }
    assert_eq!(sup.active_pid().expect("pid"), pid, "same worker");
    let next = sup.job_call(job, method::MEMORY_PROBE, vec![]).unwrap();
    assert!(
        next.response.messages.is_empty(),
        "messages belong to the call that caused them"
    );
    sup.shutdown();
}

#[test]
fn messages_keep_their_gravity_and_are_limited() {
    let sup = supervisor();
    let send = |count: u64| {
        let reply = sup
            .invoke(method::MESSAGE_PROBE, vec![Value::from(count)])
            .expect("messageProbe");
        assert!(!reply.is_error, "{:?}", reply.response.error);
        reply.response
    };
    let few = send(4);
    let seen: Vec<_> = few
        .messages
        .iter()
        .map(|m| (m.gravity.as_str(), m.text.as_str()))
        .collect();
    assert_eq!(
        seen,
        [
            ("info", "message 0"),
            ("warning", "message 1"),
            ("alarm", "message 2"),
            ("fail", "message 3")
        ]
    );
    assert_eq!(few.messages_dropped, 0);

    let many = send(1000);
    assert_eq!(many.messages.len(), 200);
    assert_eq!(many.messages[199].text, "message 199", "the first are kept");
    assert_eq!(many.messages_dropped, 800);

    let next = echo(&sup, 1).response;
    assert_eq!((next.messages.len(), next.messages_dropped), (0, 0));
    sup.shutdown();
}
