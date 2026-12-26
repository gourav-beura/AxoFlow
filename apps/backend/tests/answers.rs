//! The answers routes (AC1, AC2 and AC5 to AC11): what they return, what a refused write leaves behind and what a failure
//! logs. The first test holds the core's questions, countries and limits to the contract's. Every value is invented.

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
use std::time::Duration;

use axoflow_backend::access::Access;
use axoflow_backend::dashboard::router;
use axoflow_backend::resume::ResumeParser;
use axoflow_backend::settings::Dashboard;
use axoflow_db::Store;
use axoflow_pipeline::answers::{
    COUNTRIES, Kind, MAX_CHANGES, MAX_COUNTRIES, MAX_ITEM, MAX_ITEMS, MAX_TEXT, QUESTIONS, Scope,
};
use axoflow_pipeline::model_call::ModelCall;
use axoflow_pipeline::profile::Details;
use axoflow_resume::ReadError;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{SESSION_ACCOUNT, SESSION_COOKIE, fresh, server_pool, sign_in};
use tokio::net::TcpListener;

const LOGIN: &str = "dev@example.com";

#[test]
fn the_core_has_the_contract_s_questions_countries_and_limits() {
    let contract: Value = serde_json::from_str(include_str!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../packages/api/openapi.json"
    )))
    .unwrap();
    let schemas = &contract["components"]["schemas"];
    let asked = &schemas["AnswerQuestion"];

    let ids: Vec<&str> = QUESTIONS.iter().map(|question| question.id).collect();
    assert_eq!(
        asked["enum"],
        json!(ids),
        "the same questions in the same order"
    );
    assert_eq!(asked["x-questions"].as_object().unwrap().len(), ids.len());
    for question in &QUESTIONS {
        let (kind, options) = match question.kind {
            Kind::One(options) => ("one", Some(options)),
            Kind::Many(options) => ("many", Some(options)),
            Kind::Text => ("text", None),
            Kind::List => ("list", None),
        };
        let country = match question.scope {
            Scope::Anywhere => "none",
            Scope::EachCountry => "required",
            Scope::UnitedStates => "US",
        };
        let mut expected = json!({ "kind": kind, "country": country });
        if let Some(options) = options {
            expected["options"] = json!(options);
        }
        assert_eq!(
            asked["x-questions"][question.id], expected,
            "{}",
            question.id
        );
    }
    assert_eq!(schemas["CountryCode"]["enum"], json!(COUNTRIES.as_slice()));
    assert_eq!(
        asked["x-limits"],
        json!({
            "text": MAX_TEXT,
            "listItem": MAX_ITEM,
            "listItems": MAX_ITEMS,
            "countries": MAX_COUNTRIES,
            "changes": MAX_CHANGES
        })
    );
    let values = &schemas["AnswerReply"]["anyOf"][0]["properties"]["values"];
    assert_eq!(values["maxItems"], json!(MAX_ITEMS));
    assert_eq!(values["items"]["maxLength"], json!(MAX_TEXT));
    let changes = &schemas["SaveAnswersRequest"]["properties"]["changes"];
    assert_eq!(changes["maxItems"], json!(MAX_CHANGES));
}

struct NoParser;

impl ResumeParser for NoParser {
    fn read(
        &self,
        _pdf: Vec<u8>,
    ) -> impl Future<Output = (Result<Details, ReadError>, ModelCall)> + Send {
        std::future::pending()
    }
}

async fn serve(store: Store) -> SocketAddr {
    sign_in(&store).await;
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(store, None, access, None::<NoParser>, None, false);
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

async fn send(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, String)],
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

async fn post(addr: SocketAddr, body: &Value) -> Answer {
    send(addr, "POST", "/api/answers", &own(addr), &body.to_string()).await
}

async fn get(addr: SocketAddr) -> Value {
    let answer = send(addr, "GET", "/api/answers", &own(addr), "").await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    validates("AnswersResponse", &answer.body);
    answer.json()
}

fn answered(values: &[&str]) -> Value {
    json!({ "state": "answered", "values": values })
}

fn declined() -> Value {
    json!({ "state": "declined" })
}

fn change(question: &str, country: Option<&str>, from: Value, to: Value) -> Value {
    json!({ "question": question, "country": country, "from": from, "to": to })
}

fn save(changes: &[Value]) -> Value {
    json!({ "changes": changes })
}

