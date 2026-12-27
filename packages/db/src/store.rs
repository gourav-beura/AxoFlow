use axoflow_pipeline::stage::{Action, Actor, Change, Stage, Step, decide, open};
use axoflow_pipeline::url_key;
use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions, PgSslMode};
use sqlx::{Postgres, Row, Transaction};
use std::net::IpAddr;
use std::str::FromStr;
use std::sync::Arc;
use std::time::Duration;

use crate::account::ACCOUNTS_LOCK;
use crate::error::{Error, InvalidJob};
use crate::job::{Job, MAX_URL_BYTES, Posting, checked_reason, date_ms};
use crate::row::{SELECT_JOB, bind_state, job_from_row};
use crate::scores::PostingMarks;

/// The migrations in `migrations/`, embedded in the crate. Postgres checks each applied one by its checksum.
pub static MIGRATOR: sqlx::migrate::Migrator = sqlx::migrate!("./migrations");

/// Connections the store keeps open. Two adds or two moves can run at once.
const POOL_SIZE: u32 = 8;

/// How long a connection is waited for before the store reports `Error::Connect`.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);

/// The database clock in epoch milliseconds, so every change is timed by one clock.
pub(crate) const NOW_MS: &str =
    "SELECT floor(extract(epoch from clock_timestamp()) * 1000)::bigint";

/// A job to add: its posting, the two flags the rules need, and the first change's who and why.
#[derive(Debug, Clone)]
pub struct NewJob {
    pub posting: Posting,
    pub guided: bool,
    pub sent_by_you: bool,
    pub by: Actor,
    pub reason: String,
}

/// Stores jobs. Each move is decided by the stage rules and written with its history row in one transaction.
#[derive(Debug, Clone)]
pub struct Store {
    pub(crate) pool: PgPool,
    /// Posting marks already computed, shared by every clone (`scores.rs`).
    pub(crate) marks: Arc<PostingMarks>,
}

/// The row of a new posting: its 14 columns, in the order `insert_posting` binds them.
const INSERT_POSTING: &str = "INSERT INTO postings (platform, source, requisition_id, company, title, url, url_key, \
    location, description, posted_at_ms, salary_min, salary_max, salary_currency, company_name) VALUES ($1, $2, $3, $4, \
    $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) ON CONFLICT DO NOTHING RETURNING id";

/// The row of a new job: its posting and owner, then the reason and the state (the order of `bind_state`).
const INSERT_JOB: &str = "INSERT INTO jobs (posting_id, account_id, reason, stage, guided, sent_by_you, \
    left_for_needs_you, left_for_saved, left_for_skipped, maybe_submitted, review_rounds, stopped_by, overruled, \
    approved, entered_at_ms) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) \
    ON CONFLICT DO NOTHING RETURNING id";

/// The one statement that writes a job's stage. Its values come from the core's change, bound after the ID.
const UPDATE_STAGE: &str = "UPDATE jobs SET reason = $2, stage = $3, guided = $4, sent_by_you = $5, \
    left_for_needs_you = $6, left_for_saved = $7, left_for_skipped = $8, maybe_submitted = $9, review_rounds = $10, \
    stopped_by = $11, overruled = $12, approved = $13, entered_at_ms = $14, updated_at = clock_timestamp() WHERE id = $1";

const INSERT_HISTORY: &str = "INSERT INTO job_history (job_id, at_ms, from_stage, to_stage, action, who, reason) \
    VALUES ($1, $2, $3, $4, $5, $6, $7)";

const FIND_BY_KEY: &str = "SELECT id FROM postings WHERE url_key = $1";

const FIND_BY_REQUISITION: &str = "SELECT id FROM postings WHERE platform = $1 AND lower(company) = lower($2) \
    AND requisition_id = $3";

const FIND_JOB: &str =
    "SELECT id FROM jobs WHERE posting_id = $1 AND account_id IS NOT DISTINCT FROM $2";

