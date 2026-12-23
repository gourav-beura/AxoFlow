//! The built dashboard files, served from one folder on the same origin as the API. A path is answered only with a file
//! inside that folder: a `..`, a backslash, a NUL or a symbolic link that leads out is refused. A path that names no
//! file and has no extension is a page of the client's own router, so it gets `index.html`; a missing file with an
//! extension is a 404.

use std::fs;
use std::path::{Component, Path, PathBuf};

use axum::http::{HeaderValue, StatusCode, header};
use axum::response::{IntoResponse, Response};

/// The page the client's router starts from.
const INDEX: &str = "index.html";

/// The built files of the dashboard. The folder is canonical, so a link out of it is found by comparing paths.
#[derive(Debug, Clone)]
pub struct Files {
    root: PathBuf,
}

impl Files {
    /// Opens the folder, which must hold an `index.html`. The error names what is missing, never the path.
    pub fn open(folder: &Path) -> Result<Files, &'static str> {
        let root =
            fs::canonicalize(folder).map_err(|_| "must be a folder of built dashboard files")?;
        if !root.join(INDEX).is_file() {
            return Err("must be a folder of built dashboard files with an index.html in it");
        }
        Ok(Files { root })
    }

    /// The answer for a request path (the part before any query string), as the dashboard serves it.
    pub fn respond(&self, request_path: &str) -> Response {
        let Some(segments) = segments_of(request_path) else {
            return not_found();
        };
        if segments.is_empty() {
            return self.file(INDEX);
        }
        let relative = segments.join("/");
        if self.resolve(&relative).is_some() {
            return self.file(&relative);
        }
        let last = segments.last().map_or("", String::as_str);
        if last.contains('.') {
            return not_found();
        }
        self.file(INDEX)
    }

    /// The real path of a file inside the folder, or None when no file is there or its real path leads out.
    fn resolve(&self, relative: &str) -> Option<PathBuf> {
        let candidate = fs::canonicalize(self.root.join(relative)).ok()?;
        (candidate.starts_with(&self.root) && candidate.is_file()).then_some(candidate)
    }

    fn file(&self, relative: &str) -> Response {
        let Some(path) = self.resolve(relative) else {
            return not_found();
        };
        match fs::read(&path) {
            Ok(bytes) => {
                let content_type = content_type(&path);
                (
                    StatusCode::OK,
                    [
                        (header::CONTENT_TYPE, HeaderValue::from_static(content_type)),
                        (header::CACHE_CONTROL, HeaderValue::from_static("no-cache")),
                        (
                            header::X_CONTENT_TYPE_OPTIONS,
                            HeaderValue::from_static("nosniff"),
                        ),
                    ],
                    bytes,
                )
                    .into_response()
            }
            Err(_) => not_found(),
        }
    }
}

/// The segments of a request path, with the leading slash removed and each segment percent-decoded. None when a
/// segment is `.` or `..`, empty in the middle, holds a backslash or NUL, or is not valid UTF-8 once decoded.
fn segments_of(request_path: &str) -> Option<Vec<String>> {
    let trimmed = request_path.strip_prefix('/')?;
    if trimmed.is_empty() {
        return Some(Vec::new());
    }
    // One trailing slash names the same page: `/jobs/12/` is `/jobs/12`. It is removed before decoding, so `%2F` stays.
    let decoded = percent_decode(trimmed.strip_suffix('/').unwrap_or(trimmed))?;
    let mut segments = Vec::new();
    for segment in decoded.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return None;
        }
        if segment.contains(['\\', '\0']) {
            return None;
        }
        if Path::new(segment)
            .components()
            .any(|part| !matches!(part, Component::Normal(_)))
        {
            return None;
        }
        segments.push(segment.to_string());
    }
    Some(segments)
}

/// Decodes `%XX` escapes. A malformed escape, or bytes that are not UTF-8 once decoded, is None.
fn percent_decode(text: &str) -> Option<String> {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            let high = bytes.get(index + 1).and_then(|byte| hex_value(*byte))?;
            let low = bytes.get(index + 2).and_then(|byte| hex_value(*byte))?;
            out.push(high * 16 + low);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// The content type of a file, from its extension. An unknown extension is sent as bytes, never as a page.
fn content_type(path: &Path) -> &'static str {
    match path
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
        .as_deref()
    {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "map") => "application/json",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("ico") => "image/x-icon",
        Some("webp") => "image/webp",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("txt") => "text/plain; charset=utf-8",
        Some("webmanifest") => "application/manifest+json",
        _ => "application/octet-stream",
    }
}

/// A plain 404 for a file that is not there.
pub fn not_found() -> Response {
    (
        StatusCode::NOT_FOUND,
        [(header::X_CONTENT_TYPE_OPTIONS, "nosniff")],
        "Not found",
    )
        .into_response()
}
