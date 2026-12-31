//! The dashboard listener (AC1 to AC10, and the settings of AC8): the two job endpoints in the contract's shape, the
//! Tailscale and host check in front of every request, the built files on the same origin, the listeners kept apart, and a database
//! fault that carries no detail. The requests are plain HTTP over a socket, so each test controls every header.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use axoflow_backend::access::Access;
use axoflow_backend::dashboard::router;
use axoflow_backend::files::Files;
use axoflow_backend::server::{DashboardEndpoint, run_all};
use axoflow_backend::session::hash_secret;
use axoflow_backend::settings::{Config, ConfigError, Dashboard, check_stand_in, valid_login};
use axoflow_backend::stations::stand_in::StandIns;
use axoflow_backend::tracing::Tracer;
use axoflow_db::{BoardResult, BoardSave, Posting, SeenPosting, Store};
use axoflow_pipeline::answers::{Change, Reply};
use axoflow_pipeline::stage::Step;
use axoflow_reporting::Reporter;
use axoflow_resume::ClaudeReader;
use support::db::{act_with, raw_insert_with, salary};
use support::{
    SESSION_ACCOUNT, SESSION_COOKIE, TOKEN, act, fresh, new_job, server_pool, sign_in, station,
    to_awaiting, you,
};
use tokio::net::TcpListener;

const LOGIN: &str = "dev@example.com";

/// One HTTP answer: the status, the header lines in lower case, and the body.
struct Answer {
    status: u16,
    headers: String,
    body: String,
    /// The body as it arrived, without the framing of a chunked answer.
    bytes: Vec<u8>,
}

impl Answer {
    fn header(&self, name: &str) -> Option<String> {
        self.headers.lines().find_map(|line| {
            line.strip_prefix(&format!("{name}:"))
                .map(|value| value.trim().to_string())
        })
    }
}

/// Sends one request on a fresh socket and reads the whole answer. `headers` are sent as given; the request is HTTP/1.1
/// with `Connection: close`.
async fn raw(addr: SocketAddr, method: &str, path: &str, headers: &[(&str, &str)]) -> Answer {
    raw_with(addr, method, path, headers, "").await
}

/// As `raw`, with a body sent after the headers.
async fn raw_with(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> Answer {
    let mut request = format!("{method} {path} HTTP/1.1\r\n");
    let mut has_host = false;
    for (name, value) in headers {
        has_host |= name.eq_ignore_ascii_case("host");
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    if !has_host {
        request.push_str(&format!("Host: {addr}\r\n"));
    }
    request.push_str("Connection: close\r\n\r\n");
    request.push_str(body);
    tokio::task::spawn_blocking(move || {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).unwrap();
        let split = bytes
            .windows(4)
            .position(|window| window == b"\r\n\r\n")
            .unwrap();
        let head = String::from_utf8_lossy(&bytes[..split]).to_string();
        let mut body = bytes[split + 4..].to_vec();
        if head
            .to_ascii_lowercase()
            .contains("transfer-encoding: chunked")
        {
            body = dechunk(&body);
        }
        let status = head
            .split_whitespace()
            .nth(1)
            .and_then(|code| code.parse::<u16>().ok())
            .unwrap();
        Answer {
            status,
            headers: head
                .lines()
                .skip(1)
                .map(str::to_ascii_lowercase)
                .collect::<Vec<_>>()
                .join("\n"),
            body: String::from_utf8_lossy(&body).to_string(),
            bytes: body,
        }
    })
    .await
    .unwrap()
}

/// The bytes of a chunked body.
fn dechunk(mut rest: &[u8]) -> Vec<u8> {
    let mut body = Vec::new();
    loop {
        let end = rest.windows(2).position(|pair| pair == b"\r\n").unwrap();
        let line = std::str::from_utf8(&rest[..end]).unwrap();
        let size = usize::from_str_radix(line.trim(), 16).unwrap();
        if size == 0 {
            return body;
        }
        body.extend_from_slice(&rest[end + 2..end + 2 + size]);
        rest = &rest[end + 2 + size + 2..];
    }
}

/// Unpacks a gzip body with Node, so the tests need no gzip crate.
fn gunzip(bytes: &[u8]) -> String {
    let script = "const fs = require('node:fs'); \
                  process.stdout.write(require('node:zlib').gunzipSync(fs.readFileSync(0)));";
    let mut child = Command::new("node")
        .args(["-e", script])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .expect("node unpacks the body");
    child.stdin.take().unwrap().write_all(bytes).unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success(), "the body is not gzip");
    String::from_utf8(output.stdout).unwrap()
}

/// The owner's request with more headers.
async fn as_owner_with(addr: SocketAddr, path: &str, extra: &[(&str, &str)]) -> Answer {
    let mut headers = vec![
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", SESSION_COOKIE),
        SESSION_ACCOUNT,
    ];
    headers.extend_from_slice(extra);
    raw(addr, "GET", path, &headers).await
}

/// A request with the owner's login, the owner's session and the dashboard's loopback host.
async fn as_owner(addr: SocketAddr, method: &str, path: &str) -> Answer {
    raw(
        addr,
        method,
        path,
        &[
            ("Tailscale-User-Login", LOGIN),
            ("Cookie", SESSION_COOKIE),
            SESSION_ACCOUNT,
        ],
    )
    .await
}

fn access_for(hosts: Vec<String>) -> Access {
    Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts,
        files: None,
    })
}

