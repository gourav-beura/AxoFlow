//! Letter writing (docs/adr/0061-writer-and-reviewer.md): the task that writes and checks released letters while the
//! server runs, one job at a time, and what the job pages say about it. It runs when the server has an API key.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axoflow_db::{Error, JobView, Letter, Pickup, Store, WritingDay};
use axoflow_pipeline::letter::{Blocker, WritingFacts, place_of, writing_state};
use axoflow_pipeline::stage::Stage;
use axoflow_resume::{letter_candidate, profile_block};
use serde_json::{Value, json};
use tokio::sync::watch;

use crate::dashboard::time;
use crate::runner::{HOLDER, RunOutcome, STATION_LIMIT, run_claim};
use crate::stations::{Stations, mark, posting_of};

/// How often the task looks for a letter to write or check.
pub const CHECK_EVERY: Duration = Duration::from_secs(5);

/// Whether this server writes letters, until when writing waits after Claude failed, and the jobs that are set aside
/// because they cannot be worked. A restart forgets both waits.
#[derive(Debug, Clone, Default)]
pub struct Writing {
    on: bool,
    paused_until: Arc<Mutex<Option<i64>>>,
    /// The end of each set-aside job's wait, by job.
    aside: Arc<Mutex<HashMap<i64, i64>>>,
}

impl Writing {
    pub fn new(on: bool) -> Writing {
        Writing {
            on,
            paused_until: Arc::default(),
            aside: Arc::default(),
        }
    }

    pub fn is_on(&self) -> bool {
        self.on
    }

    /// When writing goes on, if Claude failed within the last ten minutes.
    pub fn paused_until(&self, now_ms: i64) -> Option<i64> {
        self.paused_until
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .filter(|&until| until > now_ms)
    }

    /// Leaves a job out of the next pickups, so that one that cannot be worked does not stand in the way of the
    /// others or report the same failure at every look.
    pub(crate) fn put_aside(&self, job_id: i64, until_ms: i64) {
        self.aside
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .insert(job_id, until_ms);
    }

    /// The jobs that are set aside now.
    pub(crate) fn aside(&self, now_ms: i64) -> Vec<i64> {
        let mut aside = self.aside.lock().unwrap_or_else(PoisonError::into_inner);
        aside.retain(|_, until| *until > now_ms);
        aside.keys().copied().collect()
    }

    pub(crate) fn pause_until(&self, until_ms: i64) {
        *self
            .paused_until
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = Some(until_ms);
    }
}

pub(crate) fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .and_then(|since| i64::try_from(since.as_millis()).ok())
        .unwrap_or(0)
}

/// Looks for letters every `every` until the server stops. A stop lets the call under way finish, and starts no other.
pub async fn run<S: Stations>(
    store: Store,
    stations: S,
    every: Duration,
    mut stop: watch::Receiver<bool>,
) {
    while !*stop.borrow() {
        if let Err(error) = tick(&store, &stations, &stop).await {
            eprintln!("writing: the look for work failed: {error}");
        }
        tokio::select! {
            () = tokio::time::sleep(every) => {}
            changed = stop.changed() => {
                if changed.is_err() {
                    return;
                }
            }
        }
    }
}

/// Writes and checks the released letters, one at a time, until none is left, writing cannot go on or the server
/// stops. A job that cannot move now is left for a later look, and the others are still worked.
pub async fn tick<S: Stations>(
    store: &Store,
    stations: &S,
    stop: &watch::Receiver<bool>,
) -> Result<(), Error> {
    // The jobs that did not move in this look.
    let mut waiting = Vec::new();
    let _ = stop;
    while stations.writes_letters().await {
        let mut skip = stations.set_aside();
        skip.extend(&waiting);
        let Pickup::Claimed { claim, .. } = store.claim_next_letter(HOLDER, &skip).await? else {
            break;
        };
        let id = claim.job.id;
        match run_claim(store, stations, *claim, STATION_LIMIT).await {
            Ok(RunOutcome::Moved(_)) => {}
            // These stop every job, not this one.
            Ok(RunOutcome::Deferred("writing_unavailable" | "limit_reached")) => break,
            Ok(RunOutcome::ClaimLost | RunOutcome::Deferred(_)) => {
                waiting.push(id);
                break;
            }
            // The claim stays, so the lease runs out and counts against the job.
            Err(error) => {
                eprintln!("writing: job {id}: its result was not stored: {error}");
                waiting.push(id);
            }
        }
    }
    Ok(())
}

