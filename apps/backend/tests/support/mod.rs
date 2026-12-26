//! Shared helpers for the backend tests: a store on a fresh database (from the adapter's support, reused by path), a
//! test station, and the MCP calls over HTTP.

#![allow(
    dead_code,
    unused_imports,
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test helper panics with a message when its setup is wrong, and each test uses only some of these helpers"
)]

#[path = "../../../../packages/db/tests/support/mod.rs"]
pub mod db;

use std::future::Future;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{Receiver, channel};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axoflow_backend::http::router;
use axoflow_backend::session::hash_secret;
use axoflow_backend::stations::{Reply, StationError, Stations};
use axoflow_backend::tools::Tools;
use axoflow_db::{Job, Owner, Store};
use axoflow_pipeline::stage::Stage;
use axoflow_storage::Storage;
use serde_json::Value;
use tokio::net::TcpListener;

pub use db::{act, fresh, new_job, server_pool, station, to_awaiting, you};

/// A token that is long enough for the endpoint.
pub const TOKEN: &str = "0123456789abcdef0123456789abcdef";

/// The session cookie of the account `sign_in` makes: a token of 32 zero bytes.
pub const SESSION_COOKIE: &str =
    "__Host-axoflow_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/// The header that names that account: its email in base64url.
pub const SESSION_ACCOUNT: (&str, &str) = ("AxoFlow-Account", "b3duZXJAZXhhbXBsZS5jb20");

/// A store on the throwaway MinIO that `scripts/with-test-db.mjs` starts, with a bucket of its own:
/// `AXOFLOW_TEST_STORAGE_URL`, `http://key:secret@127.0.0.1:port`, on loopback only.
pub fn test_storage() -> Storage {
    static BUCKETS: AtomicU64 = AtomicU64::new(0);
    #[expect(
        clippy::disallowed_methods,
        reason = "the tests read the throwaway store's address from this variable, and no other"
    )]
    let url = std::env::var("AXOFLOW_TEST_STORAGE_URL").expect(
        "AXOFLOW_TEST_STORAGE_URL is not set: run through node scripts/with-test-db.mjs -- cargo test",
    );
    let rest = url.strip_prefix("http://").unwrap();
    let (credentials, address) = rest.split_once('@').unwrap();
    let (key, secret) = credentials.split_once(':').unwrap();
    assert!(address.starts_with("127.0.0.1:"), "loopback only");
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let bucket = format!(
        "backend-{}-{}-{nanos}",
        std::process::id(),
        BUCKETS.fetch_add(1, Ordering::Relaxed)
    );
    Storage::new(&format!("http://{address}"), &bucket, key, secret).unwrap()
}

/// Creates the first account, signed in with `SESSION_COOKIE`.
pub async fn sign_in(store: &Store) -> Owner {
    let token = SESSION_COOKIE.split_once('=').unwrap().1;
    db::account(store, "owner@example.com", hash_secret(token)).await
}

/// A station that answers each stage with a set reply, after a delay. A stage that is not listed gets a draft written.
#[derive(Clone)]
pub struct Script {
    pub replies: Vec<(Stage, Result<Reply, StationError>)>,
    pub delay: Duration,
}

impl Script {
    pub fn with(stage: Stage, reply: Result<Reply, StationError>) -> Script {
        Script {
            replies: vec![(stage, reply)],
            delay: Duration::ZERO,
        }
    }

    pub fn slow(mut self, delay: Duration) -> Script {
        self.delay = delay;
        self
    }
}

impl Stations for Script {
    fn name(&self, _stage: Stage) -> &'static str {
        "test-station"
    }

    fn run(
        &self,
        stage: Stage,
        _job: &Job,
    ) -> impl Future<Output = Result<Reply, StationError>> + Send {
        let reply = self
            .replies
            .iter()
            .find(|(listed, _)| *listed == stage)
            .map(|(_, reply)| reply.clone())
            .unwrap_or_else(|| {
                Ok(Reply::Written {
                    reason: "test draft".to_string(),
                })
            });
        let delay = self.delay;
        async move {
            tokio::time::sleep(delay).await;
            reply
        }
    }
}

/// A Scout verdict with the score given, which the screen reads as shortlist, borderline (ask) or skip.
pub fn verdict(score: f64, stops: &[&str]) -> Reply {
    let stops: Vec<String> = stops.iter().map(|stop| format!("\"{stop}\"")).collect();
    Reply::Verdict(format!(
        "{{\"score\":{score},\"dimensions\":{{\"cvMatch\":{{\"status\":\"supported\"}},\"direction\":{{\"status\":\"supported\"}},\"pay\":{{\"status\":\"supported\"}},\"culture\":{{\"status\":\"supported\"}},\"redFlags\":{{\"status\":\"supported\"}}}},\"hardStops\":[{}],\"reason\":\"test verdict\"}}",
        stops.join(",")
    ))
}

