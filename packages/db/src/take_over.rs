//! The record of a form you took over (docs/adr/0065-take-over.md). The take-over is saved before the worker's block is
//! lifted. `submitting` is saved before that lift too (docs/adr/0081-submit-it-myself.md). A job is `submitted` only when
//! you say so, still maybe submitted until Outlook confirms. Until you answer, it is neither filled nor taken back.

use axoflow_pipeline::claim::{TakenOver, may_take_over};
use axoflow_pipeline::stage::{Action, Actor, Step, decide};
use sqlx::{Postgres, Row, Transaction};

use crate::account::{Owner, require_session};
use crate::error::{Error, StoredProblem};
use crate::letters::release;
use crate::row::job_from_row;
use crate::store::{
    SELECT_JOB_FOR_UPDATE, Store, db_now, end_claim, insert_history, update_job_keeping,
};

const TOOK_OVER: &str = "You took over the form. AxoFlow stopped working on it.";
const NOTHING_SENT: &str = "Not submitted: nothing was sent from the form.";
const DID_NOT: &str = "You said that the application did not go through.";
const SUBMITTED: &str = "You said that you submitted it. No confirmation email has been checked.";

/// A job whose answer to "Did you submit it?" is still open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AskedJob {
    pub id: i64,
    pub company: Option<String>,
    pub title: Option<String>,
    pub taken_over_at_ms: i64,
}

/// Reads the stored word of a take-over.
pub(crate) fn taken_from(id: i64, name: Option<String>) -> Result<Option<TakenOver>, Error> {
    name.map(|name| {
        TakenOver::from_name(&name).ok_or(Error::StoredState {
            id,
            problem: StoredProblem::Stage(name),
        })
    })
    .transpose()
}

