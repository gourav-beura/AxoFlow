//! What a pull of the company boards keeps (docs/adr/0051-job-ingest.md): the due times, the pulls, the last try of
//! each board, the matching postings and each candidate's job for them. The rules that decide a match are in the core,
//! and the app calls them; this module stores what they said. Every time is given by the caller or read from the
//! database clock, in epoch milliseconds.

use std::collections::{BTreeSet, HashMap};

use axoflow_pipeline::stage::{Actor, open};
use axoflow_pipeline::url_key;
use sqlx::{Postgres, Row, Transaction};

use crate::error::Error;
use crate::job::{Posting, checked_reason, date_ms};
use crate::store::{
    NOW_MS, Store, existing_posting, insert_history, insert_job, insert_posting, posting_key,
};

/// The name the history of a pulled job carries.
const INGEST: &str = "ingest";

/// The last daily time that has come and the next one, at 6 AM, 12 PM and 6 PM in the set time zone. Postgres works
/// them out, so a change to or from daylight saving time moves them with the clock on the wall.
const PULL_TIMES: &str = "WITH clock AS (\
    SELECT time_zone, to_timestamp($1::double precision / 1000.0) AS now FROM settings WHERE id = 1), \
    slots AS (\
    SELECT clock.now, (date_trunc('day', clock.now AT TIME ZONE clock.time_zone) \
        + make_interval(days => days.day, hours => hours.hour)) AT TIME ZONE clock.time_zone AS at \
    FROM clock, generate_series(-1, 1) AS days(day), (VALUES (6), (12), (18)) AS hours(hour)) \
    SELECT floor(extract(epoch from max(at) FILTER (WHERE at <= now)) * 1000)::bigint AS due, \
        floor(extract(epoch from min(at) FILTER (WHERE at > now)) * 1000)::bigint AS next FROM slots";

/// The accounts that have saved job titles.
const CANDIDATES: &str = "SELECT account_id FROM application_answers \
    WHERE account_id IS NOT NULL AND question = 'target_titles' AND state = 'answered' ORDER BY account_id";

/// A digest of the answers of an account that decide a match: the ones `axoflow_pipeline::matching::wanted` reads,
/// which takes them only when they are answered. It changes when one of them is added, changed or removed, and not
/// with any other answer. The profile is not in it: its skills word the reason of a match and never decide one.
const ANSWERS_MARK: &str = "SELECT md5(COALESCE(jsonb_agg(jsonb_build_array(question, country, answer) \
    ORDER BY question, country)::text, '')) FROM application_answers WHERE account_id = $1 AND state = 'answered' \
    AND question IN ('target_titles', 'target_locations', 'excluded_title_words', 'excluded_locations', \
    'excluded_companies', 'sponsorship_now', 'sponsorship_future')";

/// A posting the pull has seen before takes what its board says now. A read with no description keeps the saved one,
/// because a read of its details can fail. One that you added by hand keeps what it holds.
const UPDATE_SEEN: &str = "UPDATE postings SET board = $2, \
    title = CASE WHEN source = $3 THEN $4 ELSE title END, \
    location = CASE WHEN source = $3 THEN $5 ELSE location END, \
    description = CASE WHEN source = $3 THEN COALESCE($6, description) ELSE description END, \
    posted_at_ms = CASE WHEN source = $3 THEN COALESCE(posted_at_ms, $7) ELSE posted_at_ms END, \
    company_name = CASE WHEN source = $3 THEN COALESCE($8, company_name) ELSE company_name END \
    WHERE id = $1";

/// A posting found again by its company and requisition ID takes the link its board lists now, so "Open posting" goes
/// to a page that is there. One that you added by hand keeps its link, and a link that another posting has is left.
const MOVE_LINK: &str = "UPDATE postings SET url = $2, url_key = $3 WHERE id = $1 AND source = $4 AND url_key <> $3 \
    AND NOT EXISTS (SELECT 1 FROM postings other WHERE other.url_key = $3)";

