//! Folders the shell reads and writes for the page (ADR 0278). On a network path WebView2 hands out File System Access handles that list a
//! folder and write a file but refuse to read any file through them, so an assembly or a drawing opened there would find none of the files
//! it refers to. For such a file the page asks the shell to register the folder the file is in (folder.rs: the path comes from the `File`
//! the user picked, never from the page), and then reads and writes inside that folder only, by a token and a relative path.
//!
//! Writing asks the user once per folder, in the shell's own dialog: the folder handles of ADR 0277 are read-only for the same reason.

use serde::Serialize;
use std::collections::HashMap;
use std::hash::{BuildHasher, Hasher};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

struct Root {
    path: PathBuf,
    write: bool,
}

fn roots() -> &'static Mutex<HashMap<String, Root>> {
    static ROOTS: OnceLock<Mutex<HashMap<String, Root>>> = OnceLock::new();
    ROOTS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn token() -> String {
    let mut text = String::new();
    for _ in 0..2 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_u128(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0));
        text.push_str(&format!("{:016x}", h.finish()));
    }
    text
}

/// Registers a folder and gives its token and its name; the same folder keeps its token (and the user's answer about writing).
pub fn register(folder: &Path) -> std::io::Result<(String, String)> {
    let path = std::fs::canonicalize(folder)?;
    if !path.is_dir() {
        return Err(std::io::Error::from(std::io::ErrorKind::NotFound));
    }
    let name = folder.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| folder.to_string_lossy().into_owned());
    let mut roots = roots().lock().unwrap_or_else(|e| e.into_inner());
    if let Some((token, _)) = roots.iter().find(|(_, r)| r.path == path) {
        return Ok((token.clone(), name));
    }
    let token = token();
    roots.insert(token.clone(), Root { path, write: false });
    Ok((token, name))
}

fn root_of(token: &str) -> Result<PathBuf, String> {
    let roots = roots().lock().unwrap_or_else(|e| e.into_inner());
    roots.get(token).map(|r| r.path.clone()).ok_or_else(|| "NotFoundError: the folder is no longer open".into())
}

