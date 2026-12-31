//! Migrations (AC13): an empty database gets the schema, a second run changes nothing, and an applied file that
//! has changed is refused with a typed error.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{Error, Store};
use axoflow_pipeline::profile::Details;
use sqlx::migrate::MigrateError;
use support::{at_version, fresh, server_pool};

const PDF: &[u8] = b"%PDF-1.7 invented";

type HistoryRow = (i64, i64, Option<String>, String, String, String, String);

/// A job as versions 0001 to 0006 stored it, with its first history row. Returns its ID.
async fn old_job(pool: &sqlx::PgPool, url: &str) -> i64 {
    let id: i64 = sqlx::query_scalar(
        "INSERT INTO jobs (platform, source, url, url_key, reason, stage, guided, sent_by_you, \
         maybe_submitted, review_rounds, approved, entered_at_ms) \
         VALUES ('greenhouse', 'test', $1, $2, 'raw', 'found', false, false, false, 0, false, 1000) RETURNING id",
    )
    .bind(url.to_string())
    .bind(support::key_of(url))
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO job_history (job_id, at_ms, from_stage, to_stage, action, who, reason) \
         VALUES ($1, 1000, NULL, 'found', 'added', 'scout', 'found by the feed')",
    )
    .bind(id)
    .execute(pool)
    .await
    .unwrap();
    id
}

async fn assert_old_job(store: &Store, id: i64, url: &str) {
    let job = store.job(id).await.unwrap();
    assert_eq!(job.posting.url, url);
    assert_eq!(job.reason, "raw");
    assert_eq!(job.state.stage(), axoflow_pipeline::stage::Stage::Found);
}

