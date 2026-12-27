//! The stations: the agents that do one stage's work. A station returns what it produced, and the runner turns it into
//! one move through the core's rules. The stand-ins in `stand_in` let the prepare loop run with no AI provider; a real
//! station replaces one of them without changing the runner.
//!
//! The Writer (`writer`) and Reviewer (`reviewer`) are real, and work pulled jobs you released only
//! (docs/adr/0061-writer-and-reviewer.md). `Live` hands them those jobs and every other job to the stations it wraps.

pub mod reviewer;
pub mod stand_in;
pub mod writer;

use std::future::Future;
use std::time::{Instant, SystemTime};

use axoflow_db::{CallOutcome, Error, Job, LetterReview, NewLetter, Store, WritingStation};
use axoflow_langfuse::Account;
use axoflow_pipeline::letter::{DECLINED_REASON, UNUSABLE_REASON, WRITING_PAUSE_MS};
use axoflow_pipeline::model_call::cost_nanodollars;
use axoflow_pipeline::profile::Details;
use axoflow_pipeline::scoring::{Candidate, PostingFacts, posting_block};
use axoflow_pipeline::stage::Stage;
use axoflow_reporting::{Fault, Reporter};
use axoflow_resume::{
    CallEnd, CallFailure, ClaudeLetters, LetterCall, letter_candidate, profile_block,
};
use sha2::{Digest, Sha256};

use crate::tracing::Tracer;
use crate::writing::{Writing, now_ms};

/// What a station produced for its stage.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Reply {
    /// The Scout's reply, as text. The runner reads it with `parse_scout_verdict` and decides with `screen::decide`.
    Verdict(String),
    /// The Writer wrote a draft. The reason says what was written.
    Written { reason: String },
    /// The Reviewer passed the draft.
    Passed { reason: String },
    /// The Reviewer found problems in the draft.
    Findings { reason: String },
    /// The real Writer wrote a letter.
    Letter(Box<NewLetter>),
    /// The real checks of a letter, in code or by the Reviewer.
    Checked(LetterReview),
    /// The job's letter cannot be written or checked, so the job needs you.
    Stuck {
        station: &'static str,
        reason: &'static str,
    },
    /// Nothing moves now: the claim is given back without counting against the job. The text is one fixed word.
    Deferred(&'static str),
}

/// A station that could not produce a reply. The reason is a sentence a person can read; the job is failed with it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StationError(pub String);

/// The stations, one for each stage that a loop runs. `name` is the name the history records for the stage.
pub trait Stations: Clone + Send + Sync + 'static {
    /// The name of the station that works a stage. A stand-in's name starts with `stand-in-`.
    fn name(&self, stage: Stage) -> &'static str;

    /// Does the stage's work on a claimed job.
    fn run(
        &self,
        stage: Stage,
        job: &Job,
    ) -> impl Future<Output = Result<Reply, StationError>> + Send;

    /// As `run`, with the number of the job's claim, which a station that pays for a call needs.
    fn run_claimed(
        &self,
        stage: Stage,
        job: &Job,
        _claim: i64,
    ) -> impl Future<Output = Result<Reply, StationError>> + Send {
        self.run(stage, job)
    }

    /// Whether these stations can write a letter now. A loop takes a pulled job only when they can.
    fn writes_letters(&self) -> impl Future<Output = bool> + Send {
        std::future::ready(false)
    }

    /// The pulled jobs a loop leaves out for now, because they could not be worked.
    fn set_aside(&self) -> Vec<i64> {
        Vec::new()
    }
}

/// What the Writer and Reviewer work with. Without a client, the server has no API key and writes nothing.
#[derive(Debug, Clone)]
pub struct Letters {
    pub store: Store,
    pub claude: Option<ClaudeLetters>,
    pub writing: Writing,
    pub tracer: Tracer,
    pub reporter: Reporter,
}

/// The stations of a server: the Writer and Reviewer for released pulled jobs, and `inner` for every other job.
#[derive(Debug, Clone)]
pub struct Live<S> {
    inner: S,
    letters: Letters,
}

impl<S: Stations> Live<S> {
    pub fn new(inner: S, letters: Letters) -> Live<S> {
        Live { inner, letters }
    }
}

