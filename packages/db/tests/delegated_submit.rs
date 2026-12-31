//! The per-account delegated-submit setting (docs/adr/0078-delegated-submit-gate.md).

#![allow(
    clippy::unwrap_used,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use support::{fresh, owner};

#[tokio::test]
async fn a_new_account_starts_with_delegated_submit_off() {
    let (store, _) = fresh("delegated default").await;
    let me = owner(&store).await;
    assert_eq!(store.delegated_submit(&me).await.unwrap(), "off");
    store.set_delegated_submit(&me, "dry_run").await.unwrap();
    assert_eq!(store.delegated_submit(&me).await.unwrap(), "dry_run");
}
