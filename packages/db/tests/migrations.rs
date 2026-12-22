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
    assert_eq!(after, 1, "the one migration file is recorded once");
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
