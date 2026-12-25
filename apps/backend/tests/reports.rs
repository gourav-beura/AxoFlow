//! Reporting as the app does it (docs/adr/0057-reporting-through-the-backend.md): the settings (AC1, AC9), a failing
//! dashboard request (AC2), the lease sweep, the job pull and a panic (AC3), the report route (AC6), services that are
//! down (AC7) and the check command (AC10). Local listeners stand in for GlitchTip and Umami, so no test reaches
//! either. Every value here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, Instant};

use axoflow_backend::access::Access;
use axoflow_backend::dashboard::router;
use axoflow_backend::pull::{self, ReadFeed, seed_boards};
use axoflow_backend::reports::{check_reporting, report_panics, start, with_reporter};
use axoflow_backend::server::sweep_leases;
use axoflow_backend::settings::{Dashboard, ReportingSettings};
use axoflow_db::Store;
use axoflow_feeds::FeedError;
use axoflow_pipeline::Job;
use axoflow_reporting::Reporter;
use axoflow_resume::ClaudeReader;
use serde_json::{Value, json};
use support::{SESSION_ACCOUNT, SESSION_COOKIE, fresh, server_pool, sign_in};

const LOGIN: &str = "dev@example.com";
const OWNER: &str = "owner@example.com";
const WEBSITE: &str = "00000000-1111-2222-3333-444444444444";

/// Listens on a free loopback port, hands each request's text to the test and answers 200.
fn stand_in() -> (SocketAddr, Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let (sent, received) = channel();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let _ = sent.send(read_request(&mut stream));
            let _ = write!(
                stream,
                "HTTP/1.1 200 x\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{{}}"
            );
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

/// The event inside a request: the envelope's third line.
fn event(request: &str) -> Value {
    let (_, body) = request.split_once("\r\n\r\n").unwrap();
    serde_json::from_str(body.lines().nth(2).unwrap()).unwrap()
}

fn lookup(values: &[(&str, &str)]) -> ReportingSettings {
    ReportingSettings::from_lookup(&|name: &str| {
        values
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| (*value).to_string())
    })
}

/// Settings that point both services at local stand-ins.
fn settings(errors: SocketAddr, views: SocketAddr) -> ReportingSettings {
    let dsn = format!("http://abc123@{errors}/errors/2");
    let url = format!("http://{views}/analytics");
    lookup(&[
        ("GLITCHTIP_DSN", &dsn),
        ("UMAMI_URL", &url),
        ("UMAMI_WEBSITE_ID", WEBSITE),
    ])
}

