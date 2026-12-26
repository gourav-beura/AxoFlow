//! The adapter against a local listener (AC7, AC9, AC11, AC12): the request, the two tries, the full queue, the stuck
//! server, the stop and the log lines. No test reaches a Langfuse.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

use std::net::SocketAddr;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axoflow_langfuse::{Account, Error, Exporter, Langfuse, Log, QUEUE_LIMIT, Trace, valid_url};
use axoflow_pipeline::model_call::{Attempt, ModelCall, Outcome, Tokens};
use serde_json::{Value, json};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

const SECRET: &str = "sk-lf-invented-never-real";
const PROJECT: &str = "invented-project";

fn call() -> ModelCall {
    ModelCall {
        task: "a-task",
        asked_model: "claude-opus-5-6".to_string(),
        served_model: Some("claude-opus-4-8".to_string()),
        attempts: vec![Attempt {
            model: "claude-opus-4-8".to_string(),
            tokens: Some(Tokens {
                input: 1_000,
                output: 200,
                cache_read: 3,
                cache_write: 4,
            }),
        }],
        input: "the invented instruction".to_string(),
        output: Some("the invented answer".to_string()),
        outcome: Outcome::Ok,
        batch: false,
        request_id: Some("req_test".to_string()),
        instruction_version: Some(1),
        tags: &["profile"],
    }
}

const EMAIL: &str = "zoë@example.com";
const SESSION_ID: &str = "an-invented-session-id";
const COMMIT: &str = "0123456789abcdef0123456789abcdef01234567";

fn signed_in() -> Trace {
    let mut trace = trace(call());
    trace.account = Some(Account {
        user_id: EMAIL.to_string(),
        session_id: Some(SESSION_ID.to_string()),
    });
    trace
}

fn trace(call: ModelCall) -> Trace {
    Trace {
        call,
        account: None,
        start: UNIX_EPOCH + Duration::from_secs(1_000),
        duration: Duration::from_millis(1_500),
    }
}

