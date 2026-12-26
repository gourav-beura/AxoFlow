//! The stand-in stations. They always answer the same way, so the prepare loop runs end to end with no model. The
//! names in the history start with `stand-in-`, so a stand-in's work cannot be mistaken for a real one's.

use axoflow_db::Job;
use axoflow_pipeline::stage::Stage;

use super::{Reply, StationError, Stations};

/// The Scout's stand-in reply: a score that shortlists, with every dimension supported. It is read by the real
/// `parse_scout_verdict`, so the stand-in goes through the same checks as the model's reply.
pub const STAND_IN_VERDICT: &str = r#"{"score":4.5,"dimensions":{"cvMatch":{"status":"supported","note":"stand-in: no model read the profile"},"direction":{"status":"supported"},"pay":{"status":"supported"},"culture":{"status":"supported"},"redFlags":{"status":"supported"}},"hardStops":[],"reason":"stand-in Scout: shortlisted without a model"}"#;

/// The stand-in stations for the three prepare stages. Nothing here asks a question or calls a provider.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct StandIns;

impl Stations for StandIns {
    fn name(&self, stage: Stage) -> &'static str {
        match stage {
            Stage::Found => "stand-in-scout",
            Stage::Shortlisted => "stand-in-writer",
            _ => "stand-in-reviewer",
        }
    }

    async fn run(&self, stage: Stage, _job: &Job) -> Result<Reply, StationError> {
        Ok(match stage {
            Stage::Found => Reply::Verdict(STAND_IN_VERDICT.to_string()),
            Stage::Shortlisted => Reply::Written {
                reason: "stand-in writer: no brief was written".to_string(),
            },
            _ => Reply::Passed {
                reason: "stand-in reviewer: passed".to_string(),
            },
        })
    }
}
