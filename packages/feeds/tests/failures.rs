//! AC6: each way a feed can fail is a typed error, with a plain message and no panic.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use std::time::Duration;

use std::io::{Read, Write};
use std::net::TcpListener;
use std::thread;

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
        r#"lever returned HTTP 500 for board "acme", not the feed. Try again later."#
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
        &|_| true,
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
        location: None,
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

#[test]
fn a_reply_that_is_not_utf8_is_unexpected_not_unreachable() {
    let server = Server::start(|_| Reply {
        status: 200,
        body: vec![b'[', 0xFF, b']'],
        delay: Duration::ZERO,
        location: None,
    });
    let error =
        read_from(&server.origin, Platform::Lever, "acme").expect_err("not UTF-8 is an error");
    assert!(matches!(error, FeedError::Unexpected { .. }), "{error:?}");
    assert!(
        error
            .to_string()
            .starts_with("lever sent something other than the expected JSON"),
        "{error}"
    );
}

#[test]
fn a_test_origin_returns_a_redirect_without_following_it() {
    // Only a loopback test origin gets no redirects. The real feeds' HTTPS-only rule is tested in src/http.rs.
    let target = Server::start(|_| Reply::json(200, "[]"));
    let location = format!("{}/v0/postings/acme?mode=json", target.origin);
    let source = Server::start(move |_| Reply::redirect(&location));
    let error =
        read_from(&source.origin, Platform::Lever, "acme").expect_err("a redirect is not followed");
    assert!(
        matches!(error, FeedError::Status { status: 302, .. }),
        "{error:?}"
    );
    assert!(
        target.requests().is_empty(),
        "the redirect target was contacted"
    );
}

#[test]
fn an_http_address_that_is_not_loopback_is_refused_before_any_request() {
    let target = Server::start(|_| Reply::json(200, "[]"));
    // The part before the `@` is loopback. A request would go to the part after it.
    let host = target.origin.trim_start_matches("http://");
    let tricky = format!("http://127.0.0.1:9@{host}");
    let error = read_feed_at(
        Some(&tricky),
        Duration::from_secs(10),
        Platform::Lever,
        "acme",
        NOW,
        &|_| true,
    )
    .expect_err("a plain HTTP address that is not loopback is refused");
    assert!(
        matches!(error, FeedError::InsecureAddress { .. }),
        "{error:?}"
    );
    assert!(target.requests().is_empty(), "a request reached the server");

    let plain = read_feed_at(
        Some("http://example.com"),
        Duration::from_secs(10),
        Platform::Lever,
        "acme",
        NOW,
        &|_| true,
    )
    .expect_err("plain HTTP to a named host is refused");
    assert!(
        matches!(plain, FeedError::InsecureAddress { .. }),
        "{plain:?}"
    );
}

/// A server that reads one request, then sends `bytes` as its whole reply.
fn raw_reply(bytes: Vec<u8>) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind a local port");
    let origin = format!("http://{}", listener.local_addr().expect("local address"));
    thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut seen = Vec::new();
            let mut chunk = [0u8; 1024];
            while !seen.windows(4).any(|window| window == b"\r\n\r\n") {
                match stream.read(&mut chunk) {
                    Ok(0) | Err(_) => break,
                    Ok(read) => seen.extend_from_slice(&chunk[..read]),
                }
            }
            let _ = stream.write_all(&bytes);
        }
    });
    origin
}

#[test]
fn a_reply_that_is_not_http_is_unexpected_not_unreachable() {
    let origin = raw_reply(b"this is not an HTTP reply\r\n\r\n".to_vec());
    let error = read_from(&origin, Platform::Greenhouse, "acme").expect_err("not HTTP is an error");
    assert!(matches!(error, FeedError::Unexpected { .. }), "{error:?}");
    assert!(
        error
            .to_string()
            .starts_with("greenhouse sent something other than the expected JSON"),
        "{error}"
    );
}

#[test]
fn a_corrupt_gzip_body_is_unexpected_not_unreachable() {
    let body = b"these bytes are not gzip data";
    let mut reply = format!(
        "HTTP/1.1 200 OK\r\nContent-Encoding: gzip\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    reply.extend_from_slice(body);
    let origin = raw_reply(reply);
    let error =
        read_from(&origin, Platform::Ashby, "acme").expect_err("a corrupt body is an error");
    assert!(matches!(error, FeedError::Unexpected { .. }), "{error:?}");
}

#[test]
fn a_status_that_retrying_will_not_fix_does_not_say_try_again_later() {
    for status in [400, 401, 403, 410, 422] {
        let error = FeedError::Status {
            platform: Platform::Lever,
            board: "acme".to_string(),
            status,
        };
        let message = error.to_string();
        assert!(!message.contains("Try again later"), "{message}");
        assert!(message.contains(&format!("HTTP {status}")), "{message}");
        assert!(message.contains("\"acme\""), "{message}");
    }
}

#[test]
fn a_status_that_retrying_may_fix_still_says_try_again_later() {
    for status in [408, 429, 500, 503] {
        let error = FeedError::Status {
            platform: Platform::Lever,
            board: "acme".to_string(),
            status,
        };
        assert!(error.to_string().ends_with("Try again later."), "{error}");
    }
}

#[test]
fn an_unreachable_workday_host_says_to_check_the_host_in_the_board_name() {
    let error = FeedError::Unreachable {
        platform: Platform::Workday,
        board: "acme.wd5.myworkdayjobs.com/Careers".to_string(),
    };
    let message = error.to_string();
    assert!(
        message.contains("Check the host and site in the board name"),
        "{message}"
    );
    assert!(
        message.contains("acme.wd5.myworkdayjobs.com/Careers"),
        "{message}"
    );
}

#[test]
fn every_message_without_an_obvious_fix_says_what_to_do_next() {
    let platform = Platform::Greenhouse;
    let board = "acme".to_string();
    let cases = [
        (
            FeedError::Unexpected {
                platform,
                board: board.clone(),
            },
            "Check the board name",
        ),
        (
            FeedError::InsecureAddress {
                platform,
                board: board.clone(),
            },
            "Check the board's careers link",
        ),
        (
            FeedError::TooLarge { platform, board },
            "until the size limit in packages/feeds is raised",
        ),
    ];
    for (error, advice) in cases {
        assert!(error.to_string().contains(advice), "{error}");
    }
}
