//! The stations: the agents that do one stage's work. A station returns what it produced, and the runner turns it into
//! one move through the core's rules. The stand-ins in `stand_in` let the prepare loop run with no AI provider; a real
//! station replaces one of them without changing the runner.

pub mod stand_in;

use std::future::Future;

use axoflow_db::Job;
use axoflow_pipeline::stage::Stage;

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
}
