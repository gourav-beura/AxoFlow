//! The profile and its résumés (AC2, AC3, AC9, AC10, AC16): what a save keeps, when it is refused, and which uploads
//! remain. Every value here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{Error, ResumeFile, ResumePlace};
use axoflow_pipeline::profile::{Details, Experience};
use sqlx::PgPool;
use support::{fresh, server_pool, stored_file};

fn details(name: &str) -> Details {
    Details {
        name: Some(name.to_string()),
        email: Some("ada@example.com".to_string()),
        experience: vec![Experience {
            company: Some("Acme".to_string()),
            highlights: vec!["Built the thing".to_string()],
            ..Experience::default()
        }],
        ..Details::default()
    }
}

async fn resume_ids(pool: &PgPool) -> Vec<i64> {
    sqlx::query_scalar("SELECT id FROM resumes ORDER BY id")
        .fetch_all(pool)
        .await
        .unwrap()
}

#[tokio::test]
async fn a_first_save_links_the_upload_and_names_its_stored_file() {
    let (store, options) = fresh("profile first").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    assert_eq!(store.profile(me.account_id).await.unwrap(), None);

    let file = stored_file();
    let id = store.add_resume(&me, "cv.pdf", &file).await.unwrap();
    assert_eq!(
        store.resume_file(me.account_id).await.unwrap(),
        None,
        "an upload that no profile links is not the account's résumé"
    );
    assert_eq!(
        store.profile(me.account_id).await.unwrap(),
        None,
        "an upload is not a profile"
    );
    let saved = store
        .save_profile(&me, None, Some(id), details("Ada"))
        .await
        .unwrap();
    assert_eq!(saved.version, 1);
    assert_eq!(saved.details, details("Ada"));
    assert_eq!(saved.resume.as_ref().unwrap().file_name, "cv.pdf");
    assert_eq!(store.profile(me.account_id).await.unwrap(), Some(saved));
    let pdf: Option<Vec<u8>> = sqlx::query_scalar("SELECT pdf FROM resumes WHERE id = $1")
        .bind(id)
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(pdf, None, "the row holds no PDF");
    assert_eq!(
        store.resume_file(me.account_id).await.unwrap(),
        Some(ResumeFile {
            id,
            place: ResumePlace::Store(file)
        })
    );
}

#[tokio::test]
async fn an_edit_keeps_the_resume_and_a_new_one_replaces_it() {
    let (store, options) = fresh("profile edit").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    let first = store
        .add_resume(&me, "one.pdf", &stored_file())
        .await
        .unwrap();
    store
        .save_profile(&me, None, Some(first), details("Ada"))
        .await
        .unwrap();
    let edited = store
        .save_profile(&me, Some(1), None, details("Ada B"))
        .await
        .unwrap();
    assert_eq!(edited.version, 2);
    assert_eq!(edited.resume.unwrap().file_name, "one.pdf");

    // An upload that is never saved is removed by the next upload, and the linked one stays.
    let unsaved = store
        .add_resume(&me, "two.pdf", &stored_file())
        .await
        .unwrap();
    let third = store
        .add_resume(&me, "three.pdf", &stored_file())
        .await
        .unwrap();
    assert_eq!(resume_ids(&pool).await, vec![first, third]);
    assert!(matches!(
        store
            .save_profile(&me, Some(2), Some(unsaved), details("Gone"))
            .await,
        Err(Error::ProfileChanged)
    ));
    assert_eq!(
        store.profile(me.account_id).await.unwrap().unwrap().version,
        2
    );

    let replaced = store
        .save_profile(&me, Some(2), Some(third), details("Ada C"))
        .await
        .unwrap();
    assert_eq!(replaced.resume.unwrap().file_name, "three.pdf");
    assert_eq!(resume_ids(&pool).await, vec![third]);
}

#[tokio::test]
async fn a_stale_version_changes_nothing() {
    let (store, _) = fresh("profile stale").await;
    let me = support::owner(&store).await;
    store
        .save_profile(&me, None, None, details("Ada"))
        .await
        .unwrap();
    for version in [None, Some(2), Some(0)] {
        assert!(matches!(
            store
                .save_profile(&me, version, None, details("Other"))
                .await,
            Err(Error::ProfileChanged)
        ));
    }
    let stored = store.profile(me.account_id).await.unwrap().unwrap();
    assert_eq!(stored.version, 1);
    assert_eq!(stored.details, details("Ada"));
    assert_eq!(stored.resume, None);
}

