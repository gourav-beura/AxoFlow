//! The profile routes (AC2, AC3 and AC6 to AC12): the upload, the save, the checks on every write and what a failure
//! leaves behind. The parser is a fake, so no test reaches the Claude API. Every value here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::future::Future;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axoflow_backend::access::{Access, FORBIDDEN_BODY};
use axoflow_backend::dashboard::router;
use axoflow_backend::resume::{ResumeParser, failure_line};
use axoflow_backend::settings::{Config, Dashboard};
use axoflow_db::Store;
use axoflow_pipeline::model_call::ModelCall;
use axoflow_pipeline::profile::{Details, Experience};
use axoflow_resume::{Failure, ReadError, started_call};
use axoflow_storage::{Storage, sha256_hex};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{
    SESSION_ACCOUNT, SESSION_COOKIE, TOKEN, fresh, new_job, server_pool, sign_in, test_storage,
};
use tokio::net::TcpListener;

const LOGIN: &str = "dev@example.com";
const PDF: &[u8] = b"%PDF-1.7 invented resume bytes";

#[derive(Clone, Default)]
struct Fake {
    calls: Arc<AtomicUsize>,
    failure: Arc<Mutex<Option<Failure>>>,
    /// Never answers when set, so a test can leave while it reads.
    stall: Arc<AtomicBool>,
    dropped: Arc<AtomicBool>,
}

struct SetOnDrop(Arc<AtomicBool>);

impl Drop for SetOnDrop {
    fn drop(&mut self) {
        self.0.store(true, Ordering::SeqCst);
    }
}

fn read_values() -> Details {
    Details {
        name: Some("Ada Byron".to_string()),
        email: Some("ada@example.com".to_string()),
        experience: vec![Experience {
            company: Some("Acme".to_string()),
            ..Experience::default()
        }],
        ..Details::default()
    }
}

impl ResumeParser for Fake {
    fn read(
        &self,
        pdf: Vec<u8>,
    ) -> impl Future<Output = (Result<Details, ReadError>, ModelCall)> + Send {
        let call = started_call(pdf.len());
        self.calls.fetch_add(1, Ordering::SeqCst);
        let failure = *self.failure.lock().unwrap();
        let stall = self.stall.load(Ordering::SeqCst);
        let dropped = Arc::clone(&self.dropped);
        async move {
            if stall {
                let _guard = SetOnDrop(dropped);
                std::future::pending::<()>().await;
            }
            let result = match failure {
                Some(failure) => Err(ReadError::new(failure, Some("req_test".to_string()))),
                None => Ok(read_values()),
            };
            (result, call)
        }
    }
}

async fn serve(store: Store, parser: Option<Fake>) -> SocketAddr {
    serve_files(store, parser, test_storage()).await
}

async fn serve_files(store: Store, parser: Option<Fake>, storage: Storage) -> SocketAddr {
    sign_in(&store).await;
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: vec!["dash.example.ts.net:8446".to_string()],
        files: None,
    });
    let app = router(store, None, access, parser, Some(storage), false);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

struct Answer {
    status: u16,
    body: String,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }
}