/// Every history row, in order, as its stored columns.
async fn history_rows(pool: &sqlx::PgPool) -> Vec<HistoryRow> {
    sqlx::query_as(
        "SELECT job_id, at_ms, from_stage, to_stage, action, who, reason FROM job_history ORDER BY id",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn ac13_migrations_run_twice_and_the_second_run_changes_nothing() {
    let (store, options) = fresh("migrations").await;
    let pool = server_pool(options).await;
    let tables: i64 = sqlx::query_scalar(
        "SELECT count(*) FROM information_schema.tables WHERE table_schema = 'public' AND table_name IN ('jobs', 'job_history')",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(tables, 2, "both tables exist after the first run");

    let before: i64 = sqlx::query_scalar("SELECT count(*) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    store.migrate().await.unwrap();
    let after: i64 = sqlx::query_scalar("SELECT count(*) FROM _sqlx_migrations")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(before, after, "the second run applies nothing new");
    assert_eq!(
        after, 12,
        "each of the twelve migration files is recorded once"
    );
}

#[tokio::test]
async fn ac13_an_applied_migration_whose_checksum_differs_fails_with_a_typed_error() {
    let (store, options) = fresh("checksum").await;
    let pool = server_pool(options).await;
    sqlx::query("UPDATE _sqlx_migrations SET checksum = '\\x00'::bytea WHERE version = 1")
        .execute(&pool)
        .await
        .unwrap();
    match store.migrate().await {
        Err(Error::Migration(MigrateError::VersionMismatch(1))) => {}
        other => panic!("expected a checksum mismatch for migration 1, got {other:?}"),
    }
}

/// AC17: a database at migration 0001 that holds jobs gets 0002 without changing them, and those jobs can be claimed.
#[tokio::test]
async fn ac17_a_database_at_0001_keeps_its_jobs_and_gains_the_work_rows() {
    use axoflow_db::MIGRATOR;
    use support::server_options;

    let server = server_options();
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let name = format!(
        "axoflow_test_0001_{}_{}",
        std::process::id(),
        nanos % 1_000_000_000
    );
    let admin = server_pool(server.clone()).await;
    sqlx::query(sqlx::AssertSqlSafe(format!("CREATE DATABASE \"{name}\"")))
        .execute(&admin)
        .await
        .unwrap();
    admin.close().await;
    let options = server.database(&name);
    let pool = server_pool(options.clone()).await;

    // The database as 0001 left it: the schema, the history table of the first migration, and a stored job.
    sqlx::raw_sql(sqlx::AssertSqlSafe(include_str!(
        "../migrations/0001_jobs.sql"
    )))
    .execute(&pool)
    .await
    .unwrap();
    sqlx::raw_sql(
        "CREATE TABLE _sqlx_migrations (version BIGINT PRIMARY KEY, description TEXT NOT NULL, \
         installed_on TIMESTAMPTZ NOT NULL DEFAULT now(), success BOOLEAN NOT NULL, checksum BYTEA NOT NULL, \
         execution_time BIGINT NOT NULL)",
    )
    .execute(&pool)
    .await
    .unwrap();
    let first = MIGRATOR.iter().find(|m| m.version == 1).unwrap();
    sqlx::query(
        "INSERT INTO _sqlx_migrations (version, description, success, checksum, execution_time) \
         VALUES (1, $1, true, $2, 0)",
    )
    .bind(first.description.to_string())
    .bind(first.checksum.to_vec())
    .execute(&pool)
    .await
    .unwrap();
    let stored_id = old_job(&pool, "https://example.com/existing").await;
    let history_before = history_rows(&pool).await;
    assert_eq!(history_before.len(), 1);

    let store = Store::connect_with(options.clone()).await.unwrap();
    store.migrate().await.unwrap();

    assert_eq!(
        history_rows(&pool).await,
        history_before,
        "the history is unchanged by 0002"
    );
    let job = store.job(stored_id).await.unwrap();
    assert_eq!(job.state.stage(), axoflow_pipeline::stage::Stage::Found);
    assert_eq!(job.reason, "raw");
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1, "no job was added or lost");
    let work: i64 = sqlx::query_scalar("SELECT count(*) FROM job_work WHERE job_id = $1")
        .bind(stored_id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(work, 1, "the stored job has its work row");
    assert!(matches!(
        store
            .claim_next(axoflow_pipeline::claim::Queue::Prepare, "loop")
            .await
            .unwrap(),
        axoflow_db::Pickup::Claimed { .. }
    ));
}

/// Résumé profile AC16: a database at 0002 that holds jobs gets the later migrations once, its jobs are unchanged, and
/// they can still be claimed.
#[tokio::test]
async fn a_database_at_0002_keeps_its_jobs_and_gains_the_profile_tables() {
    let options = at_version(2).await;
    let pool = server_pool(options.clone()).await;
    let store = Store::connect_with(options).await.unwrap();
    let id = old_job(&pool, "https://example.com/at-0002").await;
    let history_before = history_rows(&pool).await;

    store.migrate().await.unwrap();
    store.migrate().await.unwrap();

    let applied: i64 =
        sqlx::query_scalar("SELECT count(*) FROM _sqlx_migrations WHERE version = 3")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(applied, 1);
    assert_eq!(history_rows(&pool).await, history_before);
    assert_old_job(&store, id, "https://example.com/at-0002").await;
    let me = support::owner(&store).await;
    assert_eq!(store.profile(me.account_id).await.unwrap(), None);
    assert!(matches!(
        store
            .claim_next(axoflow_pipeline::claim::Queue::Prepare, "loop")
            .await
            .unwrap(),
        axoflow_db::Pickup::Claimed { .. }
    ));
}

/// Rows as version 0004 stored them: one profile with its résumé, and one answer, none with an owner.
async fn rows_at_0004(pool: &sqlx::PgPool) -> i64 {
    let details = serde_json::to_string(&Details {
        name: Some("Ada Byron".to_string()),
        email: Some("ada@example.com".to_string()),
        ..Details::default()
    })
    .unwrap();
    let resume: i64 = sqlx::query_scalar(
        "INSERT INTO resumes (file_name, pdf, uploaded_at_ms) VALUES ('cv.pdf', $1, 1000) RETURNING id",
    )
    .bind(PDF.to_vec())
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO profile (id, version, details, resume_id, saved_at_ms) VALUES (1, 3, $1::jsonb, $2, 2000)",
    )
    .bind(details)
    .bind(resume)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "INSERT INTO application_answers (question, state, answer, saved_at_ms) \
         VALUES ('relocate', 'answered', '{yes}', 3000)",
    )
    .execute(pool)
    .await
    .unwrap();
    resume
}

/// Application answers AC16 and accounts AC1: a database at 0004 that holds jobs, a profile, a résumé and answers gets
/// 0005 once. Nothing is rewritten, the rows have no owner, and the first account claims them.
#[tokio::test]
async fn a_database_at_0004_keeps_its_rows_and_the_first_account_claims_them() {
    let options = at_version(4).await;
    let pool = server_pool(options.clone()).await;
    let store = Store::connect_with(options).await.unwrap();
    let id = old_job(&pool, "https://example.com/at-0004").await;
    let resume = rows_at_0004(&pool).await;
    let history_before = history_rows(&pool).await;

    store.migrate().await.unwrap();
    store.migrate().await.unwrap();

    let applied: i64 =
        sqlx::query_scalar("SELECT count(*) FROM _sqlx_migrations WHERE version = 5")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(applied, 1);
    let owned: i64 = sqlx::query_scalar(
        "SELECT count(account_id) FROM profile UNION ALL SELECT count(account_id) FROM resumes \
         UNION ALL SELECT count(account_id) FROM application_answers ORDER BY 1 DESC LIMIT 1",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(owned, 0, "no row has an owner before the first account");

    let me = support::owner(&store).await;
    let profile = store.profile(me.account_id).await.unwrap().unwrap();
    assert_eq!((profile.version, profile.saved_at_ms), (3, 2000));
    assert_eq!(profile.details.name.as_deref(), Some("Ada Byron"));
    assert_eq!(profile.resume.unwrap().file_name, "cv.pdf");
    let answers = store.answers(me.account_id).await.unwrap();
    assert_eq!(answers.len(), 1);
    assert_eq!(answers[0].saved_at_ms, 3000);
    let pdf: Vec<u8> = sqlx::query_scalar("SELECT pdf FROM resumes WHERE id = $1")
        .bind(resume)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(pdf, PDF);
    assert_eq!(history_rows(&pool).await, history_before);
    assert_old_job(&store, id, "https://example.com/at-0004").await;
    assert!(matches!(
        store
            .claim_next(axoflow_pipeline::claim::Queue::Prepare, "loop")
            .await
            .unwrap(),
        axoflow_db::Pickup::Claimed { .. }
    ));
}

/// Résumé files AC4: 0006 rewrites no row, and a row holds its PDF or a named file, never both and never neither.
#[tokio::test]
async fn a_database_at_0005_keeps_every_pdf_and_gains_the_file_columns() {
    let options = at_version(5).await;
    let pool = server_pool(options.clone()).await;
    let store = Store::connect_with(options).await.unwrap();
    // Written by hand: a sign-up of this version would also claim jobs, which have no owner column yet.
    let me: i64 = sqlx::query_scalar(
        "INSERT INTO accounts (email, password_hash, is_first, created_at_ms) \
         VALUES ('owner@example.com', $1, TRUE, 1000) RETURNING id",
    )
    .bind(support::NO_PASSWORD)
    .fetch_one(&pool)
    .await
    .unwrap();
    for (name, account) in [("owned.pdf", Some(me)), ("unclaimed.pdf", None)] {
        sqlx::query(
            "INSERT INTO resumes (file_name, pdf, uploaded_at_ms, account_id) VALUES ($1, $2, 1000, $3)",
        )
        .bind(name)
        .bind(PDF.to_vec())
        .bind(account)
        .execute(&pool)
        .await
        .unwrap();
    }

    store.migrate().await.unwrap();
    store.migrate().await.unwrap();

    let kept: Vec<Vec<u8>> = sqlx::query_scalar("SELECT pdf FROM resumes ORDER BY id")
        .fetch_all(&pool)
        .await
        .unwrap();
    assert_eq!(kept, vec![PDF.to_vec(), PDF.to_vec()]);
    assert_eq!(store.unmoved_resumes().await.unwrap().len(), 2);

    let file = support::stored_file();
    let other = support::stored_file();
    for (change, key, sha) in [
        ("both places", file.key.as_str(), file.sha256.as_str()),
        (
            "a key that names another hash",
            file.key.as_str(),
            other.sha256.as_str(),
        ),
        ("a key of another shape", "resumes/x", file.sha256.as_str()),
    ] {
        let clear = if change == "both places" {
            "pdf"
        } else {
            "NULL"
        };
        let refused = sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE resumes SET pdf = {clear}, storage_key = $1, size_bytes = 1, sha256 = $2"
        )))
        .bind(key)
        .bind(sha)
        .execute(&pool)
        .await;
        assert!(refused.is_err(), "{change}");
    }
    for statement in [
        "UPDATE resumes SET pdf = NULL",
        "UPDATE resumes SET pdf = NULL, size_bytes = 1",
    ] {
        assert!(
            sqlx::query(statement).execute(&pool).await.is_err(),
            "{statement}"
        );
    }
}

