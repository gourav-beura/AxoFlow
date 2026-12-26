//! Cover letters (docs/adr/0061-writer-and-reviewer.md): each version of a job's letter, the two station moves that
//! store one under a claim, and your two moves, approve and ask again. A letter written before you last took the job
//! back is left alone and never read as the job's letter.

use axoflow_pipeline::letter::Sentence;
use axoflow_pipeline::stage::{Action, Actor, Stage, Step, decide};
use sqlx::postgres::PgRow;
use sqlx::{Postgres, Row, Transaction};

use crate::account::{Owner, require_session};
use crate::claim::{check_claim, lock_job};
use crate::error::Error;
use crate::job::{Job, checked_reason};
use crate::row::job_from_row;
use crate::store::{
    SELECT_JOB_FOR_UPDATE, Store, db_now, end_claim, insert_history, read_job, update_job_keeping,
};

/// What the history says for a letter you approved.
const APPROVED: &str = "You approved the letter. Nothing has been sent.";
/// What the history says for a letter you sent back.
const ASKED_AGAIN: &str = "You asked for the letter again.";

/// A job's current letter: the latest one written since you last took the job back.
const CURRENT: &str = "SELECT l.id, l.version, l.sentences::text AS sentences, l.greeting, l.signoff_name, \
    l.code_findings, l.review_findings, l.result, l.asked_again, l.comment, l.profile_mark, l.posting_mark, \
    l.written_at_ms, l.approved_at_ms FROM letters l WHERE l.job_id = $1 AND l.written_at_ms > \
    coalesce((SELECT max(h.at_ms) FROM job_history h WHERE h.job_id = $1 AND h.action = 'take_back'), 0) \
    ORDER BY l.version DESC LIMIT 1";

const INSERT_LETTER: &str = "INSERT INTO letters (job_id, version, sentences, greeting, signoff_name, asked_again, \
    comment, profile_mark, posting_mark, writer_version, writer_model, written_at_ms) VALUES ($1, \
    (SELECT coalesce(max(version), 0) + 1 FROM letters WHERE job_id = $1), $2::jsonb, $3, $4, $5, $6, $7, $8, $9, $10, \
    $11)";

/// One stored version of a job's letter.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Letter {
    pub id: i64,
    pub version: i32,
    /// Empty when this row holds only what you asked before any letter was written.
    pub sentences: Vec<Sentence>,
    pub greeting: String,
    pub signoff_name: Option<String>,
    pub code_findings: Vec<String>,
    pub review_findings: Vec<String>,
    /// None until the letter was checked.
    pub passed: Option<bool>,
    pub asked_again: bool,
    pub comment: Option<String>,
    pub profile_mark: String,
    pub posting_mark: String,
    pub written_at_ms: i64,
    pub approved_at_ms: Option<i64>,
}

/// A letter the Writer wrote.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewLetter {
    pub sentences: Vec<Sentence>,
    pub greeting: String,
    pub signoff_name: Option<String>,
    pub profile_mark: String,
    pub posting_mark: String,
    pub writer_version: u32,
    pub writer_model: String,
}

/// What the checks of a letter came to.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct LetterReview {
    pub code_findings: Vec<String>,
    pub review_findings: Vec<String>,
    /// The Reviewer's instruction version and model. None when code stopped the letter before the Reviewer.
    pub reviewer: Option<(u32, String)>,
}

impl LetterReview {
    fn passed(&self) -> bool {
        self.code_findings.is_empty() && self.review_findings.is_empty()
    }
}

/// Why your move on a letter was refused. Nothing was written.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LetterRefusal {
    /// The version you acted on is not the current one.
    Changed,
    /// The job is not at a step where this can be done.
    WrongStage,
}

impl Store {
    /// The job's current letter, or None.
    pub async fn letter(&self, id: i64) -> Result<Option<Letter>, Error> {
        sqlx::query(CURRENT)
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .map(|row| letter_from_row(&row))
            .transpose()
    }