/// A posting that no board lists any more becomes the posting of another company's board that lists its link: it takes
/// that board's company, requisition ID, date and sent name (none when it sends none), so the page names the company
/// whose board shows it. Nothing changes when that company already has a posting with the requisition ID.
const TAKE_OVER: &str = "UPDATE postings p SET company = $2, requisition_id = $3, posted_at_ms = $4, company_name = $5 \
    WHERE p.id = $1 AND p.board IS NULL AND NOT EXISTS (SELECT 1 FROM postings other WHERE other.id <> p.id \
    AND other.platform = p.platform AND lower(other.company) = lower($2) AND other.requisition_id = $3)";

/// Sets whether an account's pulled jobs for these postings show. A job that was not pulled is never changed.
const SET_LISTED: &str = "UPDATE job_work w SET listed = $3 FROM jobs j WHERE w.job_id = j.id AND w.held \
    AND w.listed <> $3 AND j.account_id = $1 AND j.posting_id = ANY($2)";

/// Hides the pulled jobs of a board's postings that a full read no longer holds.
const DELIST_GONE: &str = "UPDATE job_work w SET listed = false FROM jobs j, postings p WHERE w.job_id = j.id \
    AND p.id = j.posting_id AND w.held AND w.listed AND p.board = $1 AND NOT (p.id = ANY($2))";

/// A posting that a full read of its board no longer holds has no board, so another board that lists its link can
/// take it.
const RELEASE_GONE: &str =
    "UPDATE postings SET board = NULL WHERE board = $1 AND NOT (id = ANY($2))";

/// The last daily time that has come, and the next one.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PullTimes {
    pub due_ms: i64,
    pub next_ms: i64,
}

/// A pull that is to run: a new one, or one that a restart or a fault left unfinished.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct StartedPull {
    pub id: i64,
    pub scheduled_at_ms: i64,
}

/// How the last try of a board ended.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BoardResult {
    /// Read in full.
    Read,
    /// Read, and it listed nothing.
    Empty,
    /// Read, and the list stopped at the reader's page limit.
    CutShort,
    NotFound,
    RateLimited,
    Timeout,
    Unreachable,
    Unexpected,
    Failed,
}

impl BoardResult {
    const ALL: [BoardResult; 9] = [
        BoardResult::Read,
        BoardResult::Empty,
        BoardResult::CutShort,
        BoardResult::NotFound,
        BoardResult::RateLimited,
        BoardResult::Timeout,
        BoardResult::Unreachable,
        BoardResult::Unexpected,
        BoardResult::Failed,
    ];

    /// The name stored in the database.
    pub fn as_str(self) -> &'static str {
        match self {
            BoardResult::Read => "read",
            BoardResult::Empty => "empty",
            BoardResult::CutShort => "cut_short",
            BoardResult::NotFound => "not_found",
            BoardResult::RateLimited => "rate_limited",
            BoardResult::Timeout => "timeout",
            BoardResult::Unreachable => "unreachable",
            BoardResult::Unexpected => "unexpected",
            BoardResult::Failed => "failed",
        }
    }

    /// Whether the board answered with its list, so it counts as read.
    pub fn was_read(self) -> bool {
        matches!(
            self,
            BoardResult::Read | BoardResult::Empty | BoardResult::CutShort
        )
    }
}

/// The last try of one board.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardTry {
    pub platform: String,
    pub board: String,
    pub tried_at_ms: i64,
    pub result: BoardResult,
}

/// One posting of a read, and the candidates it matches, each with the reason.
#[derive(Debug, Clone)]
pub struct SeenPosting {
    pub posting: Posting,
    pub matches: Vec<(i64, String)>,
}

/// The title matches of one board that the rules left out for one candidate.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LeftOut {
    pub account_id: i64,
    pub by_location: i32,
    pub by_other: i32,
}

/// One board's read, ready to save.
#[derive(Debug, Clone)]
pub struct BoardSave {
    pub platform: String,
    pub board: String,
    /// When the read began. It is the time of the try, so a read that began before a scheduled time and is saved after
    /// it is a try of the earlier pull, and the later pull reads the board again.
    pub tried_at_ms: i64,
    pub result: BoardResult,
    pub postings: Vec<SeenPosting>,
    /// The candidates the postings were judged for.
    pub candidates: Vec<i64>,
    pub left_out: Vec<LeftOut>,
}