/// Every value of every job as version 0006 stored it: the posting columns, the job's own, its work row and history.
async fn everything_at_0006(pool: &sqlx::PgPool, postings_apart: bool) -> Vec<String> {
    let posting = if postings_apart {
        "JOIN postings p ON p.id = j.posting_id"
    } else {
        "CROSS JOIN LATERAL (SELECT j.*) p"
    };
    let jobs = format!(
        "SELECT ROW(j.id, p.platform, p.source, p.requisition_id, p.company, p.title, p.url, p.url_key, p.location, \
         p.description, p.posted_at_ms, p.salary_min, p.salary_max, p.salary_currency, p.found_at, j.reason, j.stage, \
         j.guided, j.sent_by_you, j.left_for_needs_you, j.left_for_saved, j.left_for_skipped, j.maybe_submitted, \
         j.review_rounds, j.stopped_by, j.overruled, j.approved, j.entered_at_ms, j.found_at, j.updated_at, \
         w.paused, w.claim_number, w.claimed_by, w.lease_until, w.expiries)::text \
         FROM jobs j {posting} JOIN job_work w ON w.job_id = j.id ORDER BY j.id"
    );
    let mut all: Vec<String> = sqlx::query_scalar(sqlx::AssertSqlSafe(jobs))
        .fetch_all(pool)
        .await
        .unwrap();
    all.extend(
        history_rows(pool)
            .await
            .iter()
            .map(|row| format!("{row:?}")),
    );
    all
}

