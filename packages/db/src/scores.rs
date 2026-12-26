//! Match scores and the daily spending limit (docs/adr/0058-match-scores.md). A batch's highest possible cost is added
//! to its day in the transaction that stores the batch, before the API is called: one conditional `UPDATE` refuses to
//! pass the limit, and a check on the column refuses it for any other writer. What the day holds is only ever lowered by
//! what the API says it did not charge. The rules of what is sent and shown are in `axoflow_pipeline::scoring`.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, PoisonError};

use axoflow_pipeline::Salary;
use axoflow_pipeline::scoring::{
    Checked, Concern, DAILY_LIMIT_NANO, LastRequest, Marks, RequestOutcome, fitting,
};
use sqlx::postgres::PgRow;
use sqlx::{Postgres, Row, Transaction};

use crate::error::Error;
use crate::store::{NOW_MS, Store};

/// What a description holds before it counts as one.
const HAS_TEXT: &str = "coalesce(p.description ~ '\\S', FALSE)";

/// The text a posting's mark is made from.
const MARKED_TEXT: &str = "concat_ws(chr(1), coalesce(p.title, ''), coalesce(p.company, ''), coalesce(p.description, ''))";

/// The digest of a posting's title, company and description with each run of white space as one space. It is computed
/// here only, so what was sent and what is stored are always compared by the same function.
const POSTING_MARK: &str = "encode(sha256(convert_to(btrim(regexp_replace({MARKED_TEXT}, '\\s+', ' ', 'g')), 'UTF8')), 'hex')";

/// The digest of that text as it is, which says whether a mark computed before is still the posting's. It costs a small
/// part of the mark, which rewrites the whole description first.
const CONTENT_KEY: &str = "sha256(convert_to({MARKED_TEXT}, 'UTF8'))";

/// The marks of these jobs' postings.
const MARKS: &str =
    "SELECT j.id, {MARK} FROM jobs j JOIN postings p ON p.id = j.posting_id WHERE j.id = ANY($1)";

/// The most marks kept in memory. Past it they are all dropped, and computed again as they are read.
const MARKS_KEPT: usize = 20_000;

/// The posting marks computed before, each under the digest of the full text it came from. It holds digests only.
#[derive(Debug, Default)]
pub(crate) struct PostingMarks {
    kept: Mutex<HashMap<Vec<u8>, String>>,
    computed: AtomicU64,
}

impl PostingMarks {
    /// Those of these digests whose mark is kept.
    fn known(&self, keys: &[(i64, Vec<u8>)]) -> HashMap<Vec<u8>, String> {
        let kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        keys.iter()
            .filter_map(|(_, key)| kept.get_key_value(key))
            .map(|(key, mark)| (key.clone(), mark.clone()))
            .collect()
    }

    fn keep(&self, computed: &[(Vec<u8>, String)]) {
        let count = u64::try_from(computed.len()).unwrap_or(u64::MAX);
        self.computed.fetch_add(count, Ordering::Relaxed);
        let mut kept = self.kept.lock().unwrap_or_else(PoisonError::into_inner);
        if kept.len() + computed.len() > MARKS_KEPT {
            kept.clear();
        }
        kept.extend(computed.iter().take(MARKS_KEPT).cloned());
    }
}

/// An account's pulled jobs with everything stored about their scores, newest posting first, as the board lists them.
const SCORE_JOBS: &str = "SELECT j.id, p.title, p.company, p.location, p.salary_min, p.salary_max, \
    p.salary_currency, {DESCRIPTION} AS description, {MARK} AS posting_mark, {KEY} AS content_key, \
    (w.listed AND j.stage IN ('found', 'shortlisted') AND {HAS_TEXT}) AS eligible, {HAS_TEXT} AS has_description, \
    l.id AS last_id, l.outcome AS last_outcome, l.refresh AS last_refresh, l.candidate_mark AS last_candidate_mark, \
    l.posting_mark AS last_posting_mark, \
    (SELECT count(*) FROM score_requests r WHERE r.job_id = j.id AND r.outcome = 'not_run' \
     AND r.candidate_mark = l.candidate_mark AND r.posting_mark = l.posting_mark) AS tries, \
    s.score_tenths, s.fits, s.gaps, s.concern, s.candidate_mark AS score_candidate_mark, \
    s.posting_mark AS score_posting_mark, s.finished_at_ms AS scored_at_ms \
    FROM jobs j JOIN postings p ON p.id = j.posting_id JOIN job_work w ON w.job_id = j.id \
    LEFT JOIN LATERAL (SELECT * FROM score_requests r WHERE r.job_id = j.id ORDER BY r.id DESC LIMIT 1) l ON TRUE \
    LEFT JOIN LATERAL (SELECT * FROM score_requests r WHERE r.job_id = j.id AND r.outcome = 'scored' \
     ORDER BY r.id DESC LIMIT 1) s ON TRUE \
    WHERE j.account_id = $1 AND w.held AND ($2::bigint IS NULL OR j.id = $2) \
    ORDER BY LEAST(p.posted_at_ms, floor(extract(epoch from j.found_at) * 1000)::bigint) DESC, j.id DESC";

