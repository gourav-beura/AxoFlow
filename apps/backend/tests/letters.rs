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
use axoflow_backend::runner::run_claim;
use axoflow_backend::settings::{Dashboard, TracingSettings};
use axoflow_backend::stations::stand_in::StandIns;
use axoflow_backend::stations::{Letters, Live, Stations};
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
use tokio::sync::watch;

const LOGIN: &str = "dev@example.com";

/// A model service that gives the set answers in order, and keeps each request's body. A request past the last answer
/// gets a 500. An answer with status 0 closes the connection with no answer.
#[derive(Clone)]
struct Model {
    address: SocketAddr,
    asked: Arc<Mutex<Vec<Value>>>,
}

impl Model {
    fn answering(answers: Vec<(u16, String)>) -> Model {
        Model::hooked(answers, || {})
    }

    /// As `answering`, and runs `on_request` when a request has arrived, before it is answered.
    fn hooked(answers: Vec<(u16, String)>, on_request: impl Fn() + Send + 'static) -> Model {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let asked = Arc::new(Mutex::new(Vec::new()));
        let kept = asked.clone();
        std::thread::spawn(move || {
            let mut answers = answers.into_iter();
            for stream in listener.incoming() {
                let mut stream = stream.unwrap();
                kept.lock().unwrap().push(read_body(&mut stream));
                on_request();
                let (status, body) = answers.next().unwrap_or((500, "{}".to_string()));
                if status == 0 {
                    continue;
                }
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

/// The stop signal of a server that runs on.
fn running() -> watch::Receiver<bool> {
    watch::channel(false).1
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
        self.wired(model, writing, Tracer::off())
    }

    fn traced(&self, model: &Model, writing: &Writing, tracer: Tracer) -> Live<StandIns> {
        self.wired(Some(model), writing, tracer)
    }

    fn wired(&self, model: Option<&Model>, writing: &Writing, tracer: Tracer) -> Live<StandIns> {
        let claude = model.map(|model| {
            ClaudeLetters::at("test-key-never-real", &format!("http://{}", model.address)).unwrap()
        });
        Live::new(
            StandIns,
            Letters {
                store: self.store.clone(),
                claude,
                writing: writing.clone(),
                tracer,
                reporter: Reporter::off(),
            },
        )
    }

    async fn work(&self, model: &Model, writing: &Writing) {
        tick(
            &self.store,
            &self.stations(Some(model), writing),
            &running(),
        )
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

    let stations = setup.stations(None, &Writing::new(false));
    tick(&setup.store, &stations, &running()).await.unwrap();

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

impl Setup {
    /// Another account with its own session and saved profile.
    async fn other(&self, email: &str, token: u8, summary: &str) -> Owner {
        let owner = support::db::account(&self.store, email, [token; 32]).await;
        let details = Details {
            name: Some("Grace Hopper".to_string()),
            email: Some("grace@example.com".to_string()),
            summary: Some(summary.to_string()),
            skills: vec!["Rust".to_string()],
            ..Details::default()
        };
        self.store
            .save_profile(&owner, None, None, details)
            .await
            .unwrap();
        owner
    }

    /// A pulled job of an account, with its own description, and then that account's Apply.
    async fn applied_by(&self, owner: &Owner, name: &str) -> i64 {
        let mut new = new_job(&format!("https://example.com/backend-letter-{name}"));
        new.posting.description = Some(format!("Posting of {name}: we build in Rust."));
        let id = self.store.add(new).await.unwrap().id;
        sqlx::query("UPDATE jobs SET account_id = $2 WHERE id = $1")
            .bind(id)
            .bind(owner.account_id)
            .execute(&self.pool)
            .await
            .unwrap();
        sqlx::query("UPDATE job_work SET held = true, listed = true WHERE job_id = $1")
            .bind(id)
            .execute(&self.pool)
            .await
            .unwrap();
        self.store
            .apply_queue_move(owner, id, QueueRequest::Add)
            .await
            .unwrap();
        id
    }

    async fn number(&self, sql: &str) -> i64 {
        sqlx::query_scalar(sqlx::AssertSqlSafe(sql.to_string()))
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    /// The claims ever taken on a job, and its expiries.
    async fn claims(&self, id: i64) -> (i64, i32) {
        sqlx::query_as("SELECT claim_number, expiries FROM job_work WHERE job_id = $1")
            .bind(id)
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn run_sql(&self, sql: &str) {
        sqlx::query(sqlx::AssertSqlSafe(sql.to_string()))
            .execute(&self.pool)
            .await
            .unwrap();
    }
}

#[tokio::test]
async fn a_stop_lets_the_call_under_way_finish_and_starts_no_other() {
    let setup = Setup::new("letters stop").await;
    let first = setup.applied("stop-one").await;
    let second = setup.applied("stop-two").await;
    let (stop, stopped) = watch::channel(false);
    let model = Model::hooked(vec![written("Rust")], move || {
        stop.send(true).ok();
    });
    let stations = setup.stations(Some(&model), &Writing::new(true));

    tick(&setup.store, &stations, &stopped).await.unwrap();

    assert_eq!(model.models(), ["claude-sonnet-5-6"], "no Reviewer call");
    assert_eq!(setup.stage(first).await, Stage::Drafted);
    assert_eq!(setup.claims(second).await, (0, 0));
}

#[tokio::test]
async fn ac14_a_job_with_an_unreadable_letter_does_not_block_the_next_one() {
    let setup = Setup::new("letters unreadable").await;
    let stuck = setup.applied("unreadable").await;
    let next = setup.applied("readable").await;
    setup
        .run_sql(&format!(
            "INSERT INTO letters (job_id, version, sentences, greeting, profile_mark, posting_mark, writer_version, \
             writer_model, written_at_ms) VALUES ({stuck}, 1, '\"not a list\"'::jsonb, '', '', '', 1, '', \
             (extract(epoch FROM clock_timestamp()) * 1000)::bigint + 60000)"
        ))
        .await;
    let model = Model::answering(vec![written("Rust"), supported()]);
    let writing = Writing::new(true);

    setup.work(&model, &writing).await;

    assert_eq!(setup.stage(next).await, Stage::AwaitingApproval);
    assert_eq!(setup.stage(stuck).await, Stage::Shortlisted);
    let taken = setup.claims(stuck).await;
    // It is set aside, so the next look does not claim it, fail on it and report it again.
    setup.work(&model, &writing).await;
    assert_eq!(setup.claims(stuck).await, taken);
}

#[tokio::test]
async fn ac14_an_account_whose_profile_cannot_be_read_does_not_block_another() {
    let setup = Setup::new("letters bad profile").await;
    let stuck = setup.applied("bad-profile").await;
    let other = setup.other("other@example.com", 7, "Writes Rust.").await;
    let next = setup.applied_by(&other, "good-profile").await;
    setup
        .run_sql(&format!(
            "UPDATE profile SET details = '{{\"skills\": 5}}'::jsonb WHERE account_id = {}",
            setup.me.account_id
        ))
        .await;
    let model = Model::answering(vec![written("Rust"), supported()]);

    setup.work(&model, &Writing::new(true)).await;

    assert_eq!(setup.stage(next).await, Stage::AwaitingApproval);
    assert_eq!(setup.stage(stuck).await, Stage::Shortlisted);
    assert_eq!(model.models().len(), 2);
}

/// Today's writing money with no room for any call.
const FULL_DAY: &str = "INSERT INTO writing_days (day, committed_nano) SELECT \
    (clock_timestamp() AT TIME ZONE time_zone)::date, 2999999999 FROM settings WHERE id = 1";

#[tokio::test]
async fn ac11_at_the_limit_no_call_is_made_and_the_job_is_not_claimed_again() {
    let setup = Setup::new("letters limit").await;
    let id = setup.applied("limit").await;
    setup.run_sql(FULL_DAY).await;
    let model = Model::answering(vec![written("Rust")]);
    let writing = Writing::new(true);

    setup.work(&model, &writing).await;

    assert!(model.models().is_empty());
    assert_eq!(setup.stage(id).await, Stage::Shortlisted);
    assert!(!setup.store.job_work(id).await.unwrap().claimed);
    assert_eq!(setup.claims(id).await, (1, 0), "given back, with no expiry");
    assert!(
        !setup
            .stations(Some(&model), &writing)
            .writes_letters()
            .await
    );
    setup.work(&model, &writing).await;
    assert_eq!(setup.claims(id).await.0, 1, "a full day claims nothing");

    let addr = serve(setup.store.clone()).await;
    let (status, body) = send(addr, &format!("/api/jobs/{id}"), None).await;
    assert_eq!(status, 200, "{body}");
    assert_eq!(read(&body)["job"]["writing"]["blocked"], "limit_reached");
}

#[tokio::test]
async fn ac12_a_call_with_no_answer_keeps_its_money_and_pauses_writing() {
    let setup = Setup::new("letters unclear").await;
    let id = setup.applied("unclear").await;
    let model = Model::answering(vec![(0, String::new()), written("Rust")]);
    let writing = Writing::new(true);

    setup.work(&model, &writing).await;
    setup.work(&model, &writing).await;

    assert_eq!(model.models().len(), 1, "writing waits");
    assert_eq!(setup.stage(id).await, Stage::Shortlisted);
    assert!(!setup.store.job_work(id).await.unwrap().claimed);
    let kept = setup
        .number(
            "SELECT reserved_nano FROM writing_calls WHERE outcome = 'unclear' AND spent_nano IS NULL",
        )
        .await;
    assert!(kept > 0);
    assert_eq!(setup.committed().await, kept);
}

#[tokio::test]
async fn ac10_an_answer_that_arrives_after_take_back_is_paid_for_and_not_stored() {
    let setup = Setup::new("letters late").await;
    let id = setup.applied("late").await;
    let (arrived, arrives) = std::sync::mpsc::channel();
    let (go, goes) = std::sync::mpsc::channel::<()>();
    let model = Model::hooked(vec![written("Rust")], move || {
        arrived.send(()).unwrap();
        goes.recv().unwrap();
    });
    let stations = setup.stations(Some(&model), &Writing::new(true));
    let store = setup.store.clone();
    let work = tokio::spawn(async move { tick(&store, &stations, &running()).await });
    tokio::task::spawn_blocking(move || arrives.recv_timeout(Duration::from_secs(20)))
        .await
        .unwrap()
        .unwrap();

    setup
        .store
        .apply_queue_move(&setup.me, id, QueueRequest::TakeBack)
        .await
        .unwrap();
    go.send(()).unwrap();
    work.await.unwrap().unwrap();

    assert_eq!(setup.stage(id).await, Stage::Found);
    assert!(setup.store.letter(id).await.unwrap().is_none());
    let spent = setup
        .number("SELECT spent_nano FROM writing_calls WHERE outcome = 'ok'")
        .await;
    assert!(spent > 0);
    assert_eq!(setup.committed().await, spent);
}

#[tokio::test]
async fn ac16_letters_are_written_in_release_order_each_from_its_own_account() {
    let setup = Setup::new("letters order").await;
    let other = setup
        .other("other@example.com", 7, "Summary of the second account.")
        .await;
    let earlier = setup.applied("entered-first").await;
    let later = setup.applied_by(&other, "released-first").await;
    // Both as a job queued before letters were written: held, shortlisted and not released.
    setup
        .run_sql(
            "UPDATE job_work SET released_for_writing = false, released_for_writing_at_ms = NULL",
        )
        .await;
    for (owner, id) in [(&other, later), (&setup.me, earlier)] {
        setup
            .store
            .apply_queue_move(owner, id, QueueRequest::Add)
            .await
            .unwrap();
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let model = Model::answering(vec![
        written("Rust"),
        supported(),
        written("Rust"),
        supported(),
    ]);

    setup.work(&model, &Writing::new(true)).await;

    let asked: Vec<String> = model
        .asked
        .lock()
        .unwrap()
        .iter()
        .map(|body| body["messages"].to_string())
        .collect();
    assert_eq!(asked.len(), 4);
    for (request, own, not_own) in [
        (
            0,
            "Summary of the second account.",
            "Builds services in Rust.",
        ),
        (
            1,
            "Summary of the second account.",
            "Builds services in Rust.",
        ),
        (
            2,
            "Builds services in Rust.",
            "Summary of the second account.",
        ),
        (
            3,
            "Builds services in Rust.",
            "Summary of the second account.",
        ),
    ] {
        assert!(asked[request].contains(own), "request {request}");
        assert!(!asked[request].contains(not_own), "request {request}");
    }

    // The first account's session can neither read nor change the other account's job.
    let addr = serve(setup.store.clone()).await;
    for (path, body) in [
        (format!("/api/jobs/{later}"), None),
        (
            format!("/api/jobs/{later}/send-back"),
            Some(json!({"comment": ""})),
        ),
        (format!("/api/jobs/{later}/take-back"), Some(json!({}))),
        (format!("/api/jobs/{later}/queue"), Some(json!({}))),
    ] {
        let (status, answer) = send(addr, &path, body).await;
        assert_eq!(status, 404, "{path}: {answer}");
    }
    let approvals = json!({"approvals": [{"jobId": later.to_string(), "briefVersion": 1}]});
    let (status, answer) = send(addr, "/api/approvals", Some(approvals)).await;
    assert_eq!(status, 200, "{answer}");
    assert_eq!(read(&answer)["results"][0]["error"]["code"], "not_found");
    assert_eq!(setup.stage(later).await, Stage::AwaitingApproval);
}

#[tokio::test]
async fn ac8_a_batch_answers_each_job_on_its_own_in_order() {
    let setup = Setup::new("letters batch").await;
    let ids = [
        setup.applied("batch-one").await,
        setup.applied("batch-broken").await,
        setup.applied("batch-three").await,
    ];
    let answers = (0..3)
        .flat_map(|_| [written("Rust"), supported()])
        .collect();
    setup
        .work(&Model::answering(answers), &Writing::new(true))
        .await;
    setup
        .run_sql(&format!(
            "UPDATE letters SET sentences = '\"not a list\"'::jsonb WHERE job_id = {}",
            ids[1]
        ))
        .await;
    let addr = serve(setup.store.clone()).await;
    let item = |id: i64, version: i64| json!({"jobId": id.to_string(), "briefVersion": version});
    let body =
        json!({"approvals": [item(ids[0], 1), item(ids[1], 1), item(999_999, 1), item(ids[2], 1)]});

    let (status, body) = send(addr, "/api/approvals", Some(body)).await;

    assert_eq!(status, 200, "{body}");
    validates("ApprovalResponse", &body);
    let results = read(&body)["results"].clone();
    let said: Vec<(&str, &str, &str)> = results
        .as_array()
        .unwrap()
        .iter()
        .map(|result| {
            (
                result["jobId"].as_str().unwrap(),
                result["result"].as_str().unwrap(),
                result["error"]["code"].as_str().unwrap_or_default(),
            )
        })
        .collect();
    let names = ids.map(|id| id.to_string());
    assert_eq!(
        said,
        [
            (names[0].as_str(), "approved", ""),
            (names[1].as_str(), "refused", "wrong_stage"),
            ("999999", "refused", "not_found"),
            (names[2].as_str(), "approved", ""),
        ]
    );
    assert_eq!(setup.stage(ids[0]).await, Stage::Ready);
    assert_eq!(setup.stage(ids[1]).await, Stage::AwaitingApproval);
    assert_eq!(setup.stage(ids[2]).await, Stage::Ready);
}

#[tokio::test]
async fn ac8_an_approval_that_took_effect_is_never_answered_as_refused() {
    let setup = Setup::new("letters unshown").await;
    let id = setup.applied("unshown").await;
    setup
        .work(
            &Model::answering(vec![written("Rust"), supported()]),
            &Writing::new(true),
        )
        .await;
    let addr = serve(setup.store.clone()).await;
    // The job's answer reads today's writing money; the approval does not.
    setup
        .run_sql("ALTER TABLE writing_days RENAME TO writing_days_away")
        .await;
    let body = json!({"approvals": [{"jobId": id.to_string(), "briefVersion": 1}]});

    let (status, body) = send(addr, "/api/approvals", Some(body)).await;

    assert_eq!(status, 200, "{body}");
    validates("ApprovalResponse", &body);
    assert_eq!(read(&body)["results"][0]["result"], "approved");
    assert!(read(&body)["results"][0].get("job").is_none());
    assert_eq!(setup.stage(id).await, Stage::Ready);
}

/// A verdict that finds the one sentence unsupported, with this problem.
fn unsupported(problem: &str) -> (u16, String) {
    message(
        "end_turn",
        &json!({"sentences": [{"number": 1, "supported": false, "aboutCandidate": true, "problem": problem}]}),
    )
}

/// The third block of a request: the earlier letter, its findings and your comment.
fn earlier(request: &Value) -> Value {
    let block = request["messages"][0]["content"][2]["text"]
        .as_str()
        .expect("the request holds what was there before");
    serde_json::from_str(block).unwrap()
}

#[tokio::test]
async fn ac9_the_next_writer_request_holds_the_letter_its_findings_and_your_comment() {
    let setup = Setup::new("letters again").await;
    let id = setup.applied("again").await;
    let model = Model::answering(vec![
        writes("I know Rust deeply."),
        unsupported("Deeply is not in the profile."),
        written("Rust"),
        supported(),
        written("Rust"),
        supported(),
    ]);
    let writing = Writing::new(true);

    setup.work(&model, &writing).await;

    let after_findings = earlier(&model.asked.lock().unwrap()[2]);
    assert_eq!(
        after_findings["earlierLetter"],
        json!([{"number": 1, "text": "I know Rust deeply."}])
    );
    assert_eq!(
        after_findings["findings"],
        json!(["Sentence 1: Deeply is not in the profile."])
    );
    assert_eq!(setup.stage(id).await, Stage::AwaitingApproval);

    setup
        .store
        .send_back_letter(
            &setup.me,
            id,
            Some("Call me on +1 (512) 555-0142, and be brief."),
        )
        .await
        .unwrap()
        .unwrap();
    setup.work(&model, &writing).await;

    let after_asking = earlier(&model.asked.lock().unwrap()[4]);
    assert_eq!(
        after_asking["earlierLetter"],
        json!([{"number": 1, "text": "I use Rust."}])
    );
    assert_eq!(
        after_asking["candidateRequest"],
        "Call me on [removed], and be brief."
    );
}

#[tokio::test]
async fn ac15_the_letter_says_when_the_profile_or_the_posting_changed_since() {
    let setup = Setup::new("letters changed").await;
    let id = setup.applied("changed").await;
    setup
        .work(
            &Model::answering(vec![written("Rust"), supported()]),
            &Writing::new(true),
        )
        .await;
    let addr = serve(setup.store.clone()).await;
    let flags = || async {
        let (status, body) = send(addr, &format!("/api/jobs/{id}"), None).await;
        assert_eq!(status, 200, "{body}");
        let letter = read(&body)["brief"]["letter"].clone();
        (
            letter["profileChanged"].as_bool().unwrap(),
            letter["postingChanged"].as_bool().unwrap(),
        )
    };
    assert_eq!(flags().await, (false, false));

    let details = Details {
        name: Some("Ada Byron".to_string()),
        email: Some("ada@example.com".to_string()),
        summary: Some("Builds engines.".to_string()),
        skills: vec!["Rust".to_string()],
        ..Details::default()
    };
    setup
        .store
        .save_profile(&setup.me, Some(1), None, details)
        .await
        .unwrap();
    assert_eq!(flags().await, (true, false));

    setup
        .run_sql("UPDATE postings SET description = 'We now build services in Go.'")
        .await;
    assert_eq!(flags().await, (true, true));
    // Nothing is rewritten by itself.
    assert_eq!(setup.stage(id).await, Stage::AwaitingApproval);
}

/// The one span of a request that a trace sends.
fn span(request: &str) -> Value {
    let (_, body) = request.split_once("\r\n\r\n").unwrap();
    read(body)["resourceSpans"][0]["scopeSpans"][0]["spans"][0].clone()
}

fn attribute(span: &Value, key: &str) -> String {
    span["attributes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|attribute| attribute["key"] == key)
        .and_then(|attribute| attribute["value"]["stringValue"].as_str())
        .unwrap_or_default()
        .to_string()
}

#[tokio::test(flavor = "multi_thread")]
async fn ac18_each_call_is_one_trace_for_the_account_with_contact_values_replaced() {
    let setup = Setup::new("letters traced").await;
    let id = setup.applied("traced").await;
    let (langfuse, received) = support::stand_in();
    let url = format!("http://{langfuse}/llmops");
    let settings = TracingSettings::from_lookup(&|name: &str| match name {
        "AXOFLOW_LANGFUSE_URL" => Some(url.clone()),
        "AXOFLOW_LANGFUSE_PROJECT_ID" => Some("invented-project".to_string()),
        "AXOFLOW_LANGFUSE_SECRET_KEY" => Some("sk-lf-invented-never-real".to_string()),
        _ => None,
    })
    .unwrap()
    .unwrap();
    let tracer = Tracer::start(Some(&settings)).unwrap();
    let model = Model::answering(vec![
        writes("Write to ada@example.com."),
        written("Rust"),
        unsupported("It should not mention ada@example.com."),
        written("Rust"),
        supported(),
    ]);
    let stations = setup.traced(&model, &Writing::new(true), tracer.clone());

    tick(&setup.store, &stations, &running()).await.unwrap();
    tracer.stop().await;

    assert_eq!(setup.stage(id).await, Stage::AwaitingApproval);
    let spans: Vec<Value> = (0..5).map(|_| span(&support::next(&received))).collect();
    support::nothing_more(&received);
    let mut names: Vec<&str> = spans
        .iter()
        .map(|span| span["name"].as_str().unwrap())
        .collect();
    names.sort_unstable();
    assert_eq!(
        names,
        [
            "review-letter",
            "review-letter",
            "write-letter",
            "write-letter",
            "write-letter"
        ]
    );
    for span in &spans {
        assert_eq!(attribute(span, "langfuse.user.id"), "owner@example.com");
        let output = attribute(span, "langfuse.observation.output");
        assert!(!output.is_empty());
        assert!(!output.contains("ada@example.com"), "{output}");
        assert!(
            !attribute(span, "langfuse.observation.input").contains("Builds services"),
            "the input holds no profile text"
        );
    }
}

#[tokio::test]
async fn ac19_a_job_that_is_not_held_is_worked_by_the_stand_ins() {
    let setup = Setup::new("letters test job").await;
    let mut new = new_job("https://example.com/backend-letter-test-job");
    new.posting.description = Some("We build services in Rust.".to_string());
    let id = setup.store.add(new).await.unwrap().id;
    let model = Model::answering(Vec::new());
    let stations = setup.stations(Some(&model), &Writing::new(true));
    for _ in 0..4 {
        let claim = setup.store.claim_job(id, "test-loop").await.unwrap();
        run_claim(&setup.store, &stations, claim, Duration::from_secs(10))
            .await
            .unwrap();
        if setup.stage(id).await == Stage::AwaitingApproval {
            break;
        }
    }

    assert_eq!(setup.stage(id).await, Stage::AwaitingApproval);
    assert!(model.asked.lock().unwrap().is_empty(), "no Claude call");
    assert_eq!(setup.committed().await, 0);
}

/// Readable company names in a letter (docs/adr/0064-readable-company-names.md, AC6): the greeting, the posting block
/// the Writer reads and the link check use the name the job shows, and not the board's web name.
#[tokio::test]
async fn ac6_a_letter_names_the_company_as_the_job_shows_it() {
    let setup = Setup::new("letters names").await;
    let id = setup.applied("names").await;
    sqlx::query(
        "UPDATE postings SET source = 'company board', company = 'booking.com', \
         company_name = 'Booking Holdings' WHERE id = (SELECT posting_id FROM jobs WHERE id = $1)",
    )
    .bind(id)
    .execute(&setup.pool)
    .await
    .unwrap();
    // The web name's host is no link in the shown name, so the check stops a letter that names it.
    let mention = || writes("I admire booking.com and use Rust.");
    let model = Model::answering(vec![mention(), mention(), mention()]);

    setup.work(&model, &Writing::new(true)).await;

    let asked = model
        .asked
        .lock()
        .unwrap()
        .first()
        .cloned()
        .unwrap_or_default();
    assert!(asked.to_string().contains("Booking Holdings"), "{asked}");
    assert!(!asked.to_string().contains("booking.com"), "{asked}");
    assert_eq!(setup.stage(id).await, Stage::NeedsYou);
    let letter = setup.store.letter(id).await.unwrap().unwrap();
    assert_eq!(letter.greeting, "Dear Booking Holdings team,");
    assert!(
        letter
            .code_findings
            .iter()
            .any(|finding| finding.contains("link")),
        "{:?}",
        letter.code_findings
    );
}
