//! The application answers (AC2 to AC6, AC8 and AC11): what a save keeps, when nothing is written, and what the table
//! itself refuses. Every value here is invented.

#![allow(
    clippy::unwrap_used,
    clippy::expect_used,
    clippy::panic,
    reason = "a test unwraps its setup and fails with the message if the setup is wrong"
)]

mod support;

use axoflow_db::{Error, StoredAnswer};
use axoflow_pipeline::answers::{COUNTRIES, Change, Reply};
use sqlx::PgPool;
use support::{fresh, server_pool};

type Row = (String, Option<String>, String, Option<Vec<String>>);

async fn rows(pool: &PgPool) -> Vec<Row> {
    sqlx::query_as(
        "SELECT question, country, state, answer FROM application_answers ORDER BY question, country",
    )
    .fetch_all(pool)
    .await
    .unwrap()
}

fn answered(values: &[&str]) -> Option<Reply> {
    Some(Reply::Answered {
        values: values.iter().map(|value| value.to_string()).collect(),
    })
}

const DECLINED: Option<Reply> = Some(Reply::Declined {});

fn change(question: &str, country: Option<&str>, from: Option<Reply>, to: Option<Reply>) -> Change {
    Change {
        question: question.to_string(),
        country: country.map(str::to_string),
        from,
        to,
    }
}

fn listed(answers: &[StoredAnswer]) -> Vec<(&str, Option<&str>)> {
    answers
        .iter()
        .map(|answer| (answer.key.question.id, answer.key.country))
        .collect()
}

#[tokio::test]
async fn answered_declined_and_never_asked_stay_distinct_and_clearing_removes_the_row() {
    let (store, options) = fresh("answers states").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    let saved = store
        .save_answers(
            &me,
            vec![
                change("gender", Some("US"), None, DECLINED),
                change("relocate", None, None, answered(&["no"])),
            ],
        )
        .await
        .unwrap();
    assert_eq!(listed(&saved), [("relocate", None), ("gender", Some("US"))]);
    assert_eq!(store.answers(me.account_id).await.unwrap(), saved);
    assert_eq!(
        rows(&pool).await,
        [
            ("gender".into(), Some("US".into()), "declined".into(), None),
            (
                "relocate".into(),
                None,
                "answered".into(),
                Some(vec!["no".into()])
            ),
        ]
    );

    let left = store
        .save_answers(
            &me,
            vec![
                change("gender", Some("US"), DECLINED, None),
                change("relocate", None, answered(&["no"]), None),
            ],
        )
        .await
        .unwrap();
    assert_eq!(left, Vec::new());
    assert_eq!(rows(&pool).await, Vec::new());
}

#[tokio::test]
async fn an_answer_belongs_to_its_country_and_the_list_is_in_order() {
    let (store, _) = fresh("answers countries").await;
    let me = support::owner(&store).await;
    store
        .save_answers(
            &me,
            vec![
                change("sponsorship_now", Some("US"), None, answered(&["no"])),
                change("sponsorship_now", Some("DE"), None, answered(&["yes"])),
                change("work_authorized", Some("US"), None, answered(&["yes"])),
            ],
        )
        .await
        .unwrap();
    let after = store
        .save_answers(
            &me,
            vec![change(
                "sponsorship_now",
                Some("US"),
                answered(&["no"]),
                None,
            )],
        )
        .await
        .unwrap();
    assert_eq!(
        listed(&after),
        [
            ("work_authorized", Some("US")),
            ("sponsorship_now", Some("DE"))
        ]
    );
    assert_eq!(Some(after[1].reply.clone()), answered(&["yes"]));
}

#[tokio::test]
async fn a_stale_change_writes_nothing_and_a_repeated_one_is_done() {
    let (store, options) = fresh("answers stale").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    let first = vec![change("relocate", None, None, answered(&["yes"]))];
    let saved = store.save_answers(&me, first.clone()).await.unwrap();
    assert_eq!(
        store.save_answers(&me, first).await.unwrap(),
        saved,
        "sent again, it keeps the one row and its time"
    );
    // Another tab that changes another question is not blocked.
    store
        .save_answers(
            &me,
            vec![change(
                "start_availability",
                None,
                None,
                answered(&["Two weeks"]),
            )],
        )
        .await
        .unwrap();
    let before = rows(&pool).await;
    for stale in [
        change("relocate", None, None, answered(&["no"])),
        change("relocate", None, DECLINED, None),
    ] {
        let result = store
            .save_answers(
                &me,
                vec![change("gender", Some("US"), None, DECLINED), stale],
            )
            .await;
        assert!(matches!(result, Err(Error::AnswersChanged)), "{result:?}");
    }
    assert_eq!(rows(&pool).await, before);
}

