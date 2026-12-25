//! The account routes (AC1 to AC11): the first account and what it claims, sign up, log in and the stop after repeated
//! failures, log out, the session in front of the API, one account kept from another, the jobs, the reset code, and
//! what a refused write and a log hold. Every value here is invented.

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
use std::sync::Arc;
use std::time::{Duration, Instant};

use axoflow_backend::access::{Access, FORBIDDEN_BODY};
use axoflow_backend::commands::{self, Command as BackendCommand};
use axoflow_backend::dashboard::router;
use axoflow_backend::resume::ResumeParser;
use axoflow_backend::session::COOKIE;
use axoflow_backend::settings::Dashboard;
use axoflow_db::Store;
use axoflow_pipeline::model_call::ModelCall;
use axoflow_pipeline::profile::Details;
use axoflow_resume::{ReadError, started_call};
use base64::Engine;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::db::at_version;
use support::{fresh, new_job, server_pool};
use tokio::net::TcpListener;
use tokio::sync::Notify;

/// The owner's Tailscale login, and another tailnet user's.
const OWNER_LOGIN: &str = "dev@example.com";
const OTHER_LOGIN: &str = "candidate@example.com";

const OWNER: &str = "owner@example.com";
const ADA: &str = "ada@example.com";
const PASSWORD: &str = "an invented long password";
const NEW_PASSWORD: &str = "another invented password";
const PDF: &[u8] = b"%PDF-1.7 invented resume bytes";

/// A parser that waits to be told to answer, when a test holds it.
#[derive(Clone, Default)]
struct Held {
    hold: bool,
    started: Arc<Notify>,
    go: Arc<Notify>,
}

impl ResumeParser for Held {
    fn read(
        &self,
        pdf: Vec<u8>,
    ) -> impl Future<Output = (Result<Details, ReadError>, ModelCall)> + Send {
        let held = self.clone();
        async move {
            if held.hold {
                held.started.notify_one();
                held.go.notified().await;
            }
            (Ok(details("Ada Byron")), started_call(pdf.len()))
        }
    }
}

fn details(name: &str) -> Details {
    Details {
        name: Some(name.to_string()),
        email: Some(ADA.to_string()),
        ..Details::default()
    }
}

