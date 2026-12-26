//! A manual timing of `GET /api/jobs` (docs/adr/0059-faster-job-list.md), on 344 invented pulled jobs with about 2 MB of
//! descriptions, most of them scored. It prints the median of each step of `Server-Timing` over 20 requests after a
//! warm-up, and the plan of the score read. Run it as a release build, on the check's server:
//! `node scripts/with-test-db.mjs -- cargo test --release -p axoflow-backend --test list_timing --locked -- --ignored --nocapture`

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::net::SocketAddr;

use axoflow_backend::access::Access;
use axoflow_backend::dashboard::router;
use axoflow_backend::scoring::{Scoring, candidate_of};
use axoflow_backend::settings::Dashboard;
use axoflow_db::{NewScoreRequest, Owner, Reserved, ScoreResult, Store};
use axoflow_pipeline::answers::{Change, Reply};
use axoflow_pipeline::profile::Details;
use axoflow_pipeline::scoring::{Checked, Concern, RequestOutcome};
use axoflow_resume::{ClaudeReader, SCORE_INSTRUCTION_VERSION};
use sqlx::postgres::PgPool;
use support::{SESSION_ACCOUNT, SESSION_COOKIE, fresh, server_pool, sign_in};
use tokio::net::TcpListener;

const LOGIN: &str = "dev@example.com";

const JOBS: u64 = 344;
const SCORED: usize = 300;
/// About 2 MB of descriptions in all.
const DESCRIPTION_BYTES: usize = 6_000;
const WARM_UP: usize = 5;
const TIMED: usize = 20;

const WORDS: [&str; 24] = [
    "Rust",
    "Kafka",
    "services",
    "design",
    "review",
    "team",
    "customers",
    "latency",
    "Postgres",
    "ownership",
    "mentoring",
    "roadmap",
    "incident",
    "on-call",
    "distributed",
    "systems",
    "tooling",
    "compiler",
    "observability",
    "benefits",
    "équipe",
    "remote",
    "years",
    "experience",
];

/// The parts of the score read that work on a whole description, each as that read writes it.
const EXPRESSIONS: [(&str, &str); 4] = [
    ("has text", "coalesce(p.description ~ '\\S', FALSE)"),
    (
        "digest of the text as it is",
        "sha256(convert_to(concat_ws(chr(1), p.title, p.company, p.description), 'UTF8'))",
    ),
    (
        "white space rewritten",
        "regexp_replace(concat_ws(chr(1), p.title, p.company, p.description), '\\s+', ' ', 'g')",
    ),
    (
        "the whole mark",
        "encode(sha256(convert_to(btrim(regexp_replace(concat_ws(chr(1), p.title, p.company, p.description), \
         '\\s+', ' ', 'g')), 'UTF8')), 'hex')",
    ),
];

/// Invented text that differs from job to job, with runs of white space and lines as a posting has them.
fn description(seed: u64) -> String {
    let mut state = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
    let mut text = String::with_capacity(DESCRIPTION_BYTES + 16);
    while text.len() < DESCRIPTION_BYTES {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        let pick = usize::try_from(state % 24).unwrap();
        text.push_str(WORDS[pick]);
        text.push_str(match state % 31 {
            0 => ".\n\n",
            1 => "  ",
            2 => "\n- ",
            _ => " ",
        });
    }
    text
}

async fn save_profile_and_answers(store: &Store, me: &Owner) {
    for (question, value) in [
        ("target_titles", "Engineer"),
        ("target_locations", "Toronto"),
        ("excluded_locations", "Antarctica"),
    ] {
        let change = Change {
            question: question.to_string(),
            country: None,
            from: None,
            to: Some(Reply::Answered {
                values: vec![value.to_string()],
            }),
        };
        store.save_answers(me, vec![change]).await.unwrap();
    }
    let details = Details {
        name: Some("Ada Byron".into()),
        email: Some("ada.byron@example.com".into()),
        phone: Some("+1 512 555 0142".into()),
        summary: Some("Builds services in Rust. ".repeat(10)),
        skills: WORDS.iter().map(|word| word.to_string()).collect(),
        ..Details::default()
    };
    store.save_profile(me, None, None, details).await.unwrap();
}

async fn pulled_jobs(pool: &PgPool, account: i64) {
    for at in 0..JOBS {
        let id: i64 = sqlx::query_scalar(
            "WITH p AS (INSERT INTO postings (platform, source, company, title, location, url, url_key, description, \
             posted_at_ms) VALUES ('greenhouse', 'company board', $1, $2, \
             'Austin, TX · Remote - US · Toronto', $3, $3, $4, \
             (extract(epoch from clock_timestamp()) * 1000)::bigint - $5 * 3600000) RETURNING id), \
             j AS (INSERT INTO jobs (posting_id, account_id, reason, stage, guided, sent_by_you, maybe_submitted, \
             review_rounds, approved, entered_at_ms) SELECT p.id, $6, 'matched', 'found', FALSE, FALSE, FALSE, 0, \
             FALSE, 1000 FROM p RETURNING id) \
             SELECT id FROM j",
        )
        .bind(format!("Company {}", at % 40))
        .bind(format!("Software Engineer {at}"))
        .bind(format!("https://example.com/timing/{at}"))
        .bind(description(at))
        .bind(i64::try_from(at).unwrap())
        .bind(account)
        .fetch_one(pool)
        .await
        .unwrap();
        // The job's work row is made by a trigger, so it is changed in a second statement.
        sqlx::query("UPDATE job_work SET held = TRUE, listed = TRUE WHERE job_id = $1")
            .bind(id)
            .execute(pool)
            .await
            .unwrap();
    }
}

