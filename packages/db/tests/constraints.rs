//! What the database refuses (AC14), and the one statement that writes a stage (AC9).

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use std::path::Path;

use support::{fresh, raw_insert, server_pool};

#[tokio::test]
async fn ac14_the_database_refuses_an_unknown_stage() {
    let (_store, options) = fresh("ac14 stage").await;
    let pool = server_pool(options).await;
    assert!(
        raw_insert(&pool, "https://example.com/c1", "bogus", None, false)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn ac14_the_database_refuses_skipped_with_no_stage_left() {
    let (_store, options) = fresh("ac14 left").await;
    let pool = server_pool(options).await;
    assert!(
        raw_insert(&pool, "https://example.com/c2", "skipped", None, false)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn ac14_the_database_refuses_submitting_not_marked_maybe_submitted() {
    let (_store, options) = fresh("ac14 maybe").await;
    let pool = server_pool(options).await;
    assert!(
        raw_insert(&pool, "https://example.com/c3", "submitting", None, false)
            .await
            .is_err()
    );
}

#[tokio::test]
async fn ac14_the_database_refuses_a_put_back_to_a_submit_that_is_not_marked() {
    let (_store, options) = fresh("ac14 put back").await;
    let pool = server_pool(options).await;
    // Needs you, left submitting, without the mark: the rules cannot produce this row.
    let direct = sqlx::query(
        "WITH p AS (INSERT INTO postings (platform, source, url, url_key) \
         VALUES ('greenhouse', 'test', 'https://example.com/c5', 'k-c5') RETURNING id) \
         INSERT INTO jobs (posting_id, reason, stage, guided, sent_by_you, left_for_needs_you, \
         maybe_submitted, review_rounds, approved, entered_at_ms) \
         VALUES ((SELECT id FROM p), 'raw', 'needs_you', false, false, \
         'submitting', false, 0, false, 1000)",
    )
    .execute(&pool)
    .await;
    assert!(direct.is_err(), "needs you left submitting needs the mark");
    // Skipped from needs you, which had left waiting for a code: the same rule holds in the nested stage.
    let nested = sqlx::query(
        "WITH p AS (INSERT INTO postings (platform, source, url, url_key) \
         VALUES ('greenhouse', 'test', 'https://example.com/c6', 'k-c6') RETURNING id) \
         INSERT INTO jobs (posting_id, reason, stage, guided, sent_by_you, left_for_skipped, \
         left_for_needs_you, maybe_submitted, review_rounds, approved, entered_at_ms) \
         VALUES ((SELECT id FROM p), 'raw', 'skipped', false, false, 'needs_you', \
         'waiting_code', false, 0, false, 1000)",
    )
    .execute(&pool)
    .await;
    assert!(nested.is_err(), "the nested stage needs the mark too");
    // With the mark, the same row is accepted.
    let marked = sqlx::query(
        "WITH p AS (INSERT INTO postings (platform, source, url, url_key) \
         VALUES ('greenhouse', 'test', 'https://example.com/c7', 'k-c7') RETURNING id) \
         INSERT INTO jobs (posting_id, reason, stage, guided, sent_by_you, left_for_needs_you, \
         maybe_submitted, review_rounds, approved, entered_at_ms) \
         VALUES ((SELECT id FROM p), 'raw', 'needs_you', false, false, \
         'submitting', true, 0, false, 1000)",
    )
    .execute(&pool)
    .await;
    assert!(marked.is_ok(), "{marked:?}");
}

/// Writes a row with the flags given, straight through SQL. The posting fields are fixed; the stage columns are not.
async fn raw_row(
    pool: &sqlx::PgPool,
    url: &str,
    stage: &str,
    left_for_skipped: Option<&str>,
    approved: bool,
    guided: bool,
) -> Result<i64, sqlx::Error> {
    sqlx::query_scalar::<_, i64>(
        "WITH p AS (INSERT INTO postings (platform, source, url, url_key) \
         VALUES ('greenhouse', 'test', $1, $2) RETURNING id) \
         INSERT INTO jobs (posting_id, reason, stage, guided, sent_by_you, left_for_skipped, \
         maybe_submitted, review_rounds, approved, entered_at_ms) \
         VALUES ((SELECT id FROM p), 'raw', $3, $4, false, $5, false, 0, $6, 1000) RETURNING id",
    )
    .bind(url.to_string())
    .bind(support::key_of(url))
    .bind(stage.to_string())
    .bind(guided)
    .bind(left_for_skipped.map(str::to_string))
    .bind(approved)
    .fetch_one(pool)
    .await
}

#[tokio::test]
async fn ac14_the_database_refuses_an_approval_the_moves_never_set() {
    let (_store, options) = fresh("ac14 approval").await;
    let pool = server_pool(options).await;
    // Skipped from ready, approved clear: a job leaves ready only as an approved job, so the row cannot exist.
    assert!(
        raw_row(
            &pool,
            "https://example.com/c8",
            "skipped",
            Some("ready"),
            false,
            false
        )
        .await
        .is_err(),
        "skipped from ready needs the approval flag"
    );
    assert!(
        raw_row(
            &pool,
            "https://example.com/c9",
            "skipped",
            Some("filled"),
            false,
            false
        )
        .await
        .is_err(),
        "skipped from filled needs the approval flag"
    );
}

#[tokio::test]
async fn ac14_the_database_refuses_a_guided_job_the_agent_would_submit() {
    let (_store, options) = fresh("ac14 guided").await;
    let pool = server_pool(options).await;
    let direct = sqlx::query(
        "WITH p AS (INSERT INTO postings (platform, source, url, url_key) \
         VALUES ('greenhouse', 'test', 'https://example.com/g1', 'k-g1') RETURNING id) \
         INSERT INTO jobs (posting_id, reason, stage, guided, sent_by_you, maybe_submitted, \
         review_rounds, approved, entered_at_ms) VALUES ((SELECT id FROM p), \
         'raw', 'submitting', true, false, true, 0, false, 1000)",
    )
    .execute(&pool)
    .await;
    assert!(
        direct.is_err(),
        "a guided job is never submitted by the agent"
    );
    assert!(
        raw_row(
            &pool,
            "https://example.com/g2",
            "skipped",
            Some("filled"),
            true,
            true
        )
        .await
        .is_err(),
        "a guided job never reaches filled"
    );
}

#[tokio::test]
async fn ac14_the_database_accepts_a_row_it_should() {
    let (_store, options) = fresh("ac14 ok").await;
    let pool = server_pool(options).await;
    assert!(
        raw_row(
            &pool,
            "https://example.com/c4",
            "skipped",
            Some("ready"),
            true,
            false
        )
        .await
        .is_ok(),
        "an approved job skipped from ready is a row the moves produce"
    );
    assert!(
        raw_insert(&pool, "https://example.com/c5", "submitting", None, true)
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn ac14_the_database_refuses_a_url_that_is_not_http() {
    let (_store, options) = fresh("ac14 url").await;
    let pool = server_pool(options).await;
    let result = sqlx::query(
        "WITH p AS (INSERT INTO postings (platform, source, url, url_key) \
         VALUES ('greenhouse', 'test', 'ftp://x', 'ftp://x') RETURNING id) \
         INSERT INTO jobs (posting_id, reason, stage, guided, sent_by_you, maybe_submitted, \
         review_rounds, approved, entered_at_ms) VALUES ((SELECT id FROM p), 'r', 'found', \
         false, false, false, 0, false, 1000)",
    )
    .execute(&pool)
    .await;
    assert!(result.is_err());
}

/// The first sign-up's claim of the unowned jobs, which the test below allows by name: it writes the owner and no
/// stage.
#[test]
fn the_claim_of_unowned_jobs_writes_the_owner_and_no_stage() {
    let text =
        std::fs::read_to_string(Path::new(env!("CARGO_MANIFEST_DIR")).join("src/account.rs"))
            .unwrap();
    assert!(text.contains(
        "const CLAIM_UNOWNED_JOBS: &str = \"UPDATE jobs SET account_id = $1 WHERE account_id IS NULL\";"
    ));
}

/// Every SQL statement in the adapter that updates a stage. The task says there is exactly one, and it takes its
/// values from the core's change.
#[test]
fn ac9_one_statement_in_the_adapter_updates_a_stage() {
    let mut files = Vec::new();
    collect(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("src"),
        &mut files,
    );
    let mut updates = Vec::new();
    for file in &files {
        let text = std::fs::read_to_string(file).unwrap();
        for line in text.lines() {
            // The first account's claim of the unowned jobs is the one other update, and it writes no stage.
            if line.contains("UPDATE jobs") && !line.contains("CLAIM_UNOWNED_JOBS") {
                updates.push((file.clone(), line.trim().to_string()));
            }
        }
    }
    assert_eq!(
        updates.len(),
        1,
        "exactly one UPDATE of jobs in src: {updates:?}"
    );
    let text = std::fs::read_to_string(&updates[0].0).unwrap();
    assert!(
        text.contains("UPDATE_STAGE"),
        "the statement is the named one"
    );
    assert!(text.contains("stage = $3"), "it writes the stage");
    assert!(
        text.contains("update_job(tx: &mut Transaction<'_, Postgres>, id: i64, change: &Change)")
            || text.contains("fn update_job(")
    );
}

fn collect(dir: &Path, out: &mut Vec<std::path::PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            collect(&path, out);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            out.push(path);
        }
    }
}

/// Writes a `needs_you` or `saved` row that left `left`, straight through SQL.
async fn raw_left(
    pool: &sqlx::PgPool,
    url: &str,
    stage: &str,
    left: &str,
    approved: bool,
    guided: bool,
) -> Result<(), sqlx::Error> {
    let column = match stage {
        "needs_you" => "left_for_needs_you",
        _ => "left_for_saved",
    };
    let sql = format!(
        "WITH p AS (INSERT INTO postings (platform, source, url, url_key) \
         VALUES ('greenhouse', 'test', $1, $2) RETURNING id) \
         INSERT INTO jobs (posting_id, reason, stage, guided, sent_by_you, {column}, \
         maybe_submitted, review_rounds, approved, entered_at_ms) \
         VALUES ((SELECT id FROM p), 'raw', $3, $4, false, $5, false, 0, $6, 1000)"
    );
    sqlx::query(sqlx::AssertSqlSafe(sql))
        .bind(url.to_string())
        .bind(support::key_of(url))
        .bind(stage.to_string())
        .bind(guided)
        .bind(left.to_string())
        .bind(approved)
        .execute(pool)
        .await
        .map(|_| ())
}

#[tokio::test]
async fn ac14_the_database_refuses_impossible_flags_on_needs_you_and_saved() {
    let (_store, options) = fresh("ac14 nested flags").await;
    let pool = server_pool(options).await;
    // A job can ask for help from ready but not from filled, and can be saved from either.
    for (stage, lefts) in [
        ("needs_you", &["ready"][..]),
        ("saved", &["ready", "filled"][..]),
    ] {
        for &left in lefts {
            let url = format!("https://example.com/{stage}/{left}");
            let unapproved = raw_left(&pool, &format!("{url}/a"), stage, left, false, false).await;
            assert!(
                unapproved.is_err(),
                "{stage} left {left} needs the approval flag"
            );
            let guided = raw_left(&pool, &format!("{url}/g"), stage, left, true, true).await;
            assert!(
                guided.is_err(),
                "a guided job cannot be {stage} left {left}"
            );
            let allowed = raw_left(&pool, &format!("{url}/ok"), stage, left, true, false).await;
            assert!(allowed.is_ok(), "{stage} left {left}: {allowed:?}");
        }
    }
}