/// Starts the endpoint on a free loopback port with the stand-ins. Returns its URL.
pub async fn serve_with<S: Stations>(store: Store, stations: S, limit: Duration) -> String {
    serve_with_hosts(store, stations, limit, Vec::new()).await
}

/// Starts the endpoint as `serve_with`, and with the extra `Host` names given.
pub async fn serve_with_hosts<S: Stations>(
    store: Store,
    stations: S,
    limit: Duration,
    hosts: Vec<String>,
) -> String {
    let tools = Tools::new(store, stations, limit);
    let app = router(tools, TOKEN.to_string(), hosts);
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    format!("http://{addr}/mcp")
}

/// One JSON-RPC call to the endpoint, made off the async threads. Returns the status and the parsed body.
pub async fn rpc(
    url: &str,
    token: Option<&str>,
    body: serde_json::Value,
) -> (u16, serde_json::Value) {
    let url = url.to_string();
    let token = token.map(str::to_string);
    tokio::task::spawn_blocking(move || {
        let agent: ureq::Agent = ureq::Agent::config_builder()
            .http_status_as_error(false)
            .build()
            .into();
        let mut request = agent
            .post(&url)
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream");
        if let Some(token) = token {
            request = request.header("Authorization", &format!("Bearer {token}"));
        }
        let mut response = request.send(body.to_string()).unwrap();
        let status = response.status().as_u16();
        let text = response.body_mut().read_to_string().unwrap();
        let parsed = if text.is_empty() {
            serde_json::Value::Null
        } else {
            serde_json::from_str(&text).unwrap_or(serde_json::Value::String(text))
        };
        (status, parsed)
    })
    .await
    .unwrap()
}

/// A tools/call with the arguments given, with the token. Returns the structured content, or the JSON-RPC error.
pub async fn call(
    url: &str,
    tool: &str,
    arguments: serde_json::Value,
) -> Result<serde_json::Value, serde_json::Value> {
    let (status, body) = rpc(
        url,
        Some(TOKEN),
        serde_json::json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":tool,"arguments":arguments}}),
    )
    .await;
    assert_eq!(status, 200, "a call with the token is answered");
    if let Some(error) = body.get("error") {
        return Err(error.clone());
    }
    Ok(body["result"]["structuredContent"].clone())
}

/// Sends a `step` for one job over a raw socket and returns the socket, still open. The caller drops it to make the client
/// leave. The request is written in full before this returns.
pub async fn send_step_and_keep_socket(url: &str, id: i64) -> std::net::TcpStream {
    let address = url
        .trim_start_matches("http://")
        .trim_end_matches("/mcp")
        .to_string();
    let body = serde_json::json!({"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"step","arguments":{"job_id": id}}})
        .to_string();
    let request = format!(
        "POST /mcp HTTP/1.1\r\nHost: {address}\r\nAuthorization: Bearer {TOKEN}\r\nContent-Type: application/json\r\nAccept: application/json, text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    tokio::task::spawn_blocking(move || {
        let mut stream = std::net::TcpStream::connect(address).unwrap();
        std::io::Write::write_all(&mut stream, request.as_bytes()).unwrap();
        stream
    })
    .await
    .unwrap()
}

/// Waits until a loop holds the job. A held job shows the server read the request and began the step.
pub async fn wait_until_claimed(store: &Store, id: i64) {
    for _ in 0..500 {
        if store.job_work(id).await.unwrap().claimed {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("the step did not start: no loop claimed job {id}");
}

/// Waits up to ten seconds for the job to reach the stage given.
pub async fn wait_for_stage(store: &Store, id: i64, stage: Stage) {
    for _ in 0..1000 {
        if store.job(id).await.unwrap().state.stage() == stage {
            return;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    panic!("job {id} did not reach {stage:?}");
}

/// Listens on a free loopback port, hands each request's text to the test and answers 200, as a GlitchTip or an Umami
/// would.
pub fn stand_in() -> (SocketAddr, Receiver<String>) {
    stand_in_answering("{}")
}

/// As `stand_in`, with this body in each answer.
pub fn stand_in_answering(body: &'static str) -> (SocketAddr, Receiver<String>) {
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    let (sent, received) = channel();
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let mut stream = stream.unwrap();
            let _ = sent.send(read_request(&mut stream));
            let _ = write!(
                stream,
                "HTTP/1.1 200 x\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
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

pub fn next(received: &Receiver<String>) -> String {
    received
        .recv_timeout(Duration::from_secs(10))
        .expect("a report arrives")
}

pub fn nothing_more(received: &Receiver<String>) {
    assert!(received.recv_timeout(Duration::from_millis(300)).is_err());
}

/// The event inside a request: the envelope's third line.
pub fn event(request: &str) -> Value {
    let (_, body) = request.split_once("\r\n\r\n").unwrap();
    serde_json::from_str(body.lines().nth(2).unwrap()).unwrap()
}
