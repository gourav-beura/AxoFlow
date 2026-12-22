//! The step runner: runs one station on a claimed job, renews the claim while the station works, and reports the
//! result as one move through the core's rules. A station that fails, or runs past the limit, fails the job.

use std::future::Future;
use std::time::Duration;

use axoflow_db::{Claim, Error, Store};
use axoflow_pipeline::screen::{
    Action as ScoutAction, Rule, decide as decide_scout, parse_scout_verdict,
};
use axoflow_pipeline::stage::{Action, Actor, JobState, Stage, Step};
use tokio::time::error::Elapsed;

use crate::stations::{Reply, StationError, Stations};

/// The holder name a loop's claim records. One loop is one holder, so the name says who held a job when it expired.
pub const HOLDER: &str = "agent-loop";

/// The longest a station may run, in production. It stays under Hermes' 300-second default for an MCP call.
pub const STATION_LIMIT: Duration = Duration::from_secs(240);

/// The longest reason sent with a move, in characters. The core refuses more than 2000.
const MAX_REASON_CHARS: usize = 2000;

/// A move that was made: the job, the stage it came from and went to, the station and the reason.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Moved {
    pub job_id: i64,
    pub from: Stage,
    pub to: Stage,
    pub station: &'static str,
    pub reason: String,
}

/// What running a station on a claim came to.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RunOutcome {
    Moved(Moved),
    /// The claim was lost while the station worked, or before its result was reported. Nothing was written.
    ClaimLost,
}

/// Runs the station for the claim's stage, then reports its result under the claim. The claim is renewed at the
/// renewal interval while the station works. `limit` is how long the station may run.
pub async fn run_claim<S: Stations>(
    store: &Store,
    stations: &S,
    claim: Claim,
    limit: Duration,
) -> Result<RunOutcome, Error> {
    let Claim { job, number } = claim;
    let from = job.state.stage();
    let station = stations.name(from);
    let renew =
        Duration::from_secs(u64::try_from(store.settings().await?.renew_seconds).unwrap_or(1));
    let Some(result) = supervise(
        store,
        job.id,
        number,
        renew,
        limit,
        stations.run(from, &job),
    )
    .await?
    else {
        return Ok(RunOutcome::ClaimLost);
    };
    let (step, reason) = plan(result, sent_by_user(&job.state), limit);
    let action = Action::new(step, station_actor(station), clip(&reason));
    match store.report(job.id, number, &action).await {
        Ok(updated) => Ok(RunOutcome::Moved(Moved {
            job_id: job.id,
            from,
            to: updated.state.stage(),
            station,
            reason: action.reason().to_string(),
        })),
        Err(Error::ClaimLost { .. }) => Ok(RunOutcome::ClaimLost),
        Err(error) => Err(error),
    }
}

/// Waits for the station and renews the claim at each interval. Returns None when the renewal is refused: the claim
/// is gone, so the station's result must not be reported. A database that is away for one renewal is tried again at
/// the next interval; the report's own check decides whether the claim still holds.
async fn supervise<F>(
    store: &Store,
    id: i64,
    number: i64,
    renew: Duration,
    limit: Duration,
    work: F,
) -> Result<Option<Result<Result<Reply, StationError>, Elapsed>>, Error>
where
    F: Future<Output = Result<Reply, StationError>>,
{
    let work = tokio::time::timeout(limit, work);
    tokio::pin!(work);
    let mut ticks = tokio::time::interval(renew);
    // The first tick of an interval is immediate; the claim was just taken, so it is not renewed yet.
    ticks.tick().await;
    loop {
        tokio::select! {
            result = &mut work => return Ok(Some(result)),
            _ = ticks.tick() => match store.renew(id, number).await {
                Ok(()) => {}
                Err(Error::ClaimLost { .. }) => return Ok(None),
                Err(_) => {}
            },
        }
    }
}

/// Whether the Scout treats the job as a link you sent. That is true for a link you sent, and for a job whose Scout
/// rule you overruled: the Scout never drops it silently, so a restored job cannot be stopped by the Scout again.
fn sent_by_user(state: &JobState) -> bool {
    state.sent_by_you() || state.overruled().contains(&Rule::Scout)
}

/// The move a station's result makes, and its reason. A station that ran past the limit, failed, or gave a reply the
/// rules cannot read fails the job. The Scout's verdict is decided by the screen, as the model's would be.
fn plan(
    result: Result<Result<Reply, StationError>, Elapsed>,
    sent_by_you: bool,
    limit: Duration,
) -> (Step, String) {
    match result {
        Err(_) => (
            Step::Fail,
            format!("the station took longer than {} seconds", limit.as_secs()),
        ),
        Ok(Err(StationError(reason))) => (Step::Fail, reason),
        Ok(Ok(Reply::Verdict(text))) => match parse_scout_verdict(&text) {
            Err(error) => (
                Step::Fail,
                format!("the Scout's reply was not usable: {error}"),
            ),
            Ok(verdict) => {
                let decision = decide_scout(&verdict, sent_by_you);
                let step = match decision.action {
                    ScoutAction::Shortlist => Step::Shortlist,
                    ScoutAction::Ask => Step::NeedsYou,
                    ScoutAction::Skip => Step::Stopped(Rule::Scout),
                };
                (step, decision.reason)
            }
        },
        Ok(Ok(Reply::Written { reason })) => (Step::DraftWritten, reason),
        Ok(Ok(Reply::Passed { reason })) => (Step::ReviewPassed, reason),
        Ok(Ok(Reply::Findings { reason })) => (Step::ReviewFindings, reason),
    }
}

/// The station's name as an actor. Every name the stations give is non-empty and is not `you`.
#[expect(
    clippy::expect_used,
    reason = "every station name is a constant that is non-empty and is not `you`, so the actor is always built"
)]
fn station_actor(name: &str) -> Actor {
    Actor::station(name).expect("a station name is never empty or you")
}

/// The reason cut to the longest the core accepts.
fn clip(reason: &str) -> String {
    reason.chars().take(MAX_REASON_CHARS).collect()
}
