//! The board: the settings, the counts for one queue, the number of jobs in each stage, and the first jobs waiting in
//! pickup order. A held job (pulled) is counted and listed only while it is
//! released for writing and its letter is being written or checked. It reads only; it expires the leases that have run out first, as every pickup does.

use axoflow_pipeline::claim::Queue;
use axoflow_pipeline::stage::Stage;
use sqlx::Row;

use crate::claim::pickup_order;
use crate::error::{Error, StoredProblem};
use crate::job::shown_company;
use crate::settings::Settings;
use crate::store::NOW_MS;
use crate::store::Store;

/// How many waiting jobs the board lists.
pub const BOARD_LIST_LIMIT: i64 = 50;

/// One job the board lists as waiting.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WaitingJob {
    pub id: i64,
    pub stage: Stage,
    pub platform: String,
    pub company: Option<String>,
    pub title: Option<String>,
    pub sent_by_you: bool,
}

/// The board for one queue.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Board {
    pub settings: Settings,
    pub queue: Queue,
    pub sent_today: i64,
    pub cap_reached: bool,
    /// Jobs in the queue's stages that no loop holds and that are not paused.
    pub waiting: i64,
    pub paused: i64,
    pub being_worked: i64,
    /// The number of jobs in each of the 15 stages, in the order of `Stage::ALL`.
    pub stages: Vec<(Stage, i64)>,
    pub first_waiting: Vec<WaitingJob>,
}

const QUEUE_COUNTS: &str = "SELECT count(*) FILTER (WHERE NOT w.paused AND w.claimed_by IS NULL) AS waiting, \
    count(*) FILTER (WHERE w.paused) AS paused, count(*) FILTER (WHERE w.claimed_by IS NOT NULL) AS being_worked \
    FROM jobs j JOIN job_work w ON w.job_id = j.id WHERE j.stage = ANY($1) \
    AND (NOT w.held OR (w.released_for_writing AND j.stage IN ('shortlisted', 'drafted')))";

const STAGE_COUNTS: &str = "SELECT j.stage, count(*) AS total FROM jobs j JOIN job_work w ON w.job_id = j.id \
    WHERE NOT w.held OR (w.released_for_writing AND j.stage IN ('shortlisted', 'drafted')) GROUP BY j.stage";

const FIRST_WAITING: &str = concat!(
    "SELECT j.id, j.stage, p.platform, p.source, p.company, p.company_name, p.title, j.sent_by_you FROM jobs j \
    JOIN postings p ON p.id = j.posting_id JOIN job_work w ON w.job_id = j.id \
    WHERE j.stage = ANY($1) AND NOT w.paused AND w.claimed_by IS NULL \
    AND (NOT w.held OR (w.released_for_writing AND j.stage IN ('shortlisted', 'drafted'))) ",
    pickup_order!(),
    " LIMIT $2"
);

impl Store {
    /// The board for `queue`.
    pub async fn board(&self, queue: Queue) -> Result<Board, Error> {
        self.expire_leases().await?;
        let settings = self.settings().await?;
        let stages: Vec<String> = queue
            .stages()
            .iter()
            .map(|stage| stage.as_str().to_string())
            .collect();
        let now: i64 = sqlx::query_scalar(NOW_MS).fetch_one(&self.pool).await?;
        let sent_today = self.starts_on_day(now).await?;
        let counts = sqlx::query(QUEUE_COUNTS)
            .bind(stages.clone())
            .fetch_one(&self.pool)
            .await?;
        let mut stage_totals = Vec::with_capacity(Stage::ALL.len());
        let rows = sqlx::query(STAGE_COUNTS).fetch_all(&self.pool).await?;
        for stage in Stage::ALL {
            stage_totals.push((stage, 0_i64));
        }
        for row in rows {
            let name: String = row.try_get("stage")?;
            let stage = Stage::from_name(&name).ok_or(Error::StoredState {
                id: 0,
                problem: StoredProblem::Stage(name),
            })?;
            let total: i64 = row.try_get("total")?;
            if let Some(entry) = stage_totals.iter_mut().find(|(s, _)| *s == stage) {
                entry.1 = total;
            }
        }
        let waiting_rows = sqlx::query(FIRST_WAITING)
            .bind(stages)
            .bind(BOARD_LIST_LIMIT)
            .fetch_all(&self.pool)
            .await?;
        let mut first_waiting = Vec::with_capacity(waiting_rows.len());
        for row in waiting_rows {
            let name: String = row.try_get("stage")?;
            let id: i64 = row.try_get("id")?;
            let stage = Stage::from_name(&name).ok_or(Error::StoredState {
                id,
                problem: StoredProblem::Stage(name),
            })?;
            first_waiting.push(WaitingJob {
                id,
                stage,
                platform: row.try_get("platform")?,
                company: shown_company(
                    row.try_get::<Option<String>, _>("company")?.as_deref(),
                    row.try_get::<Option<String>, _>("company_name")?.as_deref(),
                    &row.try_get::<String, _>("source")?,
                ),
                title: row.try_get("title")?,
                sent_by_you: row.try_get("sent_by_you")?,
            });
        }
        let cap_reached = sent_today >= settings.daily_cap;
        Ok(Board {
            settings,
            queue,
            sent_today,
            cap_reached,
            waiting: counts.try_get("waiting")?,
            paused: counts.try_get("paused")?,
            being_worked: counts.try_get("being_worked")?,
            stages: stage_totals,
            first_waiting,
        })
    }
}
