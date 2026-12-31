use alloc::string::{String, ToString};

use super::Stage;
use crate::screen::Rule;

/// Who made a change: you, or a station (an agent that does one job, such as the Scout or the Writer). A station is
/// named only through [`Actor::station`], which refuses the reserved name, so `Station` cannot be built around it:
///
/// ```compile_fail,E0308
/// let _ = axoflow_pipeline::stage::Actor::Station(String::from("you"));
/// ```
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Actor {
    You,
    Station(StationName),
}

/// A station's name. The field is private, so the only way to get one is [`Actor::station`].
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StationName(String);

impl Actor {
    /// A station with this name. None for an empty name, and for the name `you`, which is reserved for you.
    pub fn station(name: &str) -> Option<Actor> {
        let name = name.trim();
        if name.is_empty() || name == "you" {
            None
        } else {
            Some(Actor::Station(StationName(name.to_string())))
        }
    }

    /// The name stored with each change: `you`, or the station's name.
    pub fn as_str(&self) -> &str {
        match self {
            Actor::You => "you",
            Actor::Station(name) => name.0.as_str(),
        }
    }
}

/// One move in the table of moves. Each one names what happened, not the stage it goes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Step {
    /// A screening rule stopped the job.
    Stopped(Rule),
    Shortlist,
    /// Take a shortlisted job out of your apply queue, back to `found`.
    TakeBack,
    DraftWritten,
    ReviewPassed,
    ReviewFindings,
    Approve,
    SendBack,
    WaitedTooLong,
    PostingClosed,
    NewQuestion,
    FilledInDryRun,
    DryRunOff,
    StartSubmitting,
    /// You confirmed Submit it myself: record `submitting` before the take-over lift (docs/adr/0081-submit-it-myself.md).
    YouStartSubmitting,
    CodeNeeded,
    CodeFound,
    ConfirmationSeen,
    YouSubmitted,
    /// You took over a form, submitted it yourself and said so (docs/adr/0065-take-over.md).
    YouSubmittedForm,
    ConfirmationEmail,
    NeedsYou,
    PutBack,
    NotSent,
    Skip,
    Save,
    BringBack,
    Fail,
    Restore,
}

impl Step {
    /// The moves only you make: approve, send back, you submitted it, put back after your reply, confirm it was not
    /// sent, skip, save, bring back, restore and take back. A station cannot make them.
    pub(super) fn is_yours(self) -> bool {
        matches!(
            self,
            Step::Approve
                | Step::SendBack
                | Step::YouSubmitted
                | Step::YouSubmittedForm
                | Step::YouStartSubmitting
                | Step::PutBack
                | Step::NotSent
                | Step::Skip
                | Step::Save
                | Step::BringBack
                | Step::Restore
                | Step::TakeBack
        )
    }

    /// The name stored as the action in the history.
    pub fn as_str(self) -> &'static str {
        match self {
            Step::Stopped(_) => "stopped",
            Step::Shortlist => "shortlist",
            Step::TakeBack => "take_back",
            Step::DraftWritten => "draft_written",
            Step::ReviewPassed => "review_passed",
            Step::ReviewFindings => "review_findings",
            Step::Approve => "approve",
            Step::SendBack => "send_back",
            Step::WaitedTooLong => "waited_too_long",
            Step::PostingClosed => "posting_closed",
            Step::NewQuestion => "new_question",
            Step::FilledInDryRun => "filled_in_dry_run",
            Step::DryRunOff => "dry_run_off",
            Step::StartSubmitting => "start_submitting",
            Step::YouStartSubmitting => "start_submitting",
            Step::CodeNeeded => "code_needed",
            Step::CodeFound => "code_found",
            Step::ConfirmationSeen => "confirmation_seen",
            Step::YouSubmitted => "you_submitted",
            Step::YouSubmittedForm => "you_submitted_form",
            Step::ConfirmationEmail => "confirmation_email",
            Step::NeedsYou => "needs_you",
            Step::PutBack => "put_back",
            Step::NotSent => "not_sent",
            Step::Skip => "skip",
            Step::Save => "save",
            Step::BringBack => "bring_back",
            Step::Fail => "fail",
            Step::Restore => "restore",
        }
    }
}

/// A requested move: the step, who asks for it, and the reason a person reads in the history.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Action {
    step: Step,
    by: Actor,
    reason: String,
}

impl Action {
    pub fn new(step: Step, by: Actor, reason: impl Into<String>) -> Self {
        Self {
            step,
            by,
            reason: reason.into(),
        }
    }

    pub fn step(&self) -> Step {
        self.step
    }

    pub fn by(&self) -> &Actor {
        &self.by
    }

    pub fn reason(&self) -> &str {
        &self.reason
    }
}

/// Why a move is refused. The state does not change.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refusal {
    /// The step cannot be taken from this stage.
    NotFrom { step: Step, stage: Stage },
    /// The job may already have been submitted, so it cannot be saved, put back or restored.
    MaybeSubmitted { step: Step },
    /// The job was not maybe submitted, so there is nothing to confirm as not sent.
    NotMaybeSubmitted { step: Step },
    /// The rule was restored past, so it cannot stop the job again.
    RuleOverruled(Rule),
    /// The job has not waited the 7 days yet.
    NotWaitedLongEnough,
    /// The move is yours: a station cannot make it.
    NotYou { step: Step },
}

impl core::fmt::Display for Refusal {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        match self {
            Refusal::NotFrom { step, stage } => {
                write!(
                    f,
                    "{} cannot be done from {}",
                    step.as_str(),
                    stage.as_str()
                )
            }
            Refusal::MaybeSubmitted { step } => {
                write!(
                    f,
                    "{} is refused, because the job may already have been submitted",
                    step.as_str()
                )
            }
            Refusal::NotMaybeSubmitted { step } => {
                write!(
                    f,
                    "{} is refused, because the job is not marked as maybe submitted",
                    step.as_str()
                )
            }
            Refusal::RuleOverruled(rule) => write!(f, "the {} rule was overruled", rule.as_str()),
            Refusal::NotWaitedLongEnough => write!(f, "the job has not waited 7 days for approval"),
            Refusal::NotYou { step } => {
                write!(f, "{} is yours: only you can make it", step.as_str())
            }
        }
    }
}
