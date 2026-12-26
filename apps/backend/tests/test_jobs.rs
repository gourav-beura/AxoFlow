//! AC12: `add-test-jobs` adds the fixed set, reaches each stage through the rules, and a second run changes nothing. The
//! command itself refuses, and writes nothing, unless the stand-in stations are set.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_backend::test_jobs::{TEST_STATION, add_test_jobs, remove_test_jobs};
use axoflow_pipeline::stage::Stage;
use support::{fresh, sign_in};

#[tokio::test]
async fn the_test_set_covers_every_stage_the_board_shows_and_a_second_run_changes_nothing() {
    let (store, options) = fresh("test jobs").await;
    let me = sign_in(&store).await.account_id;
    let first = add_test_jobs(&store).await.unwrap();
    assert_eq!((first.added, first.already_there), (8, 0));

    let listing = store.list_jobs(me).await.unwrap();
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
    let full_page = store.job_detail(me, full.job.id).await.unwrap().unwrap();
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
        let detail = store.job_detail(me, view.job.id).await.unwrap().unwrap();
        for row in &detail.history {
            assert!(
                row.who == TEST_STATION || row.who == "you",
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
    assert_eq!(store.list_jobs(me).await.unwrap().jobs.len(), 8);
    assert_eq!(counted(pool).await, history_before);
    assert!(rows.iter().all(|count| *count >= 1));
}

/// Job ingest AC16: the removal takes the test jobs with their rows and postings and nothing else, and a second one
/// takes nothing.
#[tokio::test]
async fn removing_the_test_jobs_leaves_every_other_job() {
    let (store, options) = fresh("test jobs removed").await;
    let me = sign_in(&store).await.account_id;
    add_test_jobs(&store).await.unwrap();
    let kept = store
        .add(support::new_job("https://example.com/kept"))
        .await
        .unwrap();

    assert_eq!(remove_test_jobs(&store).await, Ok(8));
    assert_eq!(remove_test_jobs(&store).await, Ok(0));

    let jobs = store.list_jobs(me).await.unwrap().jobs;
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].job.id, kept.id);
    let pool = support::server_pool(options).await;
    for table in ["postings", "jobs", "job_work", "job_history"] {
        let rows: i64 =
            sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
                .fetch_one(&pool)
                .await
                .unwrap();
        assert_eq!(rows, 1, "{table}");
    }
}

/// The program itself, as it is run on the server: `add-test-jobs` with another station set, or none, writes nothing.
#[tokio::test]
async fn the_command_writes_nothing_unless_the_stand_in_stations_are_set() {
    let (store, options) = fresh("test jobs command").await;
    let me = sign_in(&store).await.account_id;
    let run = |stations: Option<&str>| {
        let mut command = std::process::Command::new(env!("CARGO_BIN_EXE_axoflow-backend"));
        command
            .arg("add-test-jobs")
            .env_clear()
            .env("DATABASE_URL", support::db::url_of(&options));
        if let Some(value) = stations {
            command.env("AXOFLOW_STATIONS", value);
        }
        command.output().unwrap()
    };

    for stations in [Some("real"), Some(""), None] {
        let output = run(stations);
        assert!(!output.status.success(), "{stations:?}");
        let message = String::from_utf8_lossy(&output.stderr);
        assert!(message.starts_with("AXOFLOW_STATIONS "), "{message}");
        assert!(store.list_jobs(me).await.unwrap().jobs.is_empty());
    }

    let output = run(Some("stand-in"));
    assert!(output.status.success(), "{output:?}");
    assert_eq!(
        String::from_utf8_lossy(&output.stdout).trim(),
        "added 8 test jobs; 0 were already there"
    );
    assert_eq!(store.list_jobs(me).await.unwrap().jobs.len(), 8);
}
