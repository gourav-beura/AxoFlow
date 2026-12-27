//! The one read for filling a form (docs/adr/0062-live-filling.md).

#![allow(
    clippy::unwrap_used,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_pipeline::claim::ApplyQueue;
use support::{fresh, new_job, owner, server_pool};

#[tokio::test]
async fn an_owners_job_is_read_with_its_board_requisition_and_queue_state() {
    let (store, options) = fresh("fill read").await;
    let pool = server_pool(options).await;
    let me = owner(&store).await;
    let id = store
        .add(new_job("https://example.com/fill-read"))
        .await
        .unwrap()
        .id;

    let before = store.fill_job(me.account_id, id).await.unwrap().unwrap();
    assert_eq!(before.platform, "greenhouse");
    assert_eq!(before.board, None);
    assert_eq!(before.requisition_id, None);
    assert_eq!(before.apply_queue, ApplyQueue::NotOffered);

    sqlx::query(
        "UPDATE postings SET board = 'greenhouse/acme', requisition_id = '4001' \
         WHERE id = (SELECT posting_id FROM jobs WHERE id = $1)",
    )
    .bind(id)
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE job_work SET held = true, listed = true WHERE job_id = $1")
        .bind(id)
        .execute(&pool)
        .await
        .unwrap();
    let held = store.fill_job(me.account_id, id).await.unwrap().unwrap();
    assert_eq!(held.board.as_deref(), Some("greenhouse/acme"));
    assert_eq!(held.requisition_id.as_deref(), Some("4001"));
    assert_eq!(held.apply_queue, ApplyQueue::CanAdd);

    assert_eq!(store.fill_job(me.account_id + 1, id).await.unwrap(), None);
    assert_eq!(store.fill_job(me.account_id, id + 1).await.unwrap(), None);
}