/// The job row, locked until the transaction ends. The posting is read with it and is not locked.
pub(crate) const SELECT_JOB_FOR_UPDATE: &str = "SELECT j.id, p.platform, p.source, p.requisition_id, p.company, \
    p.company_name, p.title, p.url, p.url_key, p.location, p.description, p.posted_at_ms, p.salary_min, p.salary_max, \
    p.salary_currency, j.reason, j.stage, j.guided, j.sent_by_you, j.left_for_needs_you, j.left_for_saved, \
    j.left_for_skipped, j.maybe_submitted, j.review_rounds, j.stopped_by, j.overruled, j.approved, j.entered_at_ms \
    FROM jobs j JOIN postings p ON p.id = j.posting_id WHERE j.id = $1 FOR UPDATE OF j";

impl Store {
    /// Connects to the database at `url`. A URL that does not parse, or a server that cannot be reached, is
    /// `Error::Connect` with no detail, so the password never reaches a message.
    pub async fn connect(url: &str) -> Result<Store, Error> {
        let options = Store::connect_options(url)?;
        Store::connect_with(options).await
    }

    /// The options for `url`, which must be `postgres://user:password@address:port/database` with an IP address for the
    /// host and no query or fragment. The URL is read by sqlx's parser, the one that connects, and the shape it must
    /// have is checked against the same text, so the two cannot read it differently. The address dialled is the host
    /// the options name, so `PGHOSTADDR` cannot change it.
    ///
    /// sqlx reads the `PG*` variables for anything the options do not hold. The URL gives the host, port, user,
    /// password and database, so the variables that still reach the connection are the TLS files (`PGSSLROOTCERT`,
    /// `PGSSLCERT`, `PGSSLKEY`, which matter only with a TLS feature this crate does not enable). Two settings are
    /// set here, so the environment cannot change them: the TLS mode and the application name. Session options
    /// (`PGOPTIONS`) cannot come from a URL, so they are refused.
    pub fn connect_options(url: &str) -> Result<PgConnectOptions, Error> {
        let (ip, port) = shape_of(url).ok_or(Error::Connect)?;
        let options = PgConnectOptions::from_str(url).map_err(|_| Error::Connect)?;
        let parsed_ip = options
            .get_host()
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<IpAddr>();
        if parsed_ip != Ok(ip) || options.get_port() != port || options.get_socket().is_some() {
            return Err(Error::Connect);
        }
        if options.get_options().is_some() {
            return Err(Error::Connect);
        }
        Ok(options
            .hostaddr(ip)
            .ssl_mode(PgSslMode::Prefer)
            .application_name("axoflow"))
    }

    /// Connects with options the caller built.
    pub async fn connect_with(options: PgConnectOptions) -> Result<Store, Error> {
        let pool = PgPoolOptions::new()
            .max_connections(POOL_SIZE)
            .acquire_timeout(CONNECT_TIMEOUT)
            .connect_with(options)
            .await
            .map_err(|_| Error::Connect)?;
        Ok(Store {
            pool,
            marks: Arc::default(),
        })
    }

    /// Applies the migrations that have not run. Running them again changes nothing.
    pub async fn migrate(&self) -> Result<(), Error> {
        MIGRATOR.run(&self.pool).await.map_err(Error::Migration)
    }

    /// Adds a job for the first account, or with no owner when no account exists yet. Returns the new job, or the one
    /// already on record when that account has a job for the posting: its posting key, or its platform, company and
    /// requisition ID, matches one. A match adds no row and changes no stage. A posting that another account has is
    /// reused.
    pub async fn add(&self, new: NewJob) -> Result<Job, Error> {
        Ok(self.add_and_report(new).await?.0)
    }