/// Jobs in several stages as version 0006 held them, each with the history that led there. The first has every
/// posting column filled and is claimed. Returns each job's ID with its stage.
async fn full_jobs_at_0006(pool: &sqlx::PgPool) -> Vec<(i64, &'static str)> {
    let first = old_job(pool, "https://example.com/full").await;
    sqlx::query(
        "UPDATE jobs SET requisition_id = 'R-1', company = 'Acme', title = 'Engineer', location = 'Remote', \
         description = 'Line one\nline two', posted_at_ms = 1700000000000, salary_min = 100000.5, \
         salary_max = 120000, salary_currency = 'USD' WHERE id = $1",
    )
    .bind(first)
    .execute(pool)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE job_work SET paused = true, claim_number = 3, claimed_by = 'loop', \
         lease_until = clock_timestamp() + interval '1 hour', expiries = 1 WHERE job_id = $1",
    )
    .bind(first)
    .execute(pool)
    .await
    .unwrap();
    let mut jobs = vec![(first, "found")];
    // Each later job: the stage it is in, the stage-left values that stage needs, and the moves that led there.
    let prepared = [
        ("shortlisted", "found", "shortlist", "scout"),
        ("drafted", "shortlisted", "draft_written", "writer"),
    ];
    for (name, stage, state, moves) in [
        (
            "awaiting",
            "awaiting_approval",
            "review_rounds = 1",
            vec![
                prepared[0],
                prepared[1],
                ("shortlisted", "drafted", "review_failed", "reviewer"),
                prepared[1],
                ("awaiting_approval", "drafted", "review_passed", "reviewer"),
            ],
        ),
        (
            "needs-you",
            "needs_you",
            "left_for_needs_you = 'drafted'",
            vec![
                prepared[0],
                prepared[1],
                ("needs_you", "drafted", "needs_you", "reviewer"),
            ],
        ),
        (
            "saved",
            "saved",
            "left_for_saved = 'shortlisted'",
            vec![prepared[0], ("saved", "shortlisted", "save", "you")],
        ),
        (
            "skipped",
            "skipped",
            "left_for_skipped = 'found', stopped_by = 'title'",
            vec![("skipped", "found", "skip", "scout")],
        ),
    ] {
        let id = old_job(pool, &format!("https://example.com/{name}")).await;
        let moved = format!(
            "UPDATE jobs SET stage = $2, entered_at_ms = $3, reason = 'moved', {state} WHERE id = $1"
        );
        sqlx::query(sqlx::AssertSqlSafe(moved))
            .bind(id)
            .bind(stage.to_string())
            .bind(1_000 + 1_000 * moves.len() as i64)
            .execute(pool)
            .await
            .unwrap();
        for (step, (to, from, action, who)) in moves.into_iter().enumerate() {
            sqlx::query(
                "INSERT INTO job_history (job_id, at_ms, from_stage, to_stage, action, who, reason) \
                 VALUES ($1, $2, $3, $4, $5, $6, 'moved')",
            )
            .bind(id)
            .bind(2_000 + 1_000 * step as i64)
            .bind(from.to_string())
            .bind(to.to_string())
            .bind(action.to_string())
            .bind(who.to_string())
            .execute(pool)
            .await
            .unwrap();
        }
        jobs.push((id, stage));
    }
    jobs
}

