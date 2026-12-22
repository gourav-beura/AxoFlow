//! The daily cap and pause (AC11, AC12, AC13), and the settings the store refuses (AC18's bad input).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::time::Duration;

use axoflow_db::{Error, Pickup, Store};
use axoflow_pipeline::claim::Queue;
use axoflow_pipeline::stage::{Stage, Step};
use support::{act, fresh, new_job, server_pool, station, to_awaiting, you};

/// A job moved to `ready` and claimed, so it can start submitting. Returns its ID and claim number.
async fn ready_and_claimed(store: &Store, url: &str) -> (i64, i64) {
    let id = to_awaiting(store, url).await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let claim = store.claim_job(id, "apply").await.unwrap();
    (id, claim.number)
}

/// Holds every start of submitting inside its transaction for two seconds, after the start has read today's count and
/// before it commits. A second start that does not wait for the settings lock reads the same count in that window, so
/// both would be let through. The trigger lives in this test's database only.
async fn hold_starts_inside_their_transaction(options: &sqlx::postgres::PgConnectOptions) {
    let pool = server_pool(options.clone()).await;
    sqlx::query(
        "CREATE FUNCTION axoflow_test_hold_start() RETURNS trigger LANGUAGE plpgsql AS $$ \
         BEGIN IF NEW.action = 'start_submitting' THEN PERFORM pg_sleep(2); END IF; RETURN NEW; END $$",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query(
        "CREATE TRIGGER axoflow_test_hold_start BEFORE INSERT ON job_history \
         FOR EACH ROW EXECUTE FUNCTION axoflow_test_hold_start()",
    )
    .execute(&pool)
    .await
    .unwrap();
}

#[tokio::test]
async fn ac11_two_starts_at_once_with_one_place_left_let_one_through() {
    let (store, options) = fresh("ac11 race").await;
    store.set_daily_cap(2).await.unwrap();
    let (c, number_c) = ready_and_claimed(&store, "https://example.com/cap-c").await;
    store
        .start_submitting(c, number_c, station("filler"), "first start")
        .await
        .unwrap();
    let (a, number_a) = ready_and_claimed(&store, "https://example.com/cap-a").await;
    let (b, number_b) = ready_and_claimed(&store, "https://example.com/cap-b").await;
    hold_starts_inside_their_transaction(&options).await;
    // The second start begins while the first is held inside its transaction, so the two really overlap.
    let (ra, rb) = tokio::join!(
        store.start_submitting(a, number_a, station("filler"), "start a"),
        async {
            tokio::time::sleep(Duration::from_millis(500)).await;
            store
                .start_submitting(b, number_b, station("filler"), "start b")
                .await
        },
    );
    let outcomes = [ra, rb];
    let accepted = outcomes.iter().filter(|result| result.is_ok()).count();
    let refused: Vec<&Error> = outcomes
        .iter()
        .filter_map(|result| result.as_ref().err())
        .collect();
    assert_eq!(accepted, 1, "one of the two takes the last place");
    assert!(matches!(
        refused.first(),
        Some(Error::CapReached { cap: 2, .. })
    ));
    let board = store.board(Queue::Apply).await.unwrap();
    assert!(board.cap_reached);
    assert_eq!(board.sent_today, 2);
}

#[tokio::test]
async fn ac11_a_refused_start_stays_ready_and_the_prepare_queue_still_works() {
    let (store, _options) = fresh("ac11 stays").await;
    store.set_daily_cap(0).await.unwrap();
    let (id, number) = ready_and_claimed(&store, "https://example.com/cap-zero").await;
    let refused = store
        .start_submitting(id, number, station("filler"), "try")
        .await;
    assert!(matches!(refused, Err(Error::CapReached { cap: 0, .. })));
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Ready);
    store
        .add(new_job("https://example.com/cap-prepare"))
        .await
        .unwrap();
    assert!(matches!(
        store.claim_next(Queue::Prepare, "loop").await.unwrap(),
        Pickup::Claimed { .. }
    ));
}

