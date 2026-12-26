//! Board names: what is refused before any request, and how a name is encoded in the address.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use axoflow_feeds::{FeedError, Platform};
use support::{Reply, Server, read_from};

#[test]
fn refused_names_send_no_request() {
    let server = Server::start(|_| Reply::json(200, r#"{"jobs":[]}"#));
    let refused = [
        (Platform::Greenhouse, ""),
        (Platform::Greenhouse, "."),
        (Platform::Greenhouse, ".."),
        (Platform::Greenhouse, "acme/other"),
        (Platform::Greenhouse, "acme%2Fother"),
        (Platform::Lever, "a?b"),
        (Platform::Ashby, "a#b"),
        (Platform::Workday, "acme.example.com/Careers"),
        (Platform::Workday, "acme.wd5.myworkdayjobs.com"),
        (Platform::Workday, "acme.wd5.myworkdayjobs.com/"),
        (
            Platform::Workday,
            "acme.wd5.myworkdayjobs.com/Careers/extra",
        ),
        (Platform::Workday, "acme.wd5.myworkdayjobs.com/%2E%2E"),
        (Platform::Workday, ".myworkdayjobs.com/Careers"),
    ];
    for (platform, board) in refused {
        let error = read_from(&server.origin, platform, board).expect_err("the name is refused");
        assert!(
            matches!(error, FeedError::InvalidBoard { .. }),
            "{board:?} should be refused as an invalid board, got {error:?}"
        );
    }
    assert!(
        server.requests().is_empty(),
        "no request is sent for a refused name"
    );
}

#[test]
fn a_workday_board_is_read_from_its_host_and_site() {
    let server = Server::start(|_| Reply::json(200, r#"{"jobPostings":[]}"#));
    read_from(
        &server.origin,
        Platform::Workday,
        "acme.wd5.myworkdayjobs.com/Careers",
    )
    .expect("feed reads");
    assert_eq!(server.requests()[0].target, "/wday/cxs/acme/Careers/jobs");
}

#[test]
fn an_invalid_board_message_gives_the_form_to_use() {
    let server = Server::start(|_| Reply::json(200, "[]"));
    let error = read_from(
        &server.origin,
        Platform::Workday,
        "acme.example.com/Careers",
    )
    .expect_err("refused");
    let message = error.to_string();
    assert!(
        message.starts_with("workday board \"acme.example.com/Careers\" is not valid."),
        "{message}"
    );
    assert!(message.contains("<host>/<site>"), "{message}");
}