/// The calendar day of a moment in the settings' time zone, and the start of the next one. `$1` is the moment in epoch
/// milliseconds, or NULL for the database's clock.
const DAY: &str = "SELECT (t.at AT TIME ZONE s.time_zone)::date::text AS day, \
    floor(extract(epoch from (date_trunc('day', t.at AT TIME ZONE s.time_zone) + interval '1 day') \
    AT TIME ZONE s.time_zone) * 1000)::bigint AS next_ms \
    FROM settings s, (SELECT coalesce(to_timestamp($1::bigint / 1000.0), clock_timestamp()) AS at) t WHERE s.id = 1";

/// The only statement that adds to a day. It is public so that a test can run it with a limit below the column's check.
#[doc(hidden)]
pub const COMMIT_TO_DAY: &str = "UPDATE score_days SET committed_nano = committed_nano + $2, is_full = FALSE \
    WHERE day = $1::date AND committed_nano + $2 <= $3";

/// The request a job had last.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredRequest {
    pub id: i64,
    /// None while its batch is open.
    pub outcome: Option<RequestOutcome>,
    pub refresh: bool,
    pub candidate_mark: String,
    pub posting_mark: String,
}

impl StoredRequest {
    pub fn as_last(&self) -> LastRequest<'_> {
        LastRequest {
            outcome: self.outcome,
            refresh: self.refresh,
            marks: Marks {
                candidate: &self.candidate_mark,
                posting: &self.posting_mark,
            },
        }
    }
}

/// The latest score of a job.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StoredScore {
    pub checked: Checked,
    pub candidate_mark: String,
    pub posting_mark: String,
    pub at_ms: i64,
}

impl StoredScore {
    pub fn marks(&self) -> Marks<'_> {
        Marks {
            candidate: &self.candidate_mark,
            posting: &self.posting_mark,
        }
    }
}

/// One pulled job and what is stored about its score.
#[derive(Debug, Clone)]
pub struct ScoreJob {
    pub job_id: i64,
    pub title: Option<String>,
    pub company: Option<String>,
    pub location: Option<String>,
    pub salary: Option<Salary>,
    /// None where the read left it out.
    pub description: Option<String>,
    pub has_description: bool,
    pub posting_mark: String,
    /// Its board lists it, it is found or queued and it has a description.
    pub eligible: bool,
    pub last: Option<StoredRequest>,
    /// The requests that did not run with the marks of the latest one.
    pub tries: u32,
    pub score: Option<StoredScore>,
}

/// A request to reserve money for.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NewScoreRequest {
    pub job_id: i64,
    /// The job's latest request when the job was chosen. One made since then drops this one.
    pub last_request: Option<i64>,
    pub candidate_mark: String,
    pub posting_mark: String,
    pub instruction_version: u32,
    /// The most it can cost.
    pub reserved_nano: u64,
}

/// What a reservation did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reserved {
    /// The batch is stored and paid for. Each pair is the request's ID and its job's.
    Batch {
        batch_id: i64,
        requests: Vec<(i64, i64)>,
    },
    /// Another batch is open. Nothing was written.
    Busy,
    /// Not one request fits what the day has left. The day is marked full.
    NoRoom,
    /// Every job was taken by another batch since it was chosen.
    Nothing,
}

/// A request of the open batch.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenRequest {
    pub id: i64,
    pub job_id: i64,
    pub account_id: i64,
    pub candidate_mark: String,
    pub posting_mark: String,
    pub instruction_version: u32,
}

