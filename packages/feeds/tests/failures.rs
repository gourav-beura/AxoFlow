//! AC6: each way a feed can fail is a typed error, with a plain message and no panic.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use std::time::Duration;

use axoflow_feeds::{FeedError, Platform, read_feed_at};
use support::{NOW, Reply, Server, closed_origin, read_from};

#[test]
fn a_missing_board_is_a_404_with_a_message_a_person_can_act_on() {
    let server = Server::start(|_| Reply::json(404, r#"{"error":"not found"}"#));
    let error =
        read_from(&server.origin, Platform::Greenhouse, "acme").expect_err("404 is an error");
    assert!(matches!(error, FeedError::NotFound { .. }), "{error:?}");
    assert_eq!(
        error.to_string(),
        r#"greenhouse has no board named "acme" (HTTP 404). Check the name in the board's careers link."#
    );
}

#[test]
fn a_server_error_is_a_status_error() {
    let server = Server::start(|_| Reply::json(500, "oops"));
    let error = read_from(&server.origin, Platform::Lever, "acme").expect_err("500 is an error");
    assert!(
        matches!(error, FeedError::Status { status: 500, .. }),
        "{error:?}"
    );
    assert_eq!(
        error.to_string(),
        r#"lever did not answer for board "acme" (HTTP 500). Try again later."#
    );
}

#[test]
fn a_reply_that_is_not_the_expected_json_is_unexpected() {
    let server = Server::start(|_| Reply::json(200, "<html>not json</html>"));
    let error =
        read_from(&server.origin, Platform::Ashby, "acme").expect_err("bad JSON is an error");
    assert!(matches!(error, FeedError::Unexpected { .. }), "{error:?}");
    assert!(
        error
            .to_string()
            .starts_with("ashby sent something other than the expected JSON for board \"acme\"")
    );
}

#[test]
fn a_reply_with_the_wrong_shape_is_unexpected() {
    let server = Server::start(|_| Reply::json(200, r#"{"postings":[]}"#));
    let error = read_from(&server.origin, Platform::Greenhouse, "acme")
        .expect_err("wrong shape is an error");
    assert!(matches!(error, FeedError::Unexpected { .. }), "{error:?}");
}

#[test]
fn a_board_that_does_not_answer_in_time_is_a_timeout() {
    let server = Server::start(|_| Reply::json(200, "[]").delayed(Duration::from_secs(3)));
    let error = read_feed_at(
        Some(&server.origin),
        Duration::from_secs(1),
        Platform::Lever,
        "acme",
        NOW,
    )
    .expect_err("a slow board is an error");
    assert!(matches!(error, FeedError::Timeout { .. }), "{error:?}");
    assert!(
        error
            .to_string()
            .starts_with("lever did not answer for board \"acme\" within 60 seconds")
    );
}

#[test]
fn a_host_that_cannot_be_reached_is_unreachable() {
    let origin = closed_origin();
    let error = read_from(&origin, Platform::Ashby, "acme").expect_err("nothing listens there");
    assert!(matches!(error, FeedError::Unreachable { .. }), "{error:?}");
    assert_eq!(
        error.to_string(),
        r#"could not reach ashby for board "acme". Check the network connection, then try again."#
    );
}

#[test]
fn a_reply_over_the_size_limit_is_too_large() {
    let limit = size_limit();
    let size = limit + 1;
    let server = Server::start(move |_| Reply {
        status: 200,
        body: vec![b'a'; size],
        delay: Duration::ZERO,
    });
    let error =
        read_from(&server.origin, Platform::Greenhouse, "acme").expect_err("over the limit");
    assert!(matches!(error, FeedError::TooLarge { .. }), "{error:?}");
    assert_eq!(error.platform(), Platform::Greenhouse);
}

/// The limit the adapter reads with: 100 MiB, as the spec states it.
fn size_limit() -> usize {
    100 * 1024 * 1024
}

#[test]
fn no_message_has_a_debug_form_or_a_stack_trace() {
    let server = Server::start(|_| Reply::json(404, "{}"));
    let message = read_from(
        &server.origin,
        Platform::Workday,
        "acme.wd5.myworkdayjobs.com/Careers",
    )
    .expect_err("404")
    .to_string();
    assert!(!message.contains("NotFound"), "{message}");
    assert!(!message.contains("panicked"), "{message}");
}
