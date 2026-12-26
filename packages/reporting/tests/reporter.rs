//! The reporter against local listeners: what each service gets (AC2, AC5), a service that is down (AC7), the same
//! error again (AC8), which settings are taken (AC9) and the check (AC10). No test reaches a GlitchTip or an Umami.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axoflow_reporting::{
    Check, Dsn, ErrorName, Failure, Fault, Frame, Log, Method, Outcome, Page, Reporter, Umami,
};
use serde_json::{Value, json};

const WEBSITE: &str = "00000000-1111-2222-3333-444444444444";
const KEY: &str = "0123456789abcdef0123456789abcdef";

/// How a stand-in answers.
#[derive(Clone, Copy)]
enum Answer {
    Status(u16, &'static str),
    Never,
}

/// Listens on a free loopback port, hands each request's text to the test and answers it.
fn stand_in(answer: Answer) -> (SocketAddr, Receiver<String>) {
    stand_in_with(vec![answer], None)
}

/// As `stand_in`, with one answer for each request in turn, the last one for all that follow. With a `gate`, the first
/// request is not answered until the test sends on it or drops it.
fn stand_in_with(
    answers: Vec<Answer>,
    mut gate: Option<Receiver<()>>,
) -> (SocketAddr, Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let (sent, received) = channel();
    std::thread::spawn(move || {
        let mut held = Vec::new();
        for (turn, stream) in listener.incoming().enumerate() {
            let mut stream = stream.unwrap();
            let _ = sent.send(read_request(&mut stream));
            if let Some(gate) = gate.take() {
                let _ = gate.recv();
            }
            let answer = answers[turn.min(answers.len() - 1)];
            match answer {
                Answer::Never => held.push(stream),
                Answer::Status(status, body) => {
                    let _ = write!(
                        stream,
                        "HTTP/1.1 {status} x\r\nLocation: /elsewhere\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                }
            }
        }
    });
    (addr, received)
}

/// The request with its whole body.
fn read_request(stream: &mut TcpStream) -> String {
    let mut bytes = Vec::new();
    loop {
        let mut chunk = [0u8; 4096];
        let read = stream.read(&mut chunk).unwrap();
        bytes.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&bytes).into_owned();
        let whole = text.split_once("\r\n\r\n").is_some_and(|(head, body)| {
            head.lines()
                .filter_map(|line| line.split_once(':'))
                .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                .is_some_and(|(_, length)| body.len() >= length.trim().parse().unwrap())
        });
        if whole || read == 0 {
            return text;
        }
    }
}

fn next(received: &Receiver<String>) -> String {
    received
        .recv_timeout(Duration::from_secs(10))
        .expect("a report arrives")
}

fn nothing_more(received: &Receiver<String>) {
    assert!(received.recv_timeout(Duration::from_millis(300)).is_err());
}

fn dsn(addr: SocketAddr) -> Dsn {
    Dsn::parse(&format!("http://{KEY}@{addr}/errors/2")).unwrap()
}

fn umami(addr: SocketAddr) -> Umami {
    Umami::new(&format!("http://{addr}/analytics/"), WEBSITE).unwrap()
}

/// The lines the reporter logs.
fn log() -> (Log, Arc<Mutex<Vec<String>>>) {
    let lines = Arc::new(Mutex::new(Vec::new()));
    let kept = Arc::clone(&lines);
    let log: Log = Arc::new(move |line: &str| kept.lock().unwrap().push(line.to_string()));
    (log, lines)
}

fn answer_fault(status: u16, route: &str) -> Fault {
    Fault::Answer {
        method: Method::Get,
        status,
        route: Some(route.to_string()),
    }
}

/// The event inside a request: the envelope's third line, whose length the second line gives.
fn event(request: &str) -> Value {
    let (_, body) = request.split_once("\r\n\r\n").unwrap();
    let lines: Vec<&str> = body.lines().collect();
    assert_eq!(lines.len(), 3, "{body}");
    let header: Value = serde_json::from_str(lines[0]).unwrap();
    let item: Value = serde_json::from_str(lines[1]).unwrap();
    assert_eq!(item, json!({ "type": "event", "length": lines[2].len() }));
    let event: Value = serde_json::from_str(lines[2]).unwrap();
    assert_eq!(header, json!({ "event_id": event["event_id"] }));
    event
}

#[test]
fn an_event_has_only_the_listed_fields_and_the_key_is_in_a_header() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (lines, _) = log();
    let reporter = Reporter::start(Some(dsn(addr)), None, Some("axoflow-backend:abc"), lines);
    let unix = || {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_secs_f64()
    };
    let before = unix();
    reporter.error(answer_fault(500, "/api/jobs/{id}"));

    let request = next(&received);
    let head = request
        .split_once("\r\n\r\n")
        .unwrap()
        .0
        .to_ascii_lowercase();
    assert!(
        head.starts_with("post /errors/api/2/envelope/ http/1.1"),
        "{head}"
    );
    assert!(head.contains(&format!(
        "x-sentry-auth: sentry sentry_version=7, sentry_client=axoflow/1.0, sentry_key={KEY}"
    )));
    assert!(!head.lines().next().unwrap().contains(KEY));
    let event = event(&request);
    let mut fields: Vec<&str> = event
        .as_object()
        .unwrap()
        .keys()
        .map(String::as_str)
        .collect();
    fields.sort_unstable();
    assert_eq!(
        fields,
        [
            "event_id",
            "exception",
            "fingerprint",
            "level",
            "platform",
            "release",
            "tags",
            "timestamp",
            "transaction"
        ]
    );
    assert_eq!(event["level"], "error");
    assert_eq!(event["release"], "axoflow-backend:abc");
    assert_eq!(event["transaction"], "GET /api/jobs/{id} 500");
    assert_eq!(event["tags"], json!({ "source": "backend" }));
    assert_eq!(event["exception"]["values"][0]["type"], "ServerError");
    assert!(event["exception"]["values"][0].get("stacktrace").is_none());

    let time = event["timestamp"].as_f64().unwrap();
    assert!((before..=unix()).contains(&time), "{time}");
    let id = event["event_id"].as_str().unwrap();
    assert_eq!(id.len(), 32, "{id}");
    assert!(
        id.bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f')),
        "{id}"
    );
    reporter.error(Fault::JobPull);
    assert_ne!(self::event(&next(&received))["event_id"], id);
}

#[test]
fn a_browser_error_is_sent_with_the_throwing_frame_last() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (lines, _) = log();
    let reporter = Reporter::start(Some(dsn(addr)), None, Some("not a release!"), lines);
    reporter.error(Fault::Browser {
        page: Page::Job,
        name: ErrorName::TypeError,
        frames: vec![
            Frame::new("index-abc.js", 3, 7).unwrap(),
            Frame::new("vendor.mjs", 1, 2).unwrap(),
        ],
    });

