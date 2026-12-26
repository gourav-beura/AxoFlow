//! AC4 and AC5: Workday pages, and the dates it writes in words.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use axoflow_feeds::{FeedError, Platform};
use serde_json::Value;
use support::{DAY_MS, NOW, Reply, Server, read_from};

const BOARD: &str = "acme.wd5.myworkdayjobs.com/Careers";

/// A page of `count` postings starting at `start`. The first page carries `total`; later pages do not.
fn page(start: usize, count: usize, total: Option<usize>) -> String {
    let postings: Vec<String> = (start..start + count)
        .map(|index| {
            format!(
                r#"{{"title":"Role {index}","externalPath":"/job/Remote/Role-{index}_R-{index}","locationsText":"{}","postedOn":"Posted Today"}}"#,
                if index % 2 == 0 { "Remote" } else { "3 Locations" }
            )
        })
        .collect();
    let total = total
        .map(|t| format!(r#""total":{t},"#))
        .unwrap_or_default();
    format!(r#"{{{total}"jobPostings":[{}]}}"#, postings.join(","))
}

/// The offset a request asked for, read from its JSON body.
fn offset_of(body: &str) -> u64 {
    let value: Value = serde_json::from_str(body).expect("request body is JSON");
    value["offset"].as_u64().expect("offset")
}

#[test]
fn reads_every_page_until_a_short_one() {
    let server = Server::start(|request| {
        let offset = offset_of(&request.body);
        let total = Some(45);
        let body = match offset {
            0 => page(0, 20, total),
            20 => page(20, 20, None),
            _ => page(40, 5, None),
        };
        Reply::json(200, &body)
    });
    let feed = read_from(&server.origin, Platform::Workday, BOARD).expect("feed reads");

    let requests = server.requests();
    assert_eq!(requests.len(), 3, "one request per page");
    for request in &requests {
        assert_eq!(request.method, "POST");
        assert_eq!(request.target, "/wday/cxs/acme/Careers/jobs");
        let body: Value = serde_json::from_str(&request.body).expect("JSON body");
        assert_eq!(body["limit"], 20);
    }
    let offsets: Vec<u64> = requests
        .iter()
        .map(|request| offset_of(&request.body))
        .collect();
    assert_eq!(offsets, vec![0, 20, 40]);

    assert_eq!(feed.postings.len(), 45);
    assert!(!feed.truncated);
    let first = &feed.postings[0];
    assert_eq!(first.title, "Role 0");
    assert_eq!(first.company, "acme");
    assert_eq!(
        first.url,
        "https://acme.wd5.myworkdayjobs.com/Careers/job/Remote/Role-0_R-0"
    );
    assert_eq!(first.location.as_deref(), Some("Remote"));
    assert_eq!(first.description, None, "the list holds no description");
    assert_eq!(
        first.posted_at,
        Some(NOW),
        "Posted Today is the time passed in"
    );
}

#[test]
fn a_location_that_is_only_a_count_gives_the_links_place_without_details() {
    let server = Server::start(|_| Reply::json(200, &page(0, 2, Some(2))));
    let feed = read_from(&server.origin, Platform::Workday, BOARD).expect("feed reads");
    assert_eq!(feed.postings[0].location.as_deref(), Some("Remote"));
    assert_eq!(
        feed.postings[1].location.as_deref(),
        Some("Remote"),
        "\"3 Locations\" says how many, not where"
    );
    assert_eq!(server.requests().len(), 1, "no details were wanted");
}

#[test]
fn later_pages_are_read_when_the_total_is_zero_or_missing() {
    let server = Server::start(|request| {
        let body = match offset_of(&request.body) {
            0 => page(0, 20, Some(0)),
            20 => page(20, 20, None),
            _ => page(40, 5, None),
        };
        Reply::json(200, &body)
    });
    let feed = read_from(&server.origin, Platform::Workday, BOARD).expect("feed reads");
    assert_eq!(
        feed.postings.len(),
        45,
        "a total of 0 does not end the read after the first page"
    );
}

#[test]
fn stops_at_one_hundred_pages_and_says_the_list_may_be_incomplete() {
    let server = Server::start(|request| {
        let offset = offset_of(&request.body);
        Reply::json(200, &page(offset as usize, 20, Some(1_000_000)))
    });
    let feed = read_from(&server.origin, Platform::Workday, BOARD).expect("feed reads");
    assert_eq!(server.requests().len(), 100);
    assert_eq!(feed.postings.len(), 2000);
    assert!(
        feed.truncated,
        "a read cut at the page limit is reported, not presented as complete"
    );
}

#[test]
fn dates_in_words_count_back_from_the_time_passed_in() {
    let body = r#"{"jobPostings":[
      {"title":"A","externalPath":"/job/a","postedOn":"Posted Today"},
      {"title":"B","externalPath":"/job/b","postedOn":"Posted Yesterday"},
      {"title":"C","externalPath":"/job/c","postedOn":"Posted 7 Days Ago"},
      {"title":"D","externalPath":"/job/d","postedOn":"Posted 30+ Days Ago"},
      {"title":"E","externalPath":"/job/e","postedOn":"Posted 3 Days Ago"},
      {"title":"F","externalPath":"/job/f"},
      {"title":"G","externalPath":"/job/g","postedOn":"Posted 12 Days Ago"},
      {"title":"H","externalPath":"/job/h","postedOn":"Posted Last Week"}
    ]}"#;
    let server = Server::start(move |_| Reply::json(200, body));
    let feed = read_from(&server.origin, Platform::Workday, BOARD).expect("feed reads");
    let dates: Vec<Option<f64>> = feed.postings.iter().map(|job| job.posted_at).collect();
    assert_eq!(
        dates,
        vec![
            Some(NOW),
            Some(NOW - DAY_MS),
            Some(NOW - 7.0 * DAY_MS),
            Some(NOW - 30.0 * DAY_MS),
            Some(NOW - 3.0 * DAY_MS),
            None,
            Some(NOW - 12.0 * DAY_MS),
            None,
        ]
    );
}

#[test]
fn a_posting_without_a_path_or_a_title_is_skipped_and_counted() {
    let body = r#"{"jobPostings":[
      {"title":"Kept","externalPath":"/job/k"},
      {"title":"No path"},
      {"externalPath":"/job/no-title"}
    ]}"#;
    let server = Server::start(move |_| Reply::json(200, body));
    let feed = read_from(&server.origin, Platform::Workday, BOARD).expect("feed reads");
    assert_eq!(feed.postings.len(), 1);
    assert_eq!(feed.skipped, 2);
}

