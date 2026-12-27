//! Helpers for the database tests. Each test gets its own database on the throwaway server that
//! `scripts/with-test-db.mjs` starts, and drops nothing that another test uses.
#![allow(
    dead_code,
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test helper panics with a message when the test database is missing or wrong; the test then fails"
)]

use std::net::IpAddr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use axoflow_db::{NewJob, Owner, Posting, Store, StoredFile};
use axoflow_pipeline::Salary;
use axoflow_pipeline::stage::{Action, Actor, Stage, Step, Stored};
use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions};

static COUNTER: AtomicU64 = AtomicU64::new(0);

/// The address of the throwaway server: `AXOFLOW_TEST_DATABASE_URL`, and nothing else from the environment. It must
/// be on loopback. Without it the tests fail and name the script, so they never pass without a database.
pub fn server_options() -> PgConnectOptions {
    #[expect(
        clippy::disallowed_methods,
        reason = "the tests read the throwaway server's address from AXOFLOW_TEST_DATABASE_URL, and no other variable"
    )]
    let url = std::env::var("AXOFLOW_TEST_DATABASE_URL").unwrap_or_else(|_| {
        panic!(
            "AXOFLOW_TEST_DATABASE_URL is not set. Run the database tests through `node scripts/with-test-db.mjs -- cargo test --workspace --locked`"
        )
    });
    match ensure_loopback(&url) {
        Ok(options) => options,
        Err(message) => panic!("{message}"),
    }
}

/// The options for a test server URL, if it reaches loopback only. `Store::connect_options` checks the URL's shape,
/// and the host it names must then be a loopback address. The address dialled is that host, so a URL cannot send the
/// tests to another server.
pub fn ensure_loopback(url: &str) -> Result<PgConnectOptions, String> {
    let options = Store::connect_options(url).map_err(|_| {
        "AXOFLOW_TEST_DATABASE_URL must be postgres://user:password@ip-address:port/database, with no parameters".to_string()
    })?;
    loopback_only(options)
}

/// The options with the address they dial set to the loopback host they name. A host that is not loopback is refused.
pub fn loopback_only(options: PgConnectOptions) -> Result<PgConnectOptions, String> {
    let host = options.get_host().to_string();
    let ip = host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
        .ok()
        .filter(IpAddr::is_loopback)
        .ok_or_else(|| format!("the test database must be on loopback, not on {host}"))?;
    // The address dialled is set here from the host that was checked, so no other address the options carry is used.
    Ok(options.hostaddr(ip))
}

/// Drops the databases that earlier test programs left, once for each program. The server keeps its data in memory,
/// which a whole run would otherwise fill. `cargo test` runs one program at a time, and a database that is still in use
/// is not dropped.
async fn drop_finished(admin: &PgPool) {
    static DONE: AtomicBool = AtomicBool::new(false);
    if DONE.swap(true, Ordering::Relaxed) {
        return;
    }
    // Every kind of name holds the program's ID: after `at{version}_` for one of `at_version`, and after `0001_` for
    // the one `migrations.rs` makes by hand.
    let mine = format!("^axoflow_test_((at[0-9]+|0001)_)?{}_", std::process::id());
    let names: Vec<String> = sqlx::query_scalar(
        "SELECT datname::text FROM pg_database WHERE starts_with(datname, 'axoflow_test_') AND datname !~ $1",
    )
    .bind(mine)
    .fetch_all(admin)
    .await
    .unwrap_or_default();
    for name in names {
        let statement = format!("DROP DATABASE IF EXISTS \"{name}\"");
        // One that is in use stays.
        let _ = sqlx::query(sqlx::AssertSqlSafe(statement))
            .execute(admin)
            .await;
    }
}

