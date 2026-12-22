//! What a feed read returns, and the entry points that pick the platform.

use std::time::Duration;

use axoflow_pipeline::Job;

use crate::error::FeedError;
use crate::http::Client;
use crate::platform::Platform;
use crate::{ashby, greenhouse, lever, workday};

/// The time limit for one feed read, as the command has always had.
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
/// "Posted 7 Days Ago" into a date.
pub fn read_feed(platform: Platform, board: &str, now_ms: f64) -> Result<Feed, FeedError> {
    read_feed_at(None, TIMEOUT, platform, board, now_ms)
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
) -> Result<Feed, FeedError> {
    let client = Client::new(origin, timeout);
    match platform {
        Platform::Greenhouse => greenhouse::read(&client, board, now_ms),
        Platform::Lever => lever::read(&client, board),
        Platform::Ashby => ashby::read(&client, board),
        Platform::Workday => workday::read(&client, board, now_ms),
    }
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