/// What one board's save did.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct SavedCounts {
    pub postings_saved: i32,
    pub jobs_added: i32,
    /// Postings that match nobody and are not on record.
    pub unmatched: i32,
    /// Postings that cannot be saved as they are.
    pub refused: i32,
}

/// What the dashboard says about the pull, for one account.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PullStatus {
    pub titles_saved: bool,
    /// Whether the pull that runs, or the last one that finished, began with this account and with the answers it has
    /// now that decide a match. False for an account whose titles were saved after that pull began, also when the pull
    /// went on after a restart, and for one that changed such an answer since: no search has used them on every board.
    pub searched: bool,
    /// Boards read and boards in all, of the pull that runs.
    pub running: Option<(i32, i32)>,
    /// When the last pull finished, its boards read and its boards in all.
    pub last_finished: Option<(i64, i32, i32)>,
    pub left_out_by_location: i32,
    pub left_out_by_other: i32,
    pub next_ms: i64,
}

impl Store {
    /// The database clock in epoch milliseconds.
    pub async fn now_ms(&self) -> Result<i64, Error> {
        Ok(sqlx::query_scalar(NOW_MS).fetch_one(&self.pool).await?)
    }

    /// The daily pull times around `at_ms`.
    pub async fn pull_times(&self, at_ms: i64) -> Result<PullTimes, Error> {
        let row = sqlx::query(PULL_TIMES)
            .bind(at_ms)
            .fetch_one(&self.pool)
            .await?;
        Ok(PullTimes {
            due_ms: row.try_get("due")?,
            next_ms: row.try_get("next")?,
        })
    }

    /// The accounts that have saved job titles.
    pub async fn candidates(&self) -> Result<Vec<i64>, Error> {
        Ok(sqlx::query_scalar(CANDIDATES).fetch_all(&self.pool).await?)
    }

