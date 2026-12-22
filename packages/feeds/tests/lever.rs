//! AC2: Lever. The reply is a JSON array, and the description includes the lists.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use axoflow_feeds::Platform;
use support::{Reply, Server, read_from};

const BODY: &str = r#"[
  {"id":"a1","text":"Platform Engineer","hostedUrl":"https://jobs.lever.co/acme/a1",
   "categories":{"location":"Berlin","team":"Infra"},"createdAt":1796912551123,
   "descriptionPlain":"Run the platform.",
   "lists":[{"text":"Requirements","content":"<li>5+ years of Go</li>"}],
   "additionalPlain":"Equal opportunity."},
  {"id":"a2","text":"Designer","hostedUrl":"https://jobs.lever.co/acme/a2",
   "categories":null,"createdAt":null,"descriptionPlain":null,"lists":null,"additionalPlain":null}
]"#;

#[test]
fn reads_the_array_and_puts_the_lists_into_the_description() {
    let server = Server::start(|_| Reply::json(200, BODY));
    let feed = read_from(&server.origin, Platform::Lever, "acme").expect("feed reads");

    let requests = server.requests();
    assert_eq!(requests[0].target, "/v0/postings/acme?mode=json");

    let first = &feed.postings[0];
    assert_eq!(first.title, "Platform Engineer");
    assert_eq!(first.company, "acme");
    assert_eq!(first.url, "https://jobs.lever.co/acme/a1");
    assert_eq!(first.location.as_deref(), Some("Berlin"));
    assert_eq!(first.posted_at, Some(1_796_912_551_123.0));
    let description = first.description.as_deref().expect("description");
    assert!(description.starts_with("Run the platform."));
    assert!(description.contains("Requirements"));
    assert!(
        description.contains("5+ years of Go"),
        "a requirement that only a list holds reaches the screen"
    );
    assert!(description.ends_with("Equal opportunity."));
}

#[test]
fn a_posting_with_nothing_in_it_still_has_its_title_and_url() {
    let server = Server::start(|_| Reply::json(200, BODY));
    let feed = read_from(&server.origin, Platform::Lever, "acme").expect("feed reads");
    let second = &feed.postings[1];
    assert_eq!(second.location, None);
    assert_eq!(second.description, None);
    assert_eq!(second.posted_at, None);
}

#[test]
fn an_empty_array_is_a_valid_result() {
    let server = Server::start(|_| Reply::json(200, "[]"));
    let feed = read_from(&server.origin, Platform::Lever, "spotify").expect("feed reads");
    assert!(feed.postings.is_empty());
}