/// The names of a path inside a folder, "/" separated; "" is the folder itself. A name Windows would read as something else (a parent, a
/// drive, a stream, a device, trailing dots or spaces that it drops) is refused, not reinterpreted.
fn names(relative: &str) -> Result<Vec<&str>, String> {
    if relative.is_empty() {
        return Ok(Vec::new());
    }
    let refused = |name: &str| format!("NotFoundError: 「{name}」 is not a name inside the folder");
    let mut out = Vec::new();
    for name in relative.split('/') {
        let stem = name.split('.').next().unwrap_or("").trim_end().to_ascii_uppercase();
        let device = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
            || ((stem.starts_with("COM") || stem.starts_with("LPT")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
        if name.is_empty()
            || name == "."
            || name == ".."
            || name.ends_with('.')
            || name.ends_with(' ')
            || device
            || name.chars().any(|c| (c as u32) < 0x20 || "\\/:*?\"<>|".contains(c))
        {
            return Err(refused(name));
        }
        out.push(name);
    }
    Ok(out)
}

/// The path of `relative` inside `root` (a canonical folder). One that exists is followed through links and must stay inside; one that does
/// not must have its folder inside.
fn inside(root: &Path, relative: &str, exists: bool) -> Result<PathBuf, String> {
    let names = names(relative)?;
    let mut path = root.to_path_buf();
    for name in &names {
        path.push(name);
    }
    let not_found = || format!("NotFoundError: 「{relative}」 is not in the folder");
    // anything already there, a link included, is followed to where it really is
    let real = if names.is_empty() || std::fs::symlink_metadata(&path).is_ok() {
        std::fs::canonicalize(&path).map_err(|_| not_found())?
    } else if exists {
        return Err(not_found());
    } else {
        let parent = path.parent().ok_or_else(not_found)?;
        std::fs::canonicalize(parent).map_err(|_| not_found())?.join(names[names.len() - 1])
    };
    if !real.starts_with(root) {
        return Err(not_found());
    }
    Ok(real)
}

/// Asks once per folder whether the page may write in it.
fn allow_write(token: &str, ask: bool) -> Result<bool, String> {
    let path = {
        let roots = roots().lock().unwrap_or_else(|e| e.into_inner());
        let root = roots.get(token).ok_or("NotFoundError: the folder is no longer open")?;
        if root.write {
            return Ok(true);
        }
        root.path.clone()
    };
    if !ask || !consent(&path) {
        return Ok(false);
    }
    let mut roots = roots().lock().unwrap_or_else(|e| e.into_inner());
    if let Some(root) = roots.get_mut(token) {
        root.write = true;
    }
    Ok(true)
}

fn writable(token: &str) -> Result<PathBuf, String> {
    if !allow_write(token, true)? {
        return Err("NotAllowedError: writing in the folder was not allowed".into());
    }
    root_of(token)
}

#[cfg(windows)]
fn consent(folder: &Path) -> bool {
    #[link(name = "user32")]
    extern "system" {
        fn MessageBoxW(owner: *mut std::ffi::c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
    }
    let shown = folder.to_string_lossy();
    let shown = shown.strip_prefix(r"\\?\UNC\").map(|s| format!(r"\\{s}")).unwrap_or_else(|| shown.trim_start_matches(r"\\?\").to_string());
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let text = wide(&format!("允許 3D-Builder 在這個資料夾中寫入檔案？\nAllow 3D-Builder to write files in this folder?\n\n{shown}"));
    let caption = wide("3D-Builder");
    // MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2 | MB_SETFOREGROUND | MB_TOPMOST; IDYES is 6
    unsafe { MessageBoxW(std::ptr::null_mut(), text.as_ptr(), caption.as_ptr(), 0x4 | 0x20 | 0x100 | 0x10000 | 0x40000) == 6 }
}

#[cfg(not(windows))]
fn consent(_folder: &Path) -> bool {
    false
}

/// The value of a header: percent-encoded UTF-8, as headers carry only ASCII.
fn decoded(text: &str) -> Result<String, String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let hex = text.get(i + 1..i + 3).ok_or("NotFoundError: a broken path")?;
            out.push(u8::from_str_radix(hex, 16).map_err(|_| "NotFoundError: a broken path")?);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(out).map_err(|_| "NotFoundError: a broken path".into())
}

#[derive(Serialize)]
pub struct Entry {
    name: String,
    directory: bool,
}

fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T, String> + Send + 'static) -> impl std::future::Future<Output = Result<T, String>> {
    async move { tauri::async_runtime::spawn_blocking(f).await.map_err(|e| format!("NotReadableError: {e}"))? }
}

#[tauri::command]
pub async fn folder_list(root: String, path: String) -> Result<Vec<Entry>, String> {
    blocking(move || {
        let dir = inside(&root_of(&root)?, &path, true)?;
        let mut out = Vec::new();
        for entry in std::fs::read_dir(&dir).map_err(|e| format!("NotReadableError: {e}"))? {
            let entry = entry.map_err(|e| format!("NotReadableError: {e}"))?;
            let Ok(kind) = entry.file_type() else { continue };
            out.push(Entry { name: entry.file_name().to_string_lossy().into_owned(), directory: kind.is_dir() });
        }
        Ok(out)
    })
    .await
}

/// "file", "directory", or null when nothing is there.
#[tauri::command]
pub async fn folder_kind(root: String, path: String) -> Result<Option<&'static str>, String> {
    blocking(move || {
        let Ok(found) = inside(&root_of(&root)?, &path, true) else { return Ok(None) };
        Ok(if found.is_dir() { Some("directory") } else if found.is_file() { Some("file") } else { None })
    })
    .await
}

/// The file's time of change (milliseconds, 8 bytes little endian) and then its bytes.
#[tauri::command]
pub async fn folder_read(root: String, path: String) -> Result<tauri::ipc::Response, String> {
    blocking(move || {
        let file = inside(&root_of(&root)?, &path, true)?;
        if !file.is_file() {
            return Err(format!("TypeMismatchError: 「{path}」 is not a file"));
        }
        let modified = std::fs::metadata(&file)
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as f64)
            .unwrap_or(0.0);
        let data = std::fs::read(&file).map_err(|e| format!("NotReadableError: {e}"))?;
        let mut out = Vec::with_capacity(8 + data.len());
        out.extend_from_slice(&modified.to_le_bytes());
        out.extend_from_slice(&data);
        Ok(tauri::ipc::Response::new(out))
    })
    .await
}

#[tauri::command]
pub async fn folder_may_write(root: String) -> Result<bool, String> {
    allow_write(&root, false)
}

#[tauri::command]
pub async fn folder_allow_write(root: String) -> Result<bool, String> {
    blocking(move || allow_write(&root, true)).await
}

/// Makes an empty file or a folder where nothing is; one of that kind already there is kept.
#[tauri::command]
pub async fn folder_create(root: String, path: String, directory: bool) -> Result<(), String> {
    blocking(move || {
        let target = inside(&writable(&root)?, &path, false)?;
        if directory {
            if target.is_dir() {
                return Ok(());
            }
            return std::fs::create_dir(&target).map_err(|e| format!("InvalidModificationError: {e}"));
        }
        if target.is_file() {
            return Ok(());
        }
        std::fs::OpenOptions::new().write(true).create_new(true).open(&target).map(|_| ()).map_err(|e| format!("InvalidModificationError: {e}"))
    })
    .await
}