impl<S: Stations> Stations for Live<S> {
    fn name(&self, stage: Stage) -> &'static str {
        self.inner.name(stage)
    }

    async fn run(&self, stage: Stage, job: &Job) -> Result<Reply, StationError> {
        self.inner.run(stage, job).await
    }

    async fn run_claimed(
        &self,
        stage: Stage,
        job: &Job,
        claim: i64,
    ) -> Result<Reply, StationError> {
        // A pulled job never reaches a stand-in, whatever fails.
        let work = match self.letters.store.job_work(job.id).await {
            Ok(work) => work,
            Err(error) => return Ok(self.letters.store_failed(&error)),
        };
        if !work.held {
            return self.inner.run_claimed(stage, job, claim).await;
        }
        let reply = match stage {
            Stage::Shortlisted => writer::write(&self.letters, job, claim).await,
            Stage::Drafted => reviewer::review(&self.letters, job, claim).await,
            _ => Ok(Reply::Deferred("not_in_a_queue")),
        };
        let reply = reply.unwrap_or_else(|error| self.letters.store_failed(&error));
        // Such a job would be first again at the next look.
        if matches!(reply, Reply::Deferred("no_profile" | "store_failed")) {
            self.letters
                .writing
                .put_aside(job.id, now_ms() + WRITING_PAUSE_MS);
        }
        Ok(reply)
    }

    async fn writes_letters(&self) -> bool {
        self.letters.claude.is_some()
            && self.letters.writing.paused_until(now_ms()).is_none()
            // A day with no room left writes nothing more, so no job is claimed only to be given back.
            && self
                .letters
                .store
                .writing_day(None)
                .await
                .is_ok_and(|day| !day.is_full)
    }

    fn set_aside(&self) -> Vec<i64> {
        self.letters.writing.aside(now_ms())
    }
}

/// What a letter is written from: the profile as it is sent, the posting, and a digest of each.
pub(crate) struct Sources {
    pub account_id: i64,
    pub details: Details,
    pub candidate: Candidate,
    pub profile_block: String,
    pub posting_block: String,
}

impl Sources {
    pub fn profile_mark(&self) -> String {
        mark(&self.profile_block)
    }

    pub fn posting_mark(&self) -> String {
        mark(&self.posting_block)
    }
}