fn request_text(method: &str, path: &str, headers: &[(&str, &str)], body: &str) -> String {
    let mut request = format!("{method} {path} HTTP/1.1\r\n");
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    if !headers
        .iter()
        .any(|(name, _)| name.eq_ignore_ascii_case("content-length"))
    {
        request.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    request.push_str("Connection: close\r\n\r\n");
    request.push_str(body);
    request
}

async fn send(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> Answer {
    let request = request_text(method, path, headers, body);
    tokio::task::spawn_blocking(move || {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(20)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).unwrap();
        let text = String::from_utf8_lossy(&bytes).to_string();
        let (head, body) = text.split_once("\r\n\r\n").unwrap();
        Answer {
            status: head.split_whitespace().nth(1).unwrap().parse().unwrap(),
            body: body.to_string(),
        }
    })
    .await
    .unwrap()
}

/// The headers of a write from the dashboard's own page, on the loopback address the test dials.
fn own(addr: SocketAddr) -> Vec<(&'static str, String)> {
    vec![
        ("Host", addr.to_string()),
        ("Tailscale-User-Login", LOGIN.to_string()),
        ("Cookie", SESSION_COOKIE.to_string()),
        (SESSION_ACCOUNT.0, SESSION_ACCOUNT.1.to_string()),
        ("Origin", format!("http://{addr}")),
        ("Content-Type", "application/json".to_string()),
    ]
}

fn borrowed<'a>(headers: &'a [(&'static str, String)]) -> Vec<(&'static str, &'a str)> {
    headers
        .iter()
        .map(|(name, value)| (*name, value.as_str()))
        .collect()
}

async fn post(addr: SocketAddr, path: &str, body: &Value) -> Answer {
    let headers = own(addr);
    send(addr, "POST", path, &borrowed(&headers), &body.to_string()).await
}

async fn get_profile(addr: SocketAddr) -> Value {
    let headers = own(addr);
    let answer = send(addr, "GET", "/api/profile", &borrowed(&headers), "").await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    validates("ProfileResponse", &answer.body);
    answer.json()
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

fn upload(bytes: &[u8]) -> Value {
    json!({ "fileName": "ada-cv.pdf", "contentBase64": STANDARD.encode(bytes) })
}

fn save(version: Value, resume_id: Value, details: &Details) -> Value {
    json!({ "version": version, "resumeId": resume_id, "details": details })
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
        .fetch_one(pool)
        .await
        .unwrap()
}

/// The jobs side of the database as text, so that a change to any row or column shows.
async fn jobs_side(pool: &PgPool) -> Vec<String> {
    let mut rows = Vec::new();
    for table in ["jobs", "job_history", "job_work", "settings"] {
        let found: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
            "SELECT t::text FROM {table} t ORDER BY 1"
        )))
        .fetch_all(pool)
        .await
        .unwrap();
        rows.push(format!("{table}: {found:?}"));
    }
    rows
}

