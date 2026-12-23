//! The text of STEP files, as packages/kernel/src/stepText.ts treats it: both engines must give the same bytes.
//!
//! ISO 10303-21 allows only ASCII in a STEP file's text. OCCT writes names as raw UTF-8, and some writers put raw bytes of a
//! code page in their strings (SolidWorks 2020 writes Big5); both are turned into `\X2\` / `\X4\` escapes.

use std::borrow::Cow;

fn push_hex(out: &mut String, n: u32, digits: usize) {
    use std::fmt::Write;
    let _ = write!(out, "{n:0digits$X}");
}

/// `escapeStepText`: every run of non-ASCII characters as `\X2\` + four hex digits a character + `\X0\`, a character beyond
/// the Basic Multilingual Plane as `\X4\` + eight digits + `\X0\`.
pub fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut bmp = String::new();
    let flush = |out: &mut String, bmp: &mut String| {
        if !bmp.is_empty() {
            out.push_str("\\X2\\");
            out.push_str(bmp);
            out.push_str("\\X0\\");
            bmp.clear();
        }
    };
    for ch in text.chars() {
        let code = ch as u32;
        if code < 0x80 {
            flush(&mut out, &mut bmp);
            out.push(ch);
        } else if code > 0xffff {
            flush(&mut out, &mut bmp);
            out.push_str("\\X4\\");
            push_hex(&mut out, code, 8);
            out.push_str("\\X0\\");
        } else {
            push_hex(&mut bmp, code, 4);
        }
    }
    flush(&mut out, &mut bmp);
    out
}

/// `stepBytesAsAscii`: the bytes as UTF-8 when they are valid UTF-8 (a byte order mark dropped, as `TextDecoder` drops it),
/// else as `legacy` (a WHATWG encoding label), with every non-ASCII character escaped. The encoding is `None` when the file
/// was ASCII and is returned as it was.
pub fn bytes_as_ascii<'a>(
    bytes: &'a [u8],
    legacy: &str,
) -> Result<(Cow<'a, [u8]>, Option<String>), String> {
    if bytes.iter().all(|&b| b < 0x80) {
        return Ok((Cow::Borrowed(bytes), None));
    }
    let (text, encoding): (Cow<'_, str>, String) = match std::str::from_utf8(bytes) {
        Ok(text) => (
            Cow::Borrowed(text.strip_prefix('\u{feff}').unwrap_or(text)),
            "utf-8".into(),
        ),
        Err(_) => {
            let decoder = encoding_rs::Encoding::for_label(legacy.as_bytes())
                .ok_or_else(|| format!("unknown encoding {legacy}"))?;
            (decoder.decode_without_bom_handling(bytes).0, legacy.into())
        }
    };
    Ok((Cow::Owned(escape(&text).into_bytes()), Some(encoding)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_runs_and_planes_as_the_typescript_does() {
        assert_eq!(escape("plain 'x'"), "plain 'x'");
        assert_eq!(escape("夾具A"), "\\X2\\593E5177\\X0\\A");
        assert_eq!(escape("a😀b"), "a\\X4\\0001F600\\X0\\b");
        assert_eq!(
            escape("é😀é"),
            "\\X2\\00E9\\X0\\\\X4\\0001F600\\X0\\\\X2\\00E9\\X0\\"
        );
    }

    #[test]
    fn reads_big5_and_windows_1252_and_utf8() {
        let big5 = [0xa7, 0xa8, 0xa8, 0xe3, 0x41];
        let (out, enc) = bytes_as_ascii(&big5, "big5").unwrap();
        assert_eq!(&*out, b"\\X2\\593E5177\\X0\\A");
        assert_eq!(enc.as_deref(), Some("big5"));
        let (out, enc) = bytes_as_ascii(&big5, "windows-1252").unwrap();
        assert_eq!(enc.as_deref(), Some("windows-1252"));
        assert!(out.iter().all(|&b| b < 0x80));
        let (out, enc) = bytes_as_ascii("\u{feff}夾".as_bytes(), "big5").unwrap();
        assert_eq!(&*out, b"\\X2\\593E\\X0\\");
        assert_eq!(enc.as_deref(), Some("utf-8"));
        let (out, enc) = bytes_as_ascii(b"ISO", "big5").unwrap();
        assert!(matches!(out, Cow::Borrowed(_)));
        assert_eq!(enc, None);
        assert!(bytes_as_ascii(&big5, "no-such").is_err());
    }
}
