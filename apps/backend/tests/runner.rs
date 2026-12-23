//! The step runner with scripted stations: each station result moves the job the way the table says (AC15), a station
//! that outlives the lease keeps its claim (AC6), and a claim lost during a station stops it (AC14).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::time::Duration;

use axoflow_backend::runner::{RunOutcome, run_claim};
use axoflow_backend::stations::{Reply, StationError};
use axoflow_db::{Pickup, Store};
use axoflow_pipeline::claim::Queue;
use axoflow_pipeline::stage::{Stage, Step};
use serde_json::json;
use support::{Script, act, call, fresh, new_job, serve_with, server_pool, station, verdict, you};

/// Claims the job by ID and runs the station once. Returns the outcome.
async fn run_once(store: &Store, id: i64, stations: &Script, limit: Duration) -> RunOutcome {
    let claim = store.claim_job(id, "test-loop").await.unwrap();
    run_claim(store, stations, claim, limit).await.unwrap()
}

#[tokio::test]
async fn ac15_a_scout_skip_skips_the_job() {
    let (store, _options) = fresh("ac15 skip").await;
    let id = store
        .add(new_job("https://example.com/skip"))
        .await
        .unwrap()
        .id;
    let script = Script::with(Stage::Found, Ok(verdict(2.0, &[])));
    run_once(&store, id, &script, Duration::from_secs(5)).await;
    let job = store.job(id).await.unwrap();
    assert_eq!(job.state.stage(), Stage::Skipped);
    assert!(
        job.reason.contains("test verdict"),
        "the reason is kept: {}",
        job.reason
    );
}

#[tokio::test]
async fn ac15_a_scout_ask_on_a_job_you_sent_goes_to_you() {
    let (store, _options) = fresh("ac15 ask").await;
    let mut sent = new_job("https://example.com/ask");
    sent.sent_by_you = true;
    sent.by = axoflow_pipeline::stage::Actor::You;
    let id = store.add(sent).await.unwrap().id;
    let script = Script::with(Stage::Found, Ok(verdict(4.5, &["visa"])));
    run_once(&store, id, &script, Duration::from_secs(5)).await;
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::NeedsYou);
}

#[tokio::test]
async fn ac15_a_reviewer_who_finds_problems_three_times_sends_the_job_to_you() {
    let (store, _options) = fresh("ac15 findings").await;
    let id = store
        .add(new_job("https://example.com/findings"))
        .await
        .unwrap()
        .id;
    store
        .act(id, &act(Step::Shortlist, station("scout")))
        .await
        .unwrap();
    store
        .act(id, &act(Step::DraftWritten, station("writer")))
        .await
        .unwrap();
    let script = Script {
        replies: vec![
            (
                Stage::Shortlisted,
                Ok(Reply::Written {
                    reason: "draft again".into(),
                }),
            ),
            (
                Stage::Drafted,
                Ok(Reply::Findings {
                    reason: "the draft repeats itself".into(),
                }),
            ),
        ],
        delay: Duration::ZERO,
    };
    for round in 1..=3 {
        run_once(&store, id, &script, Duration::from_secs(5)).await;
        let stage = store.job(id).await.unwrap().state.stage();
        if round < 3 {
            assert_eq!(
                stage,
                Stage::Shortlisted,
                "round {round} goes back to the writer"
            );
            run_once(&store, id, &script, Duration::from_secs(5)).await;
            assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Drafted);
        } else {
            assert_eq!(stage, Stage::NeedsYou, "the third round goes to you");
        }
    }
}