/// The batch that is open.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenBatch {
    pub id: i64,
    /// None until the create call was answered.
    pub api_id: Option<String>,
    /// How long ago it was reserved.
    pub age_ms: i64,
    /// How long ago the API took it.
    pub sent_age_ms: Option<i64>,
    pub sent_at_ms: Option<i64>,
    pub requests: Vec<OpenRequest>,
}

/// How one request of an ended batch turned out.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ScoreResult {
    pub request_id: i64,
    /// What it cost. None when that is not known: the reservation is charged.
    pub spent_nano: Option<u64>,
    pub outcome: RequestOutcome,
    /// Set for a scored request only.
    pub checked: Option<Checked>,
}

/// What settling a batch did.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Settled {
    /// It cost more than was reserved, so its day is now at the limit.
    pub over_reservation: bool,
}

/// Today's spending, for what the dashboard says.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScoreDay {
    pub committed_nano: u64,
    pub is_full: bool,
    /// The start of the next day, in epoch milliseconds.
    pub next_ms: i64,
}

impl Store {
    /// The account's pulled jobs with what is stored about their scores, newest posting first. `job` limits it to one.
    /// The descriptions, which only a request needs, are read when `descriptions` is set. Without them, as the board
    /// reads, a posting's mark is computed only when its text was not marked before.
    pub async fn score_jobs(
        &self,
        account_id: i64,
        job: Option<i64>,
        descriptions: bool,
    ) -> Result<Vec<ScoreJob>, Error> {
        let sql = sqlx::AssertSqlSafe(Store::score_jobs_statement(descriptions));
        if descriptions {
            return sqlx::query(sql)
                .bind(account_id)
                .bind(job)
                .fetch_all(&self.pool)
                .await?
                .iter()
                .map(|row| -> Result<ScoreJob, Error> {
                    score_job(row, row.try_get("posting_mark")?)
                })
                .collect();
        }
        // One snapshot, so a mark computed below is of the text its digest was read from.
        let mut tx = self.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .execute(&mut *tx)
            .await?;
        let rows = sqlx::query(sql)
            .bind(account_id)
            .bind(job)
            .fetch_all(&mut *tx)
            .await?;
        let keys = rows
            .iter()
            .map(|row| Ok::<_, sqlx::Error>((row.try_get("id")?, row.try_get("content_key")?)))
            .collect::<Result<Vec<(i64, Vec<u8>)>, sqlx::Error>>()?;
        let mut marks = self.marks.known(&keys);
        let unmarked: HashMap<i64, &Vec<u8>> = keys
            .iter()
            .filter(|(_, key)| !marks.contains_key(key))
            .map(|(id, key)| (*id, key))
            .collect();
        if !unmarked.is_empty() {
            let statement = MARKS
                .replace("{MARK}", POSTING_MARK)
                .replace("{MARKED_TEXT}", MARKED_TEXT);
            let computed: Vec<(Vec<u8>, String)> =
                sqlx::query_as::<_, (i64, String)>(sqlx::AssertSqlSafe(statement))
                    .bind(unmarked.keys().copied().collect::<Vec<i64>>())
                    .fetch_all(&mut *tx)
                    .await?
                    .into_iter()
                    .filter_map(|(id, mark)| unmarked.get(&id).map(|&key| (key.clone(), mark)))
                    .collect();
            self.marks.keep(&computed);
            marks.extend(computed);
        }
        tx.commit().await?;
        rows.iter()
            .zip(&keys)
            .map(|(row, (_, key))| score_job(row, marks.get(key).cloned().unwrap_or_default()))
            .collect()
    }

    /// The statement `score_jobs` runs, so that the timing test can ask Postgres for its plan. With the descriptions it
    /// computes each mark; without them it reads each text's digest, and `score_jobs` adds the marks.
    #[doc(hidden)]
    pub fn score_jobs_statement(descriptions: bool) -> String {
        let (description, mark, key) = if descriptions {
            ("p.description", POSTING_MARK, "NULL::BYTEA")
        } else {
            ("NULL::TEXT", "NULL::TEXT", CONTENT_KEY)
        };
        SCORE_JOBS
            .replace("{DESCRIPTION}", description)
            .replace("{MARK}", mark)
            .replace("{KEY}", key)
            .replace("{MARKED_TEXT}", MARKED_TEXT)
            .replace("{HAS_TEXT}", HAS_TEXT)
    }

