//! What filling a form needs to know about one of an account's jobs (docs/adr/0062-live-filling.md). One read: it
//! changes no job, and nothing about a fill is stored.

use axoflow_pipeline::claim::{ApplyQueue, TakenOver, apply_queue};
use axoflow_pipeline::stage::Stage;
use sqlx::Row;

use crate::error::{Error, StoredProblem};
use crate::store::Store;

/// One job as the fill rules read it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FillJob {
    pub company: Option<String>,
    pub title: Option<String>,
    pub platform: String,
    pub requisition_id: Option<String>,
    /// `platform/board` of the company list that last listed the posting, while its board still lists it.
    pub board: Option<String>,
    pub apply_queue: ApplyQueue,
    /// Where a form you took over stands, or None for one that never was.
    pub taken_over: Option<TakenOver>,
    /// The job's stage. Filling itself does not move it.
    pub stage: Stage,
    /// Whether the letter was approved.
    pub approved: bool,
    /// Whether the job may already have been sent.
    pub maybe_submitted: bool,
}

const READ: &str = "SELECT p.company, p.title, p.platform, p.requisition_id, p.board, j.stage, j.approved, \
    j.maybe_submitted, w.held, w.listed, w.released_for_writing, w.take_over FROM jobs j \
    JOIN postings p ON p.id = j.posting_id JOIN job_work w ON w.job_id = j.id \
    WHERE j.id = $1 AND j.account_id = $2";

impl Store {
    /// One of the account's jobs, or None when it has no job with this ID.
    pub async fn fill_job(&self, account_id: i64, id: i64) -> Result<Option<FillJob>, Error> {
        let Some(row) = sqlx::query(READ)
            .bind(id)
            .bind(account_id)
            .fetch_optional(&self.pool)
            .await?
        else {
            return Ok(None);
        };
        let name: String = row.try_get("stage")?;
        let stage = Stage::from_name(&name).ok_or_else(|| Error::StoredState {
            id,
            problem: StoredProblem::Stage(name),
        })?;
        let taken_over = crate::take_over::taken_from(id, row.try_get("take_over")?)?;
        Ok(Some(FillJob {
            taken_over,
            company: row.try_get("company")?,
            title: row.try_get("title")?,
            platform: row.try_get("platform")?,
            requisition_id: row.try_get("requisition_id")?,
            board: row.try_get("board")?,
            apply_queue: apply_queue(
                stage,
                row.try_get("held")?,
                row.try_get("listed")?,
                row.try_get("released_for_writing")?,
            ),
            stage,
            approved: row.try_get("approved")?,
            maybe_submitted: row.try_get("maybe_submitted")?,
        }))
    }
}