impl Store {
    /// Saves that the owner takes over the job's form: the permanent fact, the end of the job's letter writing and of
    /// any claim, and a history row. Taking over again writes nothing. Another account's job is `NotFound`, and one
    /// that cannot be taken over is `NotInApplyQueue`.
    pub async fn take_over(&self, owner: &Owner, id: i64) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        let locked = lock_own(&mut tx, owner, id).await?;
        let stage = locked.job.state.stage();
        if !may_take_over(stage, locked.held, locked.taken) {
            return Err(Error::NotInApplyQueue { id, stage });
        }
        if matches!(locked.taken, Some(TakenOver::Open | TakenOver::Asked)) {
            return Ok(());
        }
        let now = db_now(&mut tx).await?;
        sqlx::query(
            "UPDATE job_work SET take_over = 'open', taken_over_at_ms = COALESCE(taken_over_at_ms, $2) \
             WHERE job_id = $1",
        )
        .bind(id)
        .bind(now)
        .execute(&mut *tx)
        .await?;
        // Taking over does not un-release: the apply queue stays `started` so the Live tab stays. Pickup
        // skips a taken-over job (`packages/db/src/claim.rs`).
        end_claim(&mut tx, id, true).await?;
        note(
            &mut tx,
            id,
            now,
            stage.as_str(),
            "took_over",
            "you",
            TOOK_OVER,
        )
        .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Records `submitting`, marked maybe submitted, before a take-over lift. Already `submitting` or `waiting_code`
    /// writes nothing. A failed write means the caller lifts nothing.
    pub async fn person_start_submitting(&self, owner: &Owner, id: i64) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        let locked = lock_own(&mut tx, owner, id).await?;
        let stage = locked.job.state.stage();
        if matches!(
            stage,
            axoflow_pipeline::stage::Stage::Submitting
                | axoflow_pipeline::stage::Stage::WaitingCode
        ) {
            tx.commit().await?;
            return Ok(());
        }
        let now = db_now(&mut tx).await?;
        let action = Action::new(
            Step::YouStartSubmitting,
            Actor::You,
            "You started submitting. No confirmation email has been checked.",
        );
        let change = decide(&locked.job.state, &action, now)
            .map_err(|refusal| Error::Refused { id, refusal })?;
        update_job_keeping(&mut tx, id, &change, &locked.job.reason).await?;
        insert_history(&mut tx, id, &change).await?;
        tx.commit().await?;
        Ok(())
    }

    /// Something was sent from a taken-over form, or it can no longer be known whether something was: the job asks you.
    pub async fn take_over_sent(&self, id: i64) -> Result<(), Error> {
        sqlx::query(
            "UPDATE job_work SET take_over = 'asked' WHERE job_id = $1 AND take_over = 'open'",
        )
        .bind(id)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// The browser of a taken-over form closed with nothing sent from it: the job is as it was, with a history row.
    pub async fn take_over_unsent(&self, id: i64) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        let changed = sqlx::query(
            "UPDATE job_work w SET take_over = 'not_submitted' FROM jobs j \
             WHERE w.job_id = $1 AND j.id = w.job_id AND w.take_over = 'open' RETURNING j.stage",
        )
        .bind(id)
        .fetch_optional(&mut *tx)
        .await?;
        if let Some(row) = changed {
            let stage: String = row.try_get("stage")?;
            let now = db_now(&mut tx).await?;
            note(
                &mut tx,
                id,
                now,
                &stage,
                "not_submitted",
                "AxoFlow",
                NOTHING_SENT,
            )
            .await?;
            // A close with nothing sent leaves the job released, so Fill again is offered (AC11).
            release(&mut tx, id, true).await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// Your answer to "Did you submit it?". Yes moves the job to `submitted`, as you, marked maybe submitted. No leaves
    /// its stage. Giving the same answer again writes nothing; a job that asks nothing is `NotInApplyQueue`.
    pub async fn take_over_answer(
        &self,
        owner: &Owner,
        id: i64,
        submitted: bool,
    ) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        let locked = lock_own(&mut tx, owner, id).await?;
        let stage = locked.job.state.stage();
        match (locked.taken, submitted) {
            (Some(TakenOver::Submitted), true) | (Some(TakenOver::NotSubmitted), false) => {
                return Ok(());
            }
            (Some(TakenOver::Open | TakenOver::Asked), _) => {}
            _ => return Err(Error::NotInApplyQueue { id, stage }),
        }
        let now = db_now(&mut tx).await?;
        if submitted {
            let mut state = locked.job.state.clone();
            if stage == axoflow_pipeline::stage::Stage::WaitingCode {
                let found = Action::new(Step::CodeFound, Actor::You, SUBMITTED);
                let change = decide(&state, &found, now)
                    .map_err(|refusal| Error::Refused { id, refusal })?;
                update_job_keeping(&mut tx, id, &change, &locked.job.reason).await?;
                insert_history(&mut tx, id, &change).await?;
                state = change.into_state();
            }
            let action = if state.stage() == axoflow_pipeline::stage::Stage::Submitting {
                Action::new(Step::ConfirmationSeen, Actor::You, SUBMITTED)
            } else {
                Action::new(Step::YouSubmittedForm, Actor::You, SUBMITTED)
            };
            let change =
                decide(&state, &action, now).map_err(|refusal| Error::Refused { id, refusal })?;
            update_job_keeping(&mut tx, id, &change, &locked.job.reason).await?;
            insert_history(&mut tx, id, &change).await?;
            release(&mut tx, id, false).await?;
            end_claim(&mut tx, id, true).await?;
        } else {
            note(
                &mut tx,
                id,
                now,
                stage.as_str(),
                "not_submitted",
                "you",
                DID_NOT,
            )
            .await?;
            // The job returns to where it was, released, so Fill again is offered (AC14).
            release(&mut tx, id, true).await?;
        }
        sqlx::query("UPDATE job_work SET take_over = $2 WHERE job_id = $1")
            .bind(id)
            .bind(if submitted {
                TakenOver::Submitted.as_str()
            } else {
                TakenOver::NotSubmitted.as_str()
            })
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// At the start of the server: a take-over that was open when it stopped may have sent something, so it asks.
    pub async fn take_overs_unknown(&self) -> Result<(), Error> {
        sqlx::query("UPDATE job_work SET take_over = 'asked' WHERE take_over = 'open'")
            .execute(&self.pool)
            .await?;
        Ok(())
    }

    /// The account's jobs that ask whether you submitted them, newest take-over first.
    pub async fn asked_jobs(&self, account_id: i64) -> Result<Vec<AskedJob>, Error> {
        let rows = sqlx::query(
            "SELECT j.id, p.company, p.title, w.taken_over_at_ms FROM jobs j JOIN postings p ON p.id = j.posting_id \
             JOIN job_work w ON w.job_id = j.id WHERE j.account_id = $1 AND w.take_over = 'asked' \
             ORDER BY w.taken_over_at_ms DESC, j.id DESC",
        )
        .bind(account_id)
        .fetch_all(&self.pool)
        .await?;
        rows.iter()
            .map(|row| {
                Ok(AskedJob {
                    id: row.try_get("id")?,
                    company: row.try_get("company")?,
                    title: row.try_get("title")?,
                    taken_over_at_ms: row.try_get("taken_over_at_ms")?,
                })
            })
            .collect()
    }
}

struct Locked {
    job: crate::job::Job,
    held: bool,
    taken: Option<TakenOver>,
}

/// Locks the owner's job and then its work row, with the session checked.
async fn lock_own(
    tx: &mut Transaction<'_, Postgres>,
    owner: &Owner,
    id: i64,
) -> Result<Locked, Error> {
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
    let work = sqlx::query("SELECT held, take_over FROM job_work WHERE job_id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut **tx)
        .await?;
    let taken: Option<String> = work.try_get("take_over")?;
    Ok(Locked {
        job: job_from_row(&row)?,
        held: work.try_get("held")?,
        taken: taken_from(id, taken)?,
    })
}

/// A same-stage history row for shared control. Labels only: no typed value.
pub async fn note_share(
    store: &Store,
    owner: &Owner,
    id: i64,
    action: &str,
    who: &str,
    reason: &str,
) -> Result<(), Error> {
    let mut tx = store.pool.begin().await?;
    let locked = lock_own(&mut tx, owner, id).await?;
    let now = db_now(&mut tx).await?;
    note(
        &mut tx,
        id,
        now,
        locked.job.state.stage().as_str(),
        action,
        who,
        reason,
    )
    .await?;
    tx.commit().await?;
    Ok(())
}

/// A history row for something that happened to the job without a move of its stage.
async fn note(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    at_ms: i64,
    stage: &str,
    action: &str,
    who: &str,
    reason: &str,
) -> Result<(), Error> {
    sqlx::query(
        "INSERT INTO job_history (job_id, at_ms, from_stage, to_stage, action, who, reason) \
         VALUES ($1, $2, $3, $3, $4, $5, $6)",
    )
    .bind(id)
    .bind(at_ms)
    .bind(stage)
    .bind(action)
    .bind(who)
    .bind(reason)
    .execute(&mut **tx)
    .await?;
    Ok(())
}
