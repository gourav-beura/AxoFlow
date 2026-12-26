//! Match scores in the database: the daily limit under two writers (AC4), a batch whose fate is not known (AC5), the
//! day a batch belongs to (AC6), what a day holds once a batch ends (AC7), and what a job's facts are (AC9, AC11).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{COMMIT_TO_DAY, NewScoreRequest, Reserved, ScoreResult, Store};
use axoflow_pipeline::claim::QueueRequest;
use axoflow_pipeline::scoring::{Checked, Concern, DAILY_LIMIT_NANO, RequestOutcome};
use axoflow_pipeline::stage::Stage;
use sqlx::postgres::PgPool;
use support::{fresh, new_job, owner, server_pool};

/// A pulled job that its board lists, with a description.
async fn pulled(store: &Store, pool: &PgPool, name: &str) -> i64 {
    let mut new = new_job(&format!("https://example.com/score-{name}"));
    new.posting.description = Some(format!("Work on {name}"));
    let id = store.add(new).await.unwrap().id;
    sqlx::query("UPDATE job_work SET held = TRUE, listed = TRUE WHERE job_id = $1")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    id
}

fn request(job_id: i64, reserved_nano: u64) -> NewScoreRequest {
    NewScoreRequest {
        job_id,
        last_request: None,
        candidate_mark: "candidate".into(),
        posting_mark: "posting".into(),
        instruction_version: 1,
        reserved_nano,
    }
}

/// The batch and its request IDs, for a reservation that must work.
async fn reserve(store: &Store, requests: &[NewScoreRequest], at: Option<i64>) -> (i64, Vec<i64>) {
    match store.reserve_scores(requests, at).await.unwrap() {
        Reserved::Batch { batch_id, requests } => {
            (batch_id, requests.into_iter().map(|(id, _)| id).collect())
        }
        other => panic!("not reserved: {other:?}"),
    }
}

fn result(request_id: i64, spent: Option<u64>, outcome: RequestOutcome) -> ScoreResult {
    ScoreResult {
        request_id,
        spent_nano: spent,
        outcome,
        checked: (outcome == RequestOutcome::Scored).then(|| Checked {
            score_tenths: 46,
            fits: vec!["Rust".into()],
            gaps: vec!["Kafka".into()],
            concern: Concern::Pay,
        }),
    }
}

async fn days(pool: &PgPool) -> Vec<(String, i64)> {
    sqlx::query_as("SELECT day::text, committed_nano FROM score_days ORDER BY day")
        .fetch_all(pool)
        .await
        .unwrap()
}

