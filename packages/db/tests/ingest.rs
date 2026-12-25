//! What a pull keeps (job ingest): one posting and one job for each matching candidate, no second job on a repeat,
//! what leaves and returns to the board, and the pull times. Every company, link and person here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{BoardResult, BoardSave, LeftOut, Owner, SavedCounts, SeenPosting, Store};
use axoflow_pipeline::answers::{Change, Reply};
use axoflow_pipeline::claim::Queue;
use axoflow_pipeline::stage::{Stage, Step};
use support::{account, act, fresh, new_job, owner, posting, server_pool, station};

async fn titles(store: &Store, who: &Owner, from: Option<&str>, to: Option<&str>) {
    let reply = |title: &str| Reply::Answered {
        values: vec![title.to_string()],
    };
    store
        .save_answers(
            who,
            vec![Change {
                question: "target_titles".into(),
                country: None,
                from: from.map(reply),
                to: to.map(reply),
            }],
        )
        .await
        .unwrap();
}

/// A signed-in first account with a saved title.
async fn candidate(store: &Store) -> Owner {
    let me = owner(store).await;
    titles(store, &me, None, Some("Engineer")).await;
    me
}

fn seen(url: &str, matches: &[&Owner]) -> SeenPosting {
    let mut posting = posting(url);
    posting.source = "greenhouse".into();
    SeenPosting {
        posting,
        matches: matches
            .iter()
            .map(|who| {
                (
                    who.account_id,
                    "matches target role \"Engineer\"".to_string(),
                )
            })
            .collect(),
    }
}

/// Saves one read of the board `greenhouse/acme` for the candidates given, in its own pull.
async fn read(
    store: &Store,
    result: BoardResult,
    candidates: &[&Owner],
    postings: Vec<SeenPosting>,
) -> SavedCounts {
    let ids: Vec<i64> = candidates.iter().map(|who| who.account_id).collect();
    let now = store.now_ms().await.unwrap();
    let pull = store.begin_pull(now, now, 1, &ids).await.unwrap().unwrap();
    let counts = store
        .save_board(
            pull.id,
            now,
            BoardSave {
                platform: "greenhouse".into(),
                board: "acme".into(),
                result,
                postings,
                candidates: ids,
                left_out: Vec::new(),
            },
        )
        .await
        .unwrap();
    store.finish_pull(pull.id, now).await.unwrap();
    counts
}

async fn listed(store: &Store, who: &Owner) -> Vec<String> {
    let mut urls: Vec<String> = store
        .list_jobs(who.account_id)
        .await
        .unwrap()
        .jobs
        .into_iter()
        .map(|view| view.job.posting.url)
        .collect();
    urls.sort();
    urls
}

async fn count(store_options: &sqlx::postgres::PgConnectOptions, table: &str) -> i64 {
    let pool = server_pool(store_options.clone()).await;
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
        .fetch_one(&pool)
        .await
        .unwrap()
}

const A: &str = "https://boards.greenhouse.io/acme/jobs/1";
const B: &str = "https://boards.greenhouse.io/acme/jobs/2";

#[tokio::test]
async fn one_posting_is_one_row_with_one_job_for_each_matching_candidate() {
    let (store, options) = fresh("ingest two").await;
    let ada = candidate(&store).await;
    let bob = account(&store, "bob@example.com", [2; 32]).await;
    titles(&store, &bob, None, Some("Engineer")).await;

    let counts = read(
        &store,
        BoardResult::Read,
        &[&ada, &bob],
        vec![seen(A, &[&ada, &bob])],
    )
    .await;

    assert_eq!((counts.postings_saved, counts.jobs_added), (1, 2));
    assert_eq!(count(&options, "postings").await, 1);
    let mine = store.list_jobs(ada.account_id).await.unwrap().jobs;
    let theirs = store.list_jobs(bob.account_id).await.unwrap().jobs;
    assert!(mine[0].held);
    assert_ne!(mine[0].job.id, theirs[0].job.id);
    // Another account's job is as unknown as no job.
    assert!(
        store
            .job_detail(ada.account_id, theirs[0].job.id)
            .await
            .unwrap()
            .is_none()
    );
    store
        .act(mine[0].job.id, &act(Step::Shortlist, station("scout")))
        .await
        .unwrap();
    assert_eq!(
        store.job(theirs[0].job.id).await.unwrap().state.stage(),
        Stage::Found
    );
    let history = store
        .job_detail(bob.account_id, theirs[0].job.id)
        .await
        .unwrap()
        .unwrap()
        .history;
    assert_eq!(history.len(), 1);
    assert_eq!(history[0].who, "ingest");
}

