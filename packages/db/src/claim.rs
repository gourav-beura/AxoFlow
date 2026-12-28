//! Claims on jobs: picking up work, renewing, reporting and releasing under a claim, the start of submitting, the expiry
//! of a lease, and pause. The rules are in `axoflow_pipeline::claim`; this module keeps the claims and reads the clock.
//!
//! Lock order, so two transactions cannot wait on each other: settings, then the job, then its work row. The lease
//! sweep and the pickups use `SKIP LOCKED`, so they never wait.

use axoflow_pipeline::claim::{
    Expiry, Queue, StartRefusal, claim_survives, may_claim, may_pause, may_start_submitting,
    on_expiry,
};
use axoflow_pipeline::stage::{Action, Actor, Refusal, Stage, Step, decide};
use sqlx::{Postgres, Row, Transaction};

use crate::error::{Error, StoredProblem};
use crate::job::{Job, checked_reason};
use crate::row::job_from_row;
use crate::store::{
    SELECT_JOB_FOR_UPDATE, Store, db_now, end_claim, insert_history, read_job, update_job,
};

/// The actor that ends a lease in `needs_you`. It is a station name, so the history says who did it.
const LEASE_SWEEPER: &str = "lease-sweeper";

/// Longest holder name in characters, as the work row's check allows.
const MAX_HOLDER_CHARS: usize = 200;

/// A claim on one job: the job as it was when it was picked up, and the number that proves the claim.
#[derive(Debug, Clone)]
pub struct Claim {
    pub job: Job,
    pub number: i64,
}

/// Whether one job is paused, and whether a loop holds a claim on it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct JobWork {
    pub paused: bool,
    pub claimed: bool,
    /// A pulled job, which only the Writer and Reviewer may work.
    pub held: bool,
    /// You pressed Apply, and its letter is not approved yet.
    pub released: bool,
}

/// What a pickup from a queue found. `skipped` lists the stored jobs the rules would not accept: they do not block the
/// queue, and the caller logs them.
#[derive(Debug, Clone)]
pub enum Pickup {
    Claimed {
        claim: Box<Claim>,
        skipped: Vec<i64>,
    },
    /// Pause all is on.
    Paused,
    /// No job is waiting in the queue.
    Nothing { skipped: Vec<i64> },
}

/// The pickup order of jobs `j` with their work rows `w`, which the board lists them in too.
macro_rules! pickup_order {
    () => {
        "ORDER BY j.sent_by_you DESC, (w.held AND j.stage = 'drafted') DESC, \
         (w.held AND j.review_rounds > 0) DESC, coalesce(w.released_for_writing_at_ms, j.entered_at_ms) ASC, j.id ASC"
    };
}
pub(crate) use pickup_order;

/// Pickup order: jobs you sent first, then the longest waiting, then the lowest ID. A pulled job has waited since you
/// released it, and any other since it entered its stage. Rows locked by another
/// transaction are skipped, and the IDs in `$2` are left out. A held job is taken only when `$3` is true, you released
/// it, its letter is being written or checked, and there is a description and a saved profile to write from; when `$4`
/// is true, only a held job is taken. Among
/// pulled jobs, a letter under way goes first.
const PICK_NEXT: &str = concat!(
    "SELECT j.id FROM jobs j JOIN job_work w ON w.job_id = j.id \
    JOIN postings p ON p.id = j.posting_id \
    WHERE j.stage = ANY($1) AND COALESCE(j.take_over, 'not_submitted') = 'not_submitted' AND NOT w.paused AND w.claimed_by IS NULL AND NOT (j.id = ANY($2)) \
    AND (w.held OR NOT $4) AND (NOT w.held OR ($3 AND w.released_for_writing AND j.stage IN ('shortlisted', 'drafted') \
    AND coalesce(p.description ~ '\\S', FALSE) AND EXISTS (SELECT 1 FROM profile pr WHERE pr.account_id = j.account_id))) ",
    pickup_order!(),
    " LIMIT 1 FOR UPDATE OF w, j SKIP LOCKED"
);

/// One job and its work row, locked without waiting. None when another transaction holds them.
const LOCK_JOB_BY_ID: &str = "SELECT j.id FROM jobs j JOIN job_work w ON w.job_id = j.id WHERE j.id = $1 \
    FOR UPDATE OF w, j SKIP LOCKED";

