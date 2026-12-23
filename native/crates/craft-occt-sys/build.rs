use std::env;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

#[path = "src/build_layout.rs"]
mod build_layout;

const OCCT_LIBS: &[&str] = &[
    "TKDESTEP",
    "TKDEIGES",
    "TKDESTL",
    "TKDECascade",
    "TKXCAF",
    "TKCAF",
    "TKLCAF",
    "TKCDF",
    "TKDE",
    "TKXSBase",
    "TKShHealing",
    "TKHLR",
    "TKMesh",
    "TKFeat",
    "TKOffset",
    "TKFillet",
    "TKBool",
    "TKBO",
    "TKPrim",
    "TKTopAlgo",
    "TKGeomAlgo",
    "TKBRep",
    "TKGeomBase",
    "TKG3d",
    "TKG2d",
    "TKMath",
    "TKernel",
];

fn resolve_occt_root(manifest_dir: &Path) -> PathBuf {
    if let Ok(val) = env::var("OCCT_ROOT") {
        let p = PathBuf::from(val);
        if p.exists() {
            return p;
        }
    }
    let default_sdk = manifest_dir.join("../../.deps/occt-8.0.1");
    if default_sdk
        .join("include/opencascade/Standard_Version.hxx")
        .exists()
    {
        let canon = fs::canonicalize(&default_sdk).unwrap_or(default_sdk);
        let s = canon.to_string_lossy();
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            return PathBuf::from(stripped);
        }
        return canon;
    }
    panic!(
        "OCCT 8.0.1 SDK not found at {}. Run `node scripts/setup-native-deps.mjs` first or set OCCT_ROOT.",
        default_sdk.display()
    );
}

fn configure_portable_cmake_if_needed(manifest_dir: &Path) -> Option<PathBuf> {
    if env::var_os("CMAKE").is_some() {
        return None;
    }
    let system_ok = Command::new("cmake")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false);
    if system_ok {
        return None;
    }

    let tools_dir = manifest_dir.join("../../.deps/tools");
    if let Ok(entries) = fs::read_dir(&tools_dir) {
        for entry in entries.flatten() {
            let bin_dir = entry.path().join("bin");
            let cmake_exe = bin_dir.join(if cfg!(windows) { "cmake.exe" } else { "cmake" });
            if cmake_exe.exists() {
                env::set_var("CMAKE", &cmake_exe);
                let ninja_exe = bin_dir.join(if cfg!(windows) { "ninja.exe" } else { "ninja" });
                if ninja_exe.exists() {
                    let cur_path = env::var_os("PATH").unwrap_or_default();
                    let mut paths = vec![bin_dir.clone()];
                    paths.extend(env::split_paths(&cur_path));
                    if let Ok(joined) = env::join_paths(paths) {
                        env::set_var("PATH", joined);
                    }
                    return Some(ninja_exe);
                }
                return None;
            }
        }
    }
    None
}