async fn set_today(store: &Store, pool: &PgPool, committed: i64) {
    let day: String = sqlx::query_scalar(
        "SELECT (clock_timestamp() AT TIME ZONE time_zone)::date::text FROM settings WHERE id = 1",
    )
    .fetch_one(pool)
    .await
    .unwrap();
    sqlx::query("INSERT INTO score_days (day, committed_nano) VALUES ($1::date, $2)")
        .bind(day)
        .bind(committed)
        .execute(pool)
        .await
        .unwrap();
    assert_eq!(
        store.score_day(None).await.unwrap().committed_nano,
        u64::try_from(committed).unwrap()
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn two_reservations_at_once_open_one_batch_and_never_pass_the_limit() {
    for round in 0..5 {
        let (store, options) = fresh("scores two writers").await;
        owner(&store).await;
        let pool = server_pool(options.clone()).await;
        let mut jobs = Vec::new();
        for n in 0..10 {
            jobs.push(pulled(&store, &pool, &format!("{round}-{n}")).await);
        }
        set_today(&store, &pool, 950_000_000).await;
        let requests: Vec<NewScoreRequest> =
            jobs.iter().map(|&id| request(id, 20_000_000)).collect();
        // Two stores are two sets of connections, as two servers have.
        let other = Store::connect_with(options).await.unwrap();
        let (a, b) = tokio::join!(
            store.reserve_scores(&requests, None),
            other.reserve_scores(&requests, None)
        );
        let made: Vec<Reserved> = [a.unwrap(), b.unwrap()]
            .into_iter()
            .filter(|r| matches!(r, Reserved::Batch { .. }))
            .collect();
        assert_eq!(made.len(), 1);
        let Reserved::Batch { requests: sent, .. } = &made[0] else {
            panic!()
        };
        assert_eq!(
            sent.len(),
            2,
            "only what fits is stored, so only that is sent"
        );
        assert_eq!(days(&pool).await[0].1, 990_000_000);
    }
}

#[tokio::test]
async fn nothing_that_does_not_fit_is_stored_and_the_day_says_so() {
    let (store, options) = fresh("scores no room").await;
    owner(&store).await;
    let pool = server_pool(options).await;
    let job = pulled(&store, &pool, "a").await;
    set_today(&store, &pool, 990_000_000).await;
    let got = store
        .reserve_scores(&[request(job, 20_000_000)], None)
        .await
        .unwrap();
    assert_eq!(got, Reserved::NoRoom);
    assert!(store.score_day(None).await.unwrap().is_full);
    assert!(store.open_score_batch().await.unwrap().is_none());
}

#[tokio::test]
async fn the_database_refuses_a_day_past_the_limit_whoever_writes_it() {
    let (store, options) = fresh("scores check").await;
    let pool = server_pool(options).await;
    set_today(&store, &pool, 1_000_000_000).await;
    assert_eq!(DAILY_LIMIT_NANO, 1_000_000_000);
    for statement in [
        "UPDATE score_days SET committed_nano = 1000000001",
        "UPDATE score_days SET committed_nano = committed_nano + 1",
        "UPDATE score_days SET committed_nano = -1",
        "INSERT INTO score_days (day, committed_nano) VALUES ('2000-01-01', 1000000001)",
    ] {
        assert!(
            sqlx::query(statement).execute(&pool).await.is_err(),
            "{statement}"
        );
    }
}

#[tokio::test]
async fn a_lost_batch_keeps_its_reservation_and_its_jobs_need_a_new_one() {
    let (store, options) = fresh("scores lost").await;
    let me = owner(&store).await.account_id;
    let pool = server_pool(options).await;
    let job = pulled(&store, &pool, "a").await;
    let (batch, _) = reserve(&store, &[request(job, 600_000_000)], None).await;
    let open = store.open_score_batch().await.unwrap().unwrap();
    assert_eq!(
        (open.id, open.api_id, open.sent_age_ms),
        (batch, None, None)
    );
    assert!(store.score_batch_lost(batch).await.unwrap());
    assert!(!store.score_batch_lost(batch).await.unwrap());
    assert!(
        !store
            .score_batch_sent(batch, "msgbatch_late")
            .await
            .unwrap()
    );
    assert_eq!(days(&pool).await[0].1, 600_000_000);

    let facts = &store.score_jobs(me, Some(job), true).await.unwrap()[0];
    assert_eq!(
        facts.last.as_ref().unwrap().outcome,
        Some(RequestOutcome::NotRun)
    );
    let mut again = request(job, 600_000_000);
    again.last_request = facts.last.as_ref().map(|r| r.id);
    assert_eq!(
        store.reserve_scores(&[again.clone()], None).await.unwrap(),
        Reserved::NoRoom
    );
    again.reserved_nano = 100_000_000;
    reserve(&store, &[again], None).await;
    assert_eq!(days(&pool).await[0].1, 700_000_000);
}

/// A job that another batch took after it was chosen is left out.
#[tokio::test]
async fn a_job_scored_since_it_was_chosen_is_not_reserved_again() {
    let (store, options) = fresh("scores chosen").await;
    owner(&store).await;
    let pool = server_pool(options).await;
    let job = pulled(&store, &pool, "a").await;
    let stale_choice = request(job, 10_000_000);
    let (batch, ids) = reserve(&store, std::slice::from_ref(&stale_choice), None).await;
    assert!(store.score_batch_sent(batch, "msgbatch_1").await.unwrap());
    let done = [result(ids[0], Some(1_000), RequestOutcome::Scored)];
    store.settle_scores(batch, &done).await.unwrap().unwrap();
    assert_eq!(
        store.reserve_scores(&[stale_choice], None).await.unwrap(),
        Reserved::Nothing
    );
}

#[tokio::test]
async fn a_refused_batch_gives_its_reservation_back_and_counts_no_try() {
    let (store, options) = fresh("scores refused").await;
    let me = owner(&store).await.account_id;
    let pool = server_pool(options).await;
    let job = pulled(&store, &pool, "a").await;
    let (batch, _) = reserve(&store, &[request(job, 50_000_000)], None).await;
    assert!(store.score_batch_refused(batch).await.unwrap());
    assert_eq!(days(&pool).await[0].1, 0);
    let facts = &store.score_jobs(me, Some(job), false).await.unwrap()[0];
    assert_eq!((facts.last.clone(), facts.tries), (None, 0));
}

#[tokio::test]
async fn an_ended_batch_leaves_the_day_with_what_was_really_charged() {
    let (store, options) = fresh("scores settle").await;
    let me = owner(&store).await.account_id;
    let pool = server_pool(options).await;
    let mut jobs = Vec::new();
    for name in ["known", "unknown", "expired"] {
        jobs.push(pulled(&store, &pool, name).await);
    }
    let requests: Vec<NewScoreRequest> = jobs.iter().map(|&id| request(id, 40_000_000)).collect();
    let (batch, ids) = reserve(&store, &requests, None).await;
    assert!(store.score_batch_sent(batch, "msgbatch_1").await.unwrap());
    let results = [
        result(ids[0], Some(7_000_000), RequestOutcome::Scored),
        result(ids[1], None, RequestOutcome::Failed),
        result(ids[2], Some(0), RequestOutcome::NotRun),
    ];
    let settled = store.settle_scores(batch, &results).await.unwrap().unwrap();
    assert!(!settled.over_reservation);
    assert_eq!(days(&pool).await[0].1, 47_000_000);
    // Reading the results a second time changes nothing.
    assert!(
        store
            .settle_scores(batch, &results)
            .await
            .unwrap()
            .is_none()
    );
    assert_eq!(days(&pool).await[0].1, 47_000_000);

    let score = store.score_jobs(me, Some(jobs[0]), false).await.unwrap()[0]
        .score
        .clone()
        .unwrap();
    assert_eq!(score.checked.score_tenths, 46);
    assert_eq!(score.checked.fits, ["Rust"]);
    assert_eq!(score.checked.concern, Concern::Pay);
    let expired = &store.score_jobs(me, Some(jobs[2]), false).await.unwrap()[0];
    assert_eq!(expired.tries, 1);
    assert!(expired.score.is_none());
}

#[tokio::test]
async fn a_cost_above_the_reservation_closes_the_day() {
    let (store, options) = fresh("scores over").await;
    owner(&store).await;
    let pool = server_pool(options).await;
    let job = pulled(&store, &pool, "a").await;
    let (batch, ids) = reserve(&store, &[request(job, 10_000)], None).await;
    store.score_batch_sent(batch, "msgbatch_1").await.unwrap();
    let results = [result(ids[0], Some(20_000), RequestOutcome::Scored)];
    assert!(
        store
            .settle_scores(batch, &results)
            .await
            .unwrap()
            .unwrap()
            .over_reservation
    );
    assert_eq!(days(&pool).await[0].1, 1_000_000_000);
}

#[tokio::test]
async fn a_job_removed_while_its_batch_runs_still_costs_its_share() {
    let (store, options) = fresh("scores removed").await;
    owner(&store).await;
    let pool = server_pool(options).await;
    let kept = pulled(&store, &pool, "kept").await;
    let gone = pulled(&store, &pool, "gone").await;
    let (batch, ids) = reserve(
        &store,
        &[request(kept, 40_000_000), request(gone, 40_000_000)],
        None,
    )
    .await;
    store.score_batch_sent(batch, "msgbatch_1").await.unwrap();
    store
        .remove_jobs_of(&["https://example.com/score-gone"], "test")
        .await
        .unwrap();
    let results = [
        result(ids[0], Some(5_000_000), RequestOutcome::Scored),
        result(ids[1], Some(3_000_000), RequestOutcome::Scored),
    ];
    store.settle_scores(batch, &results).await.unwrap().unwrap();
    assert_eq!(days(&pool).await[0].1, 8_000_000);
}

/// Epoch milliseconds of a time in America/Chicago.
async fn chicago(pool: &PgPool, local: &str) -> i64 {
    sqlx::query_scalar(
        "SELECT (extract(epoch from $1::timestamp AT TIME ZONE 'America/Chicago') * 1000)::bigint",
    )
    .bind(local.to_string())
    .fetch_one(pool)
    .await
    .unwrap()
}

#[tokio::test]
async fn a_day_is_a_calendar_day_in_the_settings_time_zone_also_when_the_clocks_change() {
    for (late, early, hours) in [
        ("2026-06-01 23:59", "2026-06-02 00:01", 24),
        // The day the clocks go forward has 23 hours, and the day they go back has 25.
        ("2026-03-08 23:59", "2026-03-09 00:01", 23),
        ("2026-11-01 23:59", "2026-11-02 00:01", 25),
    ] {
        let (store, options) = fresh("scores days").await;
        owner(&store).await;
        let pool = server_pool(options).await;
        let first = pulled(&store, &pool, "first").await;
        let second = pulled(&store, &pool, "second").await;
        let at = chicago(&pool, late).await;
        let next = chicago(&pool, early).await;

        let day = store.score_day(Some(at)).await.unwrap();
        assert_eq!(
            day.next_ms,
            at + 60_000,
            "{late}: the next day starts at midnight"
        );
        let start = chicago(&pool, &late.replace("23:59", "00:00")).await;
        assert_eq!(day.next_ms - start, hours * 3_600_000, "{late}");

        let (batch, ids) = reserve(&store, &[request(first, 40_000_000)], Some(at)).await;
        store.score_batch_sent(batch, "msgbatch_1").await.unwrap();
        // It ends on the next day and settles on the day it was reserved in.
        let done = [result(ids[0], Some(9_000_000), RequestOutcome::Scored)];
        store.settle_scores(batch, &done).await.unwrap().unwrap();
        reserve(&store, &[request(second, 30_000_000)], Some(next)).await;
        let held: Vec<i64> = days(&pool).await.into_iter().map(|d| d.1).collect();
        assert_eq!(held, [9_000_000, 30_000_000], "{late}");
    }
}

#[tokio::test]
async fn a_jobs_facts_follow_its_board_stage_and_text() {
    let (store, options) = fresh("scores facts").await;
    let me = owner(&store).await.account_id;
    let pool = server_pool(options).await;
    let job = pulled(&store, &pool, "a").await;
    let blank = pulled(&store, &pool, "blank").await;
    sqlx::query("UPDATE postings SET description = E' \\n\\t ' WHERE url LIKE '%score-blank'")
        .execute(&pool)
        .await
        .unwrap();
    let read = |id: i64| {
        let store = store.clone();
        async move {
            store
                .score_jobs(me, Some(id), true)
                .await
                .unwrap()
                .remove(0)
        }
    };
    assert!(!read(blank).await.eligible);
    assert!(!read(blank).await.has_description);
    let before = read(job).await;
    assert!(before.eligible);
    assert_eq!(before.description.as_deref(), Some("Work on a"));

    // White space alone changes no mark; a word does.
    sqlx::query("UPDATE postings SET description = E'Work   on\\n a ' WHERE url LIKE '%score-a'")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(read(job).await.posting_mark, before.posting_mark);
    sqlx::query("UPDATE postings SET title = 'Manager' WHERE url LIKE '%score-a'")
        .execute(&pool)
        .await
        .unwrap();
    assert_ne!(read(job).await.posting_mark, before.posting_mark);

    // A queued job is scored as a found one is, under the same conditions, and keeps its stage.
    store
        .act(
            job,
            &support::act(axoflow_pipeline::stage::Step::Shortlist, support::you()),
        )
        .await
        .unwrap();
    assert!(read(job).await.eligible);
    sqlx::query("UPDATE job_work SET listed = FALSE WHERE job_id = $1")
        .bind(job)
        .execute(&pool)
        .await
        .unwrap();
    assert!(!read(job).await.eligible);
    // Another account sees none of it, and marks none of it.
    let other = support::account(&store, "other@example.com", [2; 32]).await;
    assert!(
        store
            .score_jobs(other.account_id, None, true)
            .await
            .unwrap()
            .is_empty()
    );
}

#[tokio::test]
async fn a_refresh_marks_only_the_accounts_own_jobs() {
    let (store, options) = fresh("scores refresh").await;
    let me = owner(&store).await.account_id;
    let other = support::account(&store, "other@example.com", [2; 32]).await;
    let pool = server_pool(options).await;
    let job = pulled(&store, &pool, "a").await;
    let (batch, ids) = reserve(&store, &[request(job, 10_000_000)], None).await;
    store.score_batch_sent(batch, "msgbatch_1").await.unwrap();
    let done = [result(ids[0], Some(1_000), RequestOutcome::Scored)];
    store.settle_scores(batch, &done).await.unwrap().unwrap();
    let refreshed = || async {
        store.score_jobs(me, Some(job), false).await.unwrap()[0]
            .last
            .as_ref()
            .unwrap()
            .refresh
    };
    store
        .request_score_refresh(other.account_id, &[ids[0]])
        .await
        .unwrap();
    assert!(!refreshed().await);
    store.request_score_refresh(me, &[ids[0]]).await.unwrap();
    store.request_score_refresh(me, &[ids[0]]).await.unwrap();
    assert!(refreshed().await);
}

/// The button reads the requests and then marks them. A batch reserved, or settled, in between is not paid for again.
#[tokio::test]
async fn a_refresh_leaves_a_request_made_since_the_jobs_were_read() {
    let (store, options) = fresh("scores refresh race").await;
    let me = owner(&store).await.account_id;
    let pool = server_pool(options).await;
    let job = pulled(&store, &pool, "a").await;
    let (batch, ids) = reserve(&store, &[request(job, 10_000_000)], None).await;
    store.score_batch_sent(batch, "msgbatch_1").await.unwrap();
    let done = [result(ids[0], Some(1_000), RequestOutcome::Failed)];
    store.settle_scores(batch, &done).await.unwrap().unwrap();
    let read = ids[0];

    let mut again = request(job, 10_000_000);
    again.last_request = Some(read);
    let (batch, next) = reserve(&store, &[again], None).await;
    let marked = || async {
        sqlx::query_scalar::<_, i64>("SELECT count(*) FROM score_requests WHERE refresh")
            .fetch_one(&pool)
            .await
            .unwrap()
    };
    // The one that was read is no longer the latest, and the latest has no result yet.
    store.request_score_refresh(me, &[read]).await.unwrap();
    store.request_score_refresh(me, &[next[0]]).await.unwrap();
    assert_eq!(marked().await, 0);

    store.score_batch_sent(batch, "msgbatch_2").await.unwrap();
    let done = [result(next[0], Some(1_000), RequestOutcome::Scored)];
    store.settle_scores(batch, &done).await.unwrap().unwrap();
    store.request_score_refresh(me, &[read]).await.unwrap();
    assert_eq!(marked().await, 0);
}

/// The statement itself refuses, at a limit below what the column's check would still take.
#[tokio::test]
async fn the_conditional_update_adds_nothing_that_would_pass_the_limit() {
    let (store, options) = fresh("scores conditional").await;
    let pool = server_pool(options).await;
    set_today(&store, &pool, 400_000_000).await;
    let day = days(&pool).await[0].0.clone();
    let add = |amount: i64| {
        sqlx::query(COMMIT_TO_DAY)
            .bind(day.clone())
            .bind(amount)
            .bind(500_000_000_i64)
            .execute(&pool)
    };
    assert_eq!(add(100_000_001).await.unwrap().rows_affected(), 0);
    assert_eq!(days(&pool).await[0].1, 400_000_000);
    assert_eq!(add(100_000_000).await.unwrap().rows_affected(), 1);
    assert_eq!(days(&pool).await[0].1, 500_000_000);
}

/// ADR-0059: the board's read computes a mark only for text it has not marked, and gives the mark the database computes.
#[tokio::test]
async fn the_boards_read_computes_a_mark_once_for_each_text() {
    let (store, options) = fresh("scores marks").await;
    let me = owner(&store).await.account_id;
    let pool = server_pool(options).await;
    for name in ["a", "b", "c"] {
        pulled(&store, &pool, name).await;
    }
    // White space of several kinds, and a posting with no title and no company.
    sqlx::query(
        "UPDATE postings SET description = E'  Rust\\t\\t and\\r\\n\\n Kafka\\u00a0\\u2003team  ' \
         WHERE url LIKE '%score-b'",
    )
    .execute(&pool)
    .await
    .unwrap();
    sqlx::query("UPDATE postings SET title = NULL, company = NULL WHERE url LIKE '%score-c'")
        .execute(&pool)
        .await
        .unwrap();
    let marks = async |descriptions: bool| {
        store
            .score_jobs(me, None, descriptions)
            .await
            .unwrap()
            .into_iter()
            .map(|job| (job.job_id, job.posting_mark))
            .collect::<std::collections::BTreeMap<i64, String>>()
    };
    let in_full = marks(true).await;
    assert_eq!(store.posting_marks_computed(), 0);
    assert_eq!(marks(false).await, in_full);
    assert_eq!(store.posting_marks_computed(), 3);
    assert_eq!(marks(false).await, in_full);
    assert_eq!(store.posting_marks_computed(), 3, "nothing changed");

    sqlx::query("UPDATE postings SET description = 'Work on compilers' WHERE url LIKE '%score-a'")
        .execute(&pool)
        .await
        .unwrap();
    let changed = marks(false).await;
    assert_eq!(store.posting_marks_computed(), 4, "one text changed");
    assert_ne!(changed, in_full);
    assert_eq!(changed, marks(true).await);

    assert!(!Store::score_jobs_statement(false).contains("regexp_replace"));
}

/// A queued job is scored as a found one is: one with no score is reserved and sent, one with a score keeps it, and
/// both stay queued (docs/adr/0060-apply-queue.md).
#[tokio::test]
async fn ac15_queued_jobs_are_sent_and_keep_their_scores_and_stay_queued() {
    let (store, options) = fresh("scores queued").await;
    let who = owner(&store).await;
    let me = who.account_id;
    let pool = server_pool(options).await;
    let scored = pulled(&store, &pool, "scored").await;
    let unscored = pulled(&store, &pool, "unscored").await;
    let (batch, ids) = reserve(&store, &[request(scored, 40_000_000)], None).await;
    assert!(store.score_batch_sent(batch, "msgbatch_1").await.unwrap());
    let done = [result(ids[0], Some(1_000), RequestOutcome::Scored)];
    store.settle_scores(batch, &done).await.unwrap().unwrap();
    for job in [scored, unscored] {
        store
            .apply_queue_move(&who, job, QueueRequest::Add)
            .await
            .unwrap();
    }

    let facts = &store.score_jobs(me, Some(unscored), true).await.unwrap()[0];
    assert!(facts.eligible && facts.score.is_none());
    let (batch, ids) = reserve(&store, &[request(unscored, 40_000_000)], None).await;
    assert!(store.score_batch_sent(batch, "msgbatch_2").await.unwrap());
    let done = [result(ids[0], Some(1_000), RequestOutcome::Scored)];
    store.settle_scores(batch, &done).await.unwrap().unwrap();

    for job in [scored, unscored] {
        let facts = &store.score_jobs(me, Some(job), false).await.unwrap()[0];
        assert!(facts.score.is_some());
        assert_eq!(
            store.job(job).await.unwrap().state.stage(),
            Stage::Shortlisted
        );
    }
}