/// The claim number, the paused flag and whether the lease is still running, read under the row lock.
const CLAIM_STATE: &str = "SELECT claim_number, paused, claimed_by IS NOT NULL AND lease_until > clock_timestamp() AS live \
    FROM job_work WHERE job_id = $1 FOR UPDATE";

/// Starts a claim: the next number, the holder and a lease of the length in the settings row.
const ASSIGN_CLAIM: &str = "UPDATE job_work SET claim_number = claim_number + 1, claimed_by = $2, \
    lease_until = clock_timestamp() + make_interval(secs => (SELECT lease_seconds FROM settings WHERE id = 1)::double precision) \
    WHERE job_id = $1 RETURNING claim_number";

/// Pushes the lease out, only while the claim is current and has not run out by the database clock.
const RENEW_CLAIM: &str = "UPDATE job_work SET lease_until = clock_timestamp() + \
    make_interval(secs => (SELECT lease_seconds FROM settings WHERE id = 1)::double precision) \
    WHERE job_id = $1 AND claim_number = $2 AND claimed_by IS NOT NULL AND lease_until > clock_timestamp()";

/// Starts of submitting on the day of `$1` (epoch milliseconds) in the set time zone. The day runs from local midnight to
/// local midnight. A start is counted by its history row, so a job later confirmed as not sent still counts.
pub(crate) const SENT_ON_DAY: &str = "SELECT count(*) FROM job_history h, settings s WHERE s.id = 1 \
    AND h.action = 'start_submitting' \
    AND (to_timestamp(h.at_ms::double precision / 1000.0) AT TIME ZONE s.time_zone)::date \
        = (to_timestamp($1::double precision / 1000.0) AT TIME ZONE s.time_zone)::date";

/// The settings row, locked first in every transaction that starts submitting.
pub(crate) const LOCK_SETTINGS: &str =
    "SELECT pause_all, daily_cap FROM settings WHERE id = 1 FOR UPDATE";

/// Jobs whose claim has run out by the database clock.
const EXPIRED_JOBS: &str = "SELECT job_id FROM job_work WHERE claimed_by IS NOT NULL AND lease_until <= clock_timestamp() ORDER BY job_id";

/// One expired claim, locked without waiting. None when it was renewed, released or taken by another sweep.
const LOCK_EXPIRED: &str = "SELECT w.expiries, j.stage FROM job_work w JOIN jobs j ON j.id = w.job_id \
    WHERE w.job_id = $1 AND w.claimed_by IS NOT NULL AND w.lease_until <= clock_timestamp() \
    FOR UPDATE OF w, j SKIP LOCKED";

impl Store {
    /// Hands the next job in `queue` to `holder` under a new claim. Expired leases are processed first. A job that the
    /// rules do not accept is skipped and listed, so it does not block the queue.
    pub async fn claim_next(&self, queue: Queue, holder: &str) -> Result<Pickup, Error> {
        self.pick_next(queue, holder, true, false, &[]).await
    }

    /// As `claim_next`, leaving out the jobs in `skip`.
    pub async fn claim_next_skipping(
        &self,
        queue: Queue,
        holder: &str,
        skip: &[i64],
    ) -> Result<Pickup, Error> {
        self.pick_next(queue, holder, true, false, skip).await
    }

    /// As `claim_next`, but never a pulled job: for a loop that cannot write a letter now.
    pub async fn claim_next_not_pulled(&self, queue: Queue, holder: &str) -> Result<Pickup, Error> {
        self.pick_next(queue, holder, false, false, &[]).await
    }

    /// The next pulled job whose letter is to be written or checked, for the writing task. The jobs in `skip` are
    /// left out.
    pub async fn claim_next_letter(&self, holder: &str, skip: &[i64]) -> Result<Pickup, Error> {
        self.pick_next(Queue::Prepare, holder, true, true, skip)
            .await
    }

