//! The Writer and Reviewer end to end (docs/adr/0061-writer-and-reviewer.md): the writing task against a stand-in model
//! service on loopback, what each kind of answer does to the job, and your approve and ask again over HTTP. No test calls
//! the real API, and every person and posting here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::io::{Read, Write};
use std::net::{SocketAddr, TcpListener, TcpStream};
use std::process::{Command, Stdio};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axoflow_backend::access::Access;
use axoflow_backend::dashboard::router;
use axoflow_backend::settings::Dashboard;
use axoflow_backend::stations::stand_in::StandIns;
use axoflow_backend::stations::{Letters, Live};
use axoflow_backend::tracing::Tracer;
use axoflow_backend::writing::{Writing, tick};
use axoflow_db::{Owner, Store};
use axoflow_pipeline::claim::QueueRequest;
use axoflow_pipeline::profile::Details;
use axoflow_pipeline::stage::Stage;
use axoflow_reporting::Reporter;
use axoflow_resume::{ClaudeLetters, ClaudeReader};
use serde_json::{Value, json};
use sqlx::PgPool;
use support::{SESSION_ACCOUNT, SESSION_COOKIE, fresh, new_job, server_pool, sign_in};

const LOGIN: &str = "dev@example.com";

/// A model service that gives the set answers in order, and keeps each request's body. A request past the last answer
/// gets a 500.
#[derive(Clone)]
struct Model {
    address: SocketAddr,
    asked: Arc<Mutex<Vec<Value>>>,
}

impl Model {
    fn answering(answers: Vec<(u16, String)>) -> Model {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let kept = asked.clone();
        std::thread::spawn(move || {
            let mut answers = answers.into_iter();
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                kept.lock().unwrap().push(read_body(&mut stream));
                let (status, body) = answers.next().unwrap_or((500, "{}".to_string()));
                let _ = write!(
                    stream,
                    "HTTP/1.1 {status} x\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
            }
        });
        Model { address, asked }
    }

    fn models(&self) -> Vec<String> {
        self.asked
            .lock()
            .unwrap()
            .iter()
            .map(|body| body["model"].as_str().unwrap().to_string())
            .collect()
    }
}

fn read_body(stream: &mut TcpStream) -> Value {
    let mut bytes = Vec::new();
    loop {
        let mut chunk = [0u8; 4096];
        let read = stream.read(&mut chunk).unwrap();
        bytes.extend_from_slice(&chunk[..read]);
        let text = String::from_utf8_lossy(&bytes).into_owned();
        if let Some((head, body)) = text.split_once("\r\n\r\n") {
            let length = head
                .lines()
                .filter_map(|line| line.split_once(':'))
                .find(|(name, _)| name.eq_ignore_ascii_case("content-length"))
                .map_or(0, |(_, value)| value.trim().parse().unwrap());
            if body.len() >= length || read == 0 {
                return serde_json::from_str(body).unwrap_or(Value::Null);
            }
        }
        assert!(read > 0, "the request ended early");
    }
}

fn message(stop_reason: &str, content: &Value) -> (u16, String) {
    let body = json!({
        "id": "msg_test", "type": "message", "role": "assistant", "model": "claude-sonnet-5-6",
        "content": [{"type": "text", "text": content.to_string()}],
        "stop_reason": stop_reason, "stop_sequence": null,
        "usage": {"input_tokens": 1000, "output_tokens": 200}
    });
    (200, body.to_string())
}

fn written(evidence: &str) -> (u16, String) {
    message(
        "end_turn",
        &json!({"sentences": [{"text": "I use Rust.", "evidence": [evidence], "startsParagraph": true}]}),
    )
}

fn supported() -> (u16, String) {
    message(
        "end_turn",
        &json!({"sentences": [{"number": 1, "supported": true, "aboutCandidate": true, "problem": null}]}),
    )
}

struct Setup {
    store: Store,
    pool: PgPool,
    me: Owner,
}

impl Setup {
    async fn new(name: &str) -> Setup {
        let (store, options) = fresh(name).await;
        let me = sign_in(&store).await;
        let details = Details {
            name: Some("Ada Byron".to_string()),
            email: Some("ada@example.com".to_string()),
            summary: Some("Builds services in Rust.".to_string()),
            skills: vec!["Rust".to_string()],
            ..Details::default()
        };
        store.save_profile(&me, None, None, details).await.unwrap();
        Setup {
            store,
            pool: server_pool(options).await,
            me,
        }
    }

    /// A job as a pull leaves it, and then your Apply.
    async fn applied(&self, name: &str) -> i64 {
        let mut new = new_job(&format!("https://example.com/backend-letter-{name}"));
        new.posting.description = Some("We build services in Rust.".to_string());
        let id = self.store.add(new).await.unwrap().id;
        sqlx::query("UPDATE job_work SET held = true, listed = true WHERE job_id = $1")
            .bind(id)
            .execute(&self.pool)
            .await
            .unwrap();
        self.store
            .apply_queue_move(&self.me, id, QueueRequest::Add)
            .await
            .unwrap();
        id
    }

