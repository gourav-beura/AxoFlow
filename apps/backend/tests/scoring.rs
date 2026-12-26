//! The scoring task against a faked model service: what is sent and in what order (AC1, AC8), what a failed or unclear
//! call costs (AC4, AC5, AC13, AC14), out-of-date scores and the refresh route (AC9, AC12), and what a trace holds
//! (AC15). No test calls the real API, and every person and job here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::future::Future;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use axoflow_backend::access::Access;
use axoflow_backend::dashboard::router;
use axoflow_backend::scoring::{Scorer, Scoring, Task, run};
use axoflow_backend::settings::{Dashboard, TracingSettings};
use axoflow_backend::tracing::Tracer;
use axoflow_db::{Owner, Store};
use axoflow_pipeline::answers::{Change, Reply};
use axoflow_pipeline::model_call::Tokens;
use axoflow_pipeline::profile::Details;
use axoflow_pipeline::scoring::Reported;
use axoflow_reporting::Reporter;
use axoflow_resume::{BatchError, BatchState, ClaudeReader, ScoreAnswer, ScoreLine, ScoreRequest};
use serde_json::{Value, json};
use sqlx::postgres::PgPool;
use support::{SESSION_ACCOUNT, SESSION_COOKIE, fresh, server_pool, sign_in};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::watch;

const LOGIN: &str = "dev@example.com";

/// What the faked service does, and what it was asked.
#[derive(Default)]
struct Service {
    check: Option<BatchError>,
    create: Option<BatchError>,
    /// The batch has not ended.
    running: bool,
    /// The answer for every request of the last batch, when it is not the good one.
    answer: Option<ScoreAnswer>,
    batches: Vec<Vec<ScoreRequest>>,
    checks: usize,
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<Service>>);

impl Fake {
    fn set(&self, change: impl FnOnce(&mut Service)) {
        change(&mut self.0.lock().unwrap());
    }

    fn batches(&self) -> Vec<Vec<ScoreRequest>> {
        self.0.lock().unwrap().batches.clone()
    }
}

fn answered(score: f64, fits: &[&str]) -> ScoreAnswer {
    ScoreAnswer::Answered {
        reported: Some(Reported {
            score,
            fits: fits.iter().map(|s| s.to_string()).collect(),
            gaps: vec!["Kafka".to_string()],
            concern: "none".to_string(),
        }),
        failure: None,
        model: "claude-sonnet-5-6".to_string(),
        tokens: Some(Tokens {
            input: 1_000,
            output: 100,
            cache_read: 0,
            cache_write: 1_000,
        }),
    }
}

/// What the answer of `answered` costs in a batch: 1,000 input at $1, 1,000 cache write at $1.25 and 100 output at $5
/// a million.
const ONE_COST: i64 = 2_750_000;

impl Scorer for Fake {
    fn check(&self) -> impl Future<Output = Result<(), BatchError>> + Send {
        let mut service = self.0.lock().unwrap();
        service.checks += 1;
        let result = service.check.clone().map_or(Ok(()), Err);
        async move { result }
    }

    fn create(
        &self,
        requests: &[ScoreRequest],
    ) -> impl Future<Output = Result<String, BatchError>> + Send {
        let mut service = self.0.lock().unwrap();
        service.batches.push(requests.to_vec());
        let result = service
            .create
            .clone()
            .map_or_else(|| Ok(format!("msgbatch_{}", service.batches.len())), Err);
        async move { result }
    }

    fn state(&self, _: &str) -> impl Future<Output = Result<BatchState, BatchError>> + Send {
        let running = self.0.lock().unwrap().running;
        async move {
            Ok(if running {
                BatchState::Running
            } else {
                BatchState::Ended
            })
        }
    }

    fn results(&self, _: &str) -> impl Future<Output = Result<Vec<ScoreLine>, BatchError>> + Send {
        let service = self.0.lock().unwrap();
        let lines = service
            .batches
            .last()
            .into_iter()
            .flatten()
            .map(|request| ScoreLine {
                custom_id: request.custom_id.clone(),
                answer: service
                    .answer
                    .clone()
                    .unwrap_or_else(|| answered(4.6, &["Rust"])),
            })
            .collect();
        async move { Ok(lines) }
    }
}

struct Setup {
    store: Store,
    pool: PgPool,
    me: Owner,
    fake: Fake,
    scoring: Scoring,
}

