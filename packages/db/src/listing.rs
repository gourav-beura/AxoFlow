//! The reads the dashboard API needs: an account's jobs for the board, and one of its jobs with its history for the job
//! page. They change nothing: no lease ends, no stage moves and no row is written. A stored row the rules refuse is an
//! error here, and the list leaves such a row out and names its ID, as the lease sweep does.
//!
//! A pulled job (one that is held) leaves the list while its board no longer shows it as a match, or while its account
//! has no job titles saved. Its row stays. A job you pressed Apply on (held, from `shortlisted` to `ready` or
//! `needs_you`) stays in the list whatever its board and your titles say, and does not count towards the limit.

use axoflow_pipeline::claim::TakenOver;
use sqlx::Row;
use sqlx::postgres::PgRow;

use crate::error::Error;
use crate::job::Job;
use crate::row::job_from_row;
use crate::store::Store;

/// The most pulled jobs the board list holds.
pub const PULLED_LIMIT: i64 = 300;

/// The columns of one job for the reads here, with its posting, the joined work row and the times. The description is
/// not read for the list: its column is the literal NULL there, and the job page reads the real one.
const JOB_VIEW: &str = "SELECT j.id, p.platform, p.source, p.requisition_id, p.company, p.title, p.url, p.url_key, \
    p.location, {DESCRIPTION} AS description, p.posted_at_ms, p.salary_min, p.salary_max, p.salary_currency, j.reason, \
    j.stage, j.guided, j.sent_by_you, j.left_for_needs_you, j.left_for_saved, j.left_for_skipped, j.maybe_submitted, \
    j.review_rounds, j.stopped_by, j.overruled, j.approved, j.entered_at_ms, w.paused, w.held, w.listed, \
    w.released_for_writing, j.take_over, w.claimed_by IS NOT NULL AND w.lease_until > clock_timestamp() AS claimed, \
    coalesce(p.description ~ '\\S', FALSE) AS has_description, \
    floor(extract(epoch from j.found_at) * 1000)::bigint AS found_at_ms, \
    floor(extract(epoch from j.updated_at) * 1000)::bigint AS updated_at_ms, \
    CASE WHEN j.stage IN ('submitted', 'confirmed') THEN (SELECT h.at_ms FROM job_history h \
    WHERE h.job_id = j.id AND h.to_stage = 'submitted' ORDER BY h.id DESC LIMIT 1) END AS submitted_at_ms \
    FROM jobs j JOIN postings p ON p.id = j.posting_id JOIN job_work w ON w.job_id = j.id";

/// The account's jobs that were not pulled, newest update first.
const OWN_JOBS: &str =
    "WHERE j.account_id = $1 AND NOT w.held ORDER BY j.updated_at DESC, j.id DESC";

/// What makes a pulled job that is not under way show: its account is the one asking, its board still shows it, and
/// titles are saved. These count towards the limit.
const PULLED_SHOWN: &str = "j.account_id = $1 AND w.held \
    AND j.stage NOT IN ('shortlisted', 'drafted', 'awaiting_approval', 'ready', 'needs_you') \
    AND j.take_over IS DISTINCT FROM 'submitted' AND w.listed AND EXISTS \
    (SELECT 1 FROM application_answers a WHERE a.account_id = $1 AND a.question = 'target_titles' \
    AND a.state = 'answered')";

/// A job under way, which always shows, and one you submitted yourself.
const UNDER_WAY: &str = "j.account_id = $1 AND w.held \
    AND (j.stage IN ('shortlisted', 'drafted', 'awaiting_approval', 'ready', 'needs_you') OR j.take_over = 'submitted')";

/// The newest posting first. A posting with no date, or one dated in the future, sorts by when it was found: `LEAST`
/// leaves out a NULL, so with no date it gives the time found.
const PULLED_ORDER: &str = "ORDER BY LEAST(p.posted_at_ms, floor(extract(epoch from j.found_at) * 1000)::bigint) DESC, \
    j.id DESC";

const ONE_JOB: &str = "WHERE j.id = $1 AND j.account_id = $2";

const HISTORY: &str =
    "SELECT at_ms, who, action, reason FROM job_history WHERE job_id = $1 ORDER BY id ASC";

