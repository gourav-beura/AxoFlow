//! `POST /api/jobs/{id}/queue` and `/take-back` over HTTP (docs/adr/0060-apply-queue.md): the job they answer with, the
//! checks every write passes, the refusals, the list and its tag, and that no tool sees a queued job. Every value is
//! invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::process::{Command, Stdio};
use std::time::Duration;

use axoflow_backend::access::Access;
use axoflow_backend::dashboard::router;
use axoflow_backend::settings::Dashboard;
use axoflow_backend::stations::stand_in::StandIns;
use axoflow_db::Store;
use axoflow_pipeline::stage::{Stage, Step};
use axoflow_resume::ClaudeReader;
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{
    SESSION_ACCOUNT, SESSION_COOKIE, act, call, fresh, new_job, serve_with, server_pool, sign_in,
    you,
};
use tokio::net::TcpListener;

const LOGIN: &str = "dev@example.com";

/// The router on a loopback port, with the first account signed in.
async fn serve(store: Store) -> SocketAddr {
    sign_in(&store).await;
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(store, None, access, None::<ClaudeReader>, None, false);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

/// A job of the signed-in account as a pull leaves it: found, held and listed. The account has a saved title.
async fn pulled(store: &Store, pool: &PgPool, name: &str) -> i64 {
    let id = store
        .add(new_job(&format!("https://example.com/route-{name}")))
        .await
        .unwrap()
        .id;
    sqlx::query("UPDATE job_work SET held = true, listed = true WHERE job_id = $1")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO application_answers (account_id, question, state, answer, saved_at_ms) \
         SELECT account_id, 'target_titles', 'answered', ARRAY['Engineer'], 1 FROM jobs WHERE id = $1 \
         ON CONFLICT DO NOTHING",
    )
    .bind(id)
    .execute(pool)
    .await
    .unwrap();
    id
}

async fn press(addr: SocketAddr, id: i64, action: &str) -> Answer {
    let path = format!("/api/jobs/{id}/{action}");
    send(addr, "POST", &path, &own(addr), "{}").await
}

async fn list(addr: SocketAddr) -> Answer {
    send(addr, "GET", "/api/jobs", &own(addr), "").await
}

async fn rows(pool: &PgPool) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM job_history")
        .fetch_one(pool)
        .await
        .unwrap()
}

struct Answer {
    status: u16,
    body: String,
    /// The list's tag, when the answer has one.
    tag: Option<String>,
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
            tag: head.lines().find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("etag")
                    .then(|| value.trim().to_string())
            }),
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

type Case<'a> = (Vec<(&'a str, String)>, &'a str, u16);

#[tokio::test]
async fn ac1_ac4_each_press_answers_with_the_job_and_changes_the_list_and_its_tag() {
    let (store, options) = fresh("route moves").await;
    let pool = server_pool(options).await;
    let addr = serve(store.clone()).await;
    let id = pulled(&store, &pool, "a").await;
    let before = list(addr).await;
    assert_eq!(before.json()["jobs"][0]["applyQueue"], "can_add");

    let answer = press(addr, id, "queue").await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    validates("Job", &answer.body);
    let job = answer.json();
    assert_eq!(job["stage"], "shortlisted");
    assert_eq!(job["applyQueue"], "started");
    assert_eq!(job["reason"], "found by the feed");
    let queued = list(addr).await;
    assert_eq!(queued.json()["jobs"][0]["applyQueue"], "started");
    assert_ne!(queued.tag, before.tag);

    // Asking again writes nothing.
    let written = rows(&pool).await;
    assert_eq!(press(addr, id, "queue").await.status, 200);
    assert_eq!(rows(&pool).await, written);

    let answer = press(addr, id, "take-back").await;
    assert_eq!(answer.status, 200, "{}", answer.body);
    validates("Job", &answer.body);
    assert_eq!(answer.json()["stage"], "found");
    assert_eq!(answer.json()["applyQueue"], "can_add");
    let back = list(addr).await;
    assert_ne!(back.tag, queued.tag);
}

#[tokio::test]
async fn ac7_ac8_ac9_a_refused_press_writes_nothing() {
    let (store, options) = fresh("route refusals").await;
    let pool = server_pool(options).await;
    let addr = serve(store.clone()).await;
    let id = pulled(&store, &pool, "a").await;
    let skipped = pulled(&store, &pool, "b").await;
    store.act(skipped, &act(Step::Skip, you())).await.unwrap();
    let written = rows(&pool).await;

    let answer = press(addr, skipped, "queue").await;
    assert_eq!(answer.status, 409, "{}", answer.body);
    assert_eq!(answer.json()["code"], "wrong_stage");
    validates("Error", &answer.body);
    assert_eq!(press(addr, id + 1000, "queue").await.status, 404);
    for bad in ["007", "j_1"] {
        let path = format!("/api/jobs/{bad}/queue");
        assert_eq!(
            send(addr, "POST", &path, &own(addr), "{}").await.status,
            404
        );
    }

    let path = format!("/api/jobs/{id}/queue");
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
    // Each case is the headers, the body and the status that refuses them.
    let cases: [Case; 6] = [
        (without("Cookie"), "{}", 401),
        (
            with(SESSION_ACCOUNT.0, "b3RoZXJAZXhhbXBsZS5jb20"),
            "{}",
            401,
        ),
        (with("Origin", "https://elsewhere.example"), "{}", 403),
        (with("Content-Type", "text/plain"), "{}", 415),
        (own(addr), "{\"stage\":\"ready\"}", 400),
        (own(addr), "", 400),
    ];
    for (headers, body, status) in cases {
        let answer = send(addr, "POST", &path, &headers, body).await;
        assert_eq!(answer.status, status, "{body} {}", answer.body);
    }
    let long = format!("{{}}{}", " ".repeat(2000));
    assert_eq!(
        send(addr, "POST", &path, &own(addr), &long).await.status,
        413
    );
    assert_eq!(rows(&pool).await, written);
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Found);
}

#[tokio::test]
async fn ac2_no_tool_sees_a_queued_job() {
    let (store, options) = fresh("route tools").await;
    let pool = server_pool(options).await;
    let addr = serve(store.clone()).await;
    let id = pulled(&store, &pool, "a").await;
    assert_eq!(press(addr, id, "queue").await.status, 200);
    let written = rows(&pool).await;
    let tools = serve_with(store.clone(), StandIns, Duration::from_secs(5)).await;

    for arguments in [json!({"queue": "prepare"}), json!({"queue": "apply"})] {
        let reply = call(&tools, "step", arguments).await.unwrap();
        assert_eq!(reply["result"], "nothing_waiting", "{reply}");
    }
    let reply = call(&tools, "step", json!({"job_id": id})).await.unwrap();
    assert_eq!(reply["result"], "writing_unavailable", "{reply}");
    let board = call(&tools, "board", json!({"queue": "prepare"}))
        .await
        .unwrap();
    // The board counts it as waiting for its letter, though these stations cannot write one.
    assert_eq!(board["waiting"], 1, "{board}");
    assert_eq!(rows(&pool).await, written);
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::Shortlisted
    );
}
