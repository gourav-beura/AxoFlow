//! AC1: Greenhouse. The board's reply becomes postings with the right fields.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use axoflow_feeds::Platform;
use support::{Reply, Server, read_from};

const BODY: &str = r#"{"jobs":[
  {"id":1,"title":"Backend Engineer","absolute_url":"https://boards.greenhouse.io/acme/jobs/1",
   "location":{"name":"Remote, US"},"content":"&lt;p&gt;Build APIs&lt;/p&gt;",
   "first_published":"2026-12-01T10:00:00-05:00","updated_at":"2026-12-02T00:00:00Z","extra":true},
  {"id":2,"title":"  ","absolute_url":"https://boards.greenhouse.io/acme/jobs/2","location":null,
   "content":null,"first_published":"not a date"},
  {"id":3,"title":"Data Engineer","absolute_url":"https://boards.greenhouse.io/acme/jobs/3",
   "location":null,"content":null,"first_published":null}
],"meta":{"total":3}}"#;

#[test]
fn reads_each_posting_into_a_job_and_counts_the_unusable_ones() {
    let server = Server::start(|_| Reply::json(200, BODY));
    let feed = read_from(&server.origin, Platform::Greenhouse, "acme").expect("feed reads");

    let requests = server.requests();
    assert_eq!(requests.len(), 1);
    assert_eq!(requests[0].method, "GET");
    assert_eq!(requests[0].target, "/v1/boards/acme/jobs?content=true");

    assert_eq!(feed.skipped, 1, "the posting with a blank title is skipped");
    assert_eq!(feed.postings.len(), 2);
    let first = &feed.postings[0];
    assert_eq!(first.title, "Backend Engineer");
    assert_eq!(first.company, "acme");
    assert_eq!(first.url, "https://boards.greenhouse.io/acme/jobs/1");
    assert_eq!(first.location.as_deref(), Some("Remote, US"));
    assert_eq!(
        first.description.as_deref(),
        Some("&lt;p&gt;Build APIs&lt;/p&gt;")
    );
    assert_eq!(
        first.posted_at,
        Some(1_796_137_200_000.0),
        "2026-12-01T15:00:00Z in epoch milliseconds"
    );
    assert!(!feed.truncated);
}

#[test]
fn missing_and_null_fields_become_none_and_an_unreadable_date_too() {
    let server = Server::start(|_| Reply::json(200, BODY));
    let feed = read_from(&server.origin, Platform::Greenhouse, "acme").expect("feed reads");
    let third = &feed.postings[1];
    assert_eq!(third.title, "Data Engineer");
    assert_eq!(third.location, None);
    assert_eq!(third.description, None);
    assert_eq!(third.posted_at, None);
}

#[test]
fn an_empty_board_is_a_valid_result() {
    let server = Server::start(|_| Reply::json(200, r#"{"jobs":[]}"#));
    let feed = read_from(&server.origin, Platform::Greenhouse, "acme").expect("feed reads");
    assert!(feed.postings.is_empty());
    assert_eq!(feed.skipped, 0);
}

#[test]
fn a_board_name_with_a_space_is_encoded_once() {
    let server = Server::start(|_| Reply::json(200, r#"{"jobs":[]}"#));
    read_from(&server.origin, Platform::Greenhouse, "edison%20scientific").expect("feed reads");
    read_from(&server.origin, Platform::Greenhouse, "edison scientific").expect("feed reads");
    let targets: Vec<String> = server
        .requests()
        .into_iter()
        .map(|request| request.target)
        .collect();
    assert_eq!(
        targets,
        vec![
            "/v1/boards/edison%20scientific/jobs?content=true".to_string(),
            "/v1/boards/edison%20scientific/jobs?content=true".to_string(),
        ]
    );
}

const NAMED: &str = r#"{"jobs":[
  {"id":1,"title":"Engineer","absolute_url":"https://boards.greenhouse.io/adaptivesecurity/jobs/1",
   "company_name":"Adaptive Security"},
  {"id":2,"title":"Designer","absolute_url":"https://boards.greenhouse.io/adaptivesecurity/jobs/2",
   "company_name":"   "},
  {"id":3,"title":"Analyst","absolute_url":"https://boards.greenhouse.io/adaptivesecurity/jobs/3",
   "company_name":42},
  {"id":4,"title":"Writer","absolute_url":"https://boards.greenhouse.io/adaptivesecurity/jobs/4",
   "company_name":"Long"}
],"meta":{"total":4}}"#;

#[test]
fn a_sent_company_name_is_kept_beside_the_board_name() {
    let long = "x".repeat(201);
    let body = NAMED.replace("\"Long\"", &format!("\"{long}\""));
    let server = Server::start(move |_| Reply::json(200, &body));
    let feed =
        read_from(&server.origin, Platform::Greenhouse, "adaptivesecurity").expect("feed reads");

    assert_eq!(server.requests().len(), 1, "the same one request as before");
    let names: Vec<Option<&str>> = feed
        .postings
        .iter()
        .map(|job| job.company_name.as_deref())
        .collect();
    assert_eq!(names, vec![Some("Adaptive Security"), None, None, None]);
    assert!(
        feed.postings
            .iter()
            .all(|job| job.company == "adaptivesecurity")
    );
}
