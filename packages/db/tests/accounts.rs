//! Accounts, sessions and reset codes (AC1 to AC3, AC6, AC8 and AC10): who may be first and what it claims, what ends a
//! session, and that one account never reaches another's rows. Every value here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{Credentials, Error};
use axoflow_pipeline::answers::{Change, Reply};
use axoflow_pipeline::profile::Details;
use sqlx::PgPool;
use std::time::Duration;
use support::{NO_PASSWORD, account, fresh, new_job, owner, server_pool};

const OTHER_HASH: &str = "$argon2id$v=19$m=19456,t=2,p=1$AAAAAAAAAAAAAAAAAAAAAA$BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBA";

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
        .fetch_one(pool)
        .await
        .unwrap()
}

fn details(name: &str) -> Details {
    Details {
        name: Some(name.to_string()),
        email: Some("ada@example.com".to_string()),
        ..Details::default()
    }
}

fn answer(value: &str) -> Change {
    Change {
        question: "relocate".to_string(),
        country: None,
        from: None,
        to: Some(Reply::Answered {
            values: vec![value.to_string()],
        }),
    }
}

#[tokio::test]
async fn only_the_owner_can_create_the_first_account() {
    let (store, options) = fresh("accounts first").await;
    let pool = server_pool(options).await;
    let refused = store
        .create_account("other@example.com", NO_PASSWORD, false, [9; 32])
        .await;
    assert!(
        matches!(refused, Err(Error::FirstAccountNeeded)),
        "{refused:?}"
    );
    assert_eq!(count(&pool, "accounts").await, 0);
    assert_eq!(count(&pool, "sessions").await, 0);

    let first = owner(&store).await;
    assert!(first.first);
    let second = store
        .create_account("other@example.com", NO_PASSWORD, false, [9; 32])
        .await
        .unwrap();
    assert!(!second.first);
}

#[tokio::test]
async fn two_first_sign_ups_at_once_make_one_first_account() {
    let (store, options) = fresh("accounts race").await;
    let pool = server_pool(options).await;
    let (a, b) = tokio::join!(
        store.create_account("a@example.com", NO_PASSWORD, true, [1; 32]),
        store.create_account("b@example.com", NO_PASSWORD, true, [2; 32]),
    );
    assert_eq!(
        [a.unwrap().first, b.unwrap().first]
            .iter()
            .filter(|first| **first)
            .count(),
        1
    );
    let (a, b) = tokio::join!(
        store.create_account("same@example.com", NO_PASSWORD, false, [3; 32]),
        store.create_account("same@example.com", NO_PASSWORD, false, [4; 32]),
    );
    assert_eq!([&a, &b].iter().filter(|outcome| outcome.is_ok()).count(), 1);
    assert!(
        [a, b]
            .iter()
            .any(|outcome| matches!(outcome, Err(Error::EmailTaken)))
    );
    assert_eq!(count(&pool, "accounts").await, 3);
}

#[tokio::test]
async fn an_account_reaches_only_its_own_rows() {
    let (store, options) = fresh("accounts apart").await;
    let pool = server_pool(options).await;
    let a = owner(&store).await;
    let b = account(&store, "b@example.com", [2; 32]).await;
    let file = support::stored_file();
    let resume = store.add_resume(&a, "a.pdf", &file).await.unwrap();
    let saved = store
        .save_profile(&a, None, Some(resume), details("Ada"))
        .await
        .unwrap();
    store.save_answers(&a, vec![answer("yes")]).await.unwrap();

    assert_eq!(store.profile(b.account_id).await.unwrap(), None);
    assert_eq!(store.answers(b.account_id).await.unwrap(), Vec::new());
    assert!(matches!(
        store
            .save_profile(&b, None, Some(resume), details("Bea"))
            .await,
        Err(Error::ProfileChanged)
    ));
    // An upload and a save by B remove none of A's résumés.
    let own = store
        .add_resume(&b, "b.pdf", &support::stored_file())
        .await
        .unwrap();
    store
        .save_profile(&b, None, Some(own), details("Bea"))
        .await
        .unwrap();
    store.save_answers(&b, vec![answer("no")]).await.unwrap();
    assert_eq!(store.profile(a.account_id).await.unwrap(), Some(saved));
    assert_eq!(store.answers(a.account_id).await.unwrap().len(), 1);
    let key: String = sqlx::query_scalar("SELECT storage_key FROM resumes WHERE id = $1")
        .bind(resume)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(key, file.key);
    assert_eq!(
        store.resume_file(b.account_id).await.unwrap().unwrap().id,
        own
    );

    let linked = sqlx::query("UPDATE profile SET resume_id = $1 WHERE account_id = $2")
        .bind(resume)
        .bind(b.account_id)
        .execute(&pool)
        .await;
    assert!(linked.is_err(), "the database refuses another's résumé");
}