    let event = event(&next(&received));
    assert!(event.get("release").is_none());
    assert_eq!(event["transaction"], "job");
    assert_eq!(event["platform"], "javascript");
    assert_eq!(event["tags"], json!({ "source": "dashboard" }));
    assert_eq!(event["exception"]["values"][0]["type"], "TypeError");
    assert_eq!(
        event["exception"]["values"][0]["stacktrace"]["frames"],
        json!([
            { "filename": "vendor.mjs", "lineno": 1, "colno": 2 },
            { "filename": "index-abc.js", "lineno": 3, "colno": 7 },
        ])
    );
    assert_eq!(
        event["fingerprint"],
        json!(["dashboard", "TypeError", "index-abc.js:3:7"])
    );
}

#[test]
fn an_unsafe_route_or_panic_file_is_not_sent() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (lines, _) = log();
    let reporter = Reporter::start(Some(dsn(addr)), None, None, lines);
    reporter.error(answer_fault(500, "/api?q=ada@example.com"));
    assert_eq!(event(&next(&received))["transaction"], "GET other 500");
    reporter.error(Fault::Panic {
        file: "ada@example.com".to_string(),
        line: 4,
    });
    let panic = event(&next(&received));
    assert_eq!(
        panic["exception"]["values"][0]["stacktrace"]["frames"],
        json!([{ "filename": "unknown", "lineno": 4 }])
    );
}

#[test]
fn a_view_has_exactly_four_fields_and_no_browser_header() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (lines, _) = log();
    let reporter = Reporter::start(None, Some(umami(addr)), None, lines);
    reporter.page(Page::Home);

    let request = next(&received);
    let (head, body) = request.split_once("\r\n\r\n").unwrap();
    let head = head.to_ascii_lowercase();
    assert!(
        head.starts_with("post /analytics/api/send http/1.1"),
        "{head}"
    );
    assert!(head.contains("user-agent: mozilla/5.0 (x11; linux x86_64) axoflow/1.0"));
    for absent in ["referer:", "accept-language:", "cookie:"] {
        assert!(!head.contains(absent), "{absent}");
    }
    assert_eq!(
        serde_json::from_str::<Value>(body).unwrap(),
        json!({
            "type": "event",
            "payload": { "website": WEBSITE, "hostname": "axoflow", "url": "/", "title": "Home" },
        })
    );
    assert!(!reporter.takes_errors());
    reporter.error(Fault::JobPull);
    nothing_more(&received);
}

