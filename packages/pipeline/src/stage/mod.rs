//! The job's stages, and the one place that decides each move between them.
//!
//! [`decide`] takes a [`JobState`], an [`Action`] and the time in epoch milliseconds. It returns a [`Change`], which
//! is the only way a stage changes, or a [`Refusal`] that leaves the state as it was. Nothing here reads or writes:
//! the adapter in `packages/db` stores each change and its history in one transaction.
//! The table of moves is in `docs/adr/0033-postgres-adapter-and-stage-rules.md`.

mod action;
mod rules;
mod state;

pub use action::{Action, Actor, Refusal, Step};
pub use rules::{Change, decide, open};
pub use state::{JobState, StateError, Stored};

/// A job waiting for your approval for this long is skipped (7 days, in epoch milliseconds).
pub const APPROVAL_WAIT_MS: i64 = 7 * 86_400_000;

/// The 15 stages. The names are the ones in `packages/api/openapi.json` and in the database.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stage {
    Found,
    Shortlisted,
    Drafted,
    AwaitingApproval,
    Ready,
    Submitting,
    WaitingCode,
    Filled,
    WithYou,
    Submitted,
    Confirmed,
    NeedsYou,
    Saved,
    Skipped,
    Failed,
}

impl Stage {
    /// Every stage, in the order of the API's `Stage` list.
    pub const ALL: [Stage; 15] = [
        Stage::Found,
        Stage::Shortlisted,
        Stage::Drafted,
        Stage::AwaitingApproval,
        Stage::Ready,
        Stage::Submitting,
        Stage::WaitingCode,
        Stage::Filled,
        Stage::WithYou,
        Stage::Submitted,
        Stage::Confirmed,
        Stage::NeedsYou,
        Stage::Saved,
        Stage::Skipped,
        Stage::Failed,
    ];

    /// The name stored in the database and sent by the API.
    pub fn as_str(self) -> &'static str {
        match self {
            Stage::Found => "found",
            Stage::Shortlisted => "shortlisted",
            Stage::Drafted => "drafted",
            Stage::AwaitingApproval => "awaiting_approval",
            Stage::Ready => "ready",
            Stage::Submitting => "submitting",
            Stage::WaitingCode => "waiting_code",
            Stage::Filled => "filled",
            Stage::WithYou => "with_you",
            Stage::Submitted => "submitted",
            Stage::Confirmed => "confirmed",
            Stage::NeedsYou => "needs_you",
            Stage::Saved => "saved",
            Stage::Skipped => "skipped",
            Stage::Failed => "failed",
        }
    }

    /// The stage with this name, or None.
    pub fn from_name(name: &str) -> Option<Stage> {
        Stage::ALL.into_iter().find(|stage| stage.as_str() == name)
    }
}