/// The digest that stands for a text, so none is stored twice.
pub(crate) fn mark(text: &str) -> String {
    Sha256::digest(text.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// The posting block of a job as it is stored.
pub(crate) fn posting_of(job: &Job) -> String {
    let posting = &job.posting;
    let company = posting.shown_company();
    posting_block(PostingFacts {
        title: posting.title.as_deref(),
        company: company.as_deref(),
        location: posting.location.as_deref(),
        salary: posting.salary.as_ref(),
        description: posting.description.as_deref().unwrap_or_default(),
    })
}

/// The job's sources, or the fixed word for what is missing.
pub(crate) async fn sources(
    store: &Store,
    job: &Job,
) -> Result<Result<Sources, &'static str>, Error> {
    let Some(account_id) = store.job_owner(job.id).await? else {
        return Ok(Err("no_profile"));
    };
    let profile = match store.profile(account_id).await {
        Ok(profile) => profile,
        Err(Error::StoredProfile) => None,
        Err(error) => return Err(error),
    };
    let Some(profile) = profile else {
        return Ok(Err("no_profile"));
    };
    if job
        .posting
        .description
        .as_deref()
        .is_none_or(|text| text.trim().is_empty())
    {
        return Ok(Err("no_description"));
    }
    let candidate = letter_candidate(&profile.details);
    Ok(Ok(Sources {
        account_id,
        profile_block: profile_block(&candidate),
        posting_block: posting_of(job),
        details: profile.details,
        candidate,
    }))
}

/// One call that is to be paid for and made.
pub(crate) struct PaidCall {
    pub job_id: i64,
    pub claim: i64,
    pub account_id: i64,
    pub station: WritingStation,
    pub model: &'static str,
    pub ceiling: Option<u64>,
    pub block_bytes: Vec<usize>,
}

impl Letters {
    fn store_failed(&self, error: &Error) -> Reply {
        match error {
            Error::ClaimLost { .. } => Reply::Deferred("claim_lost"),
            _ => {
                eprintln!("writing: the store failed: {error}");
                self.reporter.error(Fault::LetterWriting);
                Reply::Deferred("store_failed")
            }
        }
    }

    /// Reserves the call's highest cost, makes it, settles what it cost and traces it. The call and its settlement run
    /// on their own task, so a claim lost during the call still records the money. `read` turns the answer into what
    /// the station needs and the text to trace, or None when the answer cannot be used. Err holds the station's reply
    /// when there is nothing to report from the answer.
    pub(crate) async fn paid<T, U>(
        &self,
        call: PaidCall,
        claude: ClaudeLetters,
        request: impl FnOnce(ClaudeLetters) -> tokio::task::JoinHandle<CallEnd<T>> + Send,
        read: impl FnOnce(T) -> Option<(U, String)> + Send + 'static,
        record: fn(LetterCall<'_>) -> axoflow_pipeline::model_call::ModelCall,
    ) -> Result<Result<U, Reply>, Error>
    where
        T: Send + 'static,
        U: Send + 'static,
    {
        if self.writing.paused_until(now_ms()).is_some() {
            return Ok(Err(Reply::Deferred("writing_unavailable")));
        }
        // A request that cannot be priced or written is never sent.
        let Some(ceiling) = call.ceiling else {
            return Ok(Err(Reply::Deferred("writing_unavailable")));
        };
        // Read before the money is reserved, so a failure here spends nothing.
        let account = self
            .store
            .account_email(call.account_id)
            .await?
            .map(|email| Account {
                user_id: email,
                session_id: None,
            });
        let Some(id) = self
            .store
            .reserve_writing(call.job_id, call.claim, call.station, ceiling, None)
            .await?
        else {
            return Ok(Err(Reply::Deferred("limit_reached")));
        };
        let store = self.store.clone();
        let tracer = self.tracer.clone();
        let job_id = call.job_id;
        let model = call.model;
        let block_bytes = call.block_bytes;
        let start = SystemTime::now();
        let clock = Instant::now();
        let answer = request(claude);
        let settled = tokio::spawn(async move {
            let end = answer.await.ok()?;
            let (result, output) = match end.result {
                Ok(value) => match read(value) {
                    Some((value, output)) => (Ok(value), Some(output)),
                    None => (Err(CallFailure::Unusable), None),
                },
                Err(failure) => (Err(failure), None),
            };
            let failure = result.as_ref().err().copied();
            let spent = match failure {
                Some(CallFailure::NotRun) => Some(0),
                Some(CallFailure::Unclear) => None,
                _ => end
                    .tokens
                    .and_then(|tokens| cost_nanodollars(model, tokens)),
            };
            let outcome = match failure {
                None => CallOutcome::Ok,
                Some(CallFailure::NotRun) => CallOutcome::Refused,
                Some(CallFailure::Unclear) => CallOutcome::Unclear,
                Some(CallFailure::Declined) => CallOutcome::Declined,
                Some(CallFailure::Unusable) => CallOutcome::Unusable,
            };
            let settled = store.settle_writing(id, spent, outcome).await;
            let traced = record(LetterCall {
                job_id,
                block_bytes: &block_bytes,
                model: end.model.as_deref(),
                tokens: end.tokens,
                request_id: end.request_id.as_deref(),
                output: output.as_deref(),
                failure,
            });
            tracer.send(traced, account, start, clock.elapsed());
            eprintln!(
                "writing: job {job_id}: call {id} ended: {}",
                failure.map_or("ok", failure_word)
            );
            Some(settled.map(|()| result))
        });
        let result = match settled.await {
            Ok(Some(result)) => result?,
            _ => {
                self.pause();
                return Ok(Err(Reply::Deferred("writing_unavailable")));
            }
        };
        let stuck = |reason| {
            Err(Reply::Stuck {
                station: station_name(call.station),
                reason,
            })
        };
        Ok(match result {
            Ok(value) => Ok(value),
            Err(CallFailure::NotRun | CallFailure::Unclear) => {
                self.pause();
                Err(Reply::Deferred("writing_unavailable"))
            }
            Err(CallFailure::Declined) => stuck(DECLINED_REASON),
            // The second answer in a row that cannot be used stops the job.
            Err(CallFailure::Unusable) => {
                if self.store.unusable_calls(job_id, call.station).await? >= 2 {
                    stuck(UNUSABLE_REASON)
                } else {
                    Err(Reply::Deferred("try_again"))
                }
            }
        })
    }

    fn pause(&self) {
        self.writing.pause_until(now_ms() + WRITING_PAUSE_MS);
        self.reporter.error(Fault::LetterWriting);
    }
}

fn failure_word(failure: CallFailure) -> &'static str {
    match failure {
        CallFailure::NotRun => "refused",
        CallFailure::Unclear => "no answer",
        CallFailure::Declined => "declined",
        CallFailure::Unusable => "unusable",
    }
}

/// The names the history records for the real stations.
pub(crate) fn station_name(station: WritingStation) -> &'static str {
    match station {
        WritingStation::Writer => "Writer",
        WritingStation::Reviewer => "Reviewer",
    }
}