/// Stores a score for the newest `SCORED` jobs, through the calls the scoring task makes.
async fn score(store: &Store, account: i64) {
    let mark = candidate_of(store, account).await.unwrap().unwrap().mark;
    let jobs = store.score_jobs(account, None, false).await.unwrap();
    let requests: Vec<NewScoreRequest> = jobs
        .iter()
        .take(SCORED)
        .map(|job| NewScoreRequest {
            job_id: job.job_id,
            last_request: None,
            candidate_mark: mark.clone(),
            posting_mark: job.posting_mark.clone(),
            instruction_version: SCORE_INSTRUCTION_VERSION,
            reserved_nano: 1,
        })
        .collect();
    for (at, batch) in requests.chunks(50).enumerate() {
        let Reserved::Batch {
            batch_id,
            requests: made,
        } = store.reserve_scores(batch, None).await.unwrap()
        else {
            panic!("the batch was not reserved");
        };
        store
            .score_batch_sent(batch_id, &format!("msgbatch_{at}"))
            .await
            .unwrap();
        let results: Vec<ScoreResult> = made
            .iter()
            .map(|&(request_id, _)| ScoreResult {
                request_id,
                spent_nano: Some(1),
                outcome: RequestOutcome::Scored,
                checked: Some(Checked {
                    score_tenths: 42,
                    fits: vec!["Rust".to_string(), "Postgres".to_string()],
                    gaps: vec!["Kafka".to_string()],
                    concern: Concern::None,
                }),
            })
            .collect();
        store.settle_scores(batch_id, &results).await.unwrap();
    }
}

async fn serve(store: Store) -> SocketAddr {
    let access = Access::new(&Dashboard {
        login: LOGIN.to_string(),
        addr: "127.0.0.1:8131".parse().unwrap(),
        hosts: Vec::new(),
        files: None,
    });
    let app = router(store, None, access, None::<ClaudeReader>, None, true)
        .layer(axum::Extension(Scoring::new(true)));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

/// The `Server-Timing` value and the length of the body of one list request.
async fn list(addr: SocketAddr) -> (String, usize) {
    tokio::task::spawn_blocking(move || {
        let mut response = ureq::get(format!("http://{addr}/api/jobs"))
            .header("Tailscale-User-Login", LOGIN)
            .header("Cookie", SESSION_COOKIE)
            .header(SESSION_ACCOUNT.0, SESSION_ACCOUNT.1)
            .header("Accept-Encoding", "identity")
            .call()
            .unwrap();
        let timing = response.headers()["server-timing"]
            .to_str()
            .unwrap()
            .to_string();
        (timing, response.body_mut().read_to_string().unwrap().len())
    })
    .await
    .unwrap()
}

fn median(mut values: Vec<f64>) -> f64 {
    values.sort_by(f64::total_cmp);
    let middle = values.len() / 2;
    (values[(values.len() - 1) / 2] + values[middle]) / 2.0
}

#[tokio::test(flavor = "multi_thread")]
#[ignore = "a manual timing: run it with --release and --ignored"]
async fn the_time_of_each_step_of_the_list() {
    let (store, options) = fresh("list timing").await;
    let pool = server_pool(options).await;
    let me = sign_in(&store).await;
    save_profile_and_answers(&store, &me).await;
    pulled_jobs(&pool, me.account_id).await;
    score(&store, me.account_id).await;
    sqlx::query("ANALYZE").execute(&pool).await.unwrap();
    let addr = serve(store).await;

    for _ in 0..WARM_UP {
        list(addr).await;
    }
    let mut steps: Vec<(String, Vec<f64>)> = Vec::new();
    let mut body = 0;
    for _ in 0..TIMED {
        let (timing, length) = list(addr).await;
        body = length;
        for step in timing.split(", ") {
            let (name, taken) = step.split_once(";dur=").unwrap();
            let taken: f64 = taken.parse().unwrap();
            match steps.iter_mut().find(|(known, _)| known == name) {
                Some((_, all)) => all.push(taken),
                None => steps.push((name.to_string(), vec![taken])),
            }
        }
    }
    println!("GET /api/jobs, body of {body} bytes, median of {TIMED} requests in ms");
    for (name, all) in steps {
        println!("{name:>10} {:9.3}", median(all));
    }

    let plan = format!(
        "EXPLAIN (ANALYZE, BUFFERS) {}",
        Store::score_jobs_statement(false)
    );
    let lines: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(plan))
        .bind(me.account_id)
        .bind(None::<i64>)
        .fetch_all(&pool)
        .await
        .unwrap();
    println!("\nThe plan of store.score_jobs:\n{}", lines.join("\n"));

    println!("\nThe time of each expression over every posting:");
    for (name, expression) in EXPRESSIONS {
        let plan = format!("EXPLAIN (ANALYZE) SELECT {expression} FROM postings p");
        let lines: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(plan))
            .fetch_all(&pool)
            .await
            .unwrap();
        println!("{name}: {}", lines.last().unwrap());
    }
}