    async fn pick_next(
        &self,
        queue: Queue,
        holder: &str,
        pulled: bool,
        only_pulled: bool,
        skip: &[i64],
    ) -> Result<Pickup, Error> {
        check_holder(holder)?;
        let mut skipped = self.expire_leases().await?;
        if self.settings().await?.pause_all {
            return Ok(Pickup::Paused);
        }
        let stages: Vec<String> = queue
            .stages()
            .iter()
            .map(|stage| stage.as_str().to_string())
            .collect();
        loop {
            let mut tx = self.pool.begin().await?;
            let candidate: Option<i64> = sqlx::query_scalar(PICK_NEXT)
                .bind(stages.clone())
                .bind([skip, skipped.as_slice()].concat())
                .bind(pulled)
                .bind(only_pulled)
                .fetch_optional(&mut *tx)
                .await?;
            let Some(id) = candidate else {
                tx.rollback().await?;
                return Ok(Pickup::Nothing { skipped });
            };
            let job = match read_job(&mut tx, id).await {
                Ok(job) => job,
                Err(Error::StoredState { .. }) => {
                    tx.rollback().await?;
                    skipped.push(id);
                    continue;
                }
                Err(error) => return Err(error),
            };
            let number = assign(&mut tx, id, holder).await?;
            tx.commit().await?;
            return Ok(Pickup::Claimed {
                claim: Box::new(Claim { job, number }),
                skipped,
            });
        }
    }

