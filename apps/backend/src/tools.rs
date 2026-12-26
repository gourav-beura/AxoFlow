//! The two MCP tools, `board` and `step`. Nothing else is exposed: no tool approves, submits, pauses or changes the cap.
//! Company, title and reason are untrusted text, so they are returned as JSON strings with control characters removed
//! and a length limit. The description of a job is never returned.

use std::sync::Arc;
use std::time::Duration;

use axoflow_db::{Board, Claim, Error as DbError, Pickup, Store};
use axoflow_pipeline::claim::{Queue, queue_of};
use rmcp::handler::server::router::tool::ToolRouter;
use rmcp::handler::server::wrapper::{Json, Parameters};
use rmcp::model::ErrorData;
use rmcp::{ServerHandler, schemars, tool, tool_handler, tool_router};
use serde::{Deserialize, Serialize};
use tokio::sync::watch;

use crate::runner::{HOLDER, RunOutcome, run_claim};
use crate::stations::Stations;

/// Longest company, title and platform returned, in characters.
const MAX_FIELD_CHARS: usize = 200;
/// Longest reason returned, in characters.
const MAX_REASON_RETURNED_CHARS: usize = 500;
/// Longest time-zone name returned, in characters.
const MAX_ZONE_CHARS: usize = 64;

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct BoardParams {
    /// The queue to show: `prepare` or `apply`.
    pub queue: String,
}

#[derive(Debug, Deserialize, schemars::JsonSchema)]
pub struct StepParams {
    /// The queue to take the next job from: `prepare` or `apply`. Give this or `job_id`, not both.
    pub queue: Option<String>,
    /// The job to work on, by ID. Give this or `queue`, not both.
    pub job_id: Option<i64>,
}

/// The result of one `step`. `result` is `moved`, or the reason nothing moved.
#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct StepReply {
    /// `moved`, `nothing_waiting`, `paused`, `cap_reached`, `already_claimed`, `not_in_a_queue`, `not_found`,
    /// `claim_lost` or `no_apply_worker`. A pulled job's letter can also give `no_profile`, `no_description`, `no_key`,
    /// `no_letter`, `limit_reached`, `writing_unavailable`, `try_again` or `store_failed`, with the claim given back.
    pub result: String,
    pub job_id: Option<i64>,
    pub from_stage: Option<String>,
    pub to_stage: Option<String>,
    pub station: Option<String>,
    pub reason: Option<String>,
}

/// One stage and the number of jobs in it.
#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct StageCount {
    pub stage: String,
    pub count: i64,
}

/// A job waiting in a queue, in pickup order.
#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct WaitingJob {
    pub job_id: i64,
    pub stage: String,
    pub platform: String,
    pub company: Option<String>,
    pub title: Option<String>,
    pub sent_by_you: bool,
}

/// The board for one queue.
#[derive(Debug, Serialize, schemars::JsonSchema)]
pub struct BoardReply {
    pub queue: String,
    pub pause_all: bool,
    pub daily_cap: i64,
    pub sent_today: i64,
    pub cap_reached: bool,
    pub time_zone: String,
    pub waiting: i64,
    pub paused: i64,
    pub being_worked: i64,
    pub stages: Vec<StageCount>,
    pub first_waiting: Vec<WaitingJob>,
}

/// The steps that are running. A step counts from the moment `step` is called until its result is saved, so the server
/// can wait for a step whose client has already left.
#[derive(Clone)]
pub struct InFlight(Arc<watch::Sender<usize>>);

impl InFlight {
    fn new() -> Self {
        Self(Arc::new(watch::channel(0).0))
    }

    fn enter(&self) -> Entered {
        self.0.send_modify(|count| *count += 1);
        Entered(self.0.clone())
    }

    /// Completes when no step is running.
    pub async fn idle(&self) {
        let mut count = self.0.subscribe();
        let _ = count.wait_for(|running| *running == 0).await;
    }
}

/// One running step. Dropping it, when the step ends, takes it out of the count.
struct Entered(Arc<watch::Sender<usize>>);

impl Drop for Entered {
    fn drop(&mut self) {
        self.0.send_modify(|count| *count = count.saturating_sub(1));
    }
}

/// The MCP tools over one store and one set of stations.
#[derive(Clone)]
pub struct Tools<S: Stations> {
    store: Store,
    stations: S,
    limit: Duration,
    in_flight: InFlight,
    tool_router: ToolRouter<Self>,
}

impl<S: Stations> Tools<S> {
    /// The tools. `limit` is how long a station may run before its job fails.
    pub fn new(store: Store, stations: S, limit: Duration) -> Self {
        Self {
            store,
            stations,
            limit,
            in_flight: InFlight::new(),
            tool_router: Self::tool_router(),
        }
    }

