//! AC3: Ashby. An object with a `jobs` array.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use axoflow_feeds::Platform;
use support::{Reply, Server, read_from};

const BODY: &str = r#"{"jobs":[
  {"id":"x1","title":"Software Engineer","location":"Remote","jobUrl":"https://jobs.ashbyhq.com/acme/x1",
   "descriptionPlain":"Ship features.","publishedAt":"2026-12-10T14:22:31.123+00:00","secondaryLocations":[]},
  {"id":"x2","title":"Recruiter","location":"","jobUrl":"","descriptionPlain":null,"publishedAt":null}
]}"#;

#[test]
fn reads_each_posting_with_the_ashby_fields() {
    let server = Server::start(|_| Reply::json(200, BODY));
    let feed = read_from(&server.origin, Platform::Ashby, "acme").expect("feed reads");

    assert_eq!(server.requests()[0].target, "/posting-api/job-board/acme");
    assert_eq!(feed.skipped, 1, "a posting with no URL is skipped");
    let first = &feed.postings[0];
    assert_eq!(first.title, "Software Engineer");
    assert_eq!(first.company, "acme");
    assert_eq!(first.url, "https://jobs.ashbyhq.com/acme/x1");
    assert_eq!(first.location.as_deref(), Some("Remote"));
    assert_eq!(first.description.as_deref(), Some("Ship features."));
    assert_eq!(first.posted_at, Some(1_796_912_551_123.0));
}

#[test]
fn an_empty_location_becomes_none() {
    let server = Server::start(|_| {
        Reply::json(
            200,
            r#"{"jobs":[{"title":"A","jobUrl":"https://x","location":""}]}"#,
        )
    });
    let feed = read_from(&server.origin, Platform::Ashby, "acme").expect("feed reads");
    assert_eq!(feed.postings[0].location, None);
}