    /// The job a letter belongs to, as it is stored now.
    pub async fn job_of_letter(&self, letter: i64) -> Result<Job, Error> {
        let id: i64 = sqlx::query_scalar("SELECT job_id FROM letters WHERE id = $1")
            .bind(letter)
            .fetch_optional(&self.pool)
            .await?
            .ok_or_else(stored_letter)?;
        self.job(id).await
    }

    /// The account that owns a job, or None for a job with no owner.
    pub async fn job_owner(&self, id: i64) -> Result<Option<i64>, Error> {
        Ok(
            sqlx::query_scalar::<_, Option<i64>>("SELECT account_id FROM jobs WHERE id = $1")
                .bind(id)
                .fetch_optional(&self.pool)
                .await?
                .flatten(),
        )
    }

    /// Stores the Writer's letter as the next version and moves the job to `drafted`, both under the claim. What you
    /// asked stays with the letter until one passes.
    pub async fn report_letter(
        &self,
        id: i64,
        number: i64,
        letter: &NewLetter,
        action: &Action,
    ) -> Result<Job, Error> {
        let mut tx = self.pool.begin().await?;
        let job = lock_job(&mut tx, id).await?;
        check_claim(&mut tx, id, number).await?;
        let previous = current(&mut tx, id).await?;
        let comment = previous
            .filter(|previous| previous.asked_again || previous.passed == Some(false))
            .and_then(|previous| previous.comment);
        let updated = station_move(&mut tx, &job, action, Step::DraftWritten).await?;
        let now = db_now(&mut tx).await?;
        let sentences = serde_json::to_string(&letter.sentences).map_err(|_| stored_letter())?;
        sqlx::query(INSERT_LETTER)
            .bind(id)
            .bind(sentences)
            .bind(letter.greeting.clone())
            .bind(letter.signoff_name.clone())
            .bind(false)
            .bind(comment)
            .bind(letter.profile_mark.clone())
            .bind(letter.posting_mark.clone())
            .bind(i32::try_from(letter.writer_version).unwrap_or(i32::MAX))
            .bind(letter.writer_model.clone())
            .bind(now)
            .execute(&mut *tx)
            .await?;
        end_claim(&mut tx, id, false).await?;
        tx.commit().await?;
        Ok(updated)
    }

    /// Stores what the checks found on the current letter and moves the job on, both under the claim. `action` must be
    /// a pass when there are no findings, and findings otherwise.
    pub async fn report_review(
        &self,
        id: i64,
        number: i64,
        review: &LetterReview,
        action: &Action,
    ) -> Result<Job, Error> {
        let mut tx = self.pool.begin().await?;
        let job = lock_job(&mut tx, id).await?;
        check_claim(&mut tx, id, number).await?;
        let letter = current(&mut tx, id).await?.ok_or_else(stored_letter)?;
        let step = if review.passed() {
            Step::ReviewPassed
        } else {
            Step::ReviewFindings
        };
        let updated = station_move(&mut tx, &job, action, step).await?;
        let now = db_now(&mut tx).await?;
        sqlx::query(
            "UPDATE letters SET code_findings = $2, review_findings = $3, result = $4, reviewer_version = $5, \
             reviewer_model = $6, reviewed_at_ms = $7 WHERE id = $1",
        )
        .bind(letter.id)
        .bind(review.code_findings.clone())
        .bind(review.review_findings.clone())
        .bind(if review.passed() { "passed" } else { "findings" })
        .bind(
            review
                .reviewer
                .as_ref()
                .map(|(version, _)| i32::try_from(*version).unwrap_or(i32::MAX)),
        )
        .bind(review.reviewer.as_ref().map(|(_, model)| model.clone()))
        .bind(now)
        .execute(&mut *tx)
        .await?;
        end_claim(&mut tx, id, false).await?;
        tx.commit().await?;
        Ok(updated)
    }

