//! Every byte string a worker or the host may be handed as a `CraftFrame`: decoding must return
//! an error or a frame, never panic, hang or allocate without bound. A frame that decodes must
//! also survive a round trip: re-encoding what was decoded and decoding again gives the same
//! bytes (compared as bytes, so a NaN in the metadata does not count as a difference).
#![no_main]

use craft_protocol::frame::{decode, decode_shared, encode, from_value, restore_sentinels};
use craft_protocol::rpc::{RpcRequest, RpcResponse};
use libfuzzer_sys::fuzz_target;

fuzz_target!(|data: &[u8]| {
    let _ = decode_shared(data);
    let Ok(frame) = decode(data) else {
        return;
    };
    // What the worker and the host do next with a decoded frame.
    let _ = from_value::<RpcRequest>(&frame.metadata);
    let _ = from_value::<RpcResponse>(&frame.metadata);
    let _ = restore_sentinels(frame.metadata.clone());

    let Ok(once) = encode(&frame.metadata, &frame.blobs, frame.flags) else {
        return;
    };
    let again = decode(&once).expect("a frame we just encoded decodes");
    let twice = encode(&again.metadata, &again.blobs, again.flags).expect("and encodes again");
    assert_eq!(once, twice, "decode/encode is not stable");
});
