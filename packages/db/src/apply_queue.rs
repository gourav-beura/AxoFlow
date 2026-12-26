//! Your two apply-queue moves (docs/adr/0060-apply-queue.md): one transaction checks the session, locks the account's
//! job and then its work row, asks the core what the press does, and writes the stage and one history row. Neither move
//! changes `held` or `listed`, so no station ever works on a queued job, and the job keeps its match reason.

use axoflow_pipeline::claim::{QueueMove, QueueRequest, queue_move};
use axoflow_pipeline::stage::{Action, Actor, Step, decide};
use sqlx::Row;

use crate::account::{Owner, require_session};
use crate::error::Error;
use crate::row::job_from_row;
use crate::store::{
    SELECT_JOB_FOR_UPDATE, Store, db_now, end_claim, insert_history, update_job_keeping,
};

/// What the history says for a job you added.
const ADDED: &str = "You added it to the apply queue. Nothing is being applied yet.";

/// What the history says for a job you took back.
const TAKEN_BACK: &str = "You took it out of the apply queue.";

impl Store {
    /// Adds one of the owner's jobs to the apply queue, or takes it back. Asking for the state the job is already in
    /// writes nothing. Another account's job is `NotFound`, and a job that cannot be moved is `NotInApplyQueue`. Two
    /// presses at once run one after the other, so one history row is written for both.
    pub async fn apply_queue_move(
        &self,
        owner: &Owner,
        id: i64,
        request: QueueRequest,
    ) -> Result<(), Error> {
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
        let work = sqlx::query("SELECT held, listed FROM job_work WHERE job_id = $1 FOR UPDATE")
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        let stage = job.state.stage();
        let step = match queue_move(
            request,
            stage,
            work.try_get("held")?,
            work.try_get("listed")?,
        ) {
            QueueMove::Make(step) => step,
            QueueMove::AlreadyDone => return Ok(()),
            QueueMove::Refused => return Err(Error::NotInApplyQueue { id, stage }),
        };
        let words = if step == Step::TakeBack {
            TAKEN_BACK
        } else {
            ADDED
        };
        let now = db_now(&mut tx).await?;
        let change = decide(&job.state, &Action::new(step, Actor::You, words), now)
            .map_err(|refusal| Error::Refused { id, refusal })?;
        update_job_keeping(&mut tx, id, &change, &job.reason).await?;
        insert_history(&mut tx, id, &change).await?;
        // Your accepted action ends any claim. A held job has none that a queue gave.
        end_claim(&mut tx, id, true).await?;
        tx.commit().await?;
        Ok(())
    }
}