async fn serve_parser(store: Store, parser: Held) -> SocketAddr {
    let access = Access::new(&Dashboard {
        login: OWNER_LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(
        store,
        None,
        access,
        Some(parser),
        Some(support::test_storage()),
        false,
    );
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

async fn serve(store: Store) -> SocketAddr {
    serve_parser(store, Held::default()).await
}

struct Answer {
    status: u16,
    head: String,
    body: String,
}

impl Answer {
    fn json(&self) -> Value {
        serde_json::from_str(&self.body).unwrap()
    }

    fn code(&self) -> String {
        self.json()["code"].as_str().unwrap().to_string()
    }

    fn set_cookie(&self) -> Option<&str> {
        self.head.lines().find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("set-cookie")
                .then(|| value.trim())
        })
    }

    /// The `name=value` a browser would send back.
    fn cookie(&self) -> String {
        let cookie = self.set_cookie().expect("a session cookie is set");
        cookie.split(';').next().unwrap().to_string()
    }
}

async fn send(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> Answer {
    let mut request = format!("{method} {path} HTTP/1.1\r\n");
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    if !headers.iter().any(|(name, _)| *name == "Content-Length") {
        request.push_str(&format!("Content-Length: {}\r\n", body.len()));
    }
    request.push_str("Connection: close\r\n\r\n");
    request.push_str(body);
    tokio::task::spawn_blocking(move || {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(60)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).unwrap();
        let text = String::from_utf8_lossy(&bytes).to_string();
        let (head, body) = text.split_once("\r\n\r\n").unwrap();
        Answer {
            status: head.split_whitespace().nth(1).unwrap().parse().unwrap(),
            head: head.to_string(),
            body: body.to_string(),
        }
    })
    .await
    .unwrap()
}

/// An email as the account header holds it.
fn named(email: &str) -> String {
    URL_SAFE_NO_PAD.encode(email)
}

/// A request from the dashboard's own page, as the Tailscale login given and with the cookie given.
async fn request(
    addr: SocketAddr,
    method: &str,
    path: &str,
    login: &str,
    cookie: &str,
    body: &str,
) -> Answer {
    let host = addr.to_string();
    let origin = format!("http://{addr}");
    let mut headers = vec![
        ("Host", host.as_str()),
        ("Tailscale-User-Login", login),
        ("Origin", &origin),
        ("Content-Type", "application/json"),
        ("Cookie", cookie),
    ];
    // As the dashboard's page does, a write names the account that the cookie is for.
    let account = match method {
        "POST" if !cookie.is_empty() => {
            let asked = [headers[0], headers[1], headers[4]];
            let session = send(addr, "GET", "/api/session", &asked, "").await;
            (session.status == 200).then(|| named(session.json()["email"].as_str().unwrap()))
        }
        _ => None,
    };
    if let Some(account) = &account {
        headers.push(("AxoFlow-Account", account));
    }
    send(addr, method, path, &headers, body).await
}

async fn get(addr: SocketAddr, path: &str, cookie: &str) -> Answer {
    request(addr, "GET", path, OTHER_LOGIN, cookie, "").await
}

async fn post(addr: SocketAddr, path: &str, cookie: &str, body: &Value) -> Answer {
    request(addr, "POST", path, OTHER_LOGIN, cookie, &body.to_string()).await
}

async fn sign_up(addr: SocketAddr, login: &str, email: &str, password: &str) -> Answer {
    let body = json!({ "email": email, "password": password }).to_string();
    request(addr, "POST", "/api/accounts", login, "", &body).await
}

async fn log_in(addr: SocketAddr, email: &str, password: &str) -> Answer {
    post(
        addr,
        "/api/session",
        "",
        &json!({ "email": email, "password": password }),
    )
    .await
}

/// Signs up and returns the session cookie.
async fn account(addr: SocketAddr, login: &str, email: &str) -> String {
    let answer = sign_up(addr, login, email, PASSWORD).await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    answer.cookie()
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

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Every row of a table as text, so that a change to any column shows.
async fn rows(pool: &PgPool, table: &str) -> Vec<String> {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!(
        "SELECT t::text FROM {table} t ORDER BY 1"
    )))
    .fetch_all(pool)
    .await
    .unwrap()
}

fn profile_save(version: Value, resume_id: Value, name: &str) -> Value {
    json!({ "version": version, "resumeId": resume_id, "details": details(name) })
}

fn answer_save(value: &str) -> Value {
    json!({ "changes": [{
        "question": "relocate", "country": null, "from": null,
        "to": { "state": "answered", "values": [value] },
    }] })
}

fn upload() -> Value {
    // The bytes of PDF in base64.
    json!({ "fileName": "ada-cv.pdf", "contentBase64": "JVBERi0xLjcgaW52ZW50ZWQgcmVzdW1lIGJ5dGVz" })
}

/// Gives the account of this cookie a résumé, a profile and an answer. Returns the résumé's ID.
async fn fill(addr: SocketAddr, cookie: &str, name: &str) -> String {
    let read = post(addr, "/api/profile/resume", cookie, &upload()).await;
    assert_eq!(read.status, 200, "{}", read.body);
    let id = read.json()["resumeId"].as_str().unwrap().to_string();
    let saved = post(
        addr,
        "/api/profile",
        cookie,
        &profile_save(Value::Null, json!(id), name),
    )
    .await;
    assert_eq!(saved.status, 200, "{}", saved.body);
    let answered = post(addr, "/api/answers", cookie, &answer_save("yes")).await;
    assert_eq!(answered.status, 200, "{}", answered.body);
    id
}

