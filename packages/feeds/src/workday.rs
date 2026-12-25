//! Workday: `POST https://{host}/wday/cxs/{tenant}/{site}/jobs`, a page at a time. The list has no description, and
//! a location of "N Locations" says only how many there are, so it gives none.

use std::thread;
use std::time::Duration;

use axoflow_pipeline::Job;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::dates;
use crate::error::FeedError;
use crate::feed::{Collect, Feed, usable};
use crate::http::Client;
use crate::platform::{Platform, encode, workday as parse_board};

/// Postings per page, as Workday's own career sites ask for them.
const PAGE_SIZE: usize = 20;
/// The most pages read: 2,000 postings. A server that repeats a page cannot make the read loop forever.
const PAGE_LIMIT: usize = 100;
/// The wait between two pages of one board.
const PAGE_PAUSE: Duration = Duration::from_millis(250);

/// The wait before a page, so that one company is not asked too fast. None before the first page, and none against a
/// test server.
fn page_pause(page_number: usize, test_origin: bool) -> Duration {
    if page_number == 0 || test_origin {
        Duration::ZERO
    } else {
        PAGE_PAUSE
    }
}

#[derive(Deserialize)]
struct Page {
    /// Read from the first page only. A later page's total is ignored.
    total: Option<Value>,
    #[serde(rename = "jobPostings")]
    job_postings: Vec<Value>,
}

/// A field of the wrong type reads as none (see `feed::lenient`), so it does not fail the posting.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Posting {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    title: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    external_path: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    locations_text: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    posted_on: Option<String>,
}

pub(crate) fn read(client: &Client, board: &str, now_ms: f64) -> Result<Feed, FeedError> {
    let target = parse_board(board)?;
    let path = format!(
        "/wday/cxs/{}/{}/jobs",
        encode(&target.tenant),
        encode(&target.site)
    );
    let default_origin = format!("https://{}", target.host);
    let mut collect = Collect::default();
    let mut total: Option<u64> = None;
    let mut fetched = 0usize;
    for page_number in 0..PAGE_LIMIT {
        thread::sleep(page_pause(page_number, client.is_test_origin()));
        let body =
            json!({ "appliedFacets": {}, "limit": PAGE_SIZE, "offset": fetched, "searchText": "" })
                .to_string();
        let text = client.post_json(Platform::Workday, board, &default_origin, &path, &body)?;
        let page: Page = serde_json::from_str(&text).map_err(|_| unexpected(board))?;
        if page_number == 0 {
            total = page
                .total
                .as_ref()
                .and_then(Value::as_u64)
                .filter(|total| *total > 0);
        }
        let count = page.job_postings.len();
        for item in &page.job_postings {
            let job = Posting::deserialize(item).ok().and_then(|posting| {
                posting.into_job(&target.tenant, &target.host, &target.site, now_ms)
            });
            collect.push(job);
        }
        fetched += PAGE_SIZE;
        if count < PAGE_SIZE {
            return Ok(collect.finish(false));
        }
        if total.is_some_and(|total| fetched as u64 >= total) {
            return Ok(collect.finish(false));
        }
    }
    Ok(collect.finish(true))
}

impl Posting {
    fn into_job(self, tenant: &str, host: &str, site: &str, now_ms: f64) -> Option<Job> {
        let external_path = usable(self.external_path)?;
        let separator = if external_path.starts_with('/') {
            ""
        } else {
            "/"
        };
        let url = format!("https://{host}/{}{separator}{external_path}", encode(site));
        Some(Job {
            title: usable(self.title)?,
            requisition_id: requisition_id(&external_path),
            company: tenant.to_string(),
            url,
            location: usable(self.locations_text).filter(|text| !is_location_count(text)),
            description: None,
            posted_at: self
                .posted_on
                .as_deref()
                .and_then(|text| dates::workday_posted(text, now_ms)),
            ..Job::default()
        })
    }
}

/// The part after the last `_` of the posting's path, when it has a digit: `R-12345` in `/job/Austin/Engineer_R-12345`.
fn requisition_id(path: &str) -> Option<String> {
    let (_, id) = path.rsplit_once('_')?;
    (id.bytes().any(|byte| byte.is_ascii_digit()) && !id.contains('/')).then(|| id.to_string())
}

/// "3 Locations" or "1 Location": a count, not a place.
fn is_location_count(text: &str) -> bool {
    let mut words = text.split_whitespace();
    match (words.next(), words.next(), words.next()) {
        (Some(count), Some(word), None) => {
            !count.is_empty()
                && count.bytes().all(|b| b.is_ascii_digit())
                && (word.eq_ignore_ascii_case("locations") || word.eq_ignore_ascii_case("location"))
        }
        _ => false,
    }
}

fn unexpected(board: &str) -> FeedError {
    FeedError::Unexpected {
        platform: Platform::Workday,
        board: board.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::page_pause;

    #[test]
    fn pages_after_the_first_wait_a_quarter_second_except_against_a_test_server() {
        assert_eq!(page_pause(0, false), Duration::ZERO);
        assert_eq!(page_pause(1, false), Duration::from_millis(250));
        assert_eq!(page_pause(1, true), Duration::ZERO);
    }
}
