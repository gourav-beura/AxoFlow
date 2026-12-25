//! Tracing as the app does it (AC9, AC11, AC13, AC14): the settings, a call that is left, answers that stay the same
//! whatever Langfuse does, and `check-tracing`. A local listener stands in for Langfuse and a fake for the reader, so
//! no test reaches either. Every value here is invented.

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
use std::process::Command;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use axoflow_backend::access::Access;
use axoflow_backend::commands::{self, Command as BackendCommand};
use axoflow_backend::dashboard::router;
use axoflow_backend::resume::ResumeParser;
use axoflow_backend::server::{DashboardEndpoint, run_all};
use axoflow_backend::settings::{Config, ConfigError, Dashboard, TracingSettings};
use axoflow_backend::stations::stand_in::StandIns;
use axoflow_backend::tracing::{Tracer, check_tracing};
use axoflow_pipeline::model_call::{ModelCall, Outcome};
use axoflow_pipeline::profile::Details;
use axoflow_resume::{ReadError, started_call};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use serde_json::{Value, json};
use support::{SESSION_ACCOUNT, SESSION_COOKIE, fresh, sign_in, test_storage};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{mpsc, oneshot};

const LOGIN: &str = "dev@example.com";
const SECRET: &str = "sk-lf-invented-never-real";
const PDF: &[u8] = b"%PDF-1.7 invented resume bytes";

fn settings(addr: SocketAddr) -> TracingSettings {
    lookup(&[
        ("AXOFLOW_LANGFUSE_URL", &format!("http://{addr}/llmops")),
        ("AXOFLOW_LANGFUSE_PROJECT_ID", "invented-project"),
        ("AXOFLOW_LANGFUSE_SECRET_KEY", SECRET),
    ])
    .unwrap()
    .unwrap()
}

fn lookup(values: &[(&str, &str)]) -> Result<Option<TracingSettings>, ConfigError> {
    TracingSettings::from_lookup(&|name: &str| {
        values
            .iter()
            .find(|(key, _)| *key == name)
            .map(|(_, value)| (*value).to_string())
    })
}

