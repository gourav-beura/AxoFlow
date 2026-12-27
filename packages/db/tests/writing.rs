//! The daily writing limit (AC11 to AC13): a call reserves its highest cost under its claim, two calls cannot both take
//! the last room, the column refuses a day past the limit, and a call settles to what it cost.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{CallOutcome, Claim, Error, FormStation, Store, WritingStation};
use axoflow_pipeline::stage::Step;
use sqlx::postgres::PgPool;
use support::{act, fresh, new_job, server_pool, station};

const LIMIT: u64 = 3_000_000_000;
/// 2026-01-15 12:00 UTC.
const NOON: i64 = 1_768_478_400_000;

async fn setup(name: &str) -> (Store, PgPool) {
    let (store, options) = fresh(name).await;
    (store, server_pool(options).await)
}

async fn claimed(store: &Store, name: &str) -> Claim {
    let id = store
        .add(new_job(&format!("https://example.com/writing-{name}")))
        .await
        .unwrap()
        .id;
    store
        .act(id, &act(Step::Shortlist, station("scout")))
        .await
        .unwrap();
    store.claim_job(id, "test").await.unwrap()
}

async fn reserve(store: &Store, claim: &Claim, nano: u64) -> Option<i64> {
    store
        .reserve_writing(
            claim.job.id,
            claim.number,
            WritingStation::Writer,
            nano,
            Some(NOON),
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn ac11_two_reservations_at_once_cannot_pass_the_limit_and_the_column_refuses_it() {
    let (store, pool) = setup("writing limit").await;
    let one = claimed(&store, "one").await;
    let two = claimed(&store, "two").await;
    let (first, second) = tokio::join!(
        reserve(&store, &one, LIMIT / 2 + 1),
        reserve(&store, &two, LIMIT / 2 + 1)
    );
    assert!(first.is_some() != second.is_some(), "{first:?} {second:?}");
    let day = store.writing_day(Some(NOON)).await.unwrap();
    assert!(day.is_full);
    assert_eq!(day.committed_nano, LIMIT / 2 + 1);
    assert!(day.next_ms > NOON);
    let past = sqlx::query("UPDATE writing_days SET committed_nano = 3000000001")
        .execute(&pool)
        .await;
    assert!(past.is_err());
}

#[tokio::test]
async fn ac12_ac13_a_call_settles_to_what_it_cost_and_an_unknown_cost_stays() {
    let (store, _pool) = setup("writing settle").await;
    let claim = claimed(&store, "a").await;
    let committed = || async { store.writing_day(Some(NOON)).await.unwrap().committed_nano };
    let refused = reserve(&store, &claim, 1_000).await.unwrap();
    store
        .settle_writing(refused, Some(0), CallOutcome::Refused)
        .await
        .unwrap();
    assert_eq!(committed().await, 0);
    let unknown = reserve(&store, &claim, 1_000).await.unwrap();
    store
        .settle_writing(unknown, None, CallOutcome::Unclear)
        .await
        .unwrap();
    assert_eq!(committed().await, 1_000);
    let cheap = reserve(&store, &claim, 1_000).await.unwrap();
    store
        .settle_writing(cheap, Some(300), CallOutcome::Unusable)
        .await
        .unwrap();
    store
        .settle_writing(cheap, Some(900), CallOutcome::Ok)
        .await
        .unwrap();
    assert_eq!(
        committed().await,
        1_300,
        "a settled call is not settled again"
    );
    assert_eq!(
        store
            .unusable_calls(claim.job.id, WritingStation::Writer)
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        store
            .unusable_calls(claim.job.id, WritingStation::Reviewer)
            .await
            .unwrap(),
        0
    );
}

#[tokio::test]
async fn ac10_nothing_is_reserved_without_the_claim() {
    let (store, _pool) = setup("writing claim").await;
    let claim = claimed(&store, "a").await;
    store.release(claim.job.id, claim.number).await.unwrap();
    let result = store
        .reserve_writing(
            claim.job.id,
            claim.number,
            WritingStation::Writer,
            1,
            Some(NOON),
        )
        .await;
    assert!(matches!(result, Err(Error::ClaimLost { .. })), "{result:?}");
}

/// A form call takes from the same day and the same limit as a letter call, and settles the same way.
#[tokio::test]
async fn ac10_form_calls_share_the_writing_day() {
    let (store, _pool) = setup("form calls").await;
    let claim = claimed(&store, "form").await;
    let id = claim.job.id;
    reserve(&store, &claim, LIMIT - 1_000).await.unwrap();
    let form = |nano| store.reserve_form(id, 1, FormStation::Writer, nano, Some(NOON));
    assert_eq!(form(1_001).await.unwrap(), None);
    assert!(store.writing_day(Some(NOON)).await.unwrap().is_full);
    let call = form(1_000).await.unwrap().unwrap();
    store
        .settle_form(call, Some(10), CallOutcome::Ok)
        .await
        .unwrap();
    store
        .settle_form(call, Some(900), CallOutcome::Ok)
        .await
        .unwrap();
    let day = store.writing_day(Some(NOON)).await.unwrap();
    assert_eq!(day.committed_nano, LIMIT - 990);
}