    /// As `add`, and also says whether the job is new (true) or was already on record (false).
    pub async fn add_and_report(&self, new: NewJob) -> Result<(Job, bool), Error> {
        let posting = new.posting.checked().map_err(Error::InvalidJob)?;
        let key = posting_key(&posting.url).map_err(Error::InvalidJob)?;
        let reason = checked_reason(&new.reason).map_err(Error::InvalidJob)?;
        let mut tx = self.pool.begin().await?;
        // Shared with every other add and held against a sign-up, so the first account cannot be made between the
        // read of the owner and the insert, which would leave the job with no owner.
        sqlx::query("SELECT pg_advisory_xact_lock_shared($1)")
            .bind(ACCOUNTS_LOCK)
            .execute(&mut *tx)
            .await?;
        let owner: Option<i64> = sqlx::query_scalar("SELECT id FROM accounts WHERE is_first")
            .fetch_optional(&mut *tx)
            .await?;
        let now = db_now(&mut tx).await?;
        let change = open(new.guided, new.sent_by_you, now, new.by, reason);
        let posting_id = match insert_posting(&mut tx, &posting, &key).await? {
            Some(id) => id,
            None => existing_posting(&mut tx, &key, &posting).await?,
        };
        let inserted = insert_job(&mut tx, posting_id, owner, &change).await?;
        let (id, created) = match inserted {
            Some(id) => {
                insert_history(&mut tx, id, &change).await?;
                (id, true)
            }
            None => {
                let id = sqlx::query_scalar(FIND_JOB)
                    .bind(posting_id)
                    .bind(owner)
                    .fetch_one(&mut *tx)
                    .await?;
                (id, false)
            }
        };
        let job = read_job(&mut tx, id).await?;
        tx.commit().await?;
        Ok((job, created))
    }

    /// Reads one job by its ID.
    pub async fn job(&self, id: i64) -> Result<Job, Error> {
        let row = sqlx::query(SELECT_JOB)
            .bind(id)
            .fetch_optional(&self.pool)
            .await?
            .ok_or(Error::NotFound { id })?;
        job_from_row(&row)
    }

    /// Applies one of your actions, or a station's, to a job. The row is locked while the rules decide, so two actions
    /// at once run one after the other, each on the stage the one before it left. A refused action writes nothing.
    ///
    /// Your accepted action ends any claim on the job and sets its expiry count back to 0. A station's action is
    /// refused while the job is claimed, because the claim holder reports through `report`. `start submitting` is
    /// refused here always: it needs a claim and goes through `start_submitting`. Any move into `submitting` or `waiting_code`
    /// is refused here too, because only the claim holder's report makes it.
    pub async fn act(&self, id: i64, action: &Action) -> Result<Job, Error> {
        if action.step() == Step::StartSubmitting {
            return Err(Error::StartNeedsClaim { id });
        }
        let reason = checked_reason(action.reason()).map_err(Error::InvalidJob)?;
        let action = &Action::new(action.step(), action.by().clone(), reason);
        let mut tx = self.pool.begin().await?;
        let row = sqlx::query(SELECT_JOB_FOR_UPDATE)
            .bind(id)
            .fetch_optional(&mut *tx)
            .await?
            .ok_or(Error::NotFound { id })?;
        let job = job_from_row(&row)?;
        let claimed = claimed_by(&mut tx, id).await?;
        let yours = matches!(action.by(), Actor::You);
        if claimed.is_some() && !yours {
            return Err(Error::AlreadyClaimed { id });
        }
        let now = db_now(&mut tx).await?;
        let change =
            decide(&job.state, action, now).map_err(|refusal| Error::Refused { id, refusal })?;
        // Nothing moves into a submit stage here: `CodeFound` would leave the job in `submitting` with no claim, and
        // `CodeNeeded` would move a claimed submit to `waiting_code` and end its claim, so no lease would ever end the
        // job. Only `start_submitting`, and the claim holder's report, move a job into a submit stage.
        if matches!(change.to(), Stage::Submitting | Stage::WaitingCode) {
            return Err(Error::SubmitStageNeedsClaim {
                id,
                stage: change.to(),
            });
        }
        update_job(&mut tx, id, &change).await?;
        insert_history(&mut tx, id, &change).await?;
        if yours {
            end_claim(&mut tx, id, true).await?;
        }
        let updated = read_job(&mut tx, id).await?;
        tx.commit().await?;
        Ok(updated)
    }
}