/// A new, empty database on the server, migrated. Returns the store and the options that reach it.
pub async fn fresh(name_hint: &str) -> (Store, PgConnectOptions) {
    let server = server_options();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let name = format!(
        "axoflow_test_{}_{}_{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed),
        nanos % 1_000_000_000
    );
    let admin = server_pool(server.clone()).await;
    drop_finished(&admin).await;
    let create = format!("CREATE DATABASE \"{name}\"");
    sqlx::query(sqlx::AssertSqlSafe(create))
        .execute(&admin)
        .await
        .unwrap_or_else(|_| panic!("could not create the test database for {name_hint}"));
    admin.close().await;
    let options = server.database(&name);
    let store = Store::connect_with(options.clone())
        .await
        .expect("the test database is reachable");
    store
        .migrate()
        .await
        .expect("the migrations apply to an empty database");
    (store, options)
}

/// A new database with the migrations up to `version` only, and the options that reach it. A test fills it as that
/// version left it, and then migrates.
pub async fn at_version(version: i64) -> PgConnectOptions {
    let server = server_options();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let name = format!(
        "axoflow_test_at{version}_{}_{}_{}",
        std::process::id(),
        COUNTER.fetch_add(1, Ordering::Relaxed),
        nanos % 1_000_000_000
    );
    let admin = server_pool(server.clone()).await;
    sqlx::query(sqlx::AssertSqlSafe(format!("CREATE DATABASE \"{name}\"")))
        .execute(&admin)
        .await
        .expect("the test database is created");
    admin.close().await;
    let options = server.database(&name);
    let pool = server_pool(options.clone()).await;
    axoflow_db::MIGRATOR
        .run_to(version, &pool)
        .await
        .expect("the older migrations apply");
    pool.close().await;
    options
}

/// An invented password hash in the shape the table accepts. No password verifies against it.
pub const NO_PASSWORD: &str = "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

/// Creates an account that is signed in with the session hash given. The first one made takes the unowned rows.
pub async fn account(store: &Store, email: &str, session: [u8; 32]) -> Owner {
    store
        .create_account(email, NO_PASSWORD, true, session)
        .await
        .expect("the account is created")
}

/// The first account of a test.
pub async fn owner(store: &Store) -> Owner {
    account(store, "owner@example.com", [1; 32]).await
}

/// The URL of one test database: the throwaway server's URL with the database that `options` names.
pub fn url_of(options: &PgConnectOptions) -> String {
    #[expect(
        clippy::disallowed_methods,
        reason = "the same variable `server_options` reads, for a test that needs a URL and not options"
    )]
    let server = std::env::var("AXOFLOW_TEST_DATABASE_URL").expect("the test server's URL is set");
    let (base, _) = server.rsplit_once('/').expect("the URL names a database");
    let database = options.get_database().expect("the options name a database");
    format!("{base}/{database}")
}

pub async fn server_pool(options: PgConnectOptions) -> PgPool {
    PgPoolOptions::new()
        .max_connections(2)
        .connect_with(options)
        .await
        .expect("the test server is reachable")
}

pub fn posting(url: &str) -> Posting {
    Posting {
        platform: "greenhouse".into(),
        source: "test".into(),
        requisition_id: None,
        company: Some("Acme".into()),
        company_name: None,
        title: Some("Engineer".into()),
        url: url.into(),
        location: None,
        description: None,
        posted_at: None,
        salary: None,
    }
}

pub fn new_job(url: &str) -> NewJob {
    NewJob {
        posting: posting(url),
        guided: false,
        sent_by_you: false,
        by: Actor::station("scout").unwrap(),
        reason: "found by the feed".into(),
    }
}

pub fn you() -> Actor {
    Actor::You
}

pub fn station(name: &str) -> Actor {
    Actor::station(name).unwrap()
}

pub fn act(step: Step, by: Actor) -> Action {
    Action::new(step, by, "test move")
}

/// A move with the given reason.
pub fn act_with(step: Step, by: Actor, reason: &str) -> Action {
    Action::new(step, by, reason)
}

/// Moves a fresh job from found to awaiting_approval.
pub async fn to_awaiting(store: &Store, url: &str) -> i64 {
    let job = store.add(new_job(url)).await.unwrap();
    store
        .act(job.id, &act(Step::Shortlist, station("scout")))
        .await
        .unwrap();
    store
        .act(job.id, &act(Step::DraftWritten, station("writer")))
        .await
        .unwrap();
    store
        .act(job.id, &act(Step::ReviewPassed, station("reviewer")))
        .await
        .unwrap();
    job.id
}

