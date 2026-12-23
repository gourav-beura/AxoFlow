//! The reads the dashboard API needs: every job for the board, and one job with its history for the job page. They
//! change nothing: no lease ends, no stage moves and no row is written. A stored row the rules refuse is an error here,
//! and the list leaves such a row out and names its ID, as the lease sweep does.

use sqlx::Row;
use sqlx::postgres::PgRow;

use crate::error::Error;
use crate::job::Job;
use crate::row::job_from_row;
use crate::store::Store;

/// The columns of one job for the reads here, with the joined work row and the times. The description is not read
/// for the list: its column is the literal NULL there, and the job page reads the real one.
const JOB_VIEW: &str = "SELECT j.id, j.platform, j.source, j.requisition_id, j.company, j.title, j.url, j.url_key, \
    j.location, {DESCRIPTION} AS description, j.posted_at_ms, j.salary_min, j.salary_max, j.salary_currency, j.reason, \
    j.stage, j.guided, j.sent_by_you, j.left_for_needs_you, j.left_for_saved, j.left_for_skipped, j.maybe_submitted, \
    j.review_rounds, j.stopped_by, j.overruled, j.approved, j.entered_at_ms, w.paused, \
    floor(extract(epoch from j.found_at) * 1000)::bigint AS found_at_ms, \
    floor(extract(epoch from j.updated_at) * 1000)::bigint AS updated_at_ms, \
    CASE WHEN j.stage IN ('submitted', 'confirmed') THEN (SELECT h.at_ms FROM job_history h \
    WHERE h.job_id = j.id AND h.to_stage = 'submitted' ORDER BY h.id DESC LIMIT 1) END AS submitted_at_ms \
    FROM jobs j JOIN job_work w ON w.job_id = j.id";

const LIST_JOBS: &str = "ORDER BY j.updated_at DESC, j.id DESC";

const ONE_JOB: &str = "WHERE j.id = $1";

const HISTORY: &str =
    "SELECT at_ms, who, action, reason FROM job_history WHERE job_id = $1 ORDER BY id ASC";

/// One job as the API reads it: the stored job, its pause flag, and its times in epoch milliseconds.
#[derive(Debug, Clone)]
pub struct JobView {
    pub job: Job,
    pub paused: bool,
    pub found_at_ms: i64,
    pub updated_at_ms: i64,
    /// The time of the latest history row that moved the job into `submitted`, for a job in `submitted` or `confirmed`.
    pub submitted_at_ms: Option<i64>,
}

/// One row of a job's history, oldest first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryRow {
    pub at_ms: i64,
    pub who: String,
    pub action: String,
    pub reason: String,
}

/// Every job for the board. `unreadable` holds the IDs of stored rows the rules refuse; they are left out of `jobs`.
#[derive(Debug, Clone)]
pub struct Listing {
    pub jobs: Vec<JobView>,
    pub unreadable: Vec<i64>,
}

/// One job for the job page, with its history read in the same snapshot as the job.
#[derive(Debug, Clone)]
pub struct JobDetail {
    pub view: JobView,
    pub history: Vec<HistoryRow>,
}

impl Store {
    /// Every job, newest update first, then the highest ID first.
    pub async fn list_jobs(&self) -> Result<Listing, Error> {
        let sql = format!("{} {LIST_JOBS}", job_view_sql(true));
        let rows = sqlx::query(sqlx::AssertSqlSafe(sql))
            .fetch_all(&self.pool)
            .await?;
        let mut jobs = Vec::with_capacity(rows.len());
        let mut unreadable = Vec::new();
        for row in &rows {
            match view_from_row(row) {
                Ok(view) => jobs.push(view),
                Err(Error::StoredState { id, .. }) => unreadable.push(id),
                Err(other) => return Err(other),
            }
        }
        Ok(Listing { jobs, unreadable })
    }

    /// One job with its history, or None when no job has this ID. Both reads run in one repeatable-read,
    /// read-only transaction, so the stage and the last history row agree.
    pub async fn job_detail(&self, id: i64) -> Result<Option<JobDetail>, Error> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .execute(&mut *tx)
            .await?;
        let sql = format!("{} {ONE_JOB}", job_view_sql(false));
        let Some(row) = sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
        else {
            tx.commit().await?;
            return Ok(None);
        };
        let view = view_from_row(&row)?;
        let history = sqlx::query(HISTORY)
            .bind(id)
            .fetch_all(&mut *tx)
            .await?
            .iter()
            .map(history_from_row)
            .collect::<Result<Vec<_>, sqlx::Error>>()?;
        tx.commit().await?;
        Ok(Some(JobDetail { view, history }))
    }
}

/// The query for one or all jobs. The list reads no description: the literal NULL stands in for it.
fn job_view_sql(list: bool) -> String {
    let description = if list { "NULL::TEXT" } else { "j.description" };
    JOB_VIEW.replace("{DESCRIPTION}", description)
}

fn view_from_row(row: &PgRow) -> Result<JobView, Error> {
    let job = job_from_row(row)?;
    Ok(JobView {
        job,
        paused: row.try_get("paused")?,
        found_at_ms: row.try_get("found_at_ms")?,
        updated_at_ms: row.try_get("updated_at_ms")?,
        submitted_at_ms: row.try_get("submitted_at_ms")?,
    })
}

fn history_from_row(row: &PgRow) -> Result<HistoryRow, sqlx::Error> {
    Ok(HistoryRow {
        at_ms: row.try_get("at_ms")?,
        who: row.try_get("who")?,
        action: row.try_get("action")?,
        reason: row.try_get("reason")?,
    })
}