#[tokio::test]
async fn ac15_a_malformed_reply_fails_the_job_and_the_server_keeps_going() {
    let (store, _options) = fresh("ac15 malformed").await;
    let id = store
        .add(new_job("https://example.com/malformed"))
        .await
        .unwrap()
        .id;
    let script = Script::with(Stage::Found, Ok(Reply::Verdict("not json at all".into())));
    let url = serve_with(store.clone(), script, Duration::from_secs(5)).await;
    let reply = call(&url, "step", json!({"job_id": id})).await.unwrap();
    assert_eq!(reply["result"], "moved");
    assert_eq!(reply["to_stage"], "failed");
    let reason = reply["reason"].as_str().unwrap();
    assert!(
        reason.contains("not usable"),
        "the reason says why: {reason}"
    );
    store
        .add(new_job("https://example.com/after-malformed"))
        .await
        .unwrap();
    let board = call(&url, "board", json!({"queue": "prepare"}))
        .await
        .unwrap();
    assert_eq!(
        board["waiting"], 1,
        "the server still answers, and the next job waits"
    );
    assert_eq!(board["stages"][0]["stage"], "found");
}

/// AC3's restore: a link the Scout stopped, that you restored, is not stopped again by the Scout. The Scout treats it as
/// a link you sent, so the run finishes and the job moves on instead of failing with a refusal.
#[tokio::test]
async fn a_job_the_scout_stopped_and_you_restored_is_not_refused_when_the_scout_stops_it_again() {
    let (store, _options) = fresh("scout overruled").await;
    let id = store
        .add(new_job("https://example.com/overruled"))
        .await
        .unwrap()
        .id;
    let skip = Script::with(Stage::Found, Ok(verdict(2.0, &[])));
    run_once(&store, id, &skip, Duration::from_secs(5)).await;
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Skipped);

    store.act(id, &act(Step::Restore, you())).await.unwrap();
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Found);
    let outcome = run_once(&store, id, &skip, Duration::from_secs(5)).await;
    assert!(
        matches!(outcome, RunOutcome::Moved(_)),
        "the run moves the job, and is not refused: {outcome:?}"
    );
    let job = store.job(id).await.unwrap();
    assert_eq!(
        job.state.stage(),
        Stage::Shortlisted,
        "a link you sent is shortlisted"
    );
    assert!(
        job.state
            .overruled()
            .contains(&axoflow_pipeline::screen::Rule::Scout)
    );
}

#[tokio::test]
async fn ac15_a_station_error_fails_the_job() {
    let (store, _options) = fresh("ac15 error").await;
    let id = store
        .add(new_job("https://example.com/error"))
        .await
        .unwrap()
        .id;
    let script = Script::with(
        Stage::Found,
        Err(StationError("the model timed out".into())),
    );
    run_once(&store, id, &script, Duration::from_secs(5)).await;
    let job = store.job(id).await.unwrap();
    assert_eq!(job.state.stage(), Stage::Failed);
    assert_eq!(job.reason, "the model timed out");
}

#[tokio::test]
async fn ac15_a_station_past_the_limit_fails_the_job_at_the_limit() {
    let (store, _options) = fresh("ac15 slow").await;
    let id = store
        .add(new_job("https://example.com/slow"))
        .await
        .unwrap()
        .id;
    let script = Script::with(Stage::Found, Ok(verdict(4.5, &[]))).slow(Duration::from_secs(5));
    let started = std::time::Instant::now();
    run_once(&store, id, &script, Duration::from_secs(1)).await;
    assert!(
        started.elapsed() < Duration::from_secs(4),
        "the limit ends the wait"
    );
    let job = store.job(id).await.unwrap();
    assert_eq!(job.state.stage(), Stage::Failed);
    assert!(
        job.reason.contains("longer than"),
        "the reason names the limit"
    );
}