/// A new answer to a question that had none.
fn first(question: &str, country: Option<&str>, to: Value) -> Value {
    change(question, country, Value::Null, to)
}

async fn count(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM application_answers")
        .fetch_one(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_save_returns_the_entries_and_a_stale_one_changes_nothing() {
    let (store, options) = fresh("answers routes").await;
    let pool = server_pool(options).await;
    let addr = serve(store).await;
    assert_eq!(get(addr).await, json!({ "answers": [] }));

    let body = save(&[
        first("gender", Some("US"), declined()),
        first("relocate", None, answered(&["no"])),
    ]);
    let saved = post(addr, &body).await;
    assert_eq!(saved.status, 200, "{}", saved.body);
    validates("AnswersResponse", &saved.body);
    let entries = saved.json();
    assert_eq!(entries["answers"][0]["question"], "relocate");
    assert_eq!(entries["answers"][0]["country"], Value::Null);
    assert_eq!(entries["answers"][0]["reply"], answered(&["no"]));
    assert_eq!(entries["answers"][1]["reply"], declined());
    assert_eq!(entries["answers"].as_array().unwrap().len(), 2);
    assert_eq!(get(addr).await, entries);
    assert_eq!(post(addr, &body).await.status, 200, "sent again");
    assert_eq!(count(&pool).await, 2);

    let stale = post(addr, &save(&[first("relocate", None, answered(&["yes"]))])).await;
    assert_eq!(stale.status, 409, "{}", stale.body);
    validates("Error", &stale.body);
    assert_eq!(stale.json()["code"], "answers_changed");
    assert_eq!(get(addr).await, entries);
}

#[tokio::test]
async fn a_refused_value_is_400_and_no_row_changes() {
    let (store, options) = fresh("answers refusals").await;
    let pool = server_pool(options).await;
    let addr = serve(store).await;
    let good = || first("relocate", None, answered(&["yes"]));
    let long = "x".repeat(201);
    let twenty_one: Vec<Value> = COUNTRIES[..21]
        .iter()
        .map(|code| first("sponsorship_now", Some(code), declined()))
        .collect();
    let refused = [
        first("salary", None, declined()),
        first("sponsorship_now", Some("XX"), declined()),
        first("sponsorship_now", None, declined()),
        first("start_availability", Some("US"), declined()),
        first("gender", Some("DE"), declined()),
        first("work_permit", Some("US"), answered(&["tourist"])),
        first("work_permit", Some("US"), answered(&["citizen", "other"])),
        first("start_availability", None, answered(&[])),
        first("start_availability", None, answered(&["  "])),
        first(
            "start_availability",
            None,
            json!({"state": "declined", "values": ["May"]}),
        ),
        first("start_availability", None, answered(&[long.as_str()])),
        good(),
        json!({"question": "gender", "country": "US", "from": null, "to": null, "extra": 1}),
        json!({"question": "gender", "country": "US", "to": null}),
    ];
    let mut bodies: Vec<Value> = refused
        .into_iter()
        .map(|change| save(&[good(), change]))
        .collect();
    bodies.push(save(&twenty_one));
    bodies.push(save(&[]));
    bodies.push(json!({ "changes": [good()], "extra": true }));
    for body in bodies {
        let answer = post(addr, &body).await;
        assert_eq!(answer.status, 400, "{body}: {}", answer.body);
        validates("Error", &answer.body);
        assert_eq!(count(&pool).await, 0, "{body}");
    }

    for (question, country, value, message) in [
        (
            "pay_expectation",
            Some("US"),
            long.as_str(),
            "pay_expectation.US: Use at most 200 characters.",
        ),
        (
            "pay_expectation",
            Some("US"),
            "SSN 123-45-6789",
            "pay_expectation.US: Remove the ID or passport number. AxoFlow does not keep them.",
        ),
        (
            "excluded_companies",
            None,
            "passport X1234567",
            "excluded_companies: Remove the ID or passport number. AxoFlow does not keep them.",
        ),
    ] {
        let answer = post(
            addr,
            &save(&[good(), first(question, country, answered(&[value]))]),
        )
        .await;
        assert_eq!(answer.status, 400, "{}", answer.body);
        assert_eq!(answer.json()["message"], message);
        assert_eq!(count(&pool).await, 0);
    }
    let pay = first(
        "pay_expectation",
        Some("US"),
        answered(&["USD 150,000 a year"]),
    );
    assert_eq!(post(addr, &save(&[pay])).await.status, 200);
}

#[tokio::test]
async fn a_write_comes_only_from_the_dashboard_s_own_page() {
    let (store, options) = fresh("answers writes").await;
    let pool = server_pool(options).await;
    let addr = serve(store).await;
    let body = save(&[first("relocate", None, declined())]).to_string();
    let without = |name: &str| {
        own(addr)
            .into_iter()
            .filter(|(header, _)| *header != name)
            .collect::<Vec<_>>()
    };
    let with = |name: &'static str, value: &str| {
        let mut headers = without(name);
        headers.push((name, value.to_string()));
        headers
    };
    let mut twice = own(addr);
    twice.push(("Origin", format!("http://{addr}")));
    for (headers, status) in [
        (with("Tailscale-User-Login", "not-a-login"), 403),
        (without("Origin"), 403),
        (with("Origin", "https://other.example.com"), 403),
        (twice, 403),
        (with("Content-Type", "text/plain"), 415),
    ] {
        let answer = send(addr, "POST", "/api/answers", &headers, &body).await;
        assert_eq!(answer.status, status, "{headers:?}: {}", answer.body);
    }
    // The declared length alone refuses it, before any of the body is read.
    let large = with("Content-Length", &(1024 * 1024 + 1).to_string());
    let answer = send(addr, "POST", "/api/answers", &large, "").await;
    assert_eq!(answer.status, 413, "{}", answer.body);
    validates("Error", &answer.body);
    assert_eq!(count(&pool).await, 0);
    let unbuilt = send(addr, "POST", "/api/approvals", &own(addr), "{}").await;
    assert_eq!(unbuilt.status, 405);
}

/// A database that fails and a stored row the core refuses each get a 500 with no detail. This also runs as the child of
/// the log test below, so it first makes a save that succeeds, one that is refused and one that is stale.
#[tokio::test]
async fn an_answers_failure_on_the_server_answers_500_with_no_detail() {
    let (store, options) = fresh("answers server failures").await;
    let pool = server_pool(options).await;
    let addr = serve(store).await;
    let internal = json!({
        "code": "internal",
        "message": "Something went wrong on the server. Try again in a moment."
    });
    let rename = |statement: &'static str| {
        let pool = pool.clone();
        async move { sqlx::query(statement).execute(&pool).await.unwrap() }
    };

    let titles = |title| save(&[first("target_titles", None, answered(&[title]))]);
    let saved = post(addr, &titles("Kept Title")).await;
    assert_eq!(saved.status, 200, "{}", saved.body);
    let number = first(
        "pay_expectation",
        Some("US"),
        answered(&["SSN 123-45-6789"]),
    );
    let refused = post(addr, &save(&[number])).await;
    assert_eq!(refused.status, 400, "{}", refused.body);
    assert!(!refused.body.contains("123-45-6789"), "{}", refused.body);
    let stale = post(addr, &titles("Stale Title")).await;
    assert_eq!(stale.status, 409, "{}", stale.body);
    assert!(!stale.body.contains(" Title"), "{}", stale.body);

    rename("ALTER TABLE application_answers RENAME TO answers_gone").await;
    let body = save(&[first("start_availability", None, answered(&["In May"]))]);
    let answer = post(addr, &body).await;
    assert_eq!(answer.status, 500, "{}", answer.body);
    assert_eq!(answer.json(), internal);
    rename("ALTER TABLE answers_gone RENAME TO application_answers").await;

    rename(
        "INSERT INTO application_answers (question, state, answer, saved_at_ms, account_id) \
         SELECT 'relocate', 'answered', '{often}', 0, id FROM accounts",
    )
    .await;
    let answer = send(addr, "GET", "/api/answers", &own(addr), "").await;
    assert_eq!(answer.status, 500, "{}", answer.body);
    assert_eq!(answer.json(), internal);
}

/// AC10: what the routes write to stderr when saves succeed, are refused and fail. It is read from a copy of this test
/// binary, and every line is one of these, so a line that holds an answer fails the test.
#[test]
fn an_answers_failure_logs_its_kind_and_nothing_else() {
    let this = std::env::current_exe().unwrap();
    let output = Command::new(this)
        .args([
            "an_answers_failure_on_the_server_answers_500_with_no_detail",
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
            "dashboard: the answers save failed: a database query failed",
            "dashboard: the answers save could not be answered",
            "dashboard: the answers failed: a stored answer is not one the rules accept",
            "dashboard: the answers could not be answered",
        ]
    );
}