#[tokio::test]
async fn an_ended_or_expired_session_reads_and_writes_nothing() {
    let (store, options) = fresh("accounts sessions").await;
    let pool = server_pool(options).await;
    let first = owner(&store).await;
    let credentials = store
        .credentials("owner@example.com")
        .await
        .unwrap()
        .unwrap();
    let second = store
        .start_session(&credentials, [5; 32])
        .await
        .unwrap()
        .unwrap();

    store.end_session(first.session).await.unwrap();
    assert_eq!(store.session(first.session).await.unwrap(), None);
    assert_eq!(store.session(second.session).await.unwrap(), Some(second));
    for outcome in [
        store
            .add_resume(&first, "a.pdf", &support::stored_file())
            .await
            .map(|_| ()),
        store
            .save_profile(&first, None, None, details("Ada"))
            .await
            .map(|_| ()),
        store
            .save_answers(&first, vec![answer("yes")])
            .await
            .map(|_| ()),
    ] {
        assert!(matches!(outcome, Err(Error::SignedOut)), "{outcome:?}");
    }
    for table in ["resumes", "profile", "application_answers"] {
        assert_eq!(count(&pool, table).await, 0, "{table}");
    }

    sqlx::query("UPDATE sessions SET expires_at_ms = 0")
        .execute(&pool)
        .await
        .unwrap();
    assert_eq!(store.session([5; 32]).await.unwrap(), None);
    store.start_session(&credentials, [6; 32]).await.unwrap();
    assert_eq!(
        count(&pool, "sessions").await,
        1,
        "a login removes the expired ones"
    );
}

#[tokio::test]
async fn a_session_lasts_30_days() {
    let (store, options) = fresh("accounts lifetime").await;
    let pool = server_pool(options).await;
    owner(&store).await;
    let left: i64 = sqlx::query_scalar(
        "SELECT expires_at_ms - floor(extract(epoch from clock_timestamp()) * 1000)::bigint FROM sessions",
    )
    .fetch_one(&pool)
    .await
    .unwrap();
    let thirty_days = 30 * 24 * 60 * 60 * 1000;
    assert!(
        (thirty_days - 60_000..=thirty_days).contains(&left),
        "{left}"
    );
}

#[tokio::test]
async fn a_login_checked_against_an_old_password_starts_no_session() {
    let (store, _) = fresh("accounts stale login").await;
    owner(&store).await;
    let stale = Credentials {
        password_hash: OTHER_HASH.to_string(),
        ..store
            .credentials("owner@example.com")
            .await
            .unwrap()
            .unwrap()
    };
    assert_eq!(store.start_session(&stale, [7; 32]).await.unwrap(), None);
}

#[tokio::test]
async fn a_reset_code_works_once_within_its_hour_and_ends_the_old_sessions() {
    let (store, options) = fresh("accounts reset").await;
    let pool = server_pool(options).await;
    let first = owner(&store).await;
    let email = "owner@example.com";
    assert!(
        !store
            .set_reset_code("nobody@example.com", [1; 32])
            .await
            .unwrap()
    );
    assert_eq!(count(&pool, "reset_codes").await, 0);

    assert!(store.set_reset_code(email, [2; 32]).await.unwrap());
    assert!(store.set_reset_code(email, [3; 32]).await.unwrap());
    assert!(
        !store.reset_code_works(email, [2; 32]).await.unwrap(),
        "replaced"
    );
    assert!(store.reset_code_works(email, [3; 32]).await.unwrap());
    assert!(
        !store
            .reset_code_works("nobody@example.com", [3; 32])
            .await
            .unwrap()
    );

    let signed_in = store
        .reset_password(email, [3; 32], OTHER_HASH, [8; 32])
        .await
        .unwrap()
        .unwrap();
    assert_eq!(signed_in.account_id, first.account_id);
    assert_eq!(store.session(first.session).await.unwrap(), None);
    assert!(store.session([8; 32]).await.unwrap().is_some());
    assert_eq!(
        store
            .reset_password(email, [3; 32], NO_PASSWORD, [9; 32])
            .await
            .unwrap(),
        None,
        "used"
    );
    let hash = store
        .credentials(email)
        .await
        .unwrap()
        .unwrap()
        .password_hash;
    assert_eq!(hash, OTHER_HASH);

    assert!(store.set_reset_code(email, [4; 32]).await.unwrap());
    sqlx::query("UPDATE reset_codes SET expires_at_ms = 0")
        .execute(&pool)
        .await
        .unwrap();
    assert!(
        !store.reset_code_works(email, [4; 32]).await.unwrap(),
        "expired"
    );
    assert_eq!(
        store
            .reset_password(email, [4; 32], NO_PASSWORD, [9; 32])
            .await
            .unwrap(),
        None
    );
}

/// A job added while the first sign-up is under way waits for it, so it is not left without an owner (job ingest).
#[tokio::test(flavor = "multi_thread")]
async fn a_job_added_during_the_first_sign_up_waits_for_it_and_belongs_to_the_account() {
    let (store, options) = fresh("accounts add waits").await;
    let pool = server_pool(options).await;
    // Another transaction lets the sign-up read the accounts and not write one. The sign-up has taken its lock by
    // then, and stops there.
    let mut holder = pool.begin().await.unwrap();
    sqlx::query("LOCK TABLE accounts IN EXCLUSIVE MODE")
        .execute(&mut *holder)
        .await
        .unwrap();
    let signing = store.clone();
    let sign_up = tokio::spawn(async move {
        signing
            .create_account("owner@example.com", NO_PASSWORD, true, [1; 32])
            .await
    });
    std::thread::sleep(Duration::from_millis(500));
    assert!(!sign_up.is_finished(), "the sign-up is under way");

    let adding = store.clone();
    let add = tokio::spawn(async move { adding.add(new_job("https://example.com/during")).await });
    // Half a second is far longer than an add takes that does not wait, so it must still be waiting now.
    std::thread::sleep(Duration::from_millis(500));
    assert!(!add.is_finished(), "the add waits for the sign-up");

    holder.commit().await.unwrap();
    let me = sign_up.await.unwrap().unwrap();
    add.await.unwrap().unwrap();
    assert!(me.first);
    assert_eq!(store.list_jobs(me.account_id).await.unwrap().jobs.len(), 1);
    assert_eq!(count(&pool, "jobs WHERE account_id IS NULL").await, 0);
}