#[tokio::test]
async fn ac6_a_station_longer_than_the_lease_keeps_its_claim_and_is_not_handed_out() {
    let (store, _options) = fresh("ac6 renew").await;
    store.set_lease_timing(2, 1).await.unwrap();
    let id = store
        .add(new_job("https://example.com/renew"))
        .await
        .unwrap()
        .id;
    let script = Script::with(Stage::Found, Ok(verdict(4.5, &[]))).slow(Duration::from_secs(3));
    let claim = store.claim_job(id, "test-loop").await.unwrap();
    let worker_store = store.clone();
    let worker_script = script.clone();
    let worker = tokio::spawn(async move {
        run_claim(
            &worker_store,
            &worker_script,
            claim,
            Duration::from_secs(10),
        )
        .await
        .unwrap()
    });
    tokio::time::sleep(Duration::from_millis(2500)).await;
    let other = store
        .claim_next(Queue::Prepare, "other-loop")
        .await
        .unwrap();
    assert!(
        matches!(other, Pickup::Nothing { .. }),
        "the running job is not handed to another loop"
    );
    let outcome = worker.await.unwrap();
    assert!(
        matches!(outcome, RunOutcome::Moved(_)),
        "the result is saved: {outcome:?}"
    );
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::Shortlisted
    );
}

#[tokio::test]
async fn ac14_a_claim_lost_during_a_station_stops_it_and_its_result_is_not_saved() {
    let (store, _options) = fresh("ac14 lost").await;
    store.set_lease_timing(2, 1).await.unwrap();
    let id = store
        .add(new_job("https://example.com/lost"))
        .await
        .unwrap()
        .id;
    let script = Script::with(Stage::Found, Ok(verdict(4.5, &[]))).slow(Duration::from_secs(3));
    let claim = store.claim_job(id, "test-loop").await.unwrap();
    let worker_store = store.clone();
    let worker_script = script.clone();
    let started = std::time::Instant::now();
    let worker = tokio::spawn(async move {
        run_claim(
            &worker_store,
            &worker_script,
            claim,
            Duration::from_secs(10),
        )
        .await
        .unwrap()
    });
    tokio::time::sleep(Duration::from_millis(300)).await;
    store.act(id, &act(Step::Skip, you())).await.unwrap();
    let outcome = worker.await.unwrap();
    assert_eq!(outcome, RunOutcome::ClaimLost);
    assert!(
        started.elapsed() < Duration::from_secs(2),
        "the station stops at the first refused renewal, not when it would have finished: {:?}",
        started.elapsed()
    );
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Skipped);
}

#[tokio::test]
async fn a_renewal_the_database_fails_is_tried_again_and_the_step_goes_on() {
    let (store, options) = fresh("renew fails").await;
    store.set_lease_timing(10, 1).await.unwrap();
    let id = store
        .add(new_job("https://example.com/renew-fails"))
        .await
        .unwrap()
        .id;
    let claim = store.claim_job(id, "test-loop").await.unwrap();
    // Every renewal fails from here on, as it does while the database is briefly away. The sequence counts the tries,
    // because it is not rolled back with the refused update.
    let pool = server_pool(options).await;
    for statement in [
        "CREATE SEQUENCE renewal_tries",
        "CREATE FUNCTION refuse_renewal() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN \
         PERFORM nextval('renewal_tries'); RAISE EXCEPTION 'away'; END $$",
        "CREATE TRIGGER refuse_renewal BEFORE UPDATE ON job_work FOR EACH ROW \
         WHEN (OLD.claimed_by IS NOT NULL AND NEW.claimed_by = OLD.claimed_by AND NEW.claim_number = OLD.claim_number \
         AND NEW.lease_until > OLD.lease_until) EXECUTE FUNCTION refuse_renewal()",
    ] {
        sqlx::query(statement).execute(&pool).await.unwrap();
    }
    let script =
        Script::with(Stage::Found, Ok(verdict(4.5, &[]))).slow(Duration::from_millis(2500));
    let outcome = run_claim(&store, &script, claim, Duration::from_secs(10))
        .await
        .unwrap();
    assert!(matches!(outcome, RunOutcome::Moved(_)), "{outcome:?}");
    let tries: i64 = sqlx::query_scalar("SELECT last_value FROM renewal_tries")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert!(tries >= 2, "a failed renewal is tried again: {tries}");
}