    /// How many posting marks `score_jobs` has computed for reads without descriptions, for a test.
    #[doc(hidden)]
    pub fn posting_marks_computed(&self) -> u64 {
        self.marks.computed.load(Ordering::Relaxed)
    }

    /// Stores a batch and adds the most it can cost to today, in one transaction, before anything is sent. It takes the
    /// requests in order while they fit. `at_ms` stands in for the database's clock in tests.
    pub async fn reserve_scores(
        &self,
        requests: &[NewScoreRequest],
        at_ms: Option<i64>,
    ) -> Result<Reserved, Error> {
        let mut tx = self.pool.begin().await?;
        let (day, _) = day_of(&mut tx, at_ms).await?;
        sqlx::query(
            "INSERT INTO score_days (day, committed_nano) VALUES ($1::date, 0) ON CONFLICT DO NOTHING",
        )
        .bind(day.clone())
        .execute(&mut *tx)
        .await?;
        // The row lock makes a second reservation wait, and then read what this one added.
        let committed: i64 = sqlx::query_scalar(
            "SELECT committed_nano FROM score_days WHERE day = $1::date FOR UPDATE",
        )
        .bind(day.clone())
        .fetch_one(&mut *tx)
        .await?;
        let open: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM score_batches WHERE state IN ('sending', 'sent'))",
        )
        .fetch_one(&mut *tx)
        .await?;
        if open {
            return Ok(Reserved::Busy);
        }
        let mut chosen = Vec::new();
        for request in requests {
            let unchanged: bool = sqlx::query_scalar(
                "SELECT EXISTS (SELECT 1 FROM jobs WHERE id = $1) AND \
                 (SELECT max(id) FROM score_requests WHERE job_id = $1) IS NOT DISTINCT FROM $2",
            )
            .bind(request.job_id)
            .bind(request.last_request)
            .fetch_one(&mut *tx)
            .await?;
            if unchanged {
                chosen.push(request);
            }
        }
        if chosen.is_empty() {
            return Ok(Reserved::Nothing);
        }
        let ceilings: Vec<u64> = chosen.iter().map(|r| r.reserved_nano).collect();
        chosen.truncate(fitting(
            &ceilings,
            u64::try_from(committed).unwrap_or(u64::MAX),
        ));
        let total = nano(chosen.iter().map(|r| r.reserved_nano).sum());
        let added = !chosen.is_empty()
            && sqlx::query(COMMIT_TO_DAY)
                .bind(day.clone())
                .bind(total)
                .bind(nano(DAILY_LIMIT_NANO))
                .execute(&mut *tx)
                .await?
                .rows_affected()
                == 1;
        if !added {
            sqlx::query("UPDATE score_days SET is_full = TRUE WHERE day = $1::date")
                .bind(day)
                .execute(&mut *tx)
                .await?;
            tx.commit().await?;
            return Ok(Reserved::NoRoom);
        }
        let now: i64 = sqlx::query_scalar(NOW_MS).fetch_one(&mut *tx).await?;
        let inserted = sqlx::query_scalar::<_, i64>(
            "INSERT INTO score_batches (day, state, request_count, reserved_nano, created_at_ms) \
             VALUES ($1::date, 'sending', $2, $3, $4) RETURNING id",
        )
        .bind(day)
        .bind(i32::try_from(chosen.len()).unwrap_or(i32::MAX))
        .bind(total)
        .bind(now)
        .fetch_one(&mut *tx)
        .await;
        let batch_id = match inserted {
            Ok(id) => id,
            // The other server's batch was stored between the check above and here: the index refused this one.
            Err(sqlx::Error::Database(error)) if error.is_unique_violation() => {
                return Ok(Reserved::Busy);
            }
            Err(error) => return Err(error.into()),
        };
        let mut made = Vec::with_capacity(chosen.len());
        for request in chosen {
            let id: i64 = sqlx::query_scalar(
                "INSERT INTO score_requests (batch_id, job_id, candidate_mark, posting_mark, instruction_version, \
                 reserved_nano, created_at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id",
            )
            .bind(batch_id)
            .bind(request.job_id)
            .bind(request.candidate_mark.clone())
            .bind(request.posting_mark.clone())
            .bind(i32::try_from(request.instruction_version).unwrap_or(i32::MAX))
            .bind(nano(request.reserved_nano))
            .bind(now)
            .fetch_one(&mut *tx)
            .await?;
            made.push((id, request.job_id));
        }
        tx.commit().await?;
        Ok(Reserved::Batch {
            batch_id,
            requests: made,
        })
    }

    /// The batch that is open, or None.
    pub async fn open_score_batch(&self) -> Result<Option<OpenBatch>, Error> {
        let row = sqlx::query(
            "SELECT b.id, b.api_id, b.sent_at_ms, t.now - b.created_at_ms AS age_ms, \
             t.now - b.sent_at_ms AS sent_age_ms FROM score_batches b, \
             (SELECT floor(extract(epoch from clock_timestamp()) * 1000)::bigint AS now) t \
             WHERE b.state IN ('sending', 'sent')",
        )
        .fetch_optional(&self.pool)
        .await?;
        let Some(row) = row else {
            return Ok(None);
        };
        let id: i64 = row.try_get("id")?;
        let requests = sqlx::query(
            "SELECT r.id, r.job_id, j.account_id, r.candidate_mark, r.posting_mark, r.instruction_version \
             FROM score_requests r JOIN jobs j ON j.id = r.job_id WHERE r.batch_id = $1 \
             AND j.account_id IS NOT NULL ORDER BY r.id",
        )
        .bind(id)
        .fetch_all(&self.pool)
        .await?
        .iter()
        .map(|row| {
            Ok(OpenRequest {
                id: row.try_get("id")?,
                job_id: row.try_get("job_id")?,
                account_id: row.try_get("account_id")?,
                candidate_mark: row.try_get("candidate_mark")?,
                posting_mark: row.try_get("posting_mark")?,
                instruction_version: u32::try_from(row.try_get::<i32, _>("instruction_version")?)
                    .unwrap_or(0),
            })
        })
        .collect::<Result<Vec<_>, sqlx::Error>>()?;
        Ok(Some(OpenBatch {
            id,
            api_id: row.try_get("api_id")?,
            age_ms: row.try_get("age_ms")?,
            sent_age_ms: row.try_get("sent_age_ms")?,
            sent_at_ms: row.try_get("sent_at_ms")?,
            requests,
        }))
    }

    /// Records that the API took the batch. False when the batch is no longer waiting for that answer.
    pub async fn score_batch_sent(&self, batch_id: i64, api_id: &str) -> Result<bool, Error> {
        let sent = sqlx::query(
            "UPDATE score_batches SET state = 'sent', api_id = $2, \
             sent_at_ms = floor(extract(epoch from clock_timestamp()) * 1000)::bigint \
             WHERE id = $1 AND state = 'sending'",
        )
        .bind(batch_id)
        .bind(api_id.to_string())
        .execute(&self.pool)
        .await?;
        Ok(sent.rows_affected() == 1)
    }

    /// The API answered that it created no batch: the reservation goes back to its day, and the requests go, so they
    /// count as no try.
    pub async fn score_batch_refused(&self, batch_id: i64) -> Result<bool, Error> {
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query(
            "UPDATE score_batches SET state = 'refused', spent_nano = 0, \
             ended_at_ms = floor(extract(epoch from clock_timestamp()) * 1000)::bigint \
             WHERE id = $1 AND state = 'sending' RETURNING day::text AS day, reserved_nano",
        )
        .bind(batch_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(row) = row else {
            return Ok(false);
        };
        sqlx::query(
            "UPDATE score_days SET committed_nano = greatest(committed_nano - $2, 0), is_full = FALSE \
             WHERE day = $1::date",
        )
        .bind(row.try_get::<String, _>("day")?)
        .bind(row.try_get::<i64, _>("reserved_nano")?)
        .execute(&mut *tx)
        .await?;
        sqlx::query("DELETE FROM score_requests WHERE batch_id = $1")
            .bind(batch_id)
            .execute(&mut *tx)
            .await?;
        tx.commit().await?;
        Ok(true)
    }

    /// Gives up on a batch whose fate is not known. Its whole reservation stays spent.
    pub async fn score_batch_lost(&self, batch_id: i64) -> Result<bool, Error> {
        let mut tx = self.pool.begin().await?;
        let lost = sqlx::query(
            "UPDATE score_batches SET state = 'lost', spent_nano = reserved_nano, \
             ended_at_ms = floor(extract(epoch from clock_timestamp()) * 1000)::bigint \
             WHERE id = $1 AND state IN ('sending', 'sent')",
        )
        .bind(batch_id)
        .execute(&mut *tx)
        .await?;
        if lost.rows_affected() == 0 {
            return Ok(false);
        }
        sqlx::query(
            "UPDATE score_requests SET outcome = 'not_run', spent_nano = reserved_nano, \
             finished_at_ms = floor(extract(epoch from clock_timestamp()) * 1000)::bigint WHERE batch_id = $1",
        )
        .bind(batch_id)
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(true)
    }

    /// Writes the results of an ended batch and puts the real cost in place of its reservation. A request with no result
    /// did not run and costs its reservation. A batch that is settled already stays as it is, and the result is None.
    /// A result for a request that is gone, because its job was removed, counts toward the cost only.
    pub async fn settle_scores(
        &self,
        batch_id: i64,
        results: &[ScoreResult],
    ) -> Result<Option<Settled>, Error> {
        let mut tx = self.pool.begin().await?;
        let batch = sqlx::query(
            "SELECT day::text AS day, request_count, reserved_nano FROM score_batches \
             WHERE id = $1 AND state = 'sent' FOR UPDATE",
        )
        .bind(batch_id)
        .fetch_optional(&mut *tx)
        .await?;
        let Some(batch) = batch else {
            return Ok(None);
        };
        let day: String = batch.try_get("day")?;
        let count: i32 = batch.try_get("request_count")?;
        let reserved: i64 = batch.try_get("reserved_nano")?;
        let now: i64 = sqlx::query_scalar(NOW_MS).fetch_one(&mut *tx).await?;
        let rows: Vec<(i64, i64)> =
            sqlx::query_as("SELECT id, reserved_nano FROM score_requests WHERE batch_id = $1")
                .bind(batch_id)
                .fetch_all(&mut *tx)
                .await?;
        let mut spent: i64 = 0;
        for &(id, request_reserved) in &rows {
            let result = results.iter().find(|result| result.request_id == id);
            let cost = result
                .and_then(|result| result.spent_nano)
                .map_or(request_reserved, nano);
            spent = spent.saturating_add(cost);
            let outcome = result.map_or(RequestOutcome::NotRun, |result| result.outcome);
            let checked = result
                .and_then(|result| result.checked.as_ref())
                .filter(|_| outcome == RequestOutcome::Scored);
            sqlx::query(
                "UPDATE score_requests SET outcome = $2, spent_nano = $3, score_tenths = $4, fits = $5, gaps = $6, \
                 concern = $7, finished_at_ms = $8 WHERE id = $1",
            )
            .bind(id)
            .bind(outcome.as_str())
            .bind(cost)
            .bind(checked.map(|c| c.score_tenths))
            .bind(checked.map(|c| c.fits.clone()).unwrap_or_default())
            .bind(checked.map(|c| c.gaps.clone()).unwrap_or_default())
            .bind(checked.map(|c| c.concern.as_str()))
            .bind(now)
            .execute(&mut *tx)
            .await?;
        }
        // Requests whose job was removed are gone, but the API ran them.
        let gone = usize::try_from(count)
            .unwrap_or(0)
            .saturating_sub(rows.len());
        if gone > 0 {
            let known: Vec<u64> = results
                .iter()
                .filter(|result| rows.iter().all(|&(id, _)| id != result.request_id))
                .filter_map(|result| result.spent_nano)
                .collect();
            let held: i64 = rows.iter().map(|&(_, reserved)| reserved).sum();
            spent = spent.saturating_add(if known.len() == gone {
                nano(known.iter().sum())
            } else {
                reserved.saturating_sub(held).max(0)
            });
        }
        sqlx::query("UPDATE score_batches SET state = 'ended', spent_nano = $2, ended_at_ms = $3 WHERE id = $1")
            .bind(batch_id)
            .bind(spent)
            .bind(now)
            .execute(&mut *tx)
            .await?;
        let over_reservation = spent > reserved;
        // A cost above the reservation closes the day. A day never passes the limit, whatever is added.
        sqlx::query(
            "UPDATE score_days SET committed_nano = CASE WHEN $4 THEN $5 \
             ELSE least(greatest(committed_nano - $2 + $3, 0), $5) END, is_full = $4 WHERE day = $1::date",
        )
        .bind(day)
        .bind(reserved)
        .bind(spent)
        .bind(over_reservation)
        .bind(nano(DAILY_LIMIT_NANO))
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Some(Settled { over_reservation }))
    }

    /// Marks these requests of the account's jobs to be scored again. The caller names the requests it read, so one
    /// made since then is left: a request is marked only while it is its job's latest and has a result. A request of
    /// another account's job is left.
    pub async fn request_score_refresh(
        &self,
        account_id: i64,
        requests: &[i64],
    ) -> Result<(), Error> {
        sqlx::query(
            "UPDATE score_requests q SET refresh = TRUE FROM jobs j WHERE q.id = ANY($2) AND j.id = q.job_id \
             AND j.account_id = $1 AND q.outcome IS NOT NULL \
             AND q.id = (SELECT max(r.id) FROM score_requests r WHERE r.job_id = q.job_id)",
        )
        .bind(account_id)
        .bind(requests.to_vec())
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// Today's spending. `at_ms` stands in for the database's clock in tests.
    pub async fn score_day(&self, at_ms: Option<i64>) -> Result<ScoreDay, Error> {
        let mut tx = self.pool.begin().await?;
        let (day, next_ms) = day_of(&mut tx, at_ms).await?;
        let row: Option<(i64, bool)> =
            sqlx::query_as("SELECT committed_nano, is_full FROM score_days WHERE day = $1::date")
                .bind(day)
                .fetch_optional(&mut *tx)
                .await?;
        tx.commit().await?;
        let (committed, is_full) = row.unwrap_or((0, false));
        Ok(ScoreDay {
            committed_nano: u64::try_from(committed).unwrap_or(0),
            is_full,
            next_ms,
        })
    }
}

