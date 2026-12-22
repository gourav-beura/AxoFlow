//! Moves on a stored job: the row and its history move together (AC10), two moves at once (AC11), and the
//! restore and nested-stage cases of AC2 to AC8, checked against the database and not only the core.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::time::Duration;

use axoflow_db::Error;
use axoflow_pipeline::Rule;
use axoflow_pipeline::stage::{Refusal, Stage, Step};
use support::{act, fresh, new_job, server_pool, station, to_awaiting, you};

#[tokio::test]
async fn ac10_a_move_and_its_history_are_saved_together() {
    let (store, options) = fresh("ac10 move").await;
    let job = store
        .add(new_job("https://example.com/move"))
        .await
        .unwrap();
    let moved = store
        .act(job.id, &act(Step::Shortlist, station("scout")))
        .await
        .unwrap();
    assert_eq!(moved.state.stage(), Stage::Shortlisted);

    let pool = server_pool(options).await;
    let rows: Vec<(Option<String>, String, String, String, String)> = sqlx::query_as(
        "SELECT from_stage, to_stage, action, who, reason FROM job_history WHERE job_id = $1 ORDER BY id",
    )
    .bind(job.id)
    .fetch_all(&pool)
    .await
    .unwrap();
    assert_eq!(rows.len(), 2, "the first change and this one");
    assert_eq!(rows[1].0.as_deref(), Some("found"));
    assert_eq!(rows[1].1, "shortlisted");
    assert_eq!(rows[1].2, "shortlist");
    assert_eq!(rows[1].3, "scout");
    assert_eq!(rows[1].4, "test move");
    assert_eq!(rows[0].0, None, "the first row has no stage before it");
}

#[tokio::test]
async fn ac10_when_the_history_insert_fails_the_stage_is_unchanged() {
    let (store, options) = fresh("ac10 history").await;
    let job = store
        .add(new_job("https://example.com/history"))
        .await
        .unwrap();
    let pool = server_pool(options).await;
    sqlx::raw_sql(sqlx::AssertSqlSafe(
        "CREATE FUNCTION refuse_history() RETURNS trigger AS $$ BEGIN RAISE EXCEPTION 'history refused'; END $$ \
         LANGUAGE plpgsql; \
         CREATE TRIGGER refuse BEFORE INSERT ON job_history FOR EACH ROW EXECUTE FUNCTION refuse_history();"
            .to_string(),
    ))
    .execute(&pool)
    .await
    .unwrap();

    let result = store
        .act(job.id, &act(Step::Shortlist, station("scout")))
        .await;
    assert!(
        matches!(result, Err(Error::Database(_))),
        "the history insert fails"
    );
    let after = store.job(job.id).await.unwrap();
    assert_eq!(after.state.stage(), Stage::Found);
    assert_eq!(after.reason, job.reason, "the reason did not change either");
}

#[tokio::test]
async fn ac10_when_the_core_refuses_nothing_is_written() {
    let (store, options) = fresh("ac10 refused").await;
    let job = store
        .add(new_job("https://example.com/refused"))
        .await
        .unwrap();
    // Approve is yours, so you ask for it: a job in found cannot be approved, and the refusal writes nothing.
    let result = store.act(job.id, &act(Step::Approve, you())).await;
    assert!(matches!(
        result,
        Err(Error::Refused {
            refusal: Refusal::NotFrom { .. },
            ..
        })
    ));

    let pool = server_pool(options).await;
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM job_history WHERE job_id = $1")
        .bind(job.id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows, 1, "only the first change is in the history");
    assert_eq!(store.job(job.id).await.unwrap().state.stage(), Stage::Found);
}

