//! The calls of filling a form (docs/adr/0064-fill-the-whole-form.md). Each call's highest possible cost is added to
//! the writing day before it is made, by the same statement and limit as a letter call, and the day is lowered only by
//! what a finished call did not cost. A fill holds no claim on its job.

use axoflow_pipeline::letter::DAILY_WRITING_LIMIT_NANO;
use sqlx::Row;

use crate::error::Error;
use crate::scores::day_of;
use crate::store::{Store, db_now};
use crate::writing::{COMMIT_TO_WRITING_DAY, CallOutcome, nano};

/// Which of the four calls of a fill.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FormStation {
    Reader,
    Writer,
    Reviewer,
    Approver,
}

impl FormStation {
    pub fn as_str(self) -> &'static str {
        match self {
            FormStation::Reader => "reader",
            FormStation::Writer => "writer",
            FormStation::Reviewer => "reviewer",
            FormStation::Approver => "approver",
        }
    }
}

impl Store {
    /// Reserves `ceiling_nano` for a call of one round of a job's fill, and returns the call's ID. None when the day has
    /// no room, and the day is then marked full. `at_ms` is the moment, or None for the database's clock.
    pub async fn reserve_form(
        &self,
        job_id: i64,
        round: u32,
        station: FormStation,
        ceiling_nano: u64,
        at_ms: Option<i64>,
    ) -> Result<Option<i64>, Error> {
        let mut tx = self.pool.begin().await?;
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
            "INSERT INTO form_calls (job_id, day, round, station, reserved_nano, created_at_ms) \
             VALUES ($1, $2::date, $3, $4, $5, $6) RETURNING id",
        )
        .bind(job_id)
        .bind(day)
        .bind(i32::try_from(round).unwrap_or(i32::MAX))
        .bind(station.as_str())
        .bind(nano(ceiling_nano))
        .bind(now)
        .fetch_one(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Some(call))
    }

    /// Records how a call ended and lowers its day to what it cost. `spent_nano` is None when the cost is not known,
    /// and the reservation then stays. A call that is already settled, or gone with its job, is left as it is.
    pub async fn settle_form(
        &self,
        call: i64,
        spent_nano: Option<u64>,
        outcome: CallOutcome,
    ) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query(
            "SELECT day::text AS day, reserved_nano FROM form_calls \
             WHERE id = $1 AND outcome IS NULL FOR UPDATE",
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
            "UPDATE form_calls SET spent_nano = $2, outcome = $3, finished_at_ms = $4 WHERE id = $1",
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
}
