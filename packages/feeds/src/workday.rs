//! Workday: `POST https://{host}/wday/cxs/{tenant}/{site}/jobs`, a page at a time. The list has no description, and
//! a location of "N Locations" says only how many there are. So the details of each posting the caller wants are read
//! too (`GET https://{host}/wday/cxs/{tenant}/{site}{externalPath}`): they hold the description and every location.
//! Without them, a posting whose list states no location takes the place its link names.

use std::collections::BTreeSet;
use std::thread;
use std::time::Duration;

use axoflow_pipeline::{Job, states_no_place};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::dates;
use crate::error::FeedError;
use crate::feed::{Collect, Feed, usable};
use crate::http::Client;
use crate::platform::{Platform, Workday, decode, encode, workday as parse_board};

/// Postings per page, as Workday's own career sites ask for them.
const PAGE_SIZE: usize = 20;
/// The most pages read: 2,000 postings. A server that repeats a page cannot make the read loop forever.
const PAGE_LIMIT: usize = 100;
/// The most postings of one site whose details are read in one pull.
const DETAIL_LIMIT: usize = 200;
/// The failed detail reads in a row, other than the ones that stop at once, that end a site's detail reads.
const FAILURE_LIMIT: usize = 3;
/// The most one detail reply may hold: 1 MiB. Up to `DETAIL_LIMIT` of them are kept for each of several sites at once.
const DETAIL_BODY: u64 = 1024 * 1024;
/// The most characters kept of a description, which is all the database takes,
const DESCRIPTION_CHARS: usize = 200_000;
/// of one place,
const PLACE_CHARS: usize = 500;
/// and of all the places of a posting together.
const LOCATION_CHARS: usize = 20_000;
/// The wait between two requests to one board.
const PAGE_PAUSE: Duration = Duration::from_millis(250);

/// What the list says about one posting, with the path its details are read from.
struct Listed {
    job: Job,
    path: String,
}

#[derive(Deserialize)]
struct Detail {
    #[serde(rename = "jobPostingInfo")]
    info: Info,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Info {
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    location: Option<String>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    additional_locations: Option<Vec<Value>>,
    #[serde(default, deserialize_with = "crate::feed::lenient")]
    job_description: Option<String>,
}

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

pub(crate) fn read(
    client: &Client,
    board: &str,
    now_ms: f64,
    wants: &dyn Fn(&Job) -> bool,
) -> Result<Feed, FeedError> {
    let target = parse_board(board)?;
    let path = format!(
        "/wday/cxs/{}/{}/jobs",
        encode(&target.tenant),
        encode(&target.site)
    );
    let default_origin = format!("https://{}", target.host);
    let mut listed = Vec::new();
    let mut total: Option<u64> = None;
    let mut fetched = 0usize;
    let mut truncated = true;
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
            listed.push(Posting::deserialize(item).ok().and_then(|posting| {
                posting.into_listed(&target.tenant, &target.host, &target.site, now_ms)
            }));
        }
        fetched += PAGE_SIZE;
        if count < PAGE_SIZE || total.is_some_and(|total| fetched as u64 >= total) {
            truncated = false;
            break;
        }
    }

    let mut details = Details {
        client,
        board,
        target: &target,
        sent: 0,
        failures: 0,
        stopped: false,
    };
    let mut collect = Collect::default();
    for posting in listed {
        collect.push(posting.map(|Listed { mut job, path }| {
            if wants(&job) {
                details.fill(&mut job, &path);
            }
            if job.location.is_none() {
                job.location = place_in_link(&path);
            }
            job
        }));
    }
    Ok(collect.finish(truncated))
}

/// The detail reads of one site in one pull. A read that fails leaves its posting as the list gave it: the list was
/// read in full, so the board's read does not fail.
struct Details<'a> {
    client: &'a Client,
    board: &'a str,
    target: &'a Workday,
    sent: usize,
    /// Failed reads in a row.
    failures: usize,
    stopped: bool,
}