/// The address and port that `url` names, when it has the strict shape `connect_options` requires: a `postgres` or
/// `postgresql` scheme, a user and a password, an IP address (IPv6 in brackets), a port, and a database named with
/// ASCII letters, digits, `_` or `-`. A `?`, `#`, white space or control character anywhere refuses it: sqlx's parser
/// ends the address at `?` or `#` and drops some white space, so it could read such a URL differently. The authority ends at the first `/` and the user information at the last `@` before it, as a URL
/// parser reads them. Anything else is None, so an ambiguous URL is refused rather than read two ways.
fn shape_of(url: &str) -> Option<(IpAddr, u16)> {
    let rest = url
        .strip_prefix("postgres://")
        .or_else(|| url.strip_prefix("postgresql://"))?;
    if rest.contains(|c: char| c == '?' || c == '#' || c.is_whitespace() || c.is_control()) {
        return None;
    }
    let (authority, database) = rest.split_once('/')?;
    let plain = |c: char| c.is_ascii_alphanumeric() || c == '_' || c == '-';
    if database.is_empty() || !database.chars().all(plain) {
        return None;
    }
    let (userinfo, hostport) = authority.rsplit_once('@')?;
    let (user, password) = userinfo.split_once(':')?;
    if user.is_empty() || password.is_empty() {
        return None;
    }
    let (host, port) = match hostport.strip_prefix('[') {
        Some(bracketed) => {
            let (host, tail) = bracketed.split_once(']')?;
            (host, tail.strip_prefix(':')?)
        }
        None => hostport.rsplit_once(':')?,
    };
    Some((host.parse::<IpAddr>().ok()?, port.parse::<u16>().ok()?))
}

/// The posting key, checked against what the unique index and the text type can hold. A key that is too long, or
/// that holds a NUL (a percent-encoded `%00` decodes to one), is an invalid job, not a database fault.
pub(crate) fn posting_key(url: &str) -> Result<String, InvalidJob> {
    let key = url_key(url);
    if key.len() > MAX_URL_BYTES || key.contains('\0') {
        return Err(InvalidJob {
            field: "url",
            reason: "gives a posting key that is longer than 2048 bytes or holds a NUL",
        });
    }
    Ok(key)
}

/// The claim holder of a job, or None when no loop holds it. The row is locked until the transaction ends.
pub(crate) async fn claimed_by(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
) -> Result<Option<String>, Error> {
    let row = sqlx::query("SELECT claimed_by FROM job_work WHERE job_id = $1 FOR UPDATE")
        .bind(id)
        .fetch_one(&mut **tx)
        .await?;
    Ok(row.try_get("claimed_by")?)
}

