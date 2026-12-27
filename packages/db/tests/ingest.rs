//! What a pull keeps (job ingest): one posting and one job for each matching candidate, no second job on a repeat,
//! what leaves and returns to the board, and the pull times. Every company, link and person here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{
    BoardResult, BoardSave, Error, LeftOut, Owner, SavedCounts, SeenPosting, StartedPull, Store,
};
use axoflow_pipeline::answers::{Change, Reply};
use axoflow_pipeline::claim::{Queue, QueueRequest};
use axoflow_pipeline::stage::{Stage, Step};
use support::{account, act, fresh, new_job, owner, posting, server_pool, station};

async fn titles(store: &Store, who: &Owner, from: Option<&str>, to: Option<&str>) {
    answer(store, who, "target_titles", from, to).await;
}

/// Changes one answer that is a list, from one value to another. None is no answer.
async fn answer(store: &Store, who: &Owner, question: &str, from: Option<&str>, to: Option<&str>) {
    let reply = |title: &str| Reply::Answered {
        values: vec![title.to_string()],
    };
    store
        .save_answers(
            who,
            vec![Change {
                question: question.into(),
                country: None,
                from: from.map(reply),
                to: to.map(reply),
            }],
        )
        .await
        .unwrap();
}

/// Changes one answer, for a country when the question has one. None is no answer.
async fn change(
    store: &Store,
    who: &Owner,
    question: &str,
    country: Option<&str>,
    from: Option<Reply>,
    to: Option<Reply>,
) {
    store
        .save_answers(
            who,
            vec![Change {
                question: question.into(),
                country: country.map(Into::into),
                from,
                to,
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
    read_on(store, "acme", result, candidates, postings).await
}

/// As `read`, for the Greenhouse board named.
async fn read_on(
    store: &Store,
    board: &str,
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
                board: board.into(),
                tried_at_ms: now,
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

/// Job ingest AC15: an undated posting sorts by when it was found, and so does one dated in the future.
#[tokio::test]
async fn an_undated_posting_and_one_dated_in_the_future_sort_by_when_they_were_found() {
    let (store, options) = fresh("ingest order").await;
    let ada = candidate(&store).await;
    let now = store.now_ms().await.unwrap();
    let day = 86_400_000;
    let link = |name: &str| format!("https://boards.greenhouse.io/acme/jobs/{name}");
    let dated = |name: &str, posted_at: Option<i64>| {
        let mut one = seen(&link(name), &[&ada]);
        one.posting.posted_at = posted_at.map(|at| at as f64);
        one
    };
    read(
        &store,
        BoardResult::Read,
        &[&ada],
        vec![
            dated("old", Some(now - 5 * day)),
            dated("undated", None),
            dated("future", Some(now + 10 * day)),
            dated("recent", Some(now - day)),
        ],
    )
    .await;
    // Found three and two days ago: between the dates of the two postings that have a past date.
    let pool = server_pool(options).await;
    for (name, found_days_ago) in [("undated", 3), ("future", 2)] {
        let moved = sqlx::query(
            "UPDATE jobs j SET found_at = to_timestamp($2::double precision / 1000.0) FROM postings p \
             WHERE p.id = j.posting_id AND p.url = $1",
        )
        .bind(link(name))
        .bind(now - found_days_ago * day)
        .execute(&pool)
        .await
        .unwrap();
        assert_eq!(moved.rows_affected(), 1, "{name}");
    }

    let order: Vec<String> = store
        .list_jobs(ada.account_id)
        .await
        .unwrap()
        .jobs
        .into_iter()
        .map(|view| view.job.posting.url)
        .collect();
    assert_eq!(
        order,
        ["recent", "future", "undated", "old"].map(link),
        "newest first, and by the time found with no date or a date still to come"
    );
}

/// A board that lists the link of another company's posting does not change that posting, take it over or hide it.
#[tokio::test]
async fn a_board_that_lists_another_companys_link_changes_owns_and_hides_nothing() {
    let (store, options) = fresh("ingest foreign").await;
    let ada = candidate(&store).await;
    read(&store, BoardResult::Read, &[&ada], vec![seen(A, &[&ada])]).await;

    let mut theirs = seen(A, &[]);
    theirs.posting.company = Some("Other".into());
    theirs.posting.title = Some("Changed".into());
    let counts = read_on(&store, "other", BoardResult::Read, &[&ada], vec![theirs]).await;
    read_on(&store, "other", BoardResult::Read, &[&ada], Vec::new()).await;

    assert_eq!(
        (counts.refused, counts.postings_saved, counts.jobs_added),
        (1, 0, 0)
    );
    let jobs = store.list_jobs(ada.account_id).await.unwrap().jobs;
    assert_eq!(jobs.len(), 1, "the job still shows");
    assert_eq!(jobs[0].job.posting.title.as_deref(), Some("Engineer"));
    assert_eq!(jobs[0].job.posting.company.as_deref(), Some("Acme"));
    let pool = server_pool(options).await;
    let board: Option<String> = sqlx::query_scalar("SELECT board FROM postings")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(board.as_deref(), Some("greenhouse/acme"));

    // The company's own board still updates it, also under a new company name.
    let mut renamed = seen(A, &[&ada]);
    renamed.posting.company = Some("Acme Corp".into());
    renamed.posting.title = Some("Staff Engineer".into());
    read(&store, BoardResult::Read, &[&ada], vec![renamed]).await;
    let jobs = store.list_jobs(ada.account_id).await.unwrap().jobs;
    assert_eq!(jobs[0].job.posting.title.as_deref(), Some("Staff Engineer"));
}

/// A posting on two boards of one company belongs to the board that listed it last, so the other board's list cannot
/// hide what that one still shows.
#[tokio::test]
async fn a_posting_on_two_boards_is_hidden_only_by_the_board_that_listed_it_last() {
    let (store, options) = fresh("ingest two boards").await;
    let ada = candidate(&store).await;
    let mut first = seen(A, &[&ada]);
    first.posting.requisition_id = Some("R-1".into());
    let mut second = seen("https://boards.greenhouse.io/acme-eu/jobs/9", &[&ada]);
    second.posting.requisition_id = Some("R-1".into());
    read(&store, BoardResult::Read, &[&ada], vec![first]).await;
    let counts = read_on(&store, "acme-eu", BoardResult::Read, &[&ada], vec![second]).await;
    assert_eq!((counts.postings_saved, counts.jobs_added), (0, 0));
    assert_eq!(count(&options, "postings").await, 1);

    // The first board's full list no longer holds it. The second board listed it last and still shows it, under the
    // link that board gave.
    read(&store, BoardResult::Read, &[&ada], Vec::new()).await;
    assert_eq!(
        listed(&store, &ada).await,
        vec!["https://boards.greenhouse.io/acme-eu/jobs/9"]
    );

    // Gone from the board that listed it last, it leaves.
    read_on(&store, "acme-eu", BoardResult::Read, &[&ada], Vec::new()).await;
    assert!(listed(&store, &ada).await.is_empty());
}

/// A posting found again by its company and requisition ID under another link takes that link, so "Open posting" goes
/// to the page its board lists now. It stays one posting and one job. A posting added by hand keeps its link.
#[tokio::test]
async fn a_posting_found_again_under_another_link_takes_that_link() {
    const MOVED: &str = "https://careers.acme.example.com/jobs/1";
    let (store, options) = fresh("ingest moved link").await;
    let ada = candidate(&store).await;
    let at = |url: &str, id: &str| {
        let mut posting = seen(url, &[&ada]);
        posting.posting.requisition_id = Some(id.into());
        posting
    };
    read(&store, BoardResult::Read, &[&ada], vec![at(A, "R-1")]).await;
    let id = store.list_jobs(ada.account_id).await.unwrap().jobs[0]
        .job
        .id;

    // The company's careers address moved: the first link is gone from the list, and the opening is there.
    let counts = read(&store, BoardResult::Read, &[&ada], vec![at(MOVED, "R-1")]).await;
    assert_eq!((counts.postings_saved, counts.jobs_added), (0, 0));
    let jobs = store.list_jobs(ada.account_id).await.unwrap().jobs;
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].job.id, id);
    assert_eq!(jobs[0].job.posting.url, MOVED);
    // The same link again is the same posting, found by the link.
    read(&store, BoardResult::Read, &[&ada], vec![at(MOVED, "R-1")]).await;
    assert_eq!(listed(&store, &ada).await, vec![MOVED]);
    assert_eq!(count(&options, "postings").await, 1);

    // A link that another posting of the same read has is not taken: both postings stay as they are.
    read(
        &store,
        BoardResult::Read,
        &[&ada],
        vec![at(B, "R-2"), at(B, "R-1")],
    )
    .await;
    assert_eq!(count(&options, "postings").await, 2);
    assert_eq!(store.job(id).await.unwrap().posting.url, MOVED);

    // A posting you added by hand keeps the link you gave.
    let mut hand = new_job("https://boards.greenhouse.io/acme/jobs/7");
    hand.posting.requisition_id = Some("R-7".into());
    hand.sent_by_you = true;
    let hand = store.add(hand).await.unwrap();
    let elsewhere = at("https://careers.acme.example.com/jobs/7", "R-7");
    read(&store, BoardResult::Read, &[&ada], vec![elsewhere]).await;
    assert_eq!(
        store.job(hand.id).await.unwrap().posting.url,
        "https://boards.greenhouse.io/acme/jobs/7"
    );
}

/// When the board that listed a posting no longer holds it, another company's board that lists the same link takes
/// it, and the job shows again under that company. While a board lists it, no other company's board can take it.
#[tokio::test]
async fn a_posting_its_board_dropped_goes_to_another_companys_board_that_lists_its_link() {
    let (store, options) = fresh("ingest taken over").await;
    let ada = candidate(&store).await;
    let theirs = || {
        let mut posting = seen(A, &[&ada]);
        posting.posting.company = Some("Other".into());
        posting.posting.title = Some("Other Engineer".into());
        posting
    };
    read(&store, BoardResult::Read, &[&ada], vec![seen(A, &[&ada])]).await;
    let refused = read_on(&store, "other", BoardResult::Read, &[&ada], vec![theirs()]).await;
    assert_eq!(refused.refused, 1, "while the first board lists it");

    // The first board's full read no longer holds it. The second board still lists it.
    read(&store, BoardResult::Read, &[&ada], Vec::new()).await;
    assert!(listed(&store, &ada).await.is_empty());
    let taken = read_on(&store, "other", BoardResult::Read, &[&ada], vec![theirs()]).await;
    assert_eq!(
        (taken.refused, taken.postings_saved, taken.jobs_added),
        (0, 0, 0)
    );
    assert_eq!(count(&options, "postings").await, 1);
    let jobs = store.list_jobs(ada.account_id).await.unwrap().jobs;
    assert_eq!(jobs.len(), 1, "the job shows again");
    assert_eq!(jobs[0].job.posting.company.as_deref(), Some("Other"));
    assert_eq!(jobs[0].job.posting.title.as_deref(), Some("Other Engineer"));

    // It is the second board's now: the first company's board cannot change it or name it.
    let back = read(&store, BoardResult::Read, &[&ada], vec![seen(A, &[&ada])]).await;
    assert_eq!(back.refused, 1);
    let jobs = store.list_jobs(ada.account_id).await.unwrap().jobs;
    assert_eq!(jobs[0].job.posting.company.as_deref(), Some("Other"));
    assert_eq!(jobs[0].job.posting.title.as_deref(), Some("Other Engineer"));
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
    assert!(status.searched);

    // The time of the try is when the read began, not when it was saved.
    store
        .save_board(
            first.id,
            3_500,
            BoardSave {
                platform: "greenhouse".into(),
                board: "acme".into(),
                tried_at_ms: 3_000,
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
    // A clock that has gone back, to before the newest pull, starts nothing: that pull is newer than the clock.
    assert_eq!(store.begin_pull(2_000, 2_500, 2, &ids).await.unwrap(), None);
    assert_eq!(
        store.pull_status(ada.account_id).await.unwrap().running,
        Some((0, 2))
    );
}

/// An account whose titles were saved after a pull began was not searched by it, and is by the next one.
#[tokio::test]
async fn an_account_whose_titles_came_after_a_pull_began_is_not_searched_until_the_next_one() {
    let (store, _) = fresh("ingest searched").await;
    let ada = candidate(&store).await;
    let first = store
        .begin_pull(1_000, 1_000, 1, &[ada.account_id])
        .await
        .unwrap()
        .unwrap();
    let bob = account(&store, "bob@example.com", [2; 32]).await;
    titles(&store, &bob, None, Some("Engineer")).await;

    assert!(searched(&store, &ada).await);
    assert!(!searched(&store, &bob).await, "while the pull runs");
    store.finish_pull(first.id, 2_000).await.unwrap();
    assert!(searched(&store, &ada).await);
    assert!(!searched(&store, &bob).await, "after it finished");
    // Asking for the finished time again adds nobody to it.
    let ids = [ada.account_id, bob.account_id];
    assert_eq!(store.begin_pull(1_000, 3_000, 1, &ids).await.unwrap(), None);
    assert!(!searched(&store, &bob).await);

    store
        .begin_pull(4_000, 4_000, 1, &ids)
        .await
        .unwrap()
        .unwrap();
    assert!(
        searched(&store, &bob).await,
        "the next pull judges for both"
    );
}

/// A pull that began with other answers than the account has now has not searched with them, whether an answer was
/// changed, added or removed, and its left-out counts are not given. With the answers as they were, it has.
#[tokio::test]
async fn a_pull_that_began_before_the_answers_changed_has_not_searched_with_them() {
    let (store, _) = fresh("ingest answers changed").await;
    let ada = candidate(&store).await;
    answer(&store, &ada, "target_locations", None, Some("Austin")).await;
    let pull = store
        .begin_pull(1_000, 1_000, 1, &[ada.account_id])
        .await
        .unwrap()
        .unwrap();
    store
        .save_board(
            pull.id,
            1_500,
            BoardSave {
                platform: "greenhouse".into(),
                board: "acme".into(),
                tried_at_ms: 1_200,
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
    store.finish_pull(pull.id, 2_000).await.unwrap();
    assert!(searched(&store, &ada).await);
    assert_eq!(left_out(&store, &ada).await, (214, 3));

    titles(&store, &ada, Some("Engineer"), Some("Designer")).await;
    assert!(!searched(&store, &ada).await, "a changed title");
    assert_eq!(left_out(&store, &ada).await, (0, 0));
    titles(&store, &ada, Some("Designer"), Some("Engineer")).await;
    assert!(searched(&store, &ada).await, "the answers it began with");
    assert_eq!(left_out(&store, &ada).await, (214, 3));

    answer(&store, &ada, "target_locations", Some("Austin"), None).await;
    assert!(!searched(&store, &ada).await, "a removed answer");
    answer(&store, &ada, "target_locations", None, Some("Austin")).await;
    assert!(searched(&store, &ada).await);
    answer(&store, &ada, "excluded_companies", None, Some("Acme")).await;
    assert!(!searched(&store, &ada).await, "an added answer");
}

/// Only the answers the match rules read count. One they do not read, saved after the pull began, leaves the search
/// and its left-out counts standing, and so does declining to answer one they read. Each one they read does not.
#[tokio::test]
async fn only_an_answer_that_decides_a_match_makes_a_pull_not_searched() {
    let (store, _) = fresh("ingest unread answer").await;
    let ada = candidate(&store).await;
    let pull = store
        .begin_pull(1_000, 1_000, 1, &[ada.account_id])
        .await
        .unwrap()
        .unwrap();
    store
        .save_board(
            pull.id,
            1_500,
            BoardSave {
                platform: "greenhouse".into(),
                board: "acme".into(),
                tried_at_ms: 1_200,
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
    store.finish_pull(pull.id, 2_000).await.unwrap();
    assert!(searched(&store, &ada).await);
    assert_eq!(left_out(&store, &ada).await, (214, 3));

    let said = |value: &str| Reply::Answered {
        values: vec![value.to_string()],
    };
    let unread = [
        ("start_availability", None, said("In two weeks")),
        ("pay_expectation", Some("US"), said("Open to discuss")),
        ("relocate", None, said("yes")),
        ("work_authorized", Some("US"), said("yes")),
        ("gender", Some("US"), said("female")),
        ("veteran_status", Some("US"), said("no")),
        ("excluded_companies", None, Reply::Declined {}),
    ];
    for (question, country, reply) in unread {
        change(&store, &ada, question, country, None, Some(reply)).await;
        assert!(searched(&store, &ada).await, "{question} decides no match");
        assert_eq!(left_out(&store, &ada).await, (214, 3), "{question}");
    }

    let read = [
        ("target_locations", None, said("Austin")),
        ("excluded_title_words", None, said("Senior")),
        ("excluded_locations", None, said("Remote")),
        ("sponsorship_now", Some("US"), said("no")),
        ("sponsorship_future", Some("US"), said("yes")),
    ];
    for (question, country, reply) in read {
        change(&store, &ada, question, country, None, Some(reply.clone())).await;
        assert!(!searched(&store, &ada).await, "{question} decides a match");
        assert_eq!(left_out(&store, &ada).await, (0, 0), "{question}");
        change(&store, &ada, question, country, Some(reply), None).await;
        assert!(searched(&store, &ada).await, "{question} removed again");
    }
    let declined = Some(Reply::Declined {});
    let named = Some(said("Acme"));
    change(&store, &ada, "excluded_companies", None, declined, named).await;
    assert!(!searched(&store, &ada).await, "a company to leave out");
}

/// A pull that is taken up again reads only the boards that are left, so it is not a search for an account whose
/// titles were saved after it began.
#[tokio::test]
async fn a_pull_taken_up_again_is_no_search_for_an_account_that_came_after_it_began() {
    let (store, _) = fresh("ingest taken up").await;
    let ada = candidate(&store).await;
    let first = store
        .begin_pull(1_000, 1_000, 2, &[ada.account_id])
        .await
        .unwrap()
        .unwrap();
    let bob = account(&store, "bob@example.com", [2; 32]).await;
    titles(&store, &bob, None, Some("Engineer")).await;
    let ids = [ada.account_id, bob.account_id];
    assert_eq!(
        store.begin_pull(1_000, 2_000, 2, &ids).await.unwrap(),
        Some(first)
    );

    assert!(searched(&store, &ada).await);
    assert!(!searched(&store, &bob).await, "while the pull goes on");
    store.finish_pull(first.id, 3_000).await.unwrap();
    assert!(!searched(&store, &bob).await, "after it finished");
}

/// The counts of title matches that the account is told the rules left out, by location and by the others.
async fn left_out(store: &Store, who: &Owner) -> (i32, i32) {
    let status = store.pull_status(who.account_id).await.unwrap();
    (status.left_out_by_location, status.left_out_by_other)
}

/// Whether a pull has judged postings for this account, which has saved titles.
async fn searched(store: &Store, who: &Owner) -> bool {
    let status = store.pull_status(who.account_id).await.unwrap();
    assert!(status.titles_saved);
    status.searched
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

/// Job ingest part 2, AC8: a read that brings no description keeps the saved one.
#[tokio::test]
async fn a_read_without_a_description_keeps_the_saved_one() {
    let (store, options) = fresh("ingest keeps description").await;
    let ada = candidate(&store).await;
    let with = |description: Option<&str>| {
        let mut seen = seen(A, &[&ada]);
        seen.posting.description = description.map(Into::into);
        vec![seen]
    };
    let pool = server_pool(options).await;
    let stored = async || -> Option<String> {
        sqlx::query_scalar("SELECT description FROM postings")
            .fetch_one(&pool)
            .await
            .unwrap()
    };

    read(
        &store,
        BoardResult::Read,
        &[&ada],
        with(Some("Build things.")),
    )
    .await;
    for nothing in [None, Some("  ")] {
        read(&store, BoardResult::Read, &[&ada], with(nothing)).await;
        assert_eq!(stored().await.as_deref(), Some("Build things."));
    }
    read(
        &store,
        BoardResult::Read,
        &[&ada],
        with(Some("Build more.")),
    )
    .await;
    assert_eq!(stored().await.as_deref(), Some("Build more."));
}

/// Apply queue AC10: a pull that no longer finds a queued job, or no longer matches it, leaves it queued and in the
/// list, held and not listed, and moves no stage.
#[tokio::test]
async fn a_pull_delists_a_queued_job_without_moving_it_and_it_stays_in_the_list() {
    let (store, _options) = fresh("ingest queued").await;
    let ada = candidate(&store).await;
    read(&store, BoardResult::Read, &[&ada], vec![seen(A, &[&ada])]).await;
    let id = store.list_jobs(ada.account_id).await.unwrap().jobs[0]
        .job
        .id;
    store
        .apply_queue_move(&ada, id, QueueRequest::Add)
        .await
        .unwrap();

    read(&store, BoardResult::Read, &[&ada], Vec::new()).await;

    let jobs = store.list_jobs(ada.account_id).await.unwrap().jobs;
    assert_eq!(jobs.len(), 1);
    assert_eq!(jobs[0].job.state.stage(), Stage::Shortlisted);
    assert!(jobs[0].held && !jobs[0].listed);
}

/// Saves one read of the board `greenhouse/acme` in the pull given, as a read that began when the pull did.
async fn save_read(
    store: &Store,
    pull: StartedPull,
    postings: Vec<SeenPosting>,
    candidates: Vec<i64>,
) {
    store
        .save_board(
            pull.id,
            pull.scheduled_at_ms,
            BoardSave {
                platform: "greenhouse".into(),
                board: "acme".into(),
                tried_at_ms: pull.scheduled_at_ms,
                result: BoardResult::Read,
                postings,
                candidates,
                left_out: Vec::new(),
            },
        )
        .await
        .unwrap();
}

/// "Run now" (docs/adr/0063-run-now.md): a press records one search, the pull takes it up, and a second press while it
/// runs records nothing more.
#[tokio::test]
async fn a_press_records_one_search_that_the_pull_takes_up_and_a_second_press_adds_nothing() {
    let (store, options) = fresh("run now one search").await;
    let pool = server_pool(options.clone()).await;
    let ada = candidate(&store).await;
    let bob = account(&store, "bob@example.com", [2; 32]).await;
    let nine = utc(&pool, "2026-12-27 15:00:00Z").await;

    // An account with no saved titles is refused, and nothing is recorded.
    assert!(matches!(
        store.press_pull_at(&bob, 3, Some(nine)).await,
        Err(Error::SearchNotStarted)
    ));
    assert_eq!(count(&options, "pulls").await, 0);

    store.press_pull_at(&ada, 3, Some(nine)).await.unwrap();
    assert_eq!(count(&options, "pulls").await, 1);
    assert_eq!(count(&options, "pull_accounts").await, 1);
    assert_eq!(
        store.pull_status(ada.account_id).await.unwrap().running,
        Some((0, 3))
    );
    // A press while it runs does nothing.
    store
        .press_pull_at(&ada, 3, Some(nine + 60_000))
        .await
        .unwrap();
    assert_eq!(count(&options, "pulls").await, 1);

    // The pull task takes the search up at its next check, after the 12 PM Chicago time that came before the press
    // (6 AM Chicago is 12:00 UTC). No search starts for that time, and the press's search is not closed.
    let due = utc(&pool, "2026-12-27 12:00:00Z").await;
    let taken = store
        .begin_pull(due, nine + 1_000, 3, &[ada.account_id])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(taken.scheduled_at_ms, nine);
    assert_eq!(count(&options, "pulls").await, 1);
    let again = store
        .begin_pull(due, nine + 2_000, 3, &[ada.account_id])
        .await
        .unwrap()
        .map(|pull| pull.scheduled_at_ms);
    assert_eq!(again, Some(nine));
}

/// "Run now": a press is refused for 30 minutes after a search finished, and within 20 minutes before a scheduled
/// search (6 AM, 12 PM and 6 PM Chicago, which are 12:00, 18:00 and 00:00 UTC in December). It is accepted again after
/// the 30 minutes, and 21 minutes before the scheduled search.
#[tokio::test]
async fn a_press_waits_thirty_minutes_after_a_search_and_twenty_before_a_scheduled_one() {
    let (store, options) = fresh("run now waits").await;
    let pool = server_pool(options.clone()).await;
    let ada = candidate(&store).await;

    let ten = utc(&pool, "2026-12-27 16:00:00Z").await;
    store.press_pull_at(&ada, 3, Some(ten)).await.unwrap();
    let finished = utc(&pool, "2026-12-27 16:10:00Z").await;
    finish_open(&options, finished).await;

    // Refused until 30 minutes after the finish.
    let inside = utc(&pool, "2026-12-27 16:39:00Z").await;
    assert!(matches!(
        store.press_pull_at(&ada, 3, Some(inside)).await,
        Err(Error::SearchNotStarted)
    ));
    // Refused in the 20 minutes before the 12 PM Chicago search.
    let before = utc(&pool, "2026-12-27 17:40:00Z").await;
    assert!(matches!(
        store.press_pull_at(&ada, 3, Some(before)).await,
        Err(Error::SearchNotStarted)
    ));
    assert_eq!(count(&options, "pulls").await, 1);

    // Accepted from 30 minutes after the finish.
    let after = utc(&pool, "2026-12-27 16:40:00Z").await;
    store.press_pull_at(&ada, 3, Some(after)).await.unwrap();
    assert_eq!(count(&options, "pulls").await, 2);
    finish_open(&options, after + 60_000).await;

    // Accepted 21 minutes before the scheduled search.
    let early = utc(&pool, "2026-12-27 17:39:00Z").await;
    store.press_pull_at(&ada, 3, Some(early)).await.unwrap();
    assert_eq!(count(&options, "pulls").await, 3);
}

/// "Run now": a search pressed before a scheduled time is closed at that time and the scheduled search starts. A press
/// just after a scheduled time is the one search for that time.
#[tokio::test]
async fn a_press_just_before_or_after_a_scheduled_time_is_one_search() {
    let (store, options) = fresh("run now around schedule").await;
    let pool = server_pool(options.clone()).await;
    let ada = candidate(&store).await;

    let ten = utc(&pool, "2026-12-27 16:00:00Z").await;
    store.press_pull_at(&ada, 3, Some(ten)).await.unwrap();
    let noon = utc(&pool, "2026-12-27 18:00:00Z").await;
    let started = store
        .begin_pull(noon, noon + 1_000, 3, &[ada.account_id])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(started.scheduled_at_ms, noon);
    assert_eq!(count(&options, "pulls").await, 2);
    store.finish_pull(started.id, noon + 2_000).await.unwrap();

    // A press just after the 6 PM Chicago time, before the check: the press's search is the one that runs.
    let six = utc(&pool, "2026-12-28 00:00:00Z").await;
    let after = six + 10_000;
    store.press_pull_at(&ada, 3, Some(after)).await.unwrap();
    let taken = store
        .begin_pull(six, six + 20_000, 3, &[ada.account_id])
        .await
        .unwrap();
    assert_eq!(taken.map(|pull| pull.scheduled_at_ms), Some(after));
    assert_eq!(count(&options, "pulls").await, 3);
}

/// "Run now": a finished search counts the new jobs of each account, and a job the account had before does not count.
/// An account whose titles were saved after the search began has no count.
#[tokio::test]
async fn a_finished_search_counts_only_the_new_jobs_of_each_account() {
    let (store, _) = fresh("run now new jobs").await;
    let ada = candidate(&store).await;
    let bob = account(&store, "bob@example.com", [2; 32]).await;
    titles(&store, &bob, None, Some("Engineer")).await;
    let both = [ada.account_id, bob.account_id];

    let start = store.now_ms().await.unwrap();
    let first = store
        .begin_pull(start, start, 1, &both)
        .await
        .unwrap()
        .unwrap();
    save_read(&store, first, vec![seen(A, &[&ada, &bob])], both.to_vec()).await;
    store.finish_pull(first.id, start + 1).await.unwrap();

    // The second search sees A again, and B for Ada only.
    tokio::time::sleep(std::time::Duration::from_millis(2)).await;
    let start = store.now_ms().await.unwrap();
    let second = store
        .begin_pull(start, start, 1, &both)
        .await
        .unwrap()
        .unwrap();
    save_read(
        &store,
        second,
        vec![seen(A, &[&ada, &bob]), seen(B, &[&ada])],
        both.to_vec(),
    )
    .await;
    let carol = account(&store, "carol@example.com", [3; 32]).await;
    titles(&store, &carol, None, Some("Engineer")).await;
    let end = store.now_ms().await.unwrap() + 1_000;
    store.finish_pull(second.id, end).await.unwrap();

    let status = store.pull_status(ada.account_id).await.unwrap();
    assert_eq!(status.last_finished.map(|(_, read, _)| read), Some(1));
    assert_eq!(status.new_jobs, Some(1), "Ada gets B only");
    assert_eq!(
        store.pull_status(bob.account_id).await.unwrap().new_jobs,
        Some(0)
    );
    assert_eq!(
        store.pull_status(carol.account_id).await.unwrap().new_jobs,
        None,
        "Carol's titles came after the search began"
    );
}

/// Finishes every open pull at `at_ms`, as a search that ended would. A test uses this to end a search it pressed.
async fn finish_open(options: &sqlx::postgres::PgConnectOptions, at_ms: i64) {
    let pool = server_pool(options.clone()).await;
    sqlx::query("UPDATE pulls SET finished_at_ms = $1 WHERE finished_at_ms IS NULL")
        .bind(at_ms)
        .execute(&pool)
        .await
        .unwrap();
}

/// The key of the adapter's `PULL_LOCK` (packages/db/src/ingest.rs), taken here to hold it on another connection.
const PULL_LOCK_KEY: i64 = 0x4158_4f52_554e_4e57;

/// Waits until a connection waits for an advisory lock of this database. Gives up after ten seconds, so a call that does
/// not wait fails the test instead of hanging it.
async fn waits_for_an_advisory_lock(holder: &mut sqlx::Transaction<'_, sqlx::Postgres>) {
    for _ in 0..1000 {
        let waiting: i64 = sqlx::query_scalar(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted \
             AND database = (SELECT oid FROM pg_database WHERE datname = current_database())",
        )
        .fetch_one(&mut **holder)
        .await
        .unwrap();
        if waiting > 0 {
            return;
        }
        tokio::time::sleep(std::time::Duration::from_millis(10)).await;
    }
    panic!("no call waited for the pull lock");
}

/// "Run now" and the pull share one lock: while another connection holds it, a press and the start of a pull both wait,
/// and neither records anything until it is released.
#[tokio::test]
async fn a_press_and_the_start_of_a_pull_wait_for_the_pull_lock() {
    let (store, options) = fresh("run now lock").await;
    let pool = server_pool(options.clone()).await;
    let ada = candidate(&store).await;
    let nine = utc(&pool, "2026-12-27 15:00:00Z").await;
    let due = utc(&pool, "2026-12-27 12:00:00Z").await;

    let mut holder = pool.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(PULL_LOCK_KEY)
        .execute(&mut *holder)
        .await
        .unwrap();
    let press = tokio::spawn({
        let (store, ada) = (store.clone(), ada.clone());
        async move { store.press_pull_at(&ada, 3, Some(nine)).await }
    });
    waits_for_an_advisory_lock(&mut holder).await;
    assert_eq!(count(&options, "pulls").await, 0, "the press waits");
    holder.commit().await.unwrap();
    press.await.unwrap().unwrap();
    assert_eq!(count(&options, "pulls").await, 1);

    let mut holder = pool.begin().await.unwrap();
    sqlx::query("SELECT pg_advisory_xact_lock($1)")
        .bind(PULL_LOCK_KEY)
        .execute(&mut *holder)
        .await
        .unwrap();
    let taking = tokio::spawn({
        let (store, ids) = (store.clone(), vec![ada.account_id]);
        async move { store.begin_pull(due, nine + 1_000, 3, &ids).await }
    });
    waits_for_an_advisory_lock(&mut holder).await;
    holder.commit().await.unwrap();
    let taken = taking.await.unwrap().unwrap().unwrap();
    assert_eq!(
        taken.scheduled_at_ms, nine,
        "the start takes up the press after the lock"
    );
}

/// "Run now" (AC7): a scheduled search starts inside the 30 minutes after a pressed search finished, and the press does
/// not stop it.
#[tokio::test]
async fn a_scheduled_search_starts_inside_the_thirty_minute_wait_after_a_press() {
    let (store, options) = fresh("run now scheduled in wait").await;
    let pool = server_pool(options.clone()).await;
    let ada = candidate(&store).await;

    let pressed = utc(&pool, "2026-12-27 17:20:00Z").await;
    store.press_pull_at(&ada, 3, Some(pressed)).await.unwrap();
    let finished = utc(&pool, "2026-12-27 17:40:00Z").await;
    finish_open(&options, finished).await;

    // A press 25 minutes after the finish is refused: it is inside the wait.
    let inside = utc(&pool, "2026-12-27 18:05:00Z").await;
    assert!(matches!(
        store.press_pull_at(&ada, 3, Some(inside)).await,
        Err(Error::SearchNotStarted)
    ));
    // The 12 PM Chicago search (18:00 UTC) is inside the same wait, and it starts.
    let noon = utc(&pool, "2026-12-27 18:00:00Z").await;
    let scheduled = store
        .begin_pull(noon, noon + 60_000, 3, &[ada.account_id])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(scheduled.scheduled_at_ms, noon);
    assert_eq!(count(&options, "pulls").await, 2);
}

/// "Run now": a press made after the next scheduled time is left for that time's check. The 6 AM check that read its
/// times before 12 PM does not take it up, so the 12 PM search still starts and this press is that search.
#[tokio::test]
async fn a_press_after_a_scheduled_time_is_left_for_that_times_check() {
    let (store, options) = fresh("run now after schedule").await;
    let pool = server_pool(options.clone()).await;
    let ada = candidate(&store).await;
    let due = utc(&pool, "2026-12-27 12:00:00Z").await;
    let noon = utc(&pool, "2026-12-27 18:00:00Z").await;

    let pressed = noon + 10_000;
    store.press_pull_at(&ada, 3, Some(pressed)).await.unwrap();
    // The check read the times before 12 PM and runs after it.
    assert_eq!(
        store
            .begin_pull(due, noon + 20_000, 3, &[ada.account_id])
            .await
            .unwrap(),
        None,
        "the 6 AM check leaves the press alone"
    );
    let started = store
        .begin_pull(noon, noon + 30_000, 3, &[ada.account_id])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(started.scheduled_at_ms, pressed);
    assert_eq!(count(&options, "pulls").await, 1, "one search, not two");
}

/// "Run now": a pulled search keeps a row only for the accounts it searches. An account that is no candidate when the
/// pull task takes the search up has no row, so its jobs are not counted as searched.
#[tokio::test]
async fn a_pulled_search_drops_the_accounts_that_are_no_longer_candidates() {
    let (store, options) = fresh("run now candidates").await;
    let pool = server_pool(options.clone()).await;
    let ada = candidate(&store).await;
    let bob = account(&store, "bob@example.com", [2; 32]).await;
    titles(&store, &bob, None, Some("Engineer")).await;
    let nine = utc(&pool, "2026-12-27 15:00:00Z").await;
    store.press_pull_at(&ada, 3, Some(nine)).await.unwrap();
    assert_eq!(count(&options, "pull_accounts").await, 2);

    let due = utc(&pool, "2026-12-27 12:00:00Z").await;
    store
        .begin_pull(due, nine + 1_000, 3, &[ada.account_id])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(
        count(&options, "pull_accounts").await,
        1,
        "Bob is not searched"
    );
}

/// "Run now": closing open pulls keeps a search while an account that can be searched has saved titles, and closes it
/// once every titled account is one the rules leave out.
#[tokio::test]
async fn closing_open_pulls_keeps_a_search_that_an_account_can_use() {
    let (store, options) = fresh("run now close").await;
    let pool = server_pool(options.clone()).await;
    let ada = candidate(&store).await;
    let nine = utc(&pool, "2026-12-27 15:00:00Z").await;
    store.press_pull_at(&ada, 3, Some(nine)).await.unwrap();

    // Ada is titled and not refused: the search stays open.
    store.close_open_pulls(nine + 1_000, &[]).await.unwrap();
    assert!(
        store
            .pull_status(ada.account_id)
            .await
            .unwrap()
            .running
            .is_some()
    );
    // Every titled account is refused: the search is closed.
    store
        .close_open_pulls(nine + 2_000, &[ada.account_id])
        .await
        .unwrap();
    assert!(
        store
            .pull_status(ada.account_id)
            .await
            .unwrap()
            .running
            .is_none()
    );
}

/// "Run now": a search that read a board keeps its accounts' rows when closing open pulls closes it, so the account it
/// searched stays marked as searched. Only a search that read no board loses its rows.
#[tokio::test]
async fn closing_a_search_that_read_a_board_keeps_its_accounts_rows() {
    let (store, options) = fresh("run now close read").await;
    let pool = server_pool(options.clone()).await;
    let ada = candidate(&store).await;
    let nine = utc(&pool, "2026-12-27 15:00:00Z").await;
    store.press_pull_at(&ada, 3, Some(nine)).await.unwrap();
    let due = utc(&pool, "2026-12-27 12:00:00Z").await;
    let pull = store
        .begin_pull(due, nine + 1_000, 3, &[ada.account_id])
        .await
        .unwrap()
        .unwrap();
    store
        .save_board(
            pull.id,
            nine + 1_000,
            BoardSave {
                platform: "greenhouse".into(),
                board: "acme".into(),
                tried_at_ms: nine + 1_000,
                result: BoardResult::Empty,
                postings: Vec::new(),
                candidates: vec![ada.account_id],
                left_out: Vec::new(),
            },
        )
        .await
        .unwrap();
    assert_eq!(count(&options, "pull_accounts").await, 1);

    // Every titled account is refused: the search is closed, and it read a board, so Ada's row stays.
    store
        .close_open_pulls(nine + 2_000, &[ada.account_id])
        .await
        .unwrap();
    assert_eq!(
        count(&options, "pull_accounts").await,
        1,
        "a search that read a board keeps its accounts' rows"
    );
    assert!(searched(&store, &ada).await);
}
