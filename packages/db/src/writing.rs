//! The daily writing limit (docs/adr/0061-writer-and-reviewer.md). A call's highest possible cost is added to its day
//! before the call is made, under the job's claim: one conditional `UPDATE` refuses to pass the limit, and a check on
//! the column refuses it for any other writer. What the day holds is lowered only by what a finished call did not cost.

use axoflow_pipeline::letter::DAILY_WRITING_LIMIT_NANO;
use sqlx::Row;

use crate::claim::{check_claim, lock_job};
use crate::error::Error;
use crate::scores::day_of;
use crate::store::{Store, db_now};

/// The only statement that adds to a day. It is public so that a test can run it with a limit below the column's check.
#[doc(hidden)]
pub const COMMIT_TO_WRITING_DAY: &str = "UPDATE writing_days SET committed_nano = committed_nano + $2, \
    is_full = FALSE WHERE day = $1::date AND committed_nano + $2 <= $3";

/// Which of the two calls.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WritingStation {
    Writer,
    Reviewer,
}

impl WritingStation {
    pub fn as_str(self) -> &'static str {
        match self {
            WritingStation::Writer => "writer",
            WritingStation::Reviewer => "reviewer",
        }
    }
}

/// How a call ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CallOutcome {
    Ok,
    Declined,
    Unusable,
    /// The API refused it, so it did not run.
    Refused,
    /// No answer, so whether it ran is not known.
    Unclear,
}

impl CallOutcome {
    fn as_str(self) -> &'static str {
        match self {
            CallOutcome::Ok => "ok",
            CallOutcome::Declined => "declined",
            CallOutcome::Unusable => "unusable",
            CallOutcome::Refused => "refused",
            CallOutcome::Unclear => "unclear",
        }
    }
}

/// Today's writing money, for what the dashboard says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct WritingDay {
    pub committed_nano: u64,
    pub is_full: bool,
    /// The start of the next day, in epoch milliseconds.
    pub next_ms: i64,
}

impl Store {
    /// Reserves `ceiling_nano` for a call on a claimed job, and returns the call's ID. None when the day has no room,
    /// and the day is then marked full. `at_ms` is the moment, or None for the database's clock. Refused when the claim
    /// is not held, so nothing is spent on a job you took back.
    pub async fn reserve_writing(
        &self,
        job_id: i64,
        claim: i64,
        station: WritingStation,
        ceiling_nano: u64,
        at_ms: Option<i64>,
    ) -> Result<Option<i64>, Error> {
        let mut tx = self.pool.begin().await?;
        let job = lock_job(&mut tx, job_id).await?;
        check_claim(&mut tx, job_id, claim).await?;
        let (day, _) = day_of(&mut tx, at_ms).await?;
        sqlx::query(
            "INSERT INTO writing_days (day, committed_nano) VALUES ($1::date, 0) ON CONFLICT DO NOTHING",
        )
        .bind(day.clone())
        .execute(&mut *tx)
        .await?;
        let added = ceiling_nano <= DAILY_WRITING_LIMIT_NANO
            && sqlx::query(COMMIT_TO_WRITING_DAY)
                .bind(day.clone())
                .bind(nano(ceiling_nano))
                .bind(nano(DAILY_WRITING_LIMIT_NANO))
                .execute(&mut *tx)
                .await?
                .rows_affected()
                == 1;
        if !added {
            sqlx::query("UPDATE writing_days SET is_full = TRUE WHERE day = $1::date")
                .bind(day)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            return Ok(None);
        }
        let now = db_now(&mut tx).await?;
        let call = sqlx::query_scalar(
            "INSERT INTO writing_calls (job_id, day, round, station, reserved_nano, created_at_ms) \
             VALUES ($1, $2::date, $3, $4, $5, $6) RETURNING id",
        )
        .bind(job_id)
        .bind(day)
        .bind(i32::from(job.state.stored().review_rounds))
        .bind(station.as_str())
        .bind(nano(ceiling_nano))
        .bind(now)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Some(call))
    }

    /// Records how a call ended and lowers its day to what it cost. `spent_nano` is None when the cost is not known,
    /// and the reservation then stays. A call that is already settled, or that is gone with its job, is left as it is.
    /// It needs no claim: a call costs money whether or not its answer can still be stored.
    pub async fn settle_writing(
        &self,
        call: i64,
        spent_nano: Option<u64>,
        outcome: CallOutcome,
    ) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query(
            "SELECT day::text AS day, reserved_nano FROM writing_calls \
             WHERE id = $1 AND outcome IS NULL AND EXISTS (SELECT 1 FROM job_work w WHERE w.job_id = writing_calls.job_id \
             AND w.claimed_by IS NOT NULL) FOR UPDATE",
        )
        .bind(call)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = row else {
            return Ok(());
        };
        let reserved: i64 = row.try_get("reserved_nano")?;
        let spent = spent_nano.map(nano);
        let now = db_now(&mut tx).await?;
        sqlx::query(
            "UPDATE writing_calls SET spent_nano = $2, outcome = $3, finished_at_ms = $4 WHERE id = $1",
        )
        .bind(call)
        .bind(spent)
        .bind(outcome.as_str())
        .bind(now)
        .execute(&mut *tx)
        .await?;
        if let Some(spent) = spent {
            sqlx::query(
                "UPDATE writing_days SET committed_nano = LEAST(GREATEST(committed_nano - $2 + $3, 0), $4), \
                 is_full = is_full AND $3 >= $2 WHERE day = $1::date",
            )
            .bind(row.try_get::<String, _>("day")?)
            .bind(reserved)
            .bind(spent)
            .bind(nano(DAILY_WRITING_LIMIT_NANO))
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(())
    }

    /// The calls of this station on the job whose answer could not be used, since the job last moved.
    pub async fn unusable_calls(&self, job_id: i64, station: WritingStation) -> Result<i64, Error> {
        Ok(sqlx::query_scalar(
            "SELECT count(*) FROM writing_calls c WHERE c.job_id = $1 AND c.station = $2 AND c.outcome = 'unusable' \
             AND c.created_at_ms >= coalesce((SELECT max(h.at_ms) FROM job_history h WHERE h.job_id = $1), 0)",
        )
        .bind(job_id)
        .bind(station.as_str())
        .fetch_one(&self.pool)
        .await?)
    }

    /// Today's writing money. `at_ms` is the moment, or None for the database's clock.
    pub async fn writing_day(&self, at_ms: Option<i64>) -> Result<WritingDay, Error> {
        let mut tx = self.pool.begin().await?;
        let (day, next_ms) = day_of(&mut tx, at_ms).await?;
        let row =
            sqlx::query("SELECT committed_nano, is_full FROM writing_days WHERE day = $1::date")
                .bind(day)
                .fetch_optional(&mut *tx)
                .await?;
        tx.commit().await?;
        let (committed, is_full) = match row {
            Some(row) => (
                row.try_get::<i64, _>("committed_nano")?,
                row.try_get("is_full")?,
            ),
            None => (0, false),
        };
        Ok(WritingDay {
            committed_nano: u64::try_from(committed).unwrap_or(0),
            is_full,
            next_ms,
        })
    }
}

fn nano(value: u64) -> i64 {
    i64::try_from(value).unwrap_or(i64::MAX)
}
