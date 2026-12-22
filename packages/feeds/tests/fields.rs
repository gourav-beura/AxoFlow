//! A wrong type in an optional field does not drop a posting that has a usable title and URL. A link that is not
//! http or https is treated as no posting. The company is the board name as a person reads it.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use axoflow_feeds::Platform;
use support::{NOW, Reply, Server, read_from};

#[test]
fn a_wrong_type_in_an_optional_greenhouse_field_drops_only_that_field() {
    let body = r#"{"jobs":[{"title":"Engineer","absolute_url":"https://boards.example/acme/1","location":"Remote","content":42,"first_published":1700000000000}]}"#;
    let server = Server::start(move |_| Reply::json(200, body));
    let feed = read_from(&server.origin, Platform::Greenhouse, "acme").expect("feed reads");
    assert_eq!(feed.skipped, 0);
    assert_eq!(feed.postings.len(), 1);
    let job = &feed.postings[0];
    assert_eq!(job.title, "Engineer");
    assert_eq!(job.location, None, "a text location is not an object");
    assert_eq!(job.description, None, "a number is not text");
    assert_eq!(job.posted_at, None, "a number is not a date text");
}

#[test]
fn a_wrong_type_in_an_optional_lever_field_drops_only_that_field() {
    let body = r#"[{"text":"Engineer","hostedUrl":"https://jobs.example/acme/1","categories":{"location":"Remote"},"createdAt":"2026-01-01","descriptionPlain":["x"],"lists":{"text":"x"},"additionalPlain":5}]"#;
    let server = Server::start(move |_| Reply::json(200, body));
    let feed = read_from(&server.origin, Platform::Lever, "acme").expect("feed reads");
    assert_eq!(feed.postings.len(), 1);
    let job = &feed.postings[0];
    assert_eq!(job.title, "Engineer");
    assert_eq!(job.location.as_deref(), Some("Remote"));
    assert_eq!(job.posted_at, None, "a text createdAt is not a number");
    assert_eq!(job.description, None);
}

#[test]
fn a_wrong_type_in_an_optional_ashby_field_drops_only_that_field() {
    let body = r#"{"jobs":[{"title":"Engineer","jobUrl":"https://jobs.example/acme/2","location":{"city":"x"},"descriptionPlain":7,"publishedAt":1700000000000}]}"#;
    let server = Server::start(move |_| Reply::json(200, body));
    let feed = read_from(&server.origin, Platform::Ashby, "acme").expect("feed reads");
    assert_eq!(feed.postings.len(), 1);
    let job = &feed.postings[0];
    assert_eq!(job.title, "Engineer");
    assert_eq!(job.location, None);
    assert_eq!(job.description, None);
    assert_eq!(job.posted_at, None, "a number is not a date text");
}

#[test]
fn a_wrong_type_in_an_optional_workday_field_drops_only_that_field() {
    let body = r#"{"jobPostings":[{"title":"Engineer","externalPath":"/job/x","locationsText":["Remote"],"postedOn":5}]}"#;
    let server = Server::start(move |_| Reply::json(200, body));
    let feed = read_from(
        &server.origin,
        Platform::Workday,
        "acme.wd5.myworkdayjobs.com/Careers",
    )
    .expect("feed reads");
    assert_eq!(feed.postings.len(), 1);
    let job = &feed.postings[0];
    assert_eq!(job.title, "Engineer");
    assert_eq!(job.location, None);
    assert_eq!(job.posted_at, None);
}

#[test]
fn a_link_that_is_not_http_or_https_is_a_posting_without_a_usable_url() {
    let body = r#"{"jobs":[
      {"title":"Script","absolute_url":"javascript:alert(1)"},
      {"title":"File","absolute_url":"file:///etc/passwd"},
      {"title":"Words","absolute_url":"not a link"},
      {"title":"Kept","absolute_url":"https://boards.example/acme/3"}
    ]}"#;
    let server = Server::start(move |_| Reply::json(200, body));
    let feed = read_from(&server.origin, Platform::Greenhouse, "acme").expect("feed reads");
    assert_eq!(feed.postings.len(), 1);
    assert_eq!(feed.postings[0].title, "Kept");
    assert_eq!(feed.skipped, 3);

    let lever = r#"[{"text":"Script","hostedUrl":"javascript:alert(1)"},{"text":"Kept","hostedUrl":"https://jobs.example/2"}]"#;
    let server = Server::start(move |_| Reply::json(200, lever));
    let feed = read_from(&server.origin, Platform::Lever, "acme").expect("feed reads");
    assert_eq!(feed.postings.len(), 1);
    assert_eq!(feed.skipped, 1);

    let ashby = r#"{"jobs":[{"title":"Script","jobUrl":"javascript:alert(1)"},{"title":"Kept","jobUrl":"http://jobs.example/3"}]}"#;
    let server = Server::start(move |_| Reply::json(200, ashby));
    let feed = read_from(&server.origin, Platform::Ashby, "acme").expect("feed reads");
    assert_eq!(feed.postings.len(), 1);
    assert_eq!(feed.skipped, 1);
}

#[test]
fn the_company_is_the_decoded_board_name() {
    let server = Server::start(|_| {
        Reply::json(
            200,
            r#"{"jobs":[{"title":"A","jobUrl":"https://jobs.example/a"}]}"#,
        )
    });
    let feed =
        read_from(&server.origin, Platform::Ashby, "edison%20scientific").expect("feed reads");
    assert_eq!(feed.postings[0].company, "edison scientific");

    let server = Server::start(|_| {
        Reply::json(
            200,
            r#"{"jobs":[{"title":"A","absolute_url":"https://boards.example/a"}]}"#,
        )
    });
    let feed =
        read_from(&server.origin, Platform::Greenhouse, "edison%20scientific").expect("feed reads");
    assert_eq!(feed.postings[0].company, "edison scientific");

    let server = Server::start(|_| {
        Reply::json(
            200,
            r#"[{"text":"A","hostedUrl":"https://jobs.example/a"}]"#,
        )
    });
    let feed =
        read_from(&server.origin, Platform::Lever, "edison%20scientific").expect("feed reads");
    assert_eq!(feed.postings[0].company, "edison scientific");
    let _ = NOW;
}