impl Setup {
    fn task(&self) -> Task<Fake> {
        self.traced(Tracer::off())
    }

    fn traced(&self, tracer: Tracer) -> Task<Fake> {
        Task {
            store: self.store.clone(),
            scorer: self.fake.clone(),
            scoring: self.scoring.clone(),
            tracer,
            reporter: Reporter::off(),
        }
    }

    async fn tick(&self) {
        self.task().tick().await;
    }

    /// Sends what is waiting, and reads its results.
    async fn score(&self) {
        self.tick().await;
        self.tick().await;
    }

    async fn committed(&self) -> i64 {
        sqlx::query_scalar("SELECT coalesce(sum(committed_nano), 0)::bigint FROM score_days")
            .fetch_one(&self.pool)
            .await
            .unwrap()
    }

    async fn run_sql(&self, statement: &'static str) {
        sqlx::query(statement).execute(&self.pool).await.unwrap();
    }
}

async fn save_profile(store: &Store, who: &Owner, summary: &str, phone: &str) {
    let version = store
        .profile(who.account_id)
        .await
        .unwrap()
        .map(|profile| profile.version);
    let details = Details {
        name: Some("Ada Byron".into()),
        email: Some("ada.byron@example.com".into()),
        phone: Some(phone.into()),
        summary: Some(summary.into()),
        skills: vec!["Rust".into()],
        ..Details::default()
    };
    store
        .save_profile(who, version, None, details)
        .await
        .unwrap();
}

async fn save_answer(
    store: &Store,
    who: &Owner,
    question: &str,
    country: Option<&str>,
    value: &str,
) {
    let key = store
        .answers(who.account_id)
        .await
        .unwrap()
        .into_iter()
        .find(|a| a.key.question.id == question);
    let change = Change {
        question: question.into(),
        country: country.map(str::to_string),
        from: key.map(|a| a.reply),
        to: Some(Reply::Answered {
            values: vec![value.into()],
        }),
    };
    store.save_answers(who, vec![change]).await.unwrap();
}

/// A pulled job that its board lists, whose posting was published `age` hours ago.
async fn pulled(setup: &Setup, account: i64, name: &str, age: i64) -> i64 {
    let id: i64 = sqlx::query_scalar(
        "WITH p AS (INSERT INTO postings (platform, source, company, title, url, url_key, description, posted_at_ms) \
         VALUES ('greenhouse', 'company board', 'Acme', $1, $2, $2, 'We use Rust and Kafka.', \
         (extract(epoch from clock_timestamp()) * 1000)::bigint - $3 * 3600000) RETURNING id), \
         j AS (INSERT INTO jobs (posting_id, account_id, reason, stage, guided, sent_by_you, maybe_submitted, \
         review_rounds, approved, entered_at_ms) SELECT p.id, $4, 'matched', 'found', FALSE, FALSE, FALSE, 0, FALSE, \
         1000 FROM p RETURNING id) \
         SELECT id FROM j",
    )
    .bind(name.to_string())
    .bind(format!("https://example.com/{name}"))
    .bind(age)
    .bind(account)
    .fetch_one(&setup.pool)
    .await
    .unwrap();
    // The job's work row is made by a trigger, so it is changed in a second statement.
    sqlx::query("UPDATE job_work SET held = TRUE, listed = TRUE WHERE job_id = $1")
        .bind(id)
        .execute(&setup.pool)
        .await
        .unwrap();
    id
}

async fn setup(name: &str) -> Setup {
    let (store, options) = fresh(name).await;
    let pool = server_pool(options).await;
    let me = sign_in(&store).await;
    save_answer(&store, &me, "target_titles", None, "Engineer").await;
    save_profile(&store, &me, "Builds services in Rust.", "+1 512 555 0142").await;
    Setup {
        store,
        pool,
        me,
        fake: Fake::default(),
        scoring: Scoring::new(true),
    }
}