/// Job ingest AC1: 0007 keeps every job's ID, posting values, stage state, history, work row and claim, and gives the
/// jobs to the first account.
#[tokio::test]
async fn a_database_at_0006_moves_its_postings_and_keeps_every_value() {
    let options = at_version(6).await;
    let pool = server_pool(options.clone()).await;
    let store = Store::connect_with(options).await.unwrap();
    let me: i64 = sqlx::query_scalar(
        "INSERT INTO accounts (email, password_hash, is_first, created_at_ms) VALUES ('owner@example.com', $1, true, 1) \
         RETURNING id",
    )
    .bind(support::NO_PASSWORD.to_string())
    .fetch_one(&pool)
    .await
    .unwrap();
    let jobs = full_jobs_at_0006(&pool).await;
    let before = everything_at_0006(&pool, false).await;
    // Five jobs, in five stages, with 16 history rows between them.
    assert_eq!(before.len(), 5 + 16);

    store.migrate().await.unwrap();
    store.migrate().await.unwrap();

    assert_eq!(everything_at_0006(&pool, true).await, before);
    let owners: Vec<(i64, Option<i64>, bool, bool)> = sqlx::query_as(
        "SELECT j.id, j.account_id, w.held, w.listed FROM jobs j JOIN job_work w ON w.job_id = j.id ORDER BY j.id",
    )
    .fetch_all(&pool)
    .await
    .unwrap();
    let expected: Vec<(i64, Option<i64>, bool, bool)> = jobs
        .iter()
        .map(|(id, _)| (*id, Some(me), false, true))
        .collect();
    assert_eq!(owners, expected);
    // Each job is still one the stage rules accept, in the stage it was in.
    let listing = store.list_jobs(me).await.unwrap();
    assert_eq!(listing.unreadable, Vec::<i64>::new());
    assert_eq!(listing.jobs.len(), jobs.len());
    for (id, stage) in &jobs {
        let job = store.job(*id).await.unwrap();
        assert_eq!(job.state.stage().as_str(), *stage, "job {id}");
    }
}

