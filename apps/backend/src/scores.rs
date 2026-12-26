//! What the dashboard is told about match scores, and `POST /api/scores/refresh`, which asks for the out-of-date and
//! failed ones of the signed-in account to be scored again (docs/adr/0058-match-scores.md). Reading changes nothing.

use std::collections::HashMap;
use std::sync::Arc;

use axoflow_db::{Error, Owner, ScoreJob, Store};
use axoflow_pipeline::scoring::{ScoreState, Standing};
use axum::Extension;
use axum::extract::{Request, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::post;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::access::Access;
use crate::dashboard::time;
use crate::list_answer::Steps;
use crate::scoring::{Scoring, candidate_of, standing_of};
use crate::writes::{accept, internal};

/// The body of a refresh is `{}`.
const LIMIT: usize = 1024;

/// One job's score as the contract describes it.
#[derive(Debug, Clone)]
pub(crate) struct JobScore {
    pub state: ScoreState,
    stale: bool,
    job: ScoreJob,
}

impl JobScore {
    /// The score with one decimal, or None.
    pub(crate) fn score(&self) -> Option<f64> {
        self.job
            .score
            .as_ref()
            .map(|score| f64::from(score.checked.score_tenths) / 10.0)
    }

    /// The `match` of a job, or null.
    pub(crate) fn json(&self) -> Result<Value, ()> {
        let Some(score) = &self.job.score else {
            return Ok(Value::Null);
        };
        Ok(json!({
            "fits": score.checked.fits,
            "gaps": score.checked.gaps,
            "concern": score.checked.concern.as_str(),
            "stale": self.stale,
            "at": time(score.at_ms)?,
        }))
    }
}

/// An account's scores now.
#[derive(Debug, Default)]
pub(crate) struct AccountScores {
    pub has_profile: bool,
    pub jobs: HashMap<i64, JobScore>,
    /// Jobs in the open batch.
    sent: u64,
    /// Jobs that will be sent.
    waiting: u64,
    /// Jobs the update button would queue: out of date or failed.
    queueable: Vec<i64>,
}

impl AccountScores {
    /// For a server that scores nothing: no score will come, so no job waits for one.
    pub(crate) fn stop_waiting(&mut self) {
        for job in self.jobs.values_mut() {
            if job.state == ScoreState::Waiting {
                job.state = ScoreState::None;
            }
        }
    }
}

/// Reads the account's pulled jobs, or one of them, against what may be sent about the account now.
pub(crate) async fn read(
    store: &Store,
    account_id: i64,
    job: Option<i64>,
    steps: &mut Steps,
) -> Result<AccountScores, Error> {
    let candidate = candidate_of(store, account_id).await?;
    steps.done("candidate");
    // Without job titles the account's pulled jobs are hidden and none is sent.
    let titled = store.candidates().await?.contains(&account_id);
    steps.done("titles");
    let mut scores = AccountScores {
        has_profile: candidate.is_some(),
        ..AccountScores::default()
    };
    let found_jobs = store.score_jobs(account_id, job, false).await?;
    steps.done("scores");
    for mut found in found_jobs {
        found.eligible &= titled;
        let Standing {
            state,
            stale,
            send,
            sending,
            queueable,
        } = standing_of(&found, candidate.as_ref());
        scores.sent += u64::from(sending && found.eligible);
        scores.waiting += u64::from(send.is_some());
        if queueable && let Some(last) = &found.last {
            scores.queueable.push(last.id);
        }
        scores.jobs.insert(
            found.job_id,
            JobScore {
                state,
                stale,
                job: found,
            },
        );
    }
    Ok(scores)
}

/// Where scoring stands for one account.
#[derive(Debug, Clone, Copy)]
pub(crate) struct Summary {
    state: &'static str,
    sent: u64,
    waiting: u64,
    stale: u64,
    next_ms: Option<i64>,
}

impl Summary {
    pub(crate) fn json(&self) -> Result<Value, ()> {
        let next_at = match self.next_ms {
            Some(ms) => time(ms)?,
            None => Value::Null,
        };
        Ok(json!({
            "state": self.state,
            "sent": self.sent,
            "waiting": self.waiting,
            "stale": self.stale,
            "nextAt": next_at,
        }))
    }
}

pub(crate) async fn summary(
    store: &Store,
    scoring: &Scoring,
    scores: &AccountScores,
) -> Result<Summary, Error> {
    let (sent, waiting) = (scores.sent, scores.waiting);
    let stale = u64::try_from(scores.queueable.len()).unwrap_or(u64::MAX);
    let mut summary = Summary {
        state: "idle",
        sent,
        waiting,
        stale,
        next_ms: None,
    };
    if !scoring.is_on() {
        summary.state = "off";
    } else if !scores.has_profile {
        summary.state = "needs_profile";
    } else if sent + waiting > 0 {
        summary.state = "working";
        if let Some(until) = scoring.paused_until(store.now_ms().await?) {
            summary.state = "unavailable";
            summary.next_ms = Some(until);
        } else if sent == 0 {
            let day = store.score_day(None).await?;
            if day.is_full {
                summary.state = "limit_reached";
                summary.next_ms = Some(day.next_ms);
            }
        }
    }
    Ok(summary)
}

#[derive(Debug)]
struct Shared {
    store: Store,
    access: Arc<Access>,
}

pub(crate) fn routes(store: Store, access: Arc<Access>) -> axum::Router {
    axum::Router::new()
        .route("/api/scores/refresh", post(refresh))
        .with_state(Arc::new(Shared { store, access }))
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Refresh {}

async fn refresh(
    State(shared): State<Arc<Shared>>,
    Extension(owner): Extension<Owner>,
    request: Request,
) -> Response {
    if let Err(refused) = accept::<Refresh>(&shared.access, request, LIMIT).await {
        return refused;
    }
    let queued = async {
        let scores = read(&shared.store, owner.account_id, None, &mut Steps::start()).await?;
        shared
            .store
            .request_score_refresh(owner.account_id, &scores.queueable)
            .await
    };
    match queued.await {
        Ok(()) => StatusCode::NO_CONTENT.into_response(),
        Err(error) => {
            eprintln!("dashboard: the scores could not be queued: {error}");
            internal("the scores")
        }
    }
}