/// Serves the dashboard with what the server's `scoring` says, and returns its address.
async fn serve(setup: &Setup) -> SocketAddr {
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(
        setup.store.clone(),
        None,
        access,
        None::<ClaudeReader>,
        None,
        true,
    )
    .layer(axum::Extension(setup.scoring.clone()));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

/// One request, and the status and body of its answer.
async fn http(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> (u16, String) {
    let mut request = format!("{method} {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n");
    for (name, value) in headers {
        request.push_str(&format!("{name}: {value}\r\n"));
    }
    request.push_str(&format!("Content-Length: {}\r\n\r\n{body}", body.len()));
    tokio::task::spawn_blocking(move || {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(10)))
            .unwrap();
        stream.write_all(request.as_bytes()).unwrap();
        let mut text = String::new();
        stream.read_to_string(&mut text).unwrap();
        let (head, body) = text.split_once("\r\n\r\n").unwrap();
        let status = head.split_whitespace().nth(1).unwrap().parse().unwrap();
        (status, body.to_string())
    })
    .await
    .unwrap()
}

const OWNER_HEADERS: [(&str, &str); 3] = [
    ("Tailscale-User-Login", LOGIN),
    ("Cookie", SESSION_COOKIE),
    SESSION_ACCOUNT,
];

async fn jobs(addr: SocketAddr) -> Value {
    let (status, body) = http(addr, "GET", "/api/jobs", &OWNER_HEADERS, "").await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str(&body).unwrap()
}

fn job(list: &Value, id: i64) -> &Value {
    list["jobs"]
        .as_array()
        .unwrap()
        .iter()
        .find(|job| job["id"].as_str() == Some(id.to_string().as_str()))
        .unwrap()
}

async fn refresh(addr: SocketAddr, extra: &[(&str, &str)]) -> u16 {
    let mut headers = OWNER_HEADERS.to_vec();
    headers.extend_from_slice(extra);
    http(addr, "POST", "/api/scores/refresh", &headers, "{}")
        .await
        .0
}

#[tokio::test(flavor = "multi_thread")]
async fn found_jobs_get_scores_and_keep_their_stage_and_hold() {
    let setup = setup("scoring first").await;
    let id = pulled(&setup, setup.me.account_id, "one", 1).await;
    let addr = serve(&setup).await;
    let before = jobs(addr).await;
    assert_eq!(job(&before, id)["scoreState"], "waiting");
    assert_eq!(before["scoring"]["state"], "working");
    assert_eq!(before["scoring"]["waiting"], 1);

    setup.fake.set(|s| s.running = true);
    setup.tick().await;
    let sending = jobs(addr).await;
    assert_eq!(sending["scoring"]["sent"], 1);
    assert_eq!(sending["scoring"]["waiting"], 0);
    // One batch is open at a time.
    pulled(&setup, setup.me.account_id, "two", 2).await;
    setup.tick().await;
    assert_eq!(setup.fake.batches().len(), 1);

    setup.fake.set(|s| s.running = false);
    setup.tick().await;
    let after = jobs(addr).await;
    let card = job(&after, id);
    assert_eq!(card["score"], 4.6);
    assert_eq!(card["scoreState"], "scored");
    assert_eq!(card["match"]["fits"], json!(["Rust"]));
    assert_eq!(card["match"]["gaps"], json!(["Kafka"]));
    assert_eq!(card["match"]["concern"], "none");
    assert_eq!(card["match"]["stale"], false);
    assert_eq!(card["stage"], "found");
    let held: bool = sqlx::query_scalar("SELECT held FROM job_work WHERE job_id = $1")
        .bind(id)
        .fetch_one(&setup.pool)
        .await
        .unwrap();
    assert!(held);
    let (status, page) = http(addr, "GET", &format!("/api/jobs/{id}"), &OWNER_HEADERS, "").await;
    assert_eq!(status, 200);
    let page: Value = serde_json::from_str(&page).unwrap();
    assert_eq!(page["job"]["score"], 4.6);
    // The first batch's one request cost its usage, and the next batch holds its ceiling.
    assert!(setup.committed().await > ONE_COST);
}