    /// The count of running steps, shared by every copy of these tools.
    pub fn in_flight(&self) -> InFlight {
        self.in_flight.clone()
    }
}

#[tool_router]
impl<S: Stations> Tools<S> {
    #[tool(
        description = "Show one queue: whether pause all is on, the daily cap and today's count, the counts of waiting, paused and claimed jobs, the number of jobs in each stage, and the first 50 waiting jobs in pickup order."
    )]
    async fn board(
        &self,
        Parameters(params): Parameters<BoardParams>,
    ) -> Result<Json<BoardReply>, ErrorData> {
        let queue = parse_queue(&params.queue)?;
        let board = self.store.board(queue).await.map_err(store_error)?;
        Ok(Json(board_reply(&board)))
    }

    #[tool(
        description = "Pick up one job from a queue (prepare or apply), or the job with job_id, and run its station once. Returns the move that was made, or why nothing moved. Takes no approval and submits nothing."
    )]
    async fn step(
        &self,
        Parameters(params): Parameters<StepParams>,
    ) -> Result<Json<StepReply>, ErrorData> {
        // The whole step runs on its own task, the claim included, so a client that disconnects does not stop it. It is
        // counted as running until it ends, so the server waits for it on stop.
        let entered = self.in_flight.enter();
        let tools = self.clone();
        let reply = tokio::spawn(async move {
            let _entered = entered;
            tools.dispatch_step(params).await
        })
        .await
        .map_err(|_| ErrorData::internal_error("the step stopped unexpectedly", None))??;
        Ok(Json(reply))
    }
}

#[tool_handler(router = self.tool_router)]
impl<S: Stations> ServerHandler for Tools<S> {}

impl<S: Stations> Tools<S> {
    async fn dispatch_step(&self, params: StepParams) -> Result<StepReply, ErrorData> {
        match (params.queue, params.job_id) {
            (Some(name), None) => self.step_queue(parse_queue(&name)?).await,
            (None, Some(id)) => {
                if id < 1 {
                    return Err(invalid("job_id must be 1 or more"));
                }
                self.step_job(id).await
            }
            _ => Err(invalid("give exactly one of queue and job_id")),
        }
    }

    async fn step_queue(&self, queue: Queue) -> Result<StepReply, ErrorData> {
        match queue {
            Queue::Apply => self.apply_gate().await,
            Queue::Prepare => {
                // A pulled job is taken only when its letter can be written now.
                let picked = if self.stations.writes_letters().await {
                    self.store
                        .claim_next_skipping(queue, HOLDER, &self.stations.set_aside())
                        .await
                } else {
                    self.store.claim_next_not_pulled(queue, HOLDER).await
                };
                match picked.map_err(store_error)? {
                    Pickup::Paused => Ok(nothing("paused")),
                    Pickup::Nothing { skipped } => {
                        note_skipped(&skipped);
                        Ok(nothing("nothing_waiting"))
                    }
                    Pickup::Claimed { claim, skipped } => {
                        note_skipped(&skipped);
                        self.run(*claim).await
                    }
                }
            }
        }
    }

    async fn step_job(&self, id: i64) -> Result<StepReply, ErrorData> {
        // A lease that has run out is processed before the job is read, so no answer rests on a dead claim.
        note_skipped(&self.store.expire_leases().await.map_err(store_error)?);
        let job = match self.store.job(id).await {
            Ok(job) => job,
            Err(DbError::NotFound { .. }) => return Ok(nothing("not_found")),
            Err(error) => return Err(store_error(error)),
        };
        match queue_of(job.state.stage()) {
            None => Ok(nothing("not_in_a_queue")),
            Some(Queue::Apply) => self.apply_job_gate(id).await,
            // A released job waits while no letter can be written. Any other held job is refused by the claim.
            Some(Queue::Prepare)
                if !self.stations.writes_letters().await
                    && self.store.job_work(id).await.map_err(store_error)?.released =>
            {
                Ok(nothing("writing_unavailable"))
            }
            Some(Queue::Prepare) => match self.store.claim_job(id, HOLDER).await {
                Ok(claim) => self.run(claim).await,
                Err(DbError::NotFound { .. }) => Ok(nothing("not_found")),
                Err(DbError::NotInQueue { .. }) => Ok(nothing("not_in_a_queue")),
                Err(DbError::AlreadyClaimed { .. }) => Ok(nothing("already_claimed")),
                Err(DbError::Paused { .. } | DbError::PausedAll) => Ok(nothing("paused")),
                Err(error) => Err(store_error(error)),
            },
        }
    }