    /// Claims one job by its ID under the same rules as `claim_next`. A job that is paused, claimed by another loop,
    /// locked by another transaction, or in a stage no queue hands out is refused, and nothing is claimed.
    pub async fn claim_job(&self, id: i64, holder: &str) -> Result<Claim, Error> {
        check_holder(holder)?;
        self.expire_leases().await?;
        if self.settings().await?.pause_all {
            return Err(Error::PausedAll);
        }
        let exists: bool = sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM jobs WHERE id = $1)")
            .bind(id)
            .fetch_one(&self.pool)
            .await?;
        if !exists {
            return Err(Error::NotFound { id });
        }
        let mut tx = self.pool.begin().await?;
        let locked: Option<i64> = sqlx::query_scalar(LOCK_JOB_BY_ID)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?;
        if locked.is_none() {
            return Err(Error::AlreadyClaimed { id });
        }
        let job = read_job(&mut tx, id).await?;
        let stage = job.state.stage();
        let work = sqlx::query(
            "SELECT w.held, w.released_for_writing, COALESCE(j.take_over, 'not_submitted') = 'not_submitted' AS free \
             FROM job_work w JOIN jobs j ON j.id = w.job_id WHERE w.job_id = $1",
        )
            .bind(id)
            .fetch_one(&mut *tx)
            .await?;
        // A held job that was not released is in no queue, and nor is one you took over and may have submitted.
        if !may_claim(
            stage,
            work.try_get("held")?,
            work.try_get("released_for_writing")?,
        ) || !work.try_get::<bool, _>("free")?
        {
            return Err(Error::NotInQueue { id, stage });
        }
        let (paused, claimed) = work_flags(&mut tx, id).await?;
        if paused {
            return Err(Error::Paused { id });
        }
        if claimed {
            return Err(Error::AlreadyClaimed { id });
        }
        let number = assign(&mut tx, id, holder).await?;
        tx.commit().await?;
        Ok(Claim { job, number })
    }

    /// Pushes the lease of a claim out. Refused when the number is old, the claim has ended, or the lease has run out.
    pub async fn renew(&self, id: i64, number: i64) -> Result<(), Error> {
        let updated = sqlx::query(RENEW_CLAIM)
            .bind(id)
            .bind(number)
            .execute(&self.pool)
            .await?
            .rows_affected();
        if updated == 1 {
            Ok(())
        } else {
            Err(Error::ClaimLost { id })
        }
    }

    /// Applies a station's move under a claim. Refused, with nothing written, when the claim is not held. The claim
    /// ends unless the move goes into a submit stage.
    pub async fn report(&self, id: i64, number: i64, action: &Action) -> Result<Job, Error> {
        if action.step() == Step::StartSubmitting {
            return Err(Error::StartNeedsClaim { id });
        }
        station_only(id, action)?;
        let reason = checked_reason(action.reason()).map_err(Error::InvalidJob)?;
        let action = &Action::new(action.step(), action.by().clone(), reason);
        let mut tx = self.pool.begin().await?;
        let job = lock_job(&mut tx, id).await?;
        check_claim(&mut tx, id, number).await?;
        let now = db_now(&mut tx).await?;
        let change =
            decide(&job.state, action, now).map_err(|refusal| Error::Refused { id, refusal })?;
        update_job(&mut tx, id, &change).await?;
        insert_history(&mut tx, id, &change).await?;
        if !claim_survives(change.to()) {
            end_claim(&mut tx, id, false).await?;
        }
        let updated = read_job(&mut tx, id).await?;
        tx.commit().await?;
        Ok(updated)
    }

    /// Gives a claim back without counting an expiry. Refused in `submitting` and `waiting_code`.
    pub async fn release(&self, id: i64, number: i64) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        let job = lock_job(&mut tx, id).await?;
        check_claim(&mut tx, id, number).await?;
        let stage = job.state.stage();
        if matches!(stage, Stage::Submitting | Stage::WaitingCode) {
            return Err(Error::CannotChangeWhileSubmitting { id, stage });
        }
        end_claim(&mut tx, id, false).await?;
        tx.commit().await?;
        Ok(())
    }

    /// Moves a claimed ready job to `submitting`. Checked in one transaction that locks the settings row first, so two
    /// starts cannot both take the last place under the cap. The claim stays valid for the next report.
    pub async fn start_submitting(
        &self,
        id: i64,
        number: i64,
        by: Actor,
        reason: &str,
    ) -> Result<Job, Error> {
        station_only(id, &Action::new(Step::StartSubmitting, by.clone(), reason))?;
        let reason = checked_reason(reason).map_err(Error::InvalidJob)?;
        let mut tx = self.pool.begin().await?;
        let settings: (bool, i32) = {
            let row = sqlx::query(LOCK_SETTINGS).fetch_one(&mut *tx).await?;
            (row.try_get("pause_all")?, row.try_get("daily_cap")?)
        };
        let job = lock_job(&mut tx, id).await?;
        let paused = check_claim(&mut tx, id, number).await?;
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
        let action = Action::new(Step::StartSubmitting, by, reason);
        let change =
            decide(&job.state, &action, now).map_err(|refusal| Error::Refused { id, refusal })?;
        update_job(&mut tx, id, &change).await?;
        insert_history(&mut tx, id, &change).await?;
        let updated = read_job(&mut tx, id).await?;
        tx.commit().await?;
        Ok(updated)
    }

    /// Processes every lease that has run out. Each job is handled once, even when two sweeps run at once: a job another
    /// sweep holds is skipped, and a job whose claim is gone when it is locked is left alone.
    ///
    /// A job whose stored state the rules refuse is left as it is and listed in the result; it does not stop the sweep,
    /// so the jobs after it are still recovered and the queue still works.
    pub async fn expire_leases(&self) -> Result<Vec<i64>, Error> {
        let due: Vec<i64> = sqlx::query_scalar(EXPIRED_JOBS)
            .fetch_all(&self.pool)
            .await?;
        let mut unreadable = Vec::new();
        for id in due {
            match self.expire_one(id).await {
                Ok(()) => {}
                Err(Error::StoredState { .. }) => unreadable.push(id),
                Err(error) => return Err(error),
            }
        }
        Ok(unreadable)
    }

    /// The starts of submitting on the day of `at_ms` (epoch milliseconds) in the set time zone. Today's count is this for
    /// the database clock.
    pub async fn starts_on_day(&self, at_ms: i64) -> Result<i64, Error> {
        Ok(sqlx::query_scalar(SENT_ON_DAY)
            .bind(at_ms)
            .fetch_one(&self.pool)
            .await?)
    }

    /// The paused flag and whether a claim is held, for one job. Read without a lock.
    pub async fn job_work(&self, id: i64) -> Result<JobWork, Error> {
        let row = sqlx::query(
            "SELECT paused, held, released_for_writing, claimed_by IS NOT NULL AS claimed \
             FROM job_work WHERE job_id = $1",
        )
        .bind(id)
        .fetch_optional(&self.pool)
        .await?
        .ok_or(Error::NotFound { id })?;
        Ok(JobWork {
            paused: row.try_get("paused")?,
            claimed: row.try_get("claimed")?,
            held: row.try_get("held")?,
            released: row.try_get("released_for_writing")?,
        })
    }

    /// Pauses or resumes one job. A job in `submitting` or `waiting_code` cannot be paused. Asking for the state a job
    /// is already in changes nothing.
    pub async fn set_job_paused(&self, id: i64, paused: bool) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        let job = lock_job(&mut tx, id).await?;
        let stage = job.state.stage();
        if paused && !may_pause(stage) {
            return Err(Error::CannotChangeWhileSubmitting { id, stage });
        }
        sqlx::query("UPDATE job_work SET paused = $2 WHERE job_id = $1")
            .bind(id)
            .bind(paused)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(())
    }

    /// Ends one expired lease. Before submit the job is available again, unless it has run out three times. In a submit
    /// stage it goes to `needs_you` marked maybe submitted.
    async fn expire_one(&self, id: i64) -> Result<(), Error> {
        let mut tx = self.pool.begin().await?;
        let Some(row) = sqlx::query(LOCK_EXPIRED)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
        else {
            tx.rollback().await?;
            return Ok(());
        };
        let expiries = row.try_get::<i32, _>("expiries")? + 1;
        let stage_name: String = row.try_get("stage")?;
        let stage = Stage::from_name(&stage_name).ok_or_else(|| Error::StoredState {
            id,
            problem: StoredProblem::Stage(stage_name),
        })?;
        sqlx::query("UPDATE job_work SET expiries = $2, claimed_by = NULL, lease_until = NULL WHERE job_id = $1")
            .bind(id)
            .bind(expiries)
            .execute(&mut *tx)
            .await?;
        let outcome = on_expiry(stage, u32::try_from(expiries).unwrap_or(u32::MAX));
        if let Expiry::NeedsYou { maybe_submitted } = outcome {
            let job = lock_job(&mut tx, id).await?;
            let reason = if maybe_submitted {
                "the lease ran out during submitting, so the job may have been sent; check it before you act"
            } else {
                "the lease ran out for the third time"
            };
            let sweeper = Actor::station(LEASE_SWEEPER).ok_or(Error::BadSetting {
                setting: "lease sweeper",
                reason: "is not a valid station name",
            })?;
            let action = Action::new(Step::NeedsYou, sweeper, reason);
            let now = db_now(&mut tx).await?;
            let change = decide(&job.state, &action, now)
                .map_err(|refusal| Error::Refused { id, refusal })?;
            update_job(&mut tx, id, &change).await?;
            insert_history(&mut tx, id, &change).await?;
        }
        tx.commit().await?;
        Ok(())
    }
}