#[tokio::test]
async fn unscored_jobs_go_first_then_updates_and_accounts_take_turns() {
    let setup = setup("scoring order").await;
    let other = support::db::account(&setup.store, "other@example.com", [2; 32]).await;
    save_answer(&setup.store, &other, "target_titles", None, "Engineer").await;
    save_profile(&setup.store, &other, "Writes Rust.", "+1 512 555 0199").await;
    let me = setup.me.account_id;
    let old = pulled(&setup, me, "mine-scored", 50).await;
    setup.score().await;
    setup.store.request_score_refresh(me, &[old]).await.unwrap();
    let newest = pulled(&setup, me, "mine-newest", 1).await;
    let older = pulled(&setup, me, "mine-older", 9).await;
    let theirs = pulled(&setup, other.account_id, "theirs", 5).await;
    setup.tick().await;
    let sent: Vec<i64> = sqlx::query_scalar(
        "SELECT job_id FROM score_requests WHERE batch_id = (SELECT max(id) FROM score_batches) ORDER BY id",
    )
    .fetch_all(&setup.pool)
    .await
    .unwrap();
    assert_eq!(sent, [newest, theirs, older, old]);
    for request in setup.fake.batches().last().unwrap() {
        assert!(request.custom_id.starts_with("score-"));
        assert!(!request.candidate_block.contains("Ada Byron"));
        assert!(!request.candidate_block.contains("555"));
    }
}

#[tokio::test]
async fn a_bad_key_or_an_outage_reserves_nothing_and_waits_an_hour() {
    let setup = setup("scoring outage").await;
    pulled(&setup, setup.me.account_id, "one", 1).await;
    setup
        .fake
        .set(|s| s.check = Some(BatchError::Refused(None)));
    setup.tick().await;
    assert_eq!(setup.committed().await, 0);
    assert!(setup.fake.batches().is_empty());
    let now = setup.store.now_ms().await.unwrap();
    let until = setup.scoring.paused_until(now).unwrap();
    assert!((3_590_000..=3_600_000).contains(&(until - now)));
    setup.fake.set(|s| s.check = None);
    setup.tick().await;
    assert!(
        setup.fake.batches().is_empty(),
        "not before the hour is over"
    );
    let addr = serve(&setup).await;
    let list = jobs(addr).await;
    assert_eq!(list["scoring"]["state"], "unavailable");
    assert!(list["scoring"]["nextAt"].is_string());
}

#[tokio::test]
async fn a_refused_batch_frees_its_reservation_and_an_unclear_one_counts_it() {
    let setup = setup("scoring unclear").await;
    pulled(&setup, setup.me.account_id, "one", 1).await;
    setup
        .fake
        .set(|s| s.create = Some(BatchError::Refused(None)));
    setup.tick().await;
    assert_eq!(setup.committed().await, 0);
    assert!(setup.store.open_score_batch().await.unwrap().is_none());

    // A server that has not waited yet.
    setup
        .fake
        .set(|s| s.create = Some(BatchError::Unclear(None)));
    let task = Task {
        scoring: Scoring::new(true),
        ..setup.task()
    };
    task.tick().await;
    let counted = setup.committed().await;
    assert!(counted > 10_000_000, "{counted}");
    assert!(setup.store.open_score_batch().await.unwrap().is_none());

    // It is sent again only under a new reservation.
    setup.fake.set(|s| s.create = None);
    let task = Task {
        scoring: Scoring::new(true),
        ..setup.task()
    };
    task.tick().await;
    assert!(setup.committed().await > counted);
}

#[tokio::test]
async fn a_batch_left_with_no_id_is_lost_after_five_minutes_and_a_sent_one_after_two_days() {
    let setup = setup("scoring restart").await;
    pulled(&setup, setup.me.account_id, "one", 1).await;
    setup.fake.set(|s| s.running = true);
    setup.tick().await;
    let reserved = setup.committed().await;
    setup
        .run_sql("UPDATE score_batches SET state = 'sending', api_id = NULL, sent_at_ms = NULL")
        .await;
    // A stop during the create call: the batch is left for five minutes, then counted.
    setup.tick().await;
    assert_eq!(setup.fake.batches().len(), 1);
    setup
        .run_sql("UPDATE score_batches SET created_at_ms = created_at_ms - 300000")
        .await;
    setup.tick().await;
    assert_eq!(setup.fake.batches().len(), 2);
    assert!(setup.committed().await > reserved);

    let after_two = setup.committed().await;
    setup.tick().await;
    assert_eq!(
        setup.fake.batches().len(),
        2,
        "a running batch is read by its ID, not made again"
    );
    setup
        .run_sql(
            "UPDATE score_batches SET sent_at_ms = sent_at_ms - 172800000 WHERE state = 'sent'",
        )
        .await;
    setup.tick().await;
    assert_eq!(setup.fake.batches().len(), 3);
    assert!(setup.committed().await > after_two);
}