/// Creates the owner's account, serves the dashboard router on a loopback port and returns its address.
async fn serve_dashboard(store: Store, files: Option<Files>, hosts: Vec<String>) -> SocketAddr {
    sign_in(&store).await;
    let app = router(
        store,
        files,
        access_for(hosts),
        None::<ClaudeReader>,
        None,
        false,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

/// Checks a JSON body against a named schema in openapi.json, with the package's own validator.
fn validates(schema: &str, body: &str) {
    let script = concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/api/scripts/validate-response.mjs"
    );
    let mut child = Command::new("node")
        .arg(script)
        .arg(schema)
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .expect("node runs the contract validator");
    child
        .stdin
        .take()
        .unwrap()
        .write_all(body.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{schema} rejected the body: {}\n{body}",
        String::from_utf8_lossy(&output.stderr)
    );
}

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// A folder of built files: an index page, one script, and a file outside the folder that no path may reach.
fn built_folder() -> (PathBuf, PathBuf) {
    let base = std::env::temp_dir().join(format!(
        "axoflow-dashboard-{}-{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed)
    ));
    let root = base.join("dist");
    std::fs::create_dir_all(root.join("assets")).unwrap();
    std::fs::write(
        root.join("index.html"),
        "<!doctype html><title>board</title>",
    )
    .unwrap();
    std::fs::write(root.join("assets").join("app.js"), "console.log(1);").unwrap();
    let secret = base.join("secret.txt");
    std::fs::write(&secret, "outside the folder").unwrap();
    (root, base)
}

#[tokio::test]
async fn ac1_the_list_is_the_contract_newest_first_with_the_empty_fields() {
    let (store, _) = fresh("ac1 list").await;
    let first = store
        .add(new_job("https://example.com/ac1-first"))
        .await
        .unwrap();
    let second = store
        .add(new_job("https://example.com/ac1-second"))
        .await
        .unwrap();
    store.set_job_paused(second.id, true).await.unwrap();
    let addr = serve_dashboard(store.clone(), None, Vec::new()).await;

    let answer = as_owner(addr, "GET", "/api/jobs").await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    assert_eq!(
        answer.header("content-type").as_deref(),
        Some("application/json")
    );
    assert_eq!(answer.header("cache-control").as_deref(), Some("no-store"));
    assert_eq!(
        answer.header("x-content-type-options").as_deref(),
        Some("nosniff")
    );
    validates("JobsResponse", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    let jobs = body["jobs"].as_array().unwrap();
    let ids: Vec<&str> = jobs.iter().map(|job| job["id"].as_str().unwrap()).collect();
    assert_eq!(ids, vec![second.id.to_string(), first.id.to_string()]);
    assert_eq!(jobs[0]["paused"], true);
    assert_eq!(jobs[1]["paused"], false);
    assert_eq!(jobs[0]["platform"], "greenhouse");
    assert_eq!(jobs[0]["source"], "test");
    assert!(jobs[0]["remote"].is_null());
    assert_eq!(jobs[0]["flags"], serde_json::json!([]));
    assert!(jobs[0]["foundAt"].as_str().unwrap().ends_with('Z'));

    let empty_store = fresh("ac1 empty").await.0;
    let empty = serve_dashboard(empty_store, None, Vec::new()).await;
    let answer = as_owner(empty, "GET", "/api/jobs").await;
    validates("JobsResponse", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    assert_eq!(body["jobs"], serde_json::json!([]));
    assert_eq!(body["pull"]["on"], false);
    assert_eq!(body["pull"]["titlesSaved"], false);
}

/// Job ingest part 3, AC7: a job is remote when its stored location says so.
#[tokio::test]
async fn the_list_and_the_job_page_say_which_jobs_are_remote() {
    let (store, _) = fresh("dashboard remote").await;
    let places = [
        (Some("Austin, TX (Remote)"), true),
        (Some("US-Remote"), true),
        (Some("Toronto · Remote - Canada"), true),
        (Some("Austin, TX"), false),
        (Some("Remotely Town"), false),
        (None, false),
    ];
    let mut stored = Vec::new();
    for (at, (location, remote)) in places.iter().enumerate() {
        let mut new = new_job(&format!("https://example.com/remote-{at}"));
        new.posting.location = location.map(str::to_string);
        let expected = if *remote {
            serde_json::json!(true)
        } else {
            serde_json::Value::Null
        };
        stored.push((store.add(new).await.unwrap().id.to_string(), expected));
    }
    let addr = serve_dashboard(store, None, Vec::new()).await;

    let answer = as_owner(addr, "GET", "/api/jobs").await;
    validates("JobsResponse", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    let jobs = body["jobs"].as_array().unwrap();
    for (id, expected) in &stored {
        let listed = jobs.iter().find(|job| job["id"] == id.as_str()).unwrap();
        assert_eq!(&listed["remote"], expected, "{listed}");
        let answer = as_owner(addr, "GET", &format!("/api/jobs/{id}")).await;
        validates("Application", &answer.body);
        let page: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
        assert_eq!(&page["job"]["remote"], expected, "{page}");
    }
}

#[tokio::test]
async fn ac2_one_application_validates_with_its_history_and_the_posting() {
    let (store, _) = fresh("ac2 application").await;
    let id = to_awaiting(&store, "https://example.com/ac2-application").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let addr = serve_dashboard(store, None, Vec::new()).await;

    let answer = as_owner(addr, "GET", &format!("/api/jobs/{id}")).await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    assert_eq!(answer.header("cache-control").as_deref(), Some("no-store"));
    validates("Application", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    assert_eq!(body["job"]["stage"], "ready");
    assert_eq!(
        body["posting"]["url"],
        "https://example.com/ac2-application"
    );
    assert_eq!(body["history"][0]["text"], "found by the feed");
    assert_eq!(body["history"][0]["by"], "scout");
    let last = body["history"].as_array().unwrap().last().unwrap();
    assert_eq!(last["by"], "you");
    assert_eq!(last["verdict"], serde_json::Value::Null);
    assert_eq!(body["replies"], serde_json::json!([]));
    assert!(body["brief"].is_null() && body["proof"].is_null());
}

#[tokio::test]
async fn ac3_an_unknown_or_non_canonical_id_is_a_contract_404() {
    let (store, _) = fresh("ac3 ids").await;
    let id = store
        .add(new_job("https://example.com/ac3"))
        .await
        .unwrap()
        .id;
    let addr = serve_dashboard(store, None, Vec::new()).await;

    let missing = as_owner(addr, "GET", "/api/jobs/999999").await;
    assert_eq!(missing.status, 404);
    validates("Error", &missing.body);
    assert_eq!(
        missing.body,
        "{\"code\":\"not_found\",\"message\":\"No job has this id.\"}"
    );
    for text in ["j_001", "0", "-1", "007", "9223372036854775808"] {
        let answer = as_owner(addr, "GET", &format!("/api/jobs/{text}")).await;
        assert_eq!(answer.status, 404, "{text}: {}", answer.body);
        assert!(answer.body.contains("not_found"), "{text}");
    }
    // An ID that is not UTF-8 once decoded is one more unknown job: the contract's 404, never a 400.
    for text in ["%FF", "1%C0", "%E2%28%A1"] {
        let answer = as_owner(addr, "GET", &format!("/api/jobs/{text}")).await;
        assert_eq!(answer.status, 404, "{text}: {}", answer.body);
        validates("Error", &answer.body);
        assert!(answer.body.contains("not_found"), "{text}");
    }
    let stored = as_owner(addr, "GET", &format!("/api/jobs/{id}")).await;
    assert_eq!(stored.status, 200);
}

/// AC1: the whole value table, on one job for each case it names.
#[tokio::test]
async fn ac1_every_value_in_the_list_follows_the_table() {
    let (store, options) = fresh("ac1 table").await;
    let add = |url: &'static str| {
        let store = store.clone();
        async move { store.add(new_job(url)).await.unwrap().id }
    };
    let awaiting = |url: &'static str| {
        let store = store.clone();
        async move { to_awaiting(&store, url).await }
    };

    // Only a guided job is one you can report as submitted yourself.
    let awaiting_guided = |url: &'static str| {
        let store = store.clone();
        async move {
            let mut new = new_job(url);
            new.guided = true;
            let id = store.add(new).await.unwrap().id;
            for (step, by) in [
                (Step::Shortlist, "scout"),
                (Step::DraftWritten, "writer"),
                (Step::ReviewPassed, "reviewer"),
            ] {
                store.act(id, &act(step, station(by))).await.unwrap();
            }
            id
        }
    };

    // A link you sent, with no company and no title.
    let mut link = new_job("https://example.com/table-link");
    link.posting.company = None;
    link.posting.title = None;
    link.posting.location = Some("Remote".to_string());
    link.sent_by_you = true;
    link.by = you();
    let link = store.add(link).await.unwrap().id;
    let mut guided = new_job("https://example.com/table-guided");
    guided.guided = true;
    let guided = store.add(guided).await.unwrap().id;
    // A stored reason on a stage that does not show one.
    let shortlisted = add("https://example.com/table-shortlisted").await;
    store
        .act(
            shortlisted,
            &act_with(Step::Shortlist, station("scout"), "not shown"),
        )
        .await
        .unwrap();
    let skipped = awaiting("https://example.com/table-skipped").await;
    store
        .act(skipped, &act_with(Step::Skip, you(), "too far"))
        .await
        .unwrap();
    let blank = awaiting("https://example.com/table-blank").await;
    store
        .act(blank, &act_with(Step::Skip, you(), "   "))
        .await
        .unwrap();
    let needs_you = awaiting("https://example.com/table-needs-you").await;
    store
        .act(
            needs_you,
            &act_with(Step::NeedsYou, station("filler"), "a question"),
        )
        .await
        .unwrap();
    let failed = awaiting("https://example.com/table-failed").await;
    store.act(failed, &act(Step::Approve, you())).await.unwrap();
    store
        .act(
            failed,
            &act_with(Step::Fail, station("filler"), "the form broke"),
        )
        .await
        .unwrap();
    let submitted = awaiting_guided("https://example.com/table-submitted").await;
    store
        .act(submitted, &act(Step::Approve, you()))
        .await
        .unwrap();
    store
        .act(submitted, &act(Step::YouSubmitted, you()))
        .await
        .unwrap();
    let confirmed = awaiting_guided("https://example.com/table-confirmed").await;
    store
        .act(confirmed, &act(Step::Approve, you()))
        .await
        .unwrap();
    store
        .act(confirmed, &act(Step::YouSubmitted, you()))
        .await
        .unwrap();
    store
        .act(confirmed, &act(Step::ConfirmationEmail, station("mail")))
        .await
        .unwrap();

    let addr = serve_dashboard(store, None, Vec::new()).await;
    let answer = as_owner(addr, "GET", "/api/jobs").await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    validates("JobsResponse", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    let jobs = body["jobs"].as_array().unwrap();
    assert_eq!(jobs.len(), 9);
    let job = |id: i64| {
        jobs.iter()
            .find(|job| job["id"].as_str() == Some(&id.to_string()))
            .unwrap()
            .clone()
    };
    let pool = server_pool(options).await;
    let submitted_row = |id: i64| {
        let pool = pool.clone();
        async move {
            sqlx::query_scalar::<_, i64>(
                "SELECT at_ms FROM job_history WHERE job_id = $1 AND to_stage = 'submitted' ORDER BY id DESC LIMIT 1",
            )
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap()
        }
    };

    assert_eq!(job(link)["source"], "You sent a link");
    assert_eq!(job(link)["company"], serde_json::Value::Null);
    assert_eq!(job(link)["title"], serde_json::Value::Null);
    assert_eq!(job(link)["location"], "Remote");
    assert_eq!(job(guided)["source"], "test");
    assert_eq!(job(guided)["company"], "Acme");
    assert_eq!(job(guided)["title"], "Engineer");
    assert_eq!(job(guided)["guided"], true);
    assert_eq!(job(link)["guided"], false);

    for (id, stage, reason) in [
        (link, "found", None),
        (shortlisted, "shortlisted", None),
        (skipped, "skipped", Some("too far")),
        (blank, "skipped", None),
        (needs_you, "needs_you", Some("a question")),
        (failed, "failed", Some("the form broke")),
        (submitted, "submitted", None),
        (confirmed, "confirmed", None),
    ] {
        let card = job(id);
        assert_eq!(card["stage"], stage);
        assert_eq!(card["reason"], serde_json::json!(reason), "{stage}");
        let sent = stage == "submitted" || stage == "confirmed";
        assert_eq!(
            card["outcome"],
            serde_json::json!(sent.then_some("pending")),
            "{stage}"
        );
        if sent {
            let at = axoflow_backend::dashboard::rfc3339(submitted_row(id).await).unwrap();
            assert_eq!(card["submittedAt"], at, "{stage}");
        } else {
            assert!(card["submittedAt"].is_null(), "{stage}");
        }
        for empty in ["score", "activity", "briefVersion"] {
            assert!(card[empty].is_null(), "{empty}");
        }
        // Only the link's posting says remote (job ingest part 3, AC7).
        assert_eq!(
            card["remote"],
            serde_json::json!((id == link).then_some(true))
        );
        assert_eq!(card["flags"], serde_json::json!([]));
    }
}

/// AC2: what the page adds to the card, on one application: the posting's text, date and salary, the history text when
/// the reason is blank, and a stored row the rules refuse.
#[tokio::test]
async fn ac2_the_posting_values_the_blank_reason_and_an_unreadable_row() {
    let (store, options) = fresh("ac2 values").await;
    let mut new = new_job("https://example.com/ac2-values");
    new.posting.description = Some("<b>Plain</b> text".to_string());
    // 2026-12-10T00:00:00Z
    new.posting.posted_at = Some(1_796_860_800_000.0);
    new.posting.salary = Some(salary());
    let id = store.add(new).await.unwrap().id;
    store
        .act(id, &act_with(Step::Shortlist, station("scout"), "  "))
        .await
        .unwrap();
    store
        .act(id, &act_with(Step::DraftWritten, station("writer"), ""))
        .await
        .unwrap();
    let pool = server_pool(options).await;
    // A state no rule accepts: a failed job cannot have left from `with_you`.
    let bad = raw_insert_with(
        &pool,
        "https://example.com/ac2-bad",
        "failed",
        Some("with_you"),
        false,
        true,
    )
    .await
    .unwrap();
    let addr = serve_dashboard(store, None, Vec::new()).await;

    let answer = as_owner(addr, "GET", &format!("/api/jobs/{id}")).await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    validates("Application", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    assert_eq!(body["posting"]["description"], "<b>Plain</b> text");
    assert_eq!(body["posting"]["postedAt"], "2026-12-10T00:00:00.000Z");
    assert_eq!(
        body["posting"]["salary"],
        serde_json::json!({"min": 100, "max": 120, "currency": "USD"})
    );
    assert_eq!(body["history"][1]["text"], "shortlist");
    assert_eq!(body["history"][2]["text"], "draft written");

    let unreadable = as_owner(addr, "GET", &format!("/api/jobs/{bad}")).await;
    assert_eq!(unreadable.status, 500, "{}", unreadable.body);
    validates("Error", &unreadable.body);
    assert!(unreadable.body.contains("internal"));
    assert!(!unreadable.body.contains("with_you"), "{}", unreadable.body);
    let list = as_owner(addr, "GET", "/api/jobs").await;
    let list: serde_json::Value = serde_json::from_str(&list.body).unwrap();
    assert_eq!(list["jobs"].as_array().unwrap().len(), 1);
}

/// AC2: the job and its history come from one snapshot. The first read is held, after its snapshot is taken, while a
/// history row is committed; the history read that follows must not see that row.
#[tokio::test]
async fn ac2_the_job_and_its_history_are_read_from_one_snapshot() {
    let (store, options) = fresh("ac2 snapshot").await;
    let id = store
        .add(new_job("https://example.com/ac2-snapshot"))
        .await
        .unwrap()
        .id;
    let pool = server_pool(options).await;
    // The job read joins job_work, so a view in its place makes that read wait on the lock below. The history read
    // does not touch job_work.
    for statement in [
        "ALTER TABLE job_work RENAME TO job_work_table",
        "CREATE VIEW job_work AS SELECT * FROM job_work_table \
         WHERE (SELECT pg_advisory_xact_lock_shared(7))::text = ''",
    ] {
        sqlx::query(statement).execute(&pool).await.unwrap();
    }
    let addr = serve_dashboard(store, None, Vec::new()).await;

    let mut writer = pool.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock(7)")
        .execute(&mut *writer)
        .await
        .unwrap();
    let path = format!("/api/jobs/{id}");
    let request = tokio::spawn(async move { as_owner(addr, "GET", &path).await });
    let mut waiting = 0_i64;
    for _ in 0..500 {
        waiting = sqlx::query_scalar(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted \
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        )
        .fetch_one(&mut *writer)
        .await
        .unwrap();
        if waiting > 0 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(waiting, 1, "the job read is waiting");
    sqlx::query(
        "INSERT INTO job_history (job_id, at_ms, who, action, from_stage, to_stage, reason) \
         SELECT job_id, at_ms, who, action, from_stage, to_stage, 'written during the read' \
         FROM job_history WHERE job_id = $1",
    )
    .bind(id)
    .execute(&mut *writer)
    .await
    .unwrap();
    writer.commit().await.unwrap();

    let answer = request.await.unwrap();
    assert_eq!(answer.status, 200, "{}", answer.body);
    assert!(
        !answer.body.contains("written during the read"),
        "{}",
        answer.body
    );
    let after = as_owner(addr, "GET", &format!("/api/jobs/{id}")).await;
    assert!(
        after.body.contains("written during the read"),
        "{}",
        after.body
    );
}

/// AC4: a refused request reads nothing. The table is locked against every reader, so a request that read it would
/// wait for the lock and time out.
#[tokio::test]
async fn ac4_a_refused_request_does_not_read_the_store() {
    let (store, options) = fresh("ac4 no read").await;
    let addr = serve_dashboard(store, None, Vec::new()).await;
    let pool = server_pool(options).await;
    let mut lock = pool.begin().await.unwrap();
    sqlx::query("LOCK TABLE jobs, job_work, job_history IN ACCESS EXCLUSIVE MODE")
        .execute(&mut *lock)
        .await
        .unwrap();
    for path in ["/api/jobs", "/api/jobs/1"] {
        for headers in [vec![], vec![("Tailscale-User-Login", "")]] {
            let answer =
                tokio::time::timeout(Duration::from_secs(5), raw(addr, "GET", path, &headers))
                    .await
                    .expect("a refusal does not wait for the database");
            assert_eq!(answer.status, 403, "{path}");
        }
    }
    lock.rollback().await.unwrap();
}

/// The refusals (AC4, and accounts AC7): every path and method, with no login, an empty one, two, a list, and a
/// Tailscale-encoded value. Each gets 403 with the contract's `forbidden` error, and no login is in the answer.
#[tokio::test]
async fn ac4_only_a_tailscale_user_is_answered_on_every_path_and_method() {
    let (store, _) = fresh("ac4 login").await;
    let (root, base) = built_folder();
    let files = Files::open(&root).unwrap();
    let addr = serve_dashboard(store.clone(), Some(files), Vec::new()).await;

    let bad_logins: Vec<Vec<(&str, &str)>> = vec![
        vec![],
        vec![("Tailscale-User-Login", "")],
        vec![("Tailscale-User-Login", "not-a-login")],
        vec![("Tailscale-User-Login", "a@example.com, b@example.com")],
        vec![
            ("Tailscale-User-Login", LOGIN),
            ("Tailscale-User-Login", LOGIN),
        ],
        vec![("Tailscale-User-Login", "=?utf-8?q?dev=40example.com?=")],
    ];
    let paths = [
        "/",
        "/index.html",
        "/assets/app.js",
        "/api/jobs",
        "/api/jobs/1",
        "/api/session",
        "/api/unknown",
        "/mcp",
    ];
    for login in &bad_logins {
        for path in paths {
            for method in ["GET", "POST"] {
                let mut headers = login.clone();
                headers.push(("Cookie", SESSION_COOKIE));
                let answer = raw(addr, method, path, &headers).await;
                assert_eq!(
                    answer.status, 403,
                    "{method} {path} {headers:?}: {}",
                    answer.body
                );
                assert_eq!(answer.body, axoflow_backend::access::FORBIDDEN_BODY);
                assert!(!answer.body.contains("example.com"), "{}", answer.body);
            }
        }
    }
    let forbidden: serde_json::Value =
        serde_json::from_str(axoflow_backend::access::FORBIDDEN_BODY).unwrap();
    assert_eq!(forbidden["code"], "forbidden");
    validates("Error", axoflow_backend::access::FORBIDDEN_BODY);

    // Any Tailscale user is let through, and the session then decides: without one only the built files are served.
    for login in [LOGIN, "other@example.com"] {
        let headers = [("Tailscale-User-Login", login)];
        let jobs = raw(addr, "GET", "/api/jobs", &headers).await;
        assert_eq!(jobs.status, 401, "{}", jobs.body);
        validates("Error", &jobs.body);
        for path in [
            "/api",
            "/api/jobs/1",
            "/api/profile",
            "/api/answers",
            "/api/unknown",
        ] {
            assert_eq!(raw(addr, "GET", path, &headers).await.status, 401, "{path}");
        }
        assert_eq!(raw(addr, "GET", "/", &headers).await.status, 200);
        assert_eq!(raw(addr, "GET", "/jobs/1", &headers).await.status, 200);
    }
    let _ = std::fs::remove_dir_all(base);
}

#[tokio::test]
async fn ac5_only_a_dashboard_host_name_or_a_loopback_name_is_accepted() {
    let (store, _) = fresh("ac5 host").await;
    let addr = serve_dashboard(
        store,
        None,
        vec!["cephilab.tail6bc98a.ts.net:8446".to_string()],
    )
    .await;
    let login = ("Tailscale-User-Login", LOGIN);
    let cookie = ("Cookie", SESSION_COOKIE);

    let tailnet = raw(
        addr,
        "GET",
        "/api/jobs",
        &[login, cookie, ("Host", "cephilab.tail6bc98a.ts.net:8446")],
    )
    .await;
    assert_eq!(tailnet.status, 200, "{}", tailnet.body);
    let loopback = raw(
        addr,
        "GET",
        "/api/jobs",
        &[login, cookie, ("Host", "localhost")],
    )
    .await;
    assert_eq!(loopback.status, 200);
    let ipv4 = raw(
        addr,
        "GET",
        "/api/jobs",
        &[login, cookie, ("Host", "127.0.0.1:9999")],
    )
    .await;
    assert_eq!(ipv4.status, 200);
    let ipv6 = raw(
        addr,
        "GET",
        "/api/jobs",
        &[login, cookie, ("Host", "[::1]:8131")],
    )
    .await;
    assert_eq!(ipv6.status, 200);

    for host in [
        "cephilab.tail6bc98a.ts.net",
        "cephilab.tail6bc98a.ts.net:8447",
        "evil.example.net:8446",
        "",
    ] {
        let answer = raw(addr, "GET", "/api/jobs", &[login, ("Host", host)]).await;
        assert_eq!(answer.status, 403, "host {host:?}");
        assert_eq!(answer.body, axoflow_backend::access::FORBIDDEN_BODY);
    }
    let twice = raw(
        addr,
        "GET",
        "/api/jobs",
        &[login, ("Host", "localhost"), ("Host", "localhost")],
    )
    .await;
    assert_eq!(twice.status, 403);
}

#[tokio::test]
async fn ac7_a_write_is_405_and_changes_nothing() {
    let (store, options) = fresh("ac7 writes").await;
    store.add(new_job("https://example.com/ac7")).await.unwrap();
    let addr = serve_dashboard(store.clone(), None, Vec::new()).await;
    let pool = server_pool(options).await;
    let count = "SELECT count(*) FROM jobs";
    let before: i64 = sqlx::query_scalar(count).fetch_one(&pool).await.unwrap();

    for path in ["/api/jobs", "/api/jobs/1"] {
        let answer = as_owner(addr, "POST", path).await;
        assert_eq!(answer.status, 405, "{path}");
    }
    let rows: i64 = sqlx::query_scalar(count).fetch_one(&pool).await.unwrap();
    assert_eq!(rows, before);
    assert_eq!(before, 1);
}

#[tokio::test]
async fn ac9_the_built_files_are_on_the_same_origin_and_stay_inside_the_folder() {
    let (store, _) = fresh("ac9 files").await;
    let (root, base) = built_folder();
    let files = Files::open(&root).unwrap();
    let addr = serve_dashboard(store, Some(files), Vec::new()).await;
    let owner = |path: &'static str| as_owner(addr, "GET", path);

    let page = owner("/").await;
    assert_eq!(page.status, 200);
    assert!(page.body.contains("board"));
    assert_eq!(
        page.header("content-type").as_deref(),
        Some("text/html; charset=utf-8")
    );

    let asset = owner("/assets/app.js").await;
    assert_eq!(asset.status, 200);
    assert_eq!(
        asset.header("content-type").as_deref(),
        Some("text/javascript; charset=utf-8")
    );

    let client_route = owner("/jobs/12").await;
    assert_eq!(client_route.status, 200);
    assert!(client_route.body.contains("board"));

    for path in ["/jobs/12/", "/review/"] {
        let with_slash = owner(path).await;
        assert_eq!(with_slash.status, 200, "{path}");
        assert!(with_slash.body.contains("board"), "{path}");
    }
    let two_slashes = owner("/jobs/12//").await;
    assert_eq!(two_slashes.status, 404);

    let missing = owner("/assets/missing.js").await;
    assert_eq!(missing.status, 404);

    let unknown_api = owner("/api/unknown").await;
    assert_eq!(unknown_api.status, 404);
    assert_eq!(
        unknown_api.body,
        "{\"code\":\"not_found\",\"message\":\"There is no such address in this API.\"}"
    );

    for path in [
        "/../secret.txt",
        "/%2e%2e/secret.txt",
        "/..%2fsecret.txt",
        "/assets/../../secret.txt",
        "/assets/%2e%2e/%2e%2e/secret.txt",
        "/%2e%2e%5csecret.txt",
    ] {
        let answer = as_owner(addr, "GET", path).await;
        assert!(
            !answer.body.contains("outside the folder"),
            "{path} reached a file outside the folder"
        );
        assert_ne!(answer.status, 200, "{path}");
    }
    let _ = std::fs::remove_dir_all(base);
}

#[tokio::test]
async fn ac9_a_folder_without_an_index_page_is_refused_by_name() {
    let base = std::env::temp_dir().join(format!("axoflow-no-index-{}", std::process::id()));
    std::fs::create_dir_all(&base).unwrap();
    let error = Files::open(&base).unwrap_err();
    assert!(error.contains("index.html"), "{error}");
    let _ = std::fs::remove_dir_all(base);
}

/// AC10: a database fault gives the contract's `internal` error with no SQL, address or stored text, and the next
/// request works again without a restart.
#[tokio::test]
async fn ac10_a_database_fault_is_internal_with_no_detail_and_recovers() {
    let (store, options) = fresh("ac10 fault").await;
    store
        .add(new_job("https://example.com/ac10"))
        .await
        .unwrap();
    let addr = serve_dashboard(store, None, Vec::new()).await;
    let pool = server_pool(options).await;

    sqlx::query("ALTER TABLE jobs RENAME TO jobs_away")
        .execute(&pool)
        .await
        .unwrap();
    let broken = as_owner(addr, "GET", "/api/jobs").await;
    assert_eq!(broken.status, 500, "{}", broken.body);
    assert_eq!(
        broken.body,
        "{\"code\":\"internal\",\"message\":\"Something went wrong on the server. Try again in a moment.\"}"
    );
    for word in ["jobs", "SELECT", "postgres", "password", "127.0.0.1"] {
        assert!(!broken.body.contains(word), "{word} in {}", broken.body);
    }
    let broken_job = as_owner(addr, "GET", "/api/jobs/1").await;
    assert_eq!(broken_job.status, 500);

    sqlx::query("ALTER TABLE jobs_away RENAME TO jobs")
        .execute(&pool)
        .await
        .unwrap();
    let recovered = as_owner(addr, "GET", "/api/jobs").await;
    assert_eq!(recovered.status, 200, "{}", recovered.body);
    validates("JobsResponse", &recovered.body);
}

/// AC6: the two listeners keep apart. The dashboard never reaches a tool, and the tools endpoint never returns jobs.
#[tokio::test]
async fn ac6_the_dashboard_and_the_tools_listener_stay_apart() {
    let (store, _) = fresh("ac6 listeners").await;
    store.add(new_job("https://example.com/ac6")).await.unwrap();
    sign_in(&store).await;
    let tools = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let tools_addr = tools.local_addr().unwrap();
    let dashboard_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dashboard_addr = dashboard_listener.local_addr().unwrap();
    let endpoint = DashboardEndpoint {
        listener: dashboard_listener,
        access: access_for(Vec::new()),
        files: None,
        parser: None::<ClaudeReader>,
        storage: None,
        pull_jobs: false,
        delegated_submit_master: false,
        tracer: Tracer::off(),
        reporter: Reporter::off(),
        scoring: Default::default(),
        writing: Default::default(),
    };
    let server = tokio::spawn(run_all(
        store,
        tools,
        TOKEN.to_string(),
        Vec::new(),
        Some(endpoint),
        StandIns,
        std::future::pending::<()>(),
        Duration::from_secs(1),
    ));
    tokio::time::sleep(Duration::from_millis(50)).await;

    let mcp_on_dashboard = raw(
        dashboard_addr,
        "POST",
        "/mcp",
        &[
            ("Tailscale-User-Login", LOGIN),
            ("Authorization", &format!("Bearer {TOKEN}")),
            ("Content-Type", "application/json"),
        ],
    )
    .await;
    assert_ne!(
        mcp_on_dashboard.status, 200,
        "the dashboard must not run a tool"
    );
    let jobs_on_tools = raw(
        tools_addr,
        "GET",
        "/api/jobs",
        &[("Authorization", &format!("Bearer {TOKEN}"))],
    )
    .await;
    assert_eq!(jobs_on_tools.status, 404);
    assert!(!jobs_on_tools.body.contains("example.com"));
    let jobs_on_dashboard = as_owner(dashboard_addr, "GET", "/api/jobs").await;
    assert_eq!(jobs_on_dashboard.status, 200);
    server.abort();
}

/// AC8: `serve` refuses a missing, blank or malformed dashboard setting and names it without its value. Nothing turns the
/// login check off.
#[test]
fn ac8_the_dashboard_settings_fail_closed_and_name_only_the_setting() {
    let base = [
        (
            "DATABASE_URL",
            "postgres://axoflow:secret-password@127.0.0.1:5432/axoflow",
        ),
        ("AXOFLOW_TOOLS_TOKEN", TOKEN),
        ("AXOFLOW_STATIONS", "stand-in"),
    ];
    let with = |extra: &[(&'static str, &'static str)]| -> Vec<(&'static str, &'static str)> {
        let mut pairs: Vec<(&str, &str)> = base.to_vec();
        pairs.extend_from_slice(extra);
        pairs
    };
    let read = |pairs: Vec<(&'static str, &'static str)>| {
        let owned: Vec<(String, String)> = pairs
            .into_iter()
            .map(|(key, value)| (key.to_string(), value.to_string()))
            .collect();
        Config::from_lookup(move |name| {
            owned
                .iter()
                .find(|(key, _)| key == name)
                .map(|(_, value)| value.clone())
        })
    };

    let good = read(with(&[("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com")])).unwrap();
    assert_eq!(good.dashboard.addr.to_string(), "127.0.0.1:8788");
    assert_eq!(good.dashboard.login, LOGIN);

    assert_eq!(
        read(with(&[])),
        Err(ConfigError::Missing("AXOFLOW_DASHBOARD_LOGIN"))
    );
    let blank = read(with(&[("AXOFLOW_DASHBOARD_LOGIN", "  ")])).unwrap_err();
    assert_eq!(blank, ConfigError::Missing("AXOFLOW_DASHBOARD_LOGIN"));
    for login in [
        "dev",
        "a@b@c",
        "dev @example.com",
        "dev\"@example.com",
        "dev$@example.com",
        "@example.com",
    ] {
        assert!(!valid_login(login), "{login}");
    }
    let bad_login = read(with(&[("AXOFLOW_DASHBOARD_LOGIN", "dev=x@example.com")])).unwrap_err();
    let text = bad_login.to_string();
    assert!(text.starts_with("AXOFLOW_DASHBOARD_LOGIN "), "{text}");
    assert!(!text.contains("dev=x"), "{text}");

    let public = read(with(&[
        ("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com"),
        ("AXOFLOW_DASHBOARD_ADDR", "0.0.0.0:8131"),
    ]))
    .unwrap_err();
    assert!(
        public.to_string().starts_with("AXOFLOW_DASHBOARD_ADDR "),
        "{public}"
    );
    let bad_hosts = read(with(&[
        ("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com"),
        ("AXOFLOW_DASHBOARD_HOSTS", "https://evil.example.net"),
    ]))
    .unwrap_err();
    assert!(
        bad_hosts
            .to_string()
            .starts_with("AXOFLOW_DASHBOARD_HOSTS "),
        "{bad_hosts}"
    );
    let with_files = read(with(&[
        ("AXOFLOW_DASHBOARD_LOGIN", "dev@example.com"),
        ("AXOFLOW_DASHBOARD_FILES", "/app/dashboard"),
    ]))
    .unwrap();
    assert_eq!(
        with_files.dashboard.files,
        Some(PathBuf::from("/app/dashboard"))
    );
}

#[test]
fn the_add_test_jobs_command_runs_only_with_the_stand_in_stations() {
    assert!(check_stand_in(Some("stand-in")).is_ok());
    for value in [Some("real"), Some(""), None] {
        assert!(check_stand_in(value).is_err(), "{value:?}");
    }
    let message = check_stand_in(Some("real")).unwrap_err().to_string();
    assert!(message.starts_with("AXOFLOW_STATIONS "), "{message}");
}

/// Job ingest AC13 and AC15: the list says where the pull stands, in the contract's shape, and gives a pulled job with
/// why it matched.
#[tokio::test]
async fn the_list_says_where_the_pull_stands() {
    let (store, _) = fresh("dashboard pull").await;
    let me = sign_in(&store).await;
    let now = store.now_ms().await.unwrap();
    let pull = store
        .begin_pull(1_000, now, 3, &[me.account_id])
        .await
        .unwrap()
        .unwrap();
    let app = router(
        store.clone(),
        None,
        access_for(Vec::new()),
        None::<ClaudeReader>,
        None,
        true,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let answer = as_owner(addr, "GET", "/api/jobs").await;
    validates("JobsResponse", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    assert_eq!(body["pull"]["on"], true);
    assert_eq!(body["pull"]["searched"], true);
    assert_eq!(
        body["pull"]["running"],
        serde_json::json!({"boardsRead": 0, "boards": 3})
    );
    assert!(body["pull"]["lastFinished"].is_null());
    assert!(body["pull"]["nextAt"].as_str().unwrap().ends_with('Z'));
    assert_eq!(body["pull"]["notShown"], 0);

    let held = answer.header("etag").unwrap().replacen("w/", "W/", 1);
    store.finish_pull(pull.id, now).await.unwrap();
    let answer = as_owner_with(addr, "/api/jobs", &[("If-None-Match", &held)]).await;
    assert_eq!(answer.status, 200, "a pull changed");
    assert_ne!(answer.header("etag").unwrap().replacen("w/", "W/", 1), held);
    validates("JobsResponse", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    assert!(body["pull"]["running"].is_null());
    assert_eq!(body["pull"]["lastFinished"]["boards"], 3);
}

/// A job the pull found for an account names the pull as its source, also when its posting was first added by hand
/// and so carries another source. The board counts the found jobs by that name.
#[tokio::test]
async fn a_pulled_job_on_a_posting_added_by_hand_names_the_pull_as_its_source() {
    let (store, options) = fresh("dashboard pulled source").await;
    let me = sign_in(&store).await;
    store
        .save_answers(
            &me,
            vec![Change {
                question: "target_titles".into(),
                country: None,
                from: None,
                to: Some(Reply::Answered {
                    values: vec!["Engineer".into()],
                }),
            }],
        )
        .await
        .unwrap();
    // A posting that was added by hand, and that this account has no job for.
    let url = "https://boards.greenhouse.io/acme/jobs/7";
    let pool = server_pool(options).await;
    sqlx::query(
        "INSERT INTO postings (platform, source, company, title, url, url_key) \
         VALUES ('greenhouse', 'by hand', 'acme', 'Engineer', $1, $2)",
    )
    .bind(url.to_string())
    .bind(support::db::key_of(url))
    .execute(&pool)
    .await
    .unwrap();
    let now = store.now_ms().await.unwrap();
    let pull = store
        .begin_pull(1_000, now, 1, &[me.account_id])
        .await
        .unwrap()
        .unwrap();
    let seen = SeenPosting {
        posting: Posting {
            platform: "greenhouse".into(),
            source: "company board".into(),
            requisition_id: None,
            company: Some("acme".into()),
            title: Some("Engineer".into()),
            url: url.into(),
            location: None,
            description: None,
            posted_at: None,
            salary: None,
        },
        matches: vec![(me.account_id, "matches target role \"Engineer\"".into())],
    };
    let counts = store
        .save_board(
            pull.id,
            now,
            BoardSave {
                platform: "greenhouse".into(),
                board: "acme".into(),
                tried_at_ms: now,
                result: BoardResult::Read,
                postings: vec![seen],
                candidates: vec![me.account_id],
                left_out: Vec::new(),
            },
        )
        .await
        .unwrap();
    assert_eq!((counts.postings_saved, counts.jobs_added), (0, 1));
    let stored: String = sqlx::query_scalar("SELECT source FROM postings")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(stored, "by hand");
    let app = router(
        store.clone(),
        None,
        access_for(Vec::new()),
        None::<ClaudeReader>,
        None,
        true,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let answer = as_owner(addr, "GET", "/api/jobs").await;

    validates("JobsResponse", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    assert_eq!(body["jobs"].as_array().unwrap().len(), 1);
    assert_eq!(body["jobs"][0]["source"], "company board");
}

/// Job ingest part 2, AC10: each person sees their own place first, on the board and the job page. Stored answers the
/// rules refuse leave the stored order.
#[tokio::test]
async fn each_person_sees_their_own_place_first() {
    let (store, options) = fresh("dashboard places").await;
    let ada = sign_in(&store).await;
    let token = format!("B{}", "A".repeat(42));
    let bob = support::db::account(
        &store,
        "bob@example.com",
        axoflow_backend::session::hash_secret(&token),
    )
    .await;
    for (who, place) in [(&ada, "Austin, TX"), (&bob, "Berlin")] {
        let changes = [("target_titles", "Engineer"), ("target_locations", place)].map(
            |(question, value)| Change {
                question: question.into(),
                country: None,
                from: None,
                to: Some(Reply::Answered {
                    values: vec![value.into()],
                }),
            },
        );
        store.save_answers(who, changes.into()).await.unwrap();
    }
    let ids = vec![ada.account_id, bob.account_id];
    let now = store.now_ms().await.unwrap();
    let pull = store
        .begin_pull(1_000, now, 1, &ids)
        .await
        .unwrap()
        .unwrap();
    let seen = SeenPosting {
        posting: Posting {
            platform: "workday".into(),
            source: "company board".into(),
            requisition_id: None,
            company: Some("acme".into()),
            title: Some("Engineer".into()),
            url: "https://acme.wd5.myworkdayjobs.com/Careers/job/Belgrade/E_R1".into(),
            location: Some("Belgrade · Berlin · Austin, TX".into()),
            description: Some("Build things.".into()),
            posted_at: None,
            salary: None,
        },
        matches: ids.iter().map(|id| (*id, "matches".to_string())).collect(),
    };
    store
        .save_board(
            pull.id,
            now,
            BoardSave {
                platform: "workday".into(),
                board: "acme.wd5.myworkdayjobs.com/Careers".into(),
                tried_at_ms: now,
                result: BoardResult::Read,
                postings: vec![seen],
                candidates: ids,
                left_out: Vec::new(),
            },
        )
        .await
        .unwrap();
    let app = router(
        store.clone(),
        None,
        access_for(Vec::new()),
        None::<ClaudeReader>,
        None,
        true,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let cookie = format!("__Host-axoflow_session={token}");
    let as_bob = async |path: &str| {
        let headers = [
            ("Tailscale-User-Login", LOGIN),
            ("Cookie", cookie.as_str()),
            ("AxoFlow-Account", "Ym9iQGV4YW1wbGUuY29t"),
        ];
        raw(addr, "GET", path, &headers).await
    };
    let json = |answer: Answer| -> serde_json::Value {
        assert_eq!(answer.status, 200, "{}", answer.body);
        serde_json::from_str(&answer.body).unwrap()
    };

    let adas = json(as_owner(addr, "GET", "/api/jobs").await);
    assert_eq!(
        adas["jobs"][0]["location"],
        "Austin, TX · Belgrade · Berlin"
    );
    let id = adas["jobs"][0]["id"].as_str().unwrap();
    let page = json(as_owner(addr, "GET", &format!("/api/jobs/{id}")).await);
    assert_eq!(page["job"]["location"], "Austin, TX · Belgrade · Berlin");
    assert_eq!(page["posting"]["description"], "Build things.");

    let bobs = json(as_bob("/api/jobs").await);
    assert_eq!(
        bobs["jobs"][0]["location"],
        "Berlin · Belgrade · Austin, TX"
    );
    let id = bobs["jobs"][0]["id"].as_str().unwrap();
    let page = json(as_bob(&format!("/api/jobs/{id}")).await);
    assert_eq!(page["job"]["location"], "Berlin · Belgrade · Austin, TX");

    // A row that no save writes: the rules know no such question.
    let pool = server_pool(options).await;
    sqlx::query(
        "INSERT INTO application_answers (account_id, question, state, answer, saved_at_ms) \
         VALUES ($1, 'not_a_question', 'answered', ARRAY['x'], 1)",
    )
    .bind(ada.account_id)
    .execute(&pool)
    .await
    .unwrap();
    let adas = json(as_owner(addr, "GET", "/api/jobs").await);
    assert_eq!(
        adas["jobs"][0]["location"],
        "Belgrade · Berlin · Austin, TX"
    );
}

/// ADR-0059: the list is sent compressed to a request that takes gzip, and plain to any other.
#[tokio::test]
async fn the_list_is_sent_compressed_to_a_request_that_takes_gzip() {
    let (store, _) = fresh("dashboard gzip").await;
    for name in ["gzip-a", "gzip-b", "gzip-c"] {
        store
            .add(new_job(&format!("https://example.com/{name}")))
            .await
            .unwrap();
    }
    let addr = serve_dashboard(store, None, Vec::new()).await;

    let plain = as_owner(addr, "GET", "/api/jobs").await;
    assert_eq!(plain.header("content-encoding"), None);
    validates("JobsResponse", &plain.body);
    let identity = as_owner_with(addr, "/api/jobs", &[("Accept-Encoding", "identity")]).await;
    assert_eq!(identity.header("content-encoding"), None);
    assert_eq!(identity.body, plain.body);

    let packed = as_owner_with(addr, "/api/jobs", &[("Accept-Encoding", "gzip")]).await;
    assert_eq!(packed.status, 200);
    assert_eq!(packed.header("content-encoding").as_deref(), Some("gzip"));
    assert_eq!(packed.header("vary").as_deref(), Some("accept-encoding"));
    assert!(packed.bytes.len() < plain.bytes.len());
    assert_eq!(gunzip(&packed.bytes), plain.body);
    assert_eq!(packed.header("etag"), plain.header("etag"));
}

/// ADR-0059: every other route stays uncompressed.
#[tokio::test]
async fn no_other_route_is_compressed() {
    let (store, _) = fresh("dashboard no gzip").await;
    let id = store
        .add(new_job("https://example.com/no-gzip"))
        .await
        .unwrap()
        .id;
    let (root, _) = built_folder();
    std::fs::write(
        root.join("assets").join("app.js"),
        "console.log(1);".repeat(50),
    )
    .unwrap();
    let addr = serve_dashboard(store, Some(Files::open(&root).unwrap()), Vec::new()).await;

    let job = format!("/api/jobs/{id}");
    for (method, path) in [
        ("GET", "/api/session"),
        ("POST", "/api/session"),
        ("GET", "/api/profile"),
        ("GET", "/api/answers"),
        ("GET", job.as_str()),
        ("GET", "/assets/app.js"),
    ] {
        let answer = raw(
            addr,
            method,
            path,
            &[
                ("Tailscale-User-Login", LOGIN),
                ("Cookie", SESSION_COOKIE),
                SESSION_ACCOUNT,
                ("Accept-Encoding", "gzip"),
                ("Content-Length", "0"),
            ],
        )
        .await;
        assert_eq!(
            answer.header("content-encoding"),
            None,
            "{method} {path}: {}",
            answer.status
        );
    }
}

/// ADR-0059: a list the page holds is not sent again.
#[tokio::test]
async fn an_unchanged_list_is_answered_304_with_no_body() {
    let (store, _) = fresh("dashboard 304").await;
    store
        .add(new_job("https://example.com/unchanged"))
        .await
        .unwrap();
    let addr = serve_dashboard(store, None, Vec::new()).await;
    let first = as_owner(addr, "GET", "/api/jobs").await;
    let tag = first.header("etag").unwrap();
    assert!(tag.starts_with("w/\""), "{tag}");
    // The header lines are read in lower case, and the tag's `W/` is not.
    let tag = tag.replacen("w/", "W/", 1);

    let listed = format!("\"other\", {tag}");
    for given in [
        vec![tag.as_str()],
        vec![listed.as_str()],
        vec!["\"other\"", &tag],
    ] {
        let mut extra = vec![("Accept-Encoding", "gzip")];
        extra.extend(given.iter().map(|value| ("If-None-Match", *value)));
        let answer = as_owner_with(addr, "/api/jobs", &extra).await;
        assert_eq!(answer.status, 304, "{given:?}");
        assert!(answer.bytes.is_empty());
        assert_eq!(answer.header("content-encoding"), None);
        assert_eq!(answer.header("etag"), first.header("etag"));
        assert_eq!(answer.header("cache-control").as_deref(), Some("no-store"));
        assert_eq!(
            answer.header("x-content-type-options").as_deref(),
            Some("nosniff")
        );
        assert!(answer.header("server-timing").is_some());
    }
    for given in ["*", "W/\"", "\"unknown\"", ""] {
        let answer = as_owner_with(addr, "/api/jobs", &[("If-None-Match", given)]).await;
        assert_eq!(answer.status, 200, "{given}");
        assert_eq!(
            answer.body, first.body,
            "the same state gives the same bytes"
        );
    }
}

/// ADR-0059: a change to what the body shows sends the whole list, with a new tag.
#[tokio::test]
async fn a_changed_list_is_sent_in_full() {
    let (store, _) = fresh("dashboard changed").await;
    let me = sign_in(&store).await;
    let app = router(
        store.clone(),
        None,
        access_for(Vec::new()),
        None::<ClaudeReader>,
        None,
        false,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let mut held = as_owner(addr, "GET", "/api/jobs")
        .await
        .header("etag")
        .unwrap()
        .replacen("w/", "W/", 1);
    let changed = async |what: &str, held: &mut String| {
        let answer = as_owner_with(addr, "/api/jobs", &[("If-None-Match", held.as_str())]).await;
        assert_eq!(answer.status, 200, "{what}");
        validates("JobsResponse", &answer.body);
        let tag = answer.header("etag").unwrap().replacen("w/", "W/", 1);
        assert_ne!(tag, *held, "{what}");
        *held = tag;
    };

    let mut new = new_job("https://example.com/changed");
    new.posting.location = Some("Austin, TX · Toronto".to_string());
    let id = store.add(new).await.unwrap().id;
    changed("a job is added", &mut held).await;
    store
        .act(id, &act(Step::Shortlist, station("scout")))
        .await
        .unwrap();
    changed("a stage", &mut held).await;
    store.set_job_paused(id, true).await.unwrap();
    changed("a pause", &mut held).await;
    let wanted = Change {
        question: "target_locations".to_string(),
        country: None,
        from: None,
        to: Some(Reply::Answered {
            values: vec!["Toronto".to_string()],
        }),
    };
    store.save_answers(&me, vec![wanted]).await.unwrap();
    changed("a wanted place", &mut held).await;
}

/// ADR-0059: the tag is of one account's list, and a refused request gets none.
#[tokio::test]
async fn one_account_never_gets_anothers_list() {
    let (store, _) = fresh("dashboard two accounts").await;
    let addr = serve_dashboard(store.clone(), None, Vec::new()).await;
    let token = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
    support::db::account(&store, "other@example.com", hash_secret(token)).await;
    let cookie = format!("__Host-axoflow_session={token}");
    let other = [
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", cookie.as_str()),
        ("AxoFlow-Account", "b3RoZXJAZXhhbXBsZS5jb20"),
    ];

    let first = as_owner(addr, "GET", "/api/jobs").await;
    let tag = first.header("etag").unwrap().replacen("w/", "W/", 1);
    let mut headers = other.to_vec();
    headers.push(("If-None-Match", &tag));
    let theirs = raw(addr, "GET", "/api/jobs", &headers).await;
    assert_eq!(theirs.status, 200);
    assert_eq!(theirs.body, first.body, "both lists are empty");
    assert_ne!(theirs.header("etag"), first.header("etag"));

    store.end_session(hash_secret(token)).await.unwrap();
    let ended = headers.clone();
    let no_session = [
        ("Tailscale-User-Login", LOGIN),
        ("If-None-Match", tag.as_str()),
    ];
    let wrong_account = [
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", SESSION_COOKIE),
        ("AxoFlow-Account", "b3RoZXJAZXhhbXBsZS5jb20"),
        ("If-None-Match", tag.as_str()),
    ];
    let no_login = [
        ("Cookie", SESSION_COOKIE),
        SESSION_ACCOUNT,
        ("If-None-Match", tag.as_str()),
    ];
    let wrong_host = [
        ("Host", "elsewhere.example"),
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", SESSION_COOKIE),
        SESSION_ACCOUNT,
        ("If-None-Match", tag.as_str()),
    ];
    for (headers, status) in [
        (&ended[..], 401),
        (&no_session[..], 401),
        (&wrong_account[..], 401),
        (&no_login[..], 403),
        (&wrong_host[..], 403),
    ] {
        let answer = raw(addr, "GET", "/api/jobs", headers).await;
        assert_eq!(answer.status, status, "{headers:?}");
        assert_eq!(answer.header("etag"), None);
        assert_eq!(answer.header("server-timing"), None);
    }
}

/// ADR-0059: each list answer names the server's steps and how long they took, and an error answer does not.
#[tokio::test]
async fn the_list_says_where_the_time_went() {
    let (store, options) = fresh("dashboard timing").await;
    let addr = serve_dashboard(store, None, Vec::new()).await;
    let answer = as_owner(addr, "GET", "/api/jobs").await;
    let header = answer.header("server-timing").unwrap();
    let names: Vec<&str> = header
        .split(", ")
        .map(|step| {
            let (name, taken) = step.split_once(";dur=").unwrap();
            assert!(taken.parse::<f64>().unwrap() >= 0.0, "{step}");
            name
        })
        .collect();
    assert_eq!(
        names,
        [
            "list",
            "places",
            "pull",
            "candidate",
            "titles",
            "scores",
            "summary",
            "writing",
            "json",
            "total"
        ]
    );

    let pool = server_pool(options).await;
    sqlx::query("ALTER TABLE pulls RENAME TO pulls_away")
        .execute(&pool)
        .await
        .unwrap();
    let failed = as_owner(addr, "GET", "/api/jobs").await;
    assert_eq!(failed.status, 500);
    assert_eq!(failed.header("server-timing"), None);
    assert_eq!(failed.header("etag"), None);
}

/// The session of a second account, which has the token of 32 bytes of 1, and its email in base64url.
const SECOND_COOKIE: &str = "__Host-axoflow_session=AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
const SECOND_ACCOUNT: (&str, &str) = ("AxoFlow-Account", "c2Vjb25kQGV4YW1wbGUuY29t");

/// A press of Run now with these headers and body.
async fn press(addr: SocketAddr, headers: &[(&str, &str)], body: &str) -> Answer {
    let length = body.len().to_string();
    let mut all = vec![("Tailscale-User-Login", LOGIN)];
    all.extend_from_slice(headers);
    all.push(("Content-Length", length.as_str()));
    raw_with(addr, "POST", "/api/pull/start", &all, body).await
}

/// Run now (docs/adr/0063-run-now.md): a press passes the checks every write passes, and is answered 409
/// `search_not_started` while no search can start. Any account with a session may press, not only the first.
#[tokio::test]
async fn run_now_passes_the_checks_of_a_write_and_is_409_while_no_search_can_start() {
    let (store, options) = fresh("dashboard run now").await;
    let first = sign_in(&store).await;
    let second = support::db::account(
        &store,
        "second@example.com",
        hash_secret("AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE"),
    )
    .await;
    let app = router(
        store.clone(),
        None,
        access_for(Vec::new()),
        None::<ClaudeReader>,
        None,
        true,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let origin = format!("http://{addr}");
    let own = [
        ("Cookie", SESSION_COOKIE),
        SESSION_ACCOUNT,
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
    ];

    // The checks of every write, before anything starts.
    let no_session = [
        SESSION_ACCOUNT,
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
    ];
    assert_eq!(press(addr, &no_session, "{}").await.status, 401);
    let foreign = [
        ("Cookie", SESSION_COOKIE),
        SESSION_ACCOUNT,
        ("Origin", "http://evil.example"),
        ("Content-Type", "application/json"),
    ];
    assert_eq!(press(addr, &foreign, "{}").await.status, 403);
    let as_text = [
        ("Cookie", SESSION_COOKIE),
        SESSION_ACCOUNT,
        ("Origin", origin.as_str()),
        ("Content-Type", "text/plain"),
    ];
    assert_eq!(press(addr, &as_text, "{}").await.status, 415);
    assert_eq!(press(addr, &own, "{\"x\": 1}").await.status, 400);

    // The owner has no saved titles: nothing starts, and the answer is the contract's refusal.
    let refused = press(addr, &own, "{}").await;
    assert_eq!(refused.status, 409, "{}", refused.body);
    validates("Error", &refused.body);
    assert!(
        refused.body.contains("search_not_started"),
        "{}",
        refused.body
    );
    assert!(
        store
            .pull_status(first.account_id)
            .await
            .unwrap()
            .running
            .is_none()
    );

    // A second account with saved titles may press. Whether the wait lets it through now is what `againAt` says.
    store
        .save_answers(
            &second,
            vec![Change {
                question: "target_titles".into(),
                country: None,
                from: None,
                to: Some(Reply::Answered {
                    values: vec!["Engineer".into()],
                }),
            }],
        )
        .await
        .unwrap();
    let theirs = [
        ("Cookie", SECOND_COOKIE),
        SECOND_ACCOUNT,
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
    ];
    let answer = raw(
        addr,
        "GET",
        "/api/jobs",
        &[
            ("Tailscale-User-Login", LOGIN),
            ("Cookie", SECOND_COOKIE),
            SECOND_ACCOUNT,
        ],
    )
    .await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    let accepted_now = body["pull"]["againAt"].is_null();
    let pressed = press(addr, &theirs, "{}").await;
    if accepted_now {
        assert_eq!(pressed.status, 204, "{}", pressed.body);
        assert!(
            store
                .pull_status(second.account_id)
                .await
                .unwrap()
                .running
                .is_some()
        );
        // A press while it runs starts nothing, and is answered as the same press.
        assert_eq!(press(addr, &theirs, "{}").await.status, 204);
        // The search ends here, as a finished one would.
        sqlx::query("UPDATE pulls SET finished_at_ms = $1 WHERE finished_at_ms IS NULL")
            .bind(store.now_ms().await.unwrap())
            .execute(&server_pool(options.clone()).await)
            .await
            .unwrap();
    } else {
        assert_eq!(pressed.status, 409, "{}", pressed.body);
    }
    // Once a search finished, the 30 minutes (or a scheduled search) refuse a press.
    assert_eq!(press(addr, &theirs, "{}").await.status, 409);
}

/// Run now (docs/adr/0063-run-now.md): on a server whose search is off, a press is answered 409 `search_not_started`
/// even for an owner with saved titles, and starts nothing.
#[tokio::test]
async fn run_now_is_409_on_a_server_whose_search_is_off() {
    let (store, _) = fresh("dashboard run now off").await;
    let me = sign_in(&store).await;
    store
        .save_answers(
            &me,
            vec![Change {
                question: "target_titles".into(),
                country: None,
                from: None,
                to: Some(Reply::Answered {
                    values: vec!["Engineer".into()],
                }),
            }],
        )
        .await
        .unwrap();
    let app = router(
        store.clone(),
        None,
        access_for(Vec::new()),
        None::<ClaudeReader>,
        None,
        false,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    let origin = format!("http://{addr}");
    let own = [
        ("Cookie", SESSION_COOKIE),
        SESSION_ACCOUNT,
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
    ];

    let refused = press(addr, &own, "{}").await;
    assert_eq!(refused.status, 409, "{}", refused.body);
    validates("Error", &refused.body);
    assert!(
        refused.body.contains("search_not_started"),
        "{}",
        refused.body
    );
    assert!(
        store
            .pull_status(me.account_id)
            .await
            .unwrap()
            .running
            .is_none()
    );
}

/// Run now: after a finished search the list gives the jobs it added (`lastFinished.newJobs`) and the time a search can
/// be pressed again (`againAt`). Both are set, not null, for an account the search read.
#[tokio::test]
async fn the_list_gives_the_new_jobs_and_the_next_press_after_a_finished_search() {
    let (store, _) = fresh("dashboard finished search").await;
    let me = sign_in(&store).await;
    let now = store.now_ms().await.unwrap();
    let pull = store
        .begin_pull(1_000, now, 3, &[me.account_id])
        .await
        .unwrap()
        .unwrap();
    store.finish_pull(pull.id, now + 1).await.unwrap();
    let app = router(
        store.clone(),
        None,
        access_for(Vec::new()),
        None::<ClaudeReader>,
        None,
        true,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });

    let answer = as_owner(addr, "GET", "/api/jobs").await;
    validates("JobsResponse", &answer.body);
    let body: serde_json::Value = serde_json::from_str(&answer.body).unwrap();
    assert_eq!(
        body["pull"]["lastFinished"]["newJobs"], 0,
        "{}",
        answer.body
    );
    assert!(
        body["pull"]["againAt"]
            .as_str()
            .is_some_and(|at| at.ends_with('Z')),
        "{}",
        answer.body
    );
}
