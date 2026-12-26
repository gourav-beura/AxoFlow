//! Cover letters and the pickup of released jobs (docs/adr/0061-writer-and-reviewer.md): what a release opens, what a
//! station's two moves store, your approve and ask again, and take back. Every person and posting is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    clippy::indexing_slicing,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{Error, LetterRefusal, LetterReview, NewLetter, Owner, Pickup, Store};
use axoflow_pipeline::claim::{Queue, QueueRequest};
use axoflow_pipeline::letter::Sentence;
use axoflow_pipeline::stage::{Stage, Step};
use sqlx::postgres::PgPool;
use support::{account, act_with, fresh, new_job, owner, server_pool, station};

async fn setup(name: &str) -> (Store, PgPool, Owner) {
    let (store, options) = fresh(name).await;
    let me = owner(&store).await;
    (store, server_pool(options).await, me)
}

async fn save_profile_row(pool: &PgPool, account: i64) {
    sqlx::query(
        "INSERT INTO profile (version, details, saved_at_ms, account_id) VALUES (1, '{}'::jsonb, 1, $1)",
    )
    .bind(account)
    .execute(pool)
    .await
    .unwrap();
}

/// A found, held and listed job of the first account, with a description.
async fn pulled(store: &Store, pool: &PgPool, name: &str) -> i64 {
    let mut new = new_job(&format!("https://example.com/letter-{name}"));
    new.posting.description = Some("We build things.".into());
    let id = store.add(new).await.unwrap().id;
    sqlx::query("UPDATE job_work SET held = true, listed = true WHERE job_id = $1")
        .bind(id)
        .execute(pool)
        .await
        .unwrap();
    id
}