#[tokio::test]
async fn a_repeat_read_and_another_address_of_the_same_opening_add_nothing() {
    let (store, options) = fresh("ingest repeat").await;
    let ada = candidate(&store).await;
    let mut first = seen(A, &[&ada]);
    first.posting.requisition_id = Some("R-1".into());
    read(&store, BoardResult::Read, &[&ada], vec![first.clone()]).await;
    let id = store.list_jobs(ada.account_id).await.unwrap().jobs[0]
        .job
        .id;
    store
        .act(id, &act(Step::Shortlist, station("scout")))
        .await
        .unwrap();

    let suffixed = seen(&format!("{A}/apply?utm_source=x"), &[&ada]);
    let mut elsewhere = seen("https://acme.example.com/careers/77", &[&ada]);
    elsewhere.posting.requisition_id = Some("R-1".into());
    elsewhere.posting.company = Some("ACME".into());
    for again in [first, suffixed, elsewhere] {
        let counts = read(&store, BoardResult::Read, &[&ada], vec![again]).await;
        assert_eq!((counts.postings_saved, counts.jobs_added), (0, 0));
    }

    assert_eq!(count(&options, "postings").await, 1);
    assert_eq!(count(&options, "jobs").await, 1);
    assert_eq!(count(&options, "job_history").await, 2);
    assert_eq!(
        store.job(id).await.unwrap().state.stage(),
        Stage::Shortlisted
    );
    assert_eq!(listed(&store, &ada).await.len(), 1);
}

#[tokio::test]
async fn a_posting_that_matches_nobody_or_cannot_be_saved_is_only_counted() {
    let (store, options) = fresh("ingest unmatched").await;
    let ada = candidate(&store).await;
    let mut long = seen(B, &[&ada]);
    long.posting.title = Some("x".repeat(501));
    let counts = read(&store, BoardResult::Read, &[&ada], vec![seen(A, &[]), long]).await;
    assert_eq!(
        (counts.unmatched, counts.refused, counts.jobs_added),
        (1, 1, 0)
    );
    assert_eq!(count(&options, "postings").await, 0);
}

#[tokio::test]
async fn a_pulled_job_leaves_the_board_when_it_is_gone_or_stops_matching_and_returns() {
    let (store, options) = fresh("ingest leaves").await;
    let ada = candidate(&store).await;
    let both = || vec![seen(A, &[&ada]), seen(B, &[&ada])];
    read(&store, BoardResult::Read, &[&ada], both()).await;
    assert_eq!(listed(&store, &ada).await, vec![A, B]);

    // Gone from a full read, and still on record.
    read(&store, BoardResult::Read, &[&ada], vec![seen(A, &[&ada])]).await;
    assert_eq!(listed(&store, &ada).await, vec![A]);
    // No longer matching.
    read(
        &store,
        BoardResult::Read,
        &[&ada],
        vec![seen(A, &[]), seen(B, &[&ada])],
    )
    .await;
    assert_eq!(listed(&store, &ada).await, vec![B]);
    read(&store, BoardResult::Read, &[&ada], both()).await;
    assert_eq!(listed(&store, &ada).await, vec![A, B]);

    // A failed, empty or cut-short read hides nothing for being absent.
    for result in [
        BoardResult::Timeout,
        BoardResult::Empty,
        BoardResult::CutShort,
    ] {
        read(&store, result, &[&ada], Vec::new()).await;
        assert_eq!(listed(&store, &ada).await, vec![A, B], "{result:?}");
    }
    assert_eq!(count(&options, "jobs").await, 2);
    assert_eq!(count(&options, "job_history").await, 2);

    // With every title removed, none of the pulled jobs shows.
    titles(&store, &ada, Some("Engineer"), None).await;
    assert!(listed(&store, &ada).await.is_empty());
}

