//! The record of a form you took over (docs/adr/0065-take-over.md), against the database.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{Error, Owner, Pickup, Store};
use axoflow_pipeline::answers::{Change, Reply};
use axoflow_pipeline::claim::{ApplyQueue, Queue, QueueRequest, TakenOver};
use axoflow_pipeline::stage::{Stage, Step};
use sqlx::Row;
use sqlx::postgres::PgPool;
use support::{account, act, fresh, new_job, owner, server_pool, station};

/// A store with a signed-in first account that has a saved title, and a job it applied to.
async fn applied(name: &str) -> (Store, PgPool, Owner, i64) {
    let (store, options) = fresh(name).await;
    let me = owner(&store).await;
    store
        .save_answers(
            &me,
            vec![Change {
                question: "target_titles".into(),
                country: None,
                from: None,
                to: Some(Reply::Answered {
                    values: vec!["Engineer".into()],
                }),
            }],
        )
        .await
        .unwrap();
    let pool = server_pool(options).await;
    let id = store
        .add(new_job(&format!(
            "https://example.com/{}",
            name.replace(' ', "-")
        )))
        .await
        .unwrap()
        .id;
    sqlx::query("UPDATE job_work SET held = true, listed = true WHERE job_id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    store
        .apply_queue_move(&me, id, QueueRequest::Add)
        .await
        .unwrap();
    (store, pool, me, id)
}

async fn row(pool: &PgPool, id: i64) -> (Option<String>, Option<i64>, String, bool, bool) {
    let row = sqlx::query(
        "SELECT w.take_over, w.taken_over_at_ms, j.stage, w.released_for_writing, j.maybe_submitted \
         FROM jobs j JOIN job_work w ON w.job_id = j.id WHERE j.id = $1",
    )
    .bind(id)
    .fetch_one(pool)
    .await
    .unwrap();
    (row.get(0), row.get(1), row.get(2), row.get(3), row.get(4))
}

async fn history(pool: &PgPool, id: i64) -> Vec<(String, String, String, String)> {
    sqlx::query_as::<_, (String, String, String, String)>(
        "SELECT action, who, to_stage, reason FROM job_history WHERE job_id = $1 ORDER BY id",
    )
    .bind(id)
    .fetch_all(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn taking_over_a_shortlisted_job_keeps_it_started() {
    let (store, pool, me, id) = applied("take over stays started").await;
    let before = store.fill_job(me.account_id, id).await.unwrap().unwrap();
    assert_eq!(before.apply_queue, ApplyQueue::Started);
    store.take_over(&me, id).await.unwrap();
    let (state, _, stage, released, _) = row(&pool, id).await;
    assert_eq!(state.as_deref(), Some("open"));
    assert_eq!(stage.as_str(), "shortlisted");
    assert!(
        released,
        "taking over does not un-release a shortlisted job"
    );
    let job = store.fill_job(me.account_id, id).await.unwrap().unwrap();
    assert_eq!(job.apply_queue, ApplyQueue::Started);
    assert_eq!(job.taken_over, Some(TakenOver::Open));
    // The open take-over, not the queue, is what stops the Writer.
    assert!(matches!(
        store.claim_job(id, "writer").await,
        Err(Error::NotInQueue { .. })
    ));
}

#[tokio::test]
async fn taking_over_is_saved_for_good_and_ends_the_letter_writing() {
    let (store, pool, me, id) = applied("take over save").await;
    store.take_over(&me, id).await.unwrap();
    let (state, at, stage, released, maybe) = row(&pool, id).await;
    assert_eq!(state.as_deref(), Some("open"));
    assert!(at.is_some());
    assert_eq!(
        (stage.as_str(), released, maybe),
        ("shortlisted", true, false)
    );
    let last = history(&pool, id).await.pop().unwrap();
    assert_eq!(
        (last.0.as_str(), last.1.as_str(), last.2.as_str()),
        ("took_over", "you", "shortlisted")
    );
    let rows = history(&pool, id).await.len();
    // Taking it over again writes nothing.
    store.take_over(&me, id).await.unwrap();
    assert_eq!(history(&pool, id).await.len(), rows);
    let job = store.fill_job(me.account_id, id).await.unwrap().unwrap();
    assert_eq!(job.taken_over, Some(TakenOver::Open));

    let other = account(&store, "other@example.com", [9; 32]).await;
    assert!(matches!(
        store.take_over(&other, id).await,
        Err(Error::NotFound { .. })
    ));
}

#[tokio::test]
async fn while_it_asks_nothing_takes_it_back_writes_its_letter_or_claims_it() {
    let (store, pool, me, id) = applied("take over blocks").await;
    store.take_over(&me, id).await.unwrap();
    store.take_over_sent(id).await.unwrap();
    assert_eq!(row(&pool, id).await.0.as_deref(), Some("asked"));
    let back = store
        .apply_queue_move(&me, id, QueueRequest::TakeBack)
        .await;
    assert!(
        matches!(back, Err(Error::NotInApplyQueue { .. })),
        "{back:?}"
    );
    // Apply again changes nothing.
    let before = history(&pool, id).await.len();
    store
        .apply_queue_move(&me, id, QueueRequest::Add)
        .await
        .unwrap();
    assert_eq!(history(&pool, id).await.len(), before);
    // Even released again, as asking for the letter once more would, no queue hands it out.
    sqlx::query("UPDATE job_work SET released_for_writing = true WHERE job_id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    assert!(matches!(
        store.claim_job(id, "writer").await,
        Err(Error::NotInQueue { .. })
    ));
    assert!(matches!(
        store.claim_next(Queue::Prepare, "writer").await,
        Ok(Pickup::Nothing { .. })
    ));
    let asked = store.asked_jobs(me.account_id).await.unwrap();
    assert_eq!(asked.len(), 1);
    assert_eq!(asked[0].id, id);
}

#[tokio::test]
async fn yes_submits_it_as_you_and_keeps_it_on_the_list_after_its_board_drops_it() {
    let (store, pool, me, id) = applied("take over yes").await;
    store.take_over(&me, id).await.unwrap();
    store.take_over_sent(id).await.unwrap();
    store.take_over_answer(&me, id, true).await.unwrap();
    let (state, at, stage, released, maybe) = row(&pool, id).await;
    assert_eq!(state.as_deref(), Some("submitted"));
    assert!(at.is_some());
    assert_eq!(
        (stage.as_str(), released, maybe),
        ("submitted", false, true)
    );
    let last = history(&pool, id).await.pop().unwrap();
    assert_eq!(
        (last.0.as_str(), last.1.as_str()),
        ("you_submitted_form", "you")
    );
    // The same answer again writes nothing; the other one is refused.
    let rows = history(&pool, id).await.len();
    store.take_over_answer(&me, id, true).await.unwrap();
    assert_eq!(history(&pool, id).await.len(), rows);
    assert!(store.take_over_answer(&me, id, false).await.is_err());
    assert!(store.take_over(&me, id).await.is_err());
    for request in [QueueRequest::Add, QueueRequest::TakeBack] {
        assert!(
            store.apply_queue_move(&me, id, request).await.is_err(),
            "{request:?}"
        );
    }
    let job = store.fill_job(me.account_id, id).await.unwrap().unwrap();
    assert_eq!(job.apply_queue, ApplyQueue::NotOffered);

    sqlx::query("UPDATE job_work SET listed = false WHERE job_id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    let listing = store.list_jobs(me.account_id).await.unwrap();
    let view = listing.jobs.iter().find(|view| view.job.id == id).unwrap();
    assert_eq!(view.taken_over, Some(TakenOver::Submitted));
    assert_eq!(view.job.state.stage(), Stage::Submitted);
    assert!(view.submitted_at_ms.is_some());
}

#[tokio::test]
async fn no_leaves_the_stage_and_keeps_the_fact_that_it_was_taken_over() {
    let (store, pool, me, id) = applied("take over no").await;
    store
        .act(id, &act(Step::DraftWritten, station("writer")))
        .await
        .unwrap();
    store.take_over(&me, id).await.unwrap();
    store.take_over_sent(id).await.unwrap();
    store.take_over_answer(&me, id, false).await.unwrap();
    let (state, at, stage, released, maybe) = row(&pool, id).await;
    assert_eq!(state.as_deref(), Some("not_submitted"));
    assert!(at.is_some());
    assert!(
        released,
        "saying it did not go through returns the job to where it was"
    );
    assert_eq!((stage.as_str(), maybe), ("drafted", false));
    let last = history(&pool, id).await.pop().unwrap();
    assert_eq!(
        (last.0.as_str(), last.1.as_str(), last.2.as_str()),
        ("not_submitted", "you", "drafted")
    );
    // It can be taken back and taken over again, and the first time stays.
    store.take_over(&me, id).await.unwrap();
    assert_eq!(row(&pool, id).await.1, at);
}

#[tokio::test]
async fn nothing_sent_releases_it_and_a_restart_asks_about_an_open_one() {
    let (store, pool, me, id) = applied("take over unsent").await;
    store.take_over(&me, id).await.unwrap();
    store.take_over_unsent(id).await.unwrap();
    let (state, _, _, released, _) = row(&pool, id).await;
    assert_eq!(state.as_deref(), Some("not_submitted"));
    assert!(
        released,
        "a close with nothing sent releases the job so it can be filled again"
    );
    let last = history(&pool, id).await.pop().unwrap();
    assert_eq!(
        (last.0.as_str(), last.1.as_str()),
        ("not_submitted", "AxoFlow")
    );
    assert!(store.take_over_answer(&me, id, true).await.is_err());

    store.take_over(&me, id).await.unwrap();
    store.take_overs_unknown().await.unwrap();
    assert_eq!(row(&pool, id).await.0.as_deref(), Some("asked"));
    // Once it asks, a close with nothing seen releases nothing.
    store.take_over_unsent(id).await.unwrap();
    assert_eq!(row(&pool, id).await.0.as_deref(), Some("asked"));
}
