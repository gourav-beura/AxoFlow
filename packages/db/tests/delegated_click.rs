//! Stage writes of a delegated click (docs/adr/0079-delegated-submit-click.md). No browser runs.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_pipeline::stage::{Stage, Step};
use support::{act, fresh, owner, to_awaiting, you};

#[tokio::test]
async fn start_submitting_marks_maybe_submitted_without_a_claim() {
    let (store, _) = fresh("delegated click start").await;
    let me = owner(&store).await;
    let id = to_awaiting(&store, "https://example.com/delegated-click").await;
    store.act(id, &act(Step::Approve, you())).await.unwrap();
    let job = store.delegated_start_submitting(&me, id).await.unwrap();
    assert_eq!(job.state.stage(), Stage::Submitting);
    assert!(job.state.maybe_submitted());
    assert!(store.delegated_started(id).await.unwrap());
}
