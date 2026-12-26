//! Match scoring (docs/adr/0058-match-scores.md): the task that runs beside the pull, and what an account's scores are
//! now, which the dashboard reads too. It runs when the server has an API key and pulls jobs.
//!
//! One batch is open at a time. A tick either looks after the open batch or makes the next one: it reserves the batch's
//! highest possible cost in the database first, and only then calls the API. A call that may have created a batch is
//! never made again for the same reservation. Nothing here moves a job's stage, releases a held job or sends anything
//! but the request itself.
//!
//! Log lines hold counts, database IDs, the API's request ID and the kind of failure, and no text of a person or a job.

use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axoflow_db::{Error, NewScoreRequest, OpenBatch, Reserved, ScoreJob, ScoreResult, Store};
use axoflow_langfuse::Account;
use axoflow_pipeline::model_call::{ModelCall, batch_cost_nanodollars};
use axoflow_pipeline::profile::Details;
use axoflow_pipeline::scoring::{
    BATCH_MAX, Candidate, Facts, Marks, PostingFacts, RequestOutcome, Standing, Turn, allowed,
    ceiling_nanodollars, check_answer, posting_block, standing,
};
use axoflow_reporting::{Fault, Reporter};
use axoflow_resume::{
    BatchError, BatchState, ClaudeScorer, SCORE_INSTRUCTION_VERSION, SCORE_MODEL, ScoreAnswer,
    ScoreLine, ScoreRequest, candidate_block, custom_id, request_bytes, scored_call, scored_output,
    sent_candidate,
};
use sha2::{Digest, Sha256};
use tokio::sync::watch;

use crate::tracing::Tracer;

/// How often the task looks for work.
pub const CHECK_EVERY: Duration = Duration::from_secs(60);

/// How long after the API refused or could not be reached no batch is made.
const PAUSE_MS: i64 = 60 * 60 * 1000;

/// A batch with no API ID this long after it was reserved is lost: the server stopped during the create call.
const SENDING_LIMIT_MS: i64 = 5 * 60 * 1000;

/// A batch that has not given its results this long after it was sent is lost. The API ends a batch within 24 hours.
const SENT_LIMIT_MS: i64 = 48 * 60 * 60 * 1000;

/// The calls to the model service that the task makes. Tests fake it.
pub trait Scorer: Send + Sync + 'static {
    /// A free call that fails when the key is bad or the service is down.
    fn check(&self) -> impl Future<Output = Result<(), BatchError>> + Send;
    /// Creates one batch in one try, and returns its ID.
    fn create(
        &self,
        requests: &[ScoreRequest],
    ) -> impl Future<Output = Result<String, BatchError>> + Send;
    fn state(&self, batch: &str) -> impl Future<Output = Result<BatchState, BatchError>> + Send;
    fn results(
        &self,
        batch: &str,
    ) -> impl Future<Output = Result<Vec<ScoreLine>, BatchError>> + Send;
}

impl Scorer for ClaudeScorer {
    async fn check(&self) -> Result<(), BatchError> {
        ClaudeScorer::check(self).await
    }

    async fn create(&self, requests: &[ScoreRequest]) -> Result<String, BatchError> {
        ClaudeScorer::create(self, requests).await
    }

    async fn state(&self, batch: &str) -> Result<BatchState, BatchError> {
        ClaudeScorer::state(self, batch).await
    }

    async fn results(&self, batch: &str) -> Result<Vec<ScoreLine>, BatchError> {
        ClaudeScorer::results(self, batch).await
    }
}

/// Whether this server scores jobs, and until when it waits after the service failed. The dashboard reads what the task
/// writes; a restart forgets the wait, and the task's next look sets it again.
#[derive(Debug, Clone, Default)]
pub struct Scoring {
    on: bool,
    paused_until: Arc<Mutex<Option<i64>>>,
}

impl Scoring {
    pub fn new(on: bool) -> Scoring {
        Scoring {
            on,
            paused_until: Arc::default(),
        }
    }

    pub fn is_on(&self) -> bool {
        self.on
    }