/// AC1 and AC2: a database as 0004 left it keeps its data for the owner, and nobody else can take it.
#[tokio::test]
async fn the_owner_s_first_account_gets_the_stored_data() {
    let options = at_version(4).await;
    let pool = server_pool(options.clone()).await;
    let store = Store::connect_with(options).await.unwrap();
    // Stored as version 0004 had it, with the posting on the job's own row.
    sqlx::query(
        "INSERT INTO jobs (platform, source, url, url_key, reason, stage, guided, sent_by_you, maybe_submitted, \
         review_rounds, approved, entered_at_ms) VALUES ('greenhouse', 'test', 'https://example.com/kept-job', \
         'https://example.com/kept-job', 'raw', 'found', false, false, false, 0, false, 1000)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let resume: i64 = sqlx::query_scalar(
        "INSERT INTO resumes (file_name, pdf, uploaded_at_ms) VALUES ('cv.pdf', $1, 1000) RETURNING id",
    )
    .bind(PDF.to_vec())
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO profile (id, version, details, resume_id, saved_at_ms) VALUES (1, 3, $1::jsonb, $2, 2000)",
    )
    .bind(serde_json::to_string(&details("Ada Byron")).unwrap())
    .bind(resume)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO application_answers (question, state, answer, saved_at_ms) \
         VALUES ('relocate', 'answered', '{yes}', 3000)",
    )
    .execute(&pool)
    .await
    .unwrap();
    store.migrate().await.unwrap();
    let addr = serve(store).await;

    let other = sign_up(addr, OTHER_LOGIN, ADA, PASSWORD).await;
    assert_eq!(other.status, 409, "{}", other.body);
    assert_eq!(other.code(), "first_account_needed");
    validates("Error", &other.body);
    assert_eq!(count(&pool, "accounts").await, 0);
    assert_eq!(count(&pool, "sessions").await, 0);

    // The owner's login, in any letter case.
    let owner = sign_up(addr, "DEV@example.com", OWNER, PASSWORD).await;
    assert_eq!(owner.status, 200, "{}", owner.body);
    validates("Session", &owner.body);
    assert_eq!(owner.json(), json!({ "email": OWNER }));
    let cookie = owner.cookie();

    let profile = get(addr, "/api/profile", &cookie).await.json();
    assert_eq!(profile["profile"]["version"], 3);
    assert_eq!(profile["profile"]["details"], json!(details("Ada Byron")));
    assert_eq!(profile["profile"]["resume"]["fileName"], "cv.pdf");
    let answers = get(addr, "/api/answers", &cookie).await.json();
    assert_eq!(answers["answers"][0]["reply"]["values"], json!(["yes"]));
    let jobs = get(addr, "/api/jobs", &cookie).await.json();
    assert_eq!(jobs["jobs"].as_array().unwrap().len(), 1);
    let pdf: Vec<u8> = sqlx::query_scalar("SELECT pdf FROM resumes")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(pdf, PDF);
}

/// AC3 and AC9: sign up after the first account, the refusals, and no jobs for the second account.
#[tokio::test]
async fn another_person_signs_up_with_nothing_and_no_jobs() {
    let (store, options) = fresh("accounts sign up").await;
    let job = store
        .add(new_job("https://example.com/first-only"))
        .await
        .unwrap();
    let pool = server_pool(options).await;
    let addr = serve(store).await;
    let owner = account(addr, OWNER_LOGIN, OWNER).await;
    fill(addr, &owner, "Grace").await;

    let signed = sign_up(addr, OTHER_LOGIN, "  Ada@Example.COM ", PASSWORD).await;
    assert_eq!(signed.status, 200, "{}", signed.body);
    assert_eq!(signed.json(), json!({ "email": ADA }));
    let ada = signed.cookie();
    assert_eq!(
        get(addr, "/api/profile", &ada).await.json()["profile"],
        Value::Null
    );
    assert_eq!(
        get(addr, "/api/answers", &ada).await.json(),
        json!({ "answers": [] })
    );

    for (email, password, status, code, field) in [
        ("ADA@example.com", PASSWORD, 409, "email_taken", ""),
        ("not an email", PASSWORD, 400, "invalid_request", "email: "),
        (
            "bea@example.com",
            "too short",
            400,
            "invalid_request",
            "password: ",
        ),
        (
            "bea@example.com",
            "passwordpassword",
            400,
            "invalid_request",
            "password: ",
        ),
    ] {
        let refused = sign_up(addr, OTHER_LOGIN, email, password).await;
        assert_eq!(refused.status, status, "{email} {}", refused.body);
        assert_eq!(refused.code(), code);
        validates("Error", &refused.body);
        let message = refused.json()["message"].as_str().unwrap().to_string();
        assert!(message.starts_with(field), "{message}");
        assert!(!refused.body.contains(password), "{}", refused.body);
        assert!(refused.set_cookie().is_none());
    }
    assert_eq!(count(&pool, "accounts").await, 2);

    let empty = get(addr, "/api/jobs", &ada).await;
    assert_eq!(empty.json()["jobs"], json!([]));
    validates("JobsResponse", &empty.body);
    let path = format!("/api/jobs/{}", job.id);
    assert_eq!(get(addr, &path, &ada).await.status, 404);
    assert_eq!(get(addr, &path, &owner).await.status, 200);
    let all = get(addr, "/api/jobs", &owner).await.json();
    assert_eq!(all["jobs"].as_array().unwrap().len(), 1);
}

