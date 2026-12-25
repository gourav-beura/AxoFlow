//! Job ingest part 2, AC1 to AC4: where a Workday job is, from its details or from its link.
#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test fails by unwrapping a value it expected"
)]

mod support;

use std::time::Duration;

use axoflow_feeds::{Feed, Platform, read_feed_at};
use support::{NOW, Reply, Seen, Server, read_from, read_wanting};

const BOARD: &str = "acme.wd5.myworkdayjobs.com/Careers";

/// A list of one page: each entry is a title, a path and the location text, which may be left out.
fn list(entries: &[(&str, &str, Option<&str>)]) -> String {
    let postings: Vec<serde_json::Value> = entries
        .iter()
        .map(|(title, path, location)| {
            let mut entry = serde_json::json!({ "title": title, "externalPath": path });
            if let Some(location) = location {
                entry["locationsText"] = serde_json::json!(location);
            }
            entry
        })
        .collect();
    serde_json::json!({ "total": postings.len(), "jobPostings": postings }).to_string()
}

/// A board whose list is `list` and whose details are what `detail` answers for each request.
fn board(list: String, detail: impl Fn(&Seen) -> Reply + Send + Sync + 'static) -> Server {
    Server::start(move |request| match request.method.as_str() {
        "POST" => Reply::json(200, &list),
        _ => detail(request),
    })
}

