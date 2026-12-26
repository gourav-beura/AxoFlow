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
use axoflow_backend::server::{finish_scoring, scorer_for};
use axoflow_backend::settings::{Dashboard, ReportingSettings, TracingSettings};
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
use support::{
    SESSION_ACCOUNT, SESSION_COOKIE, event, fresh, next, nothing_more, server_pool, sign_in,
    stand_in,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::{Notify, watch};

const LOGIN: &str = "dev@example.com";

/// What the faked service does, and what it was asked.
#[derive(Default)]
struct Service {
    check: Option<BatchError>,
    create: Option<BatchError>,
    /// The batch has not ended.
    running: bool,
    /// Reading a batch's state fails with this.
    state: Option<BatchError>,
    /// The answer for every request of the last batch, when it is not the good one.
    answer: Option<ScoreAnswer>,
    batches: Vec<Vec<ScoreRequest>>,
    checks: usize,
    /// A create call does not answer until this is notified.
    gate: Option<Arc<Notify>>,
    /// The score of a request by a text of its candidate block, when not every request gets the same.
    by_candidate: Vec<(&'static str, f64)>,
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
        let gate = service.gate.clone();
        async move {
            if let Some(gate) = gate {
                gate.notified().await;
            }
            result
        }
    }

    fn state(&self, _: &str) -> impl Future<Output = Result<BatchState, BatchError>> + Send {
        let service = self.0.lock().unwrap();
        let (running, failed) = (service.running, service.state.clone());
        async move {
            if let Some(error) = failed {
                return Err(error);
            }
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
                answer: service.answer.clone().unwrap_or_else(|| {
                    let score = service
                        .by_candidate
                        .iter()
                        .find(|(text, _)| request.candidate_block.contains(text))
                        .map_or(4.6, |&(_, score)| score);
                    answered(score, &["Rust"])
                }),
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
    let (status, _, body) = exchange(addr, method, path, headers, body).await;
    (status, body)
}

/// As `http`, with the answer's header lines in lower case.
async fn exchange(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &str,
) -> (u16, String, String) {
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
        (status, head.to_ascii_lowercase(), body.to_string())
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
    let scored = setup.store.score_jobs(me, Some(old), false).await.unwrap();
    let last = scored[0].last.as_ref().unwrap().id;
    setup
        .store
        .request_score_refresh(me, &[last])
        .await
        .unwrap();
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

/// AC9: an answer that is sent makes a score older when it changes.
#[tokio::test(flavor = "multi_thread")]
async fn a_changed_sent_answer_makes_a_score_older() {
    let setup = setup("scoring stale answer").await;
    let id = pulled(&setup, setup.me.account_id, "one", 1).await;
    setup.score().await;
    let addr = serve(&setup).await;
    assert_eq!(job(&jobs(addr).await, id)["match"]["stale"], false);

    save_answer(
        &setup.store,
        &setup.me,
        "target_titles",
        None,
        "Staff Engineer",
    )
    .await;
    setup.tick().await;
    assert_eq!(setup.fake.batches().len(), 1);
    let list = jobs(addr).await;
    assert_eq!(job(&list, id)["match"]["stale"], true);
    assert_eq!(list["scoring"]["stale"], 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn the_line_says_why_nothing_is_scored() {
    let setup = setup("scoring line").await;
    let id = pulled(&setup, setup.me.account_id, "one", 1).await;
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
    let off_addr = serve(&off).await;
    let list = jobs(off_addr).await;
    assert_eq!(list["scoring"]["state"], "off");
    // No score will come, so neither the list nor the job says it waits for one.
    assert_eq!(job(&list, id)["scoreState"], "none");
    assert_eq!(score_state_of_page(off_addr, id).await, "none");
    assert_eq!(score_state_of_page(addr, id).await, "waiting");

    setup.run_sql("DELETE FROM profile").await;
    let list = jobs(addr).await;
    assert_eq!(list["scoring"]["state"], "needs_profile");
    assert_eq!(job(&list, id)["scoreState"], "none");
    assert_eq!(score_state_of_page(addr, id).await, "none");
}

/// The score state that the job's own page is told.
async fn score_state_of_page(addr: SocketAddr, id: i64) -> Value {
    let (status, body) = http(addr, "GET", &format!("/api/jobs/{id}"), &OWNER_HEADERS, "").await;
    assert_eq!(status, 200, "{body}");
    serde_json::from_str::<Value>(&body).unwrap()["job"]["scoreState"].clone()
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

/// A tracer that sends to a local stand-in for Langfuse.
fn tracer_to(addr: SocketAddr) -> Tracer {
    let url = format!("http://{addr}/llmops");
    let settings = TracingSettings::from_lookup(&|name: &str| match name {
        "AXOFLOW_LANGFUSE_URL" => Some(url.clone()),
        "AXOFLOW_LANGFUSE_PROJECT_ID" => Some("invented-project".to_string()),
        "AXOFLOW_LANGFUSE_SECRET_KEY" => Some("sk-lf-invented-never-real".to_string()),
        _ => None,
    })
    .unwrap()
    .unwrap();
    Tracer::start(Some(&settings)).unwrap()
}

#[tokio::test(flavor = "multi_thread")]
async fn a_scored_job_is_traced_with_its_account_and_no_session_or_profile_text() {
    let setup = setup("scoring trace").await;
    pulled(&setup, setup.me.account_id, "one", 1).await;
    let (addr, received) = collector().await;
    let task = setup.traced(tracer_to(addr));
    task.tick().await;
    task.tick().await;
    let request = tokio::time::timeout(Duration::from_secs(10), received)
        .await
        .expect("a trace arrives")
        .unwrap();
    assert_eq!(attribute(&request, "langfuse.version"), "1");
    let usage: Value =
        serde_json::from_str(&attribute(&request, "langfuse.observation.usage_details")).unwrap();
    assert_eq!(
        usage,
        json!({"input": 1_000, "output": 100, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 1_000})
    );
    // The batch price: half of a single call's.
    assert_eq!(
        attribute(&request, "langfuse.observation.cost_details"),
        "{\"total\":0.002750000}"
    );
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

/// The text of one attribute of the span in a trace request.
fn attribute(request: &str, key: &str) -> String {
    let (_, body) = request.split_once("\r\n\r\n").unwrap();
    let body: Value = serde_json::from_str(body).unwrap();
    body["resourceSpans"][0]["scopeSpans"][0]["spans"][0]["attributes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|attribute| attribute["key"] == key)
        .and_then(|attribute| attribute["value"]["stringValue"].as_str())
        .unwrap_or_else(|| panic!("no {key}"))
        .to_string()
}

/// A batch the previous build sent is recorded with its instruction version, and not with this build's text.
#[tokio::test(flavor = "multi_thread")]
async fn a_batch_of_a_previous_build_is_traced_with_its_own_version() {
    let setup = setup("scoring old version").await;
    pulled(&setup, setup.me.account_id, "one", 1).await;
    let (addr, received) = collector().await;
    let task = setup.traced(tracer_to(addr));
    task.tick().await;
    setup
        .run_sql("UPDATE score_requests SET instruction_version = 7")
        .await;
    task.tick().await;
    let request = tokio::time::timeout(Duration::from_secs(10), received)
        .await
        .expect("a trace arrives")
        .unwrap();
    assert_eq!(attribute(&request, "langfuse.version"), "7");
    assert!(!request.contains("You score how well"), "{request}");
}

/// A signed-in account beside the first one: its owner and the headers its requests carry.
async fn second(setup: &Setup) -> (Owner, [(&'static str, &'static str); 3]) {
    let token = "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE";
    let other = support::db::account(
        &setup.store,
        "other@example.com",
        axoflow_backend::session::hash_secret(token),
    )
    .await;
    let headers = [
        ("Tailscale-User-Login", LOGIN),
        (
            "Cookie",
            "__Host-axoflow_session=AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE",
        ),
        ("AxoFlow-Account", "b3RoZXJAZXhhbXBsZS5jb20"),
    ];
    (other, headers)
}

/// AC12: two accounts with the same posting.
#[tokio::test(flavor = "multi_thread")]
async fn accounts_with_one_posting_stay_apart() {
    let setup = setup("scoring apart").await;
    let (other, theirs_headers) = second(&setup).await;
    save_answer(
        &setup.store,
        &setup.me,
        "target_locations",
        None,
        "Alphaville",
    )
    .await;
    save_profile(
        &setup.store,
        &setup.me,
        "Builds Rust alpha tools.",
        "+1 512 555 0142",
    )
    .await;
    save_answer(&setup.store, &other, "target_titles", None, "Engineer").await;
    save_answer(&setup.store, &other, "target_locations", None, "Bravotown").await;
    save_profile(
        &setup.store,
        &other,
        "Builds Rust bravo tools.",
        "+1 512 555 0199",
    )
    .await;
    let mine = pulled(&setup, setup.me.account_id, "shared", 1).await;
    let theirs: i64 = sqlx::query_scalar(
        "INSERT INTO jobs (posting_id, account_id, reason, stage, guided, sent_by_you, maybe_submitted, \
         review_rounds, approved, entered_at_ms) SELECT posting_id, $2, reason, stage, guided, sent_by_you, \
         maybe_submitted, review_rounds, approved, entered_at_ms FROM jobs WHERE id = $1 RETURNING id",
    )
    .bind(mine)
    .bind(other.account_id)
    .fetch_one(&setup.pool)
    .await
    .unwrap();
    sqlx::query("UPDATE job_work SET held = TRUE, listed = TRUE WHERE job_id = $1")
        .bind(theirs)
        .execute(&setup.pool)
        .await
        .unwrap();
    setup
        .fake
        .set(|s| s.by_candidate = vec![("alpha", 4.0), ("bravo", 3.0)]);
    setup.tick().await;

    let sent: Vec<(i64, i64)> = sqlx::query_as("SELECT id, job_id FROM score_requests ORDER BY id")
        .fetch_all(&setup.pool)
        .await
        .unwrap();
    let batch = &setup.fake.batches()[0];
    assert_eq!((sent.len(), batch.len()), (2, 2));
    for (id, job_id) in sent {
        let request = batch
            .iter()
            .find(|r| r.custom_id == format!("score-{id}"))
            .unwrap();
        let (own, not) = if job_id == mine {
            (["alpha", "Alphaville"], ["bravo", "Bravotown"])
        } else {
            (["bravo", "Bravotown"], ["alpha", "Alphaville"])
        };
        for text in own {
            assert!(request.candidate_block.contains(text), "{job_id}: {text}");
        }
        for text in not {
            assert!(!request.candidate_block.contains(text), "{job_id}: {text}");
        }
    }

    setup.tick().await;
    let addr = serve(&setup).await;
    for (headers, own, not, score) in [
        (OWNER_HEADERS, mine, theirs, 4.0),
        (theirs_headers, theirs, mine, 3.0),
    ] {
        let (status, body) = http(addr, "GET", "/api/jobs", &headers, "").await;
        assert_eq!(status, 200, "{body}");
        let list: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(list["jobs"].as_array().unwrap().len(), 1);
        assert_eq!(job(&list, own)["score"], score);
        let (status, body) = http(addr, "GET", &format!("/api/jobs/{not}"), &headers, "").await;
        assert_eq!(status, 404, "{body}");
    }

    // Both are out of date, and the button queues the caller's alone.
    setup
        .run_sql("UPDATE postings SET title = 'Senior Engineer'")
        .await;
    let origin = format!("http://{addr}");
    let right = [
        ("Origin", origin.as_str()),
        ("Content-Type", "application/json"),
    ];
    assert_eq!(refresh(addr, &right).await, 204);
    let marked: Vec<i64> = sqlx::query_scalar("SELECT job_id FROM score_requests WHERE refresh")
        .fetch_all(&setup.pool)
        .await
        .unwrap();
    assert_eq!(marked, [mine]);
}

/// AC8: with room for four requests, the order decides which are sent.
#[tokio::test]
async fn with_room_for_four_the_unscored_jobs_are_taken_before_an_update() {
    let setup = setup("scoring four").await;
    let (other, _) = second(&setup).await;
    save_answer(&setup.store, &other, "target_titles", None, "Engineer").await;
    save_profile(&setup.store, &other, "Writes Rust.", "+1 512 555 0199").await;
    let me = setup.me.account_id;
    let old = pulled(&setup, me, "mine-scored", 50).await;
    setup.score().await;
    let scored = setup.store.score_jobs(me, Some(old), false).await.unwrap();
    let last = scored[0].last.as_ref().unwrap().id;
    setup
        .store
        .request_score_refresh(me, &[last])
        .await
        .unwrap();
    let newest = pulled(&setup, me, "mine-newest", 1).await;
    let older = pulled(&setup, me, "mine-older", 9).await;
    let theirs = pulled(&setup, other.account_id, "theirs-new", 5).await;
    let theirs_older = pulled(&setup, other.account_id, "theirs-old", 20).await;
    // The requests differ by a few bytes, so four and a half of one is room for four.
    let ceiling: i64 = sqlx::query_scalar("SELECT max(reserved_nano) FROM score_requests")
        .fetch_one(&setup.pool)
        .await
        .unwrap();
    sqlx::query("UPDATE score_days SET committed_nano = 1000000000 - $1")
        .bind(ceiling * 9 / 2)
        .execute(&setup.pool)
        .await
        .unwrap();
    setup.tick().await;
    let sent: Vec<i64> = sqlx::query_scalar(
        "SELECT job_id FROM score_requests WHERE batch_id = (SELECT max(id) FROM score_batches) ORDER BY id",
    )
    .fetch_all(&setup.pool)
    .await
    .unwrap();
    assert_eq!(sent, [newest, theirs, older, theirs_older]);
}

/// AC9: what is not sent makes no score older, also when it stands in a text that is sent.
#[tokio::test(flavor = "multi_thread")]
async fn a_change_to_a_contact_detail_that_stands_in_a_sent_text_changes_nothing() {
    let setup = setup("scoring contact").await;
    save_answer(
        &setup.store,
        &setup.me,
        "target_locations",
        None,
        "United States",
    )
    .await;
    save_profile(
        &setup.store,
        &setup.me,
        "Rust work in Chicago and the United States, by Grace.",
        "+1 512 555 0142",
    )
    .await;
    let id = pulled(&setup, setup.me.account_id, "one", 1).await;
    setup.score().await;
    let version = setup
        .store
        .profile(setup.me.account_id)
        .await
        .unwrap()
        .unwrap();
    let mut details = version.details;
    details.name = Some("Grace Hopper".into());
    details.address.city = Some("Chicago".into());
    details.address.country = Some("United States".into());
    details.website = Some("https://grace.example.com".into());
    setup
        .store
        .save_profile(&setup.me, Some(version.version), None, details)
        .await
        .unwrap();
    let list = jobs(serve(&setup).await).await;
    assert_eq!(job(&list, id)["match"]["stale"], false);
    assert_eq!(list["scoring"]["stale"], 0);
}

/// A phrase counts when it stands in the saved profile: the mark of a removed value does not, and a skill that only
/// stands in a text that was left out is not missing from the profile.
#[tokio::test(flavor = "multi_thread")]
async fn phrases_are_checked_against_the_saved_profile() {
    for (name, fits) in [
        ("scoring mark", "[removed]"),
        ("scoring marked phrase", "Led a team in [removed]"),
    ] {
        let setup = setup(name).await;
        let profile = setup
            .store
            .profile(setup.me.account_id)
            .await
            .unwrap()
            .unwrap();
        let mut details = profile.details;
        details.address.city = Some("Zyxville".into());
        details.summary = Some("Led a team in Zyxville.".into());
        setup
            .store
            .save_profile(&setup.me, Some(profile.version), None, details)
            .await
            .unwrap();
        let id = pulled(&setup, setup.me.account_id, "one", 1).await;
        setup.fake.set(|s| s.answer = Some(answered(4.6, &[fits])));
        setup.score().await;
        let list = jobs(serve(&setup).await).await;
        assert_eq!(job(&list, id)["scoreState"], "failed", "{fits}");
    }

    let setup = setup("scoring left out").await;
    save_profile(
        &setup.store,
        &setup.me,
        "Ran Kafka for customer 123456789.",
        "+1 512 555 0142",
    )
    .await;
    let id = pulled(&setup, setup.me.account_id, "one", 1).await;
    setup.score().await;
    assert!(!setup.fake.batches()[0][0].candidate_block.contains("Kafka"));
    let list = jobs(serve(&setup).await).await;
    assert_eq!(job(&list, id)["match"]["gaps"], json!([]));
}

/// A profile the rules refuse leaves its account out, and the others are scored.
#[tokio::test]
async fn a_refused_profile_leaves_out_its_account_alone() {
    let setup = setup("scoring refused row").await;
    let (other, _) = second(&setup).await;
    save_answer(&setup.store, &other, "target_titles", None, "Engineer").await;
    save_profile(&setup.store, &other, "Writes Rust.", "+1 512 555 0199").await;
    pulled(&setup, setup.me.account_id, "mine", 1).await;
    let theirs = pulled(&setup, other.account_id, "theirs", 2).await;
    sqlx::query("UPDATE profile SET details = '{\"skills\": 3}'::jsonb WHERE account_id = $1")
        .bind(setup.me.account_id)
        .execute(&setup.pool)
        .await
        .unwrap();
    setup.tick().await;
    let sent: Vec<i64> = sqlx::query_scalar("SELECT job_id FROM score_requests")
        .fetch_all(&setup.pool)
        .await
        .unwrap();
    assert_eq!(sent, [theirs]);
}

/// A reporter that sends errors to a local stand-in for GlitchTip.
fn reporter_to(addr: SocketAddr) -> Reporter {
    let dsn = format!("http://abc123@{addr}/errors/2");
    axoflow_backend::reports::start(&ReportingSettings::from_lookup(&|name: &str| {
        (name == "GLITCHTIP_DSN").then(|| dsn.clone())
    }))
}

/// AC15: one `job_scoring` event, with nothing of the call, the account or the job in it.
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_key_and_a_database_failure_are_reported_with_no_detail() {
    for broken_database in [false, true] {
        let setup = setup(if broken_database {
            "scoring report database"
        } else {
            "scoring report key"
        })
        .await;
        pulled(&setup, setup.me.account_id, "secretjob", 1).await;
        let (addr, received) = stand_in();
        let task = Task {
            reporter: reporter_to(addr),
            ..setup.task()
        };
        if broken_database {
            setup
                .run_sql("ALTER TABLE score_batches RENAME TO score_batches_gone")
                .await;
        } else {
            setup.fake.set(|s| {
                s.check = Some(BatchError::Refused(Some("req_invented".to_string())));
            });
        }
        task.tick().await;
        let request = next(&received);
        assert_eq!(event(&request)["transaction"], "job_scoring");
        for absent in [
            "req_invented",
            "owner@example.com",
            LOGIN,
            "secretjob",
            "Acme",
            "example.com/",
            "score_batches",
            "Builds services",
        ] {
            assert!(!request.contains(absent), "{absent}: {request}");
        }
        nothing_more(&received);
    }
}

/// The other failures the spec reports as `job_scoring`: a refused create call, a batch that could not be read, and a
/// lost one. One event each.
#[tokio::test(flavor = "multi_thread")]
async fn a_refused_batch_an_unread_one_and_a_lost_one_are_each_reported() {
    let setup = setup("scoring report batch").await;
    pulled(&setup, setup.me.account_id, "one", 1).await;
    let (addr, received) = stand_in();
    let task = || Task {
        scoring: Scoring::new(true),
        reporter: reporter_to(addr),
        ..setup.task()
    };
    let one_event = || {
        assert_eq!(event(&next(&received))["transaction"], "job_scoring");
        nothing_more(&received);
    };

    setup
        .fake
        .set(|s| s.create = Some(BatchError::Refused(None)));
    task().tick().await;
    one_event();

    setup.fake.set(|s| {
        s.create = None;
        s.state = Some(BatchError::Unclear(None));
    });
    // Sends the batch, which reports nothing, and then cannot read it.
    task().tick().await;
    nothing_more(&received);
    task().tick().await;
    one_event();

    // Lost after five minutes with no API ID. The next batch is made and reports nothing.
    setup.fake.set(|s| s.state = None);
    setup
        .run_sql(
            "UPDATE score_batches SET state = 'sending', api_id = NULL, sent_at_ms = NULL, \
             created_at_ms = created_at_ms - 300000 WHERE state = 'sent'",
        )
        .await;
    task().tick().await;
    one_event();
}

#[test]
fn scoring_is_on_only_with_a_key_and_the_pull() {
    let key = Some("sk-ant-invented-never-real");
    assert!(scorer_for(key, true).is_some());
    assert!(scorer_for(key, false).is_none());
    assert!(scorer_for(None, true).is_none());
}

/// A stop while a create call is under way lets it finish, and the batch is stored as sent.
#[tokio::test(flavor = "multi_thread")]
async fn a_stop_lets_the_create_call_under_way_finish() {
    let setup = setup("scoring stop create").await;
    pulled(&setup, setup.me.account_id, "one", 1).await;
    let gate = Arc::new(Notify::new());
    setup.fake.set(|s| s.gate = Some(Arc::clone(&gate)));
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
    for _ in 0..1000 {
        if !setup.fake.batches().is_empty() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert_eq!(setup.fake.batches().len(), 1);
    stop.send(true).unwrap();
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!task.is_finished(), "the call is left to finish");
    gate.notify_one();
    tokio::time::timeout(Duration::from_secs(10), task)
        .await
        .expect("the task ends")
        .unwrap();
    let state: String = sqlx::query_scalar("SELECT state FROM score_batches")
        .fetch_one(&setup.pool)
        .await
        .unwrap();
    assert_eq!(state, "sent");
}

/// The server waits for the task for what is left of the grace, and no longer.
#[tokio::test]
async fn the_server_gives_the_scoring_task_what_is_left_of_the_grace() {
    let finished = Arc::new(Mutex::new(false));
    let done = Arc::clone(&finished);
    let task = tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(100)).await;
        *done.lock().unwrap() = true;
    });
    let now = Some(tokio::time::Instant::now());
    finish_scoring(task, now, Duration::from_secs(10)).await;
    assert!(
        *finished.lock().unwrap(),
        "a call within the grace finishes"
    );

    let task = tokio::spawn(std::future::pending::<()>());
    let ended = task.abort_handle();
    let long_ago = Some(tokio::time::Instant::now());
    tokio::time::timeout(
        Duration::from_secs(10),
        finish_scoring(task, long_ago, Duration::from_millis(50)),
    )
    .await
    .expect("a call past the grace is not waited for");
    for _ in 0..100 {
        if ended.is_finished() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    assert!(ended.is_finished());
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

/// ADR-0059: a new score sends the whole list to a page that holds the old one.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_score_changes_the_lists_tag() {
    let setup = setup("scoring tag").await;
    let id = pulled(&setup, setup.me.account_id, "one", 1).await;
    let addr = serve(&setup).await;
    let (_, head, _) = exchange(addr, "GET", "/api/jobs", &OWNER_HEADERS, "").await;
    let held = head
        .lines()
        .find_map(|line| line.strip_prefix("etag: "))
        .unwrap()
        .replacen("w/", "W/", 1);

    setup.score().await;
    let mut headers = OWNER_HEADERS.to_vec();
    headers.push(("If-None-Match", &held));
    let (status, body) = http(addr, "GET", "/api/jobs", &headers, "").await;
    assert_eq!(status, 200, "{body}");
    let list: Value = serde_json::from_str(&body).unwrap();
    assert_eq!(job(&list, id)["score"], 4.6);
}
