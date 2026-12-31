//! Stage writes of a delegated click (docs/adr/0079-delegated-submit-click.md). Filling jobs have no claim, so these
//! moves do not go through `start_submitting` or `act`. Each write uses the core's `decide` and the one stage statement.

use axoflow_pipeline::claim::{StartRefusal, may_start_submitting};
use axoflow_pipeline::stage::{Action, Actor, Stage, Step, decide};
use sqlx::{Postgres, Row, Transaction};

use crate::account::{Owner, require_session};
use crate::claim::{LOCK_SETTINGS, SENT_ON_DAY};
use crate::error::Error;
use crate::job::Job;
use crate::row::job_from_row;
use crate::store::{SELECT_JOB_FOR_UPDATE, Store, db_now, insert_history, read_job, update_job};

const START: &str = "AxoFlow started submitting.";
const CODE: &str = "The form asked for a code.";
const NEEDS: &str = "Nothing was sent from the form.";
const UNKNOWN: &str = "The submit may have been sent.";
const YES: &str =
    "You said that the application went through. No confirmation email has been checked.";
const NO: &str = "You said that the application did not go through.";

fn station() -> Actor {
    Actor::station("axoflow").unwrap_or(Actor::You)
}

impl Store {
    /// Moves a ready job to `submitting` for a delegated click, without a claim. Pause-all, a paused job and the daily
    /// cap refuse it. Failed write: the caller lifts nothing and clicks nothing.
    pub async fn delegated_start_submitting(&self, owner: &Owner, id: i64) -> Result<Job, Error> {
        let mut tx = self.pool.begin().await?;
        require_session(&mut tx, owner).await?;
        sqlx::query("SELECT id FROM jobs WHERE id = $1 AND account_id = $2 FOR UPDATE")
            .bind(id)
            .bind(owner.account_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(Error::NotFound { id })?;
        let settings: (bool, i32) = {
            let row = sqlx::query(LOCK_SETTINGS).fetch_one(&mut *tx).await?;
            (row.try_get("pause_all")?, row.try_get("daily_cap")?)
        };
        let row = sqlx::query(SELECT_JOB_FOR_UPDATE)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        let job = job_from_row(&row)?;
        let paused: bool = sqlx::query_scalar("SELECT paused FROM job_work WHERE job_id = $1")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        let now = db_now(&mut tx).await?;
        let sent_today: i64 = sqlx::query_scalar(SENT_ON_DAY)
            .bind(now)
            .fetch_one(&mut *tx)
            .await?;
        may_start_submitting(settings.0, paused, i64::from(settings.1), sent_today).map_err(
            |refusal| match refusal {
                StartRefusal::PausedAll => Error::PausedAll,
                StartRefusal::PausedJob => Error::Paused { id },
                StartRefusal::CapReached => Error::CapReached {
                    cap: i64::from(settings.1),
                    sent_today,
                },
            },
        )?;
        let action = Action::new(Step::StartSubmitting, station(), START);
        let change =
            decide(&job.state, &action, now).map_err(|refusal| Error::Refused { id, refusal })?;
        update_job(&mut tx, id, &change).await?;
        insert_history(&mut tx, id, &change).await?;
        let updated = read_job(&mut tx, id).await?;
        tx.commit().await?;
        Ok(updated)
    }

    /// Whether this job already started a delegated submit. Ask is not offered again after that.
    pub async fn delegated_started(&self, id: i64) -> Result<bool, Error> {
        let found: Option<i64> = sqlx::query_scalar(
            "SELECT id FROM job_history WHERE job_id = $1 AND action = 'start_submitting' LIMIT 1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?;
        Ok(found.is_some())
    }

    /// Moves `submitting` to `waiting_code` when the page asks for a code.
    pub async fn delegated_code_needed(&self, id: i64) -> Result<Job, Error> {
        self.delegated_move(id, Step::CodeNeeded, CODE).await
    }

    /// Moves a submit that proved nothing left to `needs_you`, still maybe submitted.
    pub async fn delegated_unsent(&self, id: i64) -> Result<Job, Error> {
        self.delegated_move(id, Step::NeedsYou, NEEDS).await
    }

    /// Moves a submit whose outcome is unknown to `needs_you`, still maybe submitted, so the person can answer.
    pub async fn delegated_unknown(&self, id: i64) -> Result<Job, Error> {
        let job = self.job(id).await?;
        if matches!(job.state.stage(), Stage::Submitting | Stage::WaitingCode) {
            self.delegated_move(id, Step::NeedsYou, UNKNOWN).await
        } else {
            Ok(job)
        }
    }

    /// The person's answer to "Did the application go through?". Yes moves to `submitted`, still maybe submitted.
    /// No leaves the stage. Not yet writes nothing.
    pub async fn delegated_outcome(
        &self,
        owner: &Owner,
        id: i64,
        answer: DelegatedAnswer,
    ) -> Result<Job, Error> {
        let mut tx = self.pool.begin().await?;
        require_session(&mut tx, owner).await?;
        sqlx::query("SELECT id FROM jobs WHERE id = $1 AND account_id = $2 FOR UPDATE")
            .bind(id)
            .bind(owner.account_id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(Error::NotFound { id })?;
        let row = sqlx::query(SELECT_JOB_FOR_UPDATE)
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        let job = job_from_row(&row)?;
        let now = db_now(&mut tx).await?;
        match answer {
            DelegatedAnswer::NotYet => {
                tx.commit().await?;
                Ok(job)
            }
            DelegatedAnswer::No => {
                note(
                    &mut tx,
                    id,
                    now,
                    job.state.stage().as_str(),
                    "submit_did_not",
                    "you",
                    NO,
                )
                .await?;
                tx.commit().await?;
                self.job(id).await
            }
            DelegatedAnswer::Yes => {
                let stage = job.state.stage();
                if stage == Stage::NeedsYou {
                    let action = Action::new(Step::YouSubmittedForm, Actor::You, YES);
                    let change = decide(&job.state, &action, now)
                        .map_err(|refusal| Error::Refused { id, refusal })?;
                    update_job(&mut tx, id, &change).await?;
                    insert_history(&mut tx, id, &change).await?;
                } else {
                    let mut state = job.state.clone();
                    if stage == Stage::WaitingCode {
                        let found = Action::new(Step::CodeFound, station(), CODE);
                        let change = decide(&state, &found, now)
                            .map_err(|refusal| Error::Refused { id, refusal })?;
                        update_job(&mut tx, id, &change).await?;
                        insert_history(&mut tx, id, &change).await?;
                        state = change.into_state();
                    }
                    let action = Action::new(Step::ConfirmationSeen, Actor::You, YES);
                    let change = decide(&state, &action, now)
                        .map_err(|refusal| Error::Refused { id, refusal })?;
                    update_job(&mut tx, id, &change).await?;
                    insert_history(&mut tx, id, &change).await?;
                }
                let updated = read_job(&mut tx, id).await?;
                tx.commit().await?;
                Ok(updated)
            }
        }
    }

    /// After a restart, a job left in `submitting` or `waiting_code` is maybe submitted and goes to `needs_you`.
    pub async fn delegated_restarts(&self) -> Result<(), Error> {
        let ids: Vec<i64> =
            sqlx::query_scalar("SELECT id FROM jobs WHERE stage IN ('submitting', 'waiting_code')")
                .fetch_all(&self.pool)
                .await?;
        for id in ids {
            let _ = self.delegated_unknown(id).await;
        }
        Ok(())
    }

    async fn delegated_move(&self, id: i64, step: Step, reason: &str) -> Result<Job, Error> {
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query(SELECT_JOB_FOR_UPDATE)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(Error::NotFound { id })?;
        let job = job_from_row(&row)?;
        let now = db_now(&mut tx).await?;
        let action = Action::new(step, station(), reason);
        let change =
            decide(&job.state, &action, now).map_err(|refusal| Error::Refused { id, refusal })?;
        update_job(&mut tx, id, &change).await?;
        insert_history(&mut tx, id, &change).await?;
        let updated = read_job(&mut tx, id).await?;
        tx.commit().await?;
        Ok(updated)
    }
}

/// The person's answer after a delegated click.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DelegatedAnswer {
    Yes,
    NotYet,
    No,
}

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
