//! AC12: `add-test-jobs` adds the fixed set, reaches each stage through the rules, and a second run changes nothing.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_backend::test_jobs::{TEST_STATION, add_test_jobs};
use axoflow_pipeline::stage::Stage;
use support::fresh;

#[tokio::test]
async fn the_test_set_covers_every_stage_the_board_shows_and_a_second_run_changes_nothing() {
    let (store, options) = fresh("test jobs").await;
    let first = add_test_jobs(&store).await.unwrap();
    assert_eq!((first.added, first.already_there), (8, 0));

    let listing = store.list_jobs().await.unwrap();
    assert_eq!(listing.jobs.len(), 8);
    let stages: Vec<Stage> = listing
        .jobs
        .iter()
        .map(|view| view.job.state.stage())
        .collect();
    for wanted in [
        Stage::Found,
        Stage::Shortlisted,
        Stage::AwaitingApproval,
        Stage::NeedsYou,
        Stage::Saved,
        Stage::Skipped,
        Stage::Submitted,
    ] {
        assert!(
            stages.contains(&wanted),
            "no test job in {}",
            wanted.as_str()
        );
    }
    assert_eq!(listing.jobs.iter().filter(|view| view.paused).count(), 1);
    assert_eq!(
        listing
            .jobs
            .iter()
            .filter(|view| view.job.state.guided())
            .count(),
        1
    );
    let full = listing
        .jobs
        .iter()
        .find(|view| view.job.posting.location.is_some())
        .unwrap();
    let full_page = store.job_detail(full.job.id).await.unwrap().unwrap();
    assert!(full_page.view.job.posting.description.is_some());
    assert!(full.job.posting.posted_at.is_some());
    assert!(full.job.posting.salary.is_some());
    assert!(
        listing
            .jobs
            .iter()
            .filter_map(|view| view.job.posting.company.as_deref())
            .all(|company| company.ends_with("(test)"))
    );
    assert!(
        listing
            .jobs
            .iter()
            .filter(|view| view.job.posting.company.is_none())
            .all(|view| view.job.posting.title.is_none())
    );
    assert!(
        listing
            .jobs
            .iter()
            .all(|view| view.job.posting.url.starts_with("https://example.com/"))
    );
    let now = store
        .board(axoflow_pipeline::claim::Queue::Prepare)
        .await
        .unwrap()
        .sent_today;
    assert_eq!(now, 0);

    let mut rows = Vec::new();
    for view in &listing.jobs {
        let detail = store.job_detail(view.job.id).await.unwrap().unwrap();
        for row in &detail.history {
            assert!(
                row.who == TEST_STATION || row.who == "you" || row.who == "scout",
                "unexpected actor {}",
                row.who
            );
        }
        rows.push(detail.history.len());
    }

    let pool = support::server_pool(options).await;
    let counted = |pool: sqlx::PgPool| async move {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM job_history")
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    let history_before = counted(pool.clone()).await;

    let second = add_test_jobs(&store).await.unwrap();
    assert_eq!((second.added, second.already_there), (0, 8));
    assert_eq!(store.list_jobs().await.unwrap().jobs.len(), 8);
    assert_eq!(counted(pool).await, history_before);
    assert!(rows.iter().all(|count| *count >= 1));
}
