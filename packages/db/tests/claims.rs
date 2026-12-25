//! Claims against the database: two pickups at once (AC2), pickup order (AC3), claim numbers and stale holders (AC4,
//! AC5), the lease length from the settings row (AC6), expiries (AC7, AC8, AC9), the start of submitting (AC10), pause
//! (AC12, AC13) and your action ending a claim (AC14).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::time::Duration;

use axoflow_db::{Error, Pickup};
use axoflow_pipeline::claim::Queue;
use axoflow_pipeline::stage::{Refusal, Stage, Step};
use support::{act, fresh, key_of, new_job, server_pool, station, to_awaiting, you};

/// Expires a claim by moving its lease into the past, then processes it as the sweep does.
async fn run_out_lease(
    store: &axoflow_db::Store,
    options: &sqlx::postgres::PgConnectOptions,
    id: i64,
) {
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

fn claimed(pickup: Pickup) -> (i64, i64) {
    match pickup {
        Pickup::Claimed { claim, .. } => (claim.job.id, claim.number),
        other => panic!("expected a claimed job, got {other:?}"),
    }
}

#[tokio::test]
async fn ac2_two_pickups_at_the_same_moment_get_different_jobs() {
    let (store, _options) = fresh("ac2 two").await;
    let first = store
        .add(new_job("https://example.com/two-a"))
        .await
        .unwrap();
    let second = store
        .add(new_job("https://example.com/two-b"))
        .await
        .unwrap();
    let (a, b) = tokio::join!(
        store.claim_next(Queue::Prepare, "loop-a"),
        store.claim_next(Queue::Prepare, "loop-b")
    );
    let (id_a, _) = claimed(a.unwrap());
    let (id_b, _) = claimed(b.unwrap());
    assert_ne!(id_a, id_b, "two loops never hold one job");
    let mut both = vec![id_a, id_b];
    both.sort_unstable();
    let mut expected = vec![first.id, second.id];
    expected.sort_unstable();
    assert_eq!(both, expected);
}

#[tokio::test]
async fn ac2_with_one_waiting_job_one_loop_gets_it_and_the_other_gets_nothing() {
    let (store, _options) = fresh("ac2 one").await;
    store.add(new_job("https://example.com/one")).await.unwrap();
    let (a, b) = tokio::join!(
        store.claim_next(Queue::Prepare, "loop-a"),
        store.claim_next(Queue::Prepare, "loop-b")
    );
    let outcomes = [a.unwrap(), b.unwrap()];
    let claims = outcomes
        .iter()
        .filter(|pickup| matches!(pickup, Pickup::Claimed { .. }))
        .count();
    let nothing = outcomes
        .iter()
        .filter(|pickup| matches!(pickup, Pickup::Nothing { .. }))
        .count();
    assert_eq!((claims, nothing), (1, 1));
}

#[tokio::test]
async fn ac2_a_job_locked_by_another_transaction_is_skipped_not_waited_on() {
    let (store, options) = fresh("ac2 locked").await;
    let first = store
        .add(new_job("https://example.com/locked-a"))
        .await
        .unwrap();
    let second = store
        .add(new_job("https://example.com/locked-b"))
        .await
        .unwrap();
    let pool = server_pool(options).await;
    let mut tx = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM jobs WHERE id = $1 FOR UPDATE")
        .bind(first.id)
        .fetch_one(&mut *tx)
        .await
        .unwrap();
    let pickup = tokio::time::timeout(
        Duration::from_secs(10),
        store.claim_next(Queue::Prepare, "loop-a"),
    )
    .await
    .expect("the pickup must not wait for the locked row")
    .unwrap();
    let (id, _) = claimed(pickup);
    assert_eq!(id, second.id);
    tx.rollback().await.unwrap();
}

#[tokio::test]
async fn ac3_a_job_you_sent_comes_first_and_then_the_longest_in_its_stage() {
    let (store, options) = fresh("ac3 order").await;
    let feed_old = store
        .add(new_job("https://example.com/feed-old"))
        .await
        .unwrap();
    let feed_new = store
        .add(new_job("https://example.com/feed-new"))
        .await
        .unwrap();
    let mut sent = new_job("https://example.com/sent");
    sent.sent_by_you = true;
    sent.by = axoflow_pipeline::stage::Actor::You;
    let sent = store.add(sent).await.unwrap();

    let pool = server_pool(options).await;
    sqlx::query("UPDATE jobs SET entered_at_ms = 1000 WHERE id = $1")
        .bind(feed_old.id)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE jobs SET entered_at_ms = 2000 WHERE id = $1")
        .bind(feed_new.id)
        .execute(&pool)
        .await
        .unwrap();

    let (first, _) = claimed(store.claim_next(Queue::Prepare, "loop").await.unwrap());
    assert_eq!(first, sent.id, "the job you sent comes first");
    let (second, _) = claimed(store.claim_next(Queue::Prepare, "loop").await.unwrap());
    assert_eq!(second, feed_old.id, "then the one longest in its stage");
}

#[tokio::test]
async fn ac4_an_old_claim_number_is_rejected_and_the_newer_claim_still_works() {
    let (store, options) = fresh("ac4").await;
    let job = store.add(new_job("https://example.com/ac4")).await.unwrap();
    let (id, first) = claimed(store.claim_next(Queue::Prepare, "loop-a").await.unwrap());
    run_out_lease(&store, &options, id).await;
    let (again, second) = claimed(store.claim_next(Queue::Prepare, "loop-b").await.unwrap());
    assert_eq!(again, job.id);
    assert!(second > first, "the second claim number is higher");

    assert!(matches!(
        store.renew(id, first).await,
        Err(Error::ClaimLost { .. })
    ));
    assert!(matches!(
        store
            .report(id, first, &act(Step::Shortlist, station("scout")))
            .await,
        Err(Error::ClaimLost { .. })
    ));
    assert!(matches!(
        store.release(id, first).await,
        Err(Error::ClaimLost { .. })
    ));
    let untouched = store.job(id).await.unwrap();
    assert_eq!(untouched.state.stage(), Stage::Found, "nothing was written");

    store.renew(id, second).await.unwrap();
    let moved = store
        .report(id, second, &act(Step::Shortlist, station("scout")))
        .await
        .unwrap();
    assert_eq!(moved.state.stage(), Stage::Shortlisted);
}

#[tokio::test]
async fn ac5_a_lease_past_its_end_cannot_report_even_before_the_sweep() {
    let (store, options) = fresh("ac5").await;
    let job = store.add(new_job("https://example.com/ac5")).await.unwrap();
    let claim = store.claim_job(job.id, "loop").await.unwrap();
    let pool = server_pool(options).await;
    sqlx::query(
        "UPDATE job_work SET lease_until = clock_timestamp() - interval '1 second' WHERE job_id = $1",
    )
    .bind(job.id)
    .execute(&pool)
    .await
    .unwrap();
    let refused = store
        .report(
            job.id,
            claim.number,
            &act(Step::Shortlist, station("scout")),
        )
        .await;
    assert!(matches!(refused, Err(Error::ClaimLost { .. })));
    assert_eq!(store.job(job.id).await.unwrap().state.stage(), Stage::Found);
}

#[tokio::test]
async fn ac6_the_lease_length_comes_from_the_settings_row_for_the_next_pickup() {
    let (store, options) = fresh("ac6 lease").await;
    let defaults = store.settings().await.unwrap();
    assert_eq!(defaults.lease_seconds, 600);
    assert_eq!(defaults.renew_seconds, 60);
    store.set_lease_timing(10, 5).await.unwrap();
    let job = store.add(new_job("https://example.com/ac6")).await.unwrap();
    store.claim_job(job.id, "loop").await.unwrap();
    let pool = server_pool(options).await;
    let remaining: f64 = sqlx::query_scalar(
        "SELECT extract(epoch from lease_until - clock_timestamp())::double precision FROM job_work WHERE job_id = $1",
    )
    .bind(job.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(
        (8.0..=10.5).contains(&remaining),
        "the lease is the new 10 seconds, not the default: {remaining}"
    );
}

#[tokio::test]
async fn ac7_an_expiry_before_submit_makes_the_job_available_again_until_the_third() {
    let (store, options) = fresh("ac7").await;
    let job = store.add(new_job("https://example.com/ac7")).await.unwrap();
    for _ in 0..2 {
        let (id, _) = claimed(store.claim_next(Queue::Prepare, "loop").await.unwrap());
        assert_eq!(id, job.id);
        run_out_lease(&store, &options, id).await;
        let after = store.job(job.id).await.unwrap();
        assert_eq!(after.state.stage(), Stage::Found, "stage unchanged");
    }
    let (id, _) = claimed(store.claim_next(Queue::Prepare, "loop").await.unwrap());
    assert_eq!(id, job.id, "available again after the second expiry");
}

#[tokio::test]
async fn ac8_the_third_expiry_sends_the_job_to_you_and_putting_it_back_resets_the_count() {
    let (store, options) = fresh("ac8").await;
    let job = store.add(new_job("https://example.com/ac8")).await.unwrap();
    for _ in 0..3 {
        let (id, _) = claimed(store.claim_next(Queue::Prepare, "loop").await.unwrap());
        run_out_lease(&store, &options, id).await;
    }
    let stuck = store.job(job.id).await.unwrap();
    assert_eq!(stuck.state.stage(), Stage::NeedsYou);

    let pool = server_pool(options.clone()).await;
    let reason: String = sqlx::query_scalar(
        "SELECT reason FROM job_history WHERE job_id = $1 AND to_stage = 'needs_you' ORDER BY id DESC LIMIT 1",
    )
    .bind(job.id)
    .fetch_one(&pool)
    .await
    .unwrap();
    assert!(
        reason.contains("third time"),
        "the history says why: {reason}"
    );

    let back = store.act(job.id, &act(Step::PutBack, you())).await.unwrap();
    assert_eq!(back.state.stage(), Stage::Found);
    let count: i32 = sqlx::query_scalar("SELECT expiries FROM job_work WHERE job_id = $1")
        .bind(job.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0, "your accepted action resets the count");
    claimed(store.claim_next(Queue::Prepare, "loop").await.unwrap());
}

#[tokio::test]
async fn ac9_an_expiry_during_a_submit_sends_the_job_to_you_marked_maybe_submitted() {
    let (store, options) = fresh("ac9").await;
    let id = to_awaiting(&store, "https://example.com/ac9-submit").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let claim = store.claim_job(id, "apply").await.unwrap();
    store
        .start_submitting(id, claim.number, station("filler"), "start")
        .await
        .unwrap();
    run_out_lease(&store, &options, id).await;
    let job = store.job(id).await.unwrap();
    assert_eq!(job.state.stage(), Stage::NeedsYou);
    assert!(job.state.maybe_submitted(), "marked maybe submitted");
    assert!(matches!(
        store.claim_job(id, "apply").await,
        Err(Error::NotInQueue { .. })
    ));
    assert!(matches!(
        store.claim_next(Queue::Apply, "apply").await.unwrap(),
        Pickup::Nothing { .. }
    ));
}

#[tokio::test]
async fn ac9_an_expiry_while_waiting_for_a_code_sends_the_job_to_you_too() {
    let (store, options) = fresh("ac9 code").await;
    let id = to_awaiting(&store, "https://example.com/ac9-code").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let claim = store.claim_job(id, "apply").await.unwrap();
    store
        .start_submitting(id, claim.number, station("filler"), "start")
        .await
        .unwrap();
    store
        .report(id, claim.number, &act(Step::CodeNeeded, station("filler")))
        .await
        .unwrap();
    run_out_lease(&store, &options, id).await;
    let job = store.job(id).await.unwrap();
    assert_eq!(job.state.stage(), Stage::NeedsYou);
    assert!(job.state.maybe_submitted());
}

#[tokio::test]
async fn ac10_starting_needs_a_current_claim_and_the_claim_survives_the_next_report() {
    let (store, _options) = fresh("ac10").await;
    let id = to_awaiting(&store, "https://example.com/ac10").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();

    assert!(matches!(
        store
            .act(id, &act(Step::StartSubmitting, station("filler")))
            .await,
        Err(Error::StartNeedsClaim { .. })
    ));
    assert!(matches!(
        store
            .start_submitting(id, 0, station("filler"), "no claim")
            .await,
        Err(Error::ClaimLost { .. })
    ));
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Ready);

    let claim = store.claim_job(id, "apply").await.unwrap();
    let started = store
        .start_submitting(id, claim.number, station("filler"), "go")
        .await
        .unwrap();
    assert_eq!(started.state.stage(), Stage::Submitting);
    store
        .report(id, claim.number, &act(Step::CodeNeeded, station("filler")))
        .await
        .expect("the claim is kept through submitting");
}

#[tokio::test]
async fn ac14_your_action_ends_the_claim_and_the_late_report_is_refused() {
    let (store, _options) = fresh("ac14").await;
    let id = to_awaiting(&store, "https://example.com/ac14").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let claim = store.claim_job(id, "apply").await.unwrap();
    assert!(matches!(
        store.act(id, &act(Step::Skip, station("filler"))).await,
        Err(Error::AlreadyClaimed { .. })
    ));
    let skipped = store.act(id, &act(Step::Skip, you())).await.unwrap();
    assert_eq!(skipped.state.stage(), Stage::Skipped);
    let late = store
        .report(id, claim.number, &act(Step::Fail, station("filler")))
        .await;
    assert!(matches!(late, Err(Error::ClaimLost { .. })));
    assert!(matches!(
        store.claim_next(Queue::Apply, "apply").await.unwrap(),
        Pickup::Nothing { .. }
    ));
}

#[tokio::test]
async fn a_station_report_that_is_yours_is_refused_and_a_release_is_not_an_expiry() {
    let (store, options) = fresh("release").await;
    let job = store
        .add(new_job("https://example.com/release"))
        .await
        .unwrap();
    let (id, number) = claimed(store.claim_next(Queue::Prepare, "loop").await.unwrap());
    let refused = store.report(id, number, &act(Step::Approve, you())).await;
    assert!(matches!(
        refused,
        Err(Error::Refused {
            refusal: Refusal::NotYou { .. },
            ..
        })
    ));
    store.release(id, number).await.unwrap();
    let pool = server_pool(options).await;
    let count: i32 = sqlx::query_scalar("SELECT expiries FROM job_work WHERE job_id = $1")
        .bind(job.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(count, 0, "a release counts no expiry");
    claimed(store.claim_next(Queue::Prepare, "loop").await.unwrap());
}

#[tokio::test]
async fn a_release_is_refused_in_a_submit_stage() {
    let (store, _options) = fresh("release submit").await;
    let id = to_awaiting(&store, "https://example.com/release-submit").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let claim = store.claim_job(id, "apply").await.unwrap();
    store
        .start_submitting(id, claim.number, station("filler"), "go")
        .await
        .unwrap();
    assert!(matches!(
        store.release(id, claim.number).await,
        Err(Error::CannotChangeWhileSubmitting { .. })
    ));
}

/// AC3: the job longest in its stage comes first, even when it has the higher ID.
#[tokio::test]
async fn ac3_the_job_longest_in_its_stage_comes_first_even_with_a_higher_id() {
    let (store, options) = fresh("ac3 age").await;
    let newer_id = store
        .add(new_job("https://example.com/age-low-id"))
        .await
        .unwrap();
    let older_id = store
        .add(new_job("https://example.com/age-high-id"))
        .await
        .unwrap();
    let pool = server_pool(options).await;
    sqlx::query("UPDATE jobs SET entered_at_ms = 2000 WHERE id = $1")
        .bind(newer_id.id)
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE jobs SET entered_at_ms = 1000 WHERE id = $1")
        .bind(older_id.id)
        .execute(&pool)
        .await
        .unwrap();
    assert!(newer_id.id < older_id.id);
    let (first, _) = claimed(store.claim_next(Queue::Prepare, "loop").await.unwrap());
    assert_eq!(
        first, older_id.id,
        "the job longest in its stage, not the lowest ID"
    );
}

/// Inserts a job whose stored overruled list repeats a rule, so the core's `restore` refuses it. The row is what a
/// database edit or an old build could leave behind.
async fn insert_unreadable(pool: &sqlx::PgPool, url: &str, stage: &str, entered_at_ms: i64) -> i64 {
    sqlx::query_scalar(
        "WITH p AS (INSERT INTO postings (platform, source, url, url_key) \
         VALUES ('greenhouse', 'test', $1, $2) RETURNING id) \
         INSERT INTO jobs (posting_id, reason, stage, guided, sent_by_you, \
         maybe_submitted, review_rounds, overruled, approved, entered_at_ms) \
         VALUES ((SELECT id FROM p), 'raw', $3, false, false, $4, 0, ARRAY['title','title']::TEXT[], false, $5) \
         RETURNING id",
    )
    .bind(url.to_string())
    .bind(key_of(url))
    .bind(stage.to_string())
    .bind(stage == "submitting")
    .bind(entered_at_ms)
    .fetch_one(pool)
    .await
    .unwrap()
}

/// A stored job the rules refuse is skipped by a pickup and listed, and the job after it is still handed out.
#[tokio::test]
async fn a_stored_job_the_rules_refuse_is_skipped_and_the_queue_goes_on() {
    let (store, options) = fresh("skip stored").await;
    let pool = server_pool(options).await;
    let unreadable =
        insert_unreadable(&pool, "https://example.com/unreadable-found", "found", 1000).await;
    let healthy = store
        .add(new_job("https://example.com/healthy-after"))
        .await
        .unwrap();
    match store.claim_next(Queue::Prepare, "loop").await.unwrap() {
        Pickup::Claimed { claim, skipped } => {
            assert_eq!(claim.job.id, healthy.id, "the next job is taken");
            assert_eq!(skipped, vec![unreadable], "the refused job is listed");
        }
        other => panic!("expected the healthy job, got {other:?}"),
    }
    assert_eq!(
        store.board(Queue::Prepare).await.unwrap().waiting,
        1,
        "the refused job still waits on the board, and the board still answers"
    );
}

/// An expired lease the rules refuse does not stop the sweep: a healthy expired job after it is recovered, the
/// pickup still hands out work, and the refused job is listed.
#[tokio::test]
async fn an_expired_job_the_rules_refuse_does_not_block_the_sweep_or_the_queue() {
    let (store, options) = fresh("expired unreadable").await;
    let pool = server_pool(options.clone()).await;
    let unreadable = insert_unreadable(
        &pool,
        "https://example.com/unreadable-submit",
        "submitting",
        1000,
    )
    .await;
    sqlx::query(
        "UPDATE job_work SET claimed_by = 'old-loop', claim_number = 1, lease_until = clock_timestamp() - interval '1 second' \
         WHERE job_id = $1",
    )
    .bind(unreadable)
    .execute(&pool)
    .await
    .unwrap();

    let started = to_awaiting(&store, "https://example.com/expired-healthy").await;
    store
        .act(started, &act(Step::Approve, you()))
        .await
        .unwrap();
    let claim = store.claim_job(started, "filler").await.unwrap();
    store
        .start_submitting(started, claim.number, station("filler"), "start")
        .await
        .unwrap();
    sqlx::query(
        "UPDATE job_work SET lease_until = clock_timestamp() - interval '1 second' WHERE job_id = $1",
    )
    .bind(started)
    .execute(&pool)
    .await
    .unwrap();

    let waiting = store
        .add(new_job("https://example.com/queue-after"))
        .await
        .unwrap();
    match store.claim_next(Queue::Prepare, "loop").await.unwrap() {
        Pickup::Claimed { claim, skipped } => {
            assert_eq!(claim.job.id, waiting.id, "the queue still hands out work");
            assert_eq!(
                skipped,
                vec![unreadable],
                "the refused expired job is listed"
            );
        }
        other => panic!("expected a claimed job, got {other:?}"),
    }
    assert_eq!(
        store.job(started).await.unwrap().state.stage(),
        Stage::NeedsYou,
        "the healthy expired submit after the refused job is recovered"
    );
}

/// Two expiry sweeps at once: the expiry is counted once.
#[tokio::test]
async fn two_expiry_sweeps_at_once_count_one_expiry() {
    let (store, options) = fresh("two sweeps").await;
    let id = store
        .add(new_job("https://example.com/two-sweeps"))
        .await
        .unwrap()
        .id;
    let (claimed_id, _) = claimed(store.claim_next(Queue::Prepare, "loop").await.unwrap());
    assert_eq!(claimed_id, id);
    let pool = server_pool(options).await;
    sqlx::query(
        "UPDATE job_work SET lease_until = clock_timestamp() - interval '1 second' WHERE job_id = $1",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    let (a, b) = tokio::join!(store.expire_leases(), store.expire_leases());
    a.unwrap();
    b.unwrap();
    let expiries: i32 = sqlx::query_scalar("SELECT expiries FROM job_work WHERE job_id = $1")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(expiries, 1, "one lease ran out, so one expiry is counted");
}

/// AC14, a stored move: your own `CodeFound` cannot move a claimed job into `submitting`, which would leave it there with
/// no holder and no lease. The job stays in `waiting_code` under its claim.
#[tokio::test]
async fn ac14_you_cannot_move_a_claimed_job_into_submitting_with_code_found() {
    let (store, _options) = fresh("code found by you").await;
    let id = to_awaiting(&store, "https://example.com/code-found").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let claim = store.claim_job(id, "filler").await.unwrap();
    store
        .start_submitting(id, claim.number, station("filler"), "start")
        .await
        .unwrap();
    store
        .report(id, claim.number, &act(Step::CodeNeeded, station("filler")))
        .await
        .unwrap();
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::WaitingCode
    );

    let refused = store.act(id, &act(Step::CodeFound, you())).await;
    assert!(refused.is_err(), "the move is refused");
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::WaitingCode
    );
    assert!(
        store.job_work(id).await.unwrap().claimed,
        "the claim is still held"
    );

    store
        .report(id, claim.number, &act(Step::CodeFound, station("filler")))
        .await
        .expect("the worker's own code report still goes through under its claim");
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::Submitting
    );
}

