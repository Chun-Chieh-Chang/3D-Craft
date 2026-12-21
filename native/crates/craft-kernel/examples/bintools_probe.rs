//! Day-1 M2 interop probe: reads OCCT binary B-rep bytes written by the WASM kernel (`BinTools`),
//! reports its native geometry/topology/triangulation, and writes the shape back as bytes for
//! the WASM kernel to read. One shape per invocation:
//!
//! `bintools_probe <input.bin> <output.bin>`
//!
//! Prints one JSON object on stdout. Exit code 0 when both read and write succeeded.

use std::env;
use std::fs;
use std::process::ExitCode;

use craft_kernel::KernelContext;

fn json_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for c in s.chars() {
        match c {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn report_error(msg: &str) -> ExitCode {
    println!("{{\"ok\":false,\"error\":\"{}\"}}", json_escape(msg));
    ExitCode::from(1)
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    if args.len() != 3 {
        return report_error("usage: bintools_probe <input.bin> <output.bin>");
    }
    let input = match fs::read(&args[1]) {
        Ok(bytes) => bytes,
        Err(e) => return report_error(&format!("read input failed: {e}")),
    };

    let ctx = KernelContext::new();
    let shape = match ctx.shape_from_bytes(&input) {
        Ok(shape) => shape,
        Err(e) => return report_error(&format!("BinTools read failed: {e}")),
    };
    let valid = ctx.is_valid(&shape);
    let mass = match ctx.mass_props(&shape, None) {
        Ok(m) => m,
        Err(e) => return report_error(&format!("mass props failed: {e}")),
    };
    let topo = match ctx.topology(&shape) {
        Ok(t) => t,
        Err(e) => return report_error(&format!("topology failed: {e}")),
    };
    let tri = match ctx.triangulation_counts(&shape) {
        Ok(t) => t,
        Err(e) => return report_error(&format!("triangulation counts failed: {e}")),
    };
    let output = match ctx.shape_to_bytes(&shape) {
        Ok(bytes) => bytes,
        Err(e) => return report_error(&format!("BinTools write failed: {e}")),
    };
    if let Err(e) = fs::write(&args[2], &output) {
        return report_error(&format!("write output failed: {e}"));
    }

    println!(
        concat!(
            "{{\"ok\":true,\"bytesIn\":{},\"bytesOut\":{},\"valid\":{},\"volume\":{:?},",
            "\"area\":{:?},\"center\":[{:?},{:?},{:?}],",
            "\"solids\":{},\"shells\":{},\"faces\":{},\"edges\":{},\"vertices\":{},",
            "\"facesTotal\":{},\"facesMeshed\":{},\"nodes\":{},\"triangles\":{}}}"
        ),
        input.len(),
        output.len(),
        valid,
        mass.volume,
        mass.area,
        mass.center[0],
        mass.center[1],
        mass.center[2],
        topo.solids,
        topo.shells,
        topo.faces,
        topo.edges,
        topo.vertices,
        tri.faces,
        tri.meshed_faces,
        tri.nodes,
        tri.triangles
    );
    ExitCode::SUCCESS
}