#[tokio::test]
async fn ac11_approve_and_skip_at_the_same_moment_run_one_after_the_other() {
    let (store, options) = fresh("ac11").await;
    let id = to_awaiting(&store, "https://example.com/race-approve").await;
    let approve_move = act(Step::Approve, support::you());
    let skip_move = act(Step::Skip, support::you());
    let approve = store.act(id, &approve_move);
    let skip = store.act(id, &skip_move);
    let (approve, skip) = tokio::join!(approve, skip);
    // Approve then skip: both run, and skip sees ready. Skip then approve: approve is refused, because skipped is
    // not awaiting approval. Either way the history follows the stages one after the other.
    let final_job = store.job(id).await.unwrap();
    assert_eq!(final_job.state.stage(), Stage::Skipped);
    assert!(approve.is_ok() || matches!(approve, Err(Error::Refused { .. })));
    assert!(skip.is_ok());

    let pool = server_pool(options).await;
    let rows: Vec<(Option<String>, String)> = sqlx::query_as(
        "SELECT from_stage, to_stage FROM job_history WHERE job_id = $1 ORDER BY id",
    )
    .bind(id)
    .fetch_all(&pool)
    .await
    .unwrap();
    for pair in rows.windows(2) {
        assert_eq!(
            pair[1].0.as_deref(),
            Some(pair[0].1.as_str()),
            "each move starts where the one before ended"
        );
    }
    assert_eq!(
        rows.last().unwrap().1,
        "skipped",
        "the history matches the final stage"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn ac11_an_action_waits_for_the_row_lock_and_is_decided_on_the_stage_it_finds() {
    let (store, options) = fresh("ac11 lock").await;
    let id = to_awaiting(&store, "https://example.com/race-lock").await;
    let pool = server_pool(options).await;
    // Another transaction takes the row and moves the job to skipped, where approve is refused.
    let mut holder = pool.begin().await.unwrap();
    sqlx::query("SELECT id FROM jobs WHERE id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut *holder)
        .await
        .unwrap();
    let waiting = store.clone();
    let approve = tokio::spawn(async move { waiting.act(id, &act(Step::Approve, you())).await });
    // Half a second is far longer than the approve takes without a lock, so it must still be waiting now.
    std::thread::sleep(Duration::from_millis(500));
    assert!(!approve.is_finished(), "the action waits for the row lock");
    sqlx::query(
        "UPDATE jobs SET stage = 'skipped', left_for_skipped = 'awaiting_approval', entered_at_ms = 1 WHERE id = $1",
    )
    .bind(id)
    .execute(&mut *holder)
    .await
    .unwrap();
    holder.commit().await.unwrap();
    let result = approve.await.unwrap();
    assert!(
        matches!(
            result,
            Err(Error::Refused {
                refusal: Refusal::NotFrom {
                    stage: Stage::Skipped,
                    ..
                },
                ..
            })
        ),
        "approve is decided on the skipped stage, got {result:?}"
    );
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Skipped);
}

#[tokio::test]
async fn ac2_a_failed_shortlisted_job_restores_to_shortlisted() {
    let (store, _options) = fresh("ac2").await;
    let job = store.add(new_job("https://example.com/ac2")).await.unwrap();
    store
        .act(job.id, &act(Step::Shortlist, station("scout")))
        .await
        .unwrap();
    store
        .act(job.id, &act(Step::Fail, station("scout")))
        .await
        .unwrap();
    let back = store
        .act(job.id, &act(Step::Restore, support::you()))
        .await
        .unwrap();
    assert_eq!(back.state.stage(), Stage::Shortlisted);
}

#[tokio::test]
async fn ac4_a_job_that_may_have_been_submitted_is_not_restored_and_its_history_is_unchanged() {
    let (store, options) = fresh("ac4").await;
    let id = to_awaiting(&store, "https://example.com/ac4").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    store
        .act(id, &act(Step::StartSubmitting, station("filler")))
        .await
        .unwrap();
    store
        .act(id, &act(Step::NeedsYou, station("filler")))
        .await
        .unwrap();
    store.act(id, &act(Step::Skip, you())).await.unwrap();

    let pool = server_pool(options.clone()).await;
    let history_before: i64 =
        sqlx::query_scalar("SELECT count(*) FROM job_history WHERE job_id = $1")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
    let result = store.act(id, &act(Step::Restore, you())).await;
    assert!(matches!(
        result,
        Err(Error::Refused {
            refusal: Refusal::MaybeSubmitted { .. },
            ..
        })
    ));
    let job = store.job(id).await.unwrap();
    assert_eq!(job.state.stage(), Stage::Skipped);
    let history_after: i64 =
        sqlx::query_scalar("SELECT count(*) FROM job_history WHERE job_id = $1")
            .bind(id)
            .fetch_one(&pool)
            .await
            .unwrap();
    assert_eq!(history_before, history_after);
}

#[tokio::test]
async fn ac5_a_plain_reply_cannot_put_back_a_maybe_submitted_job_until_you_confirm_it_was_not_sent()
{
    let (store, _options) = fresh("ac5").await;
    let id = to_awaiting(&store, "https://example.com/ac5").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    store
        .act(id, &act(Step::StartSubmitting, station("filler")))
        .await
        .unwrap();
    store
        .act(id, &act(Step::NeedsYou, station("filler")))
        .await
        .unwrap();

    let refused = store.act(id, &act(Step::PutBack, you())).await;
    assert!(matches!(
        refused,
        Err(Error::Refused {
            refusal: Refusal::MaybeSubmitted { .. },
            ..
        })
    ));

    let ready = store.act(id, &act(Step::NotSent, you())).await.unwrap();
    assert_eq!(ready.state.stage(), Stage::Ready);
    assert!(!ready.state.maybe_submitted());

    store.act(id, &act(Step::Skip, you())).await.unwrap();
    let back = store.act(id, &act(Step::Restore, you())).await.unwrap();
    assert_eq!(back.state.stage(), Stage::AwaitingApproval);
}

#[tokio::test]
async fn ac7_nested_stages_restore_bring_back_and_put_back_in_turn() {
    let (store, _options) = fresh("ac7").await;
    let id = to_awaiting(&store, "https://example.com/ac7").await;
    store.act(id, &act(Step::SendBack, you())).await.unwrap();
    store
        .act(id, &act(Step::DraftWritten, station("writer")))
        .await
        .unwrap();
    store
        .act(id, &act(Step::ReviewPassed, station("reviewer")))
        .await
        .unwrap();
    store
        .act(id, &act(Step::NeedsYou, station("writer")))
        .await
        .unwrap();
    store.act(id, &act(Step::Save, you())).await.unwrap();
    store.act(id, &act(Step::Skip, you())).await.unwrap();

    let restored = store.act(id, &act(Step::Restore, you())).await.unwrap();
    assert_eq!(restored.state.stage(), Stage::Saved);
    let back = store.act(id, &act(Step::BringBack, you())).await.unwrap();
    assert_eq!(back.state.stage(), Stage::NeedsYou);
    let put = store.act(id, &act(Step::PutBack, you())).await.unwrap();
    assert_eq!(put.state.stage(), Stage::AwaitingApproval);
}

#[tokio::test]
async fn ac8_a_link_you_sent_that_a_rule_stops_goes_to_needs_you_then_found_without_that_rule() {
    let (store, _options) = fresh("ac8").await;
    let mut sent = new_job("https://example.com/ac8");
    sent.sent_by_you = true;
    sent.by = support::you();
    let job = store.add(sent).await.unwrap();
    let needs = store
        .act(
            job.id,
            &act(Step::Stopped(Rule::Location), station("scout")),
        )
        .await
        .unwrap();
    assert_eq!(needs.state.stage(), Stage::NeedsYou);
    assert_eq!(needs.state.stopped_by(), Some(Rule::Location));

    let found = store.act(job.id, &act(Step::PutBack, you())).await.unwrap();
    assert_eq!(found.state.stage(), Stage::Found);
    assert_eq!(found.state.overruled(), &[Rule::Location]);
    let again = store
        .act(
            job.id,
            &act(Step::Stopped(Rule::Location), station("scout")),
        )
        .await;
    assert!(matches!(
        again,
        Err(Error::Refused {
            refusal: Refusal::RuleOverruled(Rule::Location),
            ..
        })
    ));
}

#[tokio::test]
async fn a_job_that_waited_seven_days_is_skipped_by_the_clock_of_the_database() {
    let (store, options) = fresh("wait").await;
    let id = to_awaiting(&store, "https://example.com/wait").await;
    let too_soon = store
        .act(id, &act(Step::WaitedTooLong, station("scout")))
        .await;
    assert!(matches!(
        too_soon,
        Err(Error::Refused {
            refusal: Refusal::NotWaitedLongEnough,
            ..
        })
    ));

    // Move the entry time back by 8 days, so the database clock says it waited long enough.
    let pool = server_pool(options).await;
    sqlx::query("UPDATE jobs SET entered_at_ms = entered_at_ms - 8 * 86400000 WHERE id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    let skipped = store
        .act(id, &act(Step::WaitedTooLong, station("scout")))
        .await
        .unwrap();
    assert_eq!(skipped.state.stage(), Stage::Skipped);
}