#[tokio::test]
async fn a_job_added_by_hand_is_never_held_hidden_or_replaced() {
    let (store, options) = fresh("ingest by hand").await;
    let ada = candidate(&store).await;
    let mut hand = new_job(A);
    hand.sent_by_you = true;
    let hand = store.add(hand).await.unwrap();

    let mut from_board = seen(A, &[&ada]);
    from_board.posting.title = Some("Staff Engineer".into());
    let counts = read(&store, BoardResult::Read, &[&ada], vec![from_board]).await;
    read(&store, BoardResult::Read, &[&ada], vec![seen(A, &[])]).await;
    read(&store, BoardResult::Read, &[&ada], Vec::new()).await;

    assert_eq!(counts.jobs_added, 0);
    assert_eq!(count(&options, "postings").await, 1);
    let jobs = store.list_jobs(ada.account_id).await.unwrap().jobs;
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].job.id, hand.id);
    assert!(!jobs[0].held);
    assert_eq!(jobs[0].job.posting.title.as_deref(), Some("Engineer"));
}

#[tokio::test]
async fn no_station_sees_or_takes_a_pulled_job() {
    let (store, _) = fresh("ingest held").await;
    let ada = candidate(&store).await;
    read(&store, BoardResult::Read, &[&ada], vec![seen(A, &[&ada])]).await;
    let id = store.list_jobs(ada.account_id).await.unwrap().jobs[0]
        .job
        .id;

    let board = store.board(Queue::Prepare).await.unwrap();
    assert_eq!((board.waiting, board.paused, board.being_worked), (0, 0, 0));
    assert!(board.stages.iter().all(|(_, total)| *total == 0));
    assert!(board.first_waiting.is_empty());
    assert!(matches!(
        store.claim_next(Queue::Prepare, "loop").await.unwrap(),
        axoflow_db::Pickup::Nothing { .. }
    ));
    assert!(matches!(
        store.claim_job(id, "loop").await,
        Err(axoflow_db::Error::NotInQueue {
            stage: Stage::Found,
            ..
        })
    ));
}

#[tokio::test]
async fn the_board_holds_300_pulled_jobs_newest_posting_first_and_says_how_many_more() {
    let (store, _) = fresh("ingest limit").await;
    let ada = candidate(&store).await;
    let now = store.now_ms().await.unwrap();
    let postings = (0..450)
        .map(|number| {
            let mut one = seen(
                &format!("https://boards.greenhouse.io/acme/jobs/{number}"),
                &[&ada],
            );
            one.posting.posted_at = Some((now - (number + 1) * 60_000) as f64);
            one
        })
        .collect();
    read(&store, BoardResult::Read, &[&ada], postings).await;

    let listing = store.list_jobs(ada.account_id).await.unwrap();
    assert_eq!((listing.jobs.len(), listing.not_shown), (300, 150));
    let first = &listing.jobs[0].job.posting;
    assert!(first.url.ends_with("/jobs/0"), "{}", first.url);
    assert!(listing.jobs[299].job.posting.url.ends_with("/jobs/299"));
}

#[tokio::test]
async fn removing_by_link_and_source_takes_the_jobs_their_rows_and_postings_and_nothing_else() {
    let (store, options) = fresh("ingest remove").await;
    owner(&store).await;
    store.add(new_job("https://example.com/one")).await.unwrap();
    store.add(new_job("https://example.com/two")).await.unwrap();

    assert_eq!(
        store
            .remove_jobs_of(&["https://example.com/one"], "other")
            .await
            .unwrap(),
        0
    );
    assert_eq!(
        store
            .remove_jobs_of(&["https://example.com/one"], "test")
            .await
            .unwrap(),
        1
    );
    assert_eq!(
        store
            .remove_jobs_of(&["https://example.com/one"], "test")
            .await
            .unwrap(),
        0
    );
    for table in ["postings", "jobs", "job_work", "job_history"] {
        assert_eq!(count(&options, table).await, 1, "{table}");
    }
}