/// AC4 and AC6: the cookie's attributes, the session read, one answer for a wrong password and an unknown email, and a
/// log out that ends one session.
#[tokio::test]
async fn logging_in_sets_a_session_and_logging_out_ends_it() {
    let (store, options) = fresh("accounts log in").await;
    let pool = server_pool(options).await;
    let addr = serve(store).await;
    let first = account(addr, OWNER_LOGIN, OWNER).await;

    let right = log_in(addr, " Owner@example.com", PASSWORD).await;
    assert_eq!(right.status, 200, "{}", right.body);
    let attributes: Vec<&str> = right.set_cookie().unwrap().split("; ").collect();
    assert!(attributes[0].starts_with(&format!("{COOKIE}=")));
    assert_eq!(
        attributes[1..],
        [
            "Path=/",
            "Secure",
            "HttpOnly",
            "SameSite=Strict",
            "Max-Age=2592000"
        ]
    );
    let second = right.cookie();
    assert_ne!(first, second);
    let read = get(addr, "/api/session", &second).await;
    assert_eq!(read.json(), json!({ "email": OWNER }));
    validates("Session", &read.body);

    let wrong = log_in(addr, OWNER, NEW_PASSWORD).await;
    let unknown = log_in(addr, "nobody@example.com", PASSWORD).await;
    let no_email = log_in(addr, "nobody", PASSWORD).await;
    for answer in [&wrong, &unknown, &no_email] {
        assert_eq!(answer.status, 401, "{}", answer.body);
        assert_eq!(answer.body, wrong.body);
        assert!(answer.set_cookie().is_none());
    }
    assert_eq!(wrong.code(), "wrong_login");
    validates("Error", &wrong.body);

    let out = post(addr, "/api/session/end", &second, &json!({})).await;
    assert_eq!(out.status, 204, "{}", out.body);
    let cleared = out.set_cookie().unwrap();
    assert!(cleared.starts_with(&format!("{COOKIE}=;")) && cleared.ends_with("Max-Age=0"));
    assert_eq!(count(&pool, "sessions").await, 1);
    for path in ["/api/session", "/api/profile"] {
        let gone = get(addr, path, &second).await;
        assert_eq!(gone.status, 401, "{path}");
        assert_eq!(gone.code(), "signed_out");
    }
    assert_eq!(get(addr, "/api/profile", &first).await.status, 200);
}

/// AC4: an unknown email takes a hash as a wrong password does, so the time does not tell which emails have an account.
/// The fastest of three tries is compared, and a hash takes far longer than everything else in a refused login.
#[tokio::test]
async fn an_unknown_email_costs_one_hash_too() {
    let (store, _) = fresh("accounts hash time").await;
    let addr = serve(store).await;
    account(addr, OWNER_LOGIN, OWNER).await;
    let fastest = |email: &'static str| async move {
        let mut fastest = Duration::MAX;
        for _ in 0..3 {
            let started = Instant::now();
            assert_eq!(log_in(addr, email, NEW_PASSWORD).await.status, 401);
            fastest = fastest.min(started.elapsed());
        }
        fastest
    };
    let wrong = fastest(OWNER).await;
    let unknown = fastest("nobody@example.com").await;
    assert!(
        unknown > wrong / 3,
        "an unknown email answered in {unknown:?}, a wrong password in {wrong:?}"
    );
}