/// Stands in for Langfuse: hands each request's text to the test, and answers with `reply`, or never.
async fn langfuse(
    reply: Option<(u16, &'static str)>,
) -> (SocketAddr, mpsc::UnboundedReceiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (sent, received) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let mut held = Vec::new();
        loop {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut bytes = Vec::new();
            while !is_whole(&String::from_utf8_lossy(&bytes)) {
                let mut chunk = [0u8; 4096];
                let read = stream.read(&mut chunk).await.unwrap();
                assert!(read > 0, "the request ended early");
                bytes.extend_from_slice(&chunk[..read]);
            }
            let _ = sent.send(String::from_utf8_lossy(&bytes).into_owned());
            match reply {
                None => held.push(stream),
                Some((status, body)) => {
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

/// True when the body is as long as the request says.
fn is_whole(request: &str) -> bool {
    let Some((head, body)) = request.split_once("\r\n\r\n") else {
        return false;
    };
    head.lines()
        .filter_map(|line| line.split_once(':'))
        .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
        .is_some_and(|(_, length)| body.len() >= length.trim().parse().unwrap())
}

async fn next(received: &mut mpsc::UnboundedReceiver<String>) -> String {
    tokio::time::timeout(Duration::from_secs(10), received.recv())
        .await
        .expect("a trace arrives")
        .unwrap()
}

/// Answers at once, or never when `stall` is set, so a test can leave while it reads.
#[derive(Clone, Default)]
struct Fake {
    stall: Arc<AtomicBool>,
}

impl ResumeParser for Fake {
    fn read(
        &self,
        pdf: Vec<u8>,
    ) -> impl Future<Output = (Result<Details, ReadError>, ModelCall)> + Send {
        let stall = self.stall.load(Ordering::SeqCst);
        let mut call = started_call(pdf.len());
        async move {
            if stall {
                std::future::pending::<()>().await;
            }
            call.outcome = Outcome::Ok;
            (Ok(Details::default()), call)
        }
    }
}

async fn dashboard(name: &str, parser: Fake, tracer: Tracer) -> SocketAddr {
    let (store, _options) = fresh(name).await;
    sign_in(&store).await;
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(
        store,
        None,
        access,
        Some(parser),
        Some(test_storage()),
        false,
    )
    .layer(axum::Extension(tracer));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

/// Sends an upload and returns the connection, without reading the answer.
fn start_upload(addr: SocketAddr) -> TcpStream {
    let body = json!({ "fileName": "ada-cv.pdf", "contentBase64": STANDARD.encode(PDF) });
    let body = body.to_string();
    let request = format!(
        "POST /api/profile/resume HTTP/1.1\r\nHost: {addr}\r\nTailscale-User-Login: {LOGIN}\r\n\
         Cookie: {SESSION_COOKIE}\r\n{}: {}\r\nOrigin: http://{addr}\r\n\
         Content-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        SESSION_ACCOUNT.0,
        SESSION_ACCOUNT.1,
        body.len()
    );
    let mut stream = TcpStream::connect(addr).unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    stream
}

/// The status and the answer's body without its résumé ID, which is new each time.
async fn upload(addr: SocketAddr) -> (u16, Value) {
    tokio::task::spawn_blocking(move || {
        let mut stream = start_upload(addr);
        stream
            .set_read_timeout(Some(Duration::from_secs(20)))
            .unwrap();
        let mut text = String::new();
        stream.read_to_string(&mut text).unwrap();
        let (head, body) = text.split_once("\r\n\r\n").unwrap();
        let mut body: Value = serde_json::from_str(body).unwrap();
        body.as_object_mut().unwrap().remove("resumeId");
        (
            head.split_whitespace().nth(1).unwrap().parse().unwrap(),
            body,
        )
    })
    .await
    .unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_reading_is_traced_and_one_that_is_left_is_sent_as_cancelled() {
    let (addr, mut received) = langfuse(Some((200, "{}"))).await;
    let tracer = Tracer::start(Some(&settings(addr))).unwrap();
    let parser = Fake::default();
    let dashboard = dashboard("tracing left", parser.clone(), tracer).await;

    assert_eq!(upload(dashboard).await.0, 200);
    let trace = next(&mut received).await;
    assert!(trace.contains("read-resume"), "{trace}");
    assert!(!trace.contains("cancelled"), "{trace}");
    for absent in ["ada-cv", &STANDARD.encode(PDF), "owner@example.com"] {
        assert!(!trace.contains(absent), "{absent}");
    }

    parser.stall.store(true, Ordering::SeqCst);
    let stream = start_upload(dashboard);
    tokio::time::sleep(Duration::from_millis(500)).await;
    drop(stream);
    let trace = next(&mut received).await;
    assert!(trace.contains("cancelled"), "{trace}");
    assert!(trace.contains("ERROR"), "{trace}");
    assert!(!trace.contains("usage_details"), "{trace}");
    assert!(!trace.contains("cost_details"), "{trace}");
}

#[tokio::test(flavor = "multi_thread")]
async fn the_answer_is_the_same_and_does_not_wait_whatever_langfuse_does() {
    let off = dashboard("tracing off", Fake::default(), Tracer::off()).await;
    let expected = upload(off).await;
    assert_eq!(expected.0, 200);
    let unused = {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        listener.local_addr().unwrap()
    };
    let rejected = r#"{"partialSuccess":{"rejectedSpans":"1"}}"#;
    let mut addresses = vec![unused];
    for reply in [
        None,
        Some((401, "")),
        Some((500, "")),
        Some((200, rejected)),
    ] {
        addresses.push(langfuse(reply).await.0);
    }
    for (index, addr) in addresses.into_iter().enumerate() {
        let tracer = Tracer::start(Some(&settings(addr))).unwrap();
        let dashboard = dashboard(&format!("tracing down {index}"), Fake::default(), tracer).await;
        let started = Instant::now();
        assert_eq!(upload(dashboard).await, expected, "{index}");
        // Far under the 5 seconds a send to the silent one takes.
        assert!(started.elapsed() < Duration::from_secs(4), "{index}");
    }
}

/// AC7 and AC12 at the server itself: the résumé route has the tracer, and a stop waits for the trace being sent.
#[tokio::test(flavor = "multi_thread")]
async fn the_server_traces_a_reading_and_a_stop_waits_for_it_to_be_sent() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let slow = listener.local_addr().unwrap();
    let answered = Arc::new(AtomicBool::new(false));
    let answering = Arc::clone(&answered);
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut bytes = Vec::new();
        while !is_whole(&String::from_utf8_lossy(&bytes)) {
            let mut chunk = [0u8; 4096];
            let read = stream.read(&mut chunk).await.unwrap();
            assert!(read > 0, "the request ended early");
            bytes.extend_from_slice(&chunk[..read]);
        }
        tokio::time::sleep(Duration::from_millis(1500)).await;
        answering.store(true, Ordering::SeqCst);
        let answer = "HTTP/1.1 200 x\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
        stream.write_all(answer.as_bytes()).await.unwrap();
    });

    let (store, _options) = fresh("tracing server").await;
    sign_in(&store).await;
    let tools = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let dashboard_listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = dashboard_listener.local_addr().unwrap();
    let endpoint = DashboardEndpoint {
        listener: dashboard_listener,
        access: Access::new(&Dashboard {
            login: LOGIN.to_string(),
            addr: "127.0.0.1:8131".parse().unwrap(),
            hosts: Vec::new(),
            files: None,
        }),
        files: None,
        parser: Some(Fake::default()),
        storage: Some(test_storage()),
        pull_jobs: false,
        tracer: Tracer::start(Some(&settings(slow))).unwrap(),
    };
    let (stop, stopped) = oneshot::channel::<()>();
    let server = tokio::spawn(run_all(
        store,
        tools,
        support::TOKEN.to_string(),
        Vec::new(),
        Some(endpoint),
        StandIns,
        async move {
            let _ = stopped.await;
        },
        Duration::from_secs(2),
    ));

    assert_eq!(upload(addr).await.0, 200);
    stop.send(()).unwrap();
    server.await.unwrap().unwrap();
    assert!(
        answered.load(Ordering::SeqCst),
        "the server stopped before the trace was sent"
    );
}

#[test]
fn the_three_settings_are_all_set_or_all_unset() {
    assert_eq!(lookup(&[]), Ok(None));
    let all = [
        ("AXOFLOW_LANGFUSE_URL", "http://127.0.0.1:8151/llmops"),
        ("AXOFLOW_LANGFUSE_PROJECT_ID", "invented-project"),
        ("AXOFLOW_LANGFUSE_SECRET_KEY", SECRET),
    ];
    let set = lookup(&all).unwrap().unwrap();
    assert_eq!(format!("{set:?}"), "TracingSettings(..)");
    for (left_out, (name, _)) in all.iter().enumerate() {
        let mut rest = all.to_vec();
        rest.remove(left_out);
        let error = lookup(&rest).unwrap_err().to_string();
        assert_eq!(error, format!("{name} is not set"));
    }
    for url in [
        "https://127.0.0.1:8151",
        "http://10.0.0.1:8151",
        "http://user@127.0.0.1:8151",
        "http://127.0.0.1:8151?q=1",
    ] {
        let mut values = all;
        values[0].1 = url;
        let error = lookup(&values).unwrap_err().to_string();
        assert!(error.starts_with("AXOFLOW_LANGFUSE_URL must be"), "{error}");
        assert!(!error.contains(url), "{error}");
    }
    let server = |extra: &[(&str, &str)]| {
        let mut values = vec![
            (
                "DATABASE_URL",
                "postgres://axoflow:secret-password@127.0.0.1:5432/axoflow",
            ),
            ("AXOFLOW_TOOLS_TOKEN", support::TOKEN),
            ("AXOFLOW_STATIONS", "stand-in"),
            ("AXOFLOW_DASHBOARD_LOGIN", LOGIN),
        ];
        values.extend_from_slice(extra);
        Config::from_lookup(|name| {
            values
                .iter()
                .find(|(key, _)| *key == name)
                .map(|(_, value)| (*value).to_string())
        })
    };
    assert_eq!(server(&[]).unwrap().tracing, None);
    assert!(server(&all).unwrap().tracing.is_some());
    assert!(server(&all[..1]).is_err());
}

#[tokio::test(flavor = "multi_thread")]
async fn check_tracing_sends_one_invented_trace_and_names_the_kind_of_a_failure() {
    let args = ["check-tracing".to_string()];
    assert_eq!(commands::parse(&args), Ok(BackendCommand::CheckTracing));

    let (addr, mut received) = langfuse(Some((200, "{}"))).await;
    let line = check_tracing(&settings(addr)).await.unwrap();
    assert!(line.contains("accepted"), "{line}");
    let trace = next(&mut received).await;
    assert!(
        trace.starts_with("POST /llmops/api/public/otel/v1/traces "),
        "{trace}"
    );
    assert!(trace.contains("check-tracing"), "{trace}");
    assert!(
        !trace.contains("cost_details") && !trace.contains("claude"),
        "{trace}"
    );

    let (addr, _received) = langfuse(Some((401, ""))).await;
    let error = check_tracing(&settings(addr)).await.unwrap_err();
    assert!(error.contains("refused the key"), "{error}");
    assert!(
        !error.contains(SECRET) && !error.contains(&addr.to_string()),
        "{error}"
    );
}

#[test]
fn check_tracing_without_the_settings_names_the_first_one() {
    let output = Command::new(env!("CARGO_BIN_EXE_axoflow-backend"))
        .arg("check-tracing")
        .env_clear()
        .output()
        .unwrap();
    assert!(!output.status.success());
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(
        stderr.contains("AXOFLOW_LANGFUSE_URL is not set"),
        "{stderr}"
    );
}