fn details(body: &str) -> Reply {
    Reply::json(200, &format!(r#"{{"jobPostingInfo":{body}}}"#))
}

fn detail_requests(server: &Server) -> Vec<String> {
    server
        .requests()
        .into_iter()
        .filter(|request| request.method == "GET")
        .map(|request| request.target)
        .collect()
}

fn wanting_all(server: &Server) -> Feed {
    read_wanting(&server.origin, Platform::Workday, BOARD, &|_| true).expect("feed reads")
}

fn locations(feed: &Feed) -> Vec<Option<&str>> {
    feed.postings
        .iter()
        .map(|job| job.location.as_deref())
        .collect()
}

#[test]
fn every_location_and_the_description_come_from_the_details() {
    let server = board(
        list(&[
            ("A", "/job/Belgrade/A_R1", Some("3 Locations")),
            ("B", "/job/Belgrade/B_R2", Some("1 Location")),
            ("C", "/job/Belgrade/C_R3", Some("Multiple Locations")),
            ("D", "/job/Belgrade/D_R4", None),
        ]),
        |_| {
            details(
                r#"{"location":"CAN, BC, Remote","additionalLocations":["CAN, AB, Remote","CAN, BC, Remote","CAN, SK, Remote"],"jobDescription":"<p>Build</p>"}"#,
            )
        },
    );
    let feed = wanting_all(&server);
    for job in &feed.postings {
        assert_eq!(
            job.location.as_deref(),
            Some("CAN, BC, Remote · CAN, AB, Remote · CAN, SK, Remote")
        );
        assert_eq!(job.description.as_deref(), Some("<p>Build</p>"));
    }
    assert_eq!(
        detail_requests(&server)[0],
        "/wday/cxs/acme/Careers/job/Belgrade/A_R1"
    );
}

const COUNTED: [(&str, &str, Option<&str>); 4] = [
    ("A", "/job/Belgrade/X_R1", Some("2 Locations")),
    ("B", "/job/US-CA-Santa-Clara/X_R2", Some("2 Locations")),
    ("C", "/job/Canada---Remote-AB/X_R3", Some("2 Locations")),
    ("D", "/job/X_R4", Some("2 Locations")),
];

#[test]
fn the_links_place_is_used_when_there_are_no_details() {
    let expected = vec![
        Some("Belgrade"),
        Some("US CA Santa Clara"),
        Some("Canada Remote AB"),
        None,
    ];
    let failing = board(list(&COUNTED), |_| Reply::json(500, "oops"));
    assert_eq!(locations(&wanting_all(&failing)), expected);

    let unasked = board(list(&COUNTED), |_| Reply::json(500, "oops"));
    let feed = read_from(&unasked.origin, Platform::Workday, BOARD).expect("feed reads");
    assert_eq!(locations(&feed), expected);
    assert!(detail_requests(&unasked).is_empty());
}

#[test]
fn a_stated_location_stays_without_details_and_wrong_types_read_as_missing() {
    let server = board(
        list(&[("A", "/job/Belgrade/A_R1", Some("Austin, TX"))]),
        |_| details(r#"{"location":7,"additionalLocations":"x","jobDescription":"Build"}"#),
    );
    let feed = wanting_all(&server);
    assert_eq!(locations(&feed), vec![Some("Austin, TX")]);
    assert_eq!(feed.postings[0].description.as_deref(), Some("Build"));
}

#[test]
fn details_are_asked_only_for_the_wanted_and_only_from_workday() {
    let server = board(
        list(&[
            ("Chef", "/job/x/A_R1", Some("Austin")),
            ("Engineer", "/job/x/B_R2", Some("Belgrade")),
            ("Engineer", "/job/x/C_R3", Some("Austin")),
            ("Engineer", "/job/x/D_R4", Some("2 Locations")),
        ]),
        |_| details("{}"),
    );
    read_wanting(&server.origin, Platform::Workday, BOARD, &|job| {
        job.title == "Engineer"
            && job
                .location
                .as_deref()
                .is_none_or(|place| place == "Austin")
    })
    .expect("feed reads");
    assert_eq!(
        detail_requests(&server),
        vec![
            "/wday/cxs/acme/Careers/job/x/C_R3",
            "/wday/cxs/acme/Careers/job/x/D_R4"
        ]
    );

    let greenhouse = Server::start(|_| {
        Reply::json(
            200,
            r#"{"jobs":[{"title":"Engineer","absolute_url":"https://boards.example/1"}]}"#,
        )
    });
    read_wanting(&greenhouse.origin, Platform::Greenhouse, "acme", &|_| true).expect("feed reads");
    assert_eq!(greenhouse.requests().len(), 1);
}

#[test]
fn a_path_that_could_leave_the_board_is_never_requested() {
    let paths = [
        "/job/../secret_R1",
        "/job/%2e%2e/secret_R1",
        "/job/a?x=1",
        "/job/a#b",
        "/job/a b/c",
        "/job/a\\b/c",
        "/job/a\nb/c",
        "job/relative/c",
        "//elsewhere.example/job/a/b",
        "/other/a/b",
    ];
    let entries: Vec<(&str, &str, Option<&str>)> =
        paths.iter().map(|path| ("A", *path, None)).collect();
    let server = board(list(&entries), |_| details("{}"));
    wanting_all(&server);
    assert!(
        detail_requests(&server).is_empty(),
        "{:?}",
        detail_requests(&server)
    );
}

/// A list of `count` postings that need their details, over as many pages as it takes.
fn many(count: usize, detail: impl Fn(usize) -> Reply + Send + Sync + 'static) -> Server {
    Server::start(move |request| {
        if request.method == "POST" {
            let body: serde_json::Value = serde_json::from_str(&request.body).expect("JSON");
            let offset = body["offset"].as_u64().expect("offset") as usize;
            let postings: Vec<String> = (offset..count.min(offset + 20))
                .map(|index| {
                    format!(
                        r#"{{"title":"Role","externalPath":"/job/Austin/{index}","locationsText":"2 Locations"}}"#
                    )
                })
                .collect();
            return Reply::json(
                200,
                &format!(r#"{{"jobPostings":[{}]}}"#, postings.join(",")),
            );
        }
        let index = request
            .target
            .rsplit('/')
            .next()
            .and_then(|text| text.parse().ok())
            .expect("an index");
        detail(index)
    })
}

#[test]
fn at_most_200_details_are_read_from_one_site() {
    let server = many(250, |_| details(r#"{"location":"Austin, TX"}"#));
    let feed = wanting_all(&server);
    assert_eq!(detail_requests(&server).len(), 200);
    assert_eq!(feed.postings.len(), 250);
    assert_eq!(feed.postings[0].location.as_deref(), Some("Austin, TX"));
    assert_eq!(feed.postings[249].location.as_deref(), Some("Austin"));
}

#[test]
fn a_429_ends_the_detail_reads_of_the_site() {
    let server = many(10, |index| match index {
        2 => Reply::json(429, "slow down"),
        _ => details("{}"),
    });
    assert_eq!(wanting_all(&server).postings.len(), 10);
    assert_eq!(detail_requests(&server).len(), 3);
}

#[test]
fn a_timeout_ends_the_detail_reads_of_the_site() {
    let server = many(10, |_| details("{}").delayed(Duration::from_secs(3)));
    let feed = read_feed_at(
        Some(&server.origin),
        Duration::from_secs(1),
        Platform::Workday,
        BOARD,
        NOW,
        &|_| true,
    )
    .expect("the list was read, so the board is read");
    assert_eq!(feed.postings.len(), 10);
    assert_eq!(detail_requests(&server).len(), 1);
}

#[test]
fn a_dropped_connection_ends_the_detail_reads_of_the_site() {
    use std::io::{Read, Write};
    use std::sync::Arc;
    use std::sync::atomic::{AtomicUsize, Ordering};

    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind a local port");
    let origin = format!("http://{}", listener.local_addr().expect("address"));
    let asked = Arc::new(AtomicUsize::new(0));
    let count = Arc::clone(&asked);
    let body = list(&[("A", "/job/x/A_R1", None), ("B", "/job/x/B_R2", None)]);
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut request = Vec::new();
            let mut chunk = [0u8; 4096];
            // Read the whole request, the list's JSON body too, so that closing does not reset the connection.
            loop {
                let read = stream.read(&mut chunk).unwrap_or(0);
                request.extend_from_slice(&chunk[..read]);
                let whole = request.ends_with(b"\r\n\r\n") && request.starts_with(b"GET")
                    || request.ends_with(b"}");
                if read == 0 || whole {
                    break;
                }
            }
            // The details get no reply: the connection closes.
            if !request.starts_with(b"POST") {
                count.fetch_add(1, Ordering::SeqCst);
                continue;
            }
            let head = format!(
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                body.len()
            );
            let _ = stream.write_all(head.as_bytes());
            let _ = stream.write_all(body.as_bytes());
        }
    });
    let feed = read_wanting(&origin, Platform::Workday, BOARD, &|_| true).expect("feed reads");
    assert_eq!(feed.postings.len(), 2);
    assert_eq!(asked.load(Ordering::SeqCst), 1);
}

#[test]
fn three_other_failures_in_a_row_end_the_detail_reads_and_a_success_starts_the_count_again() {
    let server = many(10, |index| match index {
        0 | 1 | 3 => Reply::json(500, "oops"),
        4 => Reply::json(404, "gone"),
        5 => Reply::json(200, "not json"),
        _ => details("{}"),
    });
    assert_eq!(wanting_all(&server).postings.len(), 10);
    // 0 and 1 fail, 2 works, then 3, 4 and 5 fail.
    assert_eq!(detail_requests(&server).len(), 6);
}

#[test]
fn the_text_of_a_detail_reply_is_bounded() {
    let others: Vec<String> = (0..5_000).map(|n| format!("Somewhere Far {n}")).collect();
    let body = serde_json::json!({
        "location": "A".repeat(2_000),
        "additionalLocations": others,
        "jobDescription": "d".repeat(300_000),
    })
    .to_string();
    let server = board(
        list(&[("A", "/job/Belgrade/A_R1", Some("2 Locations"))]),
        move |_| details(&body),
    );
    let feed = wanting_all(&server);
    let location = feed.postings[0].location.clone().unwrap();
    assert!(location.chars().count() <= 20_000);
    let first = location.split(" · ").next().unwrap();
    assert_eq!(first.chars().count(), 500);
    assert!(location.contains("Somewhere Far 0 · Somewhere Far 1 · "));
    assert_eq!(
        feed.postings[0].description.as_ref().map(String::len),
        Some(200_000)
    );
}

#[test]
fn a_detail_reply_over_one_mebibyte_is_a_failed_read() {
    let body = serde_json::json!({
        "location": "Austin, TX",
        "jobDescription": "d".repeat(1_100_000),
    })
    .to_string();
    let server = board(
        list(&[("A", "/job/Belgrade/A_R1", Some("2 Locations"))]),
        move |_| details(&body),
    );
    let feed = wanting_all(&server);
    assert_eq!(locations(&feed), vec![Some("Belgrade")]);
    assert_eq!(feed.postings[0].description, None);
}