    /// Moves a claimed job to `needs_you` because its letter cannot be written or checked. The job keeps its match
    /// reason; why it stopped is in the history.
    pub async fn report_stuck(&self, id: i64, number: i64, action: &Action) -> Result<Job, Error> {
        let mut tx = self.pool.begin().await?;
        let job = lock_job(&mut tx, id).await?;
        check_claim(&mut tx, id, number).await?;
        let updated = station_move(&mut tx, &job, action, Step::NeedsYou).await?;
        end_claim(&mut tx, id, false).await?;
        tx.commit().await?;
        Ok(updated)
    }

    /// Approves the letter you saw: the job moves to `ready` and stays held, and nothing works on it. Approving the
    /// approved version again writes nothing. Another account's job is `NotFound`.
    pub async fn approve_letter(
        &self,
        owner: &Owner,
        id: i64,
        version: i32,
    ) -> Result<Result<(), LetterRefusal>, Error> {
        let mut tx = self.pool.begin().await?;
        let (job, held) = own_job(&mut tx, owner, id).await?;
        let stage = job.state.stage();
        let Some(letter) = current(&mut tx, id).await? else {
            return Ok(Err(LetterRefusal::WrongStage));
        };
        if letter.version != version && !letter.sentences.is_empty() {
            return Ok(Err(LetterRefusal::Changed));
        }
        if held && stage == Stage::Ready && letter.approved_at_ms.is_some() {
            return Ok(Ok(()));
        }
        if !held || stage != Stage::AwaitingApproval {
            return Ok(Err(LetterRefusal::WrongStage));
        }
        let now = db_now(&mut tx).await?;
        your_move(&mut tx, &job, Step::Approve, APPROVED, now).await?;
        release(&mut tx, id, false).await?;
        sqlx::query("UPDATE letters SET approved_at_ms = $2 WHERE id = $1")
            .bind(letter.id)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(Ok(()))
    }

    /// Asks for the letter again, with a comment or none: the job returns to `shortlisted`, loses its approval and
    /// round count and is released. Asking again for what is already asked writes nothing.
    pub async fn send_back_letter(
        &self,
        owner: &Owner,
        id: i64,
        comment: Option<&str>,
    ) -> Result<Result<(), LetterRefusal>, Error> {
        let comment = comment
            .map(str::trim)
            .filter(|comment| !comment.is_empty())
            .map(str::to_string);
        let mut tx = self.pool.begin().await?;
        let (job, held) = own_job(&mut tx, owner, id).await?;
        if !held {
            return Ok(Err(LetterRefusal::WrongStage));
        }
        let letter = current(&mut tx, id).await?;
        let asked = letter
            .as_ref()
            .is_some_and(|letter| letter.asked_again && letter.comment == comment);
        if job.state.stage() == Stage::Shortlisted && asked {
            return Ok(Ok(()));
        }
        let now = db_now(&mut tx).await?;
        let change = decide(
            &job.state,
            &Action::new(Step::SendBack, Actor::You, ASKED_AGAIN),
            now,
        );
        if change.is_err() {
            return Ok(Err(LetterRefusal::WrongStage));
        }
        your_move(&mut tx, &job, Step::SendBack, ASKED_AGAIN, now).await?;
        release(&mut tx, id, true).await?;
        match letter {
            Some(letter) => {
                sqlx::query(
                    "UPDATE letters SET asked_again = true, comment = $2, approved_at_ms = NULL WHERE id = $1",
                )
                .bind(letter.id)
                .bind(comment)
                .execute(&mut *tx)
                .await?;
            }
            // Claude declined before a letter existed: what you ask is kept until one is written.
            None if comment.is_some() => {
                sqlx::query(INSERT_LETTER)
                    .bind(id)
                    .bind("[]")
                    .bind("")
                    .bind(None::<String>)
                    .bind(true)
                    .bind(comment)
                    .bind("")
                    .bind("")
                    .bind(0_i32)
                    .bind("")
                    .bind(now)
                    .execute(&mut *tx)
                    .await?;
            }
            None => {}
        }
        tx.commit().await?;
        Ok(Ok(()))
    }
}

