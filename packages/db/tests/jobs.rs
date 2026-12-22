//! Adding and reading jobs: the same job twice (AC12), the stage names stored and read back (AC15), the checks on
//! a posting before it is saved, and a database that cannot be reached.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{Error, InvalidJob, NewJob, Store, StoredProblem};
use axoflow_pipeline::stage::{Stage, StateError, Stored};
use sqlx::postgres::PgConnectOptions;
use std::str::FromStr;
use support::{fresh, new_job, raw_insert, server_pool, stored_for};

#[tokio::test]
async fn ac12_the_same_url_twice_returns_the_job_on_record_and_adds_no_row() {
    let (store, options) = fresh("ac12 url").await;
    let first = store
        .add(new_job(
            "https://boards.greenhouse.io/acme/jobs/1?gh_src=feed",
        ))
        .await
        .unwrap();
    let again = store
        .add(new_job(
            "https://job-boards.greenhouse.io/acme/jobs/1/apply",
        ))
        .await
        .unwrap();
    assert_eq!(first.id, again.id, "the same posting key is the same job");
    assert_eq!(again.state.stage(), Stage::Found);

    let pool = server_pool(options).await;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn ac12_the_same_platform_company_and_requisition_id_returns_the_job_on_record() {
    let (store, options) = fresh("ac12 requisition").await;
    let mut first = new_job("https://example.com/a");
    first.posting.requisition_id = Some("R-100".into());
    let first = store.add(first).await.unwrap();

    let mut same = new_job("https://example.com/completely-different");
    same.posting.requisition_id = Some("R-100".into());
    same.posting.company = Some("ACME".into());
    let again = store.add(same).await.unwrap();
    assert_eq!(first.id, again.id, "company is compared ignoring case");

    let pool = server_pool(options).await;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn ac12_two_adds_at_once_give_one_job() {
    let (store, options) = fresh("ac12 race").await;
    let a = store.add(new_job("https://example.com/race?utm_source=x"));
    let b = store.add(new_job("https://example.com/race"));
    let (a, b) = tokio::join!(a, b);
    let (a, b) = (a.unwrap(), b.unwrap());
    assert_eq!(a.id, b.id);

    let pool = server_pool(options).await;
    let count: i64 = sqlx::query_scalar("SELECT count(*) FROM jobs")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 1);
}

#[tokio::test]
async fn edge_when_two_unique_keys_match_two_jobs_the_posting_key_decides() {
    let (store, _options) = fresh("edge two keys").await;
    let mut a = new_job("https://example.com/a");
    a.posting.requisition_id = Some("R-1".into());
    let a = store.add(a).await.unwrap();

    let mut b = new_job("https://example.com/b");
    b.posting.company = Some("Beta".into());
    b.posting.requisition_id = Some("R-2".into());
    let b = store.add(b).await.unwrap();
    assert_ne!(a.id, b.id);

    // Same posting key as `a`, but the requisition ID and company of `b`.
    let mut c = new_job("https://example.com/a");
    c.posting.company = Some("Beta".into());
    c.posting.requisition_id = Some("R-2".into());
    let found = store.add(c).await.unwrap();
    assert_eq!(found.id, a.id);
}

#[tokio::test]
async fn ac15_every_stage_can_be_stored_and_read_back() {
    let (store, options) = fresh("ac15").await;
    let pool = server_pool(options).await;
    for (index, stage) in Stage::ALL.into_iter().enumerate() {
        let url = format!("https://example.com/stage/{index}");
        let stored: Stored = stored_for(stage);
        let id = sqlx::query_scalar::<_, i64>(
            "INSERT INTO jobs (platform, source, url, url_key, reason, stage, guided, sent_by_you, \
             left_for_needs_you, left_for_saved, left_for_skipped, maybe_submitted, review_rounds, approved, entered_at_ms) \
             VALUES ('greenhouse', 'test', $1, $2, 'stored', $3, false, false, $4, $5, $6, $7, 0, false, 1000) RETURNING id",
        )
        .bind(url.clone())
        .bind(support::key_of(&url))
        .bind(stage.as_str())
        .bind(stored.left_for_needs_you.map(|s| s.as_str().to_string()))
        .bind(stored.left_for_saved.map(|s| s.as_str().to_string()))
        .bind(stored.left_for_skipped.map(|s| s.as_str().to_string()))
        .bind(stored.maybe_submitted)
        .fetch_one(&pool)
        .await
        .unwrap();
        let job = store.job(id).await.unwrap();
        assert_eq!(job.state.stage(), stage, "{stage:?} reads back");
    }
    assert_eq!(Stage::ALL.len(), 15);
}

#[tokio::test]
async fn a_stored_state_the_rules_refuse_names_the_job() {
    let (store, options) = fresh("stored refused").await;
    let pool = server_pool(options).await;
    // The database accepts this row, because `with_you` is a stage a skipped or failed job can hold. The rules do not:
    // a failed job cannot have come from `with_you`.
    let id = raw_insert(
        &pool,
        "https://example.com/bad",
        "failed",
        Some("with_you"),
        false,
    )
    .await
    .unwrap();
    match store.job(id).await {
        Err(Error::StoredState { id: named, problem }) => {
            assert_eq!(named, id);
            assert!(matches!(
                problem,
                StoredProblem::State(StateError::StageLeft(_))
            ));
        }
        other => panic!("expected a stored state error, got {other:?}"),
    }
}

#[tokio::test]
async fn a_job_that_is_not_there_is_not_found() {
    let (store, _options) = fresh("not found").await;
    assert!(matches!(
        store.job(999_999).await,
        Err(Error::NotFound { id: 999_999 })
    ));
}

#[tokio::test]
async fn a_nul_character_is_removed_before_saving() {
    let (store, _options) = fresh("nul").await;
    let mut job = new_job("https://example.com/nul");
    job.posting.title = Some("Eng\0ineer".into());
    job.posting.location = Some("Lon\0don".into());
    let saved = store.add(job).await.unwrap();
    assert_eq!(saved.posting.title.as_deref(), Some("Engineer"));
    assert_eq!(saved.posting.location.as_deref(), Some("London"));
}

#[tokio::test]
async fn a_posting_date_that_is_not_possible_is_saved_as_missing() {
    let (store, _options) = fresh("date").await;
    let mut nan = new_job("https://example.com/nan");
    nan.posting.posted_at = Some(f64::NAN);
    assert_eq!(store.add(nan).await.unwrap().posting.posted_at, None);

    let mut huge = new_job("https://example.com/huge");
    huge.posting.posted_at = Some(1.0e300);
    assert_eq!(store.add(huge).await.unwrap().posting.posted_at, None);

    let mut good = new_job("https://example.com/good");
    good.posting.posted_at = Some(1_797_811_200_000.0);
    assert_eq!(
        store.add(good).await.unwrap().posting.posted_at,
        Some(1_797_811_200_000.0)
    );
}

fn invalid_field(result: Result<axoflow_db::Job, Error>) -> InvalidJob {
    match result {
        Err(Error::InvalidJob(invalid)) => invalid,
        other => panic!("expected an invalid job, got {other:?}"),
    }
}

#[tokio::test]
async fn a_url_that_is_not_http_or_https_is_refused_as_an_invalid_job() {
    let (store, _options) = fresh("url scheme").await;
    let invalid = invalid_field(store.add(new_job("ftp://example.com/job")).await);
    assert_eq!(invalid.field, "url");
    let invalid = invalid_field(store.add(new_job("javascript:alert(1)")).await);
    assert_eq!(invalid.field, "url");
}

#[tokio::test]
async fn a_url_over_2048_bytes_is_refused() {
    let (store, _options) = fresh("url length").await;
    let long = format!("https://example.com/{}", "a".repeat(2100));
    let invalid = invalid_field(store.add(new_job(&long)).await);
    assert_eq!(invalid.field, "url");
}

#[tokio::test]
async fn a_platform_company_or_requisition_id_over_200_characters_is_refused() {
    let (store, _options) = fresh("long ids").await;
    let mut platform = new_job("https://example.com/p");
    platform.posting.platform = "p".repeat(201);
    assert_eq!(invalid_field(store.add(platform).await).field, "platform");

    let mut company = new_job("https://example.com/c");
    company.posting.company = Some("c".repeat(201));
    assert_eq!(invalid_field(store.add(company).await).field, "company");

    let mut requisition = new_job("https://example.com/r");
    requisition.posting.requisition_id = Some("r".repeat(201));
    assert_eq!(
        invalid_field(store.add(requisition).await).field,
        "requisition ID"
    );
}

#[tokio::test]
async fn edge_company_or_requisition_missing_means_only_the_posting_key_decides() {
    let (store, _options) = fresh("missing company").await;
    let mut a: NewJob = new_job("https://example.com/one");
    a.posting.company = None;
    a.posting.requisition_id = None;
    let first = store.add(a).await.unwrap();

    let mut b = new_job("https://example.com/two");
    b.posting.company = None;
    b.posting.requisition_id = None;
    let second = store.add(b).await.unwrap();
    assert_ne!(
        first.id, second.id,
        "two postings with no company or requisition ID are two jobs"
    );
}

#[tokio::test]
async fn an_unreachable_database_is_a_typed_error_without_the_password() {
    let result = Store::connect("postgres://axoflow:hunter2-secret@127.0.0.1:1/axoflow").await;
    match result {
        Err(error) => {
            assert!(matches!(error, Error::Connect));
            assert!(!error.to_string().contains("hunter2"));
            assert!(!format!("{error:?}").contains("hunter2"));
        }
        Ok(_) => panic!("nothing listens on port 1"),
    }
}

#[tokio::test]
async fn a_connection_string_that_does_not_parse_is_a_typed_error_without_its_text() {
    let result = Store::connect("not a url hunter2-secret").await;
    match result {
        Err(error) => {
            assert!(matches!(error, Error::Connect));
            assert!(!error.to_string().contains("hunter2"));
        }
        Ok(_) => panic!("a string that is not a URL must not connect"),
    }
}

#[test]
fn a_test_server_that_is_not_loopback_is_refused() {
    let remote =
        PgConnectOptions::from_str("postgres://axoflow@203.0.113.7:5432/postgres").unwrap();
    assert!(support::ensure_loopback(&remote).is_err());
    let local = PgConnectOptions::from_str("postgres://axoflow@127.0.0.1:5432/postgres").unwrap();
    assert!(support::ensure_loopback(&local).is_ok());
}
