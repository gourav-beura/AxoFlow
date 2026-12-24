//! Migrations (AC13): an empty database gets the schema, a second run changes nothing, and an applied file that
//! has changed is refused with a typed error.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::Error;
use sqlx::migrate::MigrateError;
use support::{fresh, server_pool};

type HistoryRow = (i64, i64, Option<String>, String, String, String, String);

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
        after, 4,
        "each of the four migration files is recorded once"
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
    use axoflow_db::{MIGRATOR, Store};
    use support::{raw_insert, server_options};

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
    let stored_id = raw_insert(&pool, "https://example.com/existing", "found", None, false)
        .await
        .unwrap();
    sqlx::query(
        "INSERT INTO job_history (job_id, at_ms, from_stage, to_stage, action, who, reason) \
         VALUES ($1, 1000, NULL, 'found', 'added', 'scout', 'found by the feed')",
    )
    .bind(stored_id)
    .execute(&pool)
    .await
    .unwrap();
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

/// Résumé profile AC16: a database at 0002 that holds jobs gets 0003 once, its jobs are unchanged, and they can still be
/// claimed.
#[tokio::test]
async fn a_database_at_0002_keeps_its_jobs_and_gains_the_profile_tables() {
    let (store, options) = fresh("to 0003").await;
    let pool = server_pool(options).await;
    // Back to what 0002 left: 0003 only adds tables, so removing them and its record is that database.
    for statement in [
        "DROP TABLE profile, resumes",
        "DELETE FROM _sqlx_migrations WHERE version = 3",
    ] {
        sqlx::query(statement).execute(&pool).await.unwrap();
    }
    let job = store
        .add(support::new_job("https://example.com/at-0002"))
        .await
        .unwrap();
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
    assert_eq!(
        format!("{:?}", store.job(job.id).await.unwrap()),
        format!("{job:?}")
    );
    assert_eq!(store.profile().await.unwrap(), None);
    assert!(matches!(
        store
            .claim_next(axoflow_pipeline::claim::Queue::Prepare, "loop")
            .await
            .unwrap(),
        axoflow_db::Pickup::Claimed { .. }
    ));
}

/// Application answers AC16: a database at 0003 that holds jobs, a profile and a résumé gets 0004 once, those rows are
/// unchanged, and the jobs can still be claimed.
#[tokio::test]
async fn a_database_at_0003_keeps_its_rows_and_gains_the_answers_table() {
    use axoflow_pipeline::profile::Details;

    let (store, options) = fresh("to 0004").await;
    let pool = server_pool(options).await;
    // Back to what 0003 left: 0004 only adds a table, so removing it and its record is that database.
    for statement in [
        "DROP TABLE application_answers",
        "DELETE FROM _sqlx_migrations WHERE version = 4",
    ] {
        sqlx::query(statement).execute(&pool).await.unwrap();
    }
    let job = store
        .add(support::new_job("https://example.com/at-0003"))
        .await
        .unwrap();
    let resume = store
        .add_resume("cv.pdf", b"%PDF-1.7 invented")
        .await
        .unwrap();
    let details = Details {
        name: Some("Ada Byron".to_string()),
        email: Some("ada@example.com".to_string()),
        ..Details::default()
    };
    let profile = store
        .save_profile(None, Some(resume), details)
        .await
        .unwrap();
    let history_before = history_rows(&pool).await;

    store.migrate().await.unwrap();
    store.migrate().await.unwrap();

    let applied: i64 =
        sqlx::query_scalar("SELECT count(*) FROM _sqlx_migrations WHERE version = 4")
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(applied, 1);
    assert_eq!(history_rows(&pool).await, history_before);
    assert_eq!(store.profile().await.unwrap(), Some(profile));
    let pdf: Vec<u8> = sqlx::query_scalar("SELECT pdf FROM resumes WHERE id = $1")
        .bind(resume)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(pdf, b"%PDF-1.7 invented");
    assert_eq!(
        format!("{:?}", store.job(job.id).await.unwrap()),
        format!("{job:?}")
    );
    assert_eq!(store.answers().await.unwrap(), Vec::new());
    assert!(matches!(
        store
            .claim_next(axoflow_pipeline::claim::Queue::Prepare, "loop")
            .await
            .unwrap(),
        axoflow_db::Pickup::Claimed { .. }
    ));
}