/// One job as the API reads it: the stored job, its flags, and its times in epoch milliseconds.
#[derive(Debug, Clone)]
pub struct JobView {
    pub job: Job,
    pub paused: bool,
    /// A pulled job that no station may work on yet.
    pub held: bool,
    /// For a pulled job: its board's last search still showed it as a match.
    pub listed: bool,
    /// The Writer and Reviewer may take this pulled job.
    pub released: bool,
    /// A station holds the job now.
    pub claimed: bool,
    pub has_description: bool,
    pub found_at_ms: i64,
    pub updated_at_ms: i64,
    /// The time of the latest history row that moved the job into `submitted`, for a job in `submitted` or `confirmed`.
    pub submitted_at_ms: Option<i64>,
    /// Where a form you took over stands.
    pub taken_over: Option<TakenOver>,
}

/// One row of a job's history, oldest first.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct HistoryRow {
    pub at_ms: i64,
    pub who: String,
    pub action: String,
    pub reason: String,
}

/// An account's board: its other jobs, newest update first, then its queued jobs and at most `PULLED_LIMIT` other
/// pulled jobs, together newest posting first. `unreadable` holds the IDs of stored rows the rules refuse; they are left out of `jobs`.
#[derive(Debug, Clone)]
pub struct Listing {
    pub jobs: Vec<JobView>,
    pub unreadable: Vec<i64>,
    /// The pulled jobs past the limit. Queued jobs are never among them.
    pub not_shown: i64,
}

/// One job for the job page, with its history read in the same snapshot as the job.
#[derive(Debug, Clone)]
pub struct JobDetail {
    pub view: JobView,
    pub history: Vec<HistoryRow>,
}

impl Store {
    /// The account's board, read in one snapshot.
    pub async fn list_jobs(&self, account_id: i64) -> Result<Listing, Error> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .execute(&mut *tx)
            .await?;
        let own = format!("{} {OWN_JOBS}", job_view_sql(true));
        let mut rows = sqlx::query(sqlx::AssertSqlSafe(own))
            .bind(account_id)
            .fetch_all(&mut *tx)
            .await?;
        // One statement, so the queued jobs stand in the same order as the others and a queued job keeps its place.
        let pulled = format!(
            "{} WHERE ({UNDER_WAY}) OR j.id IN (SELECT j.id FROM jobs j JOIN postings p ON p.id = j.posting_id \
             JOIN job_work w ON w.job_id = j.id WHERE {PULLED_SHOWN} {PULLED_ORDER} LIMIT $2) {PULLED_ORDER}",
            job_view_sql(true)
        );
        rows.extend(
            sqlx::query(sqlx::AssertSqlSafe(pulled))
                .bind(account_id)
                .bind(PULLED_LIMIT)
                .fetch_all(&mut *tx)
                .await?,
        );
        let count = format!(
            "SELECT count(*) FROM jobs j JOIN job_work w ON w.job_id = j.id WHERE {PULLED_SHOWN}"
        );
        let total: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(count))
            .bind(account_id)
            .fetch_one(&mut *tx)
            .await?;
        tx.commit().await?;
        let mut jobs = Vec::with_capacity(rows.len());
        let mut unreadable = Vec::new();
        for row in &rows {
            match view_from_row(row) {
                Ok(view) => jobs.push(view),
                Err(Error::StoredState { id, .. }) => unreadable.push(id),
                Err(other) => return Err(other),
            }
        }
        Ok(Listing {
            jobs,
            unreadable,
            not_shown: (total - PULLED_LIMIT).max(0),
        })
    }

    /// One of the account's jobs with its history, or None when it has no job with this ID. Both reads run in one
    /// repeatable-read, read-only transaction, so the stage and the last history row agree.
    pub async fn job_detail(&self, account_id: i64, id: i64) -> Result<Option<JobDetail>, Error> {
        let mut tx = self.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .execute(&mut *tx)
            .await?;
        let sql = format!("{} {ONE_JOB}", job_view_sql(false));
        let Some(row) = sqlx::query(sqlx::AssertSqlSafe(sql))
            .bind(id)
            .bind(account_id)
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
    let description = if list { "NULL::TEXT" } else { "p.description" };
    JOB_VIEW.replace("{DESCRIPTION}", description)
}

fn view_from_row(row: &PgRow) -> Result<JobView, Error> {
    let job = job_from_row(row)?;
    let taken_over = crate::take_over::taken_from(job.id, row.try_get("take_over")?)?;
    Ok(JobView {
        taken_over,
        job,
        paused: row.try_get("paused")?,
        held: row.try_get("held")?,
        listed: row.try_get("listed")?,
        released: row.try_get("released_for_writing")?,
        claimed: row.try_get::<Option<bool>, _>("claimed")?.unwrap_or(false),
        has_description: row.try_get("has_description")?,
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