/// AC10: a start needs a current claim. A claim whose lease has run out, before any sweep has processed it, is refused,
/// and so is the number of a claim that another loop has since taken. The job stays `ready` each time.
#[tokio::test]
async fn ac10_a_start_with_an_expired_or_an_old_claim_is_refused_and_the_job_stays_ready() {
    let (store, options) = fresh("ac10 stale").await;
    let id = to_awaiting(&store, "https://example.com/ac10-stale").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();

    let first = store.claim_job(id, "apply").await.unwrap();
    let pool = server_pool(options.clone()).await;
    sqlx::query(
        "UPDATE job_work SET lease_until = clock_timestamp() - interval '1 second' WHERE job_id = $1",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    let expired = store
        .start_submitting(id, first.number, station("filler"), "late")
        .await;
    assert!(
        matches!(expired, Err(Error::ClaimLost { .. })),
        "a claim whose lease has run out cannot start: {expired:?}"
    );
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Ready);

    // The next pickup processes the lease and hands the job to another loop under a higher number.
    let second = store.claim_job(id, "apply").await.unwrap();
    assert!(second.number > first.number, "the numbers only go up");
    let old = store
        .start_submitting(id, first.number, station("filler"), "old")
        .await;
    assert!(
        matches!(old, Err(Error::ClaimLost { .. })),
        "an old claim number cannot start: {old:?}"
    );
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Ready);
    store
        .start_submitting(id, second.number, station("filler"), "current")
        .await
        .expect("the current claim starts the job");
}