/// What the listener does with each request.
#[derive(Clone, Copy)]
enum Reply {
    Answer(u16, &'static str),
    Never,
}

/// A request as it arrived.
struct Received {
    head: String,
    body: String,
}

/// Listens on loopback and answers each request with the next reply, the last one again and again.
async fn listen(replies: Vec<Reply>) -> (SocketAddr, Arc<Mutex<Vec<Received>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let received = Arc::new(Mutex::new(Vec::new()));
    let seen = Arc::clone(&received);
    tokio::spawn(async move {
        let mut held = Vec::new();
        let mut count = 0;
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut bytes = Vec::new();
            let (head, body) = loop {
                let mut chunk = [0u8; 4096];
                let read = stream.read(&mut chunk).await.unwrap();
                assert!(read > 0, "the request ended early");
                bytes.extend_from_slice(&chunk[..read]);
                let text = String::from_utf8_lossy(&bytes).into_owned();
                let Some((head, body)) = text.split_once("\r\n\r\n") else {
                    continue;
                };
                let length: usize = head
                    .lines()
                    .find_map(|line| {
                        let (name, value) = line.split_once(':')?;
                        name.eq_ignore_ascii_case("content-length")
                            .then(|| value.trim().parse().unwrap())
                    })
                    .unwrap();
                if body.len() >= length {
                    break (head.to_string(), body.to_string());
                }
            };
            seen.lock().unwrap().push(Received { head, body });
            let reply = replies[count.min(replies.len() - 1)];
            count += 1;
            match reply {
                Reply::Never => held.push(stream),
                Reply::Answer(status, body) => {
                    let answer = format!(
                        "HTTP/1.1 {status} x\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    stream.write_all(answer.as_bytes()).await.unwrap();
                }
            }
        }
    });
    (addr, received)
}

fn langfuse(addr: SocketAddr) -> Langfuse {
    Langfuse::new(
        &format!("http://{addr}/llmops"),
        PROJECT,
        SECRET,
        "dev",
        None,
    )
    .unwrap()
}

fn log() -> (Log, Arc<Mutex<Vec<String>>>) {
    let lines = Arc::new(Mutex::new(Vec::new()));
    let into = Arc::clone(&lines);
    let log: Log = Arc::new(move |line: &str| into.lock().unwrap().push(line.to_string()));
    (log, lines)
}

async fn wait_until(done: impl Fn() -> bool) {
    let started = Instant::now();
    while !done() {
        assert!(
            started.elapsed() < Duration::from_secs(20),
            "it took too long"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

fn value<'a>(span: &'a Value, key: &str) -> Option<&'a Value> {
    span["attributes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|attribute| attribute["key"] == key)
        .map(|attribute| &attribute["value"])
}

fn attribute<'a>(span: &'a Value, key: &str) -> Option<&'a str> {
    value(span, key).map(|value| value["stringValue"].as_str().unwrap())
}

fn span(body: &str) -> Value {
    let body: Value = serde_json::from_str(body).unwrap();
    body["resourceSpans"][0]["scopeSpans"][0]["spans"][0].clone()
}

#[tokio::test]
async fn one_call_is_one_generation_span_with_its_headers() {
    let (addr, received) = listen(vec![Reply::Answer(200, "{}")]).await;
    langfuse(addr).deliver(&trace(call())).await.unwrap();
    let received = received.lock().unwrap();
    assert_eq!(received.len(), 1);
    let head = received[0].head.to_ascii_lowercase();
    assert!(
        head.starts_with("post /llmops/api/public/otel/v1/traces http/1.1"),
        "{head}"
    );
    assert!(
        head.contains(&format!("authorization: bearer {SECRET}")),
        "{head}"
    );
    assert!(
        head.contains(&format!("langfuse-project-id: {PROJECT}")),
        "{head}"
    );
    assert!(head.contains("x-langfuse-ingestion-version: 4"), "{head}");
    assert!(head.contains("content-type: application/json"), "{head}");

    let span = span(&received[0].body);
    assert_eq!(span["name"], "a-task");
    assert_eq!(span["traceId"].as_str().unwrap().len(), 32);
    assert_eq!(span["spanId"].as_str().unwrap().len(), 16);
    assert_eq!(span["startTimeUnixNano"], "1000000000000");
    assert_eq!(span["endTimeUnixNano"], "1001500000000");
    assert_eq!(
        attribute(&span, "langfuse.observation.type"),
        Some("generation")
    );
    assert_eq!(
        attribute(&span, "gen_ai.request.model"),
        Some("claude-opus-5-6")
    );
    assert_eq!(
        attribute(&span, "langfuse.observation.model.name"),
        Some("claude-opus-4-8")
    );
    assert_eq!(attribute(&span, "langfuse.environment"), Some("dev"));
    assert_eq!(
        attribute(&span, "langfuse.observation.input"),
        Some("the invented instruction")
    );
    assert_eq!(
        attribute(&span, "langfuse.observation.output"),
        Some("the invented answer")
    );
    let usage: Value =
        serde_json::from_str(attribute(&span, "langfuse.observation.usage_details").unwrap())
            .unwrap();
    assert_eq!(
        usage,
        json!({"input": 1000, "output": 200, "cache_read_input_tokens": 3,
               "cache_creation_input_tokens": 4})
    );
    // 1,000 at $5, 200 at $25, 3 at $0.50 and 4 at $6.25 per million.
    assert_eq!(
        attribute(&span, "langfuse.observation.cost_details"),
        Some("{\"total\":0.010026500}")
    );
    assert_eq!(
        attribute(&span, "langfuse.observation.metadata.request_id"),
        Some("req_test")
    );
    assert_eq!(attribute(&span, "langfuse.observation.level"), None);
    assert!(span.get("status").is_none());
}

#[tokio::test]
async fn a_failure_is_marked_and_has_no_tokens_or_cost_when_none_are_known() {
    let (addr, received) = listen(vec![Reply::Answer(200, "{}")]).await;
    let mut failed = call();
    failed.attempts.clear();
    failed.output = None;
    failed.outcome = Outcome::Error("cancelled");
    failed.input = "é".repeat(40_000);
    let mut long = trace(failed);
    long.start = SystemTime::now();
    langfuse(addr).deliver(&long).await.unwrap();
    let span = span(&received.lock().unwrap()[0].body);
    assert_eq!(
        attribute(&span, "langfuse.observation.level"),
        Some("ERROR")
    );
    assert_eq!(
        attribute(&span, "langfuse.observation.status_message"),
        Some("cancelled")
    );
    assert_eq!(span["status"]["code"], 2);
    for absent in [
        "langfuse.observation.usage_details",
        "langfuse.observation.cost_details",
        "langfuse.observation.output",
    ] {
        assert_eq!(attribute(&span, absent), None, "{absent}");
    }
    let input = attribute(&span, "langfuse.observation.input").unwrap();
    assert!(input.starts_with('é') && input.contains("[cut:"));
    assert!(input.len() < 66_000, "{}", input.len());
}

#[tokio::test]
async fn only_some_failures_are_tried_again_with_the_same_ids() {
    for status in [408, 429, 502, 503, 504] {
        let (addr, received) =
            listen(vec![Reply::Answer(status, ""), Reply::Answer(200, "{}")]).await;
        langfuse(addr).deliver(&trace(call())).await.unwrap();
        let received = received.lock().unwrap();
        assert_eq!(received.len(), 2, "{status}");
        assert_eq!(received[0].body, received[1].body, "{status}");
    }
    let rejected = r#"{"partialSuccess":{"rejectedSpans":"1","errorMessage":"no"}}"#;
    for (reply, error) in [
        (Reply::Answer(401, ""), Error::Status(401)),
        (Reply::Answer(500, ""), Error::Status(500)),
        (Reply::Answer(200, rejected), Error::Rejected),
    ] {
        let (addr, received) = listen(vec![reply]).await;
        assert_eq!(langfuse(addr).deliver(&trace(call())).await, Err(error));
        assert_eq!(received.lock().unwrap().len(), 1, "{error}");
    }
}

#[tokio::test]
async fn a_refused_connection_and_a_silent_server_end_within_the_limits() {
    let unused = {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        listener.local_addr().unwrap()
    };
    assert_eq!(
        langfuse(unused).deliver(&trace(call())).await,
        Err(Error::Unreachable)
    );
    let (addr, received) = listen(vec![Reply::Never]).await;
    let started = Instant::now();
    assert_eq!(
        langfuse(addr).deliver(&trace(call())).await,
        Err(Error::TimedOut)
    );
    assert!(started.elapsed() < Duration::from_secs(12));
    assert_eq!(received.lock().unwrap().len(), 2);
}

#[tokio::test]
async fn a_full_queue_drops_at_once_and_a_stop_does_not_wait_for_a_stuck_server() {
    let (addr, _received) = listen(vec![Reply::Never]).await;
    let (log, lines) = log();
    let exporter = Exporter::start(langfuse(addr), log);
    let started = Instant::now();
    for _ in 0..QUEUE_LIMIT + 5 {
        exporter.send(trace(call()));
    }
    assert!(started.elapsed() < Duration::from_secs(1));
    assert_eq!(
        *lines.lock().unwrap(),
        ["langfuse: sending traces is failing: the queue of traces is full"]
    );
    let stopping = Instant::now();
    exporter.stop(Duration::from_secs(3)).await;
    let waited = stopping.elapsed();
    assert!(waited >= Duration::from_secs(2), "{waited:?}");
    assert!(waited < Duration::from_secs(5), "{waited:?}");
}

#[tokio::test]
async fn a_stop_sends_what_is_waiting() {
    let (addr, received) = listen(vec![Reply::Answer(200, "{}")]).await;
    let (log, lines) = log();
    let exporter = Exporter::start(langfuse(addr), log);
    for _ in 0..3 {
        exporter.send(trace(call()));
    }
    exporter.stop(Duration::from_secs(3)).await;
    assert_eq!(received.lock().unwrap().len(), 3);
    assert!(lines.lock().unwrap().is_empty());
}

#[tokio::test]
async fn one_line_says_that_sending_fails_and_one_that_it_works_again() {
    let (addr, received) = listen(vec![
        Reply::Answer(500, ""),
        Reply::Answer(500, ""),
        Reply::Answer(200, "{}"),
    ])
    .await;
    let (log, lines) = log();
    let exporter = Exporter::start(langfuse(addr), log);
    for _ in 0..3 {
        exporter.send(trace(call()));
    }
    wait_until(|| lines.lock().unwrap().len() == 2).await;
    assert_eq!(received.lock().unwrap().len(), 3);
    let lines = lines.lock().unwrap().join("\n");
    assert_eq!(
        lines,
        "langfuse: sending traces is failing: Langfuse answered HTTP 500\n\
         langfuse: sending traces works again; 2 were lost"
    );
    for absent in [
        SECRET,
        &addr.to_string(),
        "invented instruction",
        "invented answer",
    ] {
        assert!(!lines.contains(absent), "{absent}");
    }
}

#[test]
fn only_a_loopback_address_with_a_port_names_a_langfuse() {
    for good in [
        "http://127.0.0.1:8151",
        "http://127.0.0.1:8151/",
        "http://127.0.0.1:8151/llmops",
        "http://[::1]:8151/llmops/",
    ] {
        assert!(valid_url(good), "{good}");
    }
    for bad in [
        "https://127.0.0.1:8151",
        "http://localhost:8151",
        "http://10.0.0.1:8151",
        "http://127.0.0.1",
        "http://127.0.0.1:0",
        "http://user@127.0.0.1:8151",
        "http://127.0.0.1:8151?x=1",
        "http://127.0.0.1:8151/a?x=1",
        "http://127.0.0.1:8151/a#b",
        "http://127.0.0.1:8151//a",
        "http://127.0.0.1:8151/..",
        "127.0.0.1:8151",
    ] {
        assert!(!valid_url(bad), "{bad}");
    }
    let shown = format!(
        "{:?}",
        Langfuse::new("http://127.0.0.1:8151", PROJECT, SECRET, "dev", None)
    );
    assert!(
        !shown.contains(SECRET) && !shown.contains("8151"),
        "{shown}"
    );
}

#[tokio::test]
async fn the_user_the_session_the_release_the_version_and_the_tags_are_attributes_of_the_span() {
    let (addr, received) = listen(vec![Reply::Answer(200, "{}")]).await;
    let released = Langfuse::new(
        &format!("http://{addr}/llmops"),
        PROJECT,
        SECRET,
        "dev",
        Some(COMMIT),
    )
    .unwrap();
    released.deliver(&signed_in()).await.unwrap();
    let mut bare = trace(call());
    bare.call.instruction_version = None;
    bare.call.tags = &["check"];
    langfuse(addr).deliver(&bare).await.unwrap();

    let received = received.lock().unwrap();
    let full = span(&received[0].body);
    assert_eq!(attribute(&full, "langfuse.user.id"), Some(EMAIL));
    assert_eq!(attribute(&full, "langfuse.session.id"), Some(SESSION_ID));
    assert_eq!(attribute(&full, "langfuse.release"), Some(COMMIT));
    assert_eq!(attribute(&full, "langfuse.version"), Some("1"));
    assert_eq!(
        value(&full, "langfuse.trace.tags"),
        Some(&json!({"arrayValue": {"values": [{"stringValue": "profile"}]}}))
    );
    assert_eq!(received[0].body.matches(EMAIL).count(), 1);

    let bare = span(&received[1].body);
    for absent in [
        "langfuse.user.id",
        "langfuse.session.id",
        "langfuse.release",
        "langfuse.version",
    ] {
        assert_eq!(value(&bare, absent), None, "{absent}");
    }
    assert_eq!(
        value(&bare, "langfuse.trace.tags"),
        Some(&json!({"arrayValue": {"values": [{"stringValue": "check"}]}}))
    );
}

/// AC9: whatever goes wrong with the sending, nothing that is written or shown names the user or the session.
#[tokio::test]
async fn no_line_error_or_debug_output_holds_the_email_or_the_session_id() {
    let clean = |text: &str| {
        assert!(!text.contains(EMAIL), "{text}");
        assert!(!text.contains(SESSION_ID), "{text}");
    };
    clean(&format!("{:?}", signed_in()));
    clean(&format!("{:?}", signed_in().account));

    let unused = {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        listener.local_addr().unwrap()
    };
    let rejected = r#"{"partialSuccess":{"rejectedSpans":"1"}}"#;
    let mut addresses = vec![unused];
    for reply in [
        Reply::Answer(401, ""),
        Reply::Answer(503, ""),
        Reply::Answer(200, rejected),
        Reply::Never,
    ] {
        addresses.push(listen(vec![reply]).await.0);
    }
    for addr in addresses {
        let error = langfuse(addr).deliver(&signed_in()).await.unwrap_err();
        clean(&format!("{error} {error:?}"));
    }

    let (addr, _received) = listen(vec![Reply::Never]).await;
    let (log, lines) = log();
    let exporter = Exporter::start(langfuse(addr), log);
    for _ in 0..QUEUE_LIMIT + 2 {
        exporter.send(signed_in());
    }
    clean(&format!("{exporter:?}"));
    exporter.stop(Duration::from_millis(100)).await;
    let lines = lines.lock().unwrap().join("\n");
    assert!(lines.contains("the queue of traces is full"), "{lines}");
    clean(&lines);
}

/// AC15: a call that no sign-in made has its user and no session attribute, not even a placeholder.
#[tokio::test]
async fn a_call_with_no_sign_in_sends_the_user_and_no_session() {
    let (addr, received) = listen(vec![Reply::Answer(200, "{}")]).await;
    let mut trace = signed_in();
    if let Some(account) = &mut trace.account {
        account.session_id = None;
    }
    langfuse(addr).deliver(&trace).await.unwrap();
    let received = received.lock().unwrap();
    assert!(received[0].body.contains("langfuse.user.id"));
    assert!(!received[0].body.contains("langfuse.session.id"));
}