    /// When the next batch may be made, if the service failed within the last hour.
    pub fn paused_until(&self, now_ms: i64) -> Option<i64> {
        self.paused_until
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .filter(|&until| until > now_ms)
    }

    fn pause(&self, until_ms: Option<i64>) {
        *self
            .paused_until
            .lock()
            .unwrap_or_else(PoisonError::into_inner) = until_ms;
    }
}

/// The digest that stands for the candidate in the database, so no profile text is stored twice. It is taken before any
/// text is replaced, so a change to a name, a contact detail or a link, which are not sent, changes nothing.
fn mark(block: &str) -> String {
    Sha256::digest(block.as_bytes())
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

/// What may be sent about one account now.
#[derive(Debug, Clone)]
pub struct AccountCandidate {
    pub details: Details,
    /// What may be sent, before any text is replaced or cut: what an answer is checked against.
    pub saved: Candidate,
    /// The candidate block that is sent.
    pub block: String,
    pub mark: String,
}

/// The account's candidate block, or None without a saved profile. A profile or answers the rules refuse give None too,
/// and only the account's ID is logged.
pub async fn candidate_of(
    store: &Store,
    account_id: i64,
) -> Result<Option<AccountCandidate>, Error> {
    let read = async {
        let Some(profile) = store.profile(account_id).await? else {
            return Ok(None);
        };
        let answers = store.answers(account_id).await?;
        Ok::<_, Error>(Some((profile.details, answers)))
    };
    match read.await {
        Ok(Some((details, answers))) => {
            let replies = || answers.iter().map(|answer| (&answer.key, &answer.reply));
            let block = candidate_block(&sent_candidate(&details, replies()));
            let saved = allowed(&details, replies());
            let mark = mark(&candidate_block(&saved));
            Ok(Some(AccountCandidate {
                details,
                saved,
                block,
                mark,
            }))
        }
        Ok(None) => Ok(None),
        Err(Error::StoredAnswers | Error::StoredProfile) => {
            eprintln!(
                "scoring: left out account {account_id}: its stored answers or profile are not ones the rules accept"
            );
            Ok(None)
        }
        Err(error) => Err(error),
    }
}

/// Where one job's score stands for a candidate.
pub fn standing_of(job: &ScoreJob, candidate: Option<&AccountCandidate>) -> Standing {
    standing(Facts {
        eligible: job.eligible,
        candidate: candidate.map(|c| c.mark.as_str()),
        posting: &job.posting_mark,
        last: job.last.as_ref().map(|last| last.as_last()),
        tries: job.tries,
        scored: job.score.as_ref().map(|score| Marks {
            candidate: &score.candidate_mark,
            posting: &score.posting_mark,
        }),
    })
}

/// Runs a look every `every` until the server stops. A look that fails on the database is tried again at the next one.
/// A stop lets the look under way, and so a create call, finish.
pub async fn run<S: Scorer>(
    store: Store,
    scorer: S,
    scoring: Scoring,
    tracer: Tracer,
    reporter: Reporter,
    every: Duration,
    mut stop: watch::Receiver<bool>,
) {
    let task = Task {
        store,
        scorer,
        scoring,
        tracer,
        reporter,
    };
    while !*stop.borrow() {
        task.tick().await;
        tokio::select! {
            () = tokio::time::sleep(every) => {}
            // Also ends when the sender is gone, which only a stopping server does.
            () = stopping(&mut stop) => break,
        }
    }
}

async fn stopping(stop: &mut watch::Receiver<bool>) {
    let _ = stop.wait_for(|stopping| *stopping).await;
}

/// A job that waits for a batch, with what is sent of its account.
type Waiting = (Arc<AccountCandidate>, ScoreJob);
/// One account's waiting jobs of one turn, newest posting first.
type Queue = std::collections::VecDeque<Waiting>;

/// What the task works with.
#[derive(Debug)]
pub struct Task<S> {
    pub store: Store,
    pub scorer: S,
    pub scoring: Scoring,
    pub tracer: Tracer,
    pub reporter: Reporter,
}

impl<S: Scorer> Task<S> {
    /// One look: after the open batch, or the next batch when none is open.
    pub async fn tick(&self) {
        let looked = async {
            if let Some(batch) = self.store.open_score_batch().await?
                && !self.look_after(batch).await?
            {
                return Ok::<(), Error>(());
            }
            self.send_next().await
        };
        if let Err(error) = looked.await {
            eprintln!("scoring: stopped, and will be tried again: {error}");
            self.reporter.error(Fault::JobScoring);
        }
    }

    /// Reports a failure of the service or a batch, with its kind and the API's request ID only.
    fn report(&self, kind: &str, error: Option<&BatchError>) {
        match error.and_then(BatchError::request_id) {
            Some(id) => eprintln!("scoring: {kind} (request {})", id.escape_debug()),
            None => eprintln!("scoring: {kind}"),
        }
        self.reporter.error(Fault::JobScoring);
    }

    async fn pause(&self) -> Result<(), Error> {
        let now = self.store.now_ms().await?;
        self.scoring.pause(Some(now + PAUSE_MS));
        Ok(())
    }

    async fn lose(&self, batch: i64, why: &str, error: Option<&BatchError>) -> Result<(), Error> {
        if self.store.score_batch_lost(batch).await? {
            self.report(why, error);
        }
        Ok(())
    }

    /// Looks after the open batch. True when it is closed, so the next one may be made.
    async fn look_after(&self, batch: OpenBatch) -> Result<bool, Error> {
        let Some(api_id) = batch.api_id.clone() else {
            // Another server, or this one before it restarted, may still be in its create call.
            if batch.age_ms < SENDING_LIMIT_MS {
                return Ok(false);
            }
            self.lose(
                batch.id,
                "a batch was never confirmed and is counted as spent",
                None,
            )
            .await?;
            return Ok(true);
        };
        let overdue = batch.sent_age_ms.is_some_and(|age| age >= SENT_LIMIT_MS);
        let lines = match self.scorer.state(&api_id).await {
            Ok(BatchState::Ended) => self.scorer.results(&api_id).await.map(Some),
            Ok(BatchState::Running) => Ok(None),
            Err(error) => Err(error),
        };
        match lines {
            Ok(Some(lines)) => {
                self.settle(&batch, lines).await?;
                Ok(true)
            }
            Ok(None) if !overdue => Ok(false),
            Ok(None) => {
                self.lose(
                    batch.id,
                    "a batch did not end and is counted as spent",
                    None,
                )
                .await?;
                Ok(true)
            }
            Err(error @ BatchError::Gone(_)) => {
                self.lose(batch.id, "the API does not know a batch", Some(&error))
                    .await?;
                Ok(true)
            }
            Err(error) if overdue => {
                self.lose(
                    batch.id,
                    "a batch gave no results and is counted as spent",
                    Some(&error),
                )
                .await?;
                Ok(true)
            }
            Err(error) => {
                self.report("a batch could not be read", Some(&error));
                Ok(false)
            }
        }
    }

    /// Checks each result against what is stored now, writes it with its real cost, and then records each one.
    async fn settle(&self, batch: &OpenBatch, lines: Vec<ScoreLine>) -> Result<(), Error> {
        let mut candidates: HashMap<i64, Option<AccountCandidate>> = HashMap::new();
        let mut results = Vec::new();
        let mut records: Vec<(i64, ModelCall)> = Vec::new();
        for line in lines {
            let Some(id) = line
                .custom_id
                .strip_prefix("score-")
                .and_then(|id| id.parse::<i64>().ok())
            else {
                continue;
            };
            let request = batch
                .requests
                .iter()
                .find(|r| r.id == id && custom_id(r.id) == line.custom_id);
            let (reported, failure, model, tokens) = match line.answer {
                ScoreAnswer::Answered {
                    reported,
                    failure,
                    model,
                    tokens,
                } => (reported, failure, model, tokens),
                ScoreAnswer::NotRun => {
                    results.push(ScoreResult {
                        request_id: id,
                        spent_nano: Some(0),
                        outcome: RequestOutcome::NotRun,
                        checked: None,
                    });
                    continue;
                }
                // A kind of result this build does not know may be billed.
                ScoreAnswer::Unknown => {
                    results.push(ScoreResult {
                        request_id: id,
                        spent_nano: None,
                        outcome: RequestOutcome::NotRun,
                        checked: None,
                    });
                    continue;
                }
            };
            let spent_nano = tokens.and_then(|tokens| batch_cost_nanodollars(&model, tokens));
            let Some(request) = request else {
                // Its job was removed: only the cost is kept.
                results.push(ScoreResult {
                    request_id: id,
                    spent_nano,
                    outcome: RequestOutcome::Failed,
                    checked: None,
                });
                continue;
            };
            if let std::collections::hash_map::Entry::Vacant(entry) =
                candidates.entry(request.account_id)
            {
                entry.insert(candidate_of(&self.store, request.account_id).await?);
            }
            let candidate = candidates.get(&request.account_id).and_then(Option::as_ref);
            let job = self
                .store
                .score_jobs(request.account_id, Some(request.job_id), true)
                .await?
                .into_iter()
                .next();
            let checked = match (reported, &job) {
                (Some(reported), Some(job)) => {
                    let changed = candidate.map(|c| c.mark.as_str())
                        != Some(request.candidate_mark.as_str())
                        || job.posting_mark != request.posting_mark;
                    let posting: Vec<&str> = [&job.title, &job.company, &job.description]
                        .into_iter()
                        .filter_map(|text| text.as_deref())
                        .collect();
                    check_answer(reported, candidate.map(|c| &c.saved), &posting, changed)
                }
                _ => None,
            };
            let outcome = if checked.is_some() {
                RequestOutcome::Scored
            } else {
                RequestOutcome::Failed
            };
            let output = checked
                .as_ref()
                .zip(candidate)
                .and_then(|(checked, c)| scored_output(checked, &c.details));
            let sizes = (
                candidate.map_or(0, |c| c.block.len()),
                job.as_ref().map_or(0, |job| block_of(job).len()),
            );
            let failure =
                failure.or_else(|| checked.is_none().then_some("the answer cannot be used"));
            records.push((
                request.account_id,
                scored_call(
                    request.job_id,
                    request.instruction_version,
                    sizes.0,
                    sizes.1,
                    model,
                    tokens,
                    output,
                    failure,
                ),
            ));
            results.push(ScoreResult {
                request_id: id,
                spent_nano,
                outcome,
                checked,
            });
        }
        let Some(settled) = self.store.settle_scores(batch.id, &results).await? else {
            return Ok(());
        };
        eprintln!(
            "scoring: batch {} ended with {} results",
            batch.id,
            results.len()
        );
        if settled.over_reservation {
            self.report(
                "a batch cost more than was reserved, and the day is closed",
                None,
            );
        }
        // After the write, so a batch is recorded once however often its results are read.
        let start = batch
            .sent_at_ms
            .and_then(|ms| u64::try_from(ms).ok())
            .map_or_else(SystemTime::now, |ms| UNIX_EPOCH + Duration::from_millis(ms));
        let duration = SystemTime::now().duration_since(start).unwrap_or_default();
        for (account_id, call) in records {
            let account = self
                .store
                .account_email(account_id)
                .await?
                .map(|email| Account {
                    user_id: email,
                    session_id: None,
                });
            self.tracer.send(call, account, start, duration);
        }
        Ok(())
    }

    /// The jobs to send, in order: jobs with no score before updates; within each, accounts take turns, and each
    /// account's newest posting comes first.
    async fn next_jobs(&self) -> Result<Vec<Waiting>, Error> {
        let mut queues: [Vec<Queue>; 2] = Default::default();
        for account_id in self.store.candidates().await? {
            let Some(candidate) = candidate_of(&self.store, account_id).await? else {
                continue;
            };
            let candidate = Arc::new(candidate);
            let mut mine: [Queue; 2] = Default::default();
            for job in self.store.score_jobs(account_id, None, true).await? {
                let turn = standing_of(&job, Some(&candidate)).send;
                let queue = match turn {
                    Some(Turn::New) => &mut mine[0],
                    Some(Turn::Update) => &mut mine[1],
                    None => continue,
                };
                if queue.len() < BATCH_MAX {
                    queue.push_back((Arc::clone(&candidate), job));
                }
            }
            for (all, mine) in queues.iter_mut().zip(mine) {
                all.push(mine);
            }
        }
        let mut chosen = Vec::new();
        for mut accounts in queues {
            while chosen.len() < BATCH_MAX && accounts.iter().any(|queue| !queue.is_empty()) {
                for queue in &mut accounts {
                    if chosen.len() < BATCH_MAX
                        && let Some(next) = queue.pop_front()
                    {
                        chosen.push(next);
                    }
                }
            }
        }
        Ok(chosen)
    }

    async fn send_next(&self) -> Result<(), Error> {
        let now = self.store.now_ms().await?;
        if self.scoring.paused_until(now).is_some() {
            return Ok(());
        }
        let jobs = self.next_jobs().await?;
        if jobs.is_empty() {
            return Ok(());
        }
        // Before any money is reserved, so a bad key or an outage reserves none.
        if let Err(error) = self.scorer.check().await {
            self.pause().await?;
            self.report("the API refused or could not be reached", Some(&error));
            return Ok(());
        }
        let mut wanted = Vec::new();
        let mut blocks = HashMap::new();
        for (candidate, job) in jobs {
            let posting = block_of(&job);
            let Some(ceiling) = request_bytes(&candidate.block, &posting)
                .and_then(|bytes| ceiling_nanodollars(SCORE_MODEL, bytes))
            else {
                continue;
            };
            wanted.push(NewScoreRequest {
                job_id: job.job_id,
                last_request: job.last.as_ref().map(|last| last.id),
                candidate_mark: candidate.mark.clone(),
                posting_mark: job.posting_mark.clone(),
                instruction_version: SCORE_INSTRUCTION_VERSION,
                reserved_nano: ceiling,
            });
            blocks.insert(job.job_id, (candidate, posting));
        }
        let (batch_id, made) = match self.store.reserve_scores(&wanted, None).await? {
            Reserved::Batch { batch_id, requests } => (batch_id, requests),
            Reserved::Busy | Reserved::NoRoom | Reserved::Nothing => return Ok(()),
        };
        let requests: Vec<ScoreRequest> = made
            .iter()
            .filter_map(|&(id, job_id)| {
                blocks
                    .get(&job_id)
                    .map(|(candidate, posting)| ScoreRequest {
                        custom_id: custom_id(id),
                        candidate_block: candidate.block.clone(),
                        posting_block: posting.clone(),
                    })
            })
            .collect();
        match self.scorer.create(&requests).await {
            Ok(api_id) => {
                self.scoring.pause(None);
                self.store.score_batch_sent(batch_id, &api_id).await?;
                eprintln!(
                    "scoring: sent batch {batch_id} with {} jobs",
                    requests.len()
                );
            }
            Err(error @ (BatchError::Refused(_) | BatchError::Gone(_))) => {
                self.store.score_batch_refused(batch_id).await?;
                self.pause().await?;
                self.report("the API refused a batch", Some(&error));
            }
            Err(error @ BatchError::Unclear(_)) => {
                self.pause().await?;
                self.lose(
                    batch_id,
                    "a batch was not confirmed and is counted as spent",
                    Some(&error),
                )
                .await?;
            }
        }
        Ok(())
    }
}

/// The posting block of a job.
fn block_of(job: &ScoreJob) -> String {
    posting_block(PostingFacts {
        title: job.title.as_deref(),
        company: job.company.as_deref(),
        location: job.location.as_deref(),
        salary: job.salary.as_ref(),
        description: job.description.as_deref().unwrap_or_default(),
    })
}