/// AC5: ten failures in a row stop the email, known or not, even for the right password; a success clears the count.
#[tokio::test]
async fn repeated_failures_stop_further_tries_for_that_email() {
    let (store, _) = fresh("accounts guesses").await;
    let addr = serve(store).await;
    account(addr, OWNER_LOGIN, OWNER).await;
    account(addr, OTHER_LOGIN, ADA).await;

    for _ in 0..9 {
        assert_eq!(log_in(addr, ADA, NEW_PASSWORD).await.status, 401);
    }
    assert_eq!(log_in(addr, ADA, PASSWORD).await.status, 200);
    for email in [ADA, "nobody@example.com"] {
        for _ in 0..10 {
            assert_eq!(log_in(addr, email, NEW_PASSWORD).await.status, 401);
        }
        let stopped = log_in(addr, email, PASSWORD).await;
        assert_eq!(stopped.status, 429, "{email} {}", stopped.body);
        assert_eq!(stopped.code(), "too_many_attempts");
        validates("Error", &stopped.body);
    }
    assert_eq!(log_in(addr, OWNER, PASSWORD).await.status, 200);
}

/// AC7: no session, a made-up one, an expired one and two cookies all get 401 and write nothing.
#[tokio::test]
async fn the_api_needs_a_session() {
    let (store, options) = fresh("accounts no session").await;
    let pool = server_pool(options).await;
    let addr = serve(store).await;
    let cookie = account(addr, OWNER_LOGIN, OWNER).await;
    let made_up = format!("{COOKIE}={}", "B".repeat(42) + "A");
    let twice = format!("{cookie}; {cookie}");

    let refused = |cookie: String| async move {
        for path in ["/api/jobs", "/api/jobs/1", "/api/profile", "/api/answers"] {
            let answer = get(addr, path, &cookie).await;
            assert_eq!(answer.status, 401, "{path} {cookie}: {}", answer.body);
            assert_eq!(answer.code(), "signed_out");
        }
        for (path, body) in [
            (
                "/api/profile",
                profile_save(Value::Null, Value::Null, "Ada"),
            ),
            ("/api/profile/resume", upload()),
            ("/api/answers", answer_save("yes")),
            ("/api/session/end", json!({})),
        ] {
            let answer = post(addr, path, &cookie, &body).await;
            assert_eq!(answer.status, 401, "{path}: {}", answer.body);
        }
    };
    for cookie in [String::new(), made_up, twice] {
        refused(cookie).await;
    }
    sqlx::query("UPDATE sessions SET expires_at_ms = 0")
        .execute(&pool)
        .await
        .unwrap();
    refused(cookie).await;
    for table in ["profile", "resumes", "application_answers"] {
        assert_eq!(count(&pool, table).await, 0, "{table}");
    }
    let without_login = send(addr, "GET", "/api/jobs", &[("Host", "localhost")], "").await;
    assert_eq!(without_login.status, 403);
}

/// AC8: B reads and writes only B's rows, and cannot name A's résumé.
#[tokio::test]
async fn one_account_cannot_reach_another_s_data() {
    let (store, options) = fresh("accounts isolation").await;
    let pool = server_pool(options).await;
    let addr = serve(store).await;
    let a = account(addr, OWNER_LOGIN, OWNER).await;
    let resume = fill(addr, &a, "Grace").await;
    let a_rows = |pool: PgPool| async move {
        let mut all = Vec::new();
        for table in ["resumes", "profile", "application_answers"] {
            let found: Vec<String> = rows(&pool, table).await;
            all.push(found);
        }
        all
    };
    let before = a_rows(pool.clone()).await;

    let b = account(addr, OTHER_LOGIN, ADA).await;
    let taken = post(
        addr,
        "/api/profile",
        &b,
        &profile_save(Value::Null, json!(resume), "Ada"),
    )
    .await;
    assert_eq!(taken.status, 409, "{}", taken.body);
    assert_eq!(taken.code(), "profile_changed");
    assert_eq!(a_rows(pool.clone()).await, before);

    fill(addr, &b, "Ada").await;
    let mine = get(addr, "/api/profile", &b).await.json();
    assert_eq!(mine["profile"]["details"]["name"], "Ada");
    let after = a_rows(pool.clone()).await;
    for (table, rows) in before.iter().zip(&after) {
        for row in table {
            assert!(rows.contains(row), "a row of A changed");
        }
    }
    let theirs = get(addr, "/api/profile", &a).await.json();
    assert_eq!(theirs["profile"]["details"]["name"], "Grace");
}