#[tokio::test]
async fn an_answer_that_cannot_be_used_is_failed_at_its_cost_and_not_sent_again() {
    let setup = setup("scoring failed").await;
    let id = pulled(&setup, setup.me.account_id, "one", 1).await;
    setup
        .fake
        .set(|s| s.answer = Some(answered(7.0, &["Rust"])));
    setup.score().await;
    assert_eq!(setup.committed().await, ONE_COST);
    setup.tick().await;
    assert_eq!(setup.fake.batches().len(), 1);
    let addr = serve(&setup).await;
    let list = jobs(addr).await;
    assert_eq!(job(&list, id)["scoreState"], "failed");
    assert!(job(&list, id)["score"].is_null());
    assert!(job(&list, id)["match"].is_null());
    assert_eq!(list["scoring"]["stale"], 1);
}

#[tokio::test]
async fn a_request_that_did_not_run_costs_nothing_and_is_tried_three_times() {
    let setup = setup("scoring not run").await;
    pulled(&setup, setup.me.account_id, "one", 1).await;
    setup.fake.set(|s| s.answer = Some(ScoreAnswer::NotRun));
    for _ in 0..10 {
        setup.tick().await;
    }
    assert_eq!(setup.fake.batches().len(), 3);
    assert_eq!(setup.committed().await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_change_makes_a_score_older_and_only_the_button_spends_on_it() {
    let setup = setup("scoring stale").await;
    let id = pulled(&setup, setup.me.account_id, "one", 1).await;
    setup.score().await;
    let addr = serve(&setup).await;
    // A phone number is not sent, so it changes nothing.
    save_profile(
        &setup.store,
        &setup.me,
        "Builds services in Rust.",
        "+1 512 555 0177",
    )
    .await;
    save_answer(&setup.store, &setup.me, "race", Some("US"), "asian").await;
    assert_eq!(job(&jobs(addr).await, id)["match"]["stale"], false);

    save_profile(
        &setup.store,
        &setup.me,
        "Builds compilers in Rust.",
        "+1 512 555 0177",
    )
    .await;
    setup.tick().await;
    assert_eq!(
        setup.fake.batches().len(),
        1,
        "nothing is scored again by itself"
    );
    let list = jobs(addr).await;
    assert_eq!(job(&list, id)["match"]["stale"], true);
    assert_eq!(job(&list, id)["score"], 4.6);
    assert_eq!(list["scoring"]["stale"], 1);

    let origin = format!("http://{addr}");
    // The page's own origin and the account header are needed.
    assert_eq!(
        refresh(addr, &[("Content-Type", "application/json")]).await,
        403
    );
    let without_account = [
        ("Tailscale-User-Login", LOGIN),
        ("Cookie", SESSION_COOKIE),
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
    ];
    let (status, _) = http(addr, "POST", "/api/scores/refresh", &without_account, "{}").await;
    assert_ne!(status, 204);
    let right = [
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
    ];
    assert_eq!(refresh(addr, &right).await, 204);
    assert_eq!(refresh(addr, &right).await, 204);
    assert_eq!(jobs(addr).await["scoring"]["stale"], 0);
    setup.score().await;
    setup.tick().await;
    assert_eq!(setup.fake.batches().len(), 2, "queued once");
    assert_eq!(job(&jobs(addr).await, id)["match"]["stale"], false);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_line_says_why_nothing_is_scored() {
    let setup = setup("scoring line").await;
    pulled(&setup, setup.me.account_id, "one", 1).await;
    sqlx::query(
        "INSERT INTO score_days (day, committed_nano, is_full) SELECT (clock_timestamp() AT TIME ZONE time_zone)::date, \
         999999999, FALSE FROM settings WHERE id = 1",
    )
    .execute(&setup.pool)
    .await
    .unwrap();
    setup.tick().await;
    assert!(setup.fake.batches().is_empty());
    let addr = serve(&setup).await;
    let list = jobs(addr).await;
    assert_eq!(list["scoring"]["state"], "limit_reached");
    assert!(list["scoring"]["nextAt"].is_string());

    let off = Setup {
        scoring: Scoring::new(false),
        store: setup.store.clone(),
        pool: setup.pool.clone(),
        me: setup.me.clone(),
        fake: Fake::default(),
    };
    assert_eq!(jobs(serve(&off).await).await["scoring"]["state"], "off");
    setup.run_sql("DELETE FROM profile").await;
    assert_eq!(jobs(addr).await["scoring"]["state"], "needs_profile");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_delisted_job_is_not_sent_and_one_delisted_while_it_runs_keeps_its_score() {
    let setup = setup("scoring delisted").await;
    let gone = pulled(&setup, setup.me.account_id, "gone", 1).await;
    setup.run_sql("UPDATE job_work SET listed = FALSE").await;
    setup.tick().await;
    assert!(setup.fake.batches().is_empty());

    setup.run_sql("UPDATE job_work SET listed = TRUE").await;
    setup.tick().await;
    setup.run_sql("UPDATE job_work SET listed = FALSE").await;
    setup.tick().await;
    let addr = serve(&setup).await;
    assert_eq!(jobs(addr).await["jobs"], json!([]));
    setup.run_sql("UPDATE job_work SET listed = TRUE").await;
    setup.tick().await;
    assert_eq!(job(&jobs(addr).await, gone)["score"], 4.6);
    assert_eq!(setup.fake.batches().len(), 1);
}

/// Stands in for Langfuse: hands the first request's text to the test.
async fn collector() -> (SocketAddr, tokio::sync::oneshot::Receiver<String>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (sent, received) = tokio::sync::oneshot::channel();
    tokio::spawn(async move {
        let (mut stream, _) = listener.accept().await.unwrap();
        let mut bytes = Vec::new();
        loop {
            let mut chunk = [0u8; 4096];
            let read = stream.read(&mut chunk).await.unwrap();
            assert!(read > 0, "the request ended early");
            bytes.extend_from_slice(&chunk[..read]);
            let text = String::from_utf8_lossy(&bytes).into_owned();
            let Some((head, body)) = text.split_once("\r\n\r\n") else {
                continue;
            };
            let length = head.lines().find_map(|line| {
                let (name, value) = line.split_once(':')?;
                name.eq_ignore_ascii_case("content-length")
                    .then(|| value.trim().parse::<usize>().unwrap())
            });
            if length.is_some_and(|length| body.len() >= length) {
                let _ = sent.send(text);
                break;
            }
        }
        stream
            .write_all(b"HTTP/1.1 200 x\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}")
            .await
            .unwrap();
    });
    (addr, received)
}

#[tokio::test(flavor = "multi_thread")]
async fn a_scored_job_is_traced_with_its_account_and_no_session_or_profile_text() {
    let setup = setup("scoring trace").await;
    pulled(&setup, setup.me.account_id, "one", 1).await;
    let (addr, received) = collector().await;
    let url = format!("http://{addr}/llmops");
    let settings = TracingSettings::from_lookup(&|name: &str| match name {
        "AXOFLOW_LANGFUSE_URL" => Some(url.clone()),
        "AXOFLOW_LANGFUSE_PROJECT_ID" => Some("invented-project".to_string()),
        "AXOFLOW_LANGFUSE_SECRET_KEY" => Some("sk-lf-invented-never-real".to_string()),
        _ => None,
    })
    .unwrap()
    .unwrap();
    let tracer = Tracer::start(Some(&settings)).unwrap();
    let task = setup.traced(tracer.clone());
    task.tick().await;
    task.tick().await;
    let request = tokio::time::timeout(Duration::from_secs(10), received)
        .await
        .expect("a trace arrives")
        .unwrap();
    for part in ["score-job", "scoring", "owner@example.com", "Rust"] {
        assert!(request.contains(part), "{part}: {request}");
    }
    for part in [
        "langfuse.session.id",
        "Builds services",
        "We use Rust",
        "Ada Byron",
    ] {
        assert!(!request.contains(part), "{part}: {request}");
    }
}

#[tokio::test]
async fn the_task_stops_when_it_is_told_to() {
    let setup = setup("scoring stop").await;
    let (stop, stopped) = watch::channel(false);
    let task = tokio::spawn(run(
        setup.store.clone(),
        setup.fake.clone(),
        setup.scoring.clone(),
        Tracer::off(),
        Reporter::off(),
        Duration::from_secs(3600),
        stopped,
    ));
    stop.send(true).unwrap();
    tokio::time::timeout(Duration::from_secs(10), task)
        .await
        .expect("the task ends")
        .unwrap();
}