    /// Starts the pull of the time `due_ms`, or takes up the one that was left unfinished. None when it has finished.
    /// A pull of an earlier time that is still open is closed. The candidates are recorded when the pull starts, each
    /// with the mark of its answers that decide a match. One that is taken up again records nobody: only some boards
    /// are left to read.
    pub async fn begin_pull(
        &self,
        due_ms: i64,
        now_ms: i64,
        boards: i32,
        candidates: &[i64],
    ) -> Result<Option<StartedPull>, Error> {
        let mut tx = self.pool.begin().await?;
        sqlx::query(
            "UPDATE pulls SET finished_at_ms = $2 WHERE finished_at_ms IS NULL AND scheduled_at_ms < $1",
        )
        .bind(due_ms)
        .bind(now_ms)
        .execute(&mut *tx)
        .await?;
        // A clock that has gone back asks for a time before the last pull: that one has run already.
        let later: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pulls WHERE scheduled_at_ms > $1)")
                .bind(due_ms)
                .fetch_one(&mut *tx)
                .await?;
        if later {
            tx.commit().await?;
            return Ok(None);
        }
        let taken_up: bool =
            sqlx::query_scalar("SELECT EXISTS (SELECT 1 FROM pulls WHERE scheduled_at_ms = $1)")
                .bind(due_ms)
                .fetch_one(&mut *tx)
                .await?;
        let row = sqlx::query(
            "INSERT INTO pulls (scheduled_at_ms, started_at_ms, boards) VALUES ($1, $2, $3) \
             ON CONFLICT (scheduled_at_ms) DO UPDATE SET boards = excluded.boards \
             RETURNING id, finished_at_ms",
        )
        .bind(due_ms)
        .bind(now_ms)
        .bind(boards)
        .fetch_one(&mut *tx)
        .await?;
        let id: i64 = row.try_get("id")?;
        let finished: Option<i64> = row.try_get("finished_at_ms")?;
        if !taken_up {
            for account in candidates {
                let mark: String = sqlx::query_scalar(ANSWERS_MARK)
                    .bind(*account)
                    .fetch_one(&mut *tx)
                    .await?;
                sqlx::query(
                    "INSERT INTO pull_accounts (pull_id, account_id, answers_mark) VALUES ($1, $2, $3) \
                     ON CONFLICT DO NOTHING",
                )
                .bind(id)
                .bind(*account)
                .bind(mark)
                .execute(&mut *tx)
                .await?;
            }
        }
        tx.commit().await?;
        Ok(finished.is_none().then_some(StartedPull {
            id,
            scheduled_at_ms: due_ms,
        }))
    }

    /// The last try of every board that has been tried.
    pub async fn board_tries(&self) -> Result<Vec<BoardTry>, Error> {
        let rows = sqlx::query("SELECT platform, board, tried_at_ms, result FROM feed_boards")
            .fetch_all(&self.pool)
            .await?;
        rows.iter()
            .map(|row| {
                let result: String = row.try_get("result")?;
                Ok(BoardTry {
                    platform: row.try_get("platform")?,
                    board: row.try_get("board")?,
                    tried_at_ms: row.try_get("tried_at_ms")?,
                    result: BoardResult::ALL
                        .into_iter()
                        .find(|known| known.as_str() == result)
                        .unwrap_or(BoardResult::Failed),
                })
            })
            .collect()
    }

    /// Saves one board's read, its counts and its last try, all or nothing. A board that failed saves no posting and
    /// hides no job.
    pub async fn save_board(
        &self,
        pull_id: i64,
        now_ms: i64,
        save: BoardSave,
    ) -> Result<SavedCounts, Error> {
        let mut tx = self.pool.begin().await?;
        let mut counts = SavedCounts::default();
        if save.result.was_read() {
            save_postings(&mut tx, now_ms, &save, &mut counts).await?;
        }
        sqlx::query(
            "INSERT INTO feed_boards (platform, board, tried_at_ms, result) VALUES ($1, $2, $3, $4) \
             ON CONFLICT (platform, board) DO UPDATE SET tried_at_ms = $3, result = $4",
        )
        .bind(save.platform.clone())
        .bind(save.board.clone())
        .bind(save.tried_at_ms)
        .bind(save.result.as_str())
        .execute(&mut *tx)
        .await?;
        sqlx::query(
            "UPDATE pulls SET boards_read = boards_read + $2, postings_saved = postings_saved + $3, \
             postings_unmatched = postings_unmatched + $4, postings_refused = postings_refused + $5 WHERE id = $1",
        )
        .bind(pull_id)
        .bind(i32::from(save.result.was_read()))
        .bind(counts.postings_saved)
        .bind(counts.unmatched)
        .bind(counts.refused)
        .execute(&mut *tx)
        .await?;
        for left in &save.left_out {
            sqlx::query(
                "UPDATE pull_accounts SET left_out_by_location = left_out_by_location + $3, \
                 left_out_by_other = left_out_by_other + $4 WHERE pull_id = $1 AND account_id = $2",
            )
            .bind(pull_id)
            .bind(left.account_id)
            .bind(left.by_location)
            .bind(left.by_other)
            .execute(&mut *tx)
            .await?;
        }
        tx.commit().await?;
        Ok(counts)
    }

    /// Closes a pull.
    pub async fn finish_pull(&self, pull_id: i64, now_ms: i64) -> Result<(), Error> {
        sqlx::query(
            "UPDATE pulls SET finished_at_ms = $2 WHERE id = $1 AND finished_at_ms IS NULL",
        )
        .bind(pull_id)
        .bind(now_ms)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    /// What the account is told about the pull. The left-out counts are those of the last finished pull, or of the
    /// first one while it runs, and 0 when that pull did not begin with the answers the account has now that decide a
    /// match.
    pub async fn pull_status(&self, account_id: i64) -> Result<PullStatus, Error> {
        let now = self.now_ms().await?;
        let next_ms = self.pull_times(now).await?.next_ms;
        let mut tx = self.pool.begin().await?;
        sqlx::query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY")
            .execute(&mut *tx)
            .await?;
        let titles_saved: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM application_answers WHERE account_id = $1 \
             AND question = 'target_titles' AND state = 'answered')",
        )
        .bind(account_id)
        .fetch_one(&mut *tx)
        .await?;
        let running = sqlx::query(
            "SELECT id, boards_read, boards FROM pulls WHERE finished_at_ms IS NULL \
             ORDER BY scheduled_at_ms DESC LIMIT 1",
        )
        .fetch_optional(&mut *tx)
        .await?;
        let finished = sqlx::query(
            "SELECT id, finished_at_ms, boards_read, boards FROM pulls WHERE finished_at_ms IS NOT NULL \
             ORDER BY scheduled_at_ms DESC LIMIT 1",
        )
        .fetch_optional(&mut *tx)
        .await?;
        let id_of = |row: Option<&sqlx::postgres::PgRow>| {
            row.map(|row| row.try_get::<i64, _>("id")).transpose()
        };
        let (running_id, finished_id) = (id_of(running.as_ref())?, id_of(finished.as_ref())?);
        let counted = finished_id.or(running_id);
        let mark: String = sqlx::query_scalar(ANSWERS_MARK)
            .bind(account_id)
            .fetch_one(&mut *tx)
            .await?;
        let searched: bool = sqlx::query_scalar(
            "SELECT EXISTS (SELECT 1 FROM pull_accounts WHERE account_id = $1 AND pull_id = ANY($2) \
             AND answers_mark = $3)",
        )
        .bind(account_id)
        .bind(running_id.into_iter().chain(finished_id).collect::<Vec<i64>>())
        .bind(mark.clone())
        .fetch_one(&mut *tx)
        .await?;
        let left: Option<(i32, i32)> = sqlx::query_as(
            "SELECT left_out_by_location, left_out_by_other FROM pull_accounts WHERE pull_id = $1 AND account_id = $2 \
             AND answers_mark = $3",
        )
        .bind(counted)
        .bind(account_id)
        .bind(mark)
        .fetch_optional(&mut *tx)
        .await?;
        tx.commit().await?;
        let (left_out_by_location, left_out_by_other) = left.unwrap_or_default();
        Ok(PullStatus {
            titles_saved,
            searched,
            running: running
                .map(|row| {
                    Ok::<_, sqlx::Error>((row.try_get("boards_read")?, row.try_get("boards")?))
                })
                .transpose()?,
            last_finished: finished
                .map(|row| {
                    Ok::<_, sqlx::Error>((
                        row.try_get("finished_at_ms")?,
                        row.try_get("boards_read")?,
                        row.try_get("boards")?,
                    ))
                })
                .transpose()?,
            left_out_by_location,
            left_out_by_other,
            next_ms,
        })
    }

    /// Removes the jobs whose posting has one of these links and this source, with their history, work rows and
    /// postings, and returns how many jobs went.
    pub async fn remove_jobs_of(&self, urls: &[&str], source: &str) -> Result<u64, Error> {
        let keys: Vec<String> = urls.iter().map(|url| url_key(url)).collect();
        let mut tx = self.pool.begin().await?;
        let ids: Vec<i64> = sqlx::query_scalar(
            "SELECT j.id FROM jobs j JOIN postings p ON p.id = j.posting_id \
             WHERE p.url_key = ANY($1) AND p.source = $2 FOR UPDATE OF j",
        )
        .bind(keys.clone())
        .bind(source.to_string())
        .fetch_all(&mut *tx)
        .await?;
        for statement in [
            "DELETE FROM job_history WHERE job_id = ANY($1)",
            "DELETE FROM job_work WHERE job_id = ANY($1)",
            "DELETE FROM jobs WHERE id = ANY($1)",
        ] {
            sqlx::query(statement)
                .bind(ids.clone())
                .execute(&mut *tx)
                .await?;
        }
        sqlx::query(
            "DELETE FROM postings p WHERE p.url_key = ANY($1) AND p.source = $2 \
             AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j.posting_id = p.id)",
        )
        .bind(keys)
        .bind(source.to_string())
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(ids.len() as u64)
    }
}