async fn released(pool: &PgPool, id: i64) -> bool {
    sqlx::query_scalar("SELECT released_for_writing FROM job_work WHERE job_id = $1")
        .bind(id)
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn apply(store: &Store, me: &Owner, id: i64) {
    store
        .apply_queue_move(me, id, QueueRequest::Add)
        .await
        .unwrap();
}

fn letter(text: &str) -> NewLetter {
    NewLetter {
        sentences: vec![Sentence {
            text: text.into(),
            evidence: vec!["Rust".into()],
            starts_paragraph: true,
        }],
        greeting: "Dear Acme team,".into(),
        signoff_name: Some("Ada Byron".into()),
        profile_mark: "p1".into(),
        posting_mark: "q1".into(),
        writer_version: 1,
        writer_model: "writer-model".into(),
    }
}

/// Claims the job, stores a letter, claims it again and stores the check's result.
async fn write_and_check(store: &Store, id: i64, findings: &[&str]) {
    let claim = store.claim_job(id, "test").await.unwrap();
    store
        .report_letter(
            id,
            claim.number,
            &letter("I use Rust."),
            &act_with(Step::DraftWritten, station("Writer"), "written"),
        )
        .await
        .unwrap();
    let claim = store.claim_job(id, "test").await.unwrap();
    let review = LetterReview {
        code_findings: Vec::new(),
        review_findings: findings.iter().map(|f| (*f).into()).collect(),
        reviewer: Some((1, "reviewer-model".into())),
    };
    let step = if findings.is_empty() {
        Step::ReviewPassed
    } else {
        Step::ReviewFindings
    };
    store
        .report_review(
            id,
            claim.number,
            &review,
            &act_with(step, station("Reviewer"), "checked"),
        )
        .await
        .unwrap();
}

async fn stage(store: &Store, id: i64) -> Stage {
    store.job(id).await.unwrap().state.stage()
}

#[tokio::test]
async fn ac1_apply_releases_that_job_only_and_a_pickup_takes_only_a_released_one() {
    let (store, pool, me) = setup("letter release").await;
    let one = pulled(&store, &pool, "one").await;
    let other = pulled(&store, &pool, "other").await;
    save_profile_row(&pool, me.account_id).await;
    apply(&store, &me, one).await;
    assert!(released(&pool, one).await);
    assert!(!released(&pool, other).await);
    assert_eq!(stage(&store, other).await, Stage::Found);
    assert!(matches!(
        store
            .claim_next_not_pulled(Queue::Prepare, "loop")
            .await
            .unwrap(),
        Pickup::Nothing { .. }
    ));
    assert!(matches!(
        store.claim_job(other, "loop").await,
        Err(Error::NotInQueue { .. })
    ));
    let Pickup::Claimed { claim, .. } = store.claim_next(Queue::Prepare, "loop").await.unwrap()
    else {
        panic!("the released job is in the prepare queue");
    };
    assert_eq!(claim.job.id, one);
    let work = store.job_work(one).await.unwrap();
    assert!(work.held && work.claimed);
}

#[tokio::test]
async fn ac2_ac14_a_job_queued_earlier_or_without_what_writing_needs_is_not_picked_up() {
    let (store, pool, me) = setup("letter pickup").await;
    let id = pulled(&store, &pool, "a").await;
    apply(&store, &me, id).await;
    // No saved profile.
    assert!(matches!(
        store.claim_next(Queue::Prepare, "loop").await.unwrap(),
        Pickup::Nothing { .. }
    ));
    save_profile_row(&pool, me.account_id).await;
    sqlx::query("UPDATE postings SET description = '  '")
        .execute(&pool)
        .await
        .unwrap();
    assert!(matches!(
        store.claim_next(Queue::Prepare, "loop").await.unwrap(),
        Pickup::Nothing { .. }
    ));
    sqlx::query("UPDATE postings SET description = 'text'")
        .execute(&pool)
        .await
        .unwrap();
    sqlx::query("UPDATE job_work SET released_for_writing = false")
        .execute(&pool)
        .await
        .unwrap();
    assert!(matches!(
        store.claim_next(Queue::Prepare, "loop").await.unwrap(),
        Pickup::Nothing { .. }
    ));
    // Write the letter releases it, with no history row, and a second press writes nothing.
    let rows = |id| {
        let store = store.clone();
        let account = me.account_id;
        async move {
            store
                .job_detail(account, id)
                .await
                .unwrap()
                .unwrap()
                .history
                .len()
        }
    };
    let before = rows(id).await;
    apply(&store, &me, id).await;
    apply(&store, &me, id).await;
    assert_eq!(rows(id).await, before);
    assert!(released(&pool, id).await);
}

#[tokio::test]
async fn ac3_ac6_ac8_a_letter_is_stored_checked_and_approved_by_version() {
    let (store, pool, me) = setup("letter approve").await;
    let id = pulled(&store, &pool, "a").await;
    apply(&store, &me, id).await;
    write_and_check(&store, id, &[]).await;
    assert_eq!(stage(&store, id).await, Stage::AwaitingApproval);
    let stored = store.letter(id).await.unwrap().unwrap();
    assert_eq!((stored.version, stored.passed), (1, Some(true)));
    assert_eq!(stored.sentences, letter("I use Rust.").sentences);
    let view = store
        .job_detail(me.account_id, id)
        .await
        .unwrap()
        .unwrap()
        .view;
    assert_eq!(view.job.reason, "found by the feed");

    assert_eq!(
        store.approve_letter(&me, id, 2).await.unwrap(),
        Err(LetterRefusal::Changed)
    );
    assert_eq!(stage(&store, id).await, Stage::AwaitingApproval);
    assert_eq!(store.approve_letter(&me, id, 1).await.unwrap(), Ok(()));
    assert_eq!(store.approve_letter(&me, id, 1).await.unwrap(), Ok(()));
    assert_eq!(stage(&store, id).await, Stage::Ready);
    assert!(!released(&pool, id).await);
    assert!(
        store
            .letter(id)
            .await
            .unwrap()
            .unwrap()
            .approved_at_ms
            .is_some()
    );
    assert!(matches!(
        store.claim_next(Queue::Apply, "filler").await.unwrap(),
        Pickup::Nothing { .. }
    ));
    let other = account(&store, "other@example.com", [2; 32]).await;
    assert!(matches!(
        store.approve_letter(&other, id, 1).await,
        Err(Error::NotFound { .. })
    ));
    assert!(matches!(
        store.send_back_letter(&other, id, None).await,
        Err(Error::NotFound { .. })
    ));
}

#[tokio::test]
async fn ac7_ac9_three_failed_rounds_need_you_and_asking_again_starts_over() {
    let (store, pool, me) = setup("letter rounds").await;
    let id = pulled(&store, &pool, "a").await;
    apply(&store, &me, id).await;
    for _ in 0..3 {
        write_and_check(&store, id, &["Sentence 1: not held."]).await;
    }
    assert_eq!(stage(&store, id).await, Stage::NeedsYou);
    assert_eq!(
        store.approve_letter(&me, id, 3).await.unwrap(),
        Err(LetterRefusal::WrongStage)
    );
    assert_eq!(
        store
            .send_back_letter(&me, id, Some("  Be shorter. "))
            .await
            .unwrap(),
        Ok(())
    );
    // The same press again writes nothing.
    assert_eq!(
        store
            .send_back_letter(&me, id, Some("Be shorter."))
            .await
            .unwrap(),
        Ok(())
    );
    let job = store.job(id).await.unwrap();
    assert_eq!(job.state.stage(), Stage::Shortlisted);
    assert_eq!(job.state.review_rounds(), 0);
    assert!(released(&pool, id).await);
    let asked = store.letter(id).await.unwrap().unwrap();
    assert!(asked.asked_again);
    assert_eq!(asked.comment.as_deref(), Some("Be shorter."));
    write_and_check(&store, id, &[]).await;
    let next = store.letter(id).await.unwrap().unwrap();
    assert_eq!(next.version, 4);
    assert_eq!(next.comment.as_deref(), Some("Be shorter."));
    store.approve_letter(&me, id, 4).await.unwrap().unwrap();
    assert_eq!(store.send_back_letter(&me, id, None).await.unwrap(), Ok(()));
    assert_eq!(stage(&store, id).await, Stage::Shortlisted);
    assert_eq!(
        store.letter(id).await.unwrap().unwrap().approved_at_ms,
        None
    );
}

#[tokio::test]
async fn ac10_take_back_ends_the_claim_and_a_late_letter_is_not_stored() {
    let (store, pool, me) = setup("letter take back").await;
    let id = pulled(&store, &pool, "a").await;
    apply(&store, &me, id).await;
    write_and_check(&store, id, &[]).await;
    store.approve_letter(&me, id, 1).await.unwrap().unwrap();
    store
        .apply_queue_move(&me, id, QueueRequest::TakeBack)
        .await
        .unwrap();
    assert_eq!(stage(&store, id).await, Stage::Found);
    assert!(!released(&pool, id).await);
    assert!(store.letter(id).await.unwrap().is_none());

    // A new press writes a new letter, under the next version number.
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    apply(&store, &me, id).await;
    let claim = store.claim_job(id, "test").await.unwrap();
    store
        .apply_queue_move(&me, id, QueueRequest::TakeBack)
        .await
        .unwrap();
    let late = store
        .report_letter(
            id,
            claim.number,
            &letter("late"),
            &act_with(Step::DraftWritten, station("Writer"), "written"),
        )
        .await;
    assert!(matches!(late, Err(Error::ClaimLost { .. })), "{late:?}");
    tokio::time::sleep(std::time::Duration::from_millis(5)).await;
    apply(&store, &me, id).await;
    write_and_check(&store, id, &[]).await;
    assert_eq!(store.letter(id).await.unwrap().unwrap().version, 2);
}

#[tokio::test]
async fn ac17_a_job_under_way_stays_in_the_list_without_a_listing_or_titles() {
    let (store, pool, me) = setup("letter list").await;
    let id = pulled(&store, &pool, "a").await;
    apply(&store, &me, id).await;
    write_and_check(&store, id, &[]).await;
    sqlx::query("UPDATE job_work SET listed = false")
        .execute(&pool)
        .await
        .unwrap();
    let listing = store.list_jobs(me.account_id).await.unwrap();
    let ids: Vec<i64> = listing.jobs.iter().map(|view| view.job.id).collect();
    assert_eq!(ids, vec![id]);
    assert!(listing.jobs[0].released && !listing.jobs[0].claimed);
    assert!(listing.jobs[0].has_description);
    assert_eq!(listing.not_shown, 0);
}

#[tokio::test]
async fn the_board_lists_released_jobs_in_the_order_they_are_picked_up() {
    let (store, pool, me) = setup("letter board order").await;
    save_profile_row(&pool, me.account_id).await;
    let mut ids = Vec::new();
    for name in ["a", "b", "c"] {
        let id = pulled(&store, &pool, name).await;
        apply(&store, &me, id).await;
        ids.push(id);
    }
    let [a, b, c] = ids[..] else {
        panic!("three jobs");
    };
    // `a` has a letter under way. `c` was released before `b`, though it entered its stage after it.
    let claim = store.claim_job(a, "test").await.unwrap();
    store
        .report_letter(
            a,
            claim.number,
            &letter("I use Rust."),
            &act_with(Step::DraftWritten, station("Writer"), "written"),
        )
        .await
        .unwrap();
    for (id, at) in [(c, 1_i64), (b, 2), (a, 3)] {
        sqlx::query("UPDATE job_work SET released_for_writing_at_ms = $2 WHERE job_id = $1")
            .bind(id)
            .bind(at)
            .execute(&pool)
            .await
            .unwrap();
    }
    let board = store.board(Queue::Prepare).await.unwrap();
    let listed: Vec<i64> = board.first_waiting.iter().map(|job| job.id).collect();
    assert_eq!(listed, [a, c, b]);
    for id in listed {
        let Pickup::Claimed { claim, .. } = store.claim_next(Queue::Prepare, "loop").await.unwrap()
        else {
            panic!("a released job waits");
        };
        assert_eq!(claim.job.id, id);
    }
}