/// A page of A's whose cookie became B's, by a login in another tab: nothing is read for it and nothing is written,
/// into either account. A write that names no account is refused too.
#[tokio::test]
async fn a_page_of_one_account_writes_nothing_with_another_s_cookie() {
    let (store, options) = fresh("accounts other page").await;
    let pool = server_pool(options).await;
    let addr = serve(store).await;
    account(addr, OWNER_LOGIN, OWNER).await;
    let b = account(addr, OTHER_LOGIN, ADA).await;
    let host = addr.to_string();
    let origin = format!("http://{addr}");
    let (a_page, b_page) = (named(OWNER), named(ADA));
    let headers = |page: Option<&str>| {
        let mut headers = vec![
            ("Host", host.clone()),
            ("Tailscale-User-Login", OTHER_LOGIN.to_string()),
            ("Origin", origin.clone()),
            ("Content-Type", "application/json".to_string()),
            ("Cookie", b.clone()),
        ];
        if let Some(page) = page {
            headers.push(("AxoFlow-Account", page.to_string()));
        }
        headers
    };
    let ask = |method: &'static str, path: &'static str, page: Option<&str>, body: Value| {
        let headers = headers(page);
        async move {
            let headers: Vec<(&str, &str)> = headers
                .iter()
                .map(|(name, value)| (*name, value.as_str()))
                .collect();
            send(addr, method, path, &headers, &body.to_string()).await
        }
    };
    let writes = [
        (
            "/api/profile",
            profile_save(Value::Null, Value::Null, "Grace"),
        ),
        ("/api/profile/resume", upload()),
        ("/api/answers", answer_save("yes")),
    ];
    for (path, body) in &writes {
        for page in [Some(a_page.as_str()), None] {
            let answer = ask("POST", path, page, body.clone()).await;
            assert_eq!(answer.status, 401, "{path} {page:?}: {}", answer.body);
            assert_eq!(answer.code(), "signed_out");
        }
    }
    for path in ["/api/profile", "/api/answers", "/api/jobs"] {
        let answer = ask("GET", path, Some(&a_page), json!({})).await;
        assert_eq!(answer.status, 401, "{path}: {}", answer.body);
    }
    for table in ["profile", "resumes", "application_answers"] {
        assert_eq!(count(&pool, table).await, 0, "{table}");
    }
    for (path, body) in &writes {
        let answer = ask("POST", path, Some(&b_page), body.clone()).await;
        assert_eq!(answer.status, 200, "{path}: {}", answer.body);
    }
}

/// An edge case of the spec: a session that ends while a résumé is read leaves nothing behind.
#[tokio::test]
async fn a_session_that_ends_during_a_reading_writes_nothing() {
    let (store, options) = fresh("accounts reading").await;
    let pool = server_pool(options).await;
    let parser = Held {
        hold: true,
        ..Held::default()
    };
    let addr = serve_parser(store, parser.clone()).await;
    let cookie = account(addr, OWNER_LOGIN, OWNER).await;
    let held = cookie.clone();
    let reading =
        tokio::spawn(async move { post(addr, "/api/profile/resume", &held, &upload()).await });
    parser.started.notified().await;
    let out = post(addr, "/api/session/end", &cookie, &json!({})).await;
    assert_eq!(out.status, 204);
    parser.go.notify_one();
    let answer = reading.await.unwrap();
    assert_eq!(answer.status, 401, "{}", answer.body);
    assert_eq!(count(&pool, "resumes").await, 0);
}