/// The holder's name, which the work row keeps: 1 to 200 characters, with no NUL.
fn check_holder(holder: &str) -> Result<(), Error> {
    let length = holder.chars().count();
    if length == 0 || length > MAX_HOLDER_CHARS || holder.contains('\0') {
        return Err(Error::BadSetting {
            setting: "holder",
            reason: "must be 1 to 200 characters with no NUL",
        });
    }
    Ok(())
}

/// Refuses a move asked by you through a claim path: stations report, and you act through `act`.
fn station_only(id: i64, action: &Action) -> Result<(), Error> {
    if matches!(action.by(), Actor::You) {
        return Err(Error::Refused {
            id,
            refusal: Refusal::NotYou {
                step: action.step(),
            },
        });
    }
    Ok(())
}

/// Locks a job's row and reads it. The lock order is the job, then its work row.
pub(crate) async fn lock_job(tx: &mut Transaction<'_, Postgres>, id: i64) -> Result<Job, Error> {
    let row = sqlx::query(SELECT_JOB_FOR_UPDATE)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(Error::NotFound { id })?;
    job_from_row(&row)
}

/// Checks that `number` is the claim the job holds now, under the work row's lock. Returns the paused flag.
pub(crate) async fn check_claim(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    number: i64,
) -> Result<bool, Error> {
    let row = sqlx::query(CLAIM_STATE)
        .bind(id)
        .fetch_one(&mut **tx)
        .await?;
    let stored: i64 = row.try_get("claim_number")?;
    let live: bool = row.try_get("live")?;
    if stored != number || !live {
        return Err(Error::ClaimLost { id });
    }
    Ok(row.try_get("paused")?)
}

/// The paused flag and whether a claim is held, under the work row's lock.
async fn work_flags(tx: &mut Transaction<'_, Postgres>, id: i64) -> Result<(bool, bool), Error> {
    let row = sqlx::query(
        "SELECT paused, claimed_by IS NOT NULL AS claimed FROM job_work WHERE job_id = $1",
    )
    .bind(id)
    .fetch_one(&mut **tx)
    .await?;
    Ok((row.try_get("paused")?, row.try_get("claimed")?))
}

/// Starts a new claim on a job the transaction has locked, and returns its number.
async fn assign(tx: &mut Transaction<'_, Postgres>, id: i64, holder: &str) -> Result<i64, Error> {
    Ok(sqlx::query_scalar(ASSIGN_CLAIM)
        .bind(id)
        .bind(holder.to_string())
        .fetch_one(&mut **tx)
        .await?)
}