#[test]
fn a_reporter_that_is_off_sends_nothing() {
    let reporter = Reporter::off();
    reporter.page(Page::Jobs);
    reporter.error(Fault::LeaseSweep);
    assert!(!reporter.takes_errors());
    assert_eq!(
        reporter.check(),
        Check {
            glitchtip: Outcome::Off,
            umami: Outcome::Off
        }
    );
}

#[test]
fn a_service_that_is_down_holds_nothing_up_and_logs_one_line() {
    // A port with no listener: the listener is dropped at once.
    let refused = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let downs: [(Option<Answer>, &str); 5] = [
        (None, "unreachable"),
        (Some(Answer::Never), "unreachable"),
        (Some(Answer::Status(500, "")), "HTTP 500"),
        (Some(Answer::Status(429, "")), "HTTP 429"),
        (Some(Answer::Status(302, "")), "HTTP 302"),
    ];
    for (down, kind) in downs {
        let broken = down.map_or(refused, |answer| stand_in(answer).0);
        let (other, views) = stand_in(Answer::Status(200, "{}"));
        let (lines, logged) = log();
        let reporter = Reporter::start(Some(dsn(broken)), Some(umami(other)), None, lines);

        let began = Instant::now();
        for line in 1..=500 {
            reporter.error(Fault::Panic {
                file: "src/x.rs".to_string(),
                line,
            });
        }
        reporter.page(Page::Jobs);
        assert!(began.elapsed() < Duration::from_secs(1), "{kind}");
        next(&views);

        let deadline = Instant::now() + Duration::from_secs(12);
        while logged.lock().unwrap().is_empty() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        // Long enough for more sends to fail, where they fail at once.
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(
            *logged.lock().unwrap(),
            vec![format!("reporting: GlitchTip is failing: {kind}")]
        );
    }
}

#[test]
fn a_service_that_recovers_and_fails_again_gets_a_second_line() {
    let (fails, works) = (Answer::Status(500, ""), Answer::Status(200, "{}"));
    let (addr, received) = stand_in_with(vec![fails, fails, works, fails], None);
    let (lines, logged) = log();
    let reporter = Reporter::start(Some(dsn(addr)), None, None, lines);
    for line in 1..=5 {
        reporter.error(panic_at(line));
    }
    for _ in 1..=5 {
        next(&received);
    }

    let deadline = Instant::now() + Duration::from_secs(10);
    while logged.lock().unwrap().len() < 2 && Instant::now() < deadline {
        std::thread::sleep(Duration::from_millis(50));
    }
    // Long enough for the last answer to be read.
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(
        *logged.lock().unwrap(),
        vec!["reporting: GlitchTip is failing: HTTP 500"; 2]
    );
}

#[test]
fn only_64_reports_wait_and_the_next_one_is_dropped() {
    let (release, gate) = channel();
    let (addr, received) = stand_in_with(vec![Answer::Status(200, "{}")], Some(gate));
    let (lines, _) = log();
    let reporter = Reporter::start(Some(dsn(addr)), None, None, lines);
    // The first one is being sent and is not answered, so it no longer waits.
    reporter.error(panic_at(1));
    next(&received);
    for line in 2..=66 {
        reporter.error(panic_at(line));
    }
    release.send(()).unwrap();

    for line in 2..=65 {
        assert_eq!(
            event(&next(&received))["fingerprint"][2],
            json!(format!("src/x.rs:{line}"))
        );
    }
    nothing_more(&received);
}

#[test]
fn the_same_error_is_sent_once_in_ten_minutes() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (lines, _) = log();
    let start = Instant::now();
    let passed = Arc::new(AtomicU64::new(0));
    let read = Arc::clone(&passed);
    let reporter = Reporter::start_with_clock(
        Some(dsn(addr)),
        None,
        None,
        lines,
        Arc::new(move || start + Duration::from_secs(read.load(Ordering::SeqCst))),
    );
    for _ in 0..50 {
        reporter.error(Fault::LeaseSweep);
    }
    reporter.error(Fault::JobPull);
    assert_eq!(event(&next(&received))["transaction"], "lease_sweep");
    assert_eq!(event(&next(&received))["transaction"], "job_pull");
    passed.store(599, Ordering::SeqCst);
    reporter.error(Fault::LeaseSweep);
    nothing_more(&received);
    passed.store(600, Ordering::SeqCst);
    reporter.error(Fault::LeaseSweep);
    assert_eq!(event(&next(&received))["transaction"], "lease_sweep");
}