#[tokio::test]
async fn a_pull_time_is_started_once_and_an_unfinished_one_is_taken_up_again() {
    let (store, _) = fresh("ingest pulls").await;
    let ada = candidate(&store).await;
    let ids = [ada.account_id];
    let first = store
        .begin_pull(1_000, 1_000, 2, &ids)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        store.begin_pull(1_000, 2_000, 2, &ids).await.unwrap(),
        Some(first)
    );
    let status = store.pull_status(ada.account_id).await.unwrap();
    assert_eq!(status.running, Some((0, 2)));
    assert_eq!(status.last_finished, None);
    assert!(status.titles_saved);

    store
        .save_board(
            first.id,
            3_000,
            BoardSave {
                platform: "greenhouse".into(),
                board: "acme".into(),
                result: BoardResult::Read,
                postings: Vec::new(),
                candidates: vec![ada.account_id],
                left_out: vec![LeftOut {
                    account_id: ada.account_id,
                    by_location: 214,
                    by_other: 3,
                }],
            },
        )
        .await
        .unwrap();
    let tries = store.board_tries().await.unwrap();
    assert_eq!(
        (tries[0].tried_at_ms, tries[0].result),
        (3_000, BoardResult::Read)
    );
    store.finish_pull(first.id, 4_000).await.unwrap();
    assert_eq!(store.begin_pull(1_000, 5_000, 2, &ids).await.unwrap(), None);
    let status = store.pull_status(ada.account_id).await.unwrap();
    assert_eq!(status.running, None);
    assert_eq!(status.last_finished, Some((4_000, 1, 2)));
    assert_eq!(
        (status.left_out_by_location, status.left_out_by_other),
        (214, 3)
    );
    assert!(status.next_ms > store.now_ms().await.unwrap());

    // A later time closes a pull that is still open.
    let open = store
        .begin_pull(2_000, 6_000, 2, &ids)
        .await
        .unwrap()
        .unwrap();
    let later = store
        .begin_pull(3_000, 7_000, 2, &ids)
        .await
        .unwrap()
        .unwrap();
    assert_ne!(open.id, later.id);
    assert_eq!(store.begin_pull(2_000, 8_000, 2, &ids).await.unwrap(), None);
    assert_eq!(
        store.pull_status(ada.account_id).await.unwrap().running,
        Some((0, 2))
    );
}

/// Epoch milliseconds of a UTC time, worked out by Postgres.
async fn utc(pool: &sqlx::PgPool, time: &str) -> i64 {
    sqlx::query_scalar("SELECT (extract(epoch from $1::timestamptz) * 1000)::bigint")
        .bind(time.to_string())
        .fetch_one(pool)
        .await
        .unwrap()
}

/// Job ingest AC7: 6 AM, 12 PM and 6 PM in America/Chicago, across both changes of the clock.
#[tokio::test]
async fn the_pull_times_are_6_12_and_18_in_the_set_time_zone_across_daylight_saving() {
    let (store, options) = fresh("ingest times").await;
    let pool = server_pool(options).await;
    for (now, due, next) in [
        // Winter, UTC-6.
        (
            "2027-01-10 11:59:59Z",
            "2027-01-10 00:00Z",
            "2027-01-10 12:00Z",
        ),
        (
            "2027-01-10 12:00:00Z",
            "2027-01-10 12:00Z",
            "2027-01-10 18:00Z",
        ),
        (
            "2027-01-10 19:00:00Z",
            "2027-01-10 18:00Z",
            "2027-01-11 00:00Z",
        ),
        // The clock goes forward on 14 March 2027: 6 AM is 11:00 UTC from then.
        (
            "2027-03-14 10:00:00Z",
            "2027-03-14 00:00Z",
            "2027-03-14 11:00Z",
        ),
        // And back on 7 November 2027: 6 AM is 12:00 UTC again.
        (
            "2027-11-07 11:30:00Z",
            "2027-11-06 23:00Z",
            "2027-11-07 12:00Z",
        ),
        // After days without a run, only the latest time is due.
        (
            "2027-06-20 17:30:00Z",
            "2027-06-20 17:00Z",
            "2027-06-20 23:00Z",
        ),
    ] {
        let times = store.pull_times(utc(&pool, now).await).await.unwrap();
        assert_eq!(times.due_ms, utc(&pool, due).await, "due at {now}");
        assert_eq!(times.next_ms, utc(&pool, next).await, "next at {now}");
    }
}
