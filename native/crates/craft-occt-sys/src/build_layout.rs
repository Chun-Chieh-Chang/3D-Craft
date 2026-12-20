//! Cargo output-directory layout helpers shared by `build.rs` and tests.

use std::ffi::OsStr;
use std::path::Path;

/// Resolve `target/<profile>` from a Cargo build-script `OUT_DIR`.
///
/// Cargo 1.99 uses `target/<profile>/build/<crate>-<hash>/out`; Cargo 1.100 uses
/// `target/<profile>/build/<crate>/<hash>/out`. In both layouts the profile directory is the
/// parent of the nearest ancestor named `build`.
pub fn profile_dir_from_out_dir(out_dir: &Path) -> Option<&Path> {
    out_dir
        .ancestors()
        .skip(1)
        .find(|path| path.file_name() == Some(OsStr::new("build")))
        .and_then(Path::parent)
}

#[cfg(test)]
mod tests {
    use super::profile_dir_from_out_dir;
    use std::path::Path;

    #[test]
    fn resolves_profile_dir_for_legacy_and_new_cargo_layouts() {
        let legacy = Path::new("/repo/native/target/debug/build/craft-occt-sys-abc123/out");
        let new_layout = Path::new("/repo/native/target/debug/build/craft-occt-sys/abc123/out");
        let expected = Path::new("/repo/native/target/debug");

        assert_eq!(profile_dir_from_out_dir(legacy), Some(expected));
        assert_eq!(profile_dir_from_out_dir(new_layout), Some(expected));
    }

    #[test]
    fn picks_the_nearest_build_ancestor() {
        let out_dir =
            Path::new("/repo/build/work/native/target/release/build/craft-occt-sys/abc/out");
        assert_eq!(
            profile_dir_from_out_dir(out_dir),
            Some(Path::new("/repo/build/work/native/target/release"))
        );
        assert_eq!(profile_dir_from_out_dir(Path::new("/tmp/out")), None);
    }
}