/// An amount as the database holds it. One too large to hold stays too large for any day.
fn nano(amount: u64) -> i64 {
    i64::try_from(amount).unwrap_or(i64::MAX)
}

pub(crate) async fn day_of(
    tx: &mut Transaction<'_, Postgres>,
    at_ms: Option<i64>,
) -> Result<(String, i64), Error> {
    let row = sqlx::query(DAY).bind(at_ms).fetch_one(&mut **tx).await?;
    Ok((row.try_get("day")?, row.try_get("next_ms")?))
}

fn score_job(row: &PgRow, posting_mark: String) -> Result<ScoreJob, Error> {
    let last = match row.try_get::<Option<i64>, _>("last_id")? {
        None => None,
        Some(id) => {
            let outcome: Option<String> = row.try_get("last_outcome")?;
            Some(StoredRequest {
                id,
                outcome: outcome.map(|name| match name.as_str() {
                    "scored" => RequestOutcome::Scored,
                    "failed" => RequestOutcome::Failed,
                    _ => RequestOutcome::NotRun,
                }),
                refresh: row.try_get("last_refresh")?,
                candidate_mark: row.try_get("last_candidate_mark")?,
                posting_mark: row.try_get("last_posting_mark")?,
            })
        }
    };
    let score = match row.try_get::<Option<i16>, _>("score_tenths")? {
        None => None,
        Some(score_tenths) => {
            let concern: String = row.try_get("concern")?;
            Some(StoredScore {
                checked: Checked {
                    score_tenths,
                    fits: row.try_get("fits")?,
                    gaps: row.try_get("gaps")?,
                    concern: Concern::from_name(&concern).unwrap_or(Concern::None),
                },
                candidate_mark: row.try_get("score_candidate_mark")?,
                posting_mark: row.try_get("score_posting_mark")?,
                at_ms: row.try_get::<Option<i64>, _>("scored_at_ms")?.unwrap_or(0),
            })
        }
    };
    let salary = Salary {
        min: row.try_get("salary_min")?,
        max: row.try_get("salary_max")?,
        currency: row.try_get("salary_currency")?,
    };
    let has_salary = salary.min.is_some() || salary.max.is_some() || salary.currency.is_some();
    Ok(ScoreJob {
        job_id: row.try_get("id")?,
        title: row.try_get("title")?,
        company: row.try_get("company")?,
        location: row.try_get("location")?,
        salary: has_salary.then_some(salary),
        description: row.try_get("description")?,
        has_description: row.try_get("has_description")?,
        posting_mark,
        eligible: row.try_get("eligible")?,
        last,
        tries: u32::try_from(row.try_get::<i64, _>("tries")?).unwrap_or(u32::MAX),
        score,
    })
}