#[tokio::test]
async fn two_first_saves_at_once_leave_one_profile_and_one_refusal() {
    let (store, options) = fresh("profile race").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    let (a, b) = tokio::join!(
        store.save_profile(&me, None, None, details("A")),
        store.save_profile(&me, None, None, details("B")),
    );
    assert_eq!([&a, &b].iter().filter(|outcome| outcome.is_ok()).count(), 1);
    assert!(
        [a, b]
            .iter()
            .any(|outcome| matches!(outcome, Err(Error::ProfileChanged)))
    );
    let rows: i64 = sqlx::query_scalar("SELECT count(*) FROM profile")
        .fetch_one(&pool)
        .await
        .unwrap();
    assert_eq!(rows, 1);
}

#[tokio::test]
async fn details_the_rules_refuse_are_neither_stored_nor_read() {
    let (store, options) = fresh("profile rules").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    let error = store
        .save_profile(&me, None, None, Details::default())
        .await
        .unwrap_err();
    assert!(matches!(error, Error::InvalidProfile(_)), "{error:?}");
    assert_eq!(store.profile(me.account_id).await.unwrap(), None);

    store
        .save_profile(&me, None, None, details("Ada"))
        .await
        .unwrap();
    for stored in [
        "details - 'skills'",
        "details || '{\"dateOfBirth\":\"2000\"}'::jsonb",
        "jsonb_set(details, '{name}', 'null'::jsonb)",
    ] {
        sqlx::query("UPDATE profile SET details = $1::jsonb")
            .bind(serde_json::to_string(&details("Ada")).unwrap())
            .execute(&pool)
            .await
            .unwrap();
        sqlx::query(sqlx::AssertSqlSafe(format!(
            "UPDATE profile SET details = {stored}"
        )))
        .execute(&pool)
        .await
        .unwrap();
        assert!(
            matches!(
                store.profile(me.account_id).await,
                Err(Error::StoredProfile)
            ),
            "{stored}"
        );
    }
}

#[tokio::test]
async fn the_database_allows_one_profile_for_each_account() {
    let (store, options) = fresh("profile one row").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    store
        .save_profile(&me, None, None, details("Ada"))
        .await
        .unwrap();
    let second = sqlx::query(
        "INSERT INTO profile (version, details, saved_at_ms, account_id) VALUES (1, '{}'::jsonb, 0, $1)",
    )
    .bind(me.account_id)
    .execute(&pool)
    .await;
    assert!(second.is_err());
}

/// Résumé files AC4 and AC5: a row moves only while it still holds the bytes that were stored.
#[tokio::test]
async fn a_row_is_switched_only_while_it_holds_the_stored_bytes() {
    let (store, options) = fresh("profile move").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    let old: i64 = sqlx::query_scalar(
        "INSERT INTO resumes (file_name, pdf, uploaded_at_ms, account_id) VALUES ('old.pdf', $1, 1000, $2) RETURNING id",
    )
    .bind(b"%PDF-old".to_vec())
    .bind(me.account_id)
    .fetch_one(&pool)
    .await
    .unwrap();
    store
        .save_profile(&me, None, Some(old), details("Ada"))
        .await
        .unwrap();
    assert_eq!(
        store
            .resume_file(me.account_id)
            .await
            .unwrap()
            .unwrap()
            .place,
        ResumePlace::Database(b"%PDF-old".to_vec())
    );
    assert_eq!(store.unmoved_resumes().await.unwrap(), vec![old]);
    assert_eq!(
        store.unmoved_resume(old).await.unwrap(),
        Some(b"%PDF-old".to_vec())
    );

    let file = stored_file();
    assert!(
        !store
            .mark_resume_moved(old, b"%PDF-changed", &file)
            .await
            .unwrap()
    );
    assert_eq!(store.unmoved_resumes().await.unwrap(), vec![old]);
    assert!(
        store
            .mark_resume_moved(old, b"%PDF-old", &file)
            .await
            .unwrap()
    );
    assert!(
        !store
            .mark_resume_moved(old, b"%PDF-old", &stored_file())
            .await
            .unwrap(),
        "a moved row is not switched again"
    );
    assert_eq!(store.unmoved_resumes().await.unwrap(), Vec::<i64>::new());
    assert_eq!(store.unmoved_resume(old).await.unwrap(), None);
    assert_eq!(store.unmoved_resume(old + 1000).await.unwrap(), None);
    assert_eq!(
        store
            .resume_file(me.account_id)
            .await
            .unwrap()
            .unwrap()
            .place,
        ResumePlace::Store(file)
    );
}