#[test]
fn only_https_or_a_loopback_address_with_a_key_and_a_project_is_a_dsn() {
    for good in [
        "https://abc123@host.example/1",
        "https://abc123@host.example:8443/errors/2",
        "http://abc123@localhost:9/2",
        "http://abc123@[::1]:9/2",
    ] {
        assert!(Dsn::parse(good).is_some(), "{good}");
    }
    for bad in [
        "https://host.example/1",
        "https://@host.example/1",
        "https://abc:secret@host.example/1",
        "https://abc@host.example/0",
        "https://abc@host.example/",
        "https://abc@host.example/0123456789abcdef0123456789abcdef",
        "https://abc@host.example/12345678901234567890123456789012",
        "http://abc@host.example/1",
        "http://abc@10.0.0.1/1",
        "https://abc@host.example/1?x=1",
        "https://abc@ho st/1",
        "ftp://abc@host.example/1",
    ] {
        assert!(Dsn::parse(bad).is_none(), "{bad}");
    }
    assert_eq!(
        format!("{:?}", Dsn::parse("https://abc123@host.example/1")),
        "Some(Dsn(..))"
    );
}

#[test]
fn an_umami_needs_a_plain_address_and_a_uuid() {
    for url in [
        "https://host.example/analytics",
        "https://host.example/analytics/",
    ] {
        assert!(Umami::new(url, WEBSITE).is_some(), "{url}");
    }
    for url in [
        "http://host.example",
        "https://user@host.example",
        "https://host.example/a?b=1",
        "https://host.example/a#b",
        "host.example",
    ] {
        assert!(!Umami::valid_url(url), "{url}");
    }
    assert!(Umami::new("https://host.example", "not-a-uuid").is_none());
    assert_eq!(
        format!("{:?}", Umami::new("https://host.example", WEBSITE)),
        "Some(Umami(..))"
    );
}

#[test]
fn a_frame_names_a_script_and_nothing_else() {
    assert!(Frame::new("index-a_B.9.js", 1, 10_000_000).is_some());
    for file in [
        "a/b.js", "a?.js", "a@b.js", "a b.js", ".js", "a.ts", "a.js?v=1",
    ] {
        assert!(Frame::new(file, 1, 1).is_none(), "{file}");
    }
    assert!(Frame::new("a.js", 0, 1).is_none());
    assert!(Frame::new("a.js", 1, 10_000_001).is_none());
}

