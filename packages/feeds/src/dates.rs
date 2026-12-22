//! Posting dates, as epoch milliseconds (the core's `posted_at`).

use time::OffsetDateTime;
use time::format_description::well_known::Rfc3339;

const DAY_MS: f64 = 86_400_000.0;

/// An RFC 3339 date with its offset, as Greenhouse and Ashby send them. A date that cannot be read gives none.
pub(crate) fn from_rfc3339(text: &str) -> Option<f64> {
    let time = OffsetDateTime::parse(text.trim(), &Rfc3339).ok()?;
    Some((time.unix_timestamp_nanos() / 1_000_000) as f64)
}

/// Workday's `postedOn` in words, counted back from `now_ms`: "Posted Today", "Posted Yesterday", and "Posted N Days
/// Ago" for any whole N. "Posted N+ Days Ago" counts as N, the least it can mean. Any other wording gives none, so a
/// job of unknown age is not given one.
pub(crate) fn workday_posted(text: &str, now_ms: f64) -> Option<f64> {
    let days = match text.trim() {
        "Posted Today" => 0.0,
        "Posted Yesterday" => 1.0,
        words => {
            let (count, unit) = words.strip_prefix("Posted ")?.split_once(' ')?;
            if !matches!(unit, "Days Ago" | "Day Ago") {
                return None;
            }
            let count = count.strip_suffix('+').unwrap_or(count);
            if count.is_empty() || !count.bytes().all(|b| b.is_ascii_digit()) {
                return None;
            }
            f64::from(count.parse::<u32>().ok()?)
        }
    };
    Some(now_ms - days * DAY_MS)
}