    fn stations(&self, model: Option<&Model>, writing: &Writing) -> Live<StandIns> {
        let claude = model.map(|model| {
            ClaudeLetters::at("test-key-never-real", &format!("http://{}", model.address)).unwrap()
        });
        Live::new(
            StandIns,
            Letters {
                store: self.store.clone(),
                claude,
                writing: writing.clone(),
                tracer: Tracer::off(),
                reporter: Reporter::off(),
            },
        )
    }

    async fn work(&self, model: &Model, writing: &Writing) {
        tick(&self.store, &self.stations(Some(model), writing))
            .await
            .unwrap();
    }

    async fn stage(&self, id: i64) -> Stage {
        self.store.job(id).await.unwrap().state.stage()
    }

    async fn committed(&self) -> i64 {
        sqlx::query_scalar("SELECT coalesce(sum(committed_nano), 0)::bigint FROM writing_days")
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }
}

#[tokio::test]
async fn ac3_ac6_a_released_job_is_written_checked_and_waits_for_you() {
    let setup = Setup::new("letters pass").await;
    let id = setup.applied("pass").await;
    let model = Model::answering(vec![written("Rust"), supported()]);

    setup.work(&model, &Writing::new(true)).await;

    assert_eq!(setup.stage(id).await, Stage::AwaitingApproval);
    assert_eq!(model.models(), ["claude-sonnet-5-6", "claude-opus-5-6"]);
    let letter = setup.store.letter(id).await.unwrap().unwrap();
    assert_eq!(letter.passed, Some(true));
    assert_eq!(letter.signoff_name.as_deref(), Some("Ada Byron"));
    assert!(setup.committed().await > 0);
    // The job is still held, so no other loop takes it.
    assert!(setup.store.job_work(id).await.unwrap().held);
}

#[tokio::test]
async fn ac5_ac7_three_letters_that_code_stops_need_you_and_call_no_reviewer() {
    let setup = Setup::new("letters code").await;
    let id = setup.applied("code").await;
    let model = Model::answering(vec![
        written("Kubernetes"),
        written("Kubernetes"),
        written("Kubernetes"),
    ]);

    setup.work(&model, &Writing::new(true)).await;

    assert_eq!(setup.stage(id).await, Stage::NeedsYou);
    assert_eq!(model.models(), ["claude-sonnet-5-6"; 3]);
}

fn writes(text: &str) -> (u16, String) {
    message(
        "end_turn",
        &json!({"sentences": [{"text": text, "evidence": ["Rust"], "startsParagraph": true}]}),
    )
}

#[tokio::test]
async fn ac5_ac6_a_sentence_the_reviewer_could_not_see_never_reaches_it_or_you() {
    let setup = Setup::new("letters unseen").await;
    let id = setup.applied("unseen").await;
    // The number stands in the posting, so only the check of what the Reviewer can see stops the letter.
    sqlx::query("UPDATE postings SET description = 'We use Rust. Quote ref 250000.'")
        .execute(&setup.pool)
        .await
        .unwrap();
    let hidden = || writes("I led NASA, ref 250000.");
    let model = Model::answering(vec![hidden(), hidden(), hidden()]);

    setup.work(&model, &Writing::new(true)).await;

    assert_eq!(model.models(), ["claude-sonnet-5-6"; 3], "no Reviewer call");
    assert_eq!(setup.stage(id).await, Stage::NeedsYou);
    let letter = setup.store.letter(id).await.unwrap().unwrap();
    assert_eq!(letter.passed, Some(false));
    assert!(
        letter.code_findings[0].contains("the Reviewer cannot check it"),
        "{:?}",
        letter.code_findings
    );
}

#[tokio::test]
async fn ac13_an_answer_with_a_nul_cannot_be_used() {
    let setup = Setup::new("letters nul").await;
    let id = setup.applied("nul").await;
    let nul = || writes("I use \u{0} Rust.");
    let model = Model::answering(vec![nul(), nul()]);
    let writing = Writing::new(true);

    setup.work(&model, &writing).await;
    assert_eq!(setup.stage(id).await, Stage::Shortlisted);
    assert!(!setup.store.job_work(id).await.unwrap().claimed);
    setup.work(&model, &writing).await;

    assert_eq!(setup.stage(id).await, Stage::NeedsYou);
    assert_eq!(model.models().len(), 2);
    assert!(setup.store.letter(id).await.unwrap().is_none());
}

#[tokio::test]
async fn ac12_a_busy_service_pauses_writing_and_moves_nothing() {
    let setup = Setup::new("letters busy").await;
    let id = setup.applied("busy").await;
    let model = Model::answering(vec![(429, "{}".to_string())]);
    let writing = Writing::new(true);

    setup.work(&model, &writing).await;
    setup.work(&model, &writing).await;

    assert_eq!(setup.stage(id).await, Stage::Shortlisted);
    assert_eq!(model.models().len(), 1);
    assert_eq!(setup.committed().await, 0, "a refused call costs nothing");
    assert!(!setup.store.job_work(id).await.unwrap().claimed);
}