impl Details<'_> {
    /// Puts the description and every location of the posting's details into `job`, when they can be read.
    fn fill(&mut self, job: &mut Job, path: &str) {
        if self.stopped || self.sent >= DETAIL_LIMIT || !is_detail_path(path) {
            return;
        }
        self.sent += 1;
        match self.read(path) {
            Ok(info) => {
                self.failures = 0;
                if let Some(location) = info.places() {
                    job.location = Some(location);
                }
                job.description = usable(info.job_description)
                    .map(|text| text.chars().take(DESCRIPTION_CHARS).collect());
            }
            Err(
                FeedError::Status { status: 429, .. }
                | FeedError::Timeout { .. }
                | FeedError::Unreachable { .. },
            ) => self.stopped = true,
            Err(_) => {
                self.failures += 1;
                self.stopped = self.failures >= FAILURE_LIMIT;
            }
        }
    }

    fn read(&self, path: &str) -> Result<Info, FeedError> {
        thread::sleep(page_pause(1, self.client.is_test_origin()));
        let address = format!(
            "/wday/cxs/{}/{}{}",
            encode(&self.target.tenant),
            encode(&self.target.site),
            encode_path(path)
        );
        let default_origin = format!("https://{}", self.target.host);
        let text = self.client.get_within(
            DETAIL_BODY,
            Platform::Workday,
            self.board,
            &default_origin,
            &address,
        )?;
        serde_json::from_str::<Detail>(&text)
            .map(|detail| detail.info)
            .map_err(|_| unexpected(self.board))
    }
}

impl Info {
    /// The main location and then the others, each once. None when the details name no place.
    fn places(&self) -> Option<String> {
        let others = self
            .additional_locations
            .iter()
            .flatten()
            .filter_map(Value::as_str);
        let mut seen = BTreeSet::new();
        let mut joined = String::new();
        let mut length = 0;
        for place in self.location.as_deref().into_iter().chain(others) {
            let place: String = place.trim().chars().take(PLACE_CHARS).collect();
            if states_no_place(&place) || seen.contains(&place) {
                continue;
            }
            let join = if joined.is_empty() { "" } else { " · " };
            length += join.chars().count() + place.chars().count();
            if length > LOCATION_CHARS {
                break;
            }
            joined.push_str(join);
            joined.push_str(&place);
            seen.insert(place);
        }
        (!joined.is_empty()).then_some(joined)
    }
}

/// A path a detail address may be built from: it stays under `/job/` on the board's own host.
fn is_detail_path(path: &str) -> bool {
    path.starts_with("/job/")
        && !path
            .chars()
            .any(|c| matches!(c, '?' | '#' | '\\' | ' ') || c.is_control())
        && !path
            .split('/')
            .any(|part| decode(part).is_none_or(|part| part == ".." || part.contains('/')))
}

/// Percent-encodes what a URL path cannot hold, such as a letter with an accent. What the board encoded stays.
fn encode_path(path: &str) -> String {
    let mut out = String::with_capacity(path.len());
    for byte in path.bytes() {
        if byte.is_ascii_alphanumeric() || b"-._~!$&'()*+,;=:@/%".contains(&byte) {
            out.push(char::from(byte));
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

/// The place a posting's link names: the part after `/job/`, when another part follows it. `/job/US-CA-Santa-Clara/X`
/// gives "US CA Santa Clara".
fn place_in_link(path: &str) -> Option<String> {
    let (place, _) = path.strip_prefix("/job/")?.split_once('/')?;
    let words: String = decode(place)?.replace(['-', '_'], " ");
    let place = words.split_whitespace().collect::<Vec<_>>().join(" ");
    (!states_no_place(&place)).then_some(place)
}

impl Posting {
    fn into_listed(self, tenant: &str, host: &str, site: &str, now_ms: f64) -> Option<Listed> {
        let external_path = usable(self.external_path)?;
        let separator = if external_path.starts_with('/') {
            ""
        } else {
            "/"
        };
        let url = format!("https://{host}/{}{separator}{external_path}", encode(site));
        let job = Job {
            title: usable(self.title)?,
            requisition_id: requisition_id(&external_path),
            company: tenant.to_string(),
            url,
            location: usable(self.locations_text)
                .filter(|text| !is_location_count(text) && !states_no_place(text)),
            description: None,
            posted_at: self
                .posted_on
                .as_deref()
                .and_then(|text| dates::workday_posted(text, now_ms)),
            ..Job::default()
        };
        Some(Listed {
            job,
            path: external_path,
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