/// Replaces a file's bytes: they go to a copy beside it that takes its place, so a failed write leaves the file as it was.
#[tauri::command]
pub async fn folder_write(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_owned).ok_or("NotFoundError: no folder given");
    let (root, path) = (header("x-root")?, decoded(&header("x-path")?)?);
    let tauri::ipc::InvokeBody::Raw(data) = request.body() else { return Err("TypeMismatchError: no bytes given".into()) };
    let data = data.clone();
    blocking(move || {
        let target = inside(&writable(&root)?, &path, false)?;
        if target.is_dir() {
            return Err(format!("TypeMismatchError: 「{path}」 is a folder"));
        }
        let name = target.file_name().ok_or("NotFoundError: no file name")?.to_string_lossy().into_owned();
        let copy = target.with_file_name(format!(".{name}.{}.3db-write", token()));
        std::fs::write(&copy, &data).map_err(|e| format!("InvalidModificationError: {e}"))?;
        std::fs::rename(&copy, &target).map_err(|e| {
            let _ = std::fs::remove_file(&copy);
            format!("InvalidModificationError: {e}")
        })
    })
    .await
}

/// Takes a file away (the page takes back only files it made); folders are not removed.
#[tauri::command]
pub async fn folder_remove(root: String, path: String) -> Result<(), String> {
    blocking(move || {
        let target = inside(&writable(&root)?, &path, true)?;
        if !target.is_file() {
            return Err(format!("InvalidModificationError: 「{path}」 is not a file"));
        }
        std::fs::remove_file(&target).map_err(|e| format!("InvalidModificationError: {e}"))
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("3db-roots-{name}-{}", token()));
        std::fs::create_dir_all(dir.join("零件")).unwrap();
        std::fs::write(dir.join("零件").join("銷.3dbx"), b"pin").unwrap();
        std::fs::canonicalize(dir).unwrap()
    }

    #[test]
    fn names_windows_would_read_as_something_else_are_refused() {
        assert_eq!(names("").unwrap(), Vec::<&str>::new());
        assert_eq!(names("零件/銷.3dbx").unwrap(), vec!["零件", "銷.3dbx"]);
        for bad in ["..", "a/../b", ".", "a//b", "/a", "a/", "C:", "a\\b", "a:stream", "CON", "nul.txt", "com1", "LPT9.3dbx", "a.", "a ", "a\u{1}b", "a*b"] {
            assert!(names(bad).is_err(), "{bad} should be refused");
        }
        assert!(names("COM10").is_ok() && names("console.3dbx").is_ok() && names(".hidden").is_ok());
    }

    #[test]
    fn a_path_stays_inside_its_folder() {
        let root = scratch("inside");
        assert_eq!(inside(&root, "零件/銷.3dbx", true).unwrap(), root.join("零件").join("銷.3dbx"));
        assert_eq!(inside(&root, "", true).unwrap(), root);
        assert_eq!(inside(&root, "零件/新.3dbx", false).unwrap(), root.join("零件").join("新.3dbx"));
        assert!(inside(&root, "零件/新.3dbx", true).is_err(), "a file that is not there");
        assert!(inside(&root, "沒有/新.3dbx", false).is_err(), "a folder that is not there");
        let outside = root.parent().unwrap().join(format!("{}-outside", root.file_name().unwrap().to_string_lossy()));
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("secret.3dbx"), b"x").unwrap();
        // a link inside the folder that leads out of it (needs the right to make links; skipped without it)
        #[cfg(windows)]
        if std::os::windows::fs::symlink_dir(&outside, root.join("link")).is_ok() {
            assert!(inside(&root, "link/secret.3dbx", true).is_err(), "a link out of the folder");
            assert!(inside(&root, "link/new.3dbx", false).is_err(), "a new file through a link out of the folder");
            assert!(inside(&root, "link", false).is_err(), "writing over a link that leads out");
        }
        let _ = std::fs::remove_dir_all(&outside);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn a_folder_keeps_its_token_and_writing_is_not_allowed_until_asked() {
        let root = scratch("register");
        let (first, name) = register(&root).unwrap();
        let (again, _) = register(&root.join("零件").join("..")).unwrap();
        assert_eq!(first, again);
        assert_eq!(name, root.file_name().unwrap().to_string_lossy());
        assert_eq!(first.len(), 32);
        assert!(!allow_write(&first, false).unwrap());
        assert!(allow_write("not-a-token", false).is_err());
        assert!(register(&root.join("零件").join("銷.3dbx")).is_err(), "a file is not a folder");
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn header_values_are_percent_decoded() {
        assert_eq!(decoded("%E9%9B%B6%E4%BB%B6/a%20b.3dbx").unwrap(), "零件/a b.3dbx");
        assert!(decoded("%E9%9B").is_err());
        assert!(decoded("%G0").is_err());
        assert!(decoded("%4").is_err());
    }
}