#[tokio::test]
async fn ac11_a_start_before_today_in_the_set_zone_does_not_count_today() {
    let (store, options) = fresh("ac11 yesterday").await;
    store.set_daily_cap(1).await.unwrap();
    let (old, number_old) = ready_and_claimed(&store, "https://example.com/cap-old").await;
    store
        .start_submitting(old, number_old, station("filler"), "earlier")
        .await
        .unwrap();
    let pool = server_pool(options).await;
    sqlx::query(
        "UPDATE job_history SET at_ms = (extract(epoch from clock_timestamp() - interval '2 days') * 1000)::bigint \
         WHERE job_id = $1 AND action = 'start_submitting'",
    )
    .bind(old)
    .execute(&pool)
    .await
    .unwrap();
    let (now, number_now) = ready_and_claimed(&store, "https://example.com/cap-now").await;
    store
        .start_submitting(now, number_now, station("filler"), "today")
        .await
        .expect("yesterday's start does not use today's place");
}

#[tokio::test]
async fn ac12_a_paused_job_is_not_handed_out_until_resumed() {
    let (store, _options) = fresh("ac12 pause").await;
    let job = store
        .add(new_job("https://example.com/pause"))
        .await
        .unwrap();
    store.set_job_paused(job.id, true).await.unwrap();
    store.set_job_paused(job.id, true).await.unwrap();
    assert!(matches!(
        store.claim_job(job.id, "loop").await,
        Err(Error::Paused { .. })
    ));
    assert!(matches!(
        store.claim_next(Queue::Prepare, "loop").await.unwrap(),
        Pickup::Nothing { .. }
    ));
    store.set_job_paused(job.id, false).await.unwrap();
    store.set_job_paused(job.id, false).await.unwrap();
    assert!(matches!(
        store.claim_next(Queue::Prepare, "loop").await.unwrap(),
        Pickup::Claimed { .. }
    ));
}

/// AC12: a paused job that comes first in pickup order is passed over, and the next job in the queue is taken.
#[tokio::test]
async fn ac12_the_next_job_is_taken_when_the_first_in_order_is_paused() {
    let (store, _options) = fresh("ac12 next").await;
    let paused = store
        .add(new_job("https://example.com/next-paused"))
        .await
        .unwrap();
    let next = store
        .add(new_job("https://example.com/next-waiting"))
        .await
        .unwrap();
    store.set_job_paused(paused.id, true).await.unwrap();
    match store.claim_next(Queue::Prepare, "loop").await.unwrap() {
        Pickup::Claimed { claim, .. } => assert_eq!(
            claim.job.id, next.id,
            "the paused job first in order is skipped"
        ),
        other => panic!("expected the next job to be claimed, got {other:?}"),
    }
}

#[tokio::test]
async fn ac12_a_claimed_ready_job_that_is_paused_cannot_start_and_a_job_in_a_submit_stage_cannot_pause()
 {
    let (store, _options) = fresh("ac12 start").await;
    let (id, number) = ready_and_claimed(&store, "https://example.com/pause-ready").await;
    store.set_job_paused(id, true).await.unwrap();
    assert!(matches!(
        store
            .start_submitting(id, number, station("filler"), "go")
            .await,
        Err(Error::Paused { .. })
    ));
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Ready);

    store.set_job_paused(id, false).await.unwrap();
    store
        .start_submitting(id, number, station("filler"), "go")
        .await
        .unwrap();
    assert!(matches!(
        store.set_job_paused(id, true).await,
        Err(Error::CannotChangeWhileSubmitting { .. })
    ));
}

#[tokio::test]
async fn ac13_pause_all_stops_pickups_and_starts_but_a_running_submit_can_still_report() {
    let (store, _options) = fresh("ac13").await;
    let (id, number) = ready_and_claimed(&store, "https://example.com/pause-all").await;
    store
        .start_submitting(id, number, station("filler"), "go")
        .await
        .unwrap();
    store
        .add(new_job("https://example.com/pause-all-found"))
        .await
        .unwrap();
    store.set_pause_all(true).await.unwrap();

    assert!(matches!(
        store.claim_next(Queue::Prepare, "loop").await.unwrap(),
        Pickup::Paused
    ));
    assert!(matches!(
        store.claim_job(id, "loop").await,
        Err(Error::PausedAll)
    ));
    let board = store.board(Queue::Prepare).await.unwrap();
    assert!(board.settings.pause_all);
    store
        .report(id, number, &act(Step::CodeNeeded, station("filler")))
        .await
        .expect("a job already submitting can report its result");
}