#[tokio::test]
async fn an_upload_shows_the_reading_and_a_save_stores_what_you_confirmed() {
    let (store, options) = fresh("profile upload").await;
    store
        .add(new_job("https://example.com/profile-job"))
        .await
        .unwrap();
    let pool = server_pool(options).await;
    let fake = Fake::default();
    let storage = test_storage();
    let addr = serve_files(store, Some(fake.clone()), storage.clone()).await;
    // Read after the sign-in: the first account takes the job added before it.
    let before = jobs_side(&pool).await;
    assert_eq!(
        get_profile(addr).await,
        json!({ "profile": null, "resumeReading": "ready" })
    );

    let read = post(addr, "/api/profile/resume", &upload(PDF)).await;
    assert_eq!(read.status, 200, "{}", read.body);
    validates("ResumeReading", &read.body);
    let read = read.json();
    assert_eq!(read["fileName"], "ada-cv.pdf");
    assert_eq!(read["details"], json!(read_values()));
    assert_eq!(read["notices"], json!([]));
    assert_eq!(fake.calls.load(Ordering::SeqCst), 1);
    assert_eq!(get_profile(addr).await["profile"], Value::Null);

    let mut edited = read_values();
    edited.name = Some("Ada King".to_string());
    edited.experience.clear();
    let saved = post(
        addr,
        "/api/profile",
        &save(Value::Null, read["resumeId"].clone(), &edited),
    )
    .await;
    assert_eq!(saved.status, 200, "{}", saved.body);
    validates("Profile", &saved.body);
    let saved = saved.json();
    assert_eq!(saved["version"], 1);
    assert_eq!(saved["details"], json!(edited));
    assert_eq!(saved["resume"]["fileName"], "ada-cv.pdf");
    assert_eq!(get_profile(addr).await["profile"], saved);
    let (pdf, key, size, sha): (Option<Vec<u8>>, String, i64, String) = sqlx::query_as(
        "SELECT r.pdf, r.storage_key, r.size_bytes, r.sha256 FROM profile p JOIN resumes r ON r.id = p.resume_id",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(pdf, None, "the row holds no PDF");
    assert_eq!(size, i64::try_from(PDF.len()).unwrap());
    assert_eq!(sha, sha256_hex(PDF));
    assert_eq!(storage.get(&key).await.unwrap(), PDF);
    assert_eq!(jobs_side(&pool).await, before);

    // A second save from the version that was loaded before changes nothing.
    let stale = post(
        addr,
        "/api/profile",
        &save(Value::Null, Value::Null, &read_values()),
    )
    .await;
    assert_eq!(stale.status, 409, "{}", stale.body);
    assert_eq!(stale.json()["code"], "profile_changed");
    let gone = post(
        addr,
        "/api/profile",
        &save(json!(1), json!("999999"), &read_values()),
    )
    .await;
    assert_eq!(gone.status, 409, "{}", gone.body);
    assert_eq!(get_profile(addr).await["profile"], saved);
}

#[tokio::test]
async fn a_failed_reading_writes_nothing_and_says_which_kind() {
    let (store, options) = fresh("profile failures").await;
    let pool = server_pool(options).await;
    let fake = Fake::default();
    let addr = serve(store, Some(fake.clone())).await;
    for (failure, status, code) in [
        (Failure::TimedOut, 503, "parser_unavailable"),
        (Failure::Unreachable, 503, "parser_unavailable"),
        (Failure::ApiRefused, 503, "parser_unavailable"),
        (Failure::Rejected, 422, "resume_unreadable"),
        (Failure::Declined, 422, "resume_unreadable"),
        (Failure::CutOff, 422, "resume_unreadable"),
        (Failure::SchemaFailed, 422, "resume_unreadable"),
        (Failure::BadReply, 422, "resume_unreadable"),
    ] {
        *fake.failure.lock().unwrap() = Some(failure);
        let answer = post(addr, "/api/profile/resume", &upload(PDF)).await;
        assert_eq!(answer.status, status, "{failure:?}: {}", answer.body);
        validates("Error", &answer.body);
        assert_eq!(answer.json()["code"], code);
        // The file name and the request ID stay out of the body.
        for secret in ["ada-cv", "req_test", "invented"] {
            assert!(!answer.body.contains(secret), "{}", answer.body);
        }
        let line = failure_line(&ReadError::new(failure, Some("req_test".to_string())));
        assert!(line.contains("req_test"), "{line}");
    }
    assert_eq!(count(&pool, "resumes").await, 0);
    assert_eq!(count(&pool, "profile").await, 0);
}

#[tokio::test]
async fn only_a_pdf_within_the_limit_reaches_the_parser() {
    let (store, _) = fresh("profile files").await;
    let fake = Fake::default();
    let addr = serve(store, Some(fake.clone())).await;
    let mut large = b"%PDF-".to_vec();
    large.resize(5 * 1024 * 1024 + 1, b' ');
    for (body, status) in [
        (upload(b"PK\x03\x04"), 400),
        (upload(b""), 400),
        (
            json!({ "fileName": "a.pdf", "contentBase64": "not base64!" }),
            400,
        ),
        (
            json!({ "fileName": "", "contentBase64": STANDARD.encode(PDF) }),
            400,
        ),
        (
            json!({ "fileName": "a.pdf", "contentBase64": STANDARD.encode(PDF), "extra": 1 }),
            400,
        ),
        (upload(&large), 413),
    ] {
        let answer = post(addr, "/api/profile/resume", &body).await;
        assert_eq!(answer.status, status, "{}", answer.body);
        validates("Error", &answer.body);
    }
    // A declared length over the limit is refused before the body arrives.
    let mut headers = own(addr);
    headers.push(("Content-Length", "100000000".to_string()));
    let answer = send(addr, "POST", "/api/profile/resume", &borrowed(&headers), "").await;
    assert_eq!(answer.status, 413, "{}", answer.body);
    assert_eq!(answer.json()["code"], "file_too_large");
    assert_eq!(fake.calls.load(Ordering::SeqCst), 0);
}

#[tokio::test]
async fn without_a_key_reading_is_not_set_up_and_the_form_still_saves() {
    let (store, _) = fresh("profile no key").await;
    let addr = serve(store, None).await;
    assert_eq!(get_profile(addr).await["resumeReading"], "not_set_up");
    let read = post(addr, "/api/profile/resume", &upload(PDF)).await;
    assert_eq!(read.status, 503, "{}", read.body);
    assert_eq!(read.json()["code"], "parser_unavailable");
    let saved = post(
        addr,
        "/api/profile",
        &save(Value::Null, Value::Null, &read_values()),
    )
    .await;
    assert_eq!(saved.status, 200, "{}", saved.body);
    assert_eq!(saved.json()["resume"], Value::Null);
    let edited = post(
        addr,
        "/api/profile",
        &save(json!(1), Value::Null, &read_values()),
    )
    .await;
    assert_eq!(edited.json()["version"], 2);
}

#[tokio::test]
async fn a_refused_save_names_the_field_and_not_the_value() {
    let (store, options) = fresh("profile refused").await;
    let pool = server_pool(options).await;
    let addr = serve(store, None).await;
    let mut details = read_values();
    details.phone = Some("123-45-6789".to_string());
    let answer = post(
        addr,
        "/api/profile",
        &save(Value::Null, Value::Null, &details),
    )
    .await;
    assert_eq!(answer.status, 400, "{}", answer.body);
    validates("Error", &answer.body);
    let message = answer.json()["message"].as_str().unwrap().to_string();
    assert!(message.starts_with("phone: "), "{message}");
    assert!(!message.contains("6789"), "{message}");

    let mut unknown = save(Value::Null, Value::Null, &read_values());
    unknown["details"]["dateOfBirth"] = json!("2000-01-01");
    assert_eq!(post(addr, "/api/profile", &unknown).await.status, 400);
    let mut missing = save(Value::Null, Value::Null, &read_values());
    missing.as_object_mut().unwrap().remove("version");
    assert_eq!(post(addr, "/api/profile", &missing).await.status, 400);
    assert_eq!(count(&pool, "profile").await, 0);
}

#[tokio::test]
async fn a_write_must_come_from_the_dashboards_own_page_as_json() {
    let (store, options) = fresh("profile origin").await;
    let pool = server_pool(options).await;
    let fake = Fake::default();
    let addr = serve(store, Some(fake.clone())).await;
    let host = addr.to_string();
    let http = format!("http://{addr}");
    let body = upload(PDF).to_string();
    let login = ("Tailscale-User-Login", LOGIN);
    let cookie = ("Cookie", SESSION_COOKIE);
    let json_type = ("Content-Type", "application/json");
    let own_host = ("Host", host.as_str());
    let tailnet = ("Host", "dash.example.ts.net:8446");
    let refused: Vec<Vec<(&str, &str)>> = vec![
        vec![own_host],
        vec![own_host, ("Origin", &http), ("Origin", &http)],
        vec![own_host, ("Origin", "null")],
        vec![own_host, ("Origin", "https://evil.example")],
        vec![own_host, ("Origin", "http://localhost:1")],
        vec![tailnet, ("Origin", "http://dash.example.ts.net:8446")],
        vec![tailnet, ("Origin", "https://dash.example.ts.net")],
    ];
    for extra in &refused {
        let mut headers = vec![login, cookie, SESSION_ACCOUNT, json_type];
        headers.extend(extra.iter().copied());
        for path in ["/api/profile/resume", "/api/profile"] {
            let answer = send(addr, "POST", path, &headers, &body).await;
            assert_eq!(answer.status, 403, "{extra:?} {path}: {}", answer.body);
            assert_eq!(answer.body, FORBIDDEN_BODY);
        }
    }
    let allowed = [
        login,
        cookie,
        SESSION_ACCOUNT,
        json_type,
        tailnet,
        ("Origin", "https://dash.example.ts.net:8446"),
    ];
    // The save body is wrong on purpose: 400 shows that the checks before it passed.
    let answer = send(addr, "POST", "/api/profile", &allowed, "{}").await;
    assert_eq!(answer.status, 400, "{}", answer.body);

    for content_type in ["text/plain", "multipart/form-data"] {
        let headers = [
            login,
            cookie,
            SESSION_ACCOUNT,
            own_host,
            ("Origin", &http),
            ("Content-Type", content_type),
        ];
        let answer = send(addr, "POST", "/api/profile/resume", &headers, &body).await;
        assert_eq!(answer.status, 415, "{content_type}");
        validates("Error", &answer.body);
    }
    // The login is checked first.
    let headers = [("Tailscale-User-Login", "not-a-login"), cookie, own_host];
    let answer = send(addr, "POST", "/api/profile/resume", &headers, &body).await;
    assert_eq!(answer.status, 403);
    for path in ["/api/jobs", "/api/jobs/1", "/api/approvals"] {
        assert_eq!(post(addr, path, &json!({})).await.status, 405, "{path}");
    }
    assert_eq!(fake.calls.load(Ordering::SeqCst), 0);
    assert_eq!(count(&pool, "resumes").await, 0);
    assert_eq!(count(&pool, "profile").await, 0);
}

#[tokio::test]
async fn one_reading_runs_at_a_time_and_leaving_drops_it() {
    let (store, _) = fresh("profile one reading").await;
    let fake = Fake::default();
    fake.stall.store(true, Ordering::SeqCst);
    let addr = serve(store, Some(fake.clone())).await;
    let headers = own(addr);
    let request = request_text(
        "POST",
        "/api/profile/resume",
        &borrowed(&headers),
        &upload(PDF).to_string(),
    );
    let mut first = TcpStream::connect(addr).unwrap();
    first.write_all(request.as_bytes()).unwrap();
    for _ in 0..500 {
        if fake.calls.load(Ordering::SeqCst) == 1 {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let second = post(addr, "/api/profile/resume", &upload(PDF)).await;
    assert_eq!(second.status, 409, "{}", second.body);
    assert_eq!(second.json()["code"], "resume_in_progress");
    assert_eq!(fake.calls.load(Ordering::SeqCst), 1);

    drop(first);
    for _ in 0..500 {
        if fake.dropped.load(Ordering::SeqCst) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(
        fake.dropped.load(Ordering::SeqCst),
        "the reading was dropped"
    );
    fake.stall.store(false, Ordering::SeqCst);
    let third = post(addr, "/api/profile/resume", &upload(PDF)).await;
    assert_eq!(third.status, 200, "{}", third.body);
}

/// AC8 and AC12: a blank key is no key, and the settings' `Debug` output does not hold one.
#[test]
fn the_key_is_optional_and_never_shown() {
    let settings = |key: Option<&'static str>| {
        Config::from_lookup(move |name| match name {
            "DATABASE_URL" => Some("postgres://axoflow:pw@127.0.0.1:5432/axoflow".to_string()),
            "AXOFLOW_TOOLS_TOKEN" => Some(TOKEN.to_string()),
            "AXOFLOW_STATIONS" => Some("stand-in".to_string()),
            "AXOFLOW_DASHBOARD_LOGIN" => Some(LOGIN.to_string()),
            "ANTHROPIC_API_KEY" => key.map(str::to_string),
            _ => None,
        })
        .unwrap()
    };
    assert_eq!(settings(None).anthropic_api_key, None);
    assert_eq!(settings(Some("  ")).anthropic_api_key, None);
    let config = settings(Some("invented-key-value"));
    assert_eq!(
        config.anthropic_api_key.as_ref().map(|key| key.expose()),
        Some("invented-key-value")
    );
    assert!(!format!("{config:?}").contains("invented-key-value"));
}

/// Every kind of failed reading, with the answer it gets.
const FAILURES: [(Failure, u16); 8] = [
    (Failure::TimedOut, 503),
    (Failure::Unreachable, 503),
    (Failure::ApiRefused, 503),
    (Failure::Rejected, 422),
    (Failure::Declined, 422),
    (Failure::CutOff, 422),
    (Failure::SchemaFailed, 422),
    (Failure::BadReply, 422),
];

fn assert_internal(answer: &Answer) {
    assert_eq!(answer.status, 500, "{}", answer.body);
    validates("Error", &answer.body);
    assert_eq!(
        answer.json(),
        json!({
            "code": "internal",
            "message": "Something went wrong on the server. Try again in a moment."
        })
    );
}

/// The edge cases: a database that fails after a reading, and a stored profile the core refuses. Each gets a 500 with no
/// detail, and nothing is stored. This also runs as the child of the log test below.
#[tokio::test]
async fn a_failure_on_the_server_answers_500_with_no_detail() {
    let (store, options) = fresh("profile server failures").await;
    let pool = server_pool(options).await;
    let fake = Fake::default();
    let addr = serve(store, Some(fake.clone())).await;
    for (failure, status) in FAILURES {
        *fake.failure.lock().unwrap() = Some(failure);
        let answer = post(addr, "/api/profile/resume", &upload(PDF)).await;
        assert_eq!(answer.status, status, "{failure:?}: {}", answer.body);
    }
    *fake.failure.lock().unwrap() = None;

    sqlx::query("ALTER TABLE resumes RENAME TO resumes_gone")
        .execute(&pool)
        .await
        .unwrap();
    assert_internal(&post(addr, "/api/profile/resume", &upload(PDF)).await);
    assert_eq!(count(&pool, "resumes_gone").await, 0);
    sqlx::query("ALTER TABLE resumes_gone RENAME TO resumes")
        .execute(&pool)
        .await
        .unwrap();

    sqlx::query(
        "INSERT INTO profile (version, details, resume_id, saved_at_ms, account_id) \
         SELECT 1, '{\"name\": \"Ada Byron\"}', NULL, 0, id FROM accounts",
    )
    .execute(&pool)
    .await
    .unwrap();
    let headers = own(addr);
    assert_internal(&send(addr, "GET", "/api/profile", &borrowed(&headers), "").await);
}

/// AC12: what the real routes write to stderr when things fail. It is read from a copy of this test binary, and every
/// line is one of these, so a line that holds a file name, a value or a reply fails the test.
#[test]
fn a_failure_logs_its_kind_and_request_id_and_nothing_else() {
    let this = std::env::current_exe().unwrap();
    let output = Command::new(this)
        .args([
            "a_failure_on_the_server_answers_500_with_no_detail",
            "--exact",
            "--nocapture",
        ])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{stderr}");
    // Written out, so that a line that lost its kind of failure or its request ID fails.
    let expected = [
        "dashboard: reading a résumé failed: no answer in time (request req_test)",
        "dashboard: reading a résumé failed: the API could not be reached (request req_test)",
        "dashboard: reading a résumé failed: the API refused the call (request req_test)",
        "dashboard: reading a résumé failed: the API rejected the file (request req_test)",
        "dashboard: reading a résumé failed: the model declined (request req_test)",
        "dashboard: reading a résumé failed: the answer was cut off (request req_test)",
        "dashboard: reading a résumé failed: the answer did not match the schema (request req_test)",
        "dashboard: reading a résumé failed: the reply could not be read (request req_test)",
        "dashboard: the résumé failed: a database query failed",
        "dashboard: the résumé could not be answered",
        "dashboard: the profile failed: the stored profile is not one the rules accept",
        "dashboard: the profile could not be answered",
    ];
    assert_eq!(stderr.lines().collect::<Vec<_>>(), expected);
}