#[test]
fn the_check_says_what_each_service_answered() {
    let (errors, got_error) = stand_in(Answer::Status(200, "{}"));
    let (views, got_view) = stand_in(Answer::Status(200, r#"{"beep":"boop"}"#));
    let (lines, _) = log();
    let reporter = Reporter::start(Some(dsn(errors)), Some(umami(views)), None, lines);
    assert_eq!(
        reporter.check(),
        Check {
            glitchtip: Outcome::Sent,
            umami: Outcome::Failed(Failure::Ignored)
        }
    );
    assert_eq!(
        event(&next(&got_error))["tags"],
        json!({ "source": "check" })
    );
    assert!(next(&got_view).contains(r#""url":"/check""#));
}

#[test]
fn each_page_has_its_own_address_and_title() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (lines, _) = log();
    let reporter = Reporter::start(None, Some(umami(addr)), None, lines);
    for (page, url, title) in [
        (Page::Home, "/", "Home"),
        (Page::Jobs, "/jobs", "Jobs"),
        (Page::Job, "/job", "Job"),
        (Page::Profile, "/profile", "Profile"),
        (Page::Other, "/other", "Other"),
    ] {
        reporter.page(page);
        let request = next(&received);
        let (_, body) = request.split_once("\r\n\r\n").unwrap();
        assert_eq!(
            serde_json::from_str::<Value>(body).unwrap()["payload"],
            json!({ "website": WEBSITE, "hostname": "axoflow", "url": url, "title": title })
        );
    }
}

/// A panic while an error is being reported runs the hook, which reports on the same thread. The clock runs at that
/// point, so it stands in for the hook here.
#[test]
fn an_error_reported_while_one_is_being_reported_is_dropped() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (lines, _) = log();
    let itself: Arc<OnceLock<Reporter>> = Arc::default();
    let again = Arc::clone(&itself);
    let reads = AtomicU64::new(0);
    let reporter = Reporter::start_with_clock(
        Some(dsn(addr)),
        None,
        None,
        lines,
        Arc::new(move || {
            if reads.fetch_add(1, Ordering::SeqCst) == 0
                && let Some(reporter) = again.get()
            {
                reporter.error(Fault::JobPull);
            }
            Instant::now()
        }),
    );
    assert!(itself.set(reporter.clone()).is_ok());
    reporter.error(Fault::LeaseSweep);
    assert_eq!(event(&next(&received))["transaction"], "lease_sweep");
    nothing_more(&received);
}

/// The log line is written on the sender thread, so it stands in for a panic there.
#[test]
fn an_error_on_a_sender_thread_is_not_reported() {
    let (addr, received) = stand_in(Answer::Status(500, ""));
    let itself: Arc<OnceLock<Reporter>> = Arc::default();
    let again = Arc::clone(&itself);
    let (ran, logged) = channel();
    let reporter = Reporter::start(
        Some(dsn(addr)),
        None,
        None,
        Arc::new(move |_: &str| {
            if let Some(reporter) = again.get() {
                reporter.error(Fault::JobPull);
            }
            let _ = ran.send(());
        }),
    );
    assert!(itself.set(reporter.clone()).is_ok());
    reporter.error(Fault::LeaseSweep);
    next(&received);
    logged
        .recv_timeout(Duration::from_secs(10))
        .expect("the failure is logged");
    nothing_more(&received);
}

fn panic_at(line: u32) -> Fault {
    Fault::Panic {
        file: "src/x.rs".to_string(),
        line,
    }
}

fn browser_at(line: u32) -> Fault {
    Fault::Browser {
        page: Page::Job,
        name: ErrorName::Error,
        frames: vec![Frame::new("a.js", line, 1).unwrap()],
    }
}

/// A reporter for errors, with a clock the test moves, in seconds.
fn timed(addr: SocketAddr) -> (Reporter, Arc<AtomicU64>) {
    let (lines, _) = log();
    let start = Instant::now();
    let passed = Arc::new(AtomicU64::new(0));
    let read = Arc::clone(&passed);
    let reporter = Reporter::start_with_clock(
        Some(dsn(addr)),
        None,
        None,
        lines,
        Arc::new(move || start + Duration::from_secs(read.load(Ordering::SeqCst))),
    );
    (reporter, passed)
}

#[test]
fn a_full_memory_takes_no_new_error_until_old_ones_make_room() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (reporter, passed) = timed(addr);
    // One at a time, so that the queue of 64 is never what drops one.
    for line in 1..=256 {
        reporter.error(panic_at(line));
        next(&received);
    }
    reporter.error(panic_at(257));
    nothing_more(&received);
    passed.store(600, Ordering::SeqCst);
    reporter.error(panic_at(257));
    assert_eq!(
        event(&next(&received))["fingerprint"][2],
        json!("src/x.rs:257")
    );
}

#[test]
fn browser_errors_leave_room_for_the_backend_errors() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (reporter, passed) = timed(addr);
    for line in 1..=128 {
        reporter.error(browser_at(line));
        next(&received);
    }
    reporter.error(browser_at(129));
    nothing_more(&received);
    reporter.error(Fault::LeaseSweep);
    assert_eq!(event(&next(&received))["transaction"], "lease_sweep");
    passed.store(600, Ordering::SeqCst);
    reporter.error(browser_at(129));
    assert_eq!(event(&next(&received))["transaction"], "job");
}

/// AC15: scoring reports one fixed kind, with no text of its own.
#[test]
fn a_scoring_fault_is_one_fixed_kind() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (lines, _) = log();
    let reporter = Reporter::start(Some(dsn(addr)), None, None, lines);
    reporter.error(Fault::JobScoring);
    let event = event(&next(&received));
    assert_eq!(event["transaction"], "job_scoring");
    assert_eq!(event["exception"]["values"][0]["type"], "job_scoring");
    assert_eq!(
        event["exception"]["values"][0]["value"],
        "Match scoring failed."
    );
}

#[test]
fn a_letter_writing_fault_is_one_fixed_kind() {
    let (addr, received) = stand_in(Answer::Status(200, "{}"));
    let (lines, _) = log();
    let reporter = Reporter::start(Some(dsn(addr)), None, None, lines);
    reporter.error(Fault::LetterWriting);
    let event = event(&next(&received));
    assert_eq!(event["transaction"], "letter_writing");
    assert_eq!(
        event["exception"]["values"][0]["value"],
        "Writing a letter failed."
    );
}