    /// The apply queue has no worker yet. The checks run in order: pause, cap, waiting. Nothing is claimed.
    async fn apply_gate(&self) -> Result<StepReply, ErrorData> {
        let board = self.store.board(Queue::Apply).await.map_err(store_error)?;
        let result = if board.settings.pause_all {
            "paused"
        } else if board.cap_reached {
            "cap_reached"
        } else if board.waiting == 0 {
            "nothing_waiting"
        } else {
            "no_apply_worker"
        };
        Ok(nothing(result))
    }

    /// The apply gate for one job: pause (for all jobs, or this one), the cap, then whether a loop holds the job. Nothing
    /// is claimed.
    async fn apply_job_gate(&self, id: i64) -> Result<StepReply, ErrorData> {
        let work = match self.store.job_work(id).await {
            Ok(work) => work,
            Err(DbError::NotFound { .. }) => return Ok(nothing("not_found")),
            Err(error) => return Err(store_error(error)),
        };
        let board = self.store.board(Queue::Apply).await.map_err(store_error)?;
        let result = if board.settings.pause_all || work.paused {
            "paused"
        } else if board.cap_reached {
            "cap_reached"
        } else if work.claimed {
            "already_claimed"
        } else {
            "no_apply_worker"
        };
        Ok(nothing(result))
    }

    /// Runs the step on its own task, so a client that disconnects does not stop it: the result is still saved.
    async fn run(&self, claim: Claim) -> Result<StepReply, ErrorData> {
        let store = self.store.clone();
        let stations = self.stations.clone();
        let limit = self.limit;
        let step = tokio::spawn(async move { run_claim(&store, &stations, claim, limit).await });
        let outcome = step
            .await
            .map_err(|_| ErrorData::internal_error("the step stopped unexpectedly", None))?
            .map_err(store_error)?;
        match outcome {
            RunOutcome::Moved(moved) => Ok(StepReply {
                result: "moved".to_string(),
                job_id: Some(moved.job_id),
                from_stage: Some(moved.from.as_str().to_string()),
                to_stage: Some(moved.to.as_str().to_string()),
                station: Some(moved.station.to_string()),
                reason: Some(clean(&moved.reason, MAX_REASON_RETURNED_CHARS)),
            }),
            RunOutcome::ClaimLost => Ok(nothing("claim_lost")),
            RunOutcome::Deferred(why) => Ok(nothing(why)),
        }
    }
}

fn nothing(result: &str) -> StepReply {
    StepReply {
        result: result.to_string(),
        job_id: None,
        from_stage: None,
        to_stage: None,
        station: None,
        reason: None,
    }
}

fn parse_queue(name: &str) -> Result<Queue, ErrorData> {
    Queue::from_name(name).ok_or_else(|| invalid("queue must be prepare or apply"))
}

fn invalid(message: &'static str) -> ErrorData {
    ErrorData::invalid_params(message, None)
}

/// A store failure, as the client sees it. The detail goes to the server log, which holds no password.
fn store_error(error: DbError) -> ErrorData {
    eprintln!("tools server: {error}");
    ErrorData::internal_error("the store failed; see the server log", None)
}

fn note_skipped(skipped: &[i64]) {
    for id in skipped {
        eprintln!("tools server: skipped stored job {id}: its state is not one the rules accept");
    }
}

fn board_reply(board: &Board) -> BoardReply {
    BoardReply {
        queue: board.queue.as_str().to_string(),
        pause_all: board.settings.pause_all,
        daily_cap: board.settings.daily_cap,
        sent_today: board.sent_today,
        cap_reached: board.cap_reached,
        time_zone: clean(&board.settings.time_zone, MAX_ZONE_CHARS),
        waiting: board.waiting,
        paused: board.paused,
        being_worked: board.being_worked,
        stages: board
            .stages
            .iter()
            .map(|(stage, count)| StageCount {
                stage: stage.as_str().to_string(),
                count: *count,
            })
            .collect(),
        first_waiting: board
            .first_waiting
            .iter()
            .map(|job| WaitingJob {
                job_id: job.id,
                stage: job.stage.as_str().to_string(),
                platform: clean(&job.platform, MAX_FIELD_CHARS),
                company: job
                    .company
                    .as_deref()
                    .map(|text| clean(text, MAX_FIELD_CHARS)),
                title: job
                    .title
                    .as_deref()
                    .map(|text| clean(text, MAX_FIELD_CHARS)),
                sent_by_you: job.sent_by_you,
            })
            .collect(),
    }
}

/// Untrusted text, cut to `max` characters with every control character removed.
pub fn clean(text: &str, max: usize) -> String {
    text.chars()
        .filter(|ch| !ch.is_control())
        .take(max)
        .collect()
}