#[test]
fn a_later_page_that_fails_fails_the_whole_read() {
    let server = Server::start(|request| match offset_of(&request.body) {
        0 => Reply::json(200, &page(0, 20, Some(45))),
        _ => Reply::json(500, "oops"),
    });
    let error = read_from(&server.origin, Platform::Workday, BOARD)
        .expect_err("a failed page is an error, not a partial list");
    assert!(
        matches!(error, FeedError::Status { status: 500, .. }),
        "{error:?}"
    );
}

#[test]
fn the_first_pages_total_ends_the_read_and_no_further_page_is_asked_for() {
    // The first page says there are 20 postings in all. A second page would hold 3 more, so asking for it would
    // show as 23 postings and two requests.
    let server = Server::start(|request| match offset_of(&request.body) {
        0 => Reply::json(200, &page(0, 20, Some(20))),
        _ => Reply::json(200, &page(20, 3, None)),
    });
    let feed = read_from(&server.origin, Platform::Workday, BOARD).expect("feed reads");
    assert_eq!(
        server.requests().len(),
        1,
        "the first page's total ends the read"
    );
    assert_eq!(feed.postings.len(), 20);
    assert!(!feed.truncated);
}

#[test]
fn a_zero_total_on_a_later_page_does_not_end_a_read_with_a_real_total() {
    let server = Server::start(|request| match offset_of(&request.body) {
        0 => Reply::json(200, &page(0, 20, Some(45))),
        20 => Reply::json(200, &page(20, 20, Some(0))),
        _ => Reply::json(200, &page(40, 5, Some(0))),
    });
    let feed = read_from(&server.origin, Platform::Workday, BOARD).expect("feed reads");
    assert_eq!(
        feed.postings.len(),
        45,
        "only the first page's total counts"
    );
    assert_eq!(server.requests().len(), 3);
}
