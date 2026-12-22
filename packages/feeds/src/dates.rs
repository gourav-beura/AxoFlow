//! Posting dates, as epoch milliseconds (the core's `posted_at`).

use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

const DAY_MS: f64 = 86_400_000.0;

/// An RFC 3339 date with its offset, as Greenhouse and Ashby send them. A date that cannot be read gives none.
pub(crate) fn from_rfc3339(text: &str) -> Option<f64> {
    let time = OffsetDateTime::parse(text.trim(), &Rfc3339).ok()?;
    Some((time.unix_timestamp_nanos() / 1_000_000) as f64)
}

/// Workday's `postedOn` in words, counted back from `now_ms`. Only the four forms the feed sends are read; any
/// other wording gives none. "30+ days" counts as 30, the least it can mean.
pub(crate) fn workday_posted(text: &str, now_ms: f64) -> Option<f64> {
    let days = match text.trim() {
        "Posted Today" => 0.0,
        "Posted Yesterday" => 1.0,
        "Posted 7 Days Ago" => 7.0,
        "Posted 30+ Days Ago" => 30.0,
        _ => return None,
    };
    Some(now_ms - days * DAY_MS)
}
