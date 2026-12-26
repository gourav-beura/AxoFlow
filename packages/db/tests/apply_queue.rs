//! Your two apply-queue moves against the database (docs/adr/0060-apply-queue.md): what each writes, that a queued job
//! is in no queue and cannot be submitted, two presses at once, the other account, and the list's limit and order.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{Error, Owner, PULLED_LIMIT, Pickup, Store};
use axoflow_pipeline::answers::{Change, Reply};
use axoflow_pipeline::claim::{Queue, QueueRequest};
use axoflow_pipeline::stage::{Stage, Step};
use sqlx::postgres::PgPool;
use support::{account, act, fresh, new_job, owner, server_pool, station, you};

const ADDED: &str = "You added it to the apply queue. Nothing is being applied yet.";
const TAKEN_BACK: &str = "You took it out of the apply queue.";

async fn set_titles(store: &Store, who: &Owner) {
    store
        .save_answers(
            who,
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
}

/// As a job queued before letters were written: queued and not released.
async fn unreleased(pool: &PgPool, id: i64) {
    sqlx::query("UPDATE job_work SET released_for_writing = false WHERE job_id = $1")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
}

/// A store with a signed-in first account that has a saved title, and a pool to set what a pull would set.
async fn setup(name: &str) -> (Store, PgPool, Owner) {
    let (store, options) = fresh(name).await;
    let me = owner(&store).await;
    set_titles(&store, &me).await;
    (store, server_pool(options).await, me)
}

async fn flags(pool: &PgPool, id: i64, held: bool, listed: bool) {
    sqlx::query("UPDATE job_work SET held = $2, listed = $3 WHERE job_id = $1")
        .bind(id)
        .bind(held)
        .bind(listed)
        .execute(pool)
        .await
        .unwrap();
}

/// A job of the first account as a pull leaves it: found, held and listed.
async fn pulled(store: &Store, pool: &PgPool, name: &str) -> i64 {
    let id = store
        .add(new_job(&format!("https://example.com/queue-{name}")))
        .await
        .unwrap()
        .id;
    flags(pool, id, true, true).await;
    id
}

async fn press(store: &Store, me: &Owner, id: i64, request: QueueRequest) -> Result<(), Error> {
    store.apply_queue_move(me, id, request).await
}

/// The job's history as who, action and words.
async fn history(store: &Store, me: &Owner, id: i64) -> Vec<(String, String, String)> {
    store
        .job_detail(me.account_id, id)
        .await
        .unwrap()
        .unwrap()
        .history
        .into_iter()
        .map(|row| (row.who, row.action, row.reason))
        .collect()
}

async fn shown(store: &Store, me: &Owner) -> Vec<i64> {
    store
        .list_jobs(me.account_id)
        .await
        .unwrap()
        .jobs
        .iter()
        .map(|view| view.job.id)
        .collect()
}

fn refused(result: Result<(), Error>) {
    assert!(
        matches!(result, Err(Error::NotInApplyQueue { .. })),
        "{result:?}"
    );
}

#[tokio::test]
async fn ac1_ac4_each_move_writes_the_stage_and_one_history_row_and_keeps_the_match_reason() {
    let (store, pool, me) = setup("queue moves").await;
    let id = pulled(&store, &pool, "a").await;

    press(&store, &me, id, QueueRequest::Add).await.unwrap();
    let view = store
        .job_detail(me.account_id, id)
        .await
        .unwrap()
        .unwrap()
        .view;
    assert_eq!(view.job.state.stage(), Stage::Shortlisted);
    assert!(view.held && view.listed);
    assert_eq!(view.job.reason, "found by the feed");
    let rows = history(&store, &me, id).await;
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[1], ("you".into(), "shortlist".into(), ADDED.into()));

    press(&store, &me, id, QueueRequest::TakeBack)
        .await
        .unwrap();
    let view = store
        .job_detail(me.account_id, id)
        .await
        .unwrap()
        .unwrap()
        .view;
    assert_eq!(view.job.state.stage(), Stage::Found);
    assert!(view.held);
    assert_eq!(view.job.reason, "found by the feed");
    let rows = history(&store, &me, id).await;
    assert_eq!(rows.len(), 3);
    assert_eq!(
        rows[2],
        ("you".into(), "take_back".into(), TAKEN_BACK.into())
    );
    press(&store, &me, id, QueueRequest::Add).await.unwrap();
}

#[tokio::test]
async fn ac2_ac3_no_queue_takes_a_queued_job_and_it_cannot_be_submitted() {
    let (store, pool, me) = setup("queue held").await;
    let id = pulled(&store, &pool, "a").await;
    press(&store, &me, id, QueueRequest::Add).await.unwrap();
    unreleased(&pool, id).await;
    let before = history(&store, &me, id).await;

    for queue in [Queue::Prepare, Queue::Apply] {
        assert!(matches!(
            store.claim_next(queue, "loop").await.unwrap(),
            Pickup::Nothing { .. }
        ));
        assert_eq!(store.board(queue).await.unwrap().waiting, 0);
    }
    assert!(matches!(
        store.claim_job(id, "loop").await,
        Err(Error::NotInQueue { .. })
    ));
    assert!(store.expire_leases().await.unwrap().is_empty());
    for step in [Step::Approve, Step::FilledInDryRun, Step::YouSubmitted] {
        assert!(matches!(
            store.act(id, &act(step, you())).await,
            Err(Error::Refused { .. })
        ));
    }
    assert!(
        store
            .start_submitting(id, 1, station("worker"), "start")
            .await
            .is_err()
    );
    assert!(!store.job_work(id).await.unwrap().claimed);
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::Shortlisted
    );
    assert_eq!(history(&store, &me, id).await, before);
}

