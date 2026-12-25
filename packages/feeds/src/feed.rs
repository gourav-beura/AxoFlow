//! What a feed read returns, and the entry points that pick the platform.

use std::time::Duration;

use axoflow_pipeline::Job;
use serde::Deserialize;

use crate::error::FeedError;
use crate::http::Client;
use crate::platform::Platform;
use crate::{ashby, greenhouse, lever, workday};

/// The time limit for one request, as the command has always had. A Workday read makes one request per page, so a
/// whole read can take longer than this.
pub(crate) const TIMEOUT: Duration = Duration::from_secs(60);

/// The postings of one board, and what was left out.
#[derive(Debug, Clone)]
pub struct Feed {
    /// Postings with a usable title and URL, in the order the board sent them.
    pub postings: Vec<Job>,
    /// Postings without a usable title or URL, counted and left out.
    pub skipped: usize,
    /// True when Workday's paging stopped at its page limit, so the list may be incomplete.
    pub truncated: bool,
}

/// Reads the feed of `board` on `platform`. `now_ms` is the time as epoch milliseconds; it turns Workday's
/// "Posted 7 Days Ago" into a date. `wants` says whether a posting is worth one more request for its details; only
/// Workday's list leaves something out, so only that reader asks it. It is given a location only when the list states
/// one.
pub fn read_feed(
    platform: Platform,
    board: &str,
    now_ms: f64,
    wants: &dyn Fn(&Job) -> bool,
) -> Result<Feed, FeedError> {
    read_feed_at(None, TIMEOUT, platform, board, now_ms, wants)
}

/// Reads a feed from `origin` instead of the platform's address, with its own time limit. The tests use this with
/// a local server. `origin` must be HTTPS, or a loopback HTTP address; any other HTTP address is refused. The
/// command does not call it.
pub fn read_feed_at(
    origin: Option<&str>,
    timeout: Duration,
    platform: Platform,
    board: &str,
    now_ms: f64,
    wants: &dyn Fn(&Job) -> bool,
) -> Result<Feed, FeedError> {
    if origin.is_some_and(|origin| !is_secure_origin(origin)) {
        return Err(FeedError::InsecureAddress {
            platform,
            board: board.to_string(),
        });
    }
    let client = Client::new(origin, timeout);
    match platform {
        Platform::Greenhouse => greenhouse::read(&client, board),
        Platform::Lever => lever::read(&client, board),
        Platform::Ashby => ashby::read(&client, board),
        Platform::Workday => workday::read(&client, board, now_ms, wants),
    }
}

/// The note the command prints when postings were left out, or none when nothing was.
pub fn skipped_note(platform: Platform, skipped: usize) -> Option<String> {
    let name = platform.name();
    match skipped {
        0 => None,
        1 => Some(format!(
            "1 {name} posting had no usable title or URL and was skipped."
        )),
        count => Some(format!(
            "{count} {name} postings had no usable title or URL and were skipped."
        )),
    }
}

/// An origin the tests may use: HTTPS, or a loopback HTTP address.
fn is_secure_origin(origin: &str) -> bool {
    origin.starts_with("https://") || crate::http::is_loopback_http(origin)
}

/// Collects postings, counting the ones that cannot be used.
#[derive(Default)]
pub(crate) struct Collect {
    postings: Vec<Job>,
    skipped: usize,
}

impl Collect {
    pub(crate) fn push(&mut self, job: Option<Job>) {
        match job {
            Some(job) => self.postings.push(job),
            None => self.skipped += 1,
        }
    }

    pub(crate) fn finish(self, truncated: bool) -> Feed {
        Feed {
            postings: self.postings,
            skipped: self.skipped,
            truncated,
        }
    }
}

/// A text field that counts only if it has something in it.
pub(crate) fn usable(text: Option<String>) -> Option<String> {
    text.filter(|value| !value.trim().is_empty())
}

/// A link to a posting: `http` or `https`, with no spaces or control characters. Anything else, such as `javascript:`,
/// `file:` or plain text, gives none, so the posting is left out.
pub(crate) fn web_link(text: Option<String>) -> Option<String> {
    usable(text).filter(|link| {
        let lower = link.to_ascii_lowercase();
        (lower.starts_with("https://") || lower.starts_with("http://"))
            && !link.chars().any(|c| c.is_whitespace() || c.is_control())
    })
}

/// An employer's ID as the feed gives it: a text, or a number.
pub(crate) fn id_text(value: Option<serde_json::Value>) -> Option<String> {
    match value? {
        serde_json::Value::String(text) => usable(Some(text)),
        serde_json::Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

/// A field that reads as its type, or as none. A value of another type gives none rather than failing the posting.
pub(crate) fn lenient<'de, D, T>(deserializer: D) -> Result<Option<T>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: serde::Deserialize<'de>,
{
    let value = serde_json::Value::deserialize(deserializer)?;
    Ok(T::deserialize(value).ok())
}
