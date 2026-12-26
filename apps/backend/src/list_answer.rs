//! What `GET /api/jobs` puts on its answer besides the list: the tag that says which list it is, and how long each
//! server step took (docs/adr/0059-faster-job-list.md).

use std::time::{Duration, Instant};

use axum::http::{HeaderMap, HeaderName, HeaderValue, header};
use axum::response::Response;
use sha2::{Digest, Sha256};

/// Put in front of what a tag is made from, so that it is no hash that anything else holds.
const TAG_LABEL: &[u8] = b"axoflow-job-list-v1:";

/// The weak tag of one account's list: the same for the compressed and the plain body. The account's ID, which has a
/// fixed width, keeps two accounts with equal lists apart.
pub(crate) fn tag(account_id: i64, body: &str) -> String {
    let hex: String = Sha256::new()
        .chain_update(TAG_LABEL)
        .chain_update(account_id.to_be_bytes())
        .chain_update(body.as_bytes())
        .finalize()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    format!("W/\"{hex}\"")
}

/// Whether `If-None-Match` names this tag, compared as RFC 9110 compares it there: weak or strong. `*` names no list.
pub(crate) fn names(headers: &HeaderMap, tag: &str) -> bool {
    fn opaque(tag: &str) -> &str {
        tag.strip_prefix("W/").unwrap_or(tag)
    }
    headers
        .get_all(header::IF_NONE_MATCH)
        .iter()
        .filter_map(|value| value.to_str().ok())
        .flat_map(|value| value.split(','))
        .any(|given| opaque(given.trim()) == opaque(tag))
}

/// How long each step of one answer took, under fixed names.
#[derive(Debug)]
pub(crate) struct Steps {
    started: Instant,
    last: Instant,
    taken: Vec<(&'static str, Duration)>,
}

impl Steps {
    pub(crate) fn start() -> Steps {
        let now = Instant::now();
        Steps {
            started: now,
            last: now,
            taken: Vec::new(),
        }
    }

    /// Ends the step that began when the one before it ended.
    pub(crate) fn done(&mut self, name: &'static str) {
        let now = Instant::now();
        self.taken.push((name, now - self.last));
        self.last = now;
    }

    /// The `Server-Timing` value: each step and the total so far, in milliseconds.
    fn server_timing(&self) -> String {
        self.taken
            .iter()
            .copied()
            .chain([("total", self.started.elapsed())])
            .map(|(name, taken)| format!("{name};dur={:.3}", taken.as_secs_f64() * 1000.0))
            .collect::<Vec<_>>()
            .join(", ")
    }
}

/// Adds the tag and the timing to a 200 or a 304.
pub(crate) fn mark(response: &mut Response, tag: &str, steps: &Steps) {
    let values = [
        (header::ETAG, tag.to_string()),
        (
            HeaderName::from_static("server-timing"),
            steps.server_timing(),
        ),
    ];
    for (name, text) in values {
        // Both are ASCII without control characters, so neither is refused.
        if let Ok(value) = HeaderValue::from_str(&text) {
            response.headers_mut().insert(name, value);
        }
    }
}