/// A stored file as the app records one, with an invented name and hash. Each call makes a new one.
pub fn stored_file() -> StoredFile {
    let number = COUNTER.fetch_add(1, Ordering::Relaxed);
    let sha256 = format!("{number:064x}");
    StoredFile {
        key: format!("resumes/{number:032x}-{sha256}"),
        size_bytes: 17,
        sha256,
    }
}

/// A salary for the posting tests.
pub fn salary() -> Salary {
    Salary {
        min: Some(100.0),
        max: Some(120.0),
        currency: Some("USD".into()),
    }
}

/// A stored state that a valid stage uses: the stage-left value it needs, and the mark for a possible submit.
pub fn stored_for(stage: Stage) -> Stored {
    let mut s = Stored {
        stage,
        guided: stage == Stage::WithYou,
        sent_by_you: false,
        left_for_needs_you: None,
        left_for_saved: None,
        left_for_skipped: None,
        maybe_submitted: false,
        review_rounds: 0,
        stopped_by: None,
        overruled: Vec::new(),
        approved: false,
        entered_at: 1_000,
    };
    match stage {
        Stage::NeedsYou => s.left_for_needs_you = Some(Stage::Drafted),
        Stage::Saved => s.left_for_saved = Some(Stage::Drafted),
        Stage::Skipped | Stage::Failed => s.left_for_skipped = Some(Stage::Drafted),
        Stage::Submitting | Stage::WaitingCode | Stage::Submitted | Stage::Confirmed => {
            s.maybe_submitted = true
        }
        _ => {}
    }
    s
}

/// Writes a row straight through SQL, with the values given, so a test can check what the database refuses.
/// Returns the new ID, or the database error.
pub async fn raw_insert(
    pool: &PgPool,
    url: &str,
    stage: &str,
    left_for_skipped: Option<&str>,
    maybe_submitted: bool,
) -> Result<i64, sqlx::Error> {
    raw_insert_with(pool, url, stage, left_for_skipped, maybe_submitted, false).await
}

/// As `raw_insert`, with the approval flag given.
pub async fn raw_insert_with(
    pool: &PgPool,
    url: &str,
    stage: &str,
    left_for_skipped: Option<&str>,
    maybe_submitted: bool,
    approved: bool,
) -> Result<i64, sqlx::Error> {
    let key = axoflow_pipeline::url_key(url);
    sqlx::query_scalar::<_, i64>(
        "WITH p AS (INSERT INTO postings (platform, source, url, url_key) \
         VALUES ('greenhouse', 'test', $1, $2) RETURNING id) \
         INSERT INTO jobs (posting_id, reason, stage, guided, sent_by_you, \
         left_for_skipped, maybe_submitted, review_rounds, approved, entered_at_ms) \
         VALUES ((SELECT id FROM p), 'raw', $3, false, false, $4, $5, 0, $6, 1000) RETURNING id",
    )
    .bind(url.to_string())
    .bind(key)
    .bind(stage.to_string())
    .bind(left_for_skipped.map(str::to_string))
    .bind(maybe_submitted)
    .bind(approved)
    .fetch_one(pool)
    .await
}

/// A posting key from a URL, as the store computes it.
pub fn key_of(url: &str) -> String {
    axoflow_pipeline::url_key(url)
}

/// Claims a ready job, starts it submitting, and lets its lease run out, so the job is `needs_you` marked maybe
/// submitted. Used where a test needs a job that may have been sent, and a station cannot move it while claimed.
pub async fn started_then_lease_ran_out(store: &Store, options: &PgConnectOptions, id: i64) {
    let claim = store.claim_job(id, "test-loop").await.unwrap();
    store
        .start_submitting(id, claim.number, station("filler"), "test start")
        .await
        .unwrap();
    let pool = server_pool(options.clone()).await;
    sqlx::query(
        "UPDATE job_work SET lease_until = clock_timestamp() - interval '1 second' WHERE job_id = $1",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    store.expire_leases().await.unwrap();
}
