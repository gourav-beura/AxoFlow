//! The application answers. The rules for what may be saved are in `axoflow_pipeline::answers`; this module passes every
//! reply through them on the way in and on the way out.
//!
//! A save takes one transaction lock, so two saves run one after the other. Each change is compared with what is stored
//! before it is written, and the changes are kept together or not at all.

use axoflow_pipeline::answers::{
    Change, CheckedChange, Key, Reply, check_changes, check_countries, check_key, check_reply,
};
use sqlx::postgres::PgRow;
use sqlx::{Postgres, Row, Transaction};

use crate::account::{Owner, require_session};
use crate::error::Error;
use crate::store::{Store, db_now};

/// The advisory lock that orders the writes to `application_answers`.
const ANSWERS_LOCK: i64 = 0x4158_4f41_4e53_5752;

const READ_ALL: &str = "SELECT question, country, state, answer, saved_at_ms FROM application_answers \
     WHERE account_id = $1";

/// One stored answer.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredAnswer {
    pub key: Key,
    pub reply: Reply,
    pub saved_at_ms: i64,
}

impl Store {
    /// Every answer of the account, in the order of the questions and then by country. A stored row the rules refuse is an error, never
    /// a missing answer.
    pub async fn answers(&self, account_id: i64) -> Result<Vec<StoredAnswer>, Error> {
        let rows = sqlx::query(READ_ALL)
            .bind(account_id)
            .fetch_all(&self.pool)
            .await?;
        stored(&rows)
    }

    /// Makes every change to the owner's answers or none, and returns the answers afterwards. A change whose stored reply is already the new one
    /// counts as done, so a save can be sent again. One whose stored reply is neither the old one nor the new one is
    /// `AnswersChanged`.
    pub async fn save_answers(
        &self,
        owner: &Owner,
        changes: Vec<Change>,
    ) -> Result<Vec<StoredAnswer>, Error> {
        let changes = check_changes(changes).map_err(Error::InvalidAnswers)?;
        let mut tx = self.pool.begin().await?;
        sqlx::query("SELECT pg_advisory_xact_lock($1)")
            .bind(ANSWERS_LOCK)
            .execute(&mut *tx)
            .await?;
        require_session(&mut tx, owner).await?;
        let before = read_all(&mut tx, owner.account_id).await?;
        let now = db_now(&mut tx).await?;
        for change in &changes {
            let current = before
                .iter()
                .find(|answer| answer.key == change.key)
                .map(|answer| &answer.reply);
            if current == change.to.as_ref() {
                continue;
            }
            if current != change.from.as_ref() {
                return Err(Error::AnswersChanged);
            }
            write(&mut tx, owner.account_id, change, now).await?;
        }
        let after = read_all(&mut tx, owner.account_id).await?;
        check_countries(&changes, &keys(&before), &keys(&after)).map_err(Error::InvalidAnswers)?;
        tx.commit().await?;
        Ok(after)
    }
}

async fn read_all(
    tx: &mut Transaction<'_, Postgres>,
    account_id: i64,
) -> Result<Vec<StoredAnswer>, Error> {
    let rows = sqlx::query(READ_ALL)
        .bind(account_id)
        .fetch_all(&mut **tx)
        .await?;
    stored(&rows)
}

fn keys(answers: &[StoredAnswer]) -> Vec<Key> {
    answers.iter().map(|answer| answer.key).collect()
}

async fn write(
    tx: &mut Transaction<'_, Postgres>,
    account_id: i64,
    change: &CheckedChange,
    now: i64,
) -> Result<(), Error> {
    let question = change.key.question.id;
    let (state, values) = match &change.to {
        Some(Reply::Answered { values }) => ("answered", Some(values.clone())),
        Some(Reply::Declined {}) => ("declined", None),
        None => {
            sqlx::query(
                "DELETE FROM application_answers WHERE account_id = $1 AND question = $2 \
                 AND country IS NOT DISTINCT FROM $3",
            )
            .bind(account_id)
            .bind(question)
            .bind(change.key.country)
            .execute(&mut **tx)
            .await?;
            return Ok(());
        }
    };
    sqlx::query(
        "INSERT INTO application_answers (question, country, state, answer, saved_at_ms, account_id) \
         VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (account_id, question, country) \
         DO UPDATE SET state = $3, answer = $4, saved_at_ms = $5",
    )
    .bind(question)
    .bind(change.key.country)
    .bind(state)
    .bind(values)
    .bind(now)
    .bind(account_id)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

fn stored(rows: &[PgRow]) -> Result<Vec<StoredAnswer>, Error> {
    let mut answers = rows
        .iter()
        .map(stored_answer)
        .collect::<Result<Vec<_>, _>>()?;
    answers.sort_by_key(|answer| answer.key.order());
    Ok(answers)
}

fn stored_answer(row: &PgRow) -> Result<StoredAnswer, Error> {
    let question: String = row.try_get("question")?;
    let country: Option<String> = row.try_get("country")?;
    let state: String = row.try_get("state")?;
    let values: Option<Vec<String>> = row.try_get("answer")?;
    let reply = match (state.as_str(), values) {
        ("answered", Some(values)) => Reply::Answered { values },
        ("declined", None) => Reply::Declined {},
        _ => return Err(Error::StoredAnswers),
    };
    let key = check_key(&question, country.as_deref()).map_err(|_| Error::StoredAnswers)?;
    // What is stored must already be what a save would store.
    if check_reply(key, reply.clone()).map_err(|_| Error::StoredAnswers)? != reply {
        return Err(Error::StoredAnswers);
    }
    Ok(StoredAnswer {
        key,
        reply,
        saved_at_ms: row.try_get("saved_at_ms")?,
    })
}