/// AC14, the other submit stage: your own `CodeNeeded` cannot move a submitting job into `waiting_code`, which would end
/// its claim and leave it with no holder. The job stays in `submitting` under its claim, and the holder's report moves it.
#[tokio::test]
async fn ac14_you_cannot_move_a_submitting_job_into_waiting_code_and_its_claim_holds() {
    let (store, _options) = fresh("code needed by you").await;
    let id = to_awaiting(&store, "https://example.com/code-needed").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let claim = store.claim_job(id, "filler").await.unwrap();
    store
        .start_submitting(id, claim.number, station("filler"), "start")
        .await
        .unwrap();

    let refused = store.act(id, &act(Step::CodeNeeded, you())).await;
    assert!(
        matches!(refused, Err(Error::SubmitStageNeedsClaim { .. })),
        "the move is refused: {refused:?}"
    );
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::Submitting
    );
    assert!(
        store.job_work(id).await.unwrap().claimed,
        "the claim is still held"
    );

    store
        .report(id, claim.number, &act(Step::CodeNeeded, station("filler")))
        .await
        .expect("the holder's own report moves it to waiting_code");
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::WaitingCode
    );
}

#[tokio::test]
async fn ac10_a_report_cannot_start_submitting_past_pause_and_the_cap() {
    let (store, _options) = fresh("ac10 report start").await;
    let id = to_awaiting(&store, "https://example.com/report-start").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let claim = store.claim_job(id, "filler").await.unwrap();
    store.set_daily_cap(0).await.unwrap();
    let refused = store
        .report(
            id,
            claim.number,
            &act(Step::StartSubmitting, station("filler")),
        )
        .await;
    assert!(
        matches!(refused, Err(Error::StartNeedsClaim { .. })),
        "{refused:?}"
    );
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Ready);
}

#[tokio::test]
async fn ac5_a_lease_past_its_end_cannot_be_renewed_even_before_the_sweep() {
    let (store, options) = fresh("ac5 renew").await;
    let id = store
        .add(new_job("https://example.com/renew-late"))
        .await
        .unwrap()
        .id;
    let claim = store.claim_job(id, "loop-a").await.unwrap();
    store.renew(id, claim.number).await.unwrap();
    let pool = server_pool(options).await;
    sqlx::query("UPDATE job_work SET lease_until = clock_timestamp() - interval '1 second' WHERE job_id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    let refused = store.renew(id, claim.number).await;
    assert!(
        matches!(refused, Err(Error::ClaimLost { .. })),
        "{refused:?}"
    );
}