/// Locate `target/<profile>` from Cargo's `OUT_DIR` (`target/<profile>/build/.../out`) and
/// hardlink/copy runtime DLLs into both `target/<profile>` and `target/<profile>/deps` so
/// Windows DLL Search Order #1 finds `TK*.dll` and `tbb12.dll` without polluting global `PATH`.
fn deploy_windows_runtime_dlls(occt_root: &Path, out_dir: &Path) {
    let bin_dir = occt_root.join("bin");
    if !bin_dir.is_dir() {
        return;
    }
    let profile_dir = build_layout::profile_dir_from_out_dir(out_dir).unwrap_or_else(|| {
        panic!(
            "Could not resolve Cargo profile directory from OUT_DIR={}",
            out_dir.display()
        )
    });
    let deps_dir = profile_dir.join("deps");
    let _ = fs::create_dir_all(&deps_dir);

    let Ok(entries) = fs::read_dir(&bin_dir) else {
        return;
    };
    for entry in entries.flatten() {
        let src = entry.path();
        let is_dll = src
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.eq_ignore_ascii_case("dll"))
            .unwrap_or(false);
        if !is_dll {
            continue;
        }
        let Some(file_name) = src.file_name() else {
            continue;
        };
        for dst_dir in [profile_dir, deps_dir.as_path()] {
            let dst = dst_dir.join(file_name);
            let same_len = match (fs::metadata(&src), fs::metadata(&dst)) {
                (Ok(ms), Ok(md)) => ms.len() == md.len(),
                _ => false,
            };
            if same_len {
                continue;
            }
            let _ = fs::remove_file(&dst);
            if fs::hard_link(&src, &dst).is_err() {
                fs::copy(&src, &dst).unwrap_or_else(|e| {
                    panic!(
                        "Failed to deploy runtime DLL {} -> {}: {e}",
                        src.display(),
                        dst.display()
                    )
                });
            }
        }
    }
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=CMakeLists.txt");
    println!("cargo:rerun-if-changed=include/occt_facade.h");
    println!("cargo:rerun-if-changed=src/occt_facade.cpp");
    println!("cargo:rerun-if-changed=src/lib.rs");
    println!("cargo:rerun-if-changed=src/build_layout.rs");
    println!("cargo:rerun-if-env-changed=OCCT_ROOT");
    println!("cargo:rerun-if-env-changed=CMAKE");

    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let out_dir = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));
    let target = env::var("TARGET").unwrap_or_default();
    let is_msvc = target.contains("windows-msvc");

    let occt_root = resolve_occt_root(&manifest_dir);
    let portable_ninja = configure_portable_cmake_if_needed(&manifest_dir);

    // 1. Generate and compile the thin cxx bridge glue (`lib.rs.cc` + `lib.rs.h`).
    //    Explicitly enforce dynamic Release CRT (/MD) + /fp:precise + /Z7 + NDEBUG so `_DEBUG` is never defined.
    let mut bridge = cxx_build::bridge("src/lib.rs");
    bridge
        .include("include")
        .std("c++17")
        .static_crt(false)
        .define("NDEBUG", None);
    if is_msvc {
        bridge
            .flag("/MD")
            .flag("/fp:precise")
            .flag("/EHsc")
            .flag("/Z7")
            .flag("/utf-8");
    } else {
        bridge
            .flag_if_supported("-fno-fast-math")
            .flag_if_supported("-ffp-contract=off")
            .flag_if_supported("-fexceptions");
    }
    bridge.compile("craft_occt_cxxbridge");

    // 2. Compile `occt_facade.cpp` via CMake forced to `RelWithDebInfo` (/MD, never /MDd).
    let cxxbridge_include = out_dir.join("cxxbridge/include");
    let mut cmake_cfg = cmake::Config::new(".");
    cmake_cfg
        .profile("RelWithDebInfo")
        .define("OCCT_ROOT", &occt_root)
        .define("CXXBRIDGE_INCLUDE_DIR", &cxxbridge_include);
    if is_msvc {
        cmake_cfg
            .define("CMAKE_POLICY_DEFAULT_CMP0091", "NEW")
            .define("CMAKE_POLICY_DEFAULT_CMP0141", "NEW")
            .define("CMAKE_MSVC_RUNTIME_LIBRARY", "MultiThreadedDLL")
            .define("CMAKE_MSVC_DEBUG_INFORMATION_FORMAT", "Embedded")
            .define("CMAKE_TRY_COMPILE_CONFIGURATION", "RelWithDebInfo");
        let ninja_available = portable_ninja.is_some()
            || Command::new("ninja")
                .arg("--version")
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false);
        if ninja_available {
            cmake_cfg.generator("Ninja");
        }
    }
    let dst = cmake_cfg.build();

    println!(
        "cargo:rustc-link-search=native={}",
        dst.join("lib").display()
    );
    println!("cargo:rustc-link-lib=static=craft_occt_facade");

    // 3. Link pinned OCCT V8_0_1 shared import libraries + oneTBB.
    let occt_lib_dir = occt_root.join("lib");
    println!("cargo:rustc-link-search=native={}", occt_lib_dir.display());
    for lib in OCCT_LIBS {
        let candidate = if is_msvc {
            occt_lib_dir.join(format!("{lib}.lib"))
        } else {
            occt_lib_dir.clone()
        };
        if !is_msvc || candidate.exists() {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
    }
    if is_msvc {
        if occt_lib_dir.join("tbb12.lib").exists() {
            println!("cargo:rustc-link-lib=dylib=tbb12");
        }
        deploy_windows_runtime_dlls(&occt_root, &out_dir);
    } else {
        println!("cargo:rustc-link-lib=dylib=tbb");
        println!("cargo:rustc-link-arg=-Wl,-rpath,{}", occt_lib_dir.display());
    }
}