/// One posting of a read with its key. `checked` is None when it cannot be saved as it is.
struct Read {
    key: String,
    source: String,
    company: Option<String>,
    requisition_id: Option<String>,
    checked: Option<Posting>,
    matches: Vec<(i64, String)>,
}

/// Saves the postings of a board that was read, the jobs of the candidates they match, and what each candidate no
/// longer sees.
async fn save_postings(
    tx: &mut Transaction<'_, Postgres>,
    now_ms: i64,
    save: &BoardSave,
    counts: &mut SavedCounts,
) -> Result<(), Error> {
    let board = format!("{}/{}", save.platform, save.board);
    let reads: Vec<Read> = save
        .postings
        .iter()
        .map(|seen| {
            let checked = seen.posting.clone().checked().ok();
            let posting = checked.as_ref().unwrap_or(&seen.posting);
            let key = posting_key(&posting.url).ok();
            Read {
                source: posting.source.clone(),
                company: posting.company.clone(),
                requisition_id: posting.requisition_id.clone(),
                checked: checked.clone().filter(|_| key.is_some()),
                // A posting that cannot be saved may still be one on record, which the board still lists.
                key: key.unwrap_or_else(|| url_key(&posting.url)),
                matches: seen.matches.clone(),
            }
        })
        .collect();
    let stored = stored_postings(tx, &save.platform, &reads).await?;

    // Each stored posting of this read, with the candidates it matches.
    let mut seen: HashMap<i64, HashMap<i64, String>> = HashMap::new();
    for read in &reads {
        let requisition = read
            .company
            .as_ref()
            .zip(read.requisition_id.as_ref())
            .map(|(company, id)| (company.to_lowercase(), id.clone()));
        let by_key = stored.by_key.get(&read.key);
        // Another company's posting under this link is not this board's to change, to own or to hide.
        let mut foreign =
            by_key.is_some_and(|linked| !linked.is_listed_by(&board, &save.platform, read));
        // Unless no board lists that posting any more: then it becomes this board's, with this board's company.
        let free =
            by_key.filter(|linked| linked.board.is_none() && linked.platform == save.platform);
        if let (true, Some(linked), Some(posting)) = (foreign, free, &read.checked) {
            let taken = sqlx::query(TAKE_OVER)
                .bind(linked.id)
                .bind(posting.company.clone())
                .bind(posting.requisition_id.clone())
                .bind(date_ms(posting.posted_at))
                .bind(posting.company_name.clone())
                .execute(&mut **tx)
                .await?;
            foreign = taken.rows_affected() == 0;
        }
        if read.checked.is_none() || foreign {
            counts.refused += 1;
        }
        if foreign {
            continue;
        }
        let found = by_key.map(|linked| linked.id).or_else(|| {
            requisition
                .as_ref()
                .and_then(|pair| stored.by_requisition.get(pair).copied())
        });
        let id = match (found, &read.checked) {
            (Some(id), _) => id,
            (None, Some(posting)) if !read.matches.is_empty() => {
                match insert_posting(tx, posting, &read.key).await? {
                    Some(id) => {
                        counts.postings_saved += 1;
                        id
                    }
                    None => existing_posting(tx, &read.key, posting).await?,
                }
            }
            (None, checked) => {
                if checked.is_some() {
                    counts.unmatched += 1;
                }
                continue;
            }
        };
        match &read.checked {
            Some(posting) => {
                sqlx::query(UPDATE_SEEN)
                    .bind(id)
                    .bind(board.clone())
                    .bind(posting.source.clone())
                    .bind(posting.title.clone())
                    .bind(posting.location.clone())
                    .bind(posting.description.clone())
                    .bind(date_ms(posting.posted_at))
                    .bind(posting.company_name.clone())
                    .execute(&mut **tx)
                    .await?;
                if by_key.is_none() && found.is_some() {
                    sqlx::query(MOVE_LINK)
                        .bind(id)
                        .bind(posting.url.clone())
                        .bind(read.key.clone())
                        .bind(posting.source.clone())
                        .execute(&mut **tx)
                        .await?;
                }
            }
            None => {
                sqlx::query("UPDATE postings SET board = $2 WHERE id = $1")
                    .bind(id)
                    .bind(board.clone())
                    .execute(&mut **tx)
                    .await?;
            }
        }
        let matched = seen.entry(id).or_default();
        for (account, reason) in &read.matches {
            matched.entry(*account).or_insert_with(|| reason.clone());
        }
    }

    let actor = Actor::station(INGEST).ok_or(Error::BadSetting {
        setting: "ingest",
        reason: "is not a valid station name",
    })?;
    let ids: BTreeSet<i64> = seen.keys().copied().collect();
    for account in &save.candidates {
        let (mut shown, mut hidden) = (Vec::new(), Vec::new());
        for id in &ids {
            let Some(reason) = seen.get(id).and_then(|matched| matched.get(account)) else {
                hidden.push(*id);
                continue;
            };
            shown.push(*id);
            let reason = checked_reason(reason).map_err(Error::InvalidJob)?;
            let change = open(false, false, now_ms, actor.clone(), reason);
            if let Some(job) = insert_job(tx, *id, Some(*account), &change).await? {
                insert_history(tx, job, &change).await?;
                sqlx::query("UPDATE job_work SET held = true WHERE job_id = $1")
                    .bind(job)
                    .execute(&mut **tx)
                    .await?;
                counts.jobs_added += 1;
            }
        }
        for (postings, listed) in [(shown, true), (hidden, false)] {
            sqlx::query(SET_LISTED)
                .bind(account)
                .bind(postings)
                .bind(listed)
                .execute(&mut **tx)
                .await?;
        }
    }

    if save.result == BoardResult::Read {
        let held: Vec<i64> = ids.into_iter().collect();
        for statement in [DELIST_GONE, RELEASE_GONE] {
            sqlx::query(statement)
                .bind(board.clone())
                .bind(held.clone())
                .execute(&mut **tx)
                .await?;
        }
    }
    Ok(())
}