#[tokio::test]
async fn a_start_is_refused_while_pause_all_is_on() {
    let (store, _options) = fresh("pause start").await;
    let (id, number) = ready_and_claimed(&store, "https://example.com/pause-start").await;
    store.set_pause_all(true).await.unwrap();
    assert!(matches!(
        store
            .start_submitting(id, number, station("filler"), "go")
            .await,
        Err(Error::PausedAll)
    ));
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Ready);
}

#[tokio::test]
async fn bad_settings_are_refused_and_nothing_is_set() {
    let (store, _options) = fresh("settings").await;
    assert!(matches!(
        store.set_daily_cap(-1).await,
        Err(Error::BadSetting { .. })
    ));
    assert!(matches!(
        store.set_time_zone("Not/A_Zone").await,
        Err(Error::BadSetting { .. })
    ));
    assert!(matches!(
        store.set_lease_timing(10, 6).await,
        Err(Error::BadSetting { .. })
    ));
    let settings = store.settings().await.unwrap();
    assert_eq!(settings.daily_cap, 60);
    assert_eq!(settings.time_zone, "America/Chicago");
    assert_eq!(settings.renew_seconds, 60);
}

/// AC11: a start counts on the day it fell on in the set zone. A start at 23:30 on the 21st in Chicago (05:30 UTC on the
/// 22nd) is not a start on the 22nd in Chicago, although its UTC date is the 22nd.
#[tokio::test]
async fn ac11_the_day_is_the_set_zones_day_not_utc() {
    let (store, options) = fresh("zone day").await;
    store.set_time_zone("America/Chicago").await.unwrap();
    store.set_daily_cap(5).await.unwrap();
    let (id, number) = ready_and_claimed(&store, "https://example.com/zone-day").await;
    store
        .start_submitting(id, number, station("filler"), "start")
        .await
        .unwrap();
    let pool = server_pool(options).await;
    let late_on_the_21st: i64 = sqlx::query_scalar(
        "SELECT (extract(epoch from TIMESTAMPTZ '2026-12-22 05:30:00+00') * 1000)::bigint",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    sqlx::query(
        "UPDATE job_history SET at_ms = $2 WHERE job_id = $1 AND action = 'start_submitting'",
    )
    .bind(id)
    .bind(late_on_the_21st)
    .execute(&pool)
    .await
    .unwrap();
    let noon_on_the_22nd: i64 = sqlx::query_scalar(
        "SELECT (extract(epoch from TIMESTAMPTZ '2026-12-22 12:00:00+00') * 1000)::bigint",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let noon_on_the_21st: i64 = sqlx::query_scalar(
        "SELECT (extract(epoch from TIMESTAMPTZ '2026-12-21 12:00:00+00') * 1000)::bigint",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    assert_eq!(
        store.starts_on_day(noon_on_the_22nd).await.unwrap(),
        0,
        "23:30 on the 21st in Chicago is not on the 22nd"
    );
    assert_eq!(
        store.starts_on_day(noon_on_the_21st).await.unwrap(),
        1,
        "the same start is on the 21st in Chicago"
    );
}

#[tokio::test]
async fn a_time_zone_must_be_one_postgres_knows() {
    let (store, _options) = fresh("zone set").await;
    store.set_time_zone("Pacific/Auckland").await.unwrap();
    assert_eq!(
        store.settings().await.unwrap().time_zone,
        "Pacific/Auckland"
    );
    let refused = store.set_time_zone("Mars/Olympus").await;
    assert!(matches!(
        refused,
        Err(Error::BadSetting {
            setting: "time zone",
            ..
        })
    ));
    assert_eq!(
        store.settings().await.unwrap().time_zone,
        "Pacific/Auckland",
        "a refused zone changes nothing"
    );
}

/// The table refuses a negative cap and a renewal above half the lease, whatever the store checks first.
#[tokio::test]
async fn the_database_refuses_a_negative_cap_and_a_renewal_above_half_the_lease() {
    let (store, options) = fresh("db refusals").await;
    let pool = server_pool(options).await;
    assert!(
        sqlx::query("UPDATE settings SET daily_cap = -1")
            .execute(&pool)
            .await
            .is_err(),
        "a negative cap is refused by the table"
    );
    assert!(
        sqlx::query("UPDATE settings SET renew_seconds = 301")
            .execute(&pool)
            .await
            .is_err(),
        "a renewal above half of the 600-second lease is refused by the table"
    );
    let settings = store.settings().await.unwrap();
    assert_eq!(settings.daily_cap, 60);
    assert_eq!(settings.renew_seconds, 60);
}