/// The code the `reset-code` command prints.
async fn reset_code(store: &Store, email: &str) -> String {
    let line = commands::execute(
        store,
        BackendCommand::ResetCode {
            email: email.to_string(),
        },
    )
    .await
    .unwrap();
    line.strip_prefix("reset code: ")
        .and_then(|rest| rest.split_whitespace().next())
        .unwrap()
        .to_string()
}

async fn reset(addr: SocketAddr, email: &str, code: &str, password: &str) -> Answer {
    post(
        addr,
        "/api/password-reset",
        "",
        &json!({ "email": email, "code": code, "password": password }),
    )
    .await
}

/// AC10: a code sets a new password once, ends the older sessions, and every way it can fail reads the same.
#[tokio::test]
async fn a_reset_code_sets_a_new_password_once() {
    let (store, options) = fresh("accounts reset routes").await;
    let pool = server_pool(options).await;
    let addr = serve(store.clone()).await;
    let old = account(addr, OWNER_LOGIN, OWNER).await;
    account(addr, OTHER_LOGIN, ADA).await;

    let unknown = commands::execute(
        &store,
        BackendCommand::ResetCode {
            email: "nobody@example.com".to_string(),
        },
    )
    .await
    .unwrap_err();
    assert!(!unknown.contains("nobody"), "{unknown}");
    assert_eq!(count(&pool, "reset_codes").await, 0);

    let replaced = reset_code(&store, OWNER).await;
    let code = reset_code(&store, " OWNER@example.com").await;
    let expired = reset_code(&store, ADA).await;
    sqlx::query(
        "UPDATE reset_codes SET expires_at_ms = 0 WHERE account_id = (SELECT id FROM accounts WHERE email = $1)",
    )
    .bind(ADA)
    .execute(&pool)
    .await
    .unwrap();
    for _ in 0..10 {
        log_in(addr, OWNER, NEW_PASSWORD).await;
    }

    let short = reset(addr, OWNER, &code, "short").await;
    assert_eq!(short.status, 400);
    assert_eq!(short.code(), "invalid_request");

    let wrong = reset(addr, OWNER, "0000-0000-0000-0000", NEW_PASSWORD).await;
    for (email, code) in [
        (OWNER, replaced.as_str()),
        (ADA, expired.as_str()),
        (ADA, code.as_str()),
        ("nobody@example.com", code.as_str()),
        (OWNER, "not a code"),
    ] {
        let answer = reset(addr, email, code, NEW_PASSWORD).await;
        assert_eq!(answer.status, 400, "{email}");
        assert_eq!(answer.body, wrong.body, "{email}");
    }
    assert_eq!(wrong.code(), "reset_code_invalid");
    validates("Error", &wrong.body);

    let done = reset(addr, OWNER, &code.to_lowercase(), NEW_PASSWORD).await;
    assert_eq!(done.status, 200, "{}", done.body);
    validates("Session", &done.body);
    assert_eq!(get(addr, "/api/session", &old).await.status, 401);
    assert_eq!(get(addr, "/api/session", &done.cookie()).await.status, 200);
    assert_eq!(
        reset(addr, OWNER, &code, NEW_PASSWORD).await.body,
        wrong.body
    );
    // The count of failures went with the reset.
    assert_eq!(log_in(addr, OWNER, PASSWORD).await.status, 401);
    assert_eq!(log_in(addr, OWNER, NEW_PASSWORD).await.status, 200);
}