/// The postings on record that a read names, by key and by company and requisition ID.
struct Stored {
    by_key: HashMap<String, Linked>,
    by_requisition: HashMap<(String, String), i64>,
}

/// A posting on record that has the link of one in a read.
struct Linked {
    id: i64,
    platform: String,
    source: String,
    /// In lower case.
    company: Option<String>,
    board: Option<String>,
}

impl Linked {
    /// Whether a board's posting with this link is this posting. A link is not enough: a board can list a link that
    /// belongs to another company's posting. It is this posting when you added it by hand (it is reused, and keeps
    /// what it holds), when this board was the last to list it, or when the platform and the company are the same.
    /// A posting that no board lists any more is not this posting either, but the board can take it (`TAKE_OVER`).
    fn is_listed_by(&self, board: &str, platform: &str, read: &Read) -> bool {
        self.source != read.source
            || self.board.as_deref() == Some(board)
            || (self.platform == platform
                && self.company == read.company.as_ref().map(|name| name.to_lowercase()))
    }
}

async fn stored_postings(
    tx: &mut Transaction<'_, Postgres>,
    platform: &str,
    reads: &[Read],
) -> Result<Stored, Error> {
    let keys: Vec<String> = reads
        .iter()
        .map(|read| read.key.clone())
        .filter(|key| !key.contains('\0'))
        .collect();
    let companies: Vec<String> = reads
        .iter()
        .filter_map(|read| read.company.clone())
        .filter(|name| !name.contains('\0'))
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();
    let requisitions: Vec<String> = reads
        .iter()
        .filter_map(|read| read.requisition_id.clone())
        .filter(|id| !id.contains('\0'))
        .collect();
    let rows = sqlx::query(
        "SELECT id, url_key, platform, source, board, lower(company) AS company, requisition_id FROM postings \
         WHERE url_key = ANY($1) \
         OR (platform = $2 AND lower(company) IN (SELECT lower(name) FROM unnest($3::text[]) AS named(name)) \
         AND requisition_id = ANY($4))",
    )
    .bind(keys)
    .bind(platform.to_string())
    .bind(companies)
    .bind(requisitions)
    .fetch_all(&mut **tx)
    .await?;
    let mut stored = Stored {
        by_key: HashMap::new(),
        by_requisition: HashMap::new(),
    };
    for row in rows {
        let id: i64 = row.try_get("id")?;
        let stored_platform: String = row.try_get("platform")?;
        let company: Option<String> = row.try_get("company")?;
        let requisition: Option<String> = row.try_get("requisition_id")?;
        // A row that was read for its link alone can be of another platform, where the ID means another opening.
        let same_opening = company
            .clone()
            .zip(requisition)
            .filter(|_| stored_platform == platform);
        if let Some(pair) = same_opening {
            stored.by_requisition.insert(pair, id);
        }
        stored.by_key.insert(
            row.try_get("url_key")?,
            Linked {
                id,
                platform: stored_platform,
                source: row.try_get("source")?,
                company,
                board: row.try_get("board")?,
            },
        );
    }
    Ok(stored)
}