#[tokio::test]
async fn ac6_two_presses_at_once_write_one_row() {
    let (store, pool, me) = setup("queue twice").await;
    let id = pulled(&store, &pool, "a").await;
    for (request, rows) in [(QueueRequest::Add, 2), (QueueRequest::TakeBack, 3)] {
        let (first, second) = tokio::join!(
            press(&store, &me, id, request),
            press(&store, &me, id, request)
        );
        first.unwrap();
        second.unwrap();
        assert_eq!(history(&store, &me, id).await.len(), rows);
    }
}

#[tokio::test]
async fn ac7_ac9_a_job_that_cannot_be_moved_is_refused_and_nothing_is_written() {
    let (store, pool, me) = setup("queue refused").await;
    let skipped = pulled(&store, &pool, "skipped").await;
    store.act(skipped, &act(Step::Skip, you())).await.unwrap();
    let free = pulled(&store, &pool, "free").await;
    flags(&pool, free, false, true).await;
    let gone = pulled(&store, &pool, "gone").await;
    flags(&pool, gone, true, false).await;

    for (id, request) in [
        (skipped, QueueRequest::Add),
        (skipped, QueueRequest::TakeBack),
        (free, QueueRequest::Add),
        (gone, QueueRequest::Add),
    ] {
        let before = history(&store, &me, id).await;
        let stage = store.job(id).await.unwrap().state.stage();
        refused(press(&store, &me, id, request).await);
        assert_eq!(history(&store, &me, id).await, before);
        assert_eq!(store.job(id).await.unwrap().state.stage(), stage);
    }
}

#[tokio::test]
async fn ac8_another_account_and_an_ended_session_write_nothing() {
    let (store, pool, me) = setup("queue accounts").await;
    let id = pulled(&store, &pool, "a").await;
    let other = account(&store, "other@example.com", [2; 32]).await;
    // The other account's own job for the same posting, as a pull for it would leave it.
    let theirs: i64 = sqlx::query_scalar(
        "INSERT INTO jobs (posting_id, account_id, reason, stage, guided, sent_by_you, maybe_submitted, \
         review_rounds, approved, entered_at_ms) SELECT posting_id, $2, 'found by the feed', 'found', false, false, \
         false, 0, false, 1000 FROM jobs WHERE id = $1 RETURNING id",
    )
    .bind(id)
    .bind(other.account_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    flags(&pool, theirs, true, true).await;
    press(&store, &me, id, QueueRequest::Add).await.unwrap();
    assert_eq!(store.job(theirs).await.unwrap().state.stage(), Stage::Found);
    assert!(history(&store, &other, theirs).await.is_empty());
    press(&store, &me, id, QueueRequest::TakeBack)
        .await
        .unwrap();
    for request in [QueueRequest::Add, QueueRequest::TakeBack] {
        assert!(matches!(
            press(&store, &other, id, request).await,
            Err(Error::NotFound { .. })
        ));
        assert!(matches!(
            press(&store, &me, id + 1000, request).await,
            Err(Error::NotFound { .. })
        ));
    }
    store.end_session(me.session).await.unwrap();
    assert!(matches!(
        press(&store, &me, id, QueueRequest::Add).await,
        Err(Error::SignedOut)
    ));
    assert_eq!(store.job(id).await.unwrap().state.stage(), Stage::Found);
}

#[tokio::test]
async fn ac10_a_queued_job_stays_in_the_list_when_it_is_no_longer_listed_or_wanted() {
    let (store, pool, me) = setup("queue unlisted").await;
    let queued = pulled(&store, &pool, "queued").await;
    let found = pulled(&store, &pool, "found").await;
    press(&store, &me, queued, QueueRequest::Add).await.unwrap();
    flags(&pool, queued, true, false).await;
    flags(&pool, found, true, false).await;
    assert_eq!(shown(&store, &me).await, vec![queued]);
    sqlx::query("DELETE FROM application_answers")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(shown(&store, &me).await, vec![queued]);
    // Asking again is not a refusal, and taking it back needs no listing.
    press(&store, &me, queued, QueueRequest::Add).await.unwrap();
    press(&store, &me, queued, QueueRequest::TakeBack)
        .await
        .unwrap();
    assert!(shown(&store, &me).await.is_empty());
    assert_eq!(store.job(queued).await.unwrap().state.stage(), Stage::Found);
}

#[tokio::test]
async fn ac11_queued_jobs_are_outside_the_limit_and_keep_their_place() {
    let (store, pool, me) = setup("queue limit").await;
    let mut ids = Vec::new();
    for number in 0..PULLED_LIMIT + 2 {
        let mut new = new_job(&format!("https://example.com/limit-{number}"));
        new.posting.posted_at = Some((1_700_000_000_000_i64 + number * 1000) as f64);
        let id = store.add(new).await.unwrap().id;
        flags(&pool, id, true, true).await;
        ids.push(id);
    }
    ids.reverse();
    let full = store.list_jobs(me.account_id).await.unwrap();
    assert_eq!(full.not_shown, 2);
    // Neither is the newest, so a list that put queued jobs first would differ. The oldest is past the limit.
    let (middle, oldest) = (ids[ids.len() / 2], ids[ids.len() - 1]);
    press(&store, &me, middle, QueueRequest::Add).await.unwrap();
    press(&store, &me, oldest, QueueRequest::Add).await.unwrap();
    let listing = store.list_jobs(me.account_id).await.unwrap();
    assert_eq!(listing.not_shown, 0);
    assert_eq!(shown(&store, &me).await, ids);
}