/// Ends the claim on a job. `reset_expiries` also sets its expiry count back to 0, which only your accepted action does.
pub(crate) async fn end_claim(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    reset_expiries: bool,
) -> Result<(), Error> {
    sqlx::query(
        "UPDATE job_work SET claimed_by = NULL, lease_until = NULL, expiries = CASE WHEN $2 THEN 0 ELSE expiries END \
         WHERE job_id = $1",
    )
    .bind(id)
    .bind(reset_expiries)
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub(crate) async fn db_now(tx: &mut Transaction<'_, Postgres>) -> Result<i64, Error> {
    Ok(sqlx::query_scalar::<_, i64>(NOW_MS)
        .fetch_one(&mut **tx)
        .await?)
}

/// Inserts a posting. Returns its ID, or None when a unique key already holds it.
pub(crate) async fn insert_posting(
    tx: &mut Transaction<'_, Postgres>,
    posting: &Posting,
    key: &str,
) -> Result<Option<i64>, Error> {
    let salary = posting.salary.as_ref();
    Ok(sqlx::query_scalar(INSERT_POSTING)
        .bind(posting.platform.clone())
        .bind(posting.source.clone())
        .bind(posting.requisition_id.clone())
        .bind(posting.company.clone())
        .bind(posting.title.clone())
        .bind(posting.url.clone())
        .bind(key.to_string())
        .bind(posting.location.clone())
        .bind(posting.description.clone())
        .bind(date_ms(posting.posted_at))
        .bind(salary.and_then(|salary| salary.min))
        .bind(salary.and_then(|salary| salary.max))
        .bind(salary.and_then(|salary| salary.currency.clone()))
        .bind(posting.company_name.clone())
        .fetch_optional(&mut **tx)
        .await?)
}

/// Inserts the row of a new job. Returns its ID, or None when the account already has a job for the posting.
pub(crate) async fn insert_job(
    tx: &mut Transaction<'_, Postgres>,
    posting_id: i64,
    account_id: Option<i64>,
    change: &Change,
) -> Result<Option<i64>, Error> {
    let query = sqlx::query(INSERT_JOB).bind(posting_id).bind(account_id);
    let query = bind_state(query, change.state(), change.reason());
    Ok(query
        .fetch_optional(&mut **tx)
        .await?
        .map(|row| row.get::<i64, _>("id")))
}

/// The ID of the stored posting that a posting matches: the posting key first, then the platform, company and
/// requisition ID.
pub(crate) async fn existing_posting(
    tx: &mut Transaction<'_, Postgres>,
    key: &str,
    posting: &Posting,
) -> Result<i64, Error> {
    if let Some(id) = sqlx::query_scalar::<_, i64>(FIND_BY_KEY)
        .bind(key.to_string())
        .fetch_optional(&mut **tx)
        .await?
    {
        return Ok(id);
    }
    if let (Some(company), Some(requisition)) = (&posting.company, &posting.requisition_id) {
        let found = sqlx::query_scalar::<_, i64>(FIND_BY_REQUISITION)
            .bind(posting.platform.clone())
            .bind(company.clone())
            .bind(requisition.clone())
            .fetch_optional(&mut **tx)
            .await?;
        if let Some(id) = found {
            return Ok(id);
        }
    }
    Err(Error::Database(sqlx::Error::RowNotFound))
}

/// Writes the stage state of a change. The only statement that updates a stage.
pub(crate) async fn update_job(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    change: &Change,
) -> Result<(), Error> {
    update_job_keeping(tx, id, change, change.reason()).await
}

/// As `update_job`, with the reason the job's row keeps. The apply queue's moves leave the match reason as it is, and
/// their own words go to the history only.
pub(crate) async fn update_job_keeping(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    change: &Change,
    reason: &str,
) -> Result<(), Error> {
    let query = sqlx::query(UPDATE_STAGE).bind(id);
    let query = bind_state(query, change.state(), reason);
    query.execute(&mut **tx).await?;
    Ok(())
}

pub(crate) async fn insert_history(
    tx: &mut Transaction<'_, Postgres>,
    id: i64,
    change: &Change,
) -> Result<(), Error> {
    sqlx::query(INSERT_HISTORY)
        .bind(id)
        .bind(change.at())
        .bind(change.from().map(|stage| stage.as_str()))
        .bind(change.to().as_str())
        .bind(change.action_name())
        .bind(change.by().as_str().to_string())
        .bind(change.reason().to_string())
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub(crate) async fn read_job(tx: &mut Transaction<'_, Postgres>, id: i64) -> Result<Job, Error> {
    let row = sqlx::query(SELECT_JOB)
        .bind(id)
        .fetch_optional(&mut **tx)
        .await?
        .ok_or(Error::NotFound { id })?;
    job_from_row(&row)
}
