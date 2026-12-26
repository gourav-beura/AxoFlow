//! The reads for the dashboard API: the list in update order, the job page with its history, the submitted time, and a
//! stored row the rules refuse, which the list leaves out and the page reports.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{Error, StoredProblem};
use axoflow_pipeline::stage::{Stage, StateError, Step};
use support::{act, fresh, new_job, owner, server_pool, station, to_awaiting, you};

#[tokio::test]
async fn an_empty_database_lists_no_jobs() {
    let (store, _) = fresh("listing empty").await;
    let me = owner(&store).await.account_id;
    let listing = store.list_jobs(me).await.unwrap();
    assert!(listing.jobs.is_empty());
    assert!(listing.unreadable.is_empty());
}

#[tokio::test]
async fn the_list_is_newest_update_first_and_carries_the_pause_flag() {
    let (store, options) = fresh("listing order").await;
    let me = owner(&store).await.account_id;
    let first = store
        .add(new_job("https://example.com/list-first"))
        .await
        .unwrap();
    let second = store
        .add(new_job("https://example.com/list-second"))
        .await
        .unwrap();
    store.set_job_paused(first.id, true).await.unwrap();
    // Move the first job's update time later than the second's, so it leads the list.
    let pool = server_pool(options).await;
    sqlx::query("UPDATE jobs SET updated_at = clock_timestamp() + interval '1 hour' WHERE id = $1")
        .bind(first.id)
        .execute(&pool)
        .await
        .unwrap();

    let listing = store.list_jobs(me).await.unwrap();
    let ids: Vec<i64> = listing.jobs.iter().map(|view| view.job.id).collect();
    assert_eq!(ids, vec![first.id, second.id]);
    assert!(listing.jobs[0].paused);
    assert!(!listing.jobs[1].paused);
    assert!(listing.jobs[0].updated_at_ms > listing.jobs[1].updated_at_ms);
}

#[tokio::test]
async fn jobs_with_the_same_update_time_are_listed_highest_id_first() {
    let (store, options) = fresh("listing tie").await;
    let me = owner(&store).await.account_id;
    let mut added = Vec::new();
    for url in ["tie-first", "tie-second", "tie-third"] {
        let job = store
            .add(new_job(&format!("https://example.com/list-{url}")))
            .await
            .unwrap();
        added.push(job.id);
    }
    // One statement, so every row gets the same update time.
    let pool = server_pool(options).await;
    sqlx::query("UPDATE jobs SET updated_at = statement_timestamp()")
        .execute(&pool)
        .await
        .unwrap();

    let listing = store.list_jobs(me).await.unwrap();
    assert!(
        listing
            .jobs
            .windows(2)
            .all(|pair| pair[0].updated_at_ms == pair[1].updated_at_ms)
    );
    let ids: Vec<i64> = listing.jobs.iter().map(|view| view.job.id).collect();
    added.reverse();
    assert_eq!(ids, added);
}

#[tokio::test]
async fn the_list_reads_no_description_but_the_page_does() {
    let (store, _) = fresh("listing description").await;
    let me = owner(&store).await.account_id;
    let mut new = new_job("https://example.com/list-description");
    new.posting.description = Some("A stored description".into());
    let job = store.add(new).await.unwrap();

    let listing = store.list_jobs(me).await.unwrap();
    assert_eq!(listing.jobs[0].job.posting.description, None);
    let detail = store.job_detail(me, job.id).await.unwrap().unwrap();
    assert_eq!(
        detail.view.job.posting.description.as_deref(),
        Some("A stored description")
    );
}

#[tokio::test]
async fn the_page_returns_the_history_oldest_first_with_the_stage() {
    let (store, _) = fresh("listing history").await;
    let me = owner(&store).await.account_id;
    let id = to_awaiting(&store, "https://example.com/list-history").await;
    let detail = store.job_detail(me, id).await.unwrap().unwrap();
    assert_eq!(detail.view.job.state.stage(), Stage::AwaitingApproval);
    assert_eq!(detail.history.len(), 4);
    assert_eq!(detail.history[0].action, "added");
    assert!(
        detail
            .history
            .windows(2)
            .all(|pair| pair[0].at_ms <= pair[1].at_ms)
    );
}

#[tokio::test]
async fn a_job_that_is_not_stored_has_no_page() {
    let (store, _) = fresh("listing missing").await;
    let me = owner(&store).await.account_id;
    assert!(store.job_detail(me, 999_999).await.unwrap().is_none());
}

#[tokio::test]
async fn a_stored_row_the_rules_refuse_is_left_out_of_the_list_and_named() {
    let (store, options) = fresh("listing unreadable").await;
    let me = owner(&store).await.account_id;
    let good = store
        .add(new_job("https://example.com/list-good"))
        .await
        .unwrap();
    let pool = server_pool(options).await;
    let bad = support::raw_insert_with(
        &pool,
        "https://example.com/list-bad",
        "failed",
        Some("with_you"),
        false,
        true,
    )
    .await
    .unwrap();
    sqlx::query("UPDATE jobs SET account_id = $1 WHERE id = $2")
        .bind(me)
        .bind(bad)
        .execute(&pool)
        .await
        .unwrap();

    let listing = store.list_jobs(me).await.unwrap();
    assert_eq!(listing.unreadable, vec![bad]);
    assert_eq!(
        listing
            .jobs
            .iter()
            .map(|view| view.job.id)
            .collect::<Vec<_>>(),
        vec![good.id]
    );
    match store.job_detail(me, bad).await {
        Err(Error::StoredState { id, problem }) => {
            assert_eq!(id, bad);
            assert!(matches!(
                problem,
                StoredProblem::State(StateError::StageLeft(_))
            ));
        }
        other => panic!("expected a stored state error, got {other:?}"),
    }
}

/// Moves a fresh job to submitted through the stage rules: approved, started by the filler, confirmed seen.
async fn to_submitted(store: &axoflow_db::Store, url: &str) -> i64 {
    let id = to_awaiting(store, url).await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let claim = store.claim_job(id, "test-loop").await.unwrap();
    store
        .start_submitting(id, claim.number, station("filler"), "test start")
        .await
        .unwrap();
    store
        .report(
            id,
            claim.number,
            &act(Step::ConfirmationSeen, station("filler")),
        )
        .await
        .unwrap();
    id
}

#[tokio::test]
async fn the_submitted_time_is_set_only_in_submitted_and_confirmed() {
    let (store, _) = fresh("listing submitted").await;
    let me = owner(&store).await.account_id;
    let waiting = to_awaiting(&store, "https://example.com/list-not-submitted").await;
    let sent = to_submitted(&store, "https://example.com/list-submitted").await;
    let listing = store.list_jobs(me).await.unwrap();
    let view_of = |id: i64| listing.jobs.iter().find(|view| view.job.id == id).unwrap();
    assert_eq!(view_of(waiting).submitted_at_ms, None);
    let sent_view = view_of(sent);
    assert_eq!(sent_view.job.state.stage(), Stage::Submitted);
    assert!(sent_view.submitted_at_ms.is_some());
    let detail = store.job_detail(me, sent).await.unwrap().unwrap();
    let submitted_row = detail
        .history
        .iter()
        .rev()
        .find(|row| row.action == "confirmation_seen")
        .unwrap();
    assert_eq!(detail.view.submitted_at_ms, Some(submitted_row.at_ms));
}
