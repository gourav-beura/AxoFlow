//! The board (AC2 and AC18's read side): the counts for one queue, the stage totals, the waiting list in pickup order,
//! and the expiry sweep that runs before a read.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::Pickup;
use axoflow_pipeline::claim::Queue;
use axoflow_pipeline::stage::Stage;
use support::{fresh, new_job, server_pool};

#[tokio::test]
async fn the_board_counts_waiting_paused_and_claimed_jobs_for_one_queue() {
    let (store, options) = fresh("board counts").await;
    let claimed = store
        .add(new_job("https://example.com/board-claimed"))
        .await
        .unwrap();
    let paused = store
        .add(new_job("https://example.com/board-paused"))
        .await
        .unwrap();
    let waiting = store
        .add(new_job("https://example.com/board-waiting"))
        .await
        .unwrap();
    store.claim_job(claimed.id, "loop").await.unwrap();
    store.set_job_paused(paused.id, true).await.unwrap();

    let board = store.board(Queue::Prepare).await.unwrap();
    assert_eq!(board.waiting, 1);
    assert_eq!(board.paused, 1);
    assert_eq!(board.being_worked, 1);
    assert_eq!(board.stages.len(), Stage::ALL.len());
    let found = board
        .stages
        .iter()
        .find(|(stage, _)| *stage == Stage::Found)
        .map(|(_, total)| *total);
    assert_eq!(found, Some(3));
    assert_eq!(
        board
            .first_waiting
            .iter()
            .map(|job| job.id)
            .collect::<Vec<_>>(),
        vec![waiting.id]
    );
    assert_eq!(board.settings.lease_seconds, 600);
    assert!(!board.cap_reached);

    let pool = server_pool(options).await;
    sqlx::query("UPDATE job_work SET lease_until = clock_timestamp() - interval '1 second' WHERE job_id = $1")
        .bind(claimed.id)
        .execute(&pool)
        .await
        .unwrap();
    let after = store.board(Queue::Prepare).await.unwrap();
    assert_eq!(
        after.being_worked, 0,
        "a lease that ran out is processed before the read"
    );
    assert_eq!(after.waiting, 2);
}

#[tokio::test]
async fn the_waiting_list_is_in_pickup_order_and_pickups_follow_it() {
    let (store, _options) = fresh("board order").await;
    let feed = store
        .add(new_job("https://example.com/order-feed"))
        .await
        .unwrap();
    let mut sent = new_job("https://example.com/order-sent");
    sent.sent_by_you = true;
    sent.by = axoflow_pipeline::stage::Actor::You;
    let sent = store.add(sent).await.unwrap();
    let board = store.board(Queue::Prepare).await.unwrap();
    let order: Vec<i64> = board.first_waiting.iter().map(|job| job.id).collect();
    assert_eq!(order, vec![sent.id, feed.id]);
    match store.claim_next(Queue::Prepare, "loop").await.unwrap() {
        Pickup::Claimed { claim, .. } => assert_eq!(claim.job.id, sent.id),
        other => panic!("expected a claim, got {other:?}"),
    }
}

/// The tools server's board names a pulled job as its board sent it, or the web name tidied
/// (docs/adr/0064-readable-company-names.md, AC6), and the stored company is left as it is.
#[tokio::test]
async fn the_board_names_a_pulled_job_as_the_name_its_board_sent() {
    let (store, _options) = fresh("board names").await;
    let mut pulled = new_job("https://example.com/board-sent-name");
    pulled.posting.source = "company board".into();
    pulled.posting.company = Some("adaptivesecurity".into());
    pulled.posting.company_name = Some("Adaptive Security".into());
    store.add(pulled).await.unwrap();
    let mut untidied = new_job("https://example.com/board-web-name");
    untidied.posting.source = "company board".into();
    untidied.posting.company = Some("abby-care".into());
    store.add(untidied).await.unwrap();

    let board = store.board(Queue::Prepare).await.unwrap();
    let mut names: Vec<Option<String>> = board
        .first_waiting
        .iter()
        .map(|job| job.company.clone())
        .collect();
    names.sort();
    assert_eq!(
        names,
        [
            Some("Abby Care".to_string()),
            Some("Adaptive Security".to_string())
        ]
    );
}