/// Sets whether the Writer and Reviewer may take a held job.
pub(crate) async fn release(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    released: bool,
) -> Result<(), Error> {
    // The time of the release is its place in the order of writing.
    sqlx::query(
        "UPDATE job_work SET released_for_writing = $2, released_for_writing_at_ms = CASE WHEN $2 THEN \
         (extract(epoch FROM clock_timestamp()) * 1000)::bigint END WHERE job_id = $1",
    )
        .bind(id)
        .bind(released)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

/// Removes the approval of the job's letters, which a job you took back does not keep.
pub(crate) async fn forget_approval(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
) -> Result<(), Error> {
    sqlx::query("UPDATE letters SET approved_at_ms = NULL WHERE job_id = $1")
        .bind(id)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

async fn current(tx: &mut Transaction<'_, Postgres>, id: i64) -> Result<Option<Letter>, Error> {
    sqlx::query(CURRENT)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .map(|row| letter_from_row(&row))
        .transpose()
}

/// Locks the owner's job and reads it, with whether it is held.
async fn own_job(
    tx: &mut Transaction<'_, Postgres>,
    owner: &Owner,
    id: i64,
) -> Result<(Job, bool), Error> {
    require_session(tx, owner).await?;
    sqlx::query("SELECT id FROM jobs WHERE id = $1 AND account_id = $2 FOR UPDATE")
        .bind(id)
        .bind(owner.account_id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(Error::NotFound { id })?;
    let row = sqlx::query(SELECT_JOB_FOR_UPDATE)
        .bind(id)
        .fetch_one(&mut **tx)
        .await?;
    let held = sqlx::query_scalar("SELECT held FROM job_work WHERE job_id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut **tx)
        .await?;
    Ok((job_from_row(&row)?, held))
}

/// Your move, decided by the stage rules. The job keeps its match reason, and your accepted action ends any claim.
async fn your_move(
    tx: &mut Transaction<'_, Postgres>,
    job: &Job,
    step: Step,
    words: &str,
    now: i64,
) -> Result<(), Error> {
    let change =
        decide(&job.state, &Action::new(step, Actor::You, words), now).map_err(|refusal| {
            Error::Refused {
                id: job.id,
                refusal,
            }
        })?;
    update_job_keeping(tx, job.id, &change, &job.reason).await?;
    insert_history(tx, job.id, &change).await?;
    end_claim(tx, job.id, true).await
}

/// A station's move under a claim that was checked. The job keeps its match reason; the words go to the history.
async fn station_move(
    tx: &mut Transaction<'_, Postgres>,
    job: &Job,
    action: &Action,
    expected: Step,
) -> Result<Job, Error> {
    let id = job.id;
    if action.step() != expected || matches!(action.by(), Actor::You) {
        return Err(stored_letter());
    }
    let reason = checked_reason(action.reason()).map_err(Error::InvalidJob)?;
    let action = Action::new(action.step(), action.by().clone(), reason);
    let now = db_now(tx).await?;
    let change =
        decide(&job.state, &action, now).map_err(|refusal| Error::Refused { id, refusal })?;
    update_job_keeping(tx, id, &change, &job.reason).await?;
    insert_history(tx, id, &change).await?;
    read_job(tx, id).await
}

fn stored_letter() -> Error {
    Error::StoredLetter
}

fn letter_from_row(row: &PgRow) -> Result<Letter, Error> {
    let sentences: String = row.try_get("sentences")?;
    let result: Option<String> = row.try_get("result")?;
    Ok(Letter {
        id: row.try_get("id")?,
        version: row.try_get("version")?,
        sentences: serde_json::from_str(&sentences).map_err(|_| stored_letter())?,
        greeting: row.try_get("greeting")?,
        signoff_name: row.try_get("signoff_name")?,
        code_findings: row.try_get("code_findings")?,
        review_findings: row.try_get("review_findings")?,
        passed: result.map(|result| result == "passed"),
        asked_again: row.try_get("asked_again")?,
        comment: row.try_get("comment")?,
        profile_mark: row.try_get("profile_mark")?,
        posting_mark: row.try_get("posting_mark")?,
        written_at_ms: row.try_get("written_at_ms")?,
        approved_at_ms: row.try_get("approved_at_ms")?,
    })
}