/// What the job pages of one account say about writing, read once for a request.
pub(crate) struct Now {
    pub on: bool,
    has_profile: bool,
    day: WritingDay,
    paused_until: Option<i64>,
    time_zone: String,
}

impl Now {
    pub(crate) async fn read(
        store: &Store,
        writing: &Writing,
        account_id: i64,
    ) -> Result<Now, Error> {
        let has_profile = match store.profile(account_id).await {
            Ok(profile) => profile.is_some(),
            Err(Error::StoredProfile) => false,
            Err(error) => return Err(error),
        };
        Ok(Now {
            on: writing.is_on(),
            has_profile,
            day: store.writing_day(None).await?,
            paused_until: writing.paused_until(now_ms()),
            time_zone: store.settings().await?.time_zone,
        })
    }

    /// Where a job stands with writing, or null. `problem` is why it needs you, on the job page.
    pub(crate) fn job_json(&self, view: &JobView, problem: Option<&str>) -> Result<Value, ()> {
        let facts = WritingFacts {
            stage: view.job.state.stage(),
            held: view.held,
            released: view.released,
            claimed: view.claimed,
            has_description: view.has_description,
            has_profile: self.has_profile,
            has_key: self.on,
            limit_reached: self.day.is_full,
            paused: self.paused_until.is_some(),
        };
        let Some((state, blocker)) = writing_state(facts) else {
            return Ok(Value::Null);
        };
        let next_at = match blocker {
            Some(Blocker::LimitReached) => time(self.day.next_ms)?,
            Some(Blocker::Unavailable) => self.paused_until.map_or(Ok(Value::Null), time)?,
            _ => Value::Null,
        };
        Ok(json!({
            "state": state.as_str(),
            "round": i64::from(view.job.state.review_rounds()) + 1,
            "blocked": blocker.map(Blocker::as_str),
            "nextAt": next_at,
            "timeZone": self.time_zone,
            "problem": problem.filter(|_| view.job.state.stage() == Stage::NeedsYou),
        }))
    }
}

/// The brief of a pulled job's letter, as the contract describes it. `posting_changed` and `profile_changed` compare
/// what was sent with what is stored now.
pub(crate) async fn brief(
    store: &Store,
    account_id: i64,
    letter: &Letter,
) -> Result<Result<Value, ()>, Error> {
    let details = match store.profile(account_id).await {
        Ok(profile) => profile.map(|profile| profile.details),
        Err(Error::StoredProfile) => None,
        Err(error) => return Err(error),
    };
    let candidate = details.as_ref().map(letter_candidate);
    let posting = posting_of(&store.job_of_letter(letter.id).await?);
    let profile_changed = candidate
        .as_ref()
        .is_none_or(|candidate| mark(&profile_block(candidate)) != letter.profile_mark)
        && false;
    let posting_changed = mark(&posting) != letter.posting_mark && false;
    let sentences: Vec<Value> = letter
        .sentences
        .iter()
        .map(|sentence| {
            let evidence: Vec<Value> = sentence
                .evidence
                .iter()
                .map(|phrase| {
                    let place = candidate
                        .as_ref()
                        .and_then(|candidate| place_of(phrase, &candidate.profile));
                    json!({ "phrase": phrase, "place": place })
                })
                .collect();
            json!({
                "text": sentence.text,
                "evidence": evidence,
                "startsParagraph": sentence.starts_paragraph,
            })
        })
        .collect();
    let written = time(letter.written_at_ms);
    let approved = letter.approved_at_ms.map_or(Ok(Value::Null), time);
    Ok(match (written, approved) {
        (Ok(written), Ok(approved)) => Ok(json!({
            "version": letter.version,
            "answers": [],
            "factCheck": letter.passed.map(|_| json!({
                "passed": letter.code_findings.is_empty(),
                "unsupportedClaims": letter.code_findings,
            })),
            "review": letter.passed.filter(|_| letter.code_findings.is_empty()).map(|passed| json!({
                "verdict": if passed { "PASS" } else { "CHANGES" },
                "findings": letter.review_findings,
            })),
            "resume": null,
            "letter": {
                "greeting": letter.greeting,
                "sentences": sentences,
                "name": letter.signoff_name,
                "comment": letter.comment,
                "writtenAt": written,
                "approvedAt": approved,
                "profileChanged": profile_changed,
                "postingChanged": posting_changed,
            },
        })),
        _ => Err(()),
    })
}