/// AC11: the checks on each of the four writes, and no plain password, token or code in the database.
#[tokio::test]
async fn account_writes_are_checked_and_no_secret_is_stored_plain() {
    let (store, options) = fresh("accounts writes").await;
    let pool = server_pool(options).await;
    let addr = serve(store.clone()).await;
    let cookie = account(addr, OWNER_LOGIN, OWNER).await;
    let host = addr.to_string();
    let origin = format!("http://{addr}");
    let sessions = rows(&pool, "sessions").await;

    let login = json!({ "email": ADA, "password": PASSWORD });
    let reset = json!({ "email": ADA, "code": "0", "password": PASSWORD });
    for (path, body) in [
        ("/api/accounts", &login),
        ("/api/session", &login),
        ("/api/session/end", &json!({})),
        ("/api/password-reset", &reset),
    ] {
        let base = vec![
            ("Host", host.as_str()),
            ("Tailscale-User-Login", OWNER_LOGIN),
            ("Cookie", cookie.as_str()),
        ];
        let json_type = ("Content-Type", "application/json");
        let own = ("Origin", origin.as_str());
        let text = body.to_string();
        for (extra, status) in [
            (vec![json_type], 403),
            (vec![json_type, ("Origin", "https://evil.example")], 403),
            (vec![own, ("Content-Type", "text/plain")], 415),
            (vec![own, json_type, ("Content-Length", "16385")], 413),
        ] {
            let headers = [base.clone(), extra].concat();
            let sent = if status == 413 { "" } else { text.as_str() };
            let answer = send(addr, "POST", path, &headers, sent).await;
            assert_eq!(answer.status, status, "{path}: {}", answer.body);
            if status == 403 {
                assert_eq!(answer.body, FORBIDDEN_BODY);
            }
        }
        let mut unknown = body.clone();
        unknown["extra"] = json!(1);
        let headers = [base.clone(), vec![own, json_type]].concat();
        let answer = send(addr, "POST", path, &headers, &unknown.to_string()).await;
        assert_eq!(answer.status, 400, "{path}: {}", answer.body);
    }
    assert_eq!(count(&pool, "accounts").await, 1);
    assert_eq!(rows(&pool, "sessions").await, sessions);

    let code = reset_code(&store, OWNER).await;
    let token = cookie.split_once('=').unwrap().1;
    let stored = [
        rows(&pool, "accounts").await,
        rows(&pool, "sessions").await,
        rows(&pool, "reset_codes").await,
    ]
    .concat()
    .join("\n");
    for secret in [PASSWORD, token, &code, &code.replace('-', "")] {
        assert!(!stored.contains(secret), "a secret is stored plain");
    }
    assert!(stored.contains("$argon2id$v=19$m=19456,t=2,p=1$"));
}

/// A database that fails gives 500 with no detail. This also runs as the child of the log test below, so it first makes
/// requests that succeed and that are refused.
#[tokio::test]
async fn an_account_failure_on_the_server_answers_500_with_no_detail() {
    let (store, options) = fresh("accounts failures").await;
    let pool = server_pool(options).await;
    let addr = serve(store).await;
    account(addr, OWNER_LOGIN, OWNER).await;
    assert_eq!(log_in(addr, OWNER, NEW_PASSWORD).await.status, 401);
    let taken = sign_up(addr, OTHER_LOGIN, OWNER, PASSWORD).await;
    assert_eq!(taken.status, 409);

    sqlx::query("ALTER TABLE accounts RENAME TO accounts_away")
        .execute(&pool)
        .await
        .unwrap();
    let broken = log_in(addr, OWNER, PASSWORD).await;
    assert_eq!(broken.status, 500, "{}", broken.body);
    assert_eq!(broken.code(), "internal");
    for secret in [OWNER, PASSWORD, "accounts", "SELECT"] {
        assert!(!broken.body.contains(secret), "{}", broken.body);
    }
}

/// AC11: what the account routes write to stderr. It is read from a copy of this test binary, and every line is one of
/// these, so a line that holds an email or a password fails the test.
#[test]
fn an_account_failure_logs_its_kind_and_nothing_else() {
    let this = std::env::current_exe().unwrap();
    let output = Command::new(this)
        .args([
            "an_account_failure_on_the_server_answers_500_with_no_detail",
            "--exact",
            "--nocapture",
        ])
        .output()
        .unwrap();
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(output.status.success(), "{stderr}");
    assert_eq!(
        stderr.lines().collect::<Vec<_>>(),
        [
            "dashboard: the login failed: a database query failed",
            "dashboard: the login could not be answered",
        ]
    );
}