#[tokio::test]
async fn two_saves_at_once_leave_one_answer_and_one_refusal() {
    let (store, options) = fresh("answers race").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    // Holds back every write and no read, so that both saves are under way before either one writes.
    let mut held = pool.begin().await.unwrap();
    sqlx::query("LOCK TABLE application_answers IN SHARE MODE")
        .execute(&mut *held)
        .await
        .unwrap();
    let release = async {
        let mut waiting = 0_i64;
        for _ in 0..10_000 {
            waiting = sqlx::query_scalar(
                "SELECT count(*) FROM pg_locks JOIN pg_stat_activity USING (pid) \
                 WHERE NOT granted AND datname = current_database()",
            )
            .fetch_one(&pool)
            .await
            .unwrap();
            if waiting == 2 {
                break;
            }
        }
        assert_eq!(waiting, 2, "both saves wait");
        held.rollback().await.unwrap();
    };
    let save = |value| {
        store.save_answers(
            &me,
            vec![change("relocate", None, None, answered(&[value]))],
        )
    };
    let (a, b, ()) = tokio::join!(save("yes"), save("no"), release);
    assert_eq!([&a, &b].iter().filter(|outcome| outcome.is_ok()).count(), 1);
    assert!(
        [a, b]
            .iter()
            .any(|outcome| matches!(outcome, Err(Error::AnswersChanged))),
    );
    assert_eq!(rows(&pool).await.len(), 1);
}

#[tokio::test]
async fn a_save_is_all_or_nothing() {
    let (store, options) = fresh("answers refused").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    let result = store
        .save_answers(
            &me,
            vec![
                change("relocate", None, None, answered(&["yes"])),
                change("sponsorship_now", Some("DE"), None, answered(&["often"])),
            ],
        )
        .await;
    match result {
        Err(Error::InvalidAnswers(refused)) => assert_eq!(
            refused.to_string(),
            "sponsorship_now.DE: Choose one of the options."
        ),
        other => panic!("expected a refusal, got {other:?}"),
    }
    assert_eq!(rows(&pool).await, Vec::new());
}

#[tokio::test]
async fn a_twenty_first_country_writes_nothing() {
    let (store, options) = fresh("answers 21").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    let twenty = COUNTRIES[..20]
        .iter()
        .map(|code| change("sponsorship_now", Some(code), None, DECLINED))
        .collect();
    store.save_answers(&me, twenty).await.unwrap();
    let result = store
        .save_answers(
            &me,
            vec![change(
                "sponsorship_now",
                Some(COUNTRIES[20]),
                None,
                DECLINED,
            )],
        )
        .await;
    assert!(
        matches!(result, Err(Error::InvalidAnswers(_))),
        "{result:?}"
    );
    assert_eq!(rows(&pool).await.len(), 20);
}

#[tokio::test]
async fn the_table_refuses_rows_that_break_the_three_states() {
    let (_, options) = fresh("answers table").await;
    let pool = server_pool(options).await;
    let insert = |country: &'static str, state: &'static str, answer: &'static str| {
        format!(
            "INSERT INTO application_answers (question, country, state, answer, saved_at_ms) \
             VALUES ('relocate', {country}, '{state}', {answer}, 1)"
        )
    };
    let run = |statement: String| {
        let pool = pool.clone();
        async move {
            sqlx::query(sqlx::AssertSqlSafe(statement))
                .execute(&pool)
                .await
        }
    };
    for (state, answer) in [
        ("answered", "NULL"),
        ("answered", "'{}'"),
        ("answered", "ARRAY[NULL]::text[]"),
        ("declined", "'{yes}'"),
        ("asked", "NULL"),
    ] {
        assert!(
            run(insert("NULL", state, answer)).await.is_err(),
            "{state} {answer}"
        );
    }
    for country in ["NULL", "'US'"] {
        run(insert(country, "declined", "NULL")).await.unwrap();
        assert!(
            run(insert(country, "declined", "NULL")).await.is_err(),
            "a second row for {country}"
        );
    }
}

#[tokio::test]
async fn a_stored_row_the_rules_refuse_is_an_error() {
    let (store, options) = fresh("answers stored").await;
    let me = support::owner(&store).await;
    let pool = server_pool(options).await;
    sqlx::query(
        "INSERT INTO application_answers (question, state, answer, saved_at_ms, account_id) \
         VALUES ('relocate', 'answered', '{often}', 1, $1)",
    )
    .bind(me.account_id)
    .execute(&pool)
    .await
    .unwrap();
    assert!(matches!(
        store.answers(me.account_id).await,
        Err(Error::StoredAnswers)
    ));
}