/// Job ingest AC1: with no account the jobs have no owner, and the first sign-up claims them.
#[tokio::test]
async fn a_database_at_0006_with_no_account_leaves_the_jobs_for_the_first_sign_up() {
    let options = at_version(6).await;
    let pool = server_pool(options.clone()).await;
    let store = Store::connect_with(options).await.unwrap();
    full_jobs_at_0006(&pool).await;

    store.migrate().await.unwrap();

    let owned: i64 = sqlx::query_scalar("SELECT count(account_id) FROM jobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(owned, 0);
    let me = support::owner(&store).await;
    assert_eq!(store.list_jobs(me.account_id).await.unwrap().jobs.len(), 5);
    let other = support::account(&store, "second@example.com", [2; 32]).await;
    assert!(
        store
            .list_jobs(other.account_id)
            .await
            .unwrap()
            .jobs
            .is_empty()
    );
}

/// Job ingest AC1: a copy that does not match raises an error and leaves the database at 0006.
#[tokio::test]
async fn a_copy_that_does_not_match_changes_nothing() {
    let options = at_version(6).await;
    let pool = server_pool(options.clone()).await;
    let store = Store::connect_with(options).await.unwrap();
    full_jobs_at_0006(&pool).await;
    let before = everything_at_0006(&pool, false).await;
    // As `postings` is created, a trigger is put on it that alters one value of each row copied into it.
    sqlx::raw_sql(
        "CREATE FUNCTION alter_copy() RETURNS trigger LANGUAGE plpgsql AS \
         $$ BEGIN NEW.title := 'changed'; RETURN NEW; END $$; \
         CREATE FUNCTION watch_postings() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN \
         IF EXISTS (SELECT 1 FROM pg_event_trigger_ddl_commands() WHERE object_identity = 'public.postings') THEN \
         CREATE TRIGGER alter_copy BEFORE INSERT ON postings FOR EACH ROW EXECUTE FUNCTION alter_copy(); END IF; END $$; \
         CREATE EVENT TRIGGER watch_postings ON ddl_command_end WHEN TAG IN ('CREATE TABLE') \
         EXECUTE FUNCTION watch_postings()",
    )
    .execute(&pool)
    .await
    .unwrap();

    let error = store.migrate().await.unwrap_err();

    assert!(format!("{error:?}").contains("does not match"), "{error:?}");
    assert_eq!(everything_at_0006(&pool, false).await, before);
    let applied: i64 =
        sqlx::query_scalar("SELECT max(version) FROM _sqlx_migrations WHERE success")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(applied, 6);
}

/// Match scores: 0008 only adds. A database at 0007 keeps its job, gains three empty tables and allows one open batch.
#[tokio::test]
async fn a_database_at_0007_keeps_its_jobs_and_gains_the_score_tables() {
    let options = at_version(7).await;
    let pool = server_pool(options.clone()).await;
    let url = "https://example.com/at-0007";
    let id = support::raw_insert(&pool, url, "found", None, false)
        .await
        .unwrap();
    let store = Store::connect_with(options).await.unwrap();
    store.migrate().await.unwrap();
    assert_eq!(store.job(id).await.unwrap().posting.url, url);
    for table in ["score_days", "score_batches", "score_requests"] {
        let rows: i64 =
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(rows, 0, "{table}");
    }
    sqlx::query("INSERT INTO score_days (day, committed_nano) VALUES ('2026-01-01', 0)")
        .execute(&pool)
        .await
        .unwrap();
    let open = "INSERT INTO score_batches (day, state, request_count, reserved_nano, created_at_ms) \
                VALUES ('2026-01-01', 'sending', 1, 0, 0)";
    sqlx::query(open).execute(&pool).await.unwrap();
    assert!(
        sqlx::query(open).execute(&pool).await.is_err(),
        "a second open batch"
    );
}

/// Letters: 0009 only adds. A database at 0008 keeps its job, which is not released, and gains three empty tables.
#[tokio::test]
async fn a_database_at_0008_keeps_its_jobs_unreleased_and_gains_the_letter_tables() {
    let options = at_version(8).await;
    let pool = server_pool(options.clone()).await;
    let url = "https://example.com/at-0008";
    let id = support::raw_insert(&pool, url, "shortlisted", None, false)
        .await
        .unwrap();
    let store = Store::connect_with(options).await.unwrap();
    store.migrate().await.unwrap();
    assert_eq!(store.job(id).await.unwrap().posting.url, url);
    let released: bool =
        sqlx::query_scalar("SELECT released_for_writing FROM job_work WHERE job_id = $1")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert!(!released);
    for table in ["letters", "writing_days", "writing_calls"] {
        let rows: i64 =
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(rows, 0, "{table}");
    }
    assert!(
        sqlx::query(
            "INSERT INTO writing_days (day, committed_nano) VALUES ('2026-01-01', 3000000001)"
        )
        .execute(&pool)
        .await
        .is_err()
    );
}

/// Form calls: 0010 only adds. A database at 0009 keeps its job and its writing day, and gains one empty table.
#[tokio::test]
async fn a_database_at_0009_keeps_its_rows_and_gains_the_form_calls() {
    let options = at_version(9).await;
    let pool = server_pool(options.clone()).await;
    let url = "https://example.com/at-0009";
    let id = support::raw_insert(&pool, url, "shortlisted", None, false)
        .await
        .unwrap();
    sqlx::query("INSERT INTO writing_days (day, committed_nano) VALUES ('2026-01-01', 7)")
        .execute(&pool)
        .await
        .unwrap();
    let store = Store::connect_with(options).await.unwrap();
    store.migrate().await.unwrap();
    assert_eq!(store.job(id).await.unwrap().posting.url, url);
    let committed: i64 = sqlx::query_scalar("SELECT committed_nano FROM writing_days")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(committed, 7);
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM form_calls")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows, 0);
}

/// Take-over: 0011 only adds two empty columns. A database at 0010 keeps its job and no job counts as taken over.
#[tokio::test]
async fn a_database_at_0010_keeps_its_rows_and_no_job_is_taken_over() {
    let options = at_version(10).await;
    let pool = server_pool(options.clone()).await;
    let url = "https://example.com/at-0010";
    let id = support::raw_insert(&pool, url, "shortlisted", None, false)
        .await
        .unwrap();
    let store = Store::connect_with(options).await.unwrap();
    store.migrate().await.unwrap();
    assert_eq!(store.job(id).await.unwrap().posting.url, url);
    let (state, at): (Option<String>, Option<i64>) =
        sqlx::query_as("SELECT take_over, taken_over_at_ms FROM job_work WHERE job_id = $1")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!((state, at), (None, None));
    // A state without its time, or an unknown state, is refused.
    for bad in [
        "UPDATE job_work SET take_over = 'open' WHERE job_id = $1",
        "UPDATE job_work SET take_over = 'sent', taken_over_at_ms = 1 WHERE job_id = $1",
    ] {
        assert!(
            sqlx::query(bad).bind(id).execute(&pool).await.is_err(),
            "{bad}"
        );
    }
}

/// Delegated submit: 0012 only adds `accounts.delegated_submit`, default off.
#[tokio::test]
async fn a_database_at_0011_keeps_its_rows_and_accounts_start_off() {
    let options = at_version(11).await;
    let pool = server_pool(options.clone()).await;
    let url = "https://example.com/at-0011";
    let id = support::raw_insert(&pool, url, "shortlisted", None, false)
        .await
        .unwrap();
    let store = Store::connect_with(options).await.unwrap();
    store.migrate().await.unwrap();
    assert_eq!(store.job(id).await.unwrap().posting.url, url);
    let me = support::owner(&store).await;
    assert_eq!(store.delegated_submit(&me).await.unwrap(), "off");
    assert!(
        sqlx::query("UPDATE accounts SET delegated_submit = 'maybe' WHERE id = $1")
            .bind(me.account_id)
            .execute(&pool)
            .await
            .is_err()
    );
}