/// Serves the dashboard with reporting, for the signed-in owner of `store`.
async fn serve(store: Store, reporter: Reporter) -> SocketAddr {
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(store, None, access, None::<ClaudeReader>, None, false);
    let app = with_reporter(app, reporter);
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

/// One request on a fresh socket. Returns the status and the body.
async fn send(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> (u16, String) {
    let mut request = format!("{method} {path} HTTP/1.1\r\nHost: {addr}\r\n");
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str(&format!(
        "Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    ));
    tokio::task::spawn_blocking(move || {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut answer = String::new();
        stream.read_to_string(&mut answer).unwrap();
        let status = answer.split_whitespace().nth(1).unwrap().parse().unwrap();
        let body = answer.split_once("\r\n\r\n").unwrap().1.to_string();
        (status, body)
    })
    .await
    .unwrap()
}

async fn read(addr: SocketAddr, path: &str) -> (u16, String) {
    let headers = [
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", SESSION_COOKIE),
        SESSION_ACCOUNT,
    ];
    send(addr, "GET", path, &headers, "").await
}

async fn report(addr: SocketAddr, body: &str) -> (u16, String) {
    let origin = format!("http://{addr}");
    let headers = [
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", SESSION_COOKIE),
        SESSION_ACCOUNT,
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
    ];
    send(addr, "POST", "/api/reports", &headers, body).await
}

const PAGE: &str = r#"{"kind":"page","page":"jobs"}"#;
const ERROR: &str = r#"{"kind":"error","page":"job","name":"TypeError","frames":[{"file":"index-abc.js","line":3,"position":7}]}"#;

/// Makes every read of a job answer 500.
async fn break_jobs(options: sqlx::postgres::PgConnectOptions) {
    let pool = server_pool(options).await;
    sqlx::query("ALTER TABLE jobs RENAME TO jobs_gone")
        .execute(&pool)
        .await
        .unwrap();
}

#[tokio::test]
async fn ac1_with_nothing_set_reports_are_taken_and_dropped() {
    for values in [
        vec![],
        vec![
            ("GLITCHTIP_DSN", "  "),
            ("UMAMI_URL", ""),
            ("UMAMI_WEBSITE_ID", " "),
        ],
    ] {
        let settings = lookup(&values);
        assert!(settings.problems().is_empty());
        assert!(settings.glitchtip().is_none() && settings.umami().is_none());
        assert!(!start(&settings).takes_errors());
    }
    let (store, options) = fresh("reports off").await;
    sign_in(&store).await;
    let addr = serve(store, start(&lookup(&[]))).await;
    assert_eq!(report(addr, PAGE).await.0, 204);
    assert_eq!(report(addr, ERROR).await.0, 204);
    break_jobs(options).await;
    assert_eq!(read(addr, "/api/jobs/12").await.0, 500);
}

#[tokio::test]
async fn ac2_a_failing_request_is_reported_by_its_route_and_answers_as_before() {
    let (errors, got_error) = stand_in();
    let (views, got_view) = stand_in();
    let (store, options) = fresh("reports 500").await;
    sign_in(&store).await;
    let on = serve(store.clone(), start(&settings(errors, views))).await;
    let off = serve(store, Reporter::off()).await;
    break_jobs(options).await;

    let answered = read(on, "/api/jobs/12?q=secret").await;
    assert_eq!(answered.0, 500);
    assert_eq!(answered, read(off, "/api/jobs/12?q=secret").await);

    let request = next(&got_error);
    assert!(
        request.starts_with("POST /errors/api/2/envelope/ "),
        "{request}"
    );
    let event = event(&request);
    assert_eq!(event["transaction"], "GET /api/jobs/{id} 500");
    for absent in ["secret", "/12", OWNER, LOGIN, "jobs_gone"] {
        assert!(!request.contains(absent), "{absent}");
    }
    nothing_more(&got_error);
    nothing_more(&got_view);
}

#[tokio::test]
async fn a_page_view_and_a_browser_error_reach_their_services_with_no_account() {
    let (errors, got_error) = stand_in();
    let (views, got_view) = stand_in();
    let (store, _options) = fresh("reports route").await;
    sign_in(&store).await;
    let addr = serve(store, start(&settings(errors, views))).await;

    assert_eq!(report(addr, PAGE).await, (204, String::new()));
    assert_eq!(report(addr, ERROR).await.0, 204);
    let view = next(&got_view);
    assert!(view.contains(r#""url":"/jobs""#), "{view}");
    let error = next(&got_error);
    assert_eq!(event(&error)["exception"]["values"][0]["type"], "TypeError");
    for request in [&view, &error] {
        for absent in [OWNER, LOGIN, "__Host", "AxoFlow-Account"] {
            assert!(!request.contains(absent), "{absent}");
        }
    }
}

#[tokio::test]
async fn ac6_the_route_refuses_anything_else() {
    let (errors, got_error) = stand_in();
    let (views, got_view) = stand_in();
    let (store, _options) = fresh("reports refusals").await;
    sign_in(&store).await;
    let addr = serve(store, start(&settings(errors, views))).await;

    let frame = |file: &str| json!({ "file": file, "line": 1, "position": 1 });
    let error = |frames: Vec<Value>| {
        json!({ "kind": "error", "page": "job", "name": "Error", "frames": frames }).to_string()
    };
    let refused = [
        r#"{"kind":"page","page":"jobs","extra":1}"#.to_string(),
        r#"{"kind":"page","page":"secret"}"#.to_string(),
        r#"{"kind":"click","page":"jobs"}"#.to_string(),
        r#"{"kind":"error","page":"job","name":"Custom","frames":[]}"#.to_string(),
        r#"{"kind":"error","page":"job","name":"Error","frames":[],"message":"x"}"#.to_string(),
        error(vec![frame("a.js"); 11]),
        error(vec![frame("a/b.js")]),
        error(vec![frame("a.js?v=1")]),
        error(vec![frame("a@b.js")]),
        error(vec![frame("a b.js")]),
    ];
    for body in &refused {
        assert_eq!(report(addr, body).await.0, 400, "{body}");
    }
    let large = format!(r#"{{"kind":"page","page":"{}"}}"#, "x".repeat(9000));
    assert_eq!(report(addr, &large).await.0, 413);

    let json = ("Content-Type", "application/json");
    let origin = format!("http://{addr}");
    let no_session = [
        ("Tailscale-User-Login", LOGIN),
        ("Origin", origin.as_str()),
        json,
    ];
    assert_eq!(
        send(addr, "POST", "/api/reports", &no_session, PAGE)
            .await
            .0,
        401
    );
    let other_origin = [
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", SESSION_COOKIE),
        SESSION_ACCOUNT,
        ("Origin", "https://elsewhere.example"),
        json,
    ];
    assert_eq!(
        send(addr, "POST", "/api/reports", &other_origin, PAGE)
            .await
            .0,
        403
    );
    nothing_more(&got_error);
    nothing_more(&got_view);
}

#[tokio::test]
async fn ac3_a_failed_lease_sweep_and_a_stopped_job_pull_are_reported_by_code() {
    let (errors, got_error) = stand_in();
    let (views, _got_view) = stand_in();
    let reporter = start(&settings(errors, views));

    let (store, options) = fresh("reports sweep").await;
    store.set_lease_timing(2, 1).await.unwrap();
    sqlx::query("ALTER TABLE job_work RENAME TO job_work_gone")
        .execute(&server_pool(options).await)
        .await
        .unwrap();
    let sweep = tokio::spawn(sweep_leases(store, reporter.clone()));
    let request = tokio::task::spawn_blocking(move || (next(&got_error), got_error))
        .await
        .unwrap();
    sweep.abort();
    assert_eq!(event(&request.0)["transaction"], "lease_sweep");
    assert!(!request.0.contains("job_work"), "{}", request.0);
    let got_error = request.1;

    let (store, options) = fresh("reports pull").await;
    sqlx::query("ALTER TABLE application_answers RENAME TO application_answers_gone")
        .execute(&server_pool(options).await)
        .await
        .unwrap();
    let never: ReadFeed = Arc::new(
        |platform, board: &str, _now, _wants: &dyn Fn(&Job) -> bool| {
            Err(FeedError::Timeout {
                platform,
                board: board.to_string(),
            })
        },
    );
    let pulling = tokio::spawn(pull::run(
        store,
        seed_boards(),
        never,
        Duration::from_millis(50),
        reporter,
    ));
    let request = tokio::task::spawn_blocking(move || (next(&got_error), got_error))
        .await
        .unwrap();
    assert_eq!(event(&request.0)["transaction"], "job_pull");
    assert!(!request.0.contains("application_answers"), "{}", request.0);
    // The pull fails at every look, and the same error is sent once.
    nothing_more(&request.1);
    pulling.abort();
}

#[test]
fn ac3_a_panic_is_reported_by_file_and_line_and_the_hook_before_it_still_runs() {
    static RAN: AtomicBool = AtomicBool::new(false);
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        RAN.store(true, Ordering::SeqCst);
        before(info);
    }));
    let (errors, got_error) = stand_in();
    let (views, _got_view) = stand_in();
    report_panics(start(&settings(errors, views)));

    let line = line!() + 1;
    let ended = std::thread::spawn(|| panic!("ada@example.com")).join();

    assert!(ended.is_err());
    assert!(RAN.load(Ordering::SeqCst), "the previous hook ran");
    let request = next(&got_error);
    assert!(!request.contains("ada@example.com"), "{request}");
    let frames = event(&request)["exception"]["values"][0]["stacktrace"]["frames"].clone();
    assert_eq!(frames[0]["lineno"], line);
    assert!(
        frames[0]["filename"]
            .as_str()
            .unwrap()
            .ends_with("reports.rs")
    );
}

#[tokio::test]
async fn ac7_a_service_that_refuses_connections_leaves_requests_as_they_were() {
    let refused = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    let (views, got_view) = stand_in();
    let (store, _options) = fresh("reports down").await;
    sign_in(&store).await;
    let addr = serve(store, start(&settings(refused, views))).await;

    let began = Instant::now();
    assert_eq!(report(addr, ERROR).await.0, 204);
    assert_eq!(report(addr, PAGE).await.0, 204);
    assert_eq!(read(addr, "/api/jobs").await.0, 200);
    assert!(began.elapsed() < Duration::from_secs(5));
    next(&got_view);
}

#[test]
fn ac9_a_wrong_setting_turns_that_service_off_and_is_named_without_its_value() {
    let dsn = "https://abc123@host.example/0123456789abcdef0123456789abcdef";
    let good = "https://abc123@host.example/2";
    let url = "https://host.example/analytics";
    let problems = |values: &[(&str, &str)]| -> Vec<String> {
        lookup(values)
            .problems()
            .iter()
            .map(ToString::to_string)
            .collect()
    };

    for wrong in [
        dsn,
        "https://host.example/2",
        "https://abc123@host.example/0",
        "http://abc123@host.example/2",
    ] {
        let settings = lookup(&[
            ("GLITCHTIP_DSN", wrong),
            ("UMAMI_URL", url),
            ("UMAMI_WEBSITE_ID", WEBSITE),
        ]);
        assert!(settings.glitchtip().is_none(), "{wrong}");
        assert!(settings.umami().is_some(), "the other service works");
        assert_eq!(settings.problems().len(), 1, "{wrong}");
        let line = settings.problems()[0].to_string();
        assert!(line.starts_with("GLITCHTIP_DSN "), "{line}");
        assert!(!line.contains("abc123") && !line.contains("0123456789"));
    }

    let wrong_id = problems(&[("UMAMI_URL", url), ("UMAMI_WEBSITE_ID", "site-secret")]);
    assert_eq!(wrong_id.len(), 1);
    assert!(wrong_id[0].starts_with("UMAMI_WEBSITE_ID ") && !wrong_id[0].contains("site-secret"));
    let wrong_url = problems(&[
        ("UMAMI_URL", "https://user@host.example"),
        ("UMAMI_WEBSITE_ID", WEBSITE),
    ]);
    assert_eq!(wrong_url.len(), 1);
    assert!(wrong_url[0].starts_with("UMAMI_URL "));
    assert_eq!(
        problems(&[("UMAMI_URL", url)]),
        ["UMAMI_WEBSITE_ID is not set"]
    );
    assert_eq!(
        problems(&[("UMAMI_WEBSITE_ID", WEBSITE)]),
        ["UMAMI_URL is not set"]
    );

    let settings = lookup(&[
        ("GLITCHTIP_DSN", good),
        ("UMAMI_URL", url),
        ("UMAMI_WEBSITE_ID", WEBSITE),
    ]);
    let shown = format!("{settings:?}");
    assert!(
        !shown.contains("host.example") && !shown.contains(WEBSITE) && !shown.contains("abc123")
    );
}

#[tokio::test]
async fn ac10_the_check_sends_one_of_each_and_fails_when_one_is_not_sent() {
    let (errors, got_error) = stand_in();
    let (views, got_view) = stand_in();
    assert_eq!(check_reporting(settings(errors, views)).await, Ok(()));
    assert_eq!(
        event(&next(&got_error))["tags"],
        json!({ "source": "check" })
    );
    assert!(next(&got_view).contains(r#""url":"/check""#));

    let refused = TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap();
    assert!(check_reporting(settings(refused, views)).await.is_err());
}