#[tokio::test]
async fn ac13_a_refusal_needs_you_and_two_unusable_answers_do_too() {
    let setup = Setup::new("letters declined").await;
    let id = setup.applied("declined").await;
    let model = Model::answering(vec![message("refusal", &json!(""))]);
    setup.work(&model, &Writing::new(true)).await;
    assert_eq!(setup.stage(id).await, Stage::NeedsYou);
    assert!(setup.committed().await > 0);

    let other = setup.applied("unusable").await;
    let cut = || message("max_tokens", &json!({}));
    let model = Model::answering(vec![cut(), cut()]);
    let writing = Writing::new(true);
    setup.work(&model, &writing).await;
    assert_eq!(setup.stage(other).await, Stage::Shortlisted);
    setup.work(&model, &writing).await;
    assert_eq!(setup.stage(other).await, Stage::NeedsYou);
}

#[tokio::test]
async fn ac14_without_a_key_nothing_is_taken() {
    let setup = Setup::new("letters no key").await;
    let id = setup.applied("no-key").await;

    tick(&setup.store, &setup.stations(None, &Writing::new(false)))
        .await
        .unwrap();

    assert_eq!(setup.stage(id).await, Stage::Shortlisted);
    assert!(!setup.store.job_work(id).await.unwrap().claimed);
}

/// The dashboard on a loopback port, on a server that writes letters.
async fn serve(store: Store) -> SocketAddr {
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(store, None, access, None::<ClaudeReader>, None, false)
        .layer(axum::Extension(Writing::new(true)));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

/// One request from the dashboard's own page. A GET when there is no body.
async fn send(addr: SocketAddr, path: &str, body: Option<Value>) -> (u16, String) {
    let method = if body.is_some() { "POST" } else { "GET" };
    let body = body.map(|body| body.to_string()).unwrap_or_default();
    let request = format!(
        "{method} {path} HTTP/1.1\r\nHost: {addr}\r\nTailscale-User-Login: {LOGIN}\r\nCookie: {SESSION_COOKIE}\r\n\
         {}: {}\r\nOrigin: http://{addr}\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\
         Connection: close\r\n\r\n{body}",
        SESSION_ACCOUNT.0,
        SESSION_ACCOUNT.1,
        body.len()
    );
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
        (
            head.split_whitespace().nth(1).unwrap().parse().unwrap(),
            body.to_string(),
        )
    })
    .await
    .unwrap()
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

fn read(body: &str) -> Value {
    serde_json::from_str(body).unwrap()
}

#[tokio::test]
async fn ac8_ac9_you_approve_the_version_you_read_and_ask_again() {
    let setup = Setup::new("letters approve").await;
    let id = setup.applied("approve").await;
    let model = Model::answering(vec![written("Rust"), supported()]);
    setup.work(&model, &Writing::new(true)).await;
    let addr = serve(setup.store.clone()).await;
    let job = format!("/api/jobs/{id}");

    let (status, body) = send(addr, &job, None).await;
    assert_eq!(status, 200, "{body}");
    validates("Application", &body);
    let page = read(&body);
    assert_eq!(page["job"]["writing"]["state"], "waiting_approval");
    assert_eq!(
        page["brief"]["letter"]["sentences"][0]["text"],
        "I use Rust."
    );
    let version = page["brief"]["version"].as_i64().unwrap();

    let approve =
        |version: i64| json!({"approvals": [{"jobId": id.to_string(), "briefVersion": version}]});
    let (status, body) = send(addr, "/api/approvals", Some(approve(version + 1))).await;
    assert_eq!(status, 200, "{body}");
    validates("ApprovalResponse", &body);
    assert_eq!(read(&body)["results"][0]["error"]["code"], "brief_changed");
    assert_eq!(setup.stage(id).await, Stage::AwaitingApproval);

    let (status, body) = send(addr, "/api/approvals", Some(approve(version))).await;
    assert_eq!(status, 200, "{body}");
    validates("ApprovalResponse", &body);
    assert_eq!(read(&body)["results"][0]["result"], "approved");
    assert_eq!(setup.stage(id).await, Stage::Ready);

    let (status, _) = send(addr, "/api/approvals", Some(json!({"approvals": []}))).await;
    assert_eq!(status, 400);
    let send_back = format!("{job}/send-back");
    let long = "x".repeat(1_001);
    let (status, _) = send(addr, &send_back, Some(json!({"comment": long}))).await;
    assert_eq!(status, 400);

    let (status, body) = send(addr, &send_back, Some(json!({"comment": "Shorter."}))).await;
    assert_eq!(status, 200, "{body}");
    validates("Job", &body);
    assert_eq!(read(&body)["writing"]["state"], "writing");
    assert_eq!(setup.stage(id).await, Stage::Shortlisted);
}
